/**
 * FA 数据 MCP 的端点。一条 JSON-RPC 消息走一次 POST，和网关里另外几处 MCP 服务的做法一样。
 * 走网关的全局令牌，不另开口子，不加新的监听端口。
 *
 * POST   /v1/mcp/fa   握手时返回 Mcp-Session-Id，之后的请求带回来。没握手直接调用也行。
 * DELETE /v1/mcp/fa   结束这个会话。
 */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import type { FaDataMcpHost } from "./host.js";

const JsonRpcMessage = Type.Object({
  jsonrpc: Type.Literal("2.0"),
}, { additionalProperties: true });

const Tag = ["fa-data-mcp", "mcp"];

function sessionKeyOf(headers: Record<string, unknown>): string | null {
  const value = headers["mcp-session-id"];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function faDataMcpRoutes(host: FaDataMcpHost): FastifyPluginAsyncTypebox {
  return async function routes(app) {
    app.post("/v1/mcp/fa", { schema: { tags: Tag, body: JsonRpcMessage } }, async (request, reply) => {
      const message = request.body as Record<string, unknown>;
      const given = sessionKeyOf(request.headers);
      const initializing = message.method === "initialize";
      // 握手时没带会话编号就发一个，每个客户端各用一个服务；其余时候没带就共用一个。
      const key = given ?? (initializing ? crypto.randomUUID() : "default");
      const messages = await host.exchange(key, message);
      if (given === null && initializing) reply.header("mcp-session-id", key);
      if (messages.length === 0) return reply.code(202).send();
      return reply.type("application/json").send(messages.length === 1 ? messages[0] : messages);
    });

    app.delete("/v1/mcp/fa", { schema: { tags: Tag } }, async (request, reply) => {
      const given = sessionKeyOf(request.headers);
      if (given) await host.closeSession(given);
      return reply.code(204).send();
    });
  };
}
