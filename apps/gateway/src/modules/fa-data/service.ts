/**
 * FA 内容区的读写接口：每张表一套列出、取一条、新增、修改、删除。
 * 形状照 SaaS 的通用接口（/fa/<表名>），以后把这里的本地实现换成同步的实现，界面不用动。
 *
 * 每次写入都做四件事：按列校验；查权限（项目的表只有项目成员能改）；跑规则；记一条活动记录。
 * “确认”是一个单独的动作，和“存草稿”分开：走这里的写入都是确认过的结果（方案 5.1 第 3、4 条）。
 */
import { sql, type SQL } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { FaDataError } from "./errors.js";
import {
  actorOf,
  afterCreate,
  afterRemove,
  afterUpdate,
  assertDocumentAccessible,
  assertProjectMember,
  changesOf,
  logActivity,
  prepareCreate,
  prepareUpdate,
  ruleInputsOf,
  type FaRuleContext,
  type FaWriteSource,
} from "./rules.js";
import { columnOf, identifier, resourceOf, tableName, type FaResource } from "./resources.js";
import { deleteRow, insertRow, selectById, toApiRow, updateRow, type FaDb, type FaRow } from "./rows.js";
import { escapeLike, isUuid, parseFilterValue, toDbValue, validateValue } from "./values.js";

const DEFAULT_PAGE_SIZE = 200;
const MAX_PAGE_SIZE = 2000;
const MAX_SEARCH_LENGTH = 120;
const LIST_KEYS = new Set(["page", "pageSize", "q", "sort", "order"]);

export interface FaPage {
  readonly items: FaRow[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

/** 一次写入的来路。来源是助手时带上依据是哪一段。 */
export interface FaWriteContext {
  readonly source: FaWriteSource;
  readonly evidence?: unknown;
}

/** 列表的查询串。数字先由请求层转成文字，测试里可以直接给数字。 */
export type FaQuery = Record<string, string | number | string[] | undefined>;

interface FaListQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly q: string;
  readonly filters: FaRow;
  readonly sort: string;
  readonly order: "asc" | "desc";
}

/** 查询串里同一个键出现多次时取第一个。 */
function first(raw: string | number | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw === undefined ? undefined : String(raw);
}

function parseListQuery(resource: FaResource, raw: FaQuery): FaListQuery {
  const filters: FaRow = {};
  for (const [key, value] of Object.entries(raw)) {
    if (LIST_KEYS.has(key)) continue;
    const ref = columnOf(resource, key);
    if (!ref || !resource.filters.includes(key)) throw new FaDataError("invalid_query", `这一列不能用来筛选：${key}`, key);
    const parsed = parseFilterValue(ref.column.kind, first(value) ?? "");
    if (!parsed.valid) throw new FaDataError("invalid_query", parsed.message, key);
    filters[key] = parsed.value;
  }
  const integer = (field: "page" | "pageSize", fallback: number, max: number): number => {
    const rawValue = first(raw[field]);
    if (rawValue === undefined || rawValue === "") return fallback;
    const value = Number(rawValue);
    if (!Number.isInteger(value) || value < 1 || value > max) throw new FaDataError("invalid_query", "要是不小于 1 的整数", field);
    return value;
  };
  const q = (first(raw.q) ?? "").trim();
  if (q.length > MAX_SEARCH_LENGTH) throw new FaDataError("invalid_query", `不能超过 ${String(MAX_SEARCH_LENGTH)} 个字符`, "q");
  if (q && resource.search.length === 0) throw new FaDataError("invalid_query", "这一类记录不能搜索", "q");
  const sort = first(raw.sort) ?? "";
  if (sort && !resource.sort.includes(sort)) throw new FaDataError("invalid_query", "不能按这一列排序", "sort");
  const order = first(raw.order) ?? "";
  if (order && order !== "asc" && order !== "desc") throw new FaDataError("invalid_query", "要写 asc 或 desc", "order");
  const [defaultColumn, defaultOrder] = resource.defaultSort;
  return {
    page: integer("page", 1, 1_000_000),
    pageSize: integer("pageSize", DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE),
    q,
    filters,
    sort: sort || defaultColumn,
    order: (order || (sort ? "asc" : defaultOrder)) as "asc" | "desc",
  };
}

/** 按列校验一份输入，返回接口上的值。由服务填的列不收。新增时缺的可以走默认值，所以 null 只在可空列才收。 */
function parseBody(resource: FaResource, body: unknown, mode: "create" | "update"): FaRow {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new FaDataError("invalid_value", "要送一个对象");
  const values: FaRow = {};
  for (const [key, value] of Object.entries(body)) {
    // 只给规则用的字段（例如改状态时附的说明）不是表里的列，修改时收下，交给规则。
    if (mode === "update" && ruleInputsOf(resource).includes(key)) {
      if (typeof value !== "string") throw new FaDataError("invalid_value", "要是一段文字", key);
      if (value !== undefined) values[key] = value;
      continue;
    }
    const ref = columnOf(resource, key);
    if (!ref || ref.column.managed) throw new FaDataError("invalid_value", `没有这一列，或者它不由调用方填：${key}`, key);
    const error = value === undefined ? null : validateValue(ref.column.kind, value, ref.column.nullable);
    if (error) throw new FaDataError("invalid_value", error, key);
    if (value !== undefined) values[key] = value;
  }
  // 编号的格式先查，不等碰到库再报。
  if (values.id !== undefined && !isUuid(values.id)) throw new FaDataError("invalid_value", "编号要是不带前缀的 uuid", "id");
  if (mode === "create") {
    for (const column of allColumns(resource)) {
      if (!column.managed && column.required && values[column.name] === undefined) {
        throw new FaDataError("invalid_value", `新增时必须给：${column.name}`, column.name);
      }
    }
  } else {
    // 编号是别的记录外键指向的目标，建好以后不能改。
    if (values.id !== undefined) throw new FaDataError("invalid_value", "编号不能改", "id");
    if (Object.keys(values).length === 0) throw new FaDataError("empty_update", "没有要改的字段");
  }
  return values;
}

function allColumns(resource: FaResource) {
  return [...resource.columns, ...(resource.ext?.columns ?? [])].filter((column) => column.name !== "record_id");
}

/** 活动记录里要比的那几列：调用方能填的列，加上编号。 */
function comparableFields(resource: FaResource): string[] {
  return ["id", ...allColumns(resource).filter((column) => !column.managed).map((column) => column.name)];
}

/** 库里拦下的唯一约束：一个项目一项工作、一个项目一家机构这样的重复。查询库会把原始错误包在 cause 里，两处都看。 */
function isUniqueViolation(error: unknown): boolean {
  const code = uniqueCode(error) ?? uniqueCode((error as { cause?: unknown } | null)?.cause);
  return code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT_PRIMARYKEY";
}

function uniqueCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

/** 一条记录属于哪个项目：项目自己的那一行用它的编号，其余的用 deal_id。 */
function dealKey(resource: FaResource, row: FaRow): unknown {
  return resource.name === "deals" ? row.id : row.deal_id;
}

function dealIdOf(resource: FaResource, row: FaRow): string | null {
  const key = dealKey(resource, row);
  return typeof key === "string" ? key : null;
}

export class FaDataService {
  constructor(private readonly db: GatewayDatabase, private readonly now: () => Date = () => new Date()) {}

  list(name: string, raw: FaQuery): FaPage {
    const resource = resourceOf(name);
    const query = parseListQuery(resource, raw);
    const where: SQL[] = [];
    for (const [key, value] of Object.entries(query.filters)) {
      where.push(sql`${identifier(key)} = ${toDbValue(columnOf(resource, key)!.column.kind, value)}`);
    }
    if (query.q) {
      const pattern = `%${escapeLike(query.q)}%`;
      where.push(sql`(${sql.join(resource.search.map((column) => sql`${identifier(column)} like ${pattern} escape '\\'`), sql` or `)})`);
    }
    const table = identifier(tableName(resource.table));
    const whereSql = where.length > 0 ? sql` where ${sql.join(where, sql` and `)}` : sql.empty();
    const total = (this.db.get(sql`select count(*) as total from ${table}${whereSql}`) as { total: number }).total;
    const base = this.db.all(
      // 第二关键字用 rowid，不用随机生成的编号：同一时刻的多条记录，倒序时后写的在前，正序时先写的在前。
      sql`select * from ${table}${whereSql} order by ${identifier(query.sort)} ${sql.raw(query.order)}, rowid ${sql.raw(query.order)} limit ${query.pageSize} offset ${(query.page - 1) * query.pageSize}`,
    ) as FaRow[];
    return { items: this.joinExt(resource, base), total, page: query.page, pageSize: query.pageSize };
  }

  /** 基础表的行配上扩展表的行。 */
  private joinExt(resource: FaResource, base: FaRow[]): FaRow[] {
    const ids = base.map((row) => String(row.id));
    const extra = new Map<string, FaRow>();
    if (resource.ext && ids.length > 0) {
      const rows = this.db.all(
        sql`select * from ${identifier(tableName(resource.ext.table))} where record_id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`,
      ) as FaRow[];
      for (const row of rows) extra.set(String(row.record_id), row);
    }
    return base.map((row) => toApiRow(resource, row, extra.get(String(row.id)) ?? null));
  }

  get(name: string, id: string): FaRow {
    const row = selectById(this.db, resourceOf(name), id);
    if (!row) throw new FaDataError("record_not_found", "记录不存在");
    return row;
  }

  create(name: string, body: unknown, context: { source?: FaWriteSource; evidence?: unknown } = {}): FaRow {
    const resource = resourceOf(name);
    if (resource.readOnly) throw new FaDataError("read_only", "这一类记录在这里只能看");
    const values = parseBody(resource, body, "create");
    const id = typeof values.id === "string" ? values.id : crypto.randomUUID();
    return this.inTransaction((db, ctx) => {
      // 新建项目本身不查成员：创建人在规则里自动进团队。其余属于项目的记录，要先确认是那个项目的成员。
      // 不归任何项目的记录（比如没关联项目的会议）不属于谁，不查。
      if (resource.projectScoped && resource.name !== "deals" && typeof values.deal_id === "string") assertProjectMember(db, values.deal_id, ctx.actor);
      // 分发记录改的是文件所在项目的对接记录，所以也按文件查成员。
      if (resource.name === "watermark_logs") assertDocumentAccessible(db, values.document_id, ctx.actor);
      const row: FaRow = {
        ...values,
        id,
        created_by: ctx.actor.id,
        updated_by: ctx.actor.id,
        created_at: ctx.now.toISOString(),
        updated_at: ctx.now.toISOString(),
      };
      prepareCreate(ctx, resource, row);
      insertRow(db, resource, row);
      afterCreate(ctx, resource, selectById(db, resource, id)!);
      const saved = selectById(db, resource, id)!;
      logActivity(ctx, {
        resource: resource.name,
        recordId: id,
        action: "create",
        dealId: dealIdOf(resource, saved),
        changes: changesOf(comparableFields(resource), {}, saved).filter((change) => change.after !== null),
      });
      return saved;
    }, context);
  }

  update(name: string, id: string, body: unknown, context: { source?: FaWriteSource; evidence?: unknown } = {}): FaRow {
    const resource = resourceOf(name);
    if (resource.readOnly) throw new FaDataError("read_only", "这一类记录在这里只能看");
    const patch = parseBody(resource, body, "update");
    return this.inTransaction((db, ctx) => {
      const before = selectById(db, resource, id);
      if (!before) throw new FaDataError("record_not_found", "记录不存在");
      // 原来归一个项目，或者这次挂到一个项目上：两个项目都要是成员才改得动。
      if (resource.projectScoped) {
        const next = resource.name === "deals" ? null : patch.deal_id ?? null;
        for (const dealId of new Set([dealKey(resource, before), next])) {
          if (typeof dealId === "string") assertProjectMember(db, dealId, ctx.actor);
        }
      }
      if (resource.name === "watermark_logs") assertDocumentAccessible(db, patch.document_id ?? before.document_id, ctx.actor);
      prepareUpdate(ctx, resource, before, patch);
      updateRow(db, resource, id, { ...patch, updated_at: ctx.now.toISOString(), updated_by: ctx.actor.id });
      afterUpdate(ctx, resource, before, selectById(db, resource, id)!, patch);
      const saved = selectById(db, resource, id)!;
      logActivity(ctx, {
        resource: resource.name,
        recordId: id,
        action: "update",
        dealId: dealIdOf(resource, saved),
        changes: changesOf(comparableFields(resource), before, saved),
      });
      return saved;
    }, context);
  }

  remove(name: string, id: string, context: { source?: FaWriteSource; evidence?: unknown } = {}): void {
    const resource = resourceOf(name);
    if (resource.readOnly) throw new FaDataError("read_only", "这一类记录在这里只能看");
    this.inTransaction((db, ctx) => {
      const before = selectById(db, resource, id);
      if (!before) throw new FaDataError("record_not_found", "记录不存在");
      if (resource.projectScoped && dealKey(resource, before) !== null) assertProjectMember(db, dealKey(resource, before), ctx.actor);
      afterRemove(ctx, resource, before);
      deleteRow(db, resource, id);
      logActivity(ctx, { resource: resource.name, recordId: id, action: "delete", dealId: dealIdOf(resource, before) });
      return undefined;
    }, context);
  }

  /** 一次写入在一个事务里做完：建上下文、跑调用方的步骤。库里拦下的重复记录翻译成接口的错误。 */
  private inTransaction<T>(step: (db: FaDb, ctx: FaRuleContext) => T, context: { source?: FaWriteSource; evidence?: unknown }): T {
    const now = this.now();
    try {
      return this.write(step, now, context);
    } catch (error) {
      if (isUniqueViolation(error)) throw new FaDataError("duplicate", "已经有这样的一条记录");
      throw error;
    }
  }

  private write<T>(step: (db: FaDb, ctx: FaRuleContext) => T, now: Date, context: { source?: FaWriteSource; evidence?: unknown }): T {
    return this.db.transaction((tx) => {
      const db = tx as unknown as FaDb;
      const ctx = {
        db,
        actor: actorOf(db),
        now,
        source: context.source ?? "human",
        evidence: context.evidence ?? null,
      };
      return step(db, ctx);
    });
  }
}

