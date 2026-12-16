/**
 * FA 内容区的读写接口：每张表一套列出、取一条、新增、修改、删除。
 * 形状照 SaaS 的通用接口（/fa/<表名>），以后把这里的本地实现换成同步的实现，界面不用动。
 *
 * 每次写入都做四件事：按列校验；查权限（项目的表只有项目成员和超级管理员能改；机构和投资人只有超级管理员能删）；跑规则；记一条活动记录。
 * “确认”是一个单独的动作，和“存草稿”分开：走这里的写入都是确认过的结果（方案 5.1 第 3、4 条）。
 */
import { sql, type SQL } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { actorOf, actorOrNullOf, localActorRowOf, type FaActor } from "./actor.js";
import { FaDataError } from "./errors.js";
import {
  afterCreate,
  afterRemove,
  afterUpdate,
  assertDocumentAccessible,
  assertProjectMember,
  changesOf,
  logActivity,
  prepareBoardMove,
  prepareCreate,
  prepareRemove,
  prepareUpdate,
  retiredRoomOf,
  ruleInputsOf,
  type FaBoardMove,
  type FaChange,
  type FaRuleContext,
  type FaWriteSource,
} from "./rules.js";
import { columnOf, identifier, resourceOf, tableName, type FaResource, type FaResourceName } from "./resources.js";
import { cardFieldsOf, mergeNotes } from "./call-report-note.js";
import { deleteRow, insertRow, selectById, toApiRow, updateRow, type FaDb, type FaRow } from "./rows.js";
import { validateMoneyValue } from "./money.js";
import { escapeLike, isUuid, parseFilterValue, toDbValue, validateValue } from "./values.js";

const DEFAULT_PAGE_SIZE = 200;
const MAX_PAGE_SIZE = 2000;
const MAX_SEARCH_LENGTH = 120;
const LIST_KEYS = new Set(["page", "pageSize", "q", "sort", "order"]);
/** 筛选键的后缀：不早于、不晚于。只用在时间和日期列上。 */
const RANGE_SUFFIX = /_(gte|lte)$/u;

/** 没有交进别的做法时，房间至少标成删掉：侧栏、搜索、启动时的补数据都只认没删的房间。 */
function markRoomRetired(db: GatewayDatabase, roomId: string, at: Date): void {
  db.run(sql`update rooms set deleted_at = ${at.getTime()}, updated_at = ${at.getTime()} where id = ${roomId} and deleted_at is null`);
}

/** 一次人工或助手的写入，在事务提交前发出去。给以后的同步模块用：在这里把写入放进站箱。 */
export interface FaWriteEvent {
  readonly action: "create" | "update" | "delete";
  readonly resource: FaResourceName;
  readonly recordId: string;
  readonly dealId: string | null;
  readonly source: FaWriteSource;
  readonly evidence: unknown;
  readonly at: string;
  /** 这次写入的来路。云端整表拉下来的不进箱。 */
  readonly origin?: "cloud" | "repair" | "other";
  /** 改以前的样子；新增时是 null。 */
  readonly before: FaRow | null;
  /** 改以后的样子；删除时是 null。 */
  readonly after: FaRow | null;
  readonly changes: readonly FaChange[];
}

export interface FaPage {
  readonly items: FaRow[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface FaDataServiceOptions {
  /**
   * 机构、投资人带着房间时，删掉它们要连房间一起删（软删除）。删房间归知识库模块，组合根把那个做法交进来；
   * 没交时只把房间标成删掉。
   */
  readonly retireRoom?: (roomId: string) => void;
}

/** 写回来的来路：云端整表拉取、读接口顺带的修复、或者别处。只有云端拉下来的不进箱。 */
export type FaWriteOrigin = "cloud" | "repair" | "other";

/**
 * 一次写入的来路。来源是助手时带上依据是哪一段。
 * origin 由同一次写入的上下文带到观察点（写入规则里的 ctx 也带着它），进箱的观察点据此让路。
 */
export interface FaWriteContext {
  readonly source?: FaWriteSource;
  readonly evidence?: unknown;
  readonly origin?: FaWriteOrigin;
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
  /** 调用方指定了按哪一列排。 */
  readonly ordered: boolean;
}

/** 查询串里同一个键出现多次时取第一个。 */
function first(raw: string | number | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw === undefined ? undefined : String(raw);
}

function parseListQuery(resource: FaResource, raw: FaQuery): FaListQuery {
  const filters: FaRow = {};
  for (const [key, value] of Object.entries(raw)) {
    if (LIST_KEYS.has(key)) continue;
    // 列名后面可以带 _gte（不早于）或 _lte（不晚于）：deadline_lte 这样的键。
    // 只用在能筛选或能排序的时间和日期列上；取相等的值时仍然只能用登记过的筛选列。
    const column = key.replace(RANGE_SUFFIX, "");
    const ranged = column !== key;
    const ref = columnOf(resource, column);
    const timeKind = ref?.column.kind === "timestamp" || ref?.column.kind === "date";
    const allowed = ref !== null && (ranged
      ? timeKind && (resource.filters.includes(column) || resource.sort.includes(column))
      : resource.filters.includes(column));
    if (!allowed) throw new FaDataError("invalid_query", `这一列不能用来筛选：${column}`, column);
    const parsed = parseFilterValue(ref.column.kind, first(value) ?? "");
    if (!parsed.valid) throw new FaDataError("invalid_query", parsed.message, column);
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
    ordered: sort !== "",
  };
}

/** 按列校验一份输入，返回接口上的值。由服务填的列不收。新增时缺的可以走默认值，所以 null 只在可空列才收。导出给别的入口在写入以前先校验，例如 fa-data-mcp 新建项目。 */
export function validateBody(resource: FaResource, body: unknown, mode: "create" | "update"): FaRow {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new FaDataError("invalid_value", "要送一个对象");
  const values: FaRow = {};
  for (const [key, value] of Object.entries(body)) {
    // 只给规则用的字段（例如改状态时附的说明）不是表里的列，修改时收下，交给规则。
    if (mode === "update" && ruleInputsOf(resource).includes(key)) {
      if (typeof value !== "string") throw new FaDataError("invalid_value", "要是一段文字", key);
      if (value !== undefined) values[key] = value;
      continue;
    }
    // 立项评估判断卡的几个字段不在表里：交给 call-report-note 并回备注列。只收认识的字段。
    if (resource.derived.includes("review_card") && Object.hasOwn(cardFieldsOf({ [key]: value }) ?? {}, key)) {
      values[key] = value;
      continue;
    }
    const ref = columnOf(resource, key);
    if (!ref || ref.column.managed) throw new FaDataError("invalid_value", `没有这一列，或者它不由调用方填：${key}`, key);
    const error = value === undefined
      ? null
      : validateValue(ref.column.kind, value, ref.column.nullable) ?? validateMoneyValue(resource.name, key, value);
    if (error) throw new FaDataError("invalid_value", error, key);
    if (value !== undefined) values[key] = value;
  }
  // 编号的格式先查，不等碰到库再报。
  if (values.id !== undefined && !isUuid(values.id)) throw new FaDataError("invalid_value", "编号要是不带前缀的 uuid", "id");
  if (mode === "create") {
    // 缺的必填列一次说全，调用方不用缺一个补一次。
    const missing = allColumns(resource)
      .filter((column) => !column.managed && column.required && values[column.name] === undefined)
      .map((column) => column.name);
    if (missing.length > 0) throw new FaDataError("invalid_value", `新增时必须给：${missing.join("、")}`, missing[0]);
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
  private writeObserver: ((event: FaWriteEvent) => void) | null = null;

  private readonly retireRoom: (roomId: string) => void;

  constructor(private readonly db: GatewayDatabase, private readonly now: () => Date = () => new Date(), options: FaDataServiceOptions = {}) {
    this.retireRoom = options.retireRoom ?? ((roomId) => { markRoomRetired(this.db, roomId, this.now()); });
  }

  /** 本地当前用户和他的角色；还没建好是 null。界面从这里知道他是不是超级管理员。 */
  actor(): FaActor | null {
    return actorOrNullOf(this.db as unknown as FaDb);
  }

  /** 这一条在不在：同步整表写回来时分辨该新增还是该改。 */
  exists(name: string, id: string): boolean {
    return selectById(this.db as unknown as FaDb, resourceOf(name), id) !== null;
  }

  list(name: string, raw: FaQuery): FaPage {
    const resource = resourceOf(name);
    const query = parseListQuery(resource, raw);
    const where: SQL[] = [];
    for (const [key, value] of Object.entries(query.filters)) {
      const column = key.replace(RANGE_SUFFIX, "");
      const dbValue = toDbValue(columnOf(resource, column)!.column.kind, value);
      const range = RANGE_SUFFIX.exec(key)?.[1];
      if (range === "gte") where.push(sql`${identifier(column)} >= ${dbValue}`);
      else if (range === "lte") where.push(sql`${identifier(column)} <= ${dbValue}`);
      else where.push(sql`${identifier(column)} = ${dbValue}`);
    }
    if (query.q) {
      const pattern = `%${escapeLike(query.q)}%`;
      where.push(sql`(${sql.join(resource.search.map((column) => sql`${identifier(column)} like ${pattern} escape '\\'`), sql` or `)})`);
    }
    const table = identifier(tableName(resource.table));
    const whereSql = where.length > 0 ? sql` where ${sql.join(where, sql` and `)}` : sql.empty();
    const total = (this.db.get(sql`select count(*) as total from ${table}${whereSql}`) as { total: number }).total;
    // 同事表按默认顺序列出时，本地当前用户排在最前：界面拿第一行当“我”，两边靠这一条对上。调用方指定了按哪一列排，就照他的排。
    const me = resource.name === "profiles" && !query.ordered ? localActorRowOf(this.db)?.id : undefined;
    const orderKeys: SQL[] = me ? [sql`(id = ${me}) desc`, identifier(query.sort)] : [identifier(query.sort)];
    const base = this.db.all(
      // 第二关键字用 rowid，不用随机生成的编号：同一时刻的多条记录，倒序时后写的在前，正序时先写的在前。
      sql`select * from ${table}${whereSql} order by ${sql.join(orderKeys, sql`, `)} ${sql.raw(query.order)}, rowid ${sql.raw(query.order)} limit ${query.pageSize} offset ${(query.page - 1) * query.pageSize}`,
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

  create(name: string, body: unknown, context: FaWriteContext = {}): FaRow {
    const resource = resourceOf(name);
    if (resource.readOnly) throw new FaDataError("read_only", "这一类记录在这里只能看");
    const values = validateBody(resource, body, "create");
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
      // 立项评估的判断卡：几个字段并回本地备注列。
      if (resource.derived.includes("review_card")) {
        const notes = mergeNotes(undefined, row, true);
        if (notes !== undefined) row.other_notes = notes;
      }
      insertRow(db, resource, row);
      afterCreate(ctx, resource, selectById(db, resource, id)!);
      const saved = selectById(db, resource, id)!;
      const changes = changesOf(comparableFields(resource), {}, saved).filter((change) => change.after !== null);
      logActivity(ctx, { resource: resource.name, recordId: id, action: "create", dealId: dealIdOf(resource, saved), changes });
      this.notify(ctx, { action: "create", resource: resource.name, recordId: id, dealId: dealIdOf(resource, saved), before: null, after: saved, changes });
      return saved;
    }, context);
  }

  update(name: string, id: string, body: unknown, context: FaWriteContext = {}): FaRow {
    const resource = resourceOf(name);
    if (resource.readOnly) throw new FaDataError("read_only", "这一类记录在这里只能看");
    const patch = validateBody(resource, body, "update");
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
      // 立项评估的判断卡：只给了卡上字段时，并回本地备注列一起写。
      if (resource.derived.includes("review_card")) {
        const notes = mergeNotes(before.other_notes, patch, false);
        if (notes !== undefined) patch.other_notes = notes;
      }
      prepareUpdate(ctx, resource, before, patch);
      updateRow(db, resource, id, { ...patch, updated_at: ctx.now.toISOString(), updated_by: ctx.actor.id });
      afterUpdate(ctx, resource, before, selectById(db, resource, id)!, patch);
      const saved = selectById(db, resource, id)!;
      const changes = changesOf(comparableFields(resource), before, saved);
      if (changes.length > 0 || context.origin !== "cloud") {
        logActivity(ctx, { resource: resource.name, recordId: id, action: "update", dealId: dealIdOf(resource, saved), changes });
      }
      this.notify(ctx, { action: "update", resource: resource.name, recordId: id, dealId: dealIdOf(resource, saved), before, after: saved, changes });
      return saved;
    }, context);
  }

  /**
   * 看板里拖了一张卡片：换列改状态、同一列只调排位（board_rank）。
   * 换列走和“改状态”同一条检查；状态变更的记录、工作项的联动都照旧。
   * 用户在拖之前写的原因（暂停、丢失、不接）一并放进同一次修改。返回改后的项目。
   */
  moveDealOnBoard(id: string, move: FaBoardMove, context: FaWriteContext = {}): FaRow {
    return this.inTransaction((db, ctx) => {
      const resource = resourceOf("deals");
      const before = selectById(db, resource, id);
      if (!before) throw new FaDataError("record_not_found", "记录不存在");
      assertProjectMember(db, id, ctx.actor);
      // 换列要写的字段已由规则查过一遍；这里连同排位一起交回同一套更新流程，改动记录、工作项联动也照旧。
      const fields = prepareBoardMove(ctx, before, move);
      const patch: FaRow = { ...fields, board_rank: move.rank };
      prepareUpdate(ctx, resource, before, patch);
      updateRow(db, resource, id, { ...patch, updated_at: ctx.now.toISOString(), updated_by: ctx.actor.id });
      afterUpdate(ctx, resource, before, selectById(db, resource, id)!, patch);
      const saved = selectById(db, resource, id)!;
      const changes = changesOf(comparableFields(resource), before, saved);
      logActivity(ctx, { resource: resource.name, recordId: id, action: "update", dealId: id, changes });
      this.notify(ctx, { action: "update", resource: resource.name, recordId: id, dealId: id, before, after: saved, changes });
      return saved;
    }, context);
  }

  remove(name: string, id: string, context: FaWriteContext = {}): void {
    const resource = resourceOf(name);
    if (resource.readOnly) throw new FaDataError("read_only", "这一类记录在这里只能看");
    this.inTransaction((db, ctx) => {
      const before = selectById(db, resource, id);
      if (!before) throw new FaDataError("record_not_found", "记录不存在");
      if (resource.projectScoped && dealKey(resource, before) !== null) assertProjectMember(db, dealKey(resource, before), ctx.actor);
      prepareRemove(ctx, resource, before);
      afterRemove(ctx, resource, before);
      // 机构和投资人带着房间的，房间跟着删。不删的话机构页还挂在侧栏里，启动补数据、确认待确认项时又会按房间把这一行补回来。
      const roomId = retiredRoomOf(db, resource, before);
      if (roomId) this.retireRoom(roomId);
      deleteRow(db, resource, id);
      logActivity(ctx, { resource: resource.name, recordId: id, action: "delete", dealId: dealIdOf(resource, before) });
      this.notify(ctx, { action: "delete", resource: resource.name, recordId: id, dealId: dealIdOf(resource, before), before, after: null, changes: [] });
      return undefined;
    }, context);
  }

  /**
   * 写入观察点：每次人工或助手的写入，在事务提交前调用一次，带上改前、改后、来源、依据。
   * 给以后的同步模块用（在那里把写放进站箱）。规则带来的写入不走这里：它们不出这三个方法。
   * 观察点抛错时，这次写入跟着撤回。
   */
  observeWrites(observer: (event: FaWriteEvent) => void): void {
    this.writeObserver = observer;
  }

  private notify(ctx: FaRuleContext, event: Omit<FaWriteEvent, "source" | "evidence" | "at">): void {
    if (!this.writeObserver) return;
    this.writeObserver({ ...event, source: ctx.source, evidence: ctx.evidence, at: ctx.now.toISOString(), origin: ctx.origin ?? "other" });
  }

  /** 一次写入在一个事务里做完：建上下文、跑调用方的步骤。库里拦下的重复记录翻译成接口的错误。 */
  private inTransaction<T>(step: (db: FaDb, ctx: FaRuleContext) => T, context: FaWriteContext): T {
    const now = this.now();
    try {
      return this.write(step, now, context);
    } catch (error) {
      if (isUniqueViolation(error)) throw new FaDataError("duplicate", "已经有这样的一条记录");
      throw error;
    }
  }

  private write<T>(step: (db: FaDb, ctx: FaRuleContext) => T, now: Date, context: FaWriteContext): T {
    return this.db.transaction((tx) => {
      const db = tx as unknown as FaDb;
      const ctx = {
        db,
        actor: actorOf(db),
        now,
        source: context.source ?? "human",
        evidence: context.evidence ?? null,
        origin: context.origin ?? "other",
      } as FaRuleContext;
      return step(db, ctx);
    });
  }
}

