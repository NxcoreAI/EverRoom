/**
 * FA 内容区的资源登记：每张镜像表是一个资源，接口上和 SaaS 的通用接口同名、同形
 * （/fa/<表名>，一行对一行，列名用 SaaS 的 snake_case）。以后换成同步的实现，界面不用动。
 *
 * 列直接从表定义里读出来（列名、可空、有没有默认值），不另抄一份；表改了，接口自动跟着改。
 * 列的类型由表定义推断，只有六种。日期列是例外：线上版有的日期列以 _at 结尾，名字上认不出来，按资源登记。
 * 扩展表在接口上并进同一个资源：deal_progress 带计划完成日和重做原因，deal_tracklog 带态度和下一步。
 */
import { getTableColumns, type SQL, sql } from "drizzle-orm";
import { getTableConfig, type SQLiteColumn, type SQLiteTable } from "drizzle-orm/sqlite-core";
import {
  faCalendarEvents,
  faCustomOptions,
  faDealCallReports,
  faDealClosings,
  faDealDocuments,
  faDealProgress,
  faDealRoadshowSummaries,
  faDealTodos,
  faDealTracklog,
  faExtActivityLog,
  faExtDealInsights,
  faExtDealProgress,
  faExtDealStateChanges,
  faExtDealTracklog,
  faInvestmentEventRounds,
  faInvestmentEvents,
  faInvestmentFirms,
  faInvestorContacts,
  faProfiles,
  faProjects,
  faTrackCategories,
  faWatermarkLogs,
} from "../../infrastructure/database/schema.js";
import { FaDataError } from "./errors.js";

export const FA_RESOURCE_NAMES = [
  "deals",
  "deal_progress",
  "deal_tracklog",
  "deal_call_reports",
  "deal_closings",
  "deal_todos",
  "calendar_events",
  "deal_documents",
  "watermark_logs",
  "deal_roadshow_summaries",
  "investment_firms",
  "investor_contacts",
  "investment_events",
  "investment_event_rounds",
  "custom_options",
  "track_categories",
  "profiles",
  "deal_state_changes",
  "activity_log",
  "deal_insights",
] as const;

export type FaResourceName = (typeof FA_RESOURCE_NAMES)[number];

export type FaColumnKind = "text" | "boolean" | "integer" | "number" | "timestamp" | "date" | "strings" | "json";

/** 存 JSON 的列里，这些存的是字符串数组。表定义里的类型在运行时读不到，所以按名字登记。 */
const STRING_ARRAY_COLUMNS = new Set([
  "track", "team_members", "internal_attendees", "attendees", "assignees", "contact_ids", "firm_ids", "preferred_tracks",
  "fund_type", "investment_stages", "reasons",
]);

export interface FaColumn {
  readonly name: string;
  readonly kind: FaColumnKind;
  /** 新增时必须给：非空，又没有默认值。 */
  readonly required: boolean;
  /** 接口上可以为 null。 */
  readonly nullable: boolean;
  /** 由服务填，接口不收：创建和更新的时间与人等。 */
  readonly managed: boolean;
}

export interface FaExt {
  readonly table: SQLiteTable;
  readonly columns: readonly FaColumn[];
}

export interface FaResource {
  readonly name: FaResourceName;
  readonly table: SQLiteTable;
  readonly columns: readonly FaColumn[];
  readonly ext?: FaExt;
  readonly filters: readonly string[];
  readonly search: readonly string[];
  readonly sort: readonly string[];
  readonly defaultSort: readonly [column: string, order: "asc" | "desc"];
  /** 属于项目的资源：改之前要查是不是项目成员。项目自己的那一行用它的编号，其余的用 deal_id。 */
  readonly projectScoped: boolean;
  /** 本地只读：不开放新增、修改、删除。 */
  readonly readOnly: boolean;
  /** 写入要记活动记录的业务表。 */
  readonly logged: boolean;
  /** 读的时候补上的计算列。 */
  readonly derived: readonly string[];
}

/** 编号可以由调用方给（要是不带前缀的 uuid），不给就由服务生成。这四样一律由服务填。 */
const MANAGED_ALWAYS = ["created_at", "updated_at", "created_by", "updated_by"];

interface ResourceInput {
  readonly table: SQLiteTable;
  readonly ext?: FaExt;
  readonly dates?: readonly string[];
  readonly managed?: readonly string[];
  /** 由服务给默认值的列（库里没有默认值）：新增时可以不给。 */
  readonly serviceDefaults?: readonly string[];
  readonly filters?: readonly string[];
  readonly search?: readonly string[];
  readonly sort?: readonly string[];
  readonly defaultSort: readonly [column: string, order: "asc" | "desc"];
  readonly projectScoped?: boolean;
  readonly readOnly?: boolean;
  readonly logged?: boolean;
  readonly derived?: readonly string[];
}

function columnsOf(table: SQLiteTable, dates: readonly string[], managed: readonly string[], serviceDefaults: readonly string[] = []): FaColumn[] {
  const managedNames = new Set<string>([...MANAGED_ALWAYS, ...managed]);
  const defaulted = new Set<string>(serviceDefaults);
  return Object.values(getTableColumns(table)).map((column) => {
    const typed = column as SQLiteColumn & { columnType: string };
    const kind: FaColumnKind = dates.includes(typed.name) ? "date"
      : typed.columnType === "SQLiteTimestamp" ? "timestamp"
        : typed.columnType === "SQLiteBoolean" ? "boolean"
          : typed.columnType === "SQLiteTextJson" ? (STRING_ARRAY_COLUMNS.has(typed.name) ? "strings" : "json")
            : typed.columnType === "SQLiteInteger" ? "integer"
              : typed.columnType === "SQLiteReal" ? "number"
                : "text";
    return {
      name: typed.name,
      kind,
      // 编号不由调用方给时由服务生成，所以不算必填。
      required: typed.notNull && !typed.hasDefault && typed.name !== "id" && !defaulted.has(typed.name),
      nullable: !typed.notNull,
      managed: managedNames.has(typed.name),
    };
  });
}

const extProgress = { table: faExtDealProgress, dates: ["planned_date", "redo_at"] } as const;
const extTracklog = { table: faExtDealTracklog, dates: ["last_contact_at"] } as const;

function extOf(input: { table: SQLiteTable; dates: readonly string[] }): FaExt {
  return { table: input.table, columns: columnsOf(input.table, input.dates, ["record_id"]) };
}

function define(name: FaResourceName, input: ResourceInput): FaResource {
  const dates = input.dates ?? [];
  return {
    name,
    table: input.table,
    columns: columnsOf(input.table, dates, input.managed ?? [], input.serviceDefaults ?? []),
    ...(input.ext ? { ext: input.ext } : {}),
    filters: input.filters ?? ["id"],
    search: input.search ?? [],
    sort: input.sort ?? ["created_at"],
    defaultSort: input.defaultSort,
    projectScoped: input.projectScoped ?? false,
    readOnly: input.readOnly ?? false,
    logged: input.logged ?? false,
    derived: input.derived ?? [],
  };
}

/** 接口上的资源名到表的对照。deals 在本地叫 fa_projects，因为 fa_deals 这个名字被旧模型占着。 */
export const FA_RESOURCES: Readonly<Record<FaResourceName, FaResource>> = {
  deals: define("deals", {
    table: faProjects,
    dates: ["fa_signing_date", "fa_expiry_date", "launch_date"],
    filters: ["id", "status", "deal_owner", "room_id", "board_rank"],
    search: ["short_name", "project_code", "company_full_name", "founder"],
    sort: ["created_at", "updated_at", "status", "short_name"],
    defaultSort: ["created_at", "desc"],
    projectScoped: true,
    logged: true,
  }),
  deal_progress: define("deal_progress", {
    table: faDealProgress,
    ext: extOf(extProgress),
    dates: ["started_at", "ended_at"],
    filters: ["id", "deal_id", "phase"],
    defaultSort: ["created_at", "asc"],
    projectScoped: true,
    logged: true,
  }),
  deal_tracklog: define("deal_tracklog", {
    table: faDealTracklog,
    ext: extOf(extTracklog),
    managed: ["feedback_updated_at", "feedback_updated_by"],
    filters: ["id", "deal_id", "firm_id", "contact_id", "follow_status"],
    search: ["investor_feedback"],
    sort: ["created_at", "updated_at", "follow_status", "feedback_updated_at"],
    defaultSort: ["created_at", "asc"],
    projectScoped: true,
    logged: true,
  }),
  deal_call_reports: define("deal_call_reports", {
    table: faDealCallReports,
    dates: ["meeting_date"],
    // SaaS 里会议日期默认是当天；本地的表没带默认值，由服务填。
    serviceDefaults: ["meeting_date"],
    filters: ["id", "deal_id"],
    search: ["meeting_notes", "client_attendees", "competing_fa"],
    sort: ["meeting_date", "created_at", "updated_at"],
    defaultSort: ["meeting_date", "desc"],
    projectScoped: true,
    logged: true,
    derived: ["review_card"],
  }),
  deal_closings: define("deal_closings", {
    table: faDealClosings,
    filters: ["id", "deal_id", "firm_id", "investor_type"],
    sort: ["created_at", "updated_at", "investment_amount"],
    defaultSort: ["created_at", "asc"],
    projectScoped: true,
    logged: true,
    derived: ["fa_fee"],
  }),
  deal_todos: define("deal_todos", {
    table: faDealTodos,
    managed: ["completed_at"],
    filters: ["id", "deal_id", "completed"],
    sort: ["deadline", "created_at", "updated_at"],
    defaultSort: ["deadline", "asc"],
    projectScoped: true,
    logged: true,
  }),
  calendar_events: define("calendar_events", {
    table: faCalendarEvents,
    filters: ["id", "deal_id", "firm_id", "meeting_type"],
    search: ["meeting_name", "notes"],
    sort: ["start_time", "end_time", "created_at"],
    defaultSort: ["start_time", "asc"],
    projectScoped: true,
    logged: true,
  }),
  deal_documents: define("deal_documents", {
    table: faDealDocuments,
    managed: ["uploaded_by"],
    filters: ["id", "deal_id", "doc_type"],
    defaultSort: ["created_at", "desc"],
    projectScoped: true,
    logged: true,
  }),
  watermark_logs: define("watermark_logs", {
    table: faWatermarkLogs,
    managed: ["distributed_by"],
    filters: ["id", "document_id", "firm_id", "contact_id", "recipient_type"],
    search: ["watermark_text"],
    defaultSort: ["created_at", "desc"],
    logged: true,
  }),
  deal_roadshow_summaries: define("deal_roadshow_summaries", {
    table: faDealRoadshowSummaries,
    dates: ["week_start"],
    filters: ["id", "deal_id"],
    sort: ["week_start", "created_at"],
    defaultSort: ["week_start", "desc"],
    projectScoped: true,
    logged: true,
  }),
  investment_firms: define("investment_firms", {
    table: faInvestmentFirms,
    filters: ["id", "room_id"],
    search: ["org_name", "org_english_name"],
    sort: ["created_at", "updated_at", "org_name"],
    defaultSort: ["org_name", "asc"],
    logged: true,
  }),
  investor_contacts: define("investor_contacts", {
    table: faInvestorContacts,
    filters: ["id", "firm_id", "room_id"],
    search: ["name", "english_name", "title"],
    sort: ["created_at", "updated_at", "name"],
    defaultSort: ["name", "asc"],
    logged: true,
  }),
  investment_events: define("investment_events", {
    table: faInvestmentEvents,
    filters: ["id", "deal_id"],
    search: ["short_name", "company_full_name", "description"],
    sort: ["created_at", "updated_at", "short_name"],
    defaultSort: ["created_at", "desc"],
    logged: true,
  }),
  investment_event_rounds: define("investment_event_rounds", {
    table: faInvestmentEventRounds,
    filters: ["id", "event_id"],
    search: ["funding_round", "funding_amount", "valuation"],
    sort: ["created_at", "updated_at"],
    defaultSort: ["created_at", "asc"],
    logged: true,
  }),
  custom_options: define("custom_options", {
    table: faCustomOptions,
    filters: ["id", "category"],
    search: ["label"],
    sort: ["sort_order", "label"],
    defaultSort: ["sort_order", "asc"],
    readOnly: true,
  }),
  track_categories: define("track_categories", {
    table: faTrackCategories,
    filters: ["id", "parent_id"],
    search: ["name"],
    sort: ["sort_order", "name"],
    defaultSort: ["sort_order", "asc"],
    readOnly: true,
  }),
  profiles: define("profiles", {
    table: faProfiles,
    dates: ["joined_at"],
    filters: ["id", "user_id"],
    search: ["chinese_name", "english_name", "title"],
    defaultSort: ["created_at", "asc"],
    readOnly: true,
  }),
  deal_state_changes: define("deal_state_changes", {
    table: faExtDealStateChanges,
    filters: ["id", "deal_id"],
    sort: ["created_at"],
    defaultSort: ["created_at", "desc"],
    readOnly: true,
  }),
  activity_log: define("activity_log", {
    table: faExtActivityLog,
    filters: ["id", "deal_id", "resource", "record_id", "source"],
    sort: ["created_at"],
    defaultSort: ["created_at", "desc"],
    readOnly: true,
  }),
  /** 概览页上的助手成果。助手在项目对话里做完一件事写一行；人自己改的写入不经过这里。 */
  deal_insights: define("deal_insights", {
    table: faExtDealInsights,
    managed: ["actor_id"],
    filters: ["id", "deal_id", "kind"],
    search: ["title", "body"],
    sort: ["created_at"],
    defaultSort: ["created_at", "desc"],
    projectScoped: true,
  }),
};

export function resourceOf(name: string): FaResource {
  const resource = (FA_RESOURCES as Partial<Record<string, FaResource>>)[name];
  if (!resource) throw new FaDataError("resource_not_found", `没有这个资源：${name}`);
  return resource;
}

/** 表名和列名只能来自登记表，不来自请求；这里再拦一道，名字里只能有字母、数字和下划线。 */
export function identifier(name: string): SQL {
  if (!/^[a-z][a-z0-9_]*$/u.test(name)) throw new FaDataError("invalid_query", `无效的名字：${name}`);
  return sql`${sql.identifier(name)}`;
}

export function tableName(table: SQLiteTable): string {
  return getTableConfig(table).name;
}

export interface FaColumnRef {
  readonly column: FaColumn;
  /** 属于扩展表的列。 */
  readonly ext: boolean;
}

export function columnOf(resource: FaResource, name: string): FaColumnRef | null {
  const base = resource.columns.find((column) => column.name === name);
  if (base) return { column: base, ext: false };
  const extra = resource.ext?.columns.find((column) => column.name === name);
  return extra ? { column: extra, ext: true } : null;
}
