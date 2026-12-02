/**
 * 桌面端把云端登录态交给网关：登录后、刷新令牌后、登出时由主进程更新。
 * 网关只在内存里存一份，重启就没了；背景同步用这一份令牌调 SaaS。
 */
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { FaCloudClient } from "./sync.js";

export interface FaCloudSessionInput {
  baseUrl: string;
  accessToken: string;
  /** 登录账号的云端编号（users.id）。 */
  userId: string;
  /** 下载旧系统头像的本地地址和一次性口令；桌面端每次交登录态时一起给。不传时补头像只能报出要补多少。 */
  logoBaseUrl?: string;
  logoToken?: string;
}

const DEFAULT_TIMEOUT_MS = 30_000;

export class FaCloudSession {
  private current: FaCloudSessionInput | null = null;

  set(input: FaCloudSessionInput): void {
    this.current = {
      baseUrl: input.baseUrl.replace(/\/+$/, ""),
      accessToken: input.accessToken,
      userId: input.userId,
      ...(input.logoBaseUrl ? { logoBaseUrl: input.logoBaseUrl } : {}),
      ...(input.logoToken ? { logoToken: input.logoToken } : {}),
    };
  }

  clear(): void {
    this.current = null;
  }

  actorId(): string | null {
    return this.current?.userId ?? null;
  }

  connected(): boolean {
    return this.current !== null;
  }

  /** 原始登录态：网关自己的模块（比如把原件推到云端）直接拿令牌和地址用。 */
  currentSession(): FaCloudSessionInput | null {
    return this.current;
  }

  client(): FaCloudClient | null {
    const session = this.current;
    if (!session) return null;
    return httpClient(session);
  }

  /** 登录人在云端团队里的角色（user / admin / super_admin），`/fa/me` 拿。读不到返回 null，界面按普通成员处理。 */
  async role(): Promise<string | null> {
    const session = this.current;
    if (!session) return null;
    try {
      const me = await request<{ role?: unknown; userId?: unknown }>(session, "/me");
      return typeof me?.role === "string" ? me.role : null;
    } catch {
      return null;
    }
  }

  /**
   * 在职同事目录（姓名、英文名、职级、入职日期、账号编号）。全体在职成员都能调；
   * 同步用它定通讯录里留哪几行：人员档案表不区分在职，离职的档案行会一直在。
   */
  async directory(): Promise<FaDirectoryMember[]> {
    const session = this.current;
    if (!session) return [];
    return request<FaDirectoryMember[]>(session, "/team/directory");
  }
}

/** SaaS `GET /fa/team/directory` 的一行。 */
export interface FaDirectoryMember {
  userId: string;
  chineseName: string | null;
  englishName: string | null;
  title: string | null;
  joinedAt: string | null;
}

interface ApiError extends Error {
  status: number;
}

function apiError(status: number, message: string): ApiError {
  const error = new Error(message) as ApiError;
  error.status = status;
  return error;
}

async function request<T>(session: FaCloudSessionInput, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const hasBody = init.body !== undefined;
  const response = await fetch(`${session.baseUrl}/fa${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${session.accessToken}`,
      Accept: "application/json",
      ...(hasBody ? { "Content-Type": "application/json" } : {}),
    },
    ...(hasBody ? { body: JSON.stringify(init.body) } : {}),
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });
  const payload = await response.json().catch(() => null) as { data?: T; message?: unknown; error?: unknown; errors?: unknown } | null;
  if (response.status >= 400) {
    const base = typeof payload?.message === "string" ? payload.message
      : typeof payload?.error === "string" ? payload.error : `云端 FA 请求失败（${String(response.status)}）`;
    // 云端校验失败时会带逐个字段的原因：带上，出站箱的报错才说得出哪一列不对。
    const details = Array.isArray(payload?.errors)
      ? (payload.errors as Array<{ field?: unknown; message?: unknown }>)
        .map((item) => [item?.field, item?.message].filter((part): part is string => typeof part === "string" && Boolean(part)).join(": "))
        .filter(Boolean)
      : [];
    const message = details.length ? `${base}（${details.join("；")}）` : base;
    throw apiError(response.status, message.length > 300 ? `${message.slice(0, 300)}…` : message);
  }
  return payload?.data as T;
}

function httpClient(session: FaCloudSessionInput): FaCloudClient {
  return {
    list: async (resource, query) => {
      const params = new URLSearchParams(query);
      return request<{ items: Record<string, unknown>[]; total: number; page: number; pageSize: number }>(session, `/${resource}?${params.toString()}`);
    },
    get: (resource, id) => request<Record<string, unknown>>(session, `/${resource}/${encodeURIComponent(id)}`),
    create: (resource, body) => request<Record<string, unknown>>(session, `/${resource}`, { method: "POST", body }),
    update: (resource, id, body) => request<Record<string, unknown>>(session, `/${resource}/${encodeURIComponent(id)}`, { method: "PATCH", body }),
    remove: async (resource, id) => {
      await request<unknown>(session, `/${resource}/${encodeURIComponent(id)}`, { method: "DELETE" });
    },
    documentFile: (id) => requestBinary(session, `/deal-documents/${encodeURIComponent(id)}/file`),
    uploadDocumentFile: (id, fileName, buffer) => uploadBuffer(session, `/fa/deal-documents/${encodeURIComponent(id)}/file`, buffer, {
      "X-File-Name": encodeURIComponent(fileName),
    }),
  };
}

/**
 * 上传一段字节到云端，返回解析后的 data。用 node:http 而不是 fetch：
 * fetch 在配置了系统代理的环境里发 Buffer 请求体会报 UND_ERR_INVALID_ARG；
 * 这里按 URL 直连（云端是公网地址，本机代理不参与）。
 */
function uploadBuffer(
  session: FaCloudSessionInput,
  path: string,
  buffer: Buffer,
  extraHeaders: Record<string, string>,
): Promise<{ uploadId: string }> {
  const url = new URL(`${session.baseUrl}${path}`);
  return new Promise((resolve, reject) => {
    const requester = url.protocol === "https:" ? httpsRequest : httpRequest;
    const request = requester({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || (url.protocol === "https:" ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method: "POST",
      agent: false,
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
        "Content-Type": "application/pdf",
        "Content-Length": String(buffer.length),
        ...extraHeaders,
      },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => { chunks.push(chunk) });
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        type UploadPayload = { data?: { uploadId?: string }; message?: unknown; error?: unknown };
        let payload: UploadPayload | null = null;
        try { payload = JSON.parse(text) as UploadPayload } catch { payload = null }
        const status = response.statusCode ?? 0;
        if (status >= 400) {
          const message = typeof payload?.message === "string" && payload.message
            ? payload.message
            : typeof payload?.error === "string" ? payload.error : `云端上传失败（${String(status)}）`;
          reject(Object.assign(new Error(message), { status }));
          return;
        }
        resolve({ uploadId: String(payload?.data?.uploadId ?? "") });
      });
    });
    request.setTimeout(5 * 60_000, () => request.destroy(new Error("上传超时")));
    request.on("error", (error) => reject(new Error(`连不上云端（${(error as { code?: string }).code ?? error.message}）：${session.baseUrl}`)));
    request.end(buffer);
  });
}

/** 二进制下载：成功读出内容，失败按云端给的错误信息抛。 */
async function requestBinary(session: FaCloudSessionInput, path: string): Promise<{ buffer: Buffer; mime: string }> {
  const response = await fetch(`${session.baseUrl}/fa${path}`, {
    headers: { Authorization: `Bearer ${session.accessToken}` },
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { message?: unknown; error?: unknown } | null;
    const message = typeof body?.message === "string" && body.message
      ? body.message
      : typeof body?.error === "string" ? body.error : `云端文件下载失败（${String(response.status)}）`;
    throw Object.assign(new Error(message), { status: response.status });
  }
  return { buffer: Buffer.from(await response.arrayBuffer()), mime: response.headers.get("content-type") ?? "application/octet-stream" };
}

/** SaaS 的资源列表响应外面包着 data；create/update 返回的数据在 data 里。 */
export interface CloudPageShape {
  items: Record<string, unknown>[];
  total: number;
  page: number;
  pageSize: number;
}