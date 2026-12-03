/**
 * 走 SaaS 的云盘客户端：和 AListClient 同一接口，底层换成本地网关 → SaaS → 坚果云。
 * 凭证是桌面端登录云端的会话（Bearer accessToken），客户端零配置——SaaS 把云盘都配好。
 * 接口契约见 everroom_fa_saas 的 fa-cloud-drive.controller.ts。
 */
import type { AListEntry } from "./alist-client.js";

/** 桌面端交给网关的云端登录态（fa-sync 的 FaCloudSession.currentSession()）。 */
export interface CloudDriveSessionLike {
  readonly baseUrl: string;
  readonly accessToken: string;
}

interface CloudDriveStatusDto {
  readonly configured: boolean;
  readonly reachable: boolean;
  readonly username: string | null;
  readonly error: string | null;
}

interface CloudDriveListDto {
  readonly entries: AListEntry[];
}

interface CloudDriveGetDto {
  readonly name: string;
  readonly rawUrl: string;
}

const REQUEST_TIMEOUT_MS = 60_000;

export class SaasCloudClient {
  private readonly base: string;

  constructor(session: CloudDriveSessionLike) {
    this.base = session.baseUrl.replace(/\/+$/, "");
    this.headers = { authorization: `Bearer ${session.accessToken}` };
  }

  private readonly headers: Record<string, string>;

  private async request(path: string, init: RequestInit & { query?: URLSearchParams }): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const url = `${this.base}${path}${init.query ? `?${init.query.toString()}` : ""}`;
      const requestInit: RequestInit = {
        method: init.method ?? "GET",
        headers: { ...this.headers, ...(init.headers ?? {}) },
        signal: controller.signal,
      };
      if (init.body !== undefined) requestInit.body = init.body;
      const response = await fetch(url, requestInit);
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { message?: unknown } | null;
        const message = typeof payload?.message === "string" && payload.message ? payload.message : `云端云盘服务请求失败（${response.status}）`;
        throw new Error(message);
      }
      if (response.status === 204) return null;
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  /** 连接测试：SaaS 的云盘状态探活，返回配置的 AList 用户名或空。 */
  async me(): Promise<string> {
    const status = (await this.request("/fa/cloud-drive/status", {
      method: "POST",
      body: JSON.stringify({}),
      headers: { "content-type": "application/json" },
    })) as CloudDriveStatusDto | null;
    if (!status || !status.configured) throw new Error("云端还没有配置云盘（坚果云）。请联系管理员开通。");
    if (!status.reachable) throw new Error(status.error ?? "云盘连不上。");
    return status.username ?? "";
  }

  async list(dirPath: string): Promise<AListEntry[]> {
    const payload = (await this.request("/fa/cloud-drive/fs/list", {
      method: "POST",
      body: JSON.stringify({ path: dirPath }),
      headers: { "content-type": "application/json" },
    })) as CloudDriveListDto | null;
    return Array.isArray(payload?.entries) ? payload.entries : [];
  }

  async mkdir(dirPath: string): Promise<void> {
    await this.request("/fa/cloud-drive/fs/mkdir", {
      method: "POST",
      body: JSON.stringify({ path: dirPath }),
      headers: { "content-type": "application/json" },
    });
  }

  /** rawUrl 是相对路径；客户端拼接后带 Bearer 下载。 */
  async get(filePath: string): Promise<{ name: string; rawUrl: string }> {
    const payload = (await this.request("/fa/cloud-drive/fs/get", {
      method: "POST",
      body: JSON.stringify({ path: filePath }),
      headers: { "content-type": "application/json" },
    })) as CloudDriveGetDto | null;
    if (!payload?.rawUrl) throw new Error("云端没有返回这个文件的下载地址。");
    return { name: payload.name ?? "", rawUrl: `${this.base}${payload.rawUrl}` };
  }

  async put(remotePath: string, buffer: Buffer): Promise<void> {
    await this.request("/fa/cloud-drive/fs/put", {
      method: "PUT",
      query: new URLSearchParams({ path: remotePath }),
      headers: { "content-type": "application/octet-stream" },
      body: new Uint8Array(buffer),
    });
  }

  async download(rawUrl: string): Promise<Buffer> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(rawUrl, { headers: this.headers, signal: controller.signal });
      if (!response.ok) throw new Error(`下载云盘文件失败：HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } finally {
      clearTimeout(timer);
    }
  }
}
