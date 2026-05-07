# SMTP Forwarder (SMTP → HTTP, C# + Docker)

该服务监听 SMTP（容器内 25 端口），收到邮件后：

1. 提取纯文本正文（优先 `text/plain`；若仅有 HTML，则将 HTML 转为纯文本）。
2. 如存在附件：逐个请求 `ATTACH_UPLOAD_URL` 获取 S3 预授权上传信息，然后 PUT 上传
   - 请求：`POST ATTACH_UPLOAD_URL`（JSON：`fileName/contentType/size`）
   - 响应：`{"url":"<presigned_put_url>","key":"temp/file1"}`
   - 之后对 `url` 执行 `PUT` 上传附件二进制
3. 生成转发正文：
   - 尝试将正文中出现的 `filename` / `contentId`（如 `cid:xxx`）替换为占位符：`${key}`
   - 无法定位时，在正文末尾追加附件清单（满足“附件放在末尾”）：`- filename => ${key}`
   - **最终转发内容仅包含文本，不包含附件二进制**
4. 以 JSON 方式 `POST` 到 `FORWARD_URL`。

## 环境变量

- `FORWARD_URL`：邮件转发 HTTP 地址（必填）
- `ATTACH_UPLOAD_URL`：附件上传 HTTP 地址（必填；如果你希望直接拒收带附件的邮件，可以不填并在代码里改策略）
- `HTTP_API_KEY`：如果你的 HTTP 服务启用了 `x-api-key`，则在这里配置

## Docker Compose

对外端口按你的要求映射为 **3333**（即 `3333 -> container:25`）。

```bash
docker compose up -d --build
docker compose logs -f
```
