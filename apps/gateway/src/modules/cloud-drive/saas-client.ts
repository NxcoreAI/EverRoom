/**
 * 走 SaaS 的云盘客户端：和 AListClient 同一接口，底层换成本地网关 → SaaS → 坚果云。
 * 凭证是桌面端登录云端的会话（Bearer accessToken），客户端零配置——SaaS 把云盘都配好。
 * 接口契约见 everroom_fa_saas 的 fa-cloud-drive.controller.ts。
 *
 * 为支撑多人高频纯 API 访问且不触发 429 阻断，内置四层保护：
 * 1. 目录列表与探活的进程内 TTL 缓存（60s）+ Singleflight 并发合并；
 * 2. 进程内匀速节流（默认最小间隔 200ms），避免单机突发打爆坚果云；
 * 3. 遇 429 / 上游瞬断自动带随机抖动的指数退避重试（支持 Retry-After），消化瞬时限流；
 * 4. get() 直接构造流式下载 URL，省去一次多余的 /fs/get 往返。
 */
import type { AListEntry } from "./alist-client.js";
import { CLOUD_DRIVE_ERROR_CODES, classifyUpstreamStatus } from "./contract.js";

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

export interface SaasCloudClientOptions {
  /** 目录与状态缓存 TTL（毫秒，默认 60s）。 */
  readonly cacheTtlMs?: number;
  /** 发往 SaaS 的最小请求间隔（毫秒，默认 200ms）。 */
  readonly minIntervalMs?: number;
  /** 遇到 429 时的最大重试次数（默认 4 次）。 */
  readonly maxRateLimitRetries?: number;
  /** 429 退避基础时长（毫秒，默认 1500ms）。 */
  readonly baseBackoffMs?: number;
  /** 测试注入 fetch 的缝。 */
  readonly fetchImpl?: typeof fetch;
}

const REQUEST_TIMEOUT_MS = 60_000;

/** 云端按契约回的错误码：原样带上来，工具层据此决定能不能重试。 */
interface CloudDriveErrorDto {
  readonly code?: unknown;
  readonly message?: unknown;
}

interface CacheEntry<T> {
  readonly value: T;
  readonly expiresAt: number;
}

/** 进程级共享的节流、退避与目录缓存（同一网关内多个 CloudDriveService/工具调用共享）。 */
class SaasRequestCoordinator {
  private readonly listCache = new Map<string, CacheEntry<AListEntry[]>>();
  private readonly listInFlight = new Map<string, Promise<AListEntry[]>>();
  private readonly meCache = new Map<string, CacheEntry<string>>();
  private readonly meInFlight = new Map<string, Promise<string>>();
  private nextAllowedAt = 0;
  private queue: Promise<void> = Promise.resolve();

  getCachedList(key: string): AListEntry[] | null {
    const hit = this.listCache.get(key);
    if (!hit) return null;
    if (Date.now() > hit.expiresAt) {
      this.listCache.delete(key);
      return null;
    }
    return hit.value;
  }

  setCachedList(key: string, entries: AListEntry[], ttlMs: number): void {
    if (ttlMs <= 0) return;
    if (this.listCache.size > 1_000) {
      const oldest = this.listCache.keys().next().value;
      if (oldest !== undefined) this.listCache.delete(oldest);
    }
    this.listCache.set(key, { value: entries, expiresAt: Date.now() + ttlMs });
  }

  invalidateDir(base: string, dirPath: string): void {
    const normalized = dirPath.trim().replace(/\/+$/, "") || "/";
    this.listCache.delete(`${base}:${normalized}`);
  }

  getListInFlight(key: string): Promise<AListEntry[]> | undefined {
    return this.listInFlight.get(key);
  }

  setListInFlight(key: string, task: Promise<AListEntry[]>): void {
    this.listInFlight.set(key, task);
  }

  deleteListInFlight(key: string): void {
    this.listInFlight.delete(key);
  }

  getCachedMe(base: string): string | null {
    const hit = this.meCache.get(base);
    if (!hit) return null;
    if (Date.now() > hit.expiresAt) {
      this.meCache.delete(base);
      return null;
    }
    return hit.value;
  }

  setCachedMe(base: string, username: string, ttlMs: number): void {
    if (ttlMs <= 0) return;
    this.meCache.set(base, { value: username, expiresAt: Date.now() + ttlMs });
  }

  getMeInFlight(base: string): Promise<string> | undefined {
    return this.meInFlight.get(base);
  }

  setMeInFlight(base: string, task: Promise<string>): void {
    this.meInFlight.set(base, task);
  }

  deleteMeInFlight(base: string): void {
    this.meInFlight.delete(base);
  }

  /** 收到 429 时推迟全进程后续请求，避免并发请求继续撞限流窗口。 */
  noteCooldown(cooldownMs: number): void {
    const target = Date.now() + cooldownMs;
    if (target > this.nextAllowedAt) this.nextAllowedAt = target;
  }

  /** 按最小间隔排队放行请求。 */
  schedule<T>(minIntervalMs: number, fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const now = Date.now();
      const waitMs = Math.max(0, this.nextAllowedAt - now);
      if (waitMs > 0) {
        await sleep(waitMs);
      }
      if (minIntervalMs > 0) {
        this.nextAllowedAt = Math.max(this.nextAllowedAt, Date.now() + minIntervalMs);
      }
    });
    this.queue = run.catch(() => undefined);
    return run.then(fn);
  }

  clear(): void {
    this.listCache.clear();
    this.listInFlight.clear();
    this.meCache.clear();
    this.meInFlight.clear();
    this.nextAllowedAt = 0;
  }
}

const sharedCoordinator = new SaasRequestCoordinator();

/** 测试用：清空 SaaS 客户端共享缓存与限流状态。 */
export function resetSaasCloudClientStateForTests(): void {
  sharedCoordinator.clear();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const seconds = Number(headerValue.trim());
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, 30_000);
  }
  const dateMs = Date.parse(headerValue);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(delta, 30_000);
  }
  return null;
}

export class SaasCloudClient {
  private readonly base: string;
  private readonly headers: Record<string, string>;
  private readonly cacheTtlMs: number;
  private readonly minIntervalMs: number;
  private readonly maxRateLimitRetries: number;
  private readonly baseBackoffMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly coordinator: SaasRequestCoordinator;

  constructor(session: CloudDriveSessionLike, options: SaasCloudClientOptions = {}) {
    this.base = session.baseUrl.replace(/\/+$/, "");
    this.headers = { authorization: `Bearer ${session.accessToken}` };
    this.cacheTtlMs = options.cacheTtlMs ?? 60_000;
    this.minIntervalMs = options.minIntervalMs ?? 200;
    this.maxRateLimitRetries = options.maxRateLimitRetries ?? 4;
    this.baseBackoffMs = options.baseBackoffMs ?? 1_500;
    this.fetchImpl = options.fetchImpl ?? fetch;
    // 测试传入自定义 fetchImpl 时使用独立协调器，避免跨用例污染
    this.coordinator = options.fetchImpl ? new SaasRequestCoordinator() : sharedCoordinator;
  }

  private backoffDelayMs(attempt: number, retryAfterHeader: string | null): number {
    const headerMs = parseRetryAfterMs(retryAfterHeader);
    if (headerMs !== null) {
      const jitter = Math.floor(Math.random() * 400);
      return headerMs + jitter;
    }
    const exp = this.baseBackoffMs * Math.pow(2, attempt);
    const jitter = Math.floor(Math.random() * Math.max(200, exp * 0.3));
    return Math.min(exp + jitter, 20_000);
  }

  private async executeWithRetry(
    url: string,
    buildInit: (signal: AbortSignal) => RequestInit,
  ): Promise<Response> {
    let attempt = 0;
    while (true) {
      const response = await this.coordinator.schedule(this.minIntervalMs, async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        try {
          return await this.fetchImpl(url, buildInit(controller.signal));
        } finally {
          clearTimeout(timer);
        }
      });

      if (response.status === 429 && attempt < this.maxRateLimitRetries) {
        const delayMs = this.backoffDelayMs(attempt, response.headers.get("retry-after"));
        this.coordinator.noteCooldown(delayMs);
        await sleep(delayMs);
        attempt += 1;
        continue;
      }

      if ((response.status === 502 || response.status === 503 || response.status === 504) && attempt < 2) {
        const delayMs = this.backoffDelayMs(attempt, null);
        await sleep(delayMs);
        attempt += 1;
        continue;
      }

      return response;
    }
  }

  private async request(path: string, init: RequestInit & { query?: URLSearchParams }): Promise<unknown> {
    const url = `${this.base}${path}${init.query ? `?${init.query.toString()}` : ""}`;
    const response = await this.executeWithRetry(url, (signal) => {
      const requestInit: RequestInit = {
        method: init.method ?? "GET",
        headers: { ...this.headers, ...(init.headers ?? {}) },
        signal,
      };
      if (init.body !== undefined) requestInit.body = init.body;
      return requestInit;
    });

    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as CloudDriveErrorDto | null;
      const message =
        typeof payload?.message === "string" && payload.message
          ? payload.message
          : `云端云盘服务请求失败（${response.status}）`;
      const code =
        typeof payload?.code === "string" && payload.code
          ? payload.code
          : classifyUpstreamStatus(response.status);
      const error = new Error(message) as Error & { code: string; retryable: boolean; status: number };
      error.code = code;
      error.status = response.status;
      error.retryable =
        code === CLOUD_DRIVE_ERROR_CODES.upstream || code === CLOUD_DRIVE_ERROR_CODES.rateLimited;
      throw error;
    }
    if (response.status === 204) return null;
    return await response.json();
  }

  /** 连接测试：60s 缓存 + Singleflight 合并，避免切项目反复探活打坚果云。 */
  async me(): Promise<string> {
    const cached = this.coordinator.getCachedMe(this.base);
    if (cached !== null) return cached;
    const running = this.coordinator.getMeInFlight(this.base);
    if (running) return running;

    const task = (async () => {
      const status = (await this.request("/fa/cloud-drive/status", {
        method: "POST",
        body: JSON.stringify({}),
        headers: { "content-type": "application/json" },
      })) as CloudDriveStatusDto | null;
      if (!status || !status.configured) throw new Error("云端还没有配置云盘（坚果云）。请联系管理员开通。");
      if (!status.reachable) throw new Error(status.error ?? "云盘连不上。");
      const username = status.username ?? "";
      this.coordinator.setCachedMe(this.base, username, this.cacheTtlMs);
      return username;
    })().finally(() => {
      this.coordinator.deleteMeInFlight(this.base);
    });

    this.coordinator.setMeInFlight(this.base, task);
    return task;
  }

  async list(dirPath: string): Promise<AListEntry[]> {
    const normalized = dirPath.trim().replace(/\/+$/, "") || "/";
    const cacheKey = `${this.base}:${normalized}`;
    const cached = this.coordinator.getCachedList(cacheKey);
    if (cached) return cached;
    const running = this.coordinator.getListInFlight(cacheKey);
    if (running) return running;

    const task = (async () => {
      const payload = (await this.request("/fa/cloud-drive/fs/list", {
        method: "POST",
        body: JSON.stringify({ path: normalized }),
        headers: { "content-type": "application/json" },
      })) as CloudDriveListDto | null;
      const entries = Array.isArray(payload?.entries) ? payload.entries : [];
      this.coordinator.setCachedList(cacheKey, entries, this.cacheTtlMs);
      return entries;
    })().finally(() => {
      this.coordinator.deleteListInFlight(cacheKey);
    });

    this.coordinator.setListInFlight(cacheKey, task);
    return task;
  }

  async mkdir(dirPath: string): Promise<void> {
    const normalized = dirPath.trim().replace(/\/+$/, "") || "/";
    await this.request("/fa/cloud-drive/fs/mkdir", {
      method: "POST",
      body: JSON.stringify({ path: normalized }),
      headers: { "content-type": "application/json" },
    });
    const parent = normalized.slice(0, normalized.lastIndexOf("/")) || "/";
    this.coordinator.invalidateDir(this.base, parent);
  }

  /** 直接拼装流式下载地址，省去一次多余的 /fs/get（WebDAV PROPFIND）往返。 */
  async get(filePath: string): Promise<{ name: string; rawUrl: string }> {
    const normalized = filePath.trim().replace(/\/+/g, "/");
    const name = normalized.slice(normalized.lastIndexOf("/") + 1);
    return {
      name,
      rawUrl: `${this.base}/fa/cloud-drive/fs/raw?path=${encodeURIComponent(normalized)}`,
    };
  }

  async put(remotePath: string, buffer: Buffer): Promise<void> {
    const normalized = remotePath.trim().replace(/\/+/g, "/");
    await this.request("/fa/cloud-drive/fs/put", {
      method: "PUT",
      query: new URLSearchParams({ path: normalized }),
      headers: { "content-type": "application/octet-stream" },
      body: new Uint8Array(buffer),
    });
    const parent = normalized.slice(0, normalized.lastIndexOf("/")) || "/";
    this.coordinator.invalidateDir(this.base, parent);
  }

  async download(rawUrl: string): Promise<Buffer> {
    const response = await this.executeWithRetry(rawUrl, (signal) => ({
      method: "GET",
      headers: this.headers,
      signal,
    }));
    if (!response.ok) {
      const code = classifyUpstreamStatus(response.status);
      const error = new Error(`下载云盘文件失败：HTTP ${response.status}`) as Error & {
        code: string;
        retryable: boolean;
        status: number;
      };
      error.code = code;
      error.status = response.status;
      error.retryable =
        code === CLOUD_DRIVE_ERROR_CODES.upstream || code === CLOUD_DRIVE_ERROR_CODES.rateLimited;
      throw error;
    }
    return Buffer.from(await response.arrayBuffer());
  }
}
