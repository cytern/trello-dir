import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, ScanCommand, UpdateCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import crypto from 'node:crypto';

type APIGatewayProxyEventV1 = {
  httpMethod: string;
  path: string;
  resource: string;
  pathParameters?: Record<string, string | undefined> | null;
  queryStringParameters?: Record<string, string | undefined> | null;
  body?: string | null;
  isBase64Encoded?: boolean;
};

const EMAIL_TABLE_NAME = mustEnv('EMAIL_TABLE_NAME');
const TIMELINE_TABLE_NAME = mustEnv('TIMELINE_TABLE_NAME');
const FILES_BUCKET_NAME = mustEnv('FILES_BUCKET_NAME');
const TASKS_TABLE_NAME = process.env.TASKS_TABLE_NAME;
const DEFAULT_BOARD_ID = process.env.DEFAULT_BOARD_ID ?? 'default';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const s3 = new S3Client({});

function mustEnv(name: string) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env ${name}`);
  return v;
}

function json(statusCode: number, payload: any) {
  return {
    statusCode,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
    },
    body: JSON.stringify(payload),
  };
}

function parseJsonBody<T>(event: APIGatewayProxyEventV1): T | null {
  if (!event.body) return null;
  const text = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function nowMs() {
  return Date.now();
}

function tokenEncode(obj: any) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
}

function tokenDecode(token?: string | null) {
  if (!token) return undefined;
  try {
    return JSON.parse(Buffer.from(token, 'base64').toString('utf8'));
  } catch {
    return undefined;
  }
}

function sanitizeFileName(name: string) {
  return name.replace(/[^\w.\-()]+/g, '_').slice(0, 120);
}

function startKeyFromIso(iso: string) {
  // iso like 2026-05-07T12:00:00Z -> 20260507T120000Z (lex sort)
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const yyyy = d.getUTCFullYear().toString().padStart(4, '0');
  const mm = (d.getUTCMonth() + 1).toString().padStart(2, '0');
  const dd = d.getUTCDate().toString().padStart(2, '0');
  const hh = d.getUTCHours().toString().padStart(2, '0');
  const mi = d.getUTCMinutes().toString().padStart(2, '0');
  const ss = d.getUTCSeconds().toString().padStart(2, '0');
  return `${yyyy}${mm}${dd}T${hh}${mi}${ss}Z`;
}

export async function handler(event: APIGatewayProxyEventV1) {
  // CORS preflight
  if (event.httpMethod === 'OPTIONS') {
    return {
      statusCode: 204,
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
      },
      body: '',
    };
  }

  const { httpMethod, path } = event;

  // ====== sendText ======
  if (httpMethod === 'POST' && path.endsWith('/sendText')) {
    const body = parseJsonBody<any>(event) ?? {};
    const emailId = crypto.randomUUID();
    const createdAt = nowMs();

    const full = String(body.body ?? body.Body ?? body.text ?? body.Text ?? body.content ?? body.Content ?? '');
    const title = String(body.subject ?? body.Subject ?? '');
    const summary = full.slice(0, 15);

    const item = {
      emailId,
      type: 'email',
      createdAt,
      from: body.from ?? body.From ?? '',
      to: body.to ?? body.To ?? '',
      cc: body.cc ?? body.Cc ?? '',
      subject: body.subject ?? body.Subject ?? '',
      // 新三字段：标题/摘要/内容
      title,
      summary,
      content: full,
      // 兼容旧字段
      body: full,
      raw: body,
    };

    await ddb.send(new PutCommand({ TableName: EMAIL_TABLE_NAME, Item: item }));
    return json(200, { ok: true, emailId });
  }

  // ====== uploadFile -> presigned PUT ======
  if (httpMethod === 'POST' && path.endsWith('/uploadFile')) {
    const q = event.queryStringParameters ?? {};
    const body = parseJsonBody<any>(event) ?? {};
    const fileName = sanitizeFileName(body.fileName ?? body.filename ?? q.fileName ?? q.filename ?? 'file');
    const contentType = body.contentType ?? body.content_type ?? q.contentType ?? q.content_type ?? 'application/octet-stream';

    const key = `uploads/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}-${fileName}`;

    // 预签 PUT：用 PutObjectCommand 生成 URL
    const putCmd = new PutObjectCommand({
      Bucket: FILES_BUCKET_NAME,
      Key: key,
      ContentType: contentType,
    });

    const url = await getSignedUrl(s3, putCmd, { expiresIn: 10 * 60 });
    return json(200, { url, key });
  }

  // ====== downloadFile -> presigned GET ======
  if (httpMethod === 'GET' && path.endsWith('/downloadFile')) {
    const key = event.queryStringParameters?.key;
    if (!key) return json(400, { ok: false, message: 'missing key' });

    const getCmd = new GetObjectCommand({
      Bucket: FILES_BUCKET_NAME,
      Key: key,
    });
    const url = await getSignedUrl(s3, getCmd, { expiresIn: 10 * 60 });
    return json(200, { url, key });
  }

  // ====== emails list ======
  if (httpMethod === 'GET' && /\/emails$/.test(path)) {
    const limit = Math.min(parseInt(event.queryStringParameters?.limit ?? '20', 10) || 20, 100);
    const nextToken = tokenDecode(event.queryStringParameters?.nextToken);
    const q = (event.queryStringParameters?.q ?? '').trim();

    if (!q) {
      // Query GSI by time desc (scanIndexForward=false)
      const resp = await ddb.send(
        new QueryCommand({
          TableName: EMAIL_TABLE_NAME,
          IndexName: 'gsi_type_createdAt',
          KeyConditionExpression: '#t = :t',
          ExpressionAttributeNames: { '#t': 'type' },
          ExpressionAttributeValues: { ':t': 'email' },
          Limit: limit,
          ExclusiveStartKey: nextToken,
          ScanIndexForward: false,
        }),
      );

      return json(200, {
        items: resp.Items ?? [],
        nextToken: resp.LastEvaluatedKey ? tokenEncode(resp.LastEvaluatedKey) : null,
      });
    }

    // 简单搜索（contains）：Scan + Filter（数据量大时需要改造为 OpenSearch/自建索引）
    const resp = await ddb.send(
      new ScanCommand({
        TableName: EMAIL_TABLE_NAME,
        Limit: limit,
        ExclusiveStartKey: nextToken,
        FilterExpression: 'contains(#subject, :q) OR contains(#body, :q) OR contains(#from, :q)',
        ExpressionAttributeNames: { '#subject': 'subject', '#body': 'body', '#from': 'from' },
        ExpressionAttributeValues: { ':q': q },
      }),
    );
    return json(200, {
      items: resp.Items ?? [],
      nextToken: resp.LastEvaluatedKey ? tokenEncode(resp.LastEvaluatedKey) : null,
    });
  }

  // ====== email detail ======
  if (httpMethod === 'GET' && /\/emails\/[^/]+$/.test(path)) {
    const emailId = event.pathParameters?.emailId ?? path.split('/').pop();
    if (!emailId) return json(400, { ok: false, message: 'missing emailId' });
    const resp = await ddb.send(new GetCommand({ TableName: EMAIL_TABLE_NAME, Key: { emailId } }));
    if (!resp.Item) return json(404, { ok: false, message: 'not found' });
    return json(200, resp.Item);
  }

  // ====== timeline items list ======
  if (httpMethod === 'GET' && /\/timeline\/items$/.test(path)) {
    const limit = Math.min(parseInt(event.queryStringParameters?.limit ?? '20', 10) || 20, 100);
    const nextToken = tokenDecode(event.queryStringParameters?.nextToken);
    const boardId = event.queryStringParameters?.boardId ?? DEFAULT_BOARD_ID;

    // 可选：按起点搜索（start>=xxx）
    const startIso = event.queryStringParameters?.start;
    const startKey = startIso ? startKeyFromIso(startIso) : null;

    const exprNames: Record<string, string> = { '#b': 'boardId' };
    const exprValues: Record<string, any> = { ':b': boardId };
    let keyExpr = '#b = :b';
    if (startKey) {
      exprNames['#sk'] = 'startKey';
      exprValues[':sk'] = startKey;
      keyExpr = '#b = :b AND #sk >= :sk';
    }

    const resp = await ddb.send(
      new QueryCommand({
        TableName: TIMELINE_TABLE_NAME,
        KeyConditionExpression: keyExpr,
        ExpressionAttributeNames: exprNames,
        ExpressionAttributeValues: exprValues,
        Limit: limit,
        ExclusiveStartKey: nextToken,
        ScanIndexForward: true,
      }),
    );

    return json(200, {
      items: resp.Items ?? [],
      nextToken: resp.LastEvaluatedKey ? tokenEncode(resp.LastEvaluatedKey) : null,
    });
  }

  // ====== create timeline item ======
  if (httpMethod === 'POST' && /\/timeline\/items$/.test(path)) {
    const body = parseJsonBody<any>(event);
    if (!body?.title || !body?.startAt) return json(400, { ok: false, message: 'missing title/startAt' });

    const boardId = body.boardId ?? DEFAULT_BOARD_ID;
    const itemId = crypto.randomUUID();
    const startAt = new Date(body.startAt).toISOString();
    const startKey = startKeyFromIso(startAt);
    if (!startKey) return json(400, { ok: false, message: 'invalid startAt' });
    const endAt = body.endAt ? new Date(body.endAt).toISOString() : null;

    const item = {
      boardId,
      startKey: `${startKey}#${itemId}`,
      itemId,
      title: String(body.title),
      summary: body.summary ? String(body.summary) : undefined,
      content: body.content ? String(body.content) : undefined,
      sourceType: body.sourceType ? String(body.sourceType) : undefined, // email/task
      sourceId: body.sourceId ? String(body.sourceId) : undefined,
      notes: body.notes ? String(body.notes) : '',
      startAt,
      endAt,
      createdAt: nowMs(),
    };

    await ddb.send(new PutCommand({ TableName: TIMELINE_TABLE_NAME, Item: item }));
    return json(200, { ok: true, itemId });
  }

  // ====== update timeline item ======
  if (httpMethod === 'PUT' && /\/timeline\/items\/[^/]+$/.test(path)) {
    const itemId = event.pathParameters?.itemId ?? path.split('/').pop();
    if (!itemId) return json(400, { ok: false, message: 'missing itemId' });
    const body = parseJsonBody<any>(event) ?? {};
    const boardId = body.boardId ?? DEFAULT_BOARD_ID;

    // 先通过 GSI 找到原始 startKey
    const q = await ddb.send(
      new QueryCommand({
        TableName: TIMELINE_TABLE_NAME,
        IndexName: 'gsi_itemId',
        KeyConditionExpression: '#id = :id AND #b = :b',
        ExpressionAttributeNames: { '#id': 'itemId', '#b': 'boardId' },
        ExpressionAttributeValues: { ':id': itemId, ':b': boardId },
        Limit: 1,
      }),
    );
    const found = q.Items?.[0];
    if (!found) return json(404, { ok: false, message: 'not found' });

    // 如果 startAt 变了：需要“删旧建新”（因为 startKey 是 sort key）
    if (body.startAt) {
      const newStartAt = new Date(body.startAt).toISOString();
      const newStartKeyBase = startKeyFromIso(newStartAt);
      if (!newStartKeyBase) return json(400, { ok: false, message: 'invalid startAt' });
      const newItem = {
        ...found,
        title: body.title ?? found.title,
        startAt: newStartAt,
        endAt: body.endAt === undefined ? found.endAt : body.endAt ? new Date(body.endAt).toISOString() : null,
        startKey: `${newStartKeyBase}#${itemId}`,
        updatedAt: nowMs(),
      };

      await ddb.send(new DeleteCommand({ TableName: TIMELINE_TABLE_NAME, Key: { boardId, startKey: found.startKey } }));
      await ddb.send(new PutCommand({ TableName: TIMELINE_TABLE_NAME, Item: newItem }));
      return json(200, { ok: true, itemId, moved: true });
    }

    // 否则原地 Update
    const updates: string[] = [];
    const names: Record<string, string> = {};
    const values: Record<string, any> = {};

    if (body.title !== undefined) {
      names['#title'] = 'title';
      values[':title'] = String(body.title);
      updates.push('#title = :title');
    }
    if (body.notes !== undefined) {
      names['#notes'] = 'notes';
      values[':notes'] = String(body.notes);
      updates.push('#notes = :notes');
    }
    if (body.endAt !== undefined) {
      names['#endAt'] = 'endAt';
      values[':endAt'] = body.endAt ? new Date(body.endAt).toISOString() : null;
      updates.push('#endAt = :endAt');
    }

    names['#updatedAt'] = 'updatedAt';
    values[':updatedAt'] = nowMs();
    updates.push('#updatedAt = :updatedAt');

    if (updates.length === 0) return json(200, { ok: true, itemId, updated: false });

    await ddb.send(
      new UpdateCommand({
        TableName: TIMELINE_TABLE_NAME,
        Key: { boardId, startKey: found.startKey },
        UpdateExpression: `SET ${updates.join(', ')}`,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
      }),
    );

    return json(200, { ok: true, itemId, updated: true });
  }

  // ====== delete timeline item ======
  if (httpMethod === 'DELETE' && /\/timeline\/items\/[^/]+$/.test(path)) {
    const itemId = event.pathParameters?.itemId ?? path.split('/').pop();
    if (!itemId) return json(400, { ok: false, message: 'missing itemId' });
    const boardId = event.queryStringParameters?.boardId ?? DEFAULT_BOARD_ID;

    const q = await ddb.send(
      new QueryCommand({
        TableName: TIMELINE_TABLE_NAME,
        IndexName: 'gsi_itemId',
        KeyConditionExpression: '#id = :id AND #b = :b',
        ExpressionAttributeNames: { '#id': 'itemId', '#b': 'boardId' },
        ExpressionAttributeValues: { ':id': itemId, ':b': boardId },
        Limit: 1,
      }),
    );
    const found = q.Items?.[0];
    if (!found) return json(404, { ok: false, message: 'not found' });

    await ddb.send(new DeleteCommand({ TableName: TIMELINE_TABLE_NAME, Key: { boardId, startKey: found.startKey } }));
    return json(200, { ok: true, itemId });
  }

  // ====== emails: update notes ======
  if (httpMethod === 'PUT' && /\/emails\/[^/]+$/.test(path)) {
    const emailId = event.pathParameters?.emailId ?? path.split('/').pop();
    if (!emailId) return json(400, { ok: false, message: 'missing emailId' });
    const body = parseJsonBody<any>(event) ?? {};
    const notes = body.notes === undefined ? '' : String(body.notes);
    await ddb.send(
      new UpdateCommand({
        TableName: EMAIL_TABLE_NAME,
        Key: { emailId },
        UpdateExpression: 'SET #notes = :notes, #updatedAt = :u',
        ExpressionAttributeNames: { '#notes': 'notes', '#updatedAt': 'updatedAt' },
        ExpressionAttributeValues: { ':notes': notes, ':u': nowMs() },
      }),
    );
    return json(200, { ok: true, emailId });
  }

  // ====== tasks CRUD（独立表） ======
  if (TASKS_TABLE_NAME) {
    if (httpMethod === 'GET' && /\/tasks$/.test(path)) {
      const limit = Math.min(parseInt(event.queryStringParameters?.limit ?? '20', 10) || 20, 100);
      const nextToken = tokenDecode(event.queryStringParameters?.nextToken);
      const q = (event.queryStringParameters?.q ?? '').trim();

      if (!q) {
        const resp = await ddb.send(
          new QueryCommand({
            TableName: TASKS_TABLE_NAME,
            IndexName: 'gsi_type_createdAt',
            KeyConditionExpression: '#t = :t',
            ExpressionAttributeNames: { '#t': 'type' },
            ExpressionAttributeValues: { ':t': 'task' },
            Limit: limit,
            ExclusiveStartKey: nextToken,
            ScanIndexForward: false,
          }),
        );
        return json(200, { items: resp.Items ?? [], nextToken: resp.LastEvaluatedKey ? tokenEncode(resp.LastEvaluatedKey) : null });
      }

      const resp = await ddb.send(
        new ScanCommand({
          TableName: TASKS_TABLE_NAME,
          Limit: limit,
          ExclusiveStartKey: nextToken,
          FilterExpression: 'contains(#title, :q) OR contains(#summary, :q) OR contains(#content, :q)',
          ExpressionAttributeNames: { '#title': 'title', '#summary': 'summary', '#content': 'content' },
          ExpressionAttributeValues: { ':q': q },
        }),
      );
      return json(200, { items: resp.Items ?? [], nextToken: resp.LastEvaluatedKey ? tokenEncode(resp.LastEvaluatedKey) : null });
    }

    if (httpMethod === 'POST' && /\/tasks$/.test(path)) {
      const body = parseJsonBody<any>(event) ?? {};
      const taskId = crypto.randomUUID();
      const createdAt = nowMs();
      const title = String(body.title ?? '');
      const content = String(body.content ?? '');
      const summary = String(body.summary ?? content.slice(0, 15));

      const item = {
        taskId,
        type: 'task',
        createdAt,
        title,
        summary,
        content,
        notes: body.notes ? String(body.notes) : '',
      };
      await ddb.send(new PutCommand({ TableName: TASKS_TABLE_NAME, Item: item }));
      return json(200, { ok: true, taskId });
    }

    if (httpMethod === 'GET' && /\/tasks\/[^/]+$/.test(path)) {
      const taskId = event.pathParameters?.taskId ?? path.split('/').pop();
      if (!taskId) return json(400, { ok: false, message: 'missing taskId' });
      const resp = await ddb.send(new GetCommand({ TableName: TASKS_TABLE_NAME, Key: { taskId } }));
      if (!resp.Item) return json(404, { ok: false, message: 'not found' });
      return json(200, resp.Item);
    }

    if (httpMethod === 'PUT' && /\/tasks\/[^/]+$/.test(path)) {
      const taskId = event.pathParameters?.taskId ?? path.split('/').pop();
      if (!taskId) return json(400, { ok: false, message: 'missing taskId' });
      const body = parseJsonBody<any>(event) ?? {};

      const updates: string[] = [];
      const names: Record<string, string> = {};
      const values: Record<string, any> = {};

      if (body.title !== undefined) {
        names['#title'] = 'title';
        values[':title'] = String(body.title);
        updates.push('#title = :title');
      }
      if (body.summary !== undefined) {
        names['#summary'] = 'summary';
        values[':summary'] = String(body.summary);
        updates.push('#summary = :summary');
      }
      if (body.content !== undefined) {
        names['#content'] = 'content';
        values[':content'] = String(body.content);
        updates.push('#content = :content');
      }
      if (body.notes !== undefined) {
        names['#notes'] = 'notes';
        values[':notes'] = String(body.notes);
        updates.push('#notes = :notes');
      }

      names['#updatedAt'] = 'updatedAt';
      values[':updatedAt'] = nowMs();
      updates.push('#updatedAt = :updatedAt');

      await ddb.send(
        new UpdateCommand({
          TableName: TASKS_TABLE_NAME,
          Key: { taskId },
          UpdateExpression: `SET ${updates.join(', ')}`,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        }),
      );

      return json(200, { ok: true, taskId });
    }

    if (httpMethod === 'DELETE' && /\/tasks\/[^/]+$/.test(path)) {
      const taskId = event.pathParameters?.taskId ?? path.split('/').pop();
      if (!taskId) return json(400, { ok: false, message: 'missing taskId' });
      await ddb.send(new DeleteCommand({ TableName: TASKS_TABLE_NAME, Key: { taskId } }));
      return json(200, { ok: true, taskId });
    }
  }

  return json(404, { ok: false, message: 'not found', path, httpMethod });
}
