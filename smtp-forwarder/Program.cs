using System.Buffers;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using HtmlAgilityPack;
using MimeKit;
using SmtpServer;
using SmtpServer.ComponentModel;
using SmtpServer.Protocol;
using SmtpServer.Storage;

static string RequireEnv(string name)
{
    var v = Environment.GetEnvironmentVariable(name);
    if (string.IsNullOrWhiteSpace(v))
    {
        throw new InvalidOperationException($"缺少环境变量 {name}");
    }
    return v.Trim();
}

var forwardUrl = RequireEnv("FORWARD_URL");
var attachUploadUrl = RequireEnv("ATTACH_UPLOAD_URL");
var httpApiKey = Environment.GetEnvironmentVariable("HTTP_API_KEY")?.Trim();

var port = 25; // 容器内固定 25；宿主机端口由 docker 映射（你这里是 3333）

var options = new SmtpServerOptionsBuilder()
    .ServerName("smtp-forwarder")
    .Endpoint(builder => builder
        .Port(port))
    .Build();

var serviceProvider = new ServiceProvider();
serviceProvider.Add(new HttpForwardingMessageStore(forwardUrl, attachUploadUrl, httpApiKey));

var server = new SmtpServer.SmtpServer(options, serviceProvider);

using var cts = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) =>
{
    e.Cancel = true;
    cts.Cancel();
};

Console.WriteLine($"SMTP Forwarder started. Listening on 0.0.0.0:{port}");
Console.WriteLine($"FORWARD_URL={forwardUrl}");
Console.WriteLine($"ATTACH_UPLOAD_URL={attachUploadUrl}");
Console.WriteLine($"HTTP_API_KEY={(string.IsNullOrWhiteSpace(httpApiKey) ? "<empty>" : "<configured>")}");

await server.StartAsync(cts.Token);

sealed class HttpForwardingMessageStore : MessageStore
{
    private readonly string _forwardUrl;
    private readonly string _attachUploadUrl;
    private readonly string? _httpApiKey;
    private static readonly HttpClient _http = new()
    {
        Timeout = TimeSpan.FromSeconds(30),
    };

    public HttpForwardingMessageStore(string forwardUrl, string attachUploadUrl, string? httpApiKey)
    {
        _forwardUrl = forwardUrl;
        _attachUploadUrl = attachUploadUrl;
        _httpApiKey = string.IsNullOrWhiteSpace(httpApiKey) ? null : httpApiKey.Trim();
    }

    public override async Task<SmtpResponse> SaveAsync(
        ISessionContext context,
        IMessageTransaction transaction,
        ReadOnlySequence<byte> buffer,
        CancellationToken cancellationToken)
    {
        try
        {
            var message = await LoadMimeMessageAsync(buffer, cancellationToken);

            var text = ExtractText(message);

            // 处理附件：上传，得到 key，并做占位替换；附件列表追加到末尾
            var attachments = GetAttachments(message).ToList();
            var uploaded = new List<(string FileName, string? ContentId, string Key)>();

            foreach (var part in attachments)
            {
                var key = await UploadAttachmentAsync(part, cancellationToken);
                uploaded.Add((part.FileName ?? "unknown", part.ContentId, key));

                // “把占位key 放在邮件本来的位置中”：
                // 邮件正文通常无法严格定位附件出现位置，这里采用尽量贴近的规则：
                // 1) 如果正文中包含 filename 或 cid:contentId，则替换成 ${key}
                // 2) 否则不强行插入，最后通过附件清单追加到末尾（满足“附件就放在末尾”）
                var placeholder = "${" + key + "}";

                if (!string.IsNullOrWhiteSpace(part.FileName) && text.Contains(part.FileName!, StringComparison.OrdinalIgnoreCase))
                {
                    text = text.Replace(part.FileName!, placeholder, StringComparison.OrdinalIgnoreCase);
                }

                if (!string.IsNullOrWhiteSpace(part.ContentId))
                {
                    var cid = "cid:" + part.ContentId;
                    if (text.Contains(cid, StringComparison.OrdinalIgnoreCase))
                    {
                        text = text.Replace(cid, placeholder, StringComparison.OrdinalIgnoreCase);
                    }
                }
            }

            if (uploaded.Count > 0)
            {
                var sb = new StringBuilder(text);
                sb.AppendLine();
                sb.AppendLine();
                sb.AppendLine("----");
                sb.AppendLine("附件（已上传，占位符可用）：");
                foreach (var a in uploaded)
                {
                    sb.AppendLine($"- {a.FileName} => ${{{a.Key}}}");
                }
                text = sb.ToString();
            }

            var payload = new ForwardPayload
            {
                From = message.From.ToString(),
                To = message.To.ToString(),
                Cc = message.Cc.ToString(),
                Subject = message.Subject ?? "",
                Body = text,
                Text = text,
                Content = text,
                MessageId = message.MessageId ?? "",
                Date = message.Date.ToUniversalTime(),
            };

            using var req = new HttpRequestMessage(HttpMethod.Post, _forwardUrl)
            {
                Content = JsonContent.Create(payload)
            };
            AddApiKey(req);

            using var resp = await _http.SendAsync(req, cancellationToken);
            if (!resp.IsSuccessStatusCode)
            {
                var respText = await SafeReadBodyAsync(resp, cancellationToken);
                Console.Error.WriteLine($"Forward failed: {(int)resp.StatusCode} {resp.ReasonPhrase} {respText}");
                // 451: temporary failure -> 发件方可重试
                return new SmtpResponse(SmtpReplyCode.MailboxUnavailable, "Forward HTTP failed");
            }

            Console.WriteLine($"Forwarded: from={payload.From} subject={payload.Subject} attachments={uploaded.Count}");
            return SmtpResponse.Ok;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex);
            return new SmtpResponse(SmtpReplyCode.MailboxUnavailable, "Internal error");
        }
    }

    private static async Task<MimeMessage> LoadMimeMessageAsync(ReadOnlySequence<byte> buffer, CancellationToken ct)
    {
        await using var ms = new MemoryStream();
        foreach (var segment in buffer)
        {
            await ms.WriteAsync(segment, ct);
        }
        ms.Position = 0;
        return await MimeMessage.LoadAsync(ms, ct);
    }

    private static string ExtractText(MimeMessage message)
    {
        if (!string.IsNullOrWhiteSpace(message.TextBody))
        {
            return message.TextBody!;
        }

        if (!string.IsNullOrWhiteSpace(message.HtmlBody))
        {
            return HtmlToText(message.HtmlBody!);
        }

        // 兜底：遍历寻找第一个 text/plain 或 text/html
        var textPart = message.BodyParts.OfType<TextPart>()
            .FirstOrDefault(p => p.IsPlain) ??
            message.BodyParts.OfType<TextPart>().FirstOrDefault(p => p.IsHtml);

        if (textPart is null)
        {
            return "";
        }

        return textPart.IsPlain ? (textPart.Text ?? "") : HtmlToText(textPart.Text ?? "");
    }

    private static string HtmlToText(string html)
    {
        var doc = new HtmlDocument();
        doc.LoadHtml(html);
        var text = doc.DocumentNode.InnerText ?? "";
        // 简单清理多余空白
        text = WebUtility.HtmlDecode(text);
        text = text.Replace("\r\n", "\n").Replace("\r", "\n");
        while (text.Contains("\n\n\n"))
        {
            text = text.Replace("\n\n\n", "\n\n");
        }
        return text.Trim();
    }

    private static IEnumerable<MimePart> GetAttachments(MimeMessage message)
    {
        foreach (var entity in message.BodyParts)
        {
            if (entity is MimePart part)
            {
                // 跳过纯文本/HTML正文
                if (part is TextPart)
                {
                    continue;
                }

                // 附件或内联资源（例如图片）都当作“需要上传并占位”的二进制
                var isAttachment = part.IsAttachment ||
                                   string.Equals(part.ContentDisposition?.Disposition, "attachment", StringComparison.OrdinalIgnoreCase) ||
                                   string.Equals(part.ContentDisposition?.Disposition, "inline", StringComparison.OrdinalIgnoreCase);

                if (isAttachment)
                {
                    yield return part;
                }
            }
        }
    }

    private async Task<string> UploadAttachmentAsync(MimePart part, CancellationToken ct)
    {
        await using var contentStream = new MemoryStream();
        await part.Content.DecodeToAsync(contentStream, ct);
        var bytes = contentStream.ToArray();

        // 上传流程（按你的描述）：
        // 1) POST 到 ATTACH_UPLOAD_URL，获取 S3 预授权 URL + key
        //    响应示例：{"url":"https://...","key":"temp/file1"}
        // 2) PUT 文件二进制到 url
        var fileName = string.IsNullOrWhiteSpace(part.FileName) ? "file" : part.FileName!;
        var contentType = part.ContentType?.MimeType ?? "application/octet-stream";

        PresignResult? presign = null;

        // 方式 A：POST JSON 元数据（默认）
        using (var presignReq = new HttpRequestMessage(HttpMethod.Post, _attachUploadUrl)
        {
            Content = JsonContent.Create(new
            {
                fileName,
                contentType,
                size = bytes.Length
            })
        })
        {
            AddApiKey(presignReq);
            using var presignResp = await _http.SendAsync(presignReq, ct);
            var presignBody = await SafeReadBodyAsync(presignResp, ct);
            if (presignResp.IsSuccessStatusCode)
            {
                presign = TryParsePresignFromJson(presignBody);
            }
            else
            {
                Console.Error.WriteLine($"Presign (json) failed: {(int)presignResp.StatusCode} {presignResp.ReasonPhrase} {presignBody}");
            }
        }

        // 方式 B：POST + querystring（兼容某些后端）
        if (presign is null || string.IsNullOrWhiteSpace(presign.Url) || string.IsNullOrWhiteSpace(presign.Key))
        {
            var qs = $"?fileName={Uri.EscapeDataString(fileName)}&contentType={Uri.EscapeDataString(contentType)}&size={bytes.Length}";
            using var presignReq2 = new HttpRequestMessage(HttpMethod.Post, _attachUploadUrl.TrimEnd('/') + qs);
            AddApiKey(presignReq2);
            using var presignResp2 = await _http.SendAsync(presignReq2, ct);
            var presignBody2 = await SafeReadBodyAsync(presignResp2, ct);
            if (presignResp2.IsSuccessStatusCode)
            {
                presign = TryParsePresignFromJson(presignBody2);
            }
            else
            {
                Console.Error.WriteLine($"Presign (query) failed: {(int)presignResp2.StatusCode} {presignResp2.ReasonPhrase} {presignBody2}");
            }
        }

        if (presign is null || string.IsNullOrWhiteSpace(presign.Url) || string.IsNullOrWhiteSpace(presign.Key))
        {
            Console.Error.WriteLine("Presign response invalid (missing url/key)");
            throw new InvalidOperationException("Presign response invalid");
        }

        using var putReq = new HttpRequestMessage(HttpMethod.Put, presign.Url)
        {
            Content = new ByteArrayContent(bytes)
        };
        putReq.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue(contentType);

        using var putResp = await _http.SendAsync(putReq, ct);
        var putBody = await SafeReadBodyAsync(putResp, ct);
        if (!putResp.IsSuccessStatusCode)
        {
            Console.Error.WriteLine($"Upload(PUT) failed: {(int)putResp.StatusCode} {putResp.ReasonPhrase} {putBody}");
            throw new InvalidOperationException("Upload(PUT) failed");
        }
        return presign.Key!;
    }

    private void AddApiKey(HttpRequestMessage req)
    {
        if (!string.IsNullOrWhiteSpace(_httpApiKey))
        {
            req.Headers.TryAddWithoutValidation("x-api-key", _httpApiKey);
        }
    }

    private sealed class PresignResult
    {
        public string? Url { get; set; }
        public string? Key { get; set; }
    }

    private static PresignResult? TryParsePresignFromJson(string body)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
            {
                return null;
            }

            var r = new PresignResult();
            if (doc.RootElement.TryGetProperty("url", out var urlEl) && urlEl.ValueKind == JsonValueKind.String)
            {
                r.Url = urlEl.GetString();
            }
            if (doc.RootElement.TryGetProperty("key", out var keyEl) && keyEl.ValueKind == JsonValueKind.String)
            {
                r.Key = keyEl.GetString();
            }

            return r;
        }
        catch
        {
            // ignore
        }

        return null;
    }


    private static async Task<string> SafeReadBodyAsync(HttpResponseMessage resp, CancellationToken ct)
    {
        try
        {
            return await resp.Content.ReadAsStringAsync(ct);
        }
        catch
        {
            return "";
        }
    }

    private sealed class ForwardPayload
    {
        public string From { get; set; } = "";
        public string To { get; set; } = "";
        public string Cc { get; set; } = "";
        public string Subject { get; set; } = "";
        public string Body { get; set; } = "";
        public string Text { get; set; } = "";
        public string Content { get; set; } = "";
        public string MessageId { get; set; } = "";
        public DateTimeOffset Date { get; set; }
    }
}
