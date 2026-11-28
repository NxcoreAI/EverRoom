/**
 * 资料整理的接口，前缀 /v1/fa-materials/projects/:roomId/：
 * 读整理结果、读某一处原文、重新整理、标记缺口确实没有。
 *
 * 确认和驳回走现有的待确认接口（/v1/fa-workbench/inbox/:id/confirm），这里不开第二套。
 */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyReply } from "fastify";
import { Type } from "@sinclair/typebox";
import { and, eq } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faMaterialEvidences, faMaterialGapMarks } from "../../infrastructure/database/schema.js";
import type { FaMaterialsService } from "./service.js";
import { buildMaterialsSummary } from "./views.js";

const RoomIdParams = Type.Object({ roomId: Type.String({ minLength: 1, maxLength: 128 }) });
const Tag = ["fa-materials"];
const ReadOnlyResponse = { 200: Type.Unknown() };

function sendError(reply: FastifyReply, error: unknown, body: unknown = null): void {
  const message = error instanceof Error ? error.message.split(":")[0] ?? "" : "";
  const status = message.endsWith("_not_found") ? 404 : 422;
  void reply.code(status).send({ error: error instanceof Error ? error.message : String(error), data: body });
}

/** 一处原文：给的定位原样回，接口不重复读文件；界面按定位回去取那一处。 */
export interface EvidenceDetail {
  id: string;
  fileId: string;
  fileName: string;
  place: string;
  locator: string;
  part: string;
  quote: string;
  value: number | null;
  text: string | null;
  unit: string | null;
  currency: string | null;
  period: string;
  basis: string;
  approx: boolean;
}

export interface FaMaterialsRouteOptions {
  listRoomFiles?: (roomId: string) => Array<{ id: string; originalName: string }>;
  /** 出处里的文件名：从文件库、项目文件里取最近的名字。 */
  fileNameOf?: (fileEntryId: string) => string | null;
  /** 整理任务跑起来以后通知后台处理（和文件导入的 kick 一样，不阻塞接口）。 */
  kick?: () => void;
}

export function faMaterialsRoutes(
  db: GatewayDatabase,
  service: FaMaterialsService,
  options: FaMaterialsRouteOptions = {},
): FastifyPluginAsyncTypebox {
  return async function routes(app) {
    app.get("/v1/fa-materials/projects/:roomId", {
      schema: { tags: Tag, params: RoomIdParams, response: ReadOnlyResponse },
    }, async (request) => buildMaterialsSummary(db, request.params.roomId, options.listRoomFiles ? { listRoomFiles: options.listRoomFiles } : {}));

    // 开始整理：排一个后台任务，马上回任务号。已经在排队或跑着的不重复排。
    app.post("/v1/fa-materials/projects/:roomId/run", {
      schema: { tags: Tag, params: RoomIdParams, body: Type.Optional(Type.Object({ trigger: Type.Optional(Type.Union([Type.Literal("manual"), Type.Literal("agent")])) })), response: ReadOnlyResponse },
    }, async (request) => {
      const trigger = (request.body as { trigger?: "manual" | "agent" } | undefined)?.trigger ?? "manual";
      const runId = service.schedule(request.params.roomId, trigger, options.listRoomFiles);
      options.kick?.();
      return { runId };
    });

    app.get("/v1/fa-materials/projects/:roomId/evidence/:evidenceId", {
      schema: { tags: Tag, params: Type.Object({ roomId: Type.String(), evidenceId: Type.String() }), response: ReadOnlyResponse },
    }, async (request, reply) => {
      const row = db.select().from(faMaterialEvidences)
        .where(and(eq(faMaterialEvidences.id, request.params.evidenceId), eq(faMaterialEvidences.roomId, request.params.roomId))).get();
      if (!row) {
        sendError(reply, new Error("materials_evidence_not_found"));
        return;
      }
      const detail: EvidenceDetail = {
        id: row.id,
        fileId: row.fileEntryId,
        fileName: options.fileNameOf?.(row.fileEntryId) ?? row.fileEntryId,
        place: row.place,
        locator: row.locator,
        part: row.part,
        quote: row.quote,
        value: row.value,
        text: row.text,
        unit: row.unit,
        currency: row.currency,
        period: row.period,
        basis: row.basis,
        approx: row.approx,
      };
      return { data: detail };
    });

    // 缺口里“确实没有”的一个：记下来，以后不再提醒。
    app.post("/v1/fa-materials/projects/:roomId/gaps/:key/mark", {
      schema: { tags: Tag, params: Type.Object({ roomId: Type.String(), key: Type.String() }), body: Type.Optional(Type.Object({ note: Type.Optional(Type.String({ maxLength: 200 })) })), response: ReadOnlyResponse },
    }, async (request) => {
      const note = (request.body as { note?: string } | undefined)?.note ?? "";
      db.insert(faMaterialGapMarks).values({
        roomId: request.params.roomId,
        key: request.params.key,
        note: note.slice(0, 200),
        markedBy: "user",
        createdAt: new Date(),
      }).onConflictDoNothing().run();
      return { ok: true };
    });
  };
}