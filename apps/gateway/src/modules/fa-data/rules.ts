/**
 * FA 内容区的规则。规则写在接口里，不写在界面里：助手走同一个接口时守同样的规则。
 * 每条规则后面标了出处：线上版的哪一条操作，或者方案 5.1 节的第几条。
 * 这里的行一律是接口上的形式（FaRow）。
 */
import { sql, type SQL } from "drizzle-orm";
import type { FaActor } from "./actor.js";
import { FaDataError } from "./errors.js";
import { FA_INTERNAL_MEETING_TYPE, FA_MGMT_VISIT_TYPE, FA_ROADSHOW_TYPE, FA_TODO_EVENT_TYPE, isOption, optionLabels } from "./options.js";
import { resourceOf, tableName, type FaResource, type FaResourceName } from "./resources.js";
import { deleteRow, insertRow, selectAllWhere, selectById, selectWhere, updateRow, type FaDb, type FaRow } from "./rows.js";

/** 写入的来源，三选一。规则产生的写入单独记一类，以后同步时这一类不进出站箱。 */
export type FaWriteSource = "human" | "agent" | "rule";

export interface FaRuleContext {
  readonly db: FaDb;
  readonly actor: FaActor;
  readonly now: Date;
  readonly source: FaWriteSource;
  /** 依据是哪一段。人工直接改的没有。 */
  readonly evidence: unknown;
  /**
   * 这次写入的来路（云端拉取、读接口顺带的修复、别处）。规则转出来的写入继承它：
   * 云端拉下来的行连带跑出的规则写入，也不能再推回云端。
   */
  readonly origin?: "cloud" | "repair" | "other";
}

export interface FaChange {
  readonly field: string;
  readonly before: unknown;
  readonly after: unknown;
}

type FaAction = "create" | "update" | "delete";

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const unique = (values: readonly string[]): string[] => [...new Set(values)];
const at = (date: Date): string => date.toISOString();
const time = (value: unknown): number => new Date(String(value)).getTime();
/** 本地日历日，YYYY-MM-DD。 */
const localDay = (date: Date): string => {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/**
 * 不是项目成员不能改这个项目。项目成员，或者创建这个项目的人，才算；超级管理员都能改（本地导过备份时，本地当前用户就是，见 actor.ts）。
 * 不是成员报“权限不足”，和 SaaS 的 403 一致；项目不在才报“不存在”。
 */
export function assertProjectMember(db: FaDb, dealId: unknown, actor: FaActor): string {
  if (typeof dealId !== "string" || !dealId) throw new FaDataError("invalid_value", "缺项目编号", "deal_id");
  const row = db.get(sql`select team_members, deal_owner, created_by from fa_projects where id = ${dealId}`) as
    | { team_members: string | null; deal_owner: string | null; created_by: string | null }
    | undefined;
  if (!row) throw new FaDataError("record_not_found", "项目不存在");
  if (actor.superAdmin) return dealId;
  const team: string[] = (() => {
    try {
      return list(JSON.parse(row.team_members ?? "[]") as unknown);
    } catch {
      return [];
    }
  })();
  // 团队、负责人和创建人都认：线上版的负责人是一等身份，导入的数据里负责人不一定写在团队成员里。
  // 团队成员和负责人记的是账号编号（personId），创建人记的是同事表行编号（id）；本地自建的两种一样。
  const mine = [actor.personId, actor.id];
  if (!mine.some((id) => team.includes(id) || row.deal_owner === id || row.created_by === id)) {
    throw new FaDataError("forbidden", "权限不足");
  }
  return dealId;
}

/** 分发记录不记项目编号，项目跟着文件走：按文件找到项目再查成员。文件不在也按“不存在”报，不留指向空文件的分发记录。 */
export function assertDocumentAccessible(db: FaDb, documentId: unknown, actor: FaActor): void {
  const document = typeof documentId === "string" ? selectById(db, resourceOf("deal_documents"), documentId) : null;
  if (!document) throw new FaDataError("record_not_found", "文件不存在", "document_id");
  assertProjectMember(db, document.deal_id, actor);
}

function requireOption(db: FaDb, category: string, value: unknown, field: string): void {
  if (typeof value !== "string" || !isOption(db, category, value)) {
    throw new FaDataError("invalid_value", `不在可选的范围里：${String(value)}`, field);
  }
}

/** 两个值只在这几列上比，返回改了的。 */
export function changesOf(fields: readonly string[], before: FaRow, after: FaRow): FaChange[] {
  return fields
    .filter((field) => JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null))
    .map((field) => ({ field, before: before[field] ?? null, after: after[field] ?? null }));
}

interface FaActivityInput {
  readonly resource: FaResourceName;
  readonly recordId: string;
  readonly action: FaAction;
  readonly dealId: string | null;
  readonly changes?: readonly FaChange[];
}

/** 记一条活动记录。项目里的“动态”读它。只记业务表，选项表、同事、记录自己不记。 */
export function logActivity(ctx: FaRuleContext, input: FaActivityInput): void {
  if (!resourceOf(input.resource).logged) return;
  const evidence = ctx.evidence === undefined || ctx.evidence === null ? null : JSON.stringify(ctx.evidence);
  ctx.db.run(sql`insert into fa_ext_activity_log (id, actor_id, source, resource, record_id, action, deal_id, changes, evidence, created_at)
    values (${crypto.randomUUID()}, ${ctx.actor.id}, ${ctx.source}, ${input.resource}, ${input.recordId}, ${input.action},
      ${input.dealId}, ${JSON.stringify(input.changes ?? [])}, ${evidence}, ${ctx.now.getTime()})`);
}

/** 规则带来的写入：换一个来源是“规则”的上下文，依据留空。 */
function ruleContext(ctx: FaRuleContext): FaRuleContext {
  return { ...ctx, source: "rule", evidence: null };
}

/* ── 项目 ── */

/** 新建项目：房间必须是项目的房间；创建人自动进团队，没有指定负责人时创建人就是负责人（用户定的，方案 5.1 规则 4）。 */
function prepareDealCreate(ctx: FaRuleContext, values: FaRow): void {
  const roomId = text(values.room_id);
  if (!roomId) throw new FaDataError("invalid_value", "新建项目要带项目的房间编号", "room_id");
  const room = ctx.db.get(sql`select kind from rooms where id = ${roomId} and deleted_at is null`) as { kind: string } | undefined;
  if (!room || room.kind !== "项目") throw new FaDataError("invalid_value", "这个编号不是项目的房间", "room_id");
  if (ctx.db.get(sql`select 1 from fa_projects where room_id = ${roomId}`)) {
    throw new FaDataError("duplicate", "这个项目已经有了", "room_id");
  }
  const status = text(values.status) || "Leads";
  requireOption(ctx.db, "deal_status", status, "status");
  values.status = status;
  values.team_members = unique([...list(values.team_members), ctx.actor.personId]);
  if (!text(values.deal_owner)) values.deal_owner = ctx.actor.personId;
}

const SCORES: ReadonlyArray<readonly [score: string, notApplicable: string]> = [
  ["score_industry", "score_industry_na"],
  ["score_team", "score_team_na"],
  ["score_competitiveness", "score_competitiveness_na"],
  ["score_financials", "score_financials_na"],
  ["score_valuation", "score_valuation_na"],
];

function callReportOf(db: FaDb, dealId: string): FaRow | null {
  // 云端允许一个项目多份；本地只认最新的一份（界面上那份“立项评估”）。
  return selectWhere(db, resourceOf("deal_call_reports"), sql`deal_id = ${dealId} order by created_at desc, id desc limit 1`);
}

/** 立项评估还差什么。线上版从线索往下走时查四样（V1），预期融资、估值、纪要不查。 */
export function callReportGaps(report: FaRow | null): string[] {
  if (!report) return ["立项评估还没有填"];
  const gaps: string[] = [];
  if (!report.meeting_date) gaps.push("会议时间");
  if (!text(report.client_attendees)) gaps.push("客户参会人");
  if (list(report.internal_attendees).length === 0) gaps.push("本机构参会人");
  for (const [score, notApplicable] of SCORES) {
    if ((report[score] === null || report[score] === undefined) && report[notApplicable] !== true) {
      gaps.push(`评分 ${score.replace("score_", "")}`);
    }
  }
  return gaps;
}

/**
 * 状态之间允许怎么转，键是现在的状态。原型 demo 状态块上的按钮有这七条：
 * 线索转争取中、不接；争取中标为丢失、签约转执行中；执行中暂停、标为丢失；等进展标为丢失；暂停恢复到执行中。
 * 已交割、丢失、不接是终点。原型没定、接口先不放的三条：转已交割、执行中转等进展、等进展转回执行中（等用户定，见方案第 16 节）。
 */
const STATUS_MOVES: Readonly<Record<string, readonly string[]>> = {
  Leads: ["Pitch", "Pass"],
  Pitch: ["执行中", "Lose"],
  执行中: ["Hold", "Follow", "已交割", "Lose"],
  Follow: ["执行中", "已交割", "Lose"],
  Hold: ["执行中"],
  已交割: [],
  // 标错了可以撤回：只能退回到能改成 Lose 的那几种（争取中、执行中、等进展）。
  // 具体退到哪一种，由 statusBeforeLoss 按改成 Lose 之前的记录定，接口上送 REVERT_FROM_LOSE 表示撤回。
  Lose: ["Pitch", "执行中", "Follow"],
  Pass: [],
};

/** 接口上只给规则用的字段：不是表里的列，不存进表。改项目状态时用它附一句说明，记进状态变更的“原因”。 */
export function ruleInputsOf(resource: FaResource): readonly string[] {
  return resource.name === "deals" ? ["transition_note"] : [];
}

/* ── 看板拖拽 ── */

/** 看板列的顺序：状态名和下标一一对应。拖到第几列就转成这一列的状态。 */
export const FA_BOARD_COLUMNS = ["Leads", "Pitch", "执行中", "Follow", "Hold", "已交割", "Lose", "Pass"] as const;

export interface FaBoardMove {
  readonly column: number;
  readonly rank: number;
  readonly reason?: string;
  readonly competingFa?: string;
}

/** 拖一下只记调用方给的那一句；没给就空着，不替用户编理由。 */
function boardMoveNote(move: FaBoardMove): string {
  return typeof move.reason === "string" ? move.reason.trim() : "";
}

/**
 * 看板里把一张卡片拖到某列、某个位置。
 * 同一列只是调排位，不碰状态。换列就按状态转换的规则走，规则照旧检查，
 * 检查不过在写入前就拦下，状态和排位都不变。原因不自动填：调用方给了才记。
 * 返回和状态一起要写的字段；同列移动返回 null。
 */
export function prepareBoardMove(ctx: FaRuleContext, deal: FaRow, move: FaBoardMove): FaRow | null {
  const columns = FA_BOARD_COLUMNS;
  const to = columns[move.column];
  if (to === undefined) throw new FaDataError("invalid_value", "没有这一列", "column");
  if (!Number.isInteger(move.rank) || move.rank < 0 || move.rank > 100_000) throw new FaDataError("invalid_value", "位置要是正整数", "rank");
  const from = text(deal.status);
  if (from === to) return null;
  const values: FaRow = { status: to, transition_note: boardMoveNote(move) };
  const reason = text(move.reason);
  if (reason) {
    if (to === "Lose") values.lose_reason = reason;
    else if (to === "Pass") values.rejection_reason = reason;
  }
  checkStatusChange(ctx, deal, to, values);
  return values;
}

/** 从 Lose 撤回时接口上送的占位状态：规则收到它就按改成 Lose 以前的那一种补上。 */
export const REVERT_FROM_LOSE = "执行中";

/**
 * 改项目状态的检查。不通过就拦下，状态不变。
 * 哪些状态之间能转见 STATUS_MOVES：照原型 demo 状态块上的按钮，Lose 可以撤回。
 * 2026-12-14 用户要求状态变更简单干脆：操作就是操作，不需要任何理由。
 * 不接、丢失、暂停都不要求原因或竞争 FA，也不替用户编一句理由；一起给了才照记。
 * 线索转争取中以前，立项评估要先填完（线上版 V1）。
 */
function checkStatusChange(ctx: FaRuleContext, deal: FaRow, next: string, patch: FaRow): void {
  const from = text(deal.status);
  if (from === next) return;
  requireOption(ctx.db, "deal_status", next, "status");
  if (!(STATUS_MOVES[from] ?? []).includes(next)) {
    throw new FaDataError("rule_blocked", `${from} 不能直接改成 ${next}`, "status");
  }
  // 签约启动以前要先立项通过，立项通过就是“评估与内部立项”这一项记了完成。
  if (next === "执行中" && from === "Pitch" && progressOf(ctx.db, String(deal.id), "评估与内部立项")?.ended !== true) {
    throw new FaDataError("rule_blocked", "签约启动以前要先立项通过", "deal_progress");
  }
  if (from === "Leads" && next === "Pitch") {
    const gaps = callReportGaps(callReportOf(ctx.db, String(deal.id)));
    if (gaps.length > 0) throw new FaDataError("rule_blocked", `线索往下走之前，立项评估还差：${gaps.join("、")}`, "deal_call_reports");
  }
}

/** 从 Lose 撤回时退到哪：看最早一次转进 Lose 的记录，找不到就当是执行中。 */
function statusBeforeLoss(ctx: FaRuleContext, dealId: string): string {
  const row = ctx.db.get(sql`select from_status from fa_ext_deal_state_changes
    where deal_id = ${dealId} and to_status = 'Lose'
    order by created_at limit 1`) as { from_status: string | null } | undefined;
  const from = text(row?.from_status);
  return from && from !== "Lose" ? from : "执行中";
}

function statusReason(status: string, row: FaRow, note: string): string {
  if (status === "Hold") return note;
  if (status === "Lose") return text(row.lose_reason);
  return status === "Pass" ? text(row.rejection_reason) : "";
}

/* ── 工作项 ── */

function progressOf(db: FaDb, dealId: string, phase: string): FaRow | null {
  return selectWhere(db, resourceOf("deal_progress"), sql`deal_id = ${dealId} and phase = ${phase}`);
}

/** 规则带来的一次写入：有这一行就改，没有就建一行。记一条来源是“规则”的活动。 */
function ruleUpsert(ctx: FaRuleContext, resource: FaResource, row: FaRow | null, values: FaRow, dealId: string): void {
  const id = row ? String(row.id) : crypto.randomUUID();
  const stamps = { created_by: ctx.actor.id, updated_by: ctx.actor.id, created_at: at(ctx.now), updated_at: at(ctx.now) };
  if (row) updateRow(ctx.db, resource, id, { ...values, updated_at: at(ctx.now) });
  else insertRow(ctx.db, resource, { id, ...values, ...stamps });
  const saved = selectById(ctx.db, resource, id)!;
  logActivity(ruleContext(ctx), {
    resource: resource.name,
    recordId: id,
    action: row ? "update" : "create",
    dealId,
    changes: changesOf(Object.keys(values), row ?? {}, saved).filter((change) => change.after !== null),
  });
}

/** 开始一项工作：没有这一行就建一行，记今天启动；有这一行还没开始的，记今天启动。已经开始、已经结束、不适用的不动。 */
function startItem(ctx: FaRuleContext, dealId: string, phase: string): void {
  const row = progressOf(ctx.db, dealId, phase);
  if (!row || (row.started !== true && row.ended !== true && row.not_applicable !== true)) {
    ruleUpsert(ctx, resourceOf("deal_progress"), row, { deal_id: dealId, phase, started: true, started_at: localDay(ctx.now), ended: false }, dealId);
  }
}

/** 完成一项工作：没有这一行就建一行，记今天启动、今天完成。已经完成、不适用的不动。 */
function finishItem(ctx: FaRuleContext, dealId: string, phase: string): void {
  const row = progressOf(ctx.db, dealId, phase);
  if (row?.ended === true || row?.not_applicable === true) return;
  const today = localDay(ctx.now);
  ruleUpsert(ctx, resourceOf("deal_progress"), row, {
    deal_id: dealId, phase, started: true, started_at: text(row?.started_at) || today, ended: true, ended_at: today, redo_at: null, redo_reason: null,
  }, dealId);
}

/** 状态变了以后跟着变的工作项。转争取中：登记完成，创始人访谈开始。签约启动：正式启动开始。转已交割：没做完的都记完成，另起一行“复盘”。 */
function applyStatusMove(ctx: FaRuleContext, deal: FaRow, from: string): void {
  const dealId = String(deal.id);
  const to = text(deal.status);
  if (to === "Pitch") {
    finishItem(ctx, dealId, "项目获取与登记");
    startItem(ctx, dealId, "初筛与创始人访谈");
  }
  if (to === "执行中" && from === "Pitch") {
    startItem(ctx, dealId, "正式启动");
    // 签约日和启动日没填过的，记今天。
    const today = localDay(ctx.now);
    if (!text(deal.fa_signing_date) || !text(deal.launch_date)) {
      updateRow(ctx.db, resourceOf("deals"), dealId, {
        fa_signing_date: text(deal.fa_signing_date) || today,
        launch_date: text(deal.launch_date) || today,
        updated_at: at(ctx.now),
      });
    }
  }
  if (to === "已交割") {
    for (const row of rowsOfDeal(ctx.db, "deal_progress", dealId)) {
      if (text(row.phase) !== "复盘") finishItem(ctx, dealId, String(row.phase));
    }
    startItem(ctx, dealId, "复盘");
  }
}

/**
 * 工作项的规则：
 * 1. 日期没给就记今天：开始记启动日，第一次完成记结束日。
 * 2. 改成重做要先写原因；重做中不算已完成。记完成时，重做清掉。
 * 3. 已完成和不适用不能同时勾上，后勾的把先勾的去掉。
 * 4. “评估与内部立项”记完成就是立项通过，立项评估要先填完。
 */
function checkProgress(ctx: FaRuleContext, before: FaRow | null, values: FaRow): void {
  const today = localDay(ctx.now);
  if (values.started === true && !text(values.started_at ?? before?.started_at)) values.started_at = today;
  if (values.ended === true) {
    values.started = true;
    if (!text(nextStartedAt(before, values))) values.started_at = today;
    if (!text(values.ended_at) && before?.ended !== true) values.ended_at = today;
    values.redo_at = null;
    values.redo_reason = null;
  }
  const next = { ...before, ...values } as FaRow;
  if (next.redo_at && !text(next.redo_reason)) throw new FaDataError("rule_blocked", "改成重做要先写原因", "redo_reason");
  if (values.redo_at) {
    values.ended = false;
    values.ended_at = null;
  }
  if (next.ended === true && next.not_applicable === true) {
    if (values.ended === true) values.not_applicable = false;
    else {
      values.ended = false;
      values.ended_at = null;
    }
  }
  if (values.ended === true && text(next.phase) === "评估与内部立项") {
    const gaps = callReportGaps(callReportOf(ctx.db, String(next.deal_id)));
    if (gaps.length > 0) throw new FaDataError("rule_blocked", `立项通过以前，立项评估还差：${gaps.join("、")}`, "deal_call_reports");
  }
}

function nextStartedAt(before: FaRow | null, values: FaRow): string {
  return text(values.started_at) || text(before?.started_at);
}

/* ── 待办 ── */

/**
 * 新建待办时自动建一条日程：名称是“DDL-项目简称-待办简称”，截止前一小时到截止，地点线上
 * （线上版 W11 后面的自动动作）。待办改了，日程跟着改；待办删了，日程先删。
 */
function todoEventValues(ctx: FaRuleContext, todo: FaRow, dealName: string): FaRow {
  const deadline = time(todo.deadline);
  const name = `DDL-${dealName}-${text(todo.title)}`;
  return {
    is_custom: true,
    custom_meeting_name: name,
    meeting_type: FA_TODO_EVENT_TYPE,
    meeting_name: name,
    start_time: at(new Date(deadline - 3_600_000)),
    end_time: at(new Date(deadline)),
    location_type: "线上",
    location_address: "",
    // 参会人记账号编号：待办的指派人和创建人记的都是账号编号，本地当前用户也换成他的账号编号。
    attendees: unique([...list(todo.assignees), text(todo.created_by) || ctx.actor.personId]),
    notes: "",
  };
}

function createTodoEvent(ctx: FaRuleContext, todo: FaRow): string {
  const dealId = String(todo.deal_id);
  const dealName = text(selectById(ctx.db, resourceOf("deals"), dealId)?.short_name) || dealId;
  const eventId = crypto.randomUUID();
  insertRow(ctx.db, resourceOf("calendar_events"), {
    id: eventId,
    deal_id: dealId,
    ...todoEventValues(ctx, todo, dealName),
    created_by: ctx.actor.id,
    created_at: at(ctx.now),
    updated_at: at(ctx.now),
  });
  logActivity(ruleContext(ctx), { resource: "calendar_events", recordId: eventId, action: "create", dealId });
  return eventId;
}

/* ── 自动打勾 ── */

const STATUSES_A_ROADSHOW_ADVANCES: readonly string[] = ["待推荐", "已推荐", "待路演"];

function roadshowStatusAt(event: FaRow, now: Date): string {
  return time(event.start_time) > now.getTime() ? "待路演" : "已路演";
}

/**
 * 建了或改了投资人的会议以后，对接记录自动往前走。照线上版的触发器：
 * 只认三种会议；没有这一行就建一行；路演只把“待推荐、已推荐、待路演”改成“待路演”或“已路演”，别的状态不动；
 * 管理层访谈和本机构会议不改状态；日程带联系人就追加进去；删日程不触发。
 */
function syncTracklogFromEvent(ctx: FaRuleContext, event: FaRow): void {
  const dealId = text(event.deal_id);
  const firmId = text(event.firm_id);
  if (!dealId || !firmId) return;
  const type = text(event.meeting_type);
  if (type !== FA_ROADSHOW_TYPE && type !== FA_INTERNAL_MEETING_TYPE && type !== FA_MGMT_VISIT_TYPE) return;
  const tracklog = resourceOf("deal_tracklog");
  const existing = selectWhere(ctx.db, tracklog, sql`deal_id = ${dealId} and firm_id = ${firmId}`);
  const contactId = text(event.contact_id) || null;
  if (!existing) {
    const status = type === FA_ROADSHOW_TYPE ? roadshowStatusAt(event, ctx.now) : type === FA_MGMT_VISIT_TYPE ? "持续跟进中" : "待推荐";
    const id = crypto.randomUUID();
    insertRow(ctx.db, tracklog, {
      id,
      deal_id: dealId,
      firm_id: firmId,
      contact_id: contactId,
      contact_ids: contactId ? [contactId] : [],
      priority: "高",
      follow_status: status,
      created_by: text(event.created_by) || ctx.actor.id,
      created_at: at(ctx.now),
      updated_at: at(ctx.now),
    });
    logActivity(ruleContext(ctx), {
      resource: "deal_tracklog",
      recordId: id,
      action: "create",
      dealId,
      changes: [{ field: "follow_status", before: null, after: status }],
    });
    return;
  }
  const patch: FaRow = {};
  if (type === FA_ROADSHOW_TYPE && STATUSES_A_ROADSHOW_ADVANCES.includes(text(existing.follow_status))) {
    patch.follow_status = roadshowStatusAt(event, ctx.now);
  }
  const known = list(existing.contact_ids);
  if (contactId && !known.includes(contactId)) patch.contact_ids = [...known, contactId];
  writeRulePatch(ctx, tracklog, existing, patch, dealId);
}

/**
 * 分发文件给一家机构以后记一条分发记录，这家机构那一行跟着变。照线上版的触发器：
 * 只认分发给投资机构的记录；文件是 Teaser 或 BP 时才打勾，日期原来有就保留；跟进状态只把“待推荐”改成“已推荐”。
 */
function syncTracklogFromWatermark(ctx: FaRuleContext, log: FaRow): void {
  const firmId = text(log.firm_id);
  if (log.recipient_type !== "firm" || !firmId) return;
  const document = selectById(ctx.db, resourceOf("deal_documents"), text(log.document_id));
  if (!document) return;
  const dealId = String(document.deal_id);
  const docType = text(document.doc_type);
  const isTeaser = docType === "teaser";
  const isBp = docType === "bp";
  const contactId = text(log.contact_id) || null;
  const tracklog = resourceOf("deal_tracklog");
  const existing = selectWhere(ctx.db, tracklog, sql`deal_id = ${dealId} and firm_id = ${firmId}`);
  if (!existing) {
    const id = crypto.randomUUID();
    insertRow(ctx.db, tracklog, {
      id,
      deal_id: dealId,
      firm_id: firmId,
      contact_id: contactId,
      contact_ids: contactId ? [contactId] : [],
      priority: "高",
      follow_status: "已推荐",
      teaser_sent: isTeaser,
      teaser_sent_at: isTeaser ? at(ctx.now) : null,
      bp_sent: isBp,
      bp_sent_at: isBp ? at(ctx.now) : null,
      created_by: text(log.distributed_by) || ctx.actor.id,
      created_at: at(ctx.now),
      updated_at: at(ctx.now),
    });
    logActivity(ruleContext(ctx), { resource: "deal_tracklog", recordId: id, action: "create", dealId });
    return;
  }
  if (!isTeaser && !isBp) return;
  const patch: FaRow = {};
  if (existing[`${docType}_sent`] !== true) patch[`${docType}_sent`] = true;
  if (!existing[`${docType}_sent_at`]) patch[`${docType}_sent_at`] = at(ctx.now);
  if (text(existing.follow_status) === "待推荐") patch.follow_status = "已推荐";
  const known = list(existing.contact_ids);
  if (contactId && !known.includes(contactId)) patch.contact_ids = [...known, contactId];
  writeRulePatch(ctx, tracklog, existing, patch, dealId);
}

/** 规则带来的修改：值真的变了才写，并记一条来源是“规则”的活动记录。重复执行不会多写、多记。dealId 是 null 时不归任何项目。 */
function writeRulePatch(ctx: FaRuleContext, resource: FaResource, before: FaRow, patch: FaRow, dealId: string | null): void {
  const same = (field: string): boolean => JSON.stringify(before[field] ?? null) === JSON.stringify(patch[field] ?? null);
  const fields = Object.keys(patch).filter((field) => !same(field));
  if (fields.length === 0) return;
  const next: FaRow = {};
  for (const field of fields) next[field] = patch[field];
  updateRow(ctx.db, resource, String(before.id), { ...next, updated_at: at(ctx.now) });
  logActivity(ruleContext(ctx), {
    resource: resource.name,
    recordId: String(before.id),
    action: "update",
    dealId,
    changes: changesOf(fields, before, { ...before, ...next }),
  });
}

/* ── 接口在各步调用的入口 ── */

/** 新增以前：补上由服务定的值，拦下不合规的。values 是接口上的形式，可以就地改。 */
export function prepareCreate(ctx: FaRuleContext, resource: FaResource, values: FaRow): void {
  switch (resource.name) {
    case "deals":
      prepareDealCreate(ctx, values);
      break;
    case "deal_tracklog":
      if (values.follow_status !== undefined) requireOption(ctx.db, "follow_status", values.follow_status, "follow_status");
      break;
    case "deal_documents":
      if (values.doc_type !== undefined) requireOption(ctx.db, "doc_type", values.doc_type, "doc_type");
      break;
    case "watermark_logs":
      if (values.recipient_type !== undefined) requireOption(ctx.db, "recipient_type", values.recipient_type, "recipient_type");
      break;
    case "calendar_events":
      if (values.meeting_type !== undefined) requireOption(ctx.db, "meeting_type", values.meeting_type, "meeting_type");
      checkEventTimes(values);
      break;
    case "deal_todos":
      if (values.completed === true) values.completed_at = at(ctx.now);
      break;
    case "deal_progress":
      checkProgress(ctx, null, values);
      break;
    case "deal_call_reports":
      // 会议日期默认是当天（线上版 C4）。
      if (!values.meeting_date) values.meeting_date = localDay(ctx.now);
      // 一个项目一份：以前靠表上的唯一约束，云端允许一份以上的项目同步下来以后表上不能再有。
      if (typeof values.deal_id === "string" && selectWhere(ctx.db, resourceOf("deal_call_reports"), sql`deal_id = ${values.deal_id} limit 1`)) {
        throw new FaDataError("duplicate", "这个项目已经有立项评估了");
      }
      break;
    case "investment_event_rounds":
      assertEventExists(ctx, values.event_id);
      break;
    default:
      break;
  }
}

/** 融资记录必须挂在一家公司上，不然界面上永远看不到它。 */
function assertEventExists(ctx: FaRuleContext, eventId: unknown): void {
  if (typeof eventId !== "string" || !selectById(ctx.db, resourceOf("investment_events"), eventId)) {
    throw new FaDataError("invalid_value", "这家公司的事件不在了", "event_id");
  }
}

/** 结束必须晚于开始（线上版 T89）。 */
function checkEventTimes(event: FaRow): void {
  if (time(event.end_time) <= time(event.start_time)) throw new FaDataError("invalid_value", "结束时间必须晚于开始时间", "end_time");
}

/** 新增以后：规则带来的后续写入。返回因此改掉的字段，没有就返回 null。 */
export function afterCreate(ctx: FaRuleContext, resource: FaResource, row: FaRow): FaRow | null {
  switch (resource.name) {
    case "deals":
      // 新项目的第一项工作从今天开始。
      startItem(ctx, String(row.id), "项目获取与登记");
      return null;
    case "deal_todos": {
      if (row.completed === true || row.calendar_event_id) return null;
      const eventId = createTodoEvent(ctx, row);
      const patch: FaRow = { calendar_event_id: eventId };
      updateRow(ctx.db, resource, String(row.id), patch);
      return patch;
    }
    case "calendar_events":
      syncTracklogFromEvent(ctx, row);
      return null;
    case "watermark_logs":
      syncTracklogFromWatermark(ctx, row);
      return null;
    default:
      return null;
  }
}

/** 记录归哪个项目，建好以后不挪：项目的房间不能换；其余的记录只能从“不归任何项目”挂到一个项目上。规则自动建的日程和活动记录都记着原项目。 */
function assertOwnerKept(resource: FaResource, before: FaRow, patch: FaRow): void {
  if (resource.name === "deals") {
    if (patch.room_id !== undefined && patch.room_id !== before.room_id) throw new FaDataError("rule_blocked", "项目的房间不能换", "room_id");
    return;
  }
  if (patch.deal_id === undefined) return;
  if (before.deal_id !== null && patch.deal_id !== before.deal_id) {
    throw new FaDataError("rule_blocked", "记录建好以后不能换项目", "deal_id");
  }
}

/** 改以前：按规则检查，补上跟着变的字段。patch 是接口上的形式，可以就地改。 */
export function prepareUpdate(ctx: FaRuleContext, resource: FaResource, before: FaRow, patch: FaRow): void {
  assertOwnerKept(resource, before, patch);
  // 从 Lose 撤回：只有接口上送占位状态“执行中”才算撤回，退到改成 Lose 以前的那一种。
  // 别处（例如对话里给个具体状态）照规则检查，不能借占位悄悄绕开能转的几种。
  if (resource.name === "deals" && text(before.status) === "Lose" && text(patch.status) === REVERT_FROM_LOSE) {
    patch.status = statusBeforeLoss(ctx, String(before.id));
  }
  switch (resource.name) {
    case "deals":
      if (patch.status !== undefined) checkStatusChange(ctx, before, text(patch.status), patch);
      break;
    case "deal_progress":
      checkProgress(ctx, before, patch);
      break;
    case "deal_tracklog":
      if (patch.follow_status !== undefined) requireOption(ctx.db, "follow_status", patch.follow_status, "follow_status");
      if (patch.investor_feedback !== undefined || patch.investor_feedbacks !== undefined) {
        patch.feedback_updated_at = at(ctx.now);
        patch.feedback_updated_by = ctx.actor.id;
      }
      break;
    case "deal_documents":
      if (patch.doc_type !== undefined) requireOption(ctx.db, "doc_type", patch.doc_type, "doc_type");
      break;
    case "calendar_events":
      if (patch.meeting_type !== undefined) requireOption(ctx.db, "meeting_type", patch.meeting_type, "meeting_type");
      checkEventTimes({ ...before, ...patch });
      break;
    case "deal_todos":
      if (patch.completed === true) patch.completed_at = before.completed_at ?? at(ctx.now);
      if (patch.completed === false) patch.completed_at = null;
      break;
    case "investment_event_rounds":
      if (patch.event_id !== undefined) assertEventExists(ctx, patch.event_id);
      break;
    default:
      break;
  }
}

/** 改以后：规则带来的后续写入。 */
export function afterUpdate(ctx: FaRuleContext, resource: FaResource, before: FaRow, after: FaRow, patch: FaRow): void {
  switch (resource.name) {
    case "deals":
      if (text(before.status) !== text(after.status)) {
        ctx.db.run(sql`insert into fa_ext_deal_state_changes (id, deal_id, from_status, to_status, reason, actor_id, created_at)
          values (${crypto.randomUUID()}, ${String(after.id)}, ${text(before.status) || null}, ${text(after.status)},
            ${statusReason(text(after.status), after, text(patch.transition_note))}, ${ctx.actor.id}, ${ctx.now.getTime()})`);
        applyStatusMove(ctx, after, text(before.status));
      }
      break;
    case "calendar_events":
      syncTracklogFromEvent(ctx, after);
      break;
    case "watermark_logs":
      syncTracklogFromWatermark(ctx, after);
      break;
    case "deal_todos": {
      const dealId = String(after.deal_id);
      if (patch.completed === true && after.calendar_event_id) {
        const eventId = String(after.calendar_event_id);
        deleteRow(ctx.db, resourceOf("calendar_events"), eventId);
        updateRow(ctx.db, resource, String(after.id), { calendar_event_id: null });
        logActivity(ruleContext(ctx), { resource: "calendar_events", recordId: eventId, action: "delete", dealId });
        break;
      }
      if (patch.completed === false && !after.calendar_event_id) {
        const eventId = createTodoEvent(ctx, after);
        updateRow(ctx.db, resource, String(after.id), { calendar_event_id: eventId });
        break;
      }
      if (after.calendar_event_id && !after.completed && ["title", "deadline", "assignees"].some((field) => field in patch)) {
        const dealName = text(selectById(ctx.db, resourceOf("deals"), dealId)?.short_name) || dealId;
        const events = resourceOf("calendar_events");
        updateRow(ctx.db, events, String(after.calendar_event_id), { ...todoEventValues(ctx, after, dealName), updated_at: at(ctx.now) });
        logActivity(ruleContext(ctx), { resource: "calendar_events", recordId: String(after.calendar_event_id), action: "update", dealId });
      }
      break;
    }
    default:
      break;
  }
}

/* ── 删机构和投资人 ── */

/** 只有超级管理员能删的。线上版只给管理员删机构和投资人（数据库的规则是 super_admin 或 admin）。助手工具翻错误时也看它。 */
export const ADMIN_ONLY_DELETE: ReadonlySet<string> = new Set(["investment_firms", "investor_contacts"]);

function rowsReferencing(db: FaDb, name: FaResourceName, where: SQL): number {
  return (db.get(sql`select count(*) as n from ${sql.identifier(tableName(resourceOf(name).table))} where ${where}`) as { n: number }).n;
}

/**
 * 删以前：查权限，查别处是不是还记着它、又不能跟着变的。拦下就什么都不删。
 * 交割记录和分发记录记着的机构（投资人）删不掉，照线上版的库：这两张表到机构、投资人的外键不让删。
 * 交割是收了多少钱的账，分发记录是文件发给了谁；把这一头清掉，这条记录说的就不是原来那件事了。
 */
export function prepareRemove(ctx: FaRuleContext, resource: FaResource, before: FaRow): void {
  if (!ADMIN_ONLY_DELETE.has(resource.name)) return;
  if (!ctx.actor.superAdmin) throw new FaDataError("forbidden", "只有超级管理员能删除投资机构和投资人");
  const id = String(before.id);
  const firm = resource.name === "investment_firms";
  const who = firm ? "这家机构" : "这位投资人";
  if (firm) {
    const closings = rowsReferencing(ctx.db, "deal_closings", sql`firm_id = ${id}`);
    if (closings > 0) throw new FaDataError("rule_blocked", `有 ${String(closings)} 条交割记录记着${who}，先删掉那些交割记录`, "deal_closings");
  }
  const logs = rowsReferencing(ctx.db, "watermark_logs", sql`${sql.identifier(firm ? "firm_id" : "contact_id")} = ${id}`);
  if (logs > 0) throw new FaDataError("rule_blocked", `有 ${String(logs)} 条分发记录发给了${who}，不能删除`, "watermark_logs");
}

/** 存 JSON 数组的列里可能记着这个编号：先按文字粗筛（编号两头带引号），取出来再按数组认。 */
const mentions = (column: string, id: string): SQL => sql`${sql.identifier(column)} like ${`%"${id}"%`}`;

/**
 * 融资记录里的一处引用：名字留着（这家机构、这位投资人确实投了这家公司），编号清掉。库里没有的编号本来就是 null。
 * 名字那一列不是数组时不动它：备份里这一列有存成一段文字的，动它会把手填的名字弄丢。
 */
function unrefRound(row: FaRow, refs: "investor_firms" | "investor_contacts", ids: "firm_ids" | "contact_ids", id: string): FaRow {
  const patch: FaRow = { [ids]: list(row[ids]).filter((one) => one !== id) };
  if (Array.isArray(row[refs])) patch[refs] = (row[refs] as Array<{ id: string | null; name: string }>).map((ref) => (ref.id === id ? { ...ref, id: null } : ref));
  return patch;
}

/**
 * 删一家机构以后的连带，照线上版的库规则：
 * 对接记录跟着删（一个项目乘一家机构一行，机构不在了，这一行说的就是一家不存在的机构）；
 * 机构下的人还在，不再属于任何机构；会议还在，不再连着这家机构；融资记录里的名字留着，编号清掉。
 */
function unlinkFirm(ctx: FaRuleContext, firmId: string): void {
  const tracklog = resourceOf("deal_tracklog");
  for (const row of selectAllWhere(ctx.db, tracklog, sql`firm_id = ${firmId}`)) {
    deleteRow(ctx.db, tracklog, String(row.id));
    logActivity(ruleContext(ctx), { resource: tracklog.name, recordId: String(row.id), action: "delete", dealId: text(row.deal_id) || null });
  }
  const contacts = resourceOf("investor_contacts");
  for (const person of selectAllWhere(ctx.db, contacts, sql`firm_id = ${firmId}`)) writeRulePatch(ctx, contacts, person, { firm_id: null }, null);
  const events = resourceOf("calendar_events");
  for (const event of selectAllWhere(ctx.db, events, sql`firm_id = ${firmId}`)) writeRulePatch(ctx, events, event, { firm_id: null }, text(event.deal_id) || null);
  const rounds = resourceOf("investment_event_rounds");
  for (const round of selectAllWhere(ctx.db, rounds, mentions("firm_ids", firmId))) {
    if (list(round.firm_ids).includes(firmId)) writeRulePatch(ctx, rounds, round, unrefRound(round, "investor_firms", "firm_ids", firmId), null);
  }
}

/** 删一位投资人以后的连带，照线上版的库规则：对接记录和会议还在，只是不再带着这位联系人；融资记录里的名字留着，编号清掉。 */
function unlinkContact(ctx: FaRuleContext, contactId: string): void {
  const tracklog = resourceOf("deal_tracklog");
  for (const row of selectAllWhere(ctx.db, tracklog, sql`contact_id = ${contactId} or ${mentions("contact_ids", contactId)}`)) {
    const known = list(row.contact_ids);
    const patch: FaRow = {};
    if (row.contact_id === contactId) patch.contact_id = null;
    if (known.includes(contactId)) patch.contact_ids = known.filter((one) => one !== contactId);
    writeRulePatch(ctx, tracklog, row, patch, text(row.deal_id) || null);
  }
  const events = resourceOf("calendar_events");
  for (const event of selectAllWhere(ctx.db, events, sql`contact_id = ${contactId}`)) writeRulePatch(ctx, events, event, { contact_id: null }, text(event.deal_id) || null);
  const rounds = resourceOf("investment_event_rounds");
  for (const round of selectAllWhere(ctx.db, rounds, mentions("contact_ids", contactId))) {
    if (list(round.contact_ids).includes(contactId)) writeRulePatch(ctx, rounds, round, unrefRound(round, "investor_contacts", "contact_ids", contactId), null);
  }
}

/** 这条记录带的、要跟着删的房间：带着，没删过，类别对得上（机构带机构房间，投资人带人物房间）才算。 */
export function retiredRoomOf(db: FaDb, resource: FaResource, before: FaRow): string | null {
  const kind = resource.name === "investment_firms" ? "机构" : resource.name === "investor_contacts" ? "人物" : null;
  if (!kind || typeof before.room_id !== "string") return null;
  const room = db.get(sql`select 1 from rooms where id = ${before.room_id} and kind = ${kind} and deleted_at is null`);
  return room === undefined ? null : before.room_id;
}

/**
 * 旧模型里连着这间房的行跟着收掉。旧侧栏、今天页读的是旧模型：不收的话，项目的状态点还算着这家机构的对接记录，待确认列表里还留着它的条目。
 * 只收连着别的记录的行（对接记录、任职、待确认项）。房间自己的内容（基金、投资案例、反馈、资料）不动，和应用里删房间一个做法：房间收起，内容留在库里。
 */
function closeRoomRows(ctx: FaRuleContext, roomId: string, kind: "机构" | "人物"): void {
  const at = ctx.now.getTime();
  const retire = (table: string, where: SQL): void => {
    ctx.db.run(sql`update ${sql.identifier(table)} set deleted_at = ${at}, updated_at = ${at} where ${where} and deleted_at is null`);
  };
  if (kind === "机构") {
    retire("fa_engagements", sql`institution_room_id = ${roomId}`);
    retire("fa_inbox_items", sql`institution_room_id = ${roomId}`);
    retire("fa_positions", sql`institution_room_id = ${roomId}`);
    return;
  }
  // 对接记录是机构和项目之间的，只是不再带着这个人。待确认项里只关于这个人的收掉，关于机构的留着。
  ctx.db.run(sql`update fa_engagements set person_room_id = null, updated_at = ${at} where person_room_id = ${roomId}`);
  retire("fa_inbox_items", sql`person_room_id = ${roomId} and institution_room_id is null`);
  retire("fa_positions", sql`person_room_id = ${roomId}`);
}

/** 删以后要连带删的。 */
export function afterRemove(ctx: FaRuleContext, resource: FaResource, before: FaRow): void {
  if (resource.name === "investment_firms" || resource.name === "investor_contacts") {
    if (resource.name === "investment_firms") unlinkFirm(ctx, String(before.id));
    else unlinkContact(ctx, String(before.id));
    // 房间本身由服务去删（那是知识库的事），这里只收旧模型里连着它的行。
    const roomId = retiredRoomOf(ctx.db, resource, before);
    if (roomId) closeRoomRows(ctx, roomId, resource.name === "investment_firms" ? "机构" : "人物");
    return;
  }
  if (resource.name === "investment_events") {
    // 删一家公司，它的融资记录跟着删。
    const rounds = resourceOf("investment_event_rounds");
    for (const round of selectAllWhere(ctx.db, rounds, sql`event_id = ${String(before.id)}`)) {
      deleteRow(ctx.db, rounds, String(round.id));
      logActivity(ruleContext(ctx), { resource: rounds.name, recordId: String(round.id), action: "delete", dealId: null });
    }
    return;
  }
  if (resource.name === "deal_todos") {
    // 待办的日程记着项目编号，项目还在时不会随项目删；这里单独删它自动建的那一条。
    if (before.calendar_event_id) {
      deleteRow(ctx.db, resourceOf("calendar_events"), String(before.calendar_event_id));
      logActivity(ruleContext(ctx), {
        resource: "calendar_events",
        recordId: String(before.calendar_event_id),
        action: "delete",
        dealId: typeof before.deal_id === "string" ? before.deal_id : null,
      });
    }
    return;
  }
  if (resource.name !== "deals") return;
  const dealId = String(before.id);
  ctx.db.run(sql`delete from fa_watermark_logs where document_id in (select id from fa_deal_documents where deal_id = ${dealId})`);
  // 带扩展表的两张先清扩展表，再清基础表。
  for (const name of ["deal_progress", "deal_tracklog"] as const) {
    const child = resourceOf(name);
    const ext = child.ext;
    const baseTable = sql.identifier(tableName(child.table));
    if (ext) {
      ctx.db.run(sql`delete from ${sql.identifier(tableName(ext.table))} where record_id in (
        select id from ${baseTable} where deal_id = ${dealId})`);
    }
    ctx.db.run(sql`delete from ${baseTable} where deal_id = ${dealId}`);
  }
  for (const name of ["calendar_events", "deal_todos", "deal_call_reports", "deal_closings", "deal_documents", "deal_roadshow_summaries"] as const) {
    ctx.db.run(sql`delete from ${sql.identifier(tableName(resourceOf(name).table))} where deal_id = ${dealId}`);
  }
  ctx.db.run(sql`delete from fa_ext_deal_state_changes where deal_id = ${dealId}`);
}

/** 项目下的某一种行，按接口上的形式取出来。给抄数据和测试用。 */
export function rowsOfDeal(db: FaDb, name: FaResourceName, dealId: string): FaRow[] {
  return selectAllWhere(db, resourceOf(name), sql`deal_id = ${dealId}`);
}
