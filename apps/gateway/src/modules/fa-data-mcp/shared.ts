/**
 * FA 数据工具共用的东西：依赖、范围判断、错误翻译、列表里的精简行。
 * 工具本身分在 tools-read、tools-write、tools-actions、tools-files 四个文件里。
 */
import { sql } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { actorOf } from "../fa-data/actor.js";
import { FaDataError } from "../fa-data/errors.js";
import { ADMIN_ONLY_DELETE } from "../fa-data/rules.js";
import { optionLabels } from "../fa-data/options.js";
import { resourceOf, type FaResource } from "../fa-data/resources.js";
import type { FaDb, FaRow } from "../fa-data/rows.js";
import type { FaDataService } from "../fa-data/service.js";
import type { FaInboxService } from "../fa-workbench/inbox.js";
import { FA_DISCLOSURE_ITEMS, summaryFieldsOf } from "./dictionary.js";
import { failure, type FaMcpResult } from "./result.js";
import { evidenceOf, type FaMcpScope } from "./scope.js";

/** 新建项目、改项目简称时要同步的房间。界面新建项目也是写这三处：知识库的房间、房间状态、项目那一行。 */
export interface FaRoomGateway {
  upsertRoom(input: { id: string; title: string; kind?: string }): unknown;
  saveRoom(room: { id: string; title: string; kind: string; data: Record<string, unknown> }): void;
  renameRoom(roomId: string, title: string): void;
}

/** 项目文件走的文件库。 */
export interface FaFileGateway {
  readFile(fileId: string): Promise<Buffer>;
  importPdf(input: { path: string; roomId: string | null }): Promise<{ fileId: string }>;
}

export interface FaBackupGateway {
  preview(path: string): Promise<unknown>;
  run(path: string): Promise<unknown>;
}

export interface FaDataMcpDeps {
  readonly db: GatewayDatabase;
  readonly service: FaDataService;
  readonly now: () => Date;
  readonly rooms?: FaRoomGateway;
  readonly files?: FaFileGateway;
  /** 分发和导出的文件放这里。不给就没有这两个工具。 */
  readonly exportsDir?: string;
  readonly backup?: FaBackupGateway;
  readonly inbox?: FaInboxService;
  /** 会前简报：读和导出。不给时这两个工具不登记。 */
  readonly meetingBrief?: { readonly meeting: () => import("../fa-meeting/service.js").FaMeetingService | null };
  /** 项目资料变了：项目工作底稿据此重写。不给时不重写。 */
  readonly draftKick?: (dealId: string, reason: string) => void;
}

/** 网关的连接，当成最小的执行方法用：读选项表、看房间。 */
export function faDbOf(deps: FaDataMcpDeps): FaDb {
  return deps.db as unknown as FaDb;
}

export function guideDataOf(deps: FaDataMcpDeps): { optionLabels: (category: string) => string[] } {
  return { optionLabels: (category) => optionLabels(faDbOf(deps), category) };
}

/* ── 资源 ── */

export type Loaded<T> = { readonly value: T } | { readonly failure: FaMcpResult };

/** 按资源名取登记表里的那一行。 */
export function loadResource(name: unknown): Loaded<FaResource> {
  try {
    return { value: resourceOf(String(name ?? "")) };
  } catch (error) {
    return {
      failure: failure("invalid_input", (error instanceof FaDataError ? error.message : "要先给资源名") + "。",
        { field: "resource", hint: "资源名见 fa_guide(topic=\"start\")。" }),
    };
  }
}

/* ── 范围 ── */

export interface BoundProject {
  readonly dealId: string;
  readonly roomId: string;
  readonly title: string;
}

/** 项目对话绑定的项目。项目那一行还没有时补一行，和界面打开项目时的做法一样。 */
export function boundProject(deps: FaDataMcpDeps, scope: FaMcpScope, context?: { source: "agent"; evidence: unknown }): Loaded<BoundProject> {
  if (scope.mode !== "project") return { failure: failure("failed", "这次调用没有绑定项目。") };
  const room = faDbOf(deps).get(sql`select title from rooms where id = ${scope.roomId} and kind = '项目' and deleted_at is null`) as { title: string } | undefined;
  if (!room) return { failure: failure("not_found", "这个对话绑定的房间不存在，或者不是一个项目。", { hint: "请用户重新打开这个项目。" }) };
  const deal = deps.service.list("deals", { room_id: scope.roomId }).items[0];
  if (deal) return { value: { dealId: String(deal.id), roomId: scope.roomId, title: String(deal.short_name ?? room.title) } };
  let created: FaRow;
  try {
    created = deps.service.create("deals", { room_id: scope.roomId, short_name: room.title }, context);
  } catch (error) {
    return { failure: failOf(error, resourceOf("deals")) };
  }
  return { value: { dealId: String(created.id), roomId: scope.roomId, title: room.title } };
}

/** 工具参数里的 deal_id：项目对话里不用给，用了当前项目；别处必须给。 */
export function resolveDealId(deps: FaDataMcpDeps, scope: FaMcpScope, given: unknown, context?: { source: "agent"; evidence: unknown }): Loaded<string> {
  if (scope.mode === "project") {
    const bound = boundProject(deps, scope, context);
    if ("failure" in bound) return bound;
    if (typeof given === "string" && given !== bound.value.dealId) {
      return {
        failure: failure("scope_blocked", "这个对话只能操作当前项目。", {
          hint: "属于当前项目的记录不用给 deal_id。要改别的项目，请用户到那个项目的对话里做。",
        }),
      };
    }
    return { value: bound.value.dealId };
  }
  if (typeof given === "string" && given) return { value: given };
  return {
    failure: failure("invalid_input", "这里没有绑定项目，要先给 deal_id。", {
      field: "deal_id", hint: "先用 fa_list 给 resource deals 和 search，按名称找到项目编号。",
    }),
  };
}

/** 写入的来源和依据。 */
export function writeContextOf(caller: Parameters<typeof evidenceOf>[0]): { source: "agent"; evidence: unknown } {
  return { source: "agent", evidence: evidenceOf(caller) };
}

/**
 * 助手做完一件事，在项目的概览页留一条成果。只记项目对话里的运行：首页的写入不落到某个项目的概览上。
 * 写不进去（比如表还没迁移）也不让工具失败：事情已经做成了。
 */
export function recordInsightOf(deps: FaDataMcpDeps, caller: Parameters<typeof evidenceOf>[0], dealId: string, insight: { kind: "summary" | "eval" | "document" | "file" | "task" | "meeting"; title: string; body?: string; documentId?: string | null }): void {
  try {
    deps.service.create("deal_insights", {
      deal_id: dealId,
      kind: insight.kind,
      title: insight.title,
      body: insight.body ?? "",
      document_id: insight.documentId ?? null,
      session_id: caller.kind === "run" ? caller.sessionId : null,
    }, writeContextOf(caller));
  } catch (error) {
    console.warn("FA 助手成果没有记上", error);
  }
}

/* ── 错误翻译 ── */

function ruleHint(field: string | undefined): string {
  switch (field) {
    case "status": return "能转到哪些状态、要先有什么，见 fa_guide(topic=\"project\")。";
    case "competing_fa":
    case "deal_call_reports": return "先用 fa_create 或 fa_update 把立项评估（deal_call_reports）补齐。";
    case "deal_progress": return "先用 fa_set_work_item 把“评估与内部立项”记完成。";
    case "transition_note":
    case "rejection_reason":
    case "lose_reason":
    case "redo_reason":
      return "把原因补上再试。";
    default: return "照这句话补齐以后再试。补不了就把这句原话告诉用户，不要绕过。";
  }
}

/** 服务抛出的错误翻成工具的返回。 */
export function failOf(error: unknown, resource?: FaResource): FaMcpResult {
  if (!(error instanceof FaDataError)) {
    return { status: "failed", message: error instanceof Error ? error.message : String(error) };
  }
  const field = error.field ?? undefined;
  const schemaHint = resource ? `可写的列、能筛选的列和可选的值见 fa_schema(resource="${resource.name}")。` : undefined;
  switch (error.code) {
    case "resource_not_found":
      return failure("invalid_input", `${error.message}。`, { field, hint: "资源名见 fa_guide(topic=\"start\")。" });
    case "record_not_found":
      return failure("not_found", `${error.message}。`, { field, hint: "用 fa_list 按名称重新找编号。" });
    case "forbidden":
      // 不是项目的成员，或者不是超级管理员（删机构、投资人）：没有可补的前置条件，换工具再试也没有用。
      return failure("scope_blocked", `${error.message}。`, {
        hint: ADMIN_ONLY_DELETE.has(resource?.name ?? "")
          ? "把这句话告诉用户。不要换别的工具再试。"
          : "把这句话告诉用户：“你不是这个项目的成员，这个项目你改不了。”不要换别的工具再试。",
      });
    case "invalid_value":
      return failure("invalid_input", error.message, { field, hint: schemaHint });
    case "empty_update":
      return failure("invalid_input", "没有要改的字段。", { hint: "fields 里至少给一个要改的列。" });
    case "read_only":
      return failure("rule_blocked", `${error.message}。`);
    case "duplicate":
      // 重复不算出错：已有的那条就是结果。
      return { status: "duplicate", message: "已经有这样的一条记录。", hint: "用 fa_list 找到已有的那条，不要重复新增。" };
    case "invalid_query":
      return failure("invalid_input", error.message, { field, hint: schemaHint });
    case "rule_blocked":
      return failure("rule_blocked", `${error.message}。`, { field, hint: ruleHint(field) });
    case "not_ready":
    default:
      return failure("failed", error.message);
  }
}

/* ── 列表里的行 ── */

/** 列表里长文字截到这个长度。全文用 fa_get。 */
const LIST_TEXT_LIMIT = 120;

export function truncateText(value: unknown): unknown {
  return typeof value === "string" && value.length > LIST_TEXT_LIMIT ? `${value.slice(0, LIST_TEXT_LIMIT)}…` : value;
}

/** 一个带时区的时间在网关所在电脑上是哪一天。 */
export function localDayOf(value: string): string {
  const date = new Date(value);
  const pad = (part: number): string => String(part).padStart(2, "0");
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 打着的勾：键是列名前缀，值是日期。 */
export function ticksOf(row: FaRow): Record<string, string> {
  const ticks: Record<string, string> = {};
  for (const [shortKey, column] of FA_DISCLOSURE_ITEMS) {
    const at = row[`${column}_at`];
    if (row[column] === true || typeof at === "string") ticks[shortKey] = typeof at === "string" ? localDayOf(at) : "";
  }
  return ticks;
}

/** 列表里的一行：只带常用字段，长文字截断。全部字段用 fa_get。 */
export function compactRow(resource: FaResource, row: FaRow): FaRow {
  const fields = summaryFieldsOf(resource);
  const out: FaRow = {};
  for (const [key, value] of Object.entries(row)) {
    if (fields && !fields.includes(key)) continue;
    out[key] = Array.isArray(value) ? value.map(truncateText) : truncateText(value);
  }
  if (resource.name === "deal_tracklog") out.ticks = ticksOf(row);
  return out;
}

/** 现在的同事，给字段说明和工具结果用。 */
export function actorIdOf(deps: FaDataMcpDeps): string {
  return actorOf(faDbOf(deps)).id;
}
