import type { ApiConfig } from './config';

export type PageResult<T> = {
  items: T[];
  nextToken: string | null;
};

async function request<T>(cfg: ApiConfig, method: string, path: string, init?: RequestInit): Promise<T> {
  const url = cfg.baseUrl.replace(/\/+$/, '') + path;
  const resp = await fetch(url, {
    ...init,
    method,
    headers: {
      'content-type': 'application/json',
      'x-api-key': cfg.apiKey,
      ...(init?.headers ?? {}),
    },
  });
  const text = await resp.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // ignore
  }
  if (!resp.ok) {
    throw new Error(json?.message ?? `${resp.status} ${resp.statusText}`);
  }
  return json as T;
}

export type Email = {
  emailId: string;
  createdAt: number;
  from?: string;
  to?: string;
  cc?: string;
  subject?: string; // 兼容旧数据
  body?: string; // 兼容旧数据
  title?: string;
  summary?: string;
  content?: string;
  notes?: string;
};

export type TimelineItem = {
  boardId: string;
  startKey: string;
  itemId: string;
  title: string;
  summary?: string;
  content?: string;
  sourceType?: string;
  sourceId?: string;
  notes?: string;
  startAt: string;
  endAt?: string | null;
};

export type Task = {
  taskId: string;
  createdAt: number;
  title: string;
  summary: string;
  content: string;
  notes?: string;
};

export const api = {
  listEmails: (cfg: ApiConfig, params: { limit?: number; nextToken?: string | null; q?: string }) => {
    const qs = new URLSearchParams();
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.nextToken) qs.set('nextToken', params.nextToken);
    if (params.q) qs.set('q', params.q);
    return request<PageResult<Email>>(cfg, 'GET', `/emails?${qs.toString()}`);
  },
  getEmail: (cfg: ApiConfig, emailId: string) => request<Email>(cfg, 'GET', `/emails/${encodeURIComponent(emailId)}`),
  updateEmail: (cfg: ApiConfig, emailId: string, input: { notes: string }) =>
    request<{ ok: boolean }>(cfg, 'PUT', `/emails/${encodeURIComponent(emailId)}`, { body: JSON.stringify(input) }),

  listTimeline: (cfg: ApiConfig, params: { limit?: number; nextToken?: string | null; start?: string }) => {
    const qs = new URLSearchParams();
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.nextToken) qs.set('nextToken', params.nextToken);
    if (params.start) qs.set('start', params.start);
    return request<PageResult<TimelineItem>>(cfg, 'GET', `/timeline/items?${qs.toString()}`);
  },
  createTimeline: (
    cfg: ApiConfig,
    input: {
      title: string;
      startAt: string;
      endAt?: string | null;
      summary?: string;
      content?: string;
      sourceType?: string;
      sourceId?: string;
      notes?: string;
    },
  ) =>
    request<{ ok: boolean; itemId: string }>(cfg, 'POST', '/timeline/items', { body: JSON.stringify(input) }),
  updateTimeline: (cfg: ApiConfig, itemId: string, input: { title?: string; startAt?: string; endAt?: string | null; notes?: string }) =>
    request<{ ok: boolean }>(cfg, 'PUT', `/timeline/items/${encodeURIComponent(itemId)}`, { body: JSON.stringify(input) }),
  deleteTimeline: (cfg: ApiConfig, itemId: string) =>
    request<{ ok: boolean }>(cfg, 'DELETE', `/timeline/items/${encodeURIComponent(itemId)}`),

  listTasks: (cfg: ApiConfig, params: { limit?: number; nextToken?: string | null; q?: string }) => {
    const qs = new URLSearchParams();
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.nextToken) qs.set('nextToken', params.nextToken);
    if (params.q) qs.set('q', params.q);
    return request<PageResult<Task>>(cfg, 'GET', `/tasks?${qs.toString()}`);
  },
  createTask: (cfg: ApiConfig, input: { title: string; summary?: string; content: string }) =>
    request<{ ok: boolean; taskId: string }>(cfg, 'POST', '/tasks', { body: JSON.stringify(input) }),
  updateTask: (cfg: ApiConfig, taskId: string, input: Partial<Pick<Task, 'title' | 'summary' | 'content' | 'notes'>>) =>
    request<{ ok: boolean }>(cfg, 'PUT', `/tasks/${encodeURIComponent(taskId)}`, { body: JSON.stringify(input) }),
  deleteTask: (cfg: ApiConfig, taskId: string) => request<{ ok: boolean }>(cfg, 'DELETE', `/tasks/${encodeURIComponent(taskId)}`),
};
