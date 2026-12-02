/**
 * 导出一个项目的对接记录：GET /v1/fa/tracklog/export?deal_id=<uuid>&follow_status=<可选>，返回 Excel。
 * 筛选和报错的做法同 /v1/fa 的列表。这条路径是写死的，所以不会被 /v1/fa/:resource/:id 接走。
 */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { FaDataError, faDataHttpStatus } from "./errors.js";
import { FA_FOLLOW_STATUS_ORDER } from "./options.js";
import type { FaRow } from "./rows.js";
import { FaDataService, type FaQuery } from "./service.js";
import { buildTracklogWorkbook, listTracklogForExport } from "./tracklog-export.js";
import { isUuid } from "./values.js";

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const Tag = ["fa-data"];
const QUERY_KEYS = new Set(["deal_id", "follow_status"]);

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** 文件名里不能有这些字符，换成下划线。 */
function fileStem(value: string): string {
  return text(value).replace(/[\\/:*?"<>|]/gu, "_");
}

/** 查询串里同一个键出现多次时取第一个。 */
function first(raw: FaQuery[string]): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw === undefined ? undefined : String(raw);
}

function exportQueryOf(raw: FaQuery): { dealId: string; followStatus: string | null } {
  for (const key of Object.keys(raw)) {
    if (!QUERY_KEYS.has(key)) throw new FaDataError("invalid_query", `没有这个参数：${key}`, key);
  }
  const dealId = first(raw.deal_id);
  if (!isUuid(dealId)) throw new FaDataError("invalid_query", "要是不带前缀的 uuid", "deal_id");
  const status = text(first(raw.follow_status));
  if (status && !(FA_FOLLOW_STATUS_ORDER as readonly string[]).includes(status)) {
    throw new FaDataError("invalid_query", "不在九种跟进状态里", "follow_status");
  }
  return { dealId, followStatus: status || null };
}

/** 领域错误映射成 404 / 422；其他错误交给全局错误处理。 */
function sendError(reply: FastifyReply, error: unknown): void {
  if (!(error instanceof FaDataError)) throw error;
  void reply.code(faDataHttpStatus(error.code)).send({
    error: error.code,
    message: error.message,
    field: error.field ?? null,
  });
}

export function tracklogExportRoutes(db: GatewayDatabase): FastifyPluginAsyncTypebox {
  const service = new FaDataService(db);
  return async function routes(app) {
    app.get("/v1/fa/tracklog/export", { schema: { tags: Tag } }, async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const query = exportQueryOf(request.query as FaQuery);
        const deal: FaRow = service.get("deals", query.dealId);
        const buffer = await buildTracklogWorkbook(service, deal, listTracklogForExport(service, query.dealId, query.followStatus));
        reply.header("content-type", XLSX_TYPE);
        reply.header("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(`${fileStem(String(deal.short_name))}-机构清单.xlsx`)}`);
        return reply.send(buffer);
      } catch (error) {
        sendError(reply, error);
      }
    });
  };
}
