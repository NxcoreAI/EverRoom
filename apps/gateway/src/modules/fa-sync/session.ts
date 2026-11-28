/**
 * 桌面端把云端登录态交给网关：登录后、刷新令牌后、登出时由主进程更新。
 * 网关只在内存里存一份，重启就没了；背景同步用这一份令牌调 SaaS。
 */
import type { FaCloudClient } from "./sync.js";

export interface FaCloudSessionInput {
  baseUrl: string;
  accessToken: string;
  /** 登录账号的云端编号（users.id）。 */
  userId: string;
}

const DEFAULT_TIMEOUT_MS = 30_000;

export class FaCloudSession {
  private current: FaCloudSessionInput | null = null;

  set(input: FaCloudSessionInput): void {
    this.current = { baseUrl: input.baseUrl.replace(/\/+$/, ""), accessToken: input.accessToken, userId: input.userId };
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
  const payload = await response.json().catch(() => null) as { data?: T; message?: unknown; error?: unknown } | null;
  if (response.status >= 400) {
    const message = typeof payload?.message === "string" ? payload.message
      : typeof payload?.error === "string" ? payload.error : `云端 FA 请求失败（${String(response.status)}）`;
    throw apiError(response.status, message);
  }
  return payload?.data as T;
}

function httpClient(session: FaCloudSessionInput): FaCloudClient {
  return {
    list: async (resource, query) => {
      const params = new URLSearchParams(query);
      return request<{ items: Record<string, unknown>[]; total: number; page: number; pageSize: number }>(session, `/${resource}?${params.toString()}`);
    },
    create: (resource, body) => request<Record<string, unknown>>(session, `/${resource}`, { method: "POST", body }),
    update: (resource, id, body) => request<Record<string, unknown>>(session, `/${resource}/${encodeURIComponent(id)}`, { method: "PATCH", body }),
    remove: async (resource, id) => {
      await request<unknown>(session, `/${resource}/${encodeURIComponent(id)}`, { method: "DELETE" });
    },
  };
}

/** SaaS 的资源列表响应外面包着 data；create/update 返回的数据在 data 里。 */
export interface CloudPageShape {
  items: Record<string, unknown>[];
  total: number;
  page: number;
  pageSize: number;
}