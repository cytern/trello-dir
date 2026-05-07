import * as crypto from 'node:crypto';
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as lambdaNodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as route53Targets from 'aws-cdk-lib/aws-route53-targets';
import * as s3 from 'aws-cdk-lib/aws-s3';

export class BackendStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: cdk.StackProps) {
    super(scope, id, props);

    const hostedZone = route53.HostedZone.fromLookup(this, 'CyternHostedZone', {
      domainName: 'cytern.click',
    });

    const apiDomainName = 'task.cytern.click';

    // API Gateway (Regional) 的证书必须与 API 相同 region（这里是 ap-east-1）
    const apiCert = new acm.DnsValidatedCertificate(this, 'TaskApiCert', {
      domainName: apiDomainName,
      hostedZone,
      region: this.region,
    });

    const emailTable = new dynamodb.Table(this, 'EmailsTable', {
      partitionKey: { name: 'emailId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecovery: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // 用于按时间倒序/正序拉取列表：type 固定为 'email'
    emailTable.addGlobalSecondaryIndex({
      indexName: 'gsi_type_createdAt',
      partitionKey: { name: 'type', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'createdAt', type: dynamodb.AttributeType.NUMBER },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    const timelineTable = new dynamodb.Table(this, 'TimelineTable', {
      partitionKey: { name: 'boardId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'startKey', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecovery: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    timelineTable.addGlobalSecondaryIndex({
      indexName: 'gsi_itemId',
      partitionKey: { name: 'itemId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'boardId', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    const filesBucket = new s3.Bucket(this, 'FilesBucket', {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      cors: [
        {
          allowedMethods: [s3.HttpMethods.PUT, s3.HttpMethods.GET, s3.HttpMethods.HEAD],
          allowedOrigins: ['*'],
          allowedHeaders: ['*'],
          exposedHeaders: ['ETag'],
          maxAge: 3600,
        },
      ],
    });

    const tasksTable = new dynamodb.Table(this, 'TasksTable', {
      partitionKey: { name: 'taskId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecovery: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    tasksTable.addGlobalSecondaryIndex({
      indexName: 'gsi_type_createdAt',
      partitionKey: { name: 'type', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'createdAt', type: dynamodb.AttributeType.NUMBER },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    const apiHandler = new lambdaNodejs.NodejsFunction(this, 'ApiHandler', {
      runtime: lambda.Runtime.NODEJS_20_X,
      entry: 'lambda/api.ts',
      handler: 'handler',
      timeout: cdk.Duration.seconds(30),
      memorySize: 512,
      environment: {
        EMAIL_TABLE_NAME: emailTable.tableName,
        TIMELINE_TABLE_NAME: timelineTable.tableName,
        FILES_BUCKET_NAME: filesBucket.bucketName,
        TASKS_TABLE_NAME: tasksTable.tableName,
        DEFAULT_BOARD_ID: 'default',
      },
      bundling: {
        minify: true,
        sourceMap: true,
        target: 'node20',
      },
    });

    emailTable.grantReadWriteData(apiHandler);
    timelineTable.grantReadWriteData(apiHandler);
    filesBucket.grantReadWrite(apiHandler);
    tasksTable.grantReadWriteData(apiHandler);

    const restApi = new apigateway.RestApi(this, 'TaskApi', {
      restApiName: 'cytern-task-api',
      defaultCorsPreflightOptions: {
        allowOrigins: apigateway.Cors.ALL_ORIGINS,
        allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
        allowHeaders: [...apigateway.Cors.DEFAULT_HEADERS, 'x-api-key'],
      },
      deployOptions: {
        stageName: 'prod',
        tracingEnabled: true,
        metricsEnabled: true,
        loggingLevel: apigateway.MethodLoggingLevel.INFO,
        dataTraceEnabled: false,
      },
      endpointTypes: [apigateway.EndpointType.REGIONAL],
    });

    const lambdaIntegration = new apigateway.LambdaIntegration(apiHandler, {
      proxy: true,
    });

    // API Key（不在模板里硬编码 value；部署后用 aws cli 取出 includeValue）
    const apiKey = restApi.addApiKey('TaskApiKey', {
      apiKeyName: 'cytern-task-api-key',
    });

    const plan = restApi.addUsagePlan('TaskUsagePlan', {
      name: 'cytern-task-usage-plan',
      apiStages: [{ api: restApi, stage: restApi.deploymentStage }],
      throttle: { rateLimit: 50, burstLimit: 20 },
    });
    plan.addApiKey(apiKey);

    const requireKey = { apiKeyRequired: true };

    // /sendText
    const sendText = restApi.root.addResource('sendText');
    sendText.addMethod('POST', lambdaIntegration, requireKey);

    // /uploadFile  -> {url,key}  (PUT 到 url)
    const uploadFile = restApi.root.addResource('uploadFile');
    uploadFile.addMethod('POST', lambdaIntegration, requireKey);

    // /downloadFile?key=xxx -> {url}
    const downloadFile = restApi.root.addResource('downloadFile');
    downloadFile.addMethod('GET', lambdaIntegration, requireKey);

    // 邮件查询
    const emails = restApi.root.addResource('emails');
    emails.addMethod('GET', lambdaIntegration, requireKey);
    const emailDetail = emails.addResource('{emailId}');
    emailDetail.addMethod('GET', lambdaIntegration, requireKey);
    emailDetail.addMethod('PUT', lambdaIntegration, requireKey);

    // 任务（手动创建）
    const tasks = restApi.root.addResource('tasks');
    tasks.addMethod('GET', lambdaIntegration, requireKey);
    tasks.addMethod('POST', lambdaIntegration, requireKey);
    const taskDetail = tasks.addResource('{taskId}');
    taskDetail.addMethod('GET', lambdaIntegration, requireKey);
    taskDetail.addMethod('PUT', lambdaIntegration, requireKey);
    taskDetail.addMethod('DELETE', lambdaIntegration, requireKey);

    // 时间轴事项
    const timeline = restApi.root.addResource('timeline');
    const items = timeline.addResource('items');
    items.addMethod('GET', lambdaIntegration, requireKey);
    items.addMethod('POST', lambdaIntegration, requireKey);
    const item = items.addResource('{itemId}');
    item.addMethod('PUT', lambdaIntegration, requireKey);
    item.addMethod('DELETE', lambdaIntegration, requireKey);

    // 自定义域名：task.cytern.click -> API Gateway
    const domain = new apigateway.DomainName(this, 'TaskApiDomain', {
      domainName: apiDomainName,
      certificate: apiCert,
      endpointType: apigateway.EndpointType.REGIONAL,
      securityPolicy: apigateway.SecurityPolicy.TLS_1_2,
    });

    new apigateway.BasePathMapping(this, 'TaskApiBasePathMapping', {
      domainName: domain,
      restApi,
      stage: restApi.deploymentStage,
    });

    new route53.ARecord(this, 'TaskApiAliasRecord', {
      zone: hostedZone,
      recordName: apiDomainName,
      target: route53.RecordTarget.fromAlias(new route53Targets.ApiGatewayDomain(domain)),
    });

    new cdk.CfnOutput(this, 'TaskApiBaseUrl', {
      value: `https://${apiDomainName}`,
    });
    new cdk.CfnOutput(this, 'TaskApiKeyId', {
      value: apiKey.keyId,
    });
    new cdk.CfnOutput(this, 'FilesBucketName', {
      value: filesBucket.bucketName,
    });
    new cdk.CfnOutput(this, 'EmailsTableName', {
      value: emailTable.tableName,
    });
    new cdk.CfnOutput(this, 'TimelineTableName', {
      value: timelineTable.tableName,
    });
    new cdk.CfnOutput(this, 'TasksTableName', {
      value: tasksTable.tableName,
    });
  }
}
