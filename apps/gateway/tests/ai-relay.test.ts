import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDatabase } from "../src/infrastructure/database/client.js";
import { runtimeConfigStore } from "../src/infrastructure/database/schema.js";
import { aiRelayRoutes } from "../src/modules/ai-relay/routes.js";
import { AiRelaySessionStore } from "../src/modules/ai-relay/session.js";
import { RuntimeConfigManager } from "../src/runtime-config.js";
import { SecretStore } from "../src/security/secret-store.js";
import { auth } from "../src/server/auth.js";

const directories: string[] = [];
const databases: Array<{ close(): void }> = [];
const key = () => randomBytes(32).toString("base64url");

async function directory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "everroom-ai-relay-test-"));
  directories.push(path);
  return path;
}

afterEach(async () => {
  for (const database of databases.splice(0)) database.close();
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function sessionApp(options: { sessions: AiRelaySessionStore; refresh?: () => void; token?: string }) {
  const app = Fastify().withTypeProvider<TypeBoxTypeProvider>();
  const manager = { refresh: options.refresh ?? (() => undefined) } as unknown as RuntimeConfigManager;
  void app.register(async (instance) => {
    await instance.register(auth, { token: options.token ?? "gw-token-51" });
    await instance.register(aiRelayRoutes({ sessions: options.sessions, runtimeConfigManager: manager }));
  });
  return app;
}

async function managerWithPayload(payload: Record<string, unknown> | null, options?: {
  sessions?: AiRelaySessionStore;
  defaultPath?: string;
  models?: Record<string, string | number>;
}) {
  const root = await directory();
  await mkdir(join(root, "security"), { recursive: true });
  const database = createDatabase(join(root, "gateway.sqlite"), resolve("drizzle"));
  databases.push(database.sqlite);
  if (payload) {
    database.db.insert(runtimeConfigStore).values({
      source: "user",
      payload: payload as never,
      schemaVersion: 1,
      configVersion: 1,
      updatedAt: new Date(),
    }).run();
  }
  const sessions = options?.sessions ?? new AiRelaySessionStore();
  sessions.set({
    baseUrl: "https://relay.example.com",
    token: "sk-relay-51",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    proxyOrigin: "http://127.0.0.1:49152",
    models: options?.models ?? null,
  });
  const manager = new RuntimeConfigManager(
    database.db,
    new SecretStore(join(root, "security", "credentials.enc"), key()),
    options?.defaultPath ?? resolve("runtime-config.default.json"),
    null,
    () => {
      const session = sessions.current();
      return session ? { proxyOrigin: session.proxyOrigin, token: "gw-self-token-51", models: session.models ?? undefined } : null;
    },
  );
  return { manager, sessions };
}

describe("ai relay session store", () => {
  it("treats expired sessions as inactive", () => {
    const sessions = new AiRelaySessionStore();
    expect(sessions.active()).toBe(false);
    sessions.set({
      baseUrl: "https://relay.example.com",
      token: "sk-relay-51",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      proxyOrigin: "http://127.0.0.1:49152",
    });
    expect(sessions.active()).toBe(true);
    sessions.set({
      baseUrl: "https://relay.example.com",
      token: "sk-relay-51",
      expiresAt: new Date(Date.now() - 1_000).toISOString(),
      proxyOrigin: "http://127.0.0.1:49152",
    });
    expect(sessions.active()).toBe(false);
    sessions.clear();
    expect(sessions.active()).toBe(false);
  });
});

describe("ai relay session routes", () => {
  it("rejects unauthenticated requests, validates input, and refreshes runtime config", async () => {
    const sessions = new AiRelaySessionStore();
    const refresh = vi.fn();
    const app = sessionApp({ sessions, refresh });

    try {
      const unauthenticated = await app.inject({ method: "PUT", url: "/v1/ai-relay/session", payload: {} });
      expect(unauthenticated.statusCode).toBe(401);

      const invalid = await app.inject({
        method: "PUT",
        url: "/v1/ai-relay/session",
        headers: { authorization: "Bearer gw-token-51" },
        payload: { baseUrl: "not-a-url", token: "sk-51", expiresAt: new Date().toISOString(), proxyOrigin: "http://127.0.0.1:1" },
      });
      expect(invalid.statusCode).toBe(400);

      const ok = await app.inject({
        method: "PUT",
        url: "/v1/ai-relay/session",
        headers: { authorization: "Bearer gw-token-51" },
        payload: {
          baseUrl: "https://relay.example.com",
          token: "sk-relay-51",
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          proxyOrigin: "http://127.0.0.1:49152",
          models: {
            primary: "saas-main-x",
            lite: "saas-lite-z",
            embedding: "saas-embed-t",
            embeddingDimensions: 1024,
          },
        },
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({ ok: true, active: true });
      expect(refresh).toHaveBeenCalledTimes(1);
      // Fastify 响应/请求 schema 会剥未声明字段：models 必须完整落进会话。
      expect(sessions.current()).toMatchObject({
        baseUrl: "https://relay.example.com",
        models: {
          primary: "saas-main-x",
          lite: "saas-lite-z",
          embedding: "saas-embed-t",
          embeddingDimensions: 1024,
        },
      });

      const cleared = await app.inject({
        method: "DELETE",
        url: "/v1/ai-relay/session",
        headers: { authorization: "Bearer gw-token-51" },
      });
      expect(cleared.statusCode).toBe(200);
      expect(sessions.active()).toBe(false);
      expect(refresh).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
    }
  });

  it("skips runtime config refresh on token renewal when slot-relevant fields are unchanged", async () => {
    const sessions = new AiRelaySessionStore();
    const refresh = vi.fn();
    const app = sessionApp({ sessions, refresh });
    const headers = { authorization: "Bearer gw-token-51" };

    try {
      const session = {
        baseUrl: "https://relay.example.com",
        token: "sk-relay-51",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        proxyOrigin: "http://127.0.0.1:49152",
      };
      const activate = await app.inject({ method: "PUT", url: "/v1/ai-relay/session", headers, payload: session });
      expect(activate.statusCode).toBe(200);
      // 激活（含过期后重推）必须 refresh：槽位从未重写态切到代理出口。
      expect(refresh).toHaveBeenCalledTimes(1);

      // 每 20min 续期：只换 token/expiresAt——代理逐请求注入令牌，槽位配置
      // 不变，跳过 refresh，避免热重载 abort 进行中的 agent run。
      const renew = await app.inject({
        method: "PUT",
        url: "/v1/ai-relay/session",
        headers,
        payload: { ...session, token: "sk-relay-52", expiresAt: new Date(Date.now() + 120_000).toISOString() },
      });
      expect(renew.statusCode).toBe(200);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(sessions.current()?.token).toBe("sk-relay-52");

      // 槽位特征变化（SaaS 下发模型）仍触发 refresh。
      const modelsChange = await app.inject({
        method: "PUT",
        url: "/v1/ai-relay/session",
        headers,
        payload: { ...session, token: "sk-relay-53", models: { primary: "saas-main-x" } },
      });
      expect(modelsChange.statusCode).toBe(200);
      expect(refresh).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
    }
  });

  it("refreshes runtime config when an expired session is re-pushed with unchanged fields", async () => {
    const sessions = new AiRelaySessionStore();
    const refresh = vi.fn();
    const app = sessionApp({ sessions, refresh });
    const headers = { authorization: "Bearer gw-token-51" };
    const session = {
      baseUrl: "https://relay.example.com",
      token: "sk-relay-51",
      expiresAt: new Date(Date.now() - 1_000).toISOString(),
      proxyOrigin: "http://127.0.0.1:49152",
    };

    try {
      // 预置一条已过期的会话：current() 为空，槽位实际处于未重写态。
      sessions.set(session);
      const reactivated = await app.inject({
        method: "PUT",
        url: "/v1/ai-relay/session",
        headers,
        payload: { ...session, expiresAt: new Date(Date.now() + 60_000).toISOString() },
      });
      expect(reactivated.statusCode).toBe(200);
      expect(sessions.active()).toBe(true);
      // 过期会话在语义上是「未激活 → 激活」，槽位需要重新重写，必须 refresh。
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
});

describe("ai relay proxy", () => {
  async function withUpstream(handlers: Array<{ method: string; url: string; handler: (request: FastifyRequest, reply: FastifyReply) => unknown }>) {
    // bodyLimit 放宽：模拟真实中转站可收大 body；默认 1MiB 会在大图用例里
    // 提前断连，让代理侧表现为 502 而非上游语义。
    const upstream = Fastify({ bodyLimit: 16 * 1024 * 1024 });
    for (const item of handlers) {
      const registry = upstream as unknown as Record<string, ((url: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown) | undefined>;
      registry[item.method.toLowerCase()]?.(item.url, item.handler);
    }
    await upstream.listen({ port: 0, host: "127.0.0.1" });
    const address = upstream.server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    return { upstream, baseUrl: `http://127.0.0.1:${port}` };
  }

  it("forwards requests with the relay token and passes upstream status codes through", async () => {
    const captured: Array<{ auth: string | undefined; model: string | undefined }> = [];
    const { upstream, baseUrl } = await withUpstream([
      {
        method: "POST",
        url: "/v1/chat/completions",
        handler: async (request, reply) => {
          captured.push({
            auth: request.headers.authorization,
            model: (request.body as { model?: string } | undefined)?.model,
          });
          return reply.code(200).send({ choices: [{ message: { content: "ok" } }] });
        },
      },
      {
        method: "POST",
        url: "/v1/quota-exhausted",
        handler: async (_request, reply) => reply.code(402).send({ error: { message: "insufficient quota" } }),
      },
      {
        method: "GET",
        url: "/v1/models",
        handler: async (request, reply) => reply.send({ auth: request.headers.authorization, query: request.query }),
      },
    ]);

    const sessions = new AiRelaySessionStore();
    sessions.set({
      baseUrl,
      token: "sk-relay-51",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      proxyOrigin: "http://127.0.0.1:49152",
    });
    const app = sessionApp({ sessions });

    try {
      const completion = await app.inject({
        method: "POST",
        url: "/ai-relay/v1/chat/completions",
        headers: { authorization: "Bearer gw-token-51" },
        payload: { model: "qwen-plus", messages: [] },
      });
      expect(completion.statusCode).toBe(200);
      expect(completion.json()).toMatchObject({ choices: [{ message: { content: "ok" } }] });
      expect(captured[0]).toEqual({ auth: "Bearer sk-relay-51", model: "qwen-plus" });
      const quota = await app.inject({
        method: "POST",
        url: "/ai-relay/v1/quota-exhausted",
        headers: { authorization: "Bearer gw-token-51" },
        payload: {},
      });
      expect(quota.statusCode).toBe(402);
      expect(quota.json()).toMatchObject({ error: { message: "insufficient quota" } });

      const models = await app.inject({
        method: "GET",
        url: "/ai-relay/v1/models?group=pro",
        headers: { authorization: "Bearer gw-token-51" },
      });
      expect(models.statusCode).toBe(200);
      expect(models.json()).toMatchObject({ auth: "Bearer sk-relay-51", query: { group: "pro" } });
    } finally {
      await app.close();
      await upstream.close();
    }
  });

  it("returns 503 while no active session", async () => {
    const app = sessionApp({ sessions: new AiRelaySessionStore() });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/ai-relay/v1/chat/completions",
        headers: { authorization: "Bearer gw-token-51" },
        payload: { model: "qwen-plus" },
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ error: { code: "ai_relay_not_ready" } });
    } finally {
      await app.close();
    }
  });

  it("accepts multimodal image bodies beyond the Fastify default bodyLimit", async () => {
    // VLM 截图 base64 后可达数 MiB；代理 bodyLimit 过小会让 413 在本地网关
    // 先于上游发生（Fastify 默认 1MiB）。
    const { upstream, baseUrl } = await withUpstream([
      {
        method: "POST",
        url: "/v1/chat/completions",
        handler: async (request, reply) => {
          const body = request.body as { messages?: Array<{ content?: Array<{ image_url?: { url?: string } }> }> };
          const dataUrl = body.messages?.[0]?.content?.find((part) => "image_url" in part)?.image_url?.url ?? "";
          return reply.code(200).send({ choices: [{ message: { content: `image bytes: ${dataUrl.length}` } }] });
        },
      },
    ]);
    const sessions = new AiRelaySessionStore();
    sessions.set({
      baseUrl,
      token: "sk-relay-51",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      proxyOrigin: "http://127.0.0.1:49152",
    });
    const app = sessionApp({ sessions });
    try {
      // ~4.5MiB 的 base64 图（超过 Fastify 默认 1MiB，低于代理 8MiB 上限）。
      const imageBase64 = Buffer.alloc(3_400_000, 7).toString("base64");
      const response = await app.inject({
        method: "POST",
        url: "/ai-relay/v1/chat/completions",
        headers: { authorization: "Bearer gw-token-51" },
        payload: {
          model: "qwen3-vl-flash",
          messages: [{
            role: "user",
            content: [
              { type: "text", text: "describe" },
              { type: "image_url", image_url: { url: `data:image/png;base64,${imageBase64}` } },
            ],
          }],
        },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ choices: [{ message: { content: expect.stringContaining("image bytes:") } }] });
    } finally {
      await app.close();
      await upstream.close();
    }
  });
});

describe("runtime config relay slot rewrite", () => {
  it("rewrites built-in default LLM slots (model declared, no baseUrl) once the relay activates", async () => {
    const { manager } = await managerWithPayload(null);

    const snapshot = manager.snapshot(false);
    expect(snapshot.selectedSource).toBe("default");
    const slotOf = (name: string): Record<string, unknown> =>
      (snapshot.config as unknown as Record<string, Record<string, unknown> | undefined>)[name]!;
    // 内置 JSON 只声明 model：relay 激活即补齐代理出口与会话令牌，四要素
    // 直接完整（applyRuntimeConfig/inheritPrimaryDefaults 下游继承退化为兜底）。
    expect(slotOf("primary")).toMatchObject({
      model: "deepseek-v4-flash",
      baseUrl: "http://127.0.0.1:49152/ai-relay/v1",
      apiKey: "gw-self-token-51",
    });
    for (const slot of ["primary", "background", "cursorCompletion", "vlm", "webSearch"]) {
      expect(slotOf(slot).baseUrl).toBe("http://127.0.0.1:49152/ai-relay/v1");
      expect(slotOf(slot).apiKey).toBe("gw-self-token-51");
      expect(slotOf(slot).model).toBeTruthy();
      expect(slotOf(slot).provider).toBeTruthy();
    }
    const embedding = (slotOf("knowledge").embedding as Record<string, unknown>);
    expect(embedding).toMatchObject({
      model: "text-embedding-v4",
      baseUrl: "http://127.0.0.1:49152/ai-relay/v1",
      apiKey: "gw-self-token-51",
    });
    // asr 与 memory/knowledge 服务地址不重写：内置占位原样保留。
    expect(slotOf("asr")).toMatchObject({ baseUrl: "", apiKey: "" });
    expect(slotOf("memory")).toMatchObject({ baseUrl: "", apiKey: "" });
    expect(slotOf("knowledge").baseUrl).toBe("");
  });

  it("only rewrites slots that declare a model, even when a baseUrl is present", async () => {
    const root = await directory();
    const defaultPath = join(root, "runtime-config.custom.json");
    await writeFile(defaultPath, JSON.stringify({
      schemaVersion: 1,
      primary: { provider: "openai-compatible", model: "with-model", baseUrl: "https://legacy.example/v1", api: "openai-completions", apiKey: "legacy-key" },
      vlm: { provider: "openai-compatible", model: "", baseUrl: "https://legacy.example/v1", api: "openai-completions", apiKey: "legacy-key" },
    }));
    const { manager } = await managerWithPayload(null, { defaultPath });

    const snapshot = manager.snapshot(false);
    // 重写判定看 model 非空：无 model 的槽位即使带着旧 baseUrl 也不动。
    expect(snapshot.config.primary?.baseUrl).toBe("http://127.0.0.1:49152/ai-relay/v1");
    expect(snapshot.config.primary?.apiKey).toBe("gw-self-token-51");
    expect(snapshot.config.vlm?.baseUrl).toBe("https://legacy.example/v1");
    expect(snapshot.config.vlm?.apiKey).toBe("legacy-key");
  });

  it("does not rewrite when the user source is explicitly selected", async () => {
    const sessions = new AiRelaySessionStore();
    const { manager } = await managerWithPayload({
      schemaVersion: 1,
      primary: { provider: "openai-compatible", api: "openai-completions", model: "my-model", baseUrl: "https://api.my-provider.com/v1", apiKey: "my-key" },
    }, { sessions });

    const snapshot = manager.snapshot(false);
    expect(snapshot.selectedSource).toBe("user");
    expect(snapshot.config.primary?.baseUrl).toBe("https://api.my-provider.com/v1");
    expect(snapshot.config.primary?.apiKey).toBe("my-key");
  });

  it("stops rewriting once the session is cleared and refresh() re-resolves", async () => {
    const sessions = new AiRelaySessionStore();
    const { manager } = await managerWithPayload(null, { sessions });
    expect(manager.snapshot(false).config.primary?.baseUrl).toBe("http://127.0.0.1:49152/ai-relay/v1");

    // 生产路径：DELETE /v1/ai-relay/session 后由路由触发 refresh()。
    sessions.clear();
    manager.refresh();

    const snapshot = manager.snapshot(false);
    expect(snapshot.selectedSource).toBe("default");
    expect(snapshot.config.primary?.baseUrl).toBe("");
    expect(snapshot.config.primary?.apiKey).toBe("");
  });

  it("refresh() re-resolves and emits onChange", async () => {
    const { manager, sessions } = await managerWithPayload(null);
    const listener = vi.fn();
    const unsubscribe = manager.onChange(listener);
    sessions.clear();
    manager.refresh();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(manager.snapshot(false).config.primary?.apiKey).toBe("");
    unsubscribe();
  });
});

describe("runtime config relay plan models", () => {
  const planModels = {
    primary: "saas-main-x",
    background: "saas-bg-y",
    lite: "saas-lite-z",
    cursorCompletion: "saas-complete-w",
    vlm: "saas-vlm-v",
    webSearch: "saas-search-u",
    embedding: "saas-embed-t",
    embeddingDimensions: 1024,
  };

  it("overrides slot models with SaaS-issued plan models, building lite from primary", async () => {
    const { manager } = await managerWithPayload(null, { models: planModels });

    const snapshot = manager.snapshot(false);
    const slotOf = (name: string): Record<string, unknown> =>
      (snapshot.config as unknown as Record<string, Record<string, unknown> | undefined>)[name]!;
    expect(slotOf("primary")).toMatchObject({ model: "saas-main-x", baseUrl: "http://127.0.0.1:49152/ai-relay/v1", apiKey: "gw-self-token-51" });
    expect(slotOf("background").model).toBe("saas-bg-y");
    expect(slotOf("cursorCompletion").model).toBe("saas-complete-w");
    expect(slotOf("vlm").model).toBe("saas-vlm-v");
    expect(slotOf("webSearch").model).toBe("saas-search-u");
    // 内置 JSON 无 lite 槽位：SaaS 下发即从 primary 克隆结构换 model，
    // 四要素齐备（provider/api 继承 primary），lite 档随之可用。
    expect(slotOf("lite")).toMatchObject({
      provider: "openai",
      model: "saas-lite-z",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:49152/ai-relay/v1",
      apiKey: "gw-self-token-51",
    });
    const embedding = (slotOf("knowledge").embedding as Record<string, unknown>);
    expect(embedding).toMatchObject({ model: "saas-embed-t", dimensions: 1024 });
  });

  it("keeps built-in defaults for scenarios SaaS did not issue", async () => {
    const { manager } = await managerWithPayload(null, { models: { primary: "saas-main-x" } });

    const snapshot = manager.snapshot(false);
    expect(snapshot.config.primary?.model).toBe("saas-main-x");
    expect(snapshot.config.background?.model).toBe("deepseek-v4-flash");
    expect(snapshot.config.vlm?.model).toBe("qwen3-vl-flash");
    // 未下发 lite：保持内置未配置态，lite 档不可用。
    expect(snapshot.config.lite).toBeUndefined();
    const embedding = snapshot.config.knowledge?.embedding as Record<string, unknown> | undefined;
    expect(embedding?.model).toBe("text-embedding-v4");
    expect(embedding?.dimensions).toBeUndefined();
  });

  it("user-owned slots keep their own model while unset slots fall back to official", async () => {
    const { manager } = await managerWithPayload({
      schemaVersion: 1,
      primary: { provider: "openai-compatible", api: "openai-completions", model: "my-model", baseUrl: "https://api.my-provider.com/v1", apiKey: "my-key" },
    }, { models: planModels });

    const snapshot = manager.snapshot(false);
    expect(snapshot.selectedSource).toBe("user");
    // 用户槽位：SaaS 模型与中转重写均跳过，保持直连值。
    expect(snapshot.config.primary).toMatchObject({ model: "my-model", baseUrl: "https://api.my-provider.com/v1", apiKey: "my-key" });
    // 未配置槽位：回落官方——SaaS 下发 lite 模型并接中转出口。
    expect(snapshot.config.lite).toMatchObject({
      model: "saas-lite-z",
      baseUrl: "http://127.0.0.1:49152/ai-relay/v1",
      apiKey: "gw-self-token-51",
    });
  });

  it("falls back to built-in models once the session is cleared", async () => {
    const { manager, sessions } = await managerWithPayload(null, { models: planModels });
    expect(manager.snapshot(false).config.primary?.model).toBe("saas-main-x");
    expect(manager.snapshot(false).config.lite?.model).toBe("saas-lite-z");

    sessions.clear();
    manager.refresh();

    const snapshot = manager.snapshot(false);
    expect(snapshot.config.primary?.model).toBe("deepseek-v4-flash");
    expect(snapshot.config.lite).toBeUndefined();
  });

  it("mixes user-owned slots with official slots per slot", async () => {
    const { manager, sessions } = await managerWithPayload({
      schemaVersion: 1,
      primary: { provider: "openai-compatible", api: "openai-completions", model: "my-model", baseUrl: "https://api.my-provider.com/v1", apiKey: "my-key" },
      vlm: { provider: "openai-compatible", api: "openai-completions", model: "my-vlm", baseUrl: "https://api.my-provider.com/v1", apiKey: "my-key" },
    }, { models: planModels });

    let snapshot = manager.snapshot(false);
    // 用户槽位直连；未配置槽位（background/lite/cursorCompletion）走官方中转。
    expect(snapshot.config.primary?.baseUrl).toBe("https://api.my-provider.com/v1");
    expect(snapshot.config.vlm?.baseUrl).toBe("https://api.my-provider.com/v1");
    expect(snapshot.config.background?.model).toBe("saas-bg-y");
    expect(snapshot.config.background?.baseUrl).toBe("http://127.0.0.1:49152/ai-relay/v1");
    expect(snapshot.config.cursorCompletion?.model).toBe("saas-complete-w");

    // 中转会话失效后：官方槽位回内置未配置态，用户槽位不受影响。
    sessions.clear();
    manager.refresh();
    snapshot = manager.snapshot(false);
    expect(snapshot.config.primary?.baseUrl).toBe("https://api.my-provider.com/v1");
    expect(snapshot.config.background?.baseUrl).toBe("");
    // 快照同时暴露原始 user payload（未脱敏出口）。
    expect(snapshot.userConfig).toMatchObject({ primary: { model: "my-model" }, vlm: { model: "my-vlm" } });
  });

  it("inherits the generic connection for model-only scenario slots", async () => {
    const { manager } = await managerWithPayload({
      schemaVersion: 1,
      primary: { provider: "openai-compatible", api: "openai-completions", model: "my-model", baseUrl: "https://api.my-provider.com/v1", apiKey: "my-key" },
      background: { provider: "openai-compatible", model: "bg-model" },
      lite: { provider: "openai-compatible", model: "lite-model", baseUrl: "https://lite.example.com/v1", apiKey: "lite-key" },
    }, { models: planModels });

    const snapshot = manager.snapshot(false);
    expect(snapshot.selectedSource).toBe("user");
    // background 只存模型：连接整体继承通用模型（primary）。
    expect(snapshot.config.background).toMatchObject({
      model: "bg-model",
      provider: "openai-compatible",
      baseUrl: "https://api.my-provider.com/v1",
      apiKey: "my-key",
    });
    // lite 独立连接：不继承、也不被中转重写。
    expect(snapshot.config.lite).toMatchObject({
      model: "lite-model",
      baseUrl: "https://lite.example.com/v1",
      apiKey: "lite-key",
    });
  });

  it("exposes userConfig masked in redacted snapshots and null without a user source", async () => {
    const { manager } = await managerWithPayload({
      schemaVersion: 1,
      primary: { provider: "openai-compatible", api: "openai-completions", model: "my-model", baseUrl: "https://api.my-provider.com/v1", apiKey: "my-key" },
    });
    const redacted = manager.snapshot(true);
    expect(redacted.userConfig?.primary?.apiKey).toBe("********");
    expect(redacted.userConfig?.primary?.model).toBe("my-model");

    const { manager: emptyManager } = await managerWithPayload(null);
    expect(emptyManager.snapshot(true).userConfig).toBeNull();
  });
});

describe("runtime config user source masked preserve", () => {
  it("keeps the masked-preserve round-trip for the user source", async () => {
    const { manager } = await managerWithPayload({
      schemaVersion: 1,
      primary: { provider: "openai-compatible", api: "openai-completions", model: "my-model", baseUrl: "https://api.my-provider.com/v1", apiKey: "my-key" },
    });

    manager.set("user", {
      schemaVersion: 1,
      primary: { provider: "openai-compatible", api: "openai-completions", model: "my-model-renamed", baseUrl: "https://api.my-provider.com/v1", apiKey: "********" },
    });
    const primary = manager.snapshot(false).config.primary;
    expect(primary?.apiKey).toBe("my-key");
    expect(primary?.model).toBe("my-model-renamed");
  });
});
