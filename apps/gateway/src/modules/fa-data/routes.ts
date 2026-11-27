/**
 * FA 内容区的读写接口：/v1/fa/<资源名>，每张表一套列出、取一条、新增、修改、删除。
 * 路径、参数和返回的形状照 SaaS 的通用接口（那边是 /fa/<表名>，外面包一层 data）。
 * 列表：page、pageSize（默认 200，最多 2000）、q（模糊搜索）、sort、order，其余查询参数按列筛选取相等的。
 * 写入可以带两个请求头：x-nxcore-fa-source 写 agent 表示这次是助手写的；x-nxcore-fa-evidence 是依据的 JSON，做过 URL 编码。
 */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyReply, FastifyRequest } from "fastify";
import { Type } from "@sinclair/typebox";
import { sql } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { FaDataError, faDataHttpStatus } from "./errors.js";
import { FaDataService, type FaQuery, type FaWriteContext } from "./service.js";
import { ensureFaLocalData } from "./backfill.js";

export interface FaDataRouteOptions {
  /** 注入时钟，测试用。 */
  now?: () => Date;
}

const Name = Type.String({ minLength: 1, maxLength: 64 });
const ResourceParams = Type.Object({ resource: Name });
const RecordParams = Type.Object({ resource: Name, id: Name });
const Envelope = Type.Object({ data: Type.Unknown() });
const Body = Type.Object({ id: Type.String({ minLength: 1, maxLength: 128 }), title: Type.String({ minLength: 1, maxLength: 120 }) });
const Tag = ["fa-data"];

/** 请求头的值放不下中文，所以依据先做 URL 编码再放进来（桌面端这样做）；直接放 JSON 的也收。 */
function evidenceOf(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return JSON.parse(decodeURIComponent(raw)) as unknown;
  }
}

function contextOf(request: FastifyRequest): FaWriteContext {
  const source = request.headers["x-nxcore-fa-source"];
  const evidence = request.headers["x-nxcore-fa-evidence"];
  if (typeof evidence !== "string" || !evidence) return { source: source === "agent" ? "agent" : "human" };
  try {
    return { source: source === "agent" ? "agent" : "human", evidence: evidenceOf(evidence) };
  } catch {
    throw new FaDataError("invalid_value", "x-nxcore-fa-evidence 要是一段 JSON", "evidence");
  }
}

/** 领域错误映射成 404 / 405 / 409 / 422；其他错误交给全局错误处理。 */
function sendError(reply: FastifyReply, error: unknown): void {
  if (!(error instanceof FaDataError)) throw error;
  void reply.code(faDataHttpStatus(error.code)).send({
    error: error.code,
    message: error.message,
    field: error.field ?? null,
  });
}

export function faDataRoutes(db: GatewayDatabase, options: FaDataRouteOptions = {}): FastifyPluginAsyncTypebox {
  const service = new FaDataService(db, options.now);
  return async function routes(app) {
    app.get("/v1/fa/:resource", { schema: { tags: Tag, params: ResourceParams, response: { 200: Envelope } } }, async (request, reply) => {
      try {
        return { data: service.list(request.params.resource, request.query as FaQuery) };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.get("/v1/fa/:resource/:id", { schema: { tags: Tag, params: RecordParams, response: { 200: Envelope } } }, async (request, reply) => {
      try {
        return { data: service.get(request.params.resource, request.params.id) };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.post("/v1/fa/:resource", { schema: { tags: Tag, params: ResourceParams, body: Type.Unknown(), response: { 201: Envelope } } },
      async (request, reply) => {
        try {
          return reply.code(201).send({ data: service.create(request.params.resource, request.body, contextOf(request)) });
        } catch (error) {
          sendError(reply, error);
        }
      });

    app.patch("/v1/fa/:resource/:id", { schema: { tags: Tag, params: RecordParams, body: Type.Unknown(), response: { 200: Envelope } } },
      async (request, reply) => {
        try {
          return { data: service.update(request.params.resource, request.params.id, request.body, contextOf(request)) };
        } catch (error) {
          sendError(reply, error);
        }
      });

    app.delete("/v1/fa/:resource/:id", { schema: { tags: Tag, params: RecordParams, response: { 200: Envelope } } }, async (request, reply) => {
      try {
        service.remove(request.params.resource, request.params.id, contextOf(request));
        return { data: { id: request.params.id } };
      } catch (error) {
        sendError(reply, error);
      }
    });

    // 界面上新建或改名一个项目以后调用：房间已经在知识库登记好，这里只把新表那一行补上，简称跟着名字改。
    app.post("/v1/fa/rooms/sync", { schema: { tags: Tag, body: Body, response: { 201: Envelope } } }, async (request, reply) => {
      try {
        const body = request.body as { id?: string; title?: string };
        const id = typeof body.id === "string" ? body.id.trim() : "";
        const title = typeof body.title === "string" ? body.title.trim().slice(0, 120) : "";
        if (!id || !title) throw new FaDataError("invalid_value", "要写房间编号和项目名称", "title");
        const room = db.get(sql`select 1 from rooms where id = ${id} and deleted_at is null`);
        if (!room) throw new FaDataError("record_not_found", "这个房间还没有登记", "id");
        const at = options.now?.() ?? new Date();
        const copied = ensureFaLocalData(db, at, [id]);
        const actor = db.get(sql`select id from fa_profiles order by created_at, id limit 1`) as { id: string } | undefined;
        db.run(sql`update fa_projects set short_name = ${title}, updated_at = ${at.toISOString()}, updated_by = ${actor?.id ?? null}
          where room_id = ${id} and short_name <> ${title}`);
        return reply.code(201).send({ data: { id, title, created: copied.projects } });
      } catch (error) {
        sendError(reply, error);
      }
    });
  };
}
