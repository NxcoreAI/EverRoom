import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import type { RuntimeConfigManager } from "../../runtime-config.js";
import { proxyFetch } from "../../infrastructure/network/proxy-fetch.js";
import { AiRelaySessionStore, relaySlotSignature } from "./session.js";

const SessionBody = Type.Object({
  baseUrl: Type.String({ minLength: 1 }),
  token: Type.String({ minLength: 1 }),
  expiresAt: Type.String({ minLength: 1 }),
  proxyOrigin: Type.String({ minLength: 1 }),
  models: Type.Optional(Type.Object({
    primary: Type.Optional(Type.String({ minLength: 1 })),
    background: Type.Optional(Type.String({ minLength: 1 })),
    lite: Type.Optional(Type.String({ minLength: 1 })),
    cursorCompletion: Type.Optional(Type.String({ minLength: 1 })),
    vlm: Type.Optional(Type.String({ minLength: 1 })),
    // 生图模型随套餐下发；允许空串=未配置（image-gen 据此禁用生图）。
    image: Type.Optional(Type.String()),
    webSearch: Type.Optional(Type.String({ minLength: 1 })),
    embedding: Type.Optional(Type.String({ minLength: 1 })),
    embeddingDimensions: Type.Optional(Type.Integer({ minimum: 1 })),
  })),
});

function assertHttpUrl(value: string): void {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("not http(s)");
}

/** 返回第一个校验失败的标签；全部通过返回 null。 */
function validateSessionInput(body: { baseUrl: string; expiresAt: string; proxyOrigin: string }): string | null {
  try {
    assertHttpUrl(body.baseUrl);
  } catch {
    return "baseurl";
  }
  if (!Number.isFinite(Date.parse(body.expiresAt))) return "expiresat";
  try {
    assertHttpUrl(body.proxyOrigin);
  } catch {
    return "proxyorigin";
  }
  return null;
}

const HOP_BY_HOP_HEADERS = new Set([
  "host", "connection", "content-length", "authorization", "accept-encoding",
  "transfer-encoding", "keep-alive", "upgrade",
]);

/** 上游拒收时记的请求概要：看的是形状，不看内容。 */
function relayRequestSummary(body: unknown): Record<string, unknown> {
  const value = body && typeof body === "object" ? body as Record<string, unknown> : null;
  if (!value) return { shape: "not-object" };
  const messages = Array.isArray(value.messages) ? value.messages as Array<Record<string, unknown>> : [];
  const tools = Array.isArray(value.tools) ? value.tools as Array<Record<string, unknown>> : [];
  return {
    model: value.model,
    stream: value.stream,
    streamOptions: value.stream_options,
    maxTokens: value.max_tokens ?? value.max_completion_tokens,
    temperature: value.temperature,
    topP: value.top_p,
    thinking: value.thinking,
    reasoningEffort: value.reasoning_effort,
    toolChoice: value.tool_choice,
    parallelToolCalls: value.parallel_tool_calls,
    tools: tools.length,
    toolNames: tools.slice(0, 8).map((tool) => (tool.function as { name?: unknown } | undefined)?.name),
    extras: Object.keys(value).filter((key) => !["model", "messages", "stream", "stream_options", "max_tokens", "max_completion_tokens", "temperature", "top_p", "thinking", "reasoning_effort", "tools", "tool_choice", "parallel_tool_calls"].includes(key)),
    messageRoles: messages.map((message) => message.role).slice(-12),
    // 每条消息的内容形态：字符串，还是分片（分片里有哪几种 type）。图片一进来就是数组。
    messageShapes: messages.slice(-6).map((message) => Array.isArray(message.content)
      ? (message.content as Array<{ type?: unknown }>).map((part) => String(part?.type ?? "?"))
      : typeof message.content),
    contentType: typeof messages[messages.length - 1]?.content,
    emptyContents: messages.filter((message) => message.content === "" || message.content === null).length,
  };
}

/**
 * new-api 中转链路的 gateway 侧端点：
 * - 会话端点（仅桌面主进程调用）：接收 SaaS 签发的短期令牌，进程内存持有；
 *   变更后 refresh() 重发 runtime config onChange，让槽位重写即时生效。
 * - /ai-relay/* 透明代理：所有 LLM 消费方（agent runtime / VLM / 边车）经
 *   槽位重写指向这里，代理注入当前令牌转发给中转站。401/402 等上游状态码
 *   原样透传，额度耗尽对客户端可见。
 */
export function aiRelayRoutes(options: {
  sessions: AiRelaySessionStore;
  runtimeConfigManager: RuntimeConfigManager;
}): FastifyPluginAsyncTypebox {
  const { sessions, runtimeConfigManager } = options;
  return async (app) => {
    app.put("/v1/ai-relay/session", { schema: { tags: ["ai-relay"], body: SessionBody } }, async (request, reply) => {
      const invalid = validateSessionInput(request.body);
      if (invalid) {
        return reply.code(400).send({
          error: { message: `ai_relay_invalid_${invalid}`, type: "ai_relay_invalid_request", code: "ai_relay_invalid_request" },
        });
      }
      const next = { ...request.body };
      const previous = sessions.current();
      sessions.set(next);
      // 只有槽位重写相关字段（baseUrl→前缀 / proxyOrigin / models）变化才重发
      // runtime config：换 token/续期跳过——令牌由 /ai-relay 代理逐请求注入，
      // 槽位配置不受影响；无条件 refresh 会触发 agent 运行时热重载，abort
      // 进行中的 agent run（如 PPT 编排/落页）。
      if (!previous || relaySlotSignature(previous) !== relaySlotSignature(next)) {
        runtimeConfigManager.refresh();
      }
      return { ok: true, active: sessions.active() };
    });

    app.delete("/v1/ai-relay/session", { schema: { tags: ["ai-relay"] } }, async () => {
      sessions.clear();
      runtimeConfigManager.refresh();
      return { ok: true };
    });

    // 透明代理必须放大 bodyLimit：Fastify 默认 1MiB 会先于上游拒绝 VLM 的
    // base64 图请求（视觉截图经 downscaleForVlm 后 base64 可到 ~4MiB）。
    // 取 8MiB：覆盖缩图预算上限并留余量，与 clipper 整包上传（8MiB）同量级。
    app.all("/ai-relay/*", { bodyLimit: 8 * 1024 * 1024 }, async (request, reply) => {
      const session = sessions.current();
      if (!session) {
        return reply.code(503).send({
          error: { message: "AI relay session is not active", type: "ai_relay_not_ready", code: "ai_relay_not_ready" },
        });
      }
      const incoming = new URL(request.url, "http://relay.invalid");
      const suffix = `${incoming.pathname.slice("/ai-relay".length) || "/"}${incoming.search}`;
      let target: URL;
      try {
        target = new URL(suffix, session.baseUrl);
      } catch {
        return reply.code(502).send({
          error: { message: "AI relay target URL is invalid", type: "ai_relay_upstream_error", code: "ai_relay_upstream_error" },
        });
      }
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(request.headers)) {
        if (typeof value !== "string" || HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
        headers[key] = value;
      }
      headers.authorization = `Bearer ${session.token}`;
      const method = request.method.toUpperCase();
      const hasBody = method !== "GET" && method !== "HEAD";
      const controller = new AbortController();
      // 客户端断开时中断上游请求。不能监听 request.raw 的 close/destroyed：
      // fastify 5 消费完请求体即销毁该流（destroyed=true 且立即 close），每个
      // 正常请求都会在建连前被误判为断开并 abort 上游 fetch（表现为无限挂起）。
      // 改看响应流：响应未写完（writableEnded=false）就 close 才是真断开。
      reply.raw.on("close", () => {
        if (!reply.raw.writableEnded) controller.abort(new Error("client aborted"));
      });
      try {
        const upstream = await proxyFetch(target, {
          method,
          headers,
          ...(hasBody ? { body: JSON.stringify(request.body ?? null) } : {}),
          signal: controller.signal,
        });
        reply.code(upstream.status);
        const contentType = upstream.headers.get("content-type");
        if (contentType) reply.header("content-type", contentType);
        const requestId = upstream.headers.get("x-request-id");
        if (requestId) reply.header("x-request-id", requestId);
        // 上游拒收 4xx 时记一笔请求概要：不记正文，只记形状，够定位是哪一类字段它不认。
        if (upstream.status >= 400 && upstream.status < 500) {
          const summary = relayRequestSummary(request.body);
          // 排查用：NXCORE_AI_RELAY_DUMP_DIR 指向一个目录时，把被拒的请求原样落一份。
          const dumpDir = process.env.NXCORE_AI_RELAY_DUMP_DIR;
          if (dumpDir) {
            try {
              mkdirSync(dumpDir, { recursive: true });
              writeFileSync(join(dumpDir, `rejected-${String(Date.now())}.json`), JSON.stringify({ target: target.toString(), headers: Object.fromEntries(Object.entries(headers).filter(([k]) => k !== "authorization")), body: request.body ?? null }));
            } catch {
              // 写不出来不影响转发。
            }
          }
          request.log.warn({
            event: "ai_relay.upstream_rejected",
            status: upstream.status,
            requestId,
            path: target.pathname,
            ...summary,
            body: (await upstream.clone().text()).slice(0, 500),
          }, "ai relay upstream rejected request");
        }
        if (!upstream.body) return reply.send(await upstream.text());
        return reply.send(Readable.fromWeb(upstream.body as NodeWebReadableStream));
      } catch (error) {
        if (controller.signal.aborted) return reply;
        request.log.warn({
          event: "ai_relay.forward_failed",
          target: `${target.protocol}//${target.host}`,
          errorMessage: error instanceof Error ? error.message : String(error),
        }, "ai relay forward failed");
        return reply.code(502).send({
          error: {
            message: `AI relay request failed: ${error instanceof Error ? error.message : String(error)}`,
            type: "ai_relay_upstream_error",
            code: "ai_relay_upstream_error",
          },
        });
      }
    });
  };
}
