/**
 * FA 工作台的接口：名单、今日、项目详情与时间线、项目资料、机构档案；待确认项的确认、驳回、批量确认。
 *
 * 读接口不产生写入。时区由请求携带（渲染层取浏览器时区），无效时回落到系统时区。
 * 写接口只收队列行的编号和修订内容；确认人一律记本地当前用户，不从请求里收。
 */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyReply } from "fastify";
import { Type } from "@sinclair/typebox";
import { eq } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faProjects } from "../../infrastructure/database/schema.js";
import type { FaInboxKindHandler } from "./inbox-handler.js";
import { FaWorkbenchError, resolveTimezone, type FaWorkbenchEnv } from "./shared.js";
import { FaInboxService, type FaFeedbackConfirmEdits } from "./inbox.js";
import { asRecord, engagementFieldsOf, taskOf } from "./inbox-payload.js";
import { buildInstitutionProfile } from "./view-institution.js";
import { buildProjectMaterials, type FaRoomFileLister } from "./view-materials.js";
import { matchProject } from "../fa-data/project-match.js";
import type { FaDataService } from "../fa-data/service.js";
import { buildProjectTimeline, buildProjectWorkbench } from "./view-project.js";
import { buildSidebar } from "./view-sidebar.js";
import { buildToday, type FaMeetingStatesOf } from "./view-today.js";
import { inboxItemViews } from "./view-items.js";
import type { FaSummaryService, FaSummaryView } from "../fa-summary/service.js";

export interface FaWorkbenchRouteOptions {
  /** 知识库归到某个 Room 名下的文件，由 knowledge 模块提供；不传时资料里只有文档。 */
  listRoomFiles?: FaRoomFileLister;
  /** 别的模块登记的条目种类（例如会议的会后整理），确认和驳回由它们自己处理。 */
  inboxHandlers?: readonly FaInboxKindHandler[];
  /** 这几场会各自的会议记录到了哪一步。由会议模块提供。 */
  meetingStates?: FaMeetingStatesOf;
  /** 项目概览的自动总结。打开项目时顺带把没写过的排进后台重写。 */
  summary?: {
    service: FaSummaryService;
    /** 按一下这个项目的后台重写（有冷却，重复按不会多花模型调用）。 */
    kick: (dealId: string, reason: string) => void;
    /** 配了后台模型才写；没配时只返回现有的总结。 */
    canGenerate: () => boolean;
  };
  /** 项目工作底稿：底稿写进项目 Room 的 wiki。打开项目时顺带排一次没写过的。 */
  draft?: {
    stateOf: (roomId: string) => { state: "writing" | "ready" | "failed"; generatedAt: string | null; pages: number; error: string | null } | null;
    kick: (dealId: string, reason: string) => void;
    canGenerate: () => boolean;
  };
  /** 项目对投资人的批量匹配：界面上的匹配抽屉读这里。计算本身在 fa-data/project-match。 */
  match?: {
    service: FaDataService;
  };
}

const RoomIdParams = Type.Object({ roomId: Type.String({ minLength: 1, maxLength: 128 }) });

/** 匹配名单一次带回来的上限：推荐档全给，待核补到这么多家。 */
const MATCH_CANDIDATE_LIMIT = 150;
const InboxIdParams = Type.Object({ id: Type.String({ minLength: 1, maxLength: 128 }) });
const TimezoneQuery = Type.Object({ timezone: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })) });
/** 匹配的匹配依据覆盖：轮次一个，赛道用竖线分隔（赛道名里可能有逗号）。 */
const MatchQuery = Type.Object({
  round: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
  tracks: Type.Optional(Type.String({ minLength: 1, maxLength: 600 })),
});
const ReadOnlyResponse = { 200: Type.Unknown() };
const Tag = ["fa-workbench"];
const TEXT_EDITS = ["projectUpdates", "personSignals", "institutionSignals", "reopenConditions"] as const;

/** 项目的房间编号换成项目那一行的编号。没有这一行（刚登记、还没补建）返回 null。 */
function dealIdOfRoom(db: GatewayDatabase, roomId: string): string | null {
  const row = db.select({ id: faProjects.id }).from(faProjects).where(eq(faProjects.roomId, roomId)).get();
  return row?.id ?? null;
}

/** 领域错误映射成 404 / 422；其他错误交给全局错误处理。 */
function sendError(reply: FastifyReply, error: unknown): void {
  if (!(error instanceof FaWorkbenchError)) throw error;
  const reason = error.message.split(":")[0] ?? "";
  void reply.code(reason.endsWith("_not_found") ? 404 : 422).send({ error: error.message });
}

/** 批量确认的请求体：编号数组。 */
function confirmIdsOf(body: unknown): string[] {
  const valid = Array.isArray(body) && body.every((id) => typeof id === "string" && id.length >= 1 && id.length <= 128);
  if (!valid) throw new FaWorkbenchError("inbox_body_invalid");
  return body as string[];
}

/** 确认时的修订，请求体是 { edits }，没有请求体就是不修订。每一项没给就不改拟定内容；接触记录和任务给了 null 表示不要这一样。 */
function confirmEditsOf(body: unknown): FaFeedbackConfirmEdits {
  const raw = asRecord(body);
  // 不带请求体的 POST，body 是 undefined。
  if (body === undefined || body === null) return {};
  if (!raw) throw new FaWorkbenchError("inbox_body_invalid");
  let edits: Record<string, unknown> = {};
  if (raw.edits !== undefined) {
    const parsed = asRecord(raw.edits);
    if (!parsed) throw new FaWorkbenchError("inbox_body_invalid");
    edits = parsed;
  }
  const out: FaFeedbackConfirmEdits = {};
  for (const key of TEXT_EDITS) {
    const value = edits[key];
    if (value === undefined) continue;
    if (typeof value !== "string") throw new FaWorkbenchError("inbox_body_invalid");
    out[key] = value;
  }
  if (edits.passReasons !== undefined) {
    const reasons = edits.passReasons;
    if (!Array.isArray(reasons) || !reasons.every((reason) => typeof reason === "string")) throw new FaWorkbenchError("inbox_body_invalid");
    out.passReasons = reasons;
  }
  if (edits.engagement !== undefined) {
    const fields = edits.engagement === null ? null : engagementFieldsOf(edits.engagement);
    if (fields === null && edits.engagement !== null) throw new FaWorkbenchError("inbox_body_invalid");
    out.engagement = fields;
  }
  if (edits.task !== undefined) {
    const task = edits.task === null ? null : taskOf(edits.task);
    if (task === null && edits.task !== null) throw new FaWorkbenchError("inbox_body_invalid");
    out.task = task;
  }
  return out;
}

export function faWorkbenchRoutes(
  db: GatewayDatabase,
  options: FaWorkbenchRouteOptions = {},
): FastifyPluginAsyncTypebox {
  const envOf = (timezone?: string): FaWorkbenchEnv => ({
    now: () => new Date(),
    timezone: resolveTimezone(timezone),
  });

  return async function routes(app) {
    app.get("/v1/fa-workbench/sidebar", {
      schema: { tags: Tag, querystring: TimezoneQuery, response: ReadOnlyResponse },
    }, async (request) => buildSidebar(db, envOf(request.query.timezone)));

    app.get("/v1/fa-workbench/today", {
      schema: { tags: Tag, querystring: TimezoneQuery, response: ReadOnlyResponse },
    }, async (request) => buildToday(db, envOf(request.query.timezone), options.meetingStates ? { meetingStates: options.meetingStates } : {}));

    app.get("/v1/fa-workbench/projects/:roomId", {
      schema: { tags: Tag, params: RoomIdParams, querystring: TimezoneQuery, response: ReadOnlyResponse },
    }, async (request, reply) => {
      try {
        return buildProjectWorkbench(db, request.params.roomId, envOf(request.query.timezone));
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.get("/v1/fa-workbench/projects/:roomId/timeline", {
      schema: { tags: Tag, params: RoomIdParams, querystring: TimezoneQuery, response: ReadOnlyResponse },
    }, async (request, reply) => {
      try {
        return { items: buildProjectTimeline(db, request.params.roomId, envOf(request.query.timezone)) };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.get("/v1/fa-workbench/projects/:roomId/materials", {
      schema: { tags: Tag, params: RoomIdParams, response: ReadOnlyResponse },
    }, async (request, reply) => {
      try {
        return buildProjectMaterials(db, request.params.roomId, options.listRoomFiles);
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.get("/v1/fa-workbench/projects/:roomId/summary", {
      schema: { tags: Tag, params: RoomIdParams, response: ReadOnlyResponse },
    }, async (request, reply) => {
      try {
        const { summary } = options.summary ? options.summary.service.get(request.params.roomId) : { summary: null as FaSummaryView | null };
        // 没写过、或者资料已经变过：排到后台重写一次。有冷却，打开页面不会每次都花模型调用。
        if (summary?.stale && options.summary?.canGenerate()) {
          const dealId = dealIdOfRoom(db, request.params.roomId);
          if (dealId) options.summary.kick(dealId, "page-open");
        }
        // 概览的下一步在后台自动建成待办。还没建成的顺带补建；建过的被删掉、勾掉了，说明用户处理过，重写一次概览。不花模型调用。
        if (summary?.todoMissing || summary?.notice) options.summary?.service.advanceStepTodos(request.params.roomId, (dealId) => options.summary?.kick(dealId, "step-todos-changed"));
        return { summary };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.get("/v1/fa-workbench/projects/:roomId/draft", {
      schema: { tags: Tag, params: RoomIdParams, response: ReadOnlyResponse },
    }, async (request, reply) => {
      try {
        const draft = options.draft ? options.draft.stateOf(request.params.roomId) : null;
        // 没写过、或者资料变过、或者上次失败了：顺带排一次后台写入。
        if (draft && draft.state !== "ready" && options.draft?.canGenerate()) {
          const dealId = dealIdOfRoom(db, request.params.roomId);
          if (dealId) options.draft.kick(dealId, "page-open");
        }
        return { draft };
      } catch (error) {
        sendError(reply, error);
      }
    });

    // 项目对投资人的批量匹配：一次返回三档名单、每条的分数依据和资料缺口。
    // round 和 tracks 不给时用项目档案里的；给了就按给的算，界面上改匹配依据时走这两个参数。
    app.get("/v1/fa-workbench/projects/:roomId/match", {
      schema: { tags: Tag, params: RoomIdParams, querystring: MatchQuery, response: ReadOnlyResponse },
    }, async (request, reply) => {
      try {
        const dealId = dealIdOfRoom(db, request.params.roomId);
        if (!dealId) return { match: null };
        if (!options.match) return { match: null };
        const deal = options.match.service.list("deals", { id: dealId }).items[0];
        if (!deal) return { match: null };
        const round = request.query.round?.trim();
        const tracks = request.query.tracks?.split("|").map((track) => track.trim()).filter(Boolean);
        const result = matchProject({ db, service: options.match.service }, deal, {
          ...(round ? { round } : {}),
          ...(tracks && tracks.length > 0 ? { tracks } : {}),
        });
        // 界面一次最多带 150 家：按推荐在前、待核在后的顺序取前 150。推荐档超过 150 时也截到这里，
        // 用户要看完整名单去项目对话用 Agent 工具。出局档只给汇总，本来就不在名单里。
        return { match: { ...result, candidates: result.candidates.slice(0, MATCH_CANDIDATE_LIMIT) } };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.get("/v1/fa-workbench/institutions/:roomId", {
      schema: { tags: Tag, params: RoomIdParams, querystring: TimezoneQuery, response: ReadOnlyResponse },
    }, async (request, reply) => {
      try {
        return buildInstitutionProfile(db, request.params.roomId, envOf(request.query.timezone));
      } catch (error) {
        sendError(reply, error);
      }
    });

    // 待确认项的写接口。返回更新后的条目，形状和读接口里的待确认项一样，外面包一层 data。
    const inboxOf = (timezone?: string) => new FaInboxService(db, envOf(timezone), undefined, options.inboxHandlers);
    const confirmedBy = (inbox: FaInboxService): string => inbox.localUserId() ?? "user";

    app.post("/v1/fa-workbench/inbox/confirm-many", {
      schema: { tags: Tag, body: Type.Unknown(), response: ReadOnlyResponse },
    }, async (request, reply) => {
      const inbox = inboxOf();
      try {
        return { data: inboxItemViews(db, inbox.confirmMany(confirmIdsOf(request.body), confirmedBy(inbox))) };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.post("/v1/fa-workbench/inbox/:id/confirm", {
      schema: { tags: Tag, params: InboxIdParams, querystring: TimezoneQuery, body: Type.Unknown(), response: ReadOnlyResponse },
    }, async (request, reply) => {
      const inbox = inboxOf(request.query.timezone);
      try {
        const [view] = inboxItemViews(db, [inbox.confirm(request.params.id, confirmedBy(inbox), confirmEditsOf(request.body))]);
        return { data: view };
      } catch (error) {
        sendError(reply, error);
      }
    });

    app.post("/v1/fa-workbench/inbox/:id/reject", {
      schema: { tags: Tag, params: InboxIdParams, querystring: TimezoneQuery, body: Type.Unknown(), response: ReadOnlyResponse },
    }, async (request, reply) => {
      const inbox = inboxOf(request.query.timezone);
      try {
        const [view] = inboxItemViews(db, [inbox.reject(request.params.id, confirmedBy(inbox))]);
        return { data: view };
      } catch (error) {
        sendError(reply, error);
      }
    });
  };
}
