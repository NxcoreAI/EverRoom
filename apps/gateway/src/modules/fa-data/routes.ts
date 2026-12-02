/**
 * FA 内容区的读写接口：/v1/fa/<资源名>，每张表一套列出、取一条、新增、修改、删除。
 * 路径、参数和返回的形状照 SaaS 的通用接口（那边是 /fa/<表名>，外面包一层 data）。
 * 列表：page、pageSize（默认 200，最多 2000）、q（模糊搜索）、sort、order，其余查询参数按列筛选取相等的。
 * actor 不对应表，只有列出这一种读法：本地当前用户和他的角色，最多一行。界面从这里知道他是不是超级管理员，不靠同事表的排序。
 * 写入可以带两个请求头：x-nxcore-fa-source 写 agent 表示这次是助手写的；x-nxcore-fa-evidence 是依据的 JSON，做过 URL 编码。
 */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyReply, FastifyRequest } from "fastify";
import { Type } from "@sinclair/typebox";
import { sql } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { actorOf } from "./actor.js";
import type { FaDb } from "./rows.js";
import { FaDataError, faDataHttpStatus } from "./errors.js";
import { canDeleteRows, localRoleOf } from "./actor.js";
import { FaDataService, type FaQuery, type FaWriteContext } from "./service.js";
import { collectAccountData } from "./account-export.js";
import { ensureFaLocalData } from "./backfill.js";

export interface FaDataRouteOptions {
  /** 注入时钟，测试用。 */
  now?: () => Date;
  /** 删掉带房间的机构、投资人时，房间跟着删。删房间归知识库模块，组合根把它交进来。 */
  retireRoom?: (roomId: string) => void;
  /** 同一份服务交给别的模块用（同步模块在这里挂写入观察点），不传就自己建一个。 */
  service?: FaDataService;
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
  const service = options.service ?? new FaDataService(db, options.now, options.retireRoom ? { retireRoom: options.retireRoom } : {});
  return async function routes(app) {
    // 账号数据导出：本机 FA 的业务行打包成 JSON，设置页点“删除账号数据”以前先给用户一份。
    app.get("/v1/fa/account-export", { schema: { tags: Tag, response: { 200: Envelope } } }, async () => {
      return { data: collectAccountData(db as unknown as Parameters<typeof collectAccountData>[0]) };
    });
    // 写死的路径排在通用的 /v1/fa/:resource 前面也能匹配。
    app.get("/v1/fa/actor", { schema: { tags: Tag, response: { 200: Envelope } } }, async () => {
      const actor = service.actor();
      return {
        data: {
          items: actor ? [{ id: actor.id, name: actor.name, super_admin: actor.superAdmin, role: localRoleOf(db as unknown as FaDb), can_delete: canDeleteRows(db as unknown as FaDb) }] : [],
          total: actor ? 1 : 0,
          page: 1,
          pageSize: 1,
        },
      };
    });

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

    // 看板里拖了一张卡片：换列改状态、同一列只调排位。原因由界面在拖之前问好，一起送进来。
    app.patch("/v1/fa/board/deals/:id", { schema: { tags: Tag, params: Type.Object({ id: Name }), body: Type.Unknown(), response: { 200: Envelope } } },
      async (request, reply) => {
        try {
          const body = request.body as { column?: unknown; rank?: unknown; reason?: unknown };
          const column = Number(body.column);
          const rank = Number(body.rank);
          if (!Number.isInteger(column) || !Number.isInteger(rank)) throw new FaDataError("invalid_value", "要写列号和位置", "column");
          const reason = typeof body.reason === "string" ? body.reason.slice(0, 300) : undefined;
          return { data: service.moveDealOnBoard(request.params.id, { column, rank, ...(reason ? { reason } : {}) }, contextOf(request)) };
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
        db.run(sql`update fa_projects set short_name = ${title}, updated_at = ${at.toISOString()}, updated_by = ${actorOf(db as unknown as FaDb).id}
          where room_id = ${id} and short_name <> ${title}`);
        return reply.code(201).send({ data: { id, title, created: copied.projects } });
      } catch (error) {
        sendError(reply, error);
      }
    });
  };
}
