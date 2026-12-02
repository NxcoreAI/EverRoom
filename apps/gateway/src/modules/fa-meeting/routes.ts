/**
 * 会议前后自动化的接口，都挂在现有网关上，前缀 /v1/fa-meeting。
 * 路由只做参数校验和调服务；读写都是网关本地库，不依赖外部服务。
 * 确认和驳回仍然走待确认队列（FaInboxService），只是从这里进，好带上人的取舍。
 */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyReply } from "fastify";
import { Type } from "@sinclair/typebox";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import type { FaInboxService } from "../fa-workbench/inbox.js";
import { FaWorkbenchError } from "../fa-workbench/shared.js";
import { inboxItemViews } from "../fa-workbench/view-items.js";
import { FaMeetingError } from "./errors.js";
import type { FaMeetingService } from "./service.js";
import type { FaMeetingProvider } from "./types.js";
import { recordViewOf } from "./views.js";

export interface FaMeetingRouteDeps {
  db: GatewayDatabase;
  service: FaMeetingService;
  /** 带着会议处理器的队列服务。确认、驳回由它改状态，再交给处理器写新表。 */
  inbox: FaInboxService;
}

const Tag = ["fa-meeting"];
const Envelope = Type.Object({ data: Type.Unknown() });
const Id = { minLength: 1, maxLength: 128 };
const EventParams = Type.Object({ eventId: Type.String(Id) });
const ItemParams = Type.Object({ id: Type.String(Id) });
const DealParams = Type.Object({ dealId: Type.String(Id) });
const EventQuery = Type.Object({ eventId: Type.String(Id) });
const PROVIDERS: readonly FaMeetingProvider[] = ["tencent-meeting", "feishu"];

const objectOf = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {});

/** 领域错误映射成状态码；队列的错误是 422。其他错误交给全局错误处理。 */
function sendError(reply: FastifyReply, error: unknown): void {
  if (error instanceof FaWorkbenchError) {
    void reply.code(422).send({ error: error.message, message: error.message });
    return;
  }
  if (!(error instanceof FaMeetingError)) throw error;
  const status = error.code === "not_found" ? 404
    : error.code === "quota_exceeded" ? 429
      : error.code === "not_connected" || error.code === "not_ready" || error.code === "confirm_blocked" ? 422
        : 400;
  void reply.code(status).send({ error: error.code, message: error.message });
}

/** 确认时带的取舍：草稿的取舍在 selection 里，选项目的结果在 link 里。 */
function editsOf(body: unknown): Record<string, unknown> {
  const raw = objectOf(body);
  const edits: Record<string, unknown> = { ...objectOf(raw.selection) };
  const link = objectOf(raw.link);
  for (const key of ["dealId", "firmId", "contactId", "eventId"]) {
    if (typeof link[key] === "string" && link[key]) edits[key] = link[key];
  }
  return edits;
}

export function faMeetingRoutes(deps: FaMeetingRouteDeps): FastifyPluginAsyncTypebox {
  const { db, service, inbox } = deps;
  const confirmedBy = (): string => inbox.localUserId() ?? "user";
  return async function routes(app) {
    app.get("/v1/fa-meeting/status", { schema: { tags: Tag, response: { 200: Envelope } } }, async (_request, reply) => {
      try {
        return { data: await service.status() };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.get("/v1/fa-meeting/brief", { schema: { tags: Tag, querystring: EventQuery, response: { 200: Envelope } } }, async (request, reply) => {
      try {
        return { data: await service.brief(request.query.eventId) };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.post("/v1/fa-meeting/brief/:eventId/refresh", { schema: { tags: Tag, params: EventParams, response: { 200: Envelope } } }, async (request, reply) => {
      try {
        return { data: await service.refreshBrief(request.params.eventId) };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.post("/v1/fa-meeting/brief/:eventId/report/refresh", { schema: { tags: Tag, params: EventParams, response: { 200: Envelope } } }, async (request, reply) => {
      try {
        return { data: await service.refreshBriefReport(request.params.eventId) };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.post("/v1/fa-meeting/brief/:eventId/export", {
      schema: { tags: Tag, params: EventParams, body: Type.Object({ pdf: Type.Optional(Type.Boolean()) }), response: { 200: Envelope } },
    }, async (request, reply) => {
      try {
        return { data: await service.exportBrief(request.params.eventId, { pdf: request.body.pdf === true }) };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.get("/v1/fa-meeting/projects/:dealId/meetings", { schema: { tags: Tag, params: DealParams, response: { 200: Envelope } } }, async (request, reply) => {
      try {
        return { data: { items: service.projectEntries(request.params.dealId) } };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.get("/v1/fa-meeting/inbox/:id", { schema: { tags: Tag, params: ItemParams, response: { 200: Envelope } } }, async (request, reply) => {
      try {
        return { data: service.inboxView(request.params.id) };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.post("/v1/fa-meeting/inbox/:id/confirm", { schema: { tags: Tag, params: ItemParams, body: Type.Unknown(), response: { 200: Envelope } } }, async (request, reply) => {
      try {
        const item = inbox.confirm(request.params.id, confirmedBy(), editsOf(request.body), "human");
        return { data: inboxItemViews(db, [item])[0] };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.post("/v1/fa-meeting/inbox/:id/reject", { schema: { tags: Tag, params: ItemParams, response: { 200: Envelope } } }, async (request, reply) => {
      try {
        const item = inbox.reject(request.params.id, confirmedBy());
        return { data: inboxItemViews(db, [item])[0] };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.post("/v1/fa-meeting/import", {
      schema: {
        tags: Tag,
        body: Type.Object({ text: Type.String({ minLength: 1, maxLength: 2_000 }), dealId: Type.Optional(Type.String(Id)) }),
        response: { 200: Envelope },
      },
    }, async (request, reply) => {
      try {
        // 界面上贴的：收进来就回话，整理在后台做，不让人等模型。
        const outcome = await service.importText(request.body.text, request.body.dealId ?? null, true);
        return { data: { records: outcome.records.map((record) => recordViewOf(db, record)), reasons: outcome.reasons } };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.post("/v1/fa-meeting/sync", {
      schema: {
        tags: Tag,
        body: Type.Object({ provider: Type.Optional(Type.Union(PROVIDERS.map((value) => Type.Literal(value)))) }),
        response: { 200: Envelope },
      },
    }, async (request, reply) => {
      try {
        return { data: await service.syncNow(request.body.provider ?? undefined) };
      } catch (error) {
        sendError(reply, error);
      }
    });
  };
}
