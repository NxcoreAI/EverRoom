/**
 * 云盘 MCP 的端点。一条 JSON-RPC 消息走一次 POST，和 agent-schedules 一样是无状态写法。
 * 走网关的全局令牌。
 *
 * POST /v1/mcp/cloud-drive
 */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import type { CloudDriveService } from "./service.js";
import { CLOUD_DRIVE_INSTRUCTIONS, CLOUD_DRIVE_TOOLS, executeCloudDriveTool } from "./tools.js";

const JsonRpcBody = Type.Object({
  jsonrpc: Type.Optional(Type.Literal("2.0")),
  id: Type.Optional(Type.Union([Type.String(), Type.Integer()])),
  method: Type.String(),
  params: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

function result(id: string | number | undefined, value: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result: value };
}

function error(id: string | number | undefined, code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

export function cloudDriveMcpRoutes(service: CloudDriveService): FastifyPluginAsyncTypebox {
  return async function routes(app) {
    app.post(
      "/v1/mcp/cloud-drive",
      { schema: { tags: ["cloud-drive", "mcp"], body: JsonRpcBody } },
      async (request) => {
        const { id, method, params } = request.body;
        try {
          if (method === "initialize") {
            return result(id, {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "everroom-cloud-drive", version: "1.0.0" },
              instructions: CLOUD_DRIVE_INSTRUCTIONS,
            });
          }
          if (method === "notifications/initialized") return {};
          if (method === "tools/list") {
            return result(id, {
              tools: CLOUD_DRIVE_TOOLS.map((tool) => ({
                name: tool.name,
                title: tool.title,
                description: tool.description,
                inputSchema: tool.inputSchema,
                annotations: {
                  readOnlyHint: tool.name === "cloud_drive_status" || tool.name === "cloud_drive_list" || tool.name === "cloud_drive_mount_info",
                  destructiveHint: tool.name === "cloud_drive_write",
                  idempotentHint: false,
                  openWorldHint: true,
                },
              })),
            });
          }
          if (method !== "tools/call") return error(id, -32601, `Unsupported MCP method: ${method}`);
          const name = typeof params?.name === "string" ? params.name : "";
          const args = (params?.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
          const outcome = await executeCloudDriveTool(service, name, args, { kind: "http" });
          return result(id, {
            content: [{ type: "text", text: outcome.text }],
            isError: !outcome.ok,
          });
        } catch (cause) {
          return error(id, -32000, cause instanceof Error ? cause.message : String(cause));
        }
      },
    );
  };
}
