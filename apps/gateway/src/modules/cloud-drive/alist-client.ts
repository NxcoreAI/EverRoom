/**
 * AList OpenAPI v3 的薄客户端。云盘（坚果云等 WebDAV 源）由 SaaS 侧部署的 AList
 * 统一转成 REST，网关只认这一个入口。只包本项目用到的端点；错误统一抛 Error，
 * 由 service 层转成给界面和助手的失败结果。
 */

export interface AListEntry {
  readonly name: string;
  readonly isDir: boolean;
  readonly size: number;
  readonly modified: string | null;
  /** 预留：SaaS/WebDAV 透传的 etag，用于更精确的变更判定。 */
  readonly etag?: string | null;
}

interface AListEnvelope<T> {
  readonly code: number;
  readonly message: string;
  readonly data: T;
}

interface AListRawEntry {
  readonly name?: unknown;
  readonly is_dir?: unknown;
  readonly size?: unknown;
  readonly modified?: unknown;
}

interface AListListData {
  readonly content?: unknown;
}

interface AListGetData {
  readonly name?: unknown;
  readonly raw_url?: unknown;
  readonly sign?: unknown;
}

const REQUEST_TIMEOUT_MS = 30_000;

function envelopeError(payload: AListEnvelope<unknown>): string {
  return payload.message?.trim() || `AList 返回错误码 ${payload.code}`;
}

export class AListClient {
  private readonly base: string;

  constructor(
    baseUrl: string,
    private readonly token: string,
  ) {
    this.base = baseUrl.trim().replace(/\/+$/, "");
  }

  private async request(
    path: string,
    options: { method: string; body?: unknown; headers?: Record<string, string> },
  ): Promise<AListEnvelope<unknown>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const body =
        options.body === undefined
          ? undefined
          : typeof options.body === "string"
            ? options.body
            : JSON.stringify(options.body);
      const init: RequestInit = {
        method: options.method,
        headers: {
          authorization: this.token,
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...(options.headers ?? {}),
        },
        signal: controller.signal,
      };
      if (body !== undefined) init.body = body;
      const response = await fetch(`${this.base}${path}`, init);
      if (!response.ok) throw new Error(`AList 请求失败：HTTP ${response.status}`);
      const payload = (await response.json()) as AListEnvelope<unknown>;
      if (payload.code !== 200) throw new Error(envelopeError(payload));
      return payload;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 连接测试：令牌有效时返回 AList 里的用户名。 */
  async me(): Promise<string> {
    const payload = await this.request("/api/me", { method: "GET" });
    const data = payload.data as { username?: unknown } | null;
    return typeof data?.username === "string" && data.username ? data.username : "";
  }

  /** 列一个目录。depth 供建议扫描用，这里只返回单层。 */
  async list(dirPath: string): Promise<AListEntry[]> {
    const payload = await this.request("/api/fs/list", {
      method: "POST",
      body: { path: dirPath, page: 1, per_page: 0, refresh: false },
    });
    const data = payload.data as AListListData | null;
    if (!Array.isArray(data?.content)) return [];
    return data.content
      .map((raw: AListRawEntry): AListEntry | null => {
        if (typeof raw?.name !== "string" || !raw.name) return null;
        return {
          name: raw.name,
          isDir: raw.is_dir === true,
          size: typeof raw.size === "number" ? raw.size : 0,
          modified: typeof raw.modified === "string" && raw.modified ? raw.modified : null,
        };
      })
      .filter((entry): entry is AListEntry => entry !== null);
  }

  async mkdir(dirPath: string): Promise<void> {
    await this.request("/api/fs/mkdir", { method: "POST", body: { path: dirPath } });
  }

  /** 取文件信息（含直链签名）。目录会抛错。 */
  async get(filePath: string): Promise<{ name: string; rawUrl: string }> {
    const payload = await this.request("/api/fs/get", { method: "POST", body: { path: filePath } });
    const data = payload.data as AListGetData | null;
    const rawUrl = typeof data?.raw_url === "string" ? data.raw_url : "";
    const name = typeof data?.name === "string" ? data.name : "";
    if (!rawUrl) throw new Error("AList 没有返回这个文件的下载地址");
    return { name, rawUrl };
  }

  /** 上传（新建或覆盖）一个文件。 */
  async put(remotePath: string, buffer: Buffer): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(`${this.base}/api/fs/put`, {
        method: "PUT",
        headers: {
          authorization: this.token,
          "file-path": Buffer.from(remotePath, "utf8").toString("base64"),
          "content-type": "application/octet-stream",
          "content-length": String(buffer.byteLength),
        },
        body: new Uint8Array(buffer),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`AList 上传失败：HTTP ${response.status}`);
      const payload = (await response.json()) as AListEnvelope<unknown>;
      if (payload.code !== 200) throw new Error(envelopeError(payload));
    } finally {
      clearTimeout(timer);
    }
  }

  /** 按直链下载文件内容。 */
  async download(rawUrl: string): Promise<Buffer> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(rawUrl, { signal: controller.signal });
      if (!response.ok) throw new Error(`下载云盘文件失败：HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } finally {
      clearTimeout(timer);
    }
  }
}
