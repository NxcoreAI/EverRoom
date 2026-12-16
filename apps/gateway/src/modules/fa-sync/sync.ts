/**
 * FA 云端同步：出站箱、推送、拉取、删除比对。方案见 docs/design/fa-cloud-sync-plan.zh-CN.md。
 *
 * 云端是 everroom_fa_saas 的 /api/v1/fa。SaaS 定的方向：桌面端定期整表拉取，不做变更流水、
 * 不做墓碑、不做过期校验。云端为准，冲突时用云端的数据，本地那次修改记一条动态。
 *
 * 两端共用的资源名和 SaaS 一样（/fa/<资源名>），列名都是下划线写法，接口上的行原样可推可收。
 * 只同步两边都有的核心表；会议前后自动化那几张工作过程的表只在本机，不进同步。
 */
import { sql } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { ensureLocalActor, localActorRowOf } from "../fa-data/actor.js";
import { resourceOf, tableName } from "../fa-data/resources.js";
import { emptyProjectRoom } from "../fa-data/project-room.js";
import { insertRow, selectById, updateRow, type FaDb, type FaRow } from "../fa-data/rows.js";
import { ensureFaPresets, isBuiltInOption } from "../fa-data/options.js";
import { storedInYuan, yuanInStorage } from "../fa-data/money.js";
import type { FaDataService, FaWriteEvent } from "../fa-data/service.js";

/* ── 资源对照 ── */

/** 同步的业务表：本地资源名 = SaaS 资源名。顺序是整表顺序，推送时另按 pushOrderOf 排。 */
export const FA_SYNC_RESOURCES = [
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
] as const;

export type FaSyncResource = (typeof FA_SYNC_RESOURCES)[number];

/** 推送时要摘掉的列：作者由服务端填；room_id、机构编号和本地扩展列云端没有。时间列照推。 */
const CLIENT_SKIP = new Set([
  "created_by",
  "updated_by",
  "uploaded_by",
  "distributed_by",
  "feedback_updated_by",
  "room_id",
  "tenant_id",
  "contact_ids",
  "investor_feedbacks",
  "disposition",
  "reasons",
  "next_action",
  "next_due_at",
  "owed",
  "reopen_condition",
  "note",
  "step",
  "last_contact_at",
  "fa_fee",
]);

/** 拉取时也要摘掉的作者列（本地由服务填）。 */
const AUTHOR_COLUMNS = new Set(["created_by", "updated_by", "uploaded_by", "distributed_by", "feedback_updated_by"]);

/**
 * 云端不让写的列：作者列和审计时间列（created_at / updated_at）由服务端维护，带上就整条 422。
 * 推送时摘掉，云端的值由云端自己填。
 */
const CLOUD_PROTECTED = new Set([...AUTHOR_COLUMNS, "created_at", "updated_at"]);

/** 拉取时不接的本地独有列。 */
const LOCAL_ONLY_COLUMNS = new Set(["tenant_id", "contact_ids", "investor_feedbacks", "disposition", "reasons", "next_action", "next_due_at", "owed", "reopen_condition", "note", "step", "last_contact_at", "fa_fee", "in_directory", "local_file_id", "is_current", "board_rank"]);

/** 值是人员编号（本地人员编号）的列：推送时换成云端用户编号。 */
const PERSON_FIELDS = ["deal_owner", "internal_source", "team_members", "assignees", "attendees", "internal_attendees"] as const;

/** 推送顺序：人员档案最先，机构和投资人其次，再项目，再项目的下属记录。 */
export function pushOrderOf(resource: string): number {
  if (resource === "profiles") return 0;
  if (resource === "investment_firms" || resource === "investor_contacts") return 1;
  const index = FA_SYNC_RESOURCES.indexOf(resource as FaSyncResource);
  return index < 0 ? -1 : index + 2;
}

/**
 * 推给云端的一行（调用方给接口上的行）：去掉服务端填的、本地独有的、云端不让写的和空值，
 * 金额列换回云端存着的记法（预计融资是万元）。云端表照旧线上库建，不跟着本地改。
 * 云端整表下载走 selectResourceAll：那里给的就是本地存着的记法，正好同一种。
 */
export function pushableOf(resource: string, row: FaRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (CLIENT_SKIP.has(key) || LOCAL_ONLY_COLUMNS.has(key) || CLOUD_PROTECTED.has(key) || value === null || value === undefined) continue;
    out[key] = yuanInStorage(resource, key, value);
  }
  return out;
}

/* ── 出站箱 ── */

export interface FaSyncObserverOptions {
  now?: () => Date;
}

/**
 * 写入观察点：人工和助手的写入进箱，同一行多次改只留最后一条。
 * 规则的新增不进箱：规则最终由云端跑。规则改的、删的照进，因为本地改了云端也该跟着改。
 *
 * 没登录线上账号时也进箱。以前这里按“登录了才记”挡住，结果是本机登录态晚于网关启动
 * （登录态只存在网关内存里）时，登录以前写下的行不进箱；下一轮整表拉取照“云端为准”处理，
 * 云端没有这些行、本地又没有待推的箱子，于是把它们当成云端删掉的镜像行删掉。
 * 助手按项目概览的下一步自动建的待办就这样消失过。
 * 登录态晚到时还可能缺一项：本地当前用户还没对上云端编号，等推送时再换。
 */
export function createFaSyncObserver(db: GatewayDatabase, options: FaSyncObserverOptions = {}): (event: FaWriteEvent) => void {
  const now = options.now ?? (() => new Date());
  return (event) => {
    const resource = event.resource;
    // 云端整表拉下来写回本地的行：不能再推回云端。
    if (event.origin === "cloud") return;
    if (pushOrderOf(resource) < 0) return;
    if (event.source === "rule" && event.action === "create") return;
    const runner = db as unknown as FaDb;
    const pending = (runner.get(sql`select action from fa_sync_outbox where resource = ${resource} and record_id = ${event.recordId}`) as { action: string } | undefined)?.action;
    // 新建后又改：只留一条新建。其余按最后一次的动作。
    const action = pending === "create" && event.action === "update" ? "create" : event.action;
    const payload = action === "delete" || !event.after ? null : JSON.stringify(pushableOf(resource, event.after));
    runner.run(sql`insert into fa_sync_outbox (id, resource, record_id, action, payload, attempts, last_error, created_at, pushed_at)
      values (${crypto.randomUUID()}, ${resource}, ${event.recordId}, ${action}, ${payload}, 0, null, ${now().getTime()}, null)
      on conflict(resource, record_id) do update set action = ${action}, payload = ${payload},
        attempts = 0, last_error = null, created_at = ${now().getTime()}, pushed_at = null`);
  };
}

/* ── 云端接口 ── */

/**
 * 项目概览自动建的待办：说明开头的那句话。同步据此区分“云端还没有这种待办”和“人删掉的待办”。
 * 摘要里写的那一句出在 fa-summary/service.ts 的 TODO_SOURCE_PREFIX，改那里要一起改这里。
 */
const AUTO_TODO_PREFIX = "按项目概览的下一步自动建成：";
function isAutoTodo(row: Record<string, unknown>): boolean {
  return String(row.description ?? "").startsWith(AUTO_TODO_PREFIX);
}

/** 云端说“这条不存在”的回话：整表里没有、单条去问也只答这个。别的错（令牌过期等）不算。 */
function cloudRejectsRow(error: unknown): boolean {
  return (error as { status?: unknown })?.status === 404;
}

export interface FaCloudClient {
  list(resource: string, query: Record<string, string>): Promise<{ items: FaRow[]; total: number; page: number; pageSize: number }>;
  get(resource: string, id: string): Promise<FaRow>;
  create(resource: string, body: Record<string, unknown>): Promise<FaRow>;
  update(resource: string, id: string, body: Record<string, unknown>): Promise<FaRow>;
  remove(resource: string, id: string): Promise<void>;
  /** 项目文件的原件（云端的原件存储）。没有原件时云端答 409，这里按原话抛错。 */
  documentFile(id: string): Promise<{ buffer: Buffer; mime: string }>;
  /** 把一份原件传到云端（成员上传）：存到云端的对象存储，之后所有客户端从云端读。 */
  uploadDocumentFile(id: string, fileName: string, buffer: Buffer): Promise<{ uploadId: string }>;
}

const PAGE_SIZE = 2000;

function statusOf(error: unknown): number | undefined {
  return (error as { status?: number }).status;
}

/** 一页一页取完一张表。 */
export async function eachCloudPage(
  client: FaCloudClient,
  resource: string,
  query: Record<string, string>,
  onPage: (rows: FaRow[]) => void,
): Promise<number> {
  let page = 1;
  let seen = 0;
  for (;;) {
    const result = await client.list(resource, { ...query, page: String(page), pageSize: String(PAGE_SIZE) });
    seen += result.items.length;
    onPage(result.items);
    if (result.items.length < PAGE_SIZE || seen >= result.total) return seen;
    page += 1;
  }
}

/** 云端一张表现在的全部编号。删除用编号集合比对。按云端默认排序翻页：它只认登记过的排序列。 */
export async function cloudIdsOf(client: FaCloudClient, resource: string): Promise<Set<string>> {
  const ids = new Set<string>();
  await eachCloudPage(client, resource, {}, (rows) => {
    for (const row of rows) ids.add(String(row.id));
  });
  return ids;
}

export type PushResult = "pushed" | "conflict" | "empty";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** gateway_metadata 里存的一个 JSON 数组：坏了或者没有都给空数组。 */
function parseJsonArray(value: unknown): string[] {
  if (typeof value !== "string" || !value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/** 推一条。云端没有的本地新建行改成新建；云端已删的本地修改算冲突，不再推。 */
export async function pushOne(
  client: FaCloudClient,
  event: { resource: string; recordId: string; action: "create" | "update" | "delete"; payload: Record<string, unknown> | null },
): Promise<PushResult> {
  // 云端的编号是 uuid：本地的编号不是 uuid 时推不上去，也不能让云端另生成一个（本地就的编号就和云端对不上了）。
  if (!UUID.test(event.recordId)) throw new Error(`本地编号不是 uuid，推不到云端：${event.recordId}`);
  if (event.action === "delete") {
    try {
      await client.remove(event.resource, event.recordId);
    } catch (error) {
      if (statusOf(error) !== 404) throw error;
    }
    return "pushed";
  }
  if (!event.payload) return "empty";
  if (event.action === "create") {
    try {
      await client.create(event.resource, { ...event.payload, id: event.recordId });
      return "pushed";
    } catch (error) {
      const status = statusOf(error);
      if (status === 409 || status === 422) {
        // 云端已经有这条（重复推送）：改成更新。
        await client.update(event.resource, event.recordId, event.payload);
        return "pushed";
      }
      if (status === 404) throw error;
      throw error;
    }
  }
  try {
    await client.update(event.resource, event.recordId, event.payload);
    return "pushed";
  } catch (error) {
    if (statusOf(error) === 404) return "conflict";
    throw error;
  }
}

/** 冲突：云端已经删了这一条，本地这次修改没有推上去。在项目的动态里留一句。 */
export function logSyncConflict(runner: FaDb, resource: string, recordId: string, at: Date): void {
  const actor = ensureLocalActor(runner, at);
  runner.run(sql`insert into fa_ext_activity_log (id, actor_id, source, resource, record_id, action, deal_id, changes, evidence, created_at)
    values (${crypto.randomUUID()}, ${actor}, 'rule', ${resource}, ${recordId}, 'update', null,
      ${JSON.stringify([{ field: "sync", before: "local", after: "cloud" }])}, ${JSON.stringify({ reason: "云端已经删了这一条，本地的修改没有推上去" })}, ${at.getTime()})`);
}

/** 把出站箱推完，按资源顺序，一条失败不挡后面的。 */
export async function pushOutbox(db: GatewayDatabase, client: FaCloudClient, now: () => Date = () => new Date()): Promise<{ pushed: number; failed: number }> {
  const runner = db as unknown as FaDb;
  const people = localToRemotePeople(db);
  const rows = runner.all(sql`select id, resource, record_id as recordId, action, payload, attempts from fa_sync_outbox where pushed_at is null`) as Array<{
    id: string; resource: string; recordId: string; action: "create" | "update" | "delete"; payload: string | null; attempts: number;
  }>;
  rows.sort((a, b) => pushOrderOf(a.resource) - pushOrderOf(b.resource) || a.id.localeCompare(b.id));
  let pushed = 0;
  let failed = 0;
  for (const row of rows) {
    const raw = row.payload ? JSON.parse(row.payload) as Record<string, unknown> : null;
    // 箱子里早先存下的行可能带着云端不让写的时间戳：推送前按同一份规则再摘一次。
    const clean = raw && Object.fromEntries(Object.entries(raw).filter(([key, value]) => !CLOUD_PROTECTED.has(key) && value !== null && value !== undefined));
    // 人员编号先换成云端编号；换不了（本地当前用户还没有云端编号）就留到下一轮。
    const payload = clean && mapPersonFields(clean, people);
    if (raw && !payload) {
      runner.run(sql`update fa_sync_outbox set last_error = ${"等账号的云端编号建好再推"} where id = ${row.id}`);
      continue;
    }
    try {
      const result = await pushOne(client, { resource: row.resource, recordId: row.recordId, action: row.action, payload });
      if (result === "empty") {
        runner.run(sql`update fa_sync_outbox set attempts = attempts + 1, last_error = ${"没有可推送的内容"} where id = ${row.id}`);
        failed += 1;
        continue;
      }
      runner.run(sql`update fa_sync_outbox set pushed_at = ${now().getTime()}, last_error = null where id = ${row.id}`);
      if (result === "conflict") logSyncConflict(runner, row.resource, row.recordId, now());
      pushed += 1;
    } catch (error) {
      runner.run(sql`update fa_sync_outbox set attempts = attempts + 1, last_error = ${String((error as Error).message).slice(0, 300)} where id = ${row.id}`);
      failed += 1;
    }
  }
  return { pushed, failed };
}

/* ── 拉取 ── */

export interface PullSummary {
  resource: string;
  upserted: number;
  removed: number;
  error?: string;
}

/**
 * 云端的一行换成接口上的形式：云端的表和旧线上库同结构，金额已是存着的记法。
 * 拉取写库和推送一样都走接口上的形式，这样金额在来回两趟里各换算一次，净效果不变。
 */
function cloudAsApi(resource: string, values: FaRow): FaRow {
  const out: FaRow = {};
  for (const [key, value] of Object.entries(values)) out[key] = typeof value === "number" ? storedInYuan(resource, key, value) : value;
  return out;
}

/** 拉下来的一行写进本地：直接写库，不进观察点，不联动本地规则。 */
function mergeCloudRow(runner: FaDb, resource: string, row: FaRow): void {
  const def = resourceOf(resource);
  const values: FaRow = {};
  for (const [key, value] of Object.entries(row)) {
    // 作者列由本地服务填；本地独有的列不接。时间列照收，列表靠它们排。
    if (AUTHOR_COLUMNS.has(key) || LOCAL_ONLY_COLUMNS.has(key) || key === "id") continue;
    values[key] = value;
  }
  // 项目必须有房间：云端没有 room_id。新项目给一个稳定的房间编号，启动补数据会补上房间那一行。
  if (resource === "deals" && !values.room_id) values.room_id = `fa-deal-${String(row.id)}`;
  const nowIso = new Date().toISOString();
  // 房间的建档时间用云端那一行的创建日期：侧栏的“第 N 天”从它算，写成同步时刻会全部回到第 1 天。
  const roomAt = typeof row.created_at === "string" && row.created_at ? row.created_at : nowIso;
  if (selectById(runner, def, String(row.id))) {
    updateRow(runner, def, String(row.id), cloudAsApi(resource, values));
    if (resource === "deals") ensureProjectRooms(runner, String(row.id), values.room_id as string, typeof row.short_name === "string" ? row.short_name : "", roomAt);
    return;
  }
  const base: FaRow = { ...values, id: String(row.id) };
  // 本地 NOT NULL 又没有服务端默认的列（时间、扩展表的记录编号）补齐，否则插不进去。
  for (const column of def.columns) {
    if (Object.hasOwn(base, column.name) && base[column.name] !== null) continue;
    if (column.name === "created_at" || column.name === "updated_at") { base[column.name] = nowIso; continue }
    if (column.required) base[column.name] = defaultFor(column.kind, nowIso);
  }
  insertRow(runner, def, cloudAsApi(resource, base));
  if (resource === "deals") ensureProjectRooms(runner, String(row.id), values.room_id as string, typeof row.short_name === "string" ? row.short_name : "", roomAt);
}

/**
 * 整表拉下来的一行走真实的写入接口：动态里留一行（云端为准改掉了哪一条），本地的规则跟着跑
 * （例如云端先把项目收了、再下来一条自动待办，规则照常给它建日程）。来路记“云端”，观察点不放它进箱。
 * 返回 "unchanged" 表示本地已是同样内容，跳过写入避免重复写库和刷屏空动态；
 * 返回 "fallback" 表示这一行走不了接口（接口不收这一列之类的），调用方退回直接写库。
 */
function writeCloudRow(service: FaDataService, runner: FaDb, resource: string, row: FaRow): "written" | "unchanged" | "fallback" {
  const def = resourceOf(resource);
  const id = String(row.id);
  const patch = cloudAsApi(resource, Object.fromEntries(
    // 服务端填的列（作者、审计时间）本地接口不收：新增时按本地的默认值补，修改时保持本地那份。
    Object.entries(row).filter(([key]) => key !== "id" && !CLOUD_PROTECTED.has(key) && !LOCAL_ONLY_COLUMNS.has(key)),
  ));
  if (resource === "deals" && !patch.room_id) patch.room_id = `fa-deal-${id}`;
  try {
    const existing = selectById(runner, def, id);
    if (existing) {
      const hasChange = Object.entries(patch).some(([key, value]) =>
        value !== undefined && JSON.stringify(existing[key] ?? null) !== JSON.stringify(value ?? null),
      );
      if (!hasChange) return "unchanged";
      service.update(resource, id, patch, { origin: "cloud" });
    } else {
      // 项目先有自己的房间，接口才收这一行（和直接写库的做法一样）。
      if (resource === "deals") {
        const roomAt = typeof row.created_at === "string" && row.created_at ? row.created_at : new Date().toISOString();
        ensureProjectRooms(runner, id, String(patch.room_id), typeof row.short_name === "string" ? row.short_name : "", roomAt);
      }
      // 接口不收服务端填的列：时间列、作者列都由本地服务自己写，只补其余必填的（比如扩展表的记录编号）。
      for (const column of def.columns) {
        if (column.managed || Object.hasOwn(patch, column.name)) continue;
        if (column.required) patch[column.name] = defaultFor(column.kind, new Date().toISOString());
      }
      service.create(resource, { ...patch, id }, { origin: "cloud" });
    }
    return "written";
  } catch {
    return "fallback";
  }
}

/**
 * 同步下来的项目要有自己的房间，否则打开项目报“找不到房间”：
 * 知识库 rooms 表和界面 context_rooms 表各补一行（同编号，和界面上新建项目一样）。
 * 已经有的是原文不动（界面上改过的名字、内容不覆盖）；界面上删过的那一行不复活。
 */
function ensureProjectRooms(runner: FaDb, dealId: string, roomId: string, title: string, nowIso: string): void {
  const at = Date.parse(nowIso) || Date.now();
  if (runner.get(sql`select 1 from rooms where id = ${roomId} and deleted_at is null`) === undefined) {
    runner.run(sql`insert into rooms (id, title, kind, origin, created_at, updated_at) values (${roomId}, ${title}, ${"项目"}, 'user', ${at}, ${at})
      on conflict(id) do nothing`);
  }
  if (runner.get(sql`select 1 from context_rooms where id = ${roomId}`) === undefined) {
    const position = (runner.get(sql`select max(position) as top from context_rooms`) as { top: number | null }).top;
    const data = JSON.stringify(emptyProjectRoom(roomId, title, new Date(at)).data);
    runner.run(sql`insert into context_rooms (id, title, kind, data, created_at, updated_at, position)
      values (${roomId}, ${title}, ${"项目"}, ${data}, ${at}, ${at}, ${(position ?? -1) + 1})
      on conflict(id) do nothing`);
  }
  // 项目自己的房间编号一直是原样，只保证行列存在。
  void dealId;
}

function defaultFor(kind: string, nowIso: string): unknown {
  switch (kind) {
    case "timestamp": return nowIso;
    case "date": return nowIso.slice(0, 10);
    case "strings": return [];
    case "boolean": return false;
    case "integer":
    case "number": return 0;
    default: return "";
  }
}

/**
 * 拉一张表：翻页写库，再用云端编号集合删掉本地多出来的行。
 * 首次（没有同步状态）不删任何本地行：纯本地阶段的数据还没推上去。
 */
export async function pullResource(
  db: GatewayDatabase,
  client: FaCloudClient,
  resource: string,
  now: () => Date = () => new Date(),
  /** 有它时整表下来的行走真实写入，记进动态、本地的规则也跑。没有时直接写库。 */
  service?: FaDataService,
): Promise<PullSummary> {
  const runner = db as unknown as FaDb;
  const def = resourceOf(resource);
  const table = tableName(def.table);
  const state = runner.get(sql`select cursor from fa_sync_state where resource = ${resource}`) as { cursor: string | null } | undefined;
  const summary: PullSummary = { resource, upserted: 0, removed: 0 };
  try {
    // 还没推上去的本地修改：拉取时先不覆盖，否则云端把旧版本写回来，本地这次修改就丢了。
    const pendingIds = new Set((runner.all(sql`select record_id as id from fa_sync_outbox where resource = ${resource} and pushed_at is null`) as Array<{ id: string }>).map((row) => String(row.id)));
    const cloudIds = new Set<string>();
    await eachCloudPage(client, resource, {}, (rows) => {
      for (const row of rows) {
        cloudIds.add(String(row.id));
        if (pendingIds.has(String(row.id))) continue;
        if (service) {
          const outcome = writeCloudRow(service, runner, resource, row);
          if (outcome === "unchanged") continue;
          if (outcome === "written") {
            summary.upserted += 1;
            continue;
          }
        }
        db.transaction((tx) => mergeCloudRow(tx as unknown as FaDb, resource, row));
        summary.upserted += 1;
      }
    });
    const latest = maxUpdatedAt(runner, def, table);
    const pending = pendingIds;
    const self = localActorRowOf(runner)?.id ?? null;
    const localRows = (resource === "custom_options"
      ? runner.all(sql`select id, category, label from fa_custom_options`)
      : runner.all(sql`select t.* from ${sql.identifier(table)} t`)) as Array<Record<string, unknown> & { id: string; category?: string; label?: string }>;
    const keptAutoTodos: string[] = [];
    db.transaction((tx) => {
      const inner = tx as unknown as FaDb;
      for (const row of localRows) {
        const id = String(row.id);
        // 产品自己的预置值云端可能还没有：不删，删了选项表就空了，写入一律报“不在可选的范围里”。
        if (resource === "custom_options" && isBuiltInOption(row.category, row.label)) continue;
        // 自动待办云端还没有（项目在云端还没建、或者云端不认这种写法）：留在本地，不跟“云端为准”删。
        // 生成那句“按项目概览的下一步自动建成”的助手还没撤回，用户不能看着它消失。
        if (resource === "deal_todos" && !cloudIds.has(id) && !pending.has(id) && isAutoTodo(row)) {
          keptAutoTodos.push(id);
          continue;
        }
        // 从来不在云端编号集合里、本地也没等推送的行，只有一种：本地自己生成的编号（不是 uuid），永远推不到云端。
        // 留着会让它每一轮都被当成“云端删了”。这种行删掉，界面上不再显示一个推不上去的残留。
        if (!cloudIds.has(id) && !pending.has(id) && id !== self && !UUID.test(id)) {
          removeLocalRow(inner, resource, id, now());
          summary.removed += 1;
          continue;
        }
        if (cloudIds.has(id) || pending.has(id) || id === self) continue;
        // 从来没有同步过（没有状态行）就不删：本地数据可能还没推上去。
        if (!state) continue;
        removeLocalRow(inner, resource, id, now());
        summary.removed += 1;
      }
    });
    // 留着的自动待办下一轮不每轮去核实：云端本来就不会为整表列出的行，推一次拿到“找不到”，就算核实过。
    // 记着核实过的编号（gateway_metadata 一行一个），云端认了（列表里出现）就抹掉。
    const rejectedKey = `fa_sync.rejected_auto_todos.${resource}`;
    const rejected = new Set(parseJsonArray((runner.get(sql`select value from gateway_metadata where key = ${rejectedKey}`) as { value: unknown } | undefined)?.value));
    const toRecheck = keptAutoTodos.filter((id) => !rejected.has(id));
    for (const id of toRecheck) {
      try {
        await client.get(resource, id);
      } catch (error) {
        if (cloudRejectsRow(error)) rejected.add(id);
      }
    }
    for (const id of keptAutoTodos) if (cloudIds.has(id)) rejected.delete(id);
    runner.run(sql`insert into gateway_metadata (key, value, updated_at) values (${rejectedKey}, ${JSON.stringify([...rejected])}, ${now().getTime()})
      on conflict(key) do update set value = ${JSON.stringify([...rejected])}, updated_at = ${now().getTime()}`);
    runner.run(sql`insert into fa_sync_state (resource, cursor, last_full_sync_at, last_error) values (${resource}, ${latest}, ${now().getTime()}, null)
      on conflict(resource) do update set cursor = ${latest}, last_full_sync_at = ${now().getTime()}, last_error = null`);
    // 选项表拉完把产品自己的预置补回来：云端整表为准会把本地没有的值删掉，删的还是选项表就空了，写入一律报“不在可选的范围里”。
    if (resource === "custom_options") ensureFaPresets(runner, now());
    return summary;
  } catch (error) {
    const message = String((error as Error).message).slice(0, 300);
    runner.run(sql`insert into fa_sync_state (resource, cursor, last_full_sync_at, last_error) values (${resource}, ${state?.cursor ?? null}, null, ${message})
      on conflict(resource) do update set last_error = ${message}`);
    summary.error = message;
    return summary;
  }
}

/** 本地这一张表现在最大的 updated_at，作下次比较的游标。没有 updated_at 的表返回 null。 */
function maxUpdatedAt(runner: FaDb, def: ReturnType<typeof resourceOf>, table: string): string | null {
  if (!def.columns.some((column) => column.name === "updated_at")) return null;
  const row = runner.get(sql`select max(updated_at) as latest from ${sql.identifier(table)}`) as { latest: number | null } | undefined;
  return row?.latest ? new Date(row.latest).toISOString() : null;
}

/** 云端删了的行本地也删。带房间的机构、投资人、项目把房间一起收起，免得启动补数据又补回来。 */
function removeLocalRow(runner: FaDb, resource: string, id: string, at: Date): void {
  const def = resourceOf(resource);
  if (resource === "investment_firms" || resource === "investor_contacts" || resource === "deals") {
    const room = runner.get(sql`select room_id as roomId from ${sql.identifier(tableName(def.table))} where id = ${id}`) as { roomId: string | null } | undefined;
    if (room?.roomId) runner.run(sql`update rooms set deleted_at = ${at.getTime()} where id = ${room.roomId}`);
  }
  // 云端对项目删除做了级联（通话报告、交割跟随），本地照做；日程的 deal_id 云端是置空。
  if (resource === "deals") {
    runner.run(sql`delete from fa_deal_call_reports where deal_id = ${id}`);
    runner.run(sql`delete from fa_deal_closings where deal_id = ${id}`);
    runner.run(sql`update fa_calendar_events set deal_id = null where deal_id = ${id}`);
  }
  runner.run(sql`delete from ${sql.identifier(tableName(def.table))} where id = ${id}`);
  if (def.ext) runner.run(sql`delete from ${sql.identifier(tableName(def.ext.table))} where record_id = ${id}`);
}

/**
 * 在职同事目录下来以后，把不在名单里的本地同事标记为不在职。
 * 人员档案表不区分在职，离职成员的档案行云端一直在，拉全量会把它镜像下来。
 * 不删行：历史记录里的负责人、参会人还要靠这一行显示姓名。
 * 名单和本地当前用户都没对上（老接口、没返回、或者还没导入成员）时什么也不改。
 */
export function pruneOffboardedProfiles(runner: FaDb, members: readonly { userId: string }[], now: () => Date = () => new Date()): number {
  const local = runner.all(sql`select id, user_id as userId from fa_profiles`) as Array<{ id: string; userId: string | null }>;
  const directory = new Set(members.map((member) => member.userId).filter(Boolean));
  if (directory.size === 0) return 0;
  // 这台机器的本地当前用户不算离职：它的账号编号还没换成云端编号，目录里当然没有。
  const self = localActorRowOf(runner)?.id ?? null;
  if (local.some((row) => row.userId && directory.has(row.userId))) {
    // 对得上：名单以外的人都不在职。
    let changed = 0;
    for (const row of local) {
      if (row.id === self) continue;
      const inDirectory = Boolean(row.userId && directory.has(row.userId));
      runner.run(sql`update fa_profiles set in_directory = ${inDirectory ? 1 : 0}, updated_at = ${now().getTime()} where id = ${row.id} and in_directory = ${inDirectory ? 0 : 1}`);
      changed += 1;
    }
    return changed;
  }
  // 一个都没对上：多半是云端还没导入成员，或者账号编号改了。什么也不改，不猜。
  return 0;
}

/** 本地当前用户行 → 登录的云端账号。首推前记上，带“我”的字段才换得出云端编号。 */
export function mapLocalActorToRemote(db: GatewayDatabase, remoteUserId: string, now: () => Date = () => new Date()): void {
  const runner = db as unknown as FaDb;
  const self = localActorRowOf(runner);
  if (!self) return;
  runner.run(sql`delete from fa_sync_account_map where remote_id = ${remoteUserId} and local_id <> ${self.id}`);
  runner.run(sql`insert into fa_sync_account_map (local_id, remote_id, email, created_at) values (${self.id}, ${remoteUserId}, null, ${now().getTime()})
    on conflict(local_id) do update set remote_id = ${remoteUserId}`);
}

/**
 * 拉到云端的人员档案以后，如果登录人自己的档案行也下来了（编号是云端账号编号），
 * 把本地当前用户指到那一行，旧的本地自建行删掉；联系人、动态里的“我”和云端对齐。
 * 云端没有这一行时什么都不做。
 */
export function adoptRemoteSelfRow(db: GatewayDatabase, remoteUserId: string, now: () => Date = () => new Date()): boolean {
  const runner = db as unknown as FaDb;
  const self = localActorRowOf(runner);
  const remote = runner.get(sql`select id from fa_profiles where id = ${remoteUserId} or user_id = ${remoteUserId} order by id = ${remoteUserId} desc limit 1`) as { id: string } | undefined;
  if (!remote) return false;
  if (self?.id === remote.id) return true;
  const actorKey = "fa_local_actor";
  if (runner.get(sql`select 1 from gateway_metadata where key = ${actorKey}`)) {
    runner.run(sql`update gateway_metadata set value = ${remote.id}, updated_at = ${now().getTime()} where key = ${actorKey}`);
  } else {
    runner.run(sql`insert into gateway_metadata (key, value, updated_at) values (${actorKey}, ${remote.id}, ${now().getTime()})`);
  }
  if (self) removeLocalRow(runner, "profiles", self.id, now());
  // 人员档案不区分角色：账号对照表里标上这台机器是谁，界面按这个认登录人。
  runner.run(sql`delete from fa_sync_account_map where local_id <> ${remote.id} and remote_id = ${remoteUserId}`);
  runner.run(sql`insert into fa_sync_account_map (local_id, remote_id, email, created_at) values (${remote.id}, ${remoteUserId}, null, ${now().getTime()})
    on conflict(local_id) do update set remote_id = ${remoteUserId}`);
  return true;
}

/**
 * 登录人是谁、在云端是什么角色（user / admin / super_admin）。同步每轮调一次。
 * 角色写进人员档案的 title 旁边的私有标记（gateway_metadata），不混进业务字段。
 */
export function rememberRemoteRole(db: GatewayDatabase, userId: string, role: string, now: () => Date = () => new Date()): void {
  const runner = db as unknown as FaDb;
  runner.run(sql`insert into gateway_metadata (key, value, updated_at) values (${REMOTE_ROLE_KEY}, ${JSON.stringify({ userId, role })}, ${now().getTime()})
    on conflict(key) do update set value = ${JSON.stringify({ userId, role })}, updated_at = ${now().getTime()}`);
}

const REMOTE_ROLE_KEY = "fa_sync.remote_role";

/** 登录人在云端的角色；没同步过或读不到时 null。 */
export function remoteRoleOf(db: GatewayDatabase): string | null {
  const runner = db as unknown as FaDb;
  const row = runner.get(sql`select value from gateway_metadata where key = ${REMOTE_ROLE_KEY}`) as { value: string } | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as { role?: unknown };
    return typeof parsed.role === "string" ? parsed.role : null;
  } catch {
    return null;
  }
}

/** 账号对照：本地人员行对云端 users.id。导入时原编号保留，两边相同的直接记下来。 */
export function syncAccountMap(db: GatewayDatabase, now: () => Date = () => new Date()): void {
  const runner = db as unknown as FaDb;
  const rows = runner.all(sql`select id, user_id as userId from fa_profiles`) as Array<{ id: string; userId: string | null }>;
  for (const row of rows) {
    if (!row.userId) continue;
    runner.run(sql`insert into fa_sync_account_map (local_id, remote_id, email, created_at) values (${row.id}, ${row.userId}, null, ${now().getTime()})
      on conflict(local_id) do nothing`);
  }
}

/**
 * 本地人员编号到云端用户编号的对照。两条来源：
 * 1. 账号对照表：本地账号建好以后记进去的云端编号。
 * 2. 导入进来的档案：行编号和账号编号不同，账号编号就是线上的。
 * 本地自己建的档案（行编号等于账号编号）不算：那还不是云端的账号，要等账号建好。
 */
export function localToRemotePeople(db: GatewayDatabase): Map<string, string> {
  const runner = db as unknown as FaDb;
  const map = new Map<string, string>();
  const mapped = runner.all(sql`select local_id as localId, remote_id as remoteId from fa_sync_account_map`) as Array<{ localId: string; remoteId: string }>;
  for (const row of mapped) map.set(row.localId, row.remoteId);
  const profiles = runner.all(sql`select id, user_id as userId from fa_profiles`) as Array<{ id: string; userId: string | null }>;
  for (const row of profiles) {
    if (!row.userId) continue;
    if (row.userId !== row.id && !map.has(row.id)) map.set(row.id, row.userId);
    if (row.userId !== row.id && !map.has(row.userId)) map.set(row.userId, row.userId);
  }
  return map;
}

/** 一次推送里人员编号的对照：整轮同步算一次，按行套用。 */
export type PeopleMap = ReadonlyMap<string, string>;

/** 把一组人员编号换成云端编号；换不了的（本地当前用户还没云端编号）先不推这一行。 */
function mapPeople(values: readonly string[], people: PeopleMap): string[] | null {
  const out: string[] = [];
  for (const value of values) {
    const remote = people.get(value);
    if (!remote) return null;
    out.push(remote);
  }
  return out;
}

/** 推之前把一行的字段换成云端写法。返回 null 表示这一行要等账号先建好，这轮跳过。 */
export function mapPersonFields(fields: Record<string, unknown>, people: PeopleMap): Record<string, unknown> | null {
  const out: Record<string, unknown> = { ...fields };
  for (const name of PERSON_FIELDS) {
    const value = out[name];
    if (value === null || value === undefined) continue;
    if (Array.isArray(value)) {
      const mapped = mapPeople(value.map(String), people);
      if (!mapped) return null;
      out[name] = mapped;
    } else if (typeof value === "string" && value) {
      const mapped = people.get(value);
      if (!mapped) return null;
      out[name] = mapped;
    }
  }
  return out;
}