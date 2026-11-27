/**
 * 专门的工具：新建项目、改项目状态、记工作项、打勾、记反馈、处理待确认项。
 * 这些事在界面上要同时算好几个字段，或者规则多。做成专门的工具，模型不用自己拼字段。
 * 写入还是走 FaDataService，规则和界面上一样。
 */
import { optionLabels } from "../fa-data/options.js";
import { resourceOf, type FaResource } from "../fa-data/resources.js";
import type { FaRow } from "../fa-data/rows.js";
import { validateBody } from "../fa-data/service.js";
import { FA_DISPOSITIONS, FA_DISCLOSURE_ITEMS, FA_FILE_DISCLOSURES, FA_WORK_ITEM_NAMES } from "./dictionary.js";
import { FA_STATUS_LABELS, FA_STATUS_MOVES } from "./guides.js";
import { failure, type FaMcpResult } from "./result.js";
import { rejectGeneralOnly, rejectNonFaRun, scopeOf, type FaMcpCaller } from "./scope.js";
import {
  actorIdOf,
  boundProject,
  compactRow,
  failOf,
  faDbOf,
  localDayOf,
  resolveDealId,
  writeContextOf,
  type FaDataMcpDeps,
} from "./shared.js";
import { date, defineTool, enumeration, integer, list, nullable, object, text, uuid } from "./tool.js";

const DEALS: FaResource = resourceOf("deals");
const OUT_OF_PROJECT = "这个对话只能改当前项目。要改别的项目，请用户到那个项目的对话里做。";
const TO_PROJECT_CHAT = "写进某个项目的事，请用户到那个项目的对话里做。";

/** 总助手不改项目档案。项目对话里只能动当前项目。 */
function guardProjectRecord(deps: FaDataMcpDeps, caller: FaMcpCaller, dealId: string | null): FaMcpResult | null {
  const scope = scopeOf(caller);
  if (scope.mode === "unrestricted") return null;
  if (scope.mode === "general") return failure("scope_blocked", "总助手不改项目档案。", { hint: TO_PROJECT_CHAT });
  const bound = boundProject(deps, scope, writeContextOf(caller));
  if ("failure" in bound) return bound.failure;
  if (dealId !== null && dealId !== bound.value.dealId) return failure("scope_blocked", OUT_OF_PROJECT);
  return null;
}

/** 取一条记录，顺带看它在不在范围里。 */
function ownedRow(deps: FaDataMcpDeps, caller: FaMcpCaller, name: "deals" | "deal_tracklog", id: string): { row: FaRow } | { failure: FaMcpResult } {
  try {
    const row = deps.service.get(name, id);
    const dealId = name === "deals" ? String(row.id) : typeof row.deal_id === "string" ? row.deal_id : null;
    const guard = guardProjectRecord(deps, caller, dealId);
    return guard ? { failure: guard } : { row };
  } catch (error) {
    return { failure: failOf(error, resourceOf(name)) };
  }
}

/** 状态值和叫法不一样时两个都写，一样时只写一个：Leads 线索、执行中。 */
const statusName = (status: unknown): string => {
  const value = String(status);
  const label = FA_STATUS_LABELS[value];
  return label && label !== value ? `${value} ${label}` : value;
};

/* ── 新建项目 ── */

/** 项目房间的状态记录。和界面新建项目时的空记录一样（渲染层 contextRoomFactory.ts）。界面按这个形状认房间。 */
function emptyRoom(id: string, title: string, now: Date): { id: string; title: string; kind: string; data: Record<string, unknown> } {
  return {
    id,
    title,
    kind: "项目",
    data: {
      id, title, kind: "项目", icon: "项目", tone: "zinc", status: "进行中", starred: false,
      updatedAt: now.toISOString(), lastViewed: "刚刚", roomCode: id.toUpperCase(),
      brief: { background: "", goal: "", status: "进行中", risks: [], decisions: [] },
      stats: { docs: 0, mails: 0, meetings: 0, events: 0, memories: 0, tasks: 0 },
      riskCount: 0, pendingMemoryCount: 0, people: [], timeline: [], materials: [], actionItems: [], graphEdges: [],
      pendingMemoryItems: [], memoryItems: [], fileItems: [], nextReverseRecall: "暂无",
      cloudDoc: { workspaceId: "local-placeholder", docId: `local-${id}`, title },
    },
  };
}

async function createProject(deps: FaDataMcpDeps, caller: FaMcpCaller, args: Record<string, unknown>): Promise<FaMcpResult> {
  const offScope = rejectNonFaRun(caller);
  if (offScope) return offScope;
  const generalOnly = rejectGeneralOnly(caller);
  if (generalOnly) return generalOnly;
  if (!deps.rooms) return failure("failed", "新建项目现在用不了。");
  const title = String(args.title).trim();
  if (!title) return failure("invalid_input", "项目名称不能是空的。", { field: "title" });
  const fields = (args.fields ?? {}) as Record<string, unknown>;
  // 先把要写的资料校验一遍，再建房间。校验不过时不留下半个项目。
  try {
    // 房间编号和简称由这个工具定：先带上一份占位的值校验，不通过时还不建房间。
    validateBody(DEALS, { ...fields, room_id: "room-preview", short_name: title }, "create");
    actorIdOf(deps);
  } catch (error) {
    return failOf(error, DEALS);
  }
  // 状态是不是可选的，本来是建房间以后的规则才查。挪到建房间以前查，查不过时不留下房间。
  if (fields.status !== undefined && !optionLabels(faDbOf(deps), "deal_status").includes(String(fields.status))) {
    return failure("invalid_input", "状态不在可选的范围里。", { field: "status", hint: "可选的值见 fa_schema(resource=\"deals\")。" });
  }
  const same = deps.service.list("deals", { q: title, pageSize: 200 }).items
    .find((row) => String(row.short_name).trim().toLowerCase() === title.toLowerCase());
  if (same) {
    return { status: "duplicate", message: "已经有一个同名的项目，没有再建。", hint: "用已有的那一个，或者换一个名字。", data: compactRow(DEALS, same) };
  }
  const roomId = `room-${crypto.randomUUID()}`;
  const now = deps.now();
  deps.rooms.upsertRoom({ id: roomId, title, kind: "项目" });
  let row: FaRow;
  try {
    row = deps.service.create("deals", { ...fields, room_id: roomId, short_name: title }, writeContextOf(caller));
  } catch (error) {
    return failOf(error, DEALS);
  }
  const created = { id: row.id, room_id: roomId, short_name: row.short_name, status: row.status, sync: "local" };
  try {
    deps.rooms.saveRoom(emptyRoom(roomId, title, now));
  } catch (error) {
    // 项目那一行已经有了。房间状态没存上时界面要重启才看得到，所以照实说，不报成“没建成”。
    return { status: "partial", message: `项目“${title}”建好了，但房间状态没有存上。`, data: { ...created, error: error instanceof Error ? error.message : String(error) } };
  }
  return { status: "ok", message: `已新建项目“${title}”。`, data: created };
}

/* ── 改项目状态 ── */

/** 记下竞争 FA：立项评估里还没有时先补上，没有这一份就建一份。 */
function ensureCompetingFa(deps: FaDataMcpDeps, caller: FaMcpCaller, dealId: string, competingFa: string): FaMcpResult | null {
  const context = writeContextOf(caller);
  const report = deps.service.list("deal_call_reports", { deal_id: dealId }).items[0];
  try {
    if (!report) deps.service.create("deal_call_reports", { deal_id: dealId, competing_fa: competingFa }, context);
    else if (!String(report.competing_fa ?? "").trim()) deps.service.update("deal_call_reports", String(report.id), { competing_fa: competingFa }, context);
  } catch (error) {
    return failOf(error, resourceOf("deal_call_reports"));
  }
  return null;
}

/** 一项工作现在的样子。 */
function itemState(row: FaRow): { started: boolean; ended: boolean } {
  return { started: row.started === true, ended: row.ended === true };
}

/** 状态变了以后，哪些工作项跟着开始或完成了。转以前和转以后各读一次比出来。 */
function progressChanges(deps: FaDataMcpDeps, dealId: string, before: Map<string, { started: boolean; ended: boolean }>): string[] {
  const changed: string[] = [];
  for (const row of deps.service.list("deal_progress", { deal_id: dealId }).items) {
    const was = before.get(String(row.phase));
    const now = itemState(row);
    const added = [
      ...(now.started && !was?.started ? ["开始"] : []),
      ...(now.ended && !was?.ended ? ["完成"] : []),
    ];
    if (added.length > 0) changed.push(`${String(row.phase)} ${added.join("、")}`);
  }
  return changed;
}

async function transitionDeal(deps: FaDataMcpDeps, caller: FaMcpCaller, args: Record<string, unknown>): Promise<FaMcpResult> {
  const offScope = rejectNonFaRun(caller);
  if (offScope) return offScope;
  const resolved = resolveDealId(deps, scopeOf(caller), args.deal_id, writeContextOf(caller));
  if ("failure" in resolved) return resolved.failure;
  const owned = ownedRow(deps, caller, "deals", resolved.value);
  if ("failure" in owned) return owned.failure;
  const deal = owned.row;

  const to = String(args.to);
  const options = optionLabels(faDbOf(deps), "deal_status");
  if (!options.includes(to)) {
    return failure("invalid_input", "这个状态不在可选的范围里。", { field: "to", hint: `可选：${options.join("、")}。` });
  }
  if (deal.status === to) {
    return { status: "ok", message: `项目已经是“${statusName(to)}”了，没有改。`, data: compactRow(DEALS, deal) };
  }
  // 先看能不能转，再要原因：转不成的事不用让用户找原因。
  const moves = (FA_STATUS_MOVES[String(deal.status)] ?? []).map(statusName);
  if (!moves.includes(statusName(to))) {
    return failure("rule_blocked", `${statusName(String(deal.status))} 不能直接改成 ${statusName(to)}。`, {
      field: "to",
      hint: `现在的状态只能转成：${moves.join("、") || "别的状态都不行"}。条件见 fa_guide(topic="project")。`,
    });
  }
  const reason = typeof args.reason === "string" ? args.reason.trim() : "";
  const patch: Record<string, unknown> = { status: to };
  if (to === "Pass") {
    if (!reason) return failure("invalid_input", "转不接要先给原因。", { field: "reason", hint: `可选的原因：${optionLabels(faDbOf(deps), "pass_reason").join("、")}。都不合适就写“其他：说明”。` });
    patch.rejection_reason = reason;
  }
  if (to === "Lose") {
    if (!reason) return failure("invalid_input", "转丢失要先给原因。", { field: "reason", hint: `可选的原因：${optionLabels(faDbOf(deps), "lose_reason").join("、")}。` });
    patch.lose_reason = reason;
  }
  if (to === "Hold") {
    if (!reason) return failure("invalid_input", "转暂停要先写一句原因。", { field: "reason" });
    patch.transition_note = reason;
  }
  if (to === "Lose" && typeof args.competing_fa === "string" && args.competing_fa.trim()) {
    const failed = ensureCompetingFa(deps, caller, resolved.value, args.competing_fa.trim());
    if (failed) return failed;
  }

  const before = new Map(deps.service.list("deal_progress", { deal_id: resolved.value }).items
    .map((row) => [String(row.phase), itemState(row)]));
  try {
    const row = deps.service.update("deals", resolved.value, patch, writeContextOf(caller));
    const changed = progressChanges(deps, resolved.value, before);
    return {
      status: "ok",
      message: `状态已从“${statusName(deal.status)}”改为“${statusName(to)}”。`,
      data: { ...compactRow(DEALS, row), ...(changed.length > 0 ? { work_items_changed: changed } : {}), sync: "local" },
    };
  } catch (error) {
    const result = failOf(error, DEALS);
    if (result.status === "rule_blocked") {
      const moves = (FA_STATUS_MOVES[String(deal.status)] ?? []).map(statusName).join("、");
      return { ...result, hint: `现在的状态只能转成：${moves || "不能再转成别的状态"}。条件见 fa_guide(topic="project")。` };
    }
    return result;
  }
}

/* ── 工作项 ── */

const ITEM_STATE_LABELS: Readonly<Record<string, string>> = {
  doing: "开始", done: "完成", todo: "改回未开始", redo: "重做", not_applicable: "不适用",
};

/** 界面上点一个状态时要写的字段。打勾类的三种把别的状态清掉；重做和不适用只改自己那几列。 */
function itemFields(state: string, reason: string, today: string): Record<string, unknown> | null {
  const cleared: Record<string, unknown> = { not_applicable: false, not_applicable_reason: null, started_at: null, ended_at: null, redo_at: null, redo_reason: null };
  switch (state) {
    case "doing": return { started: true, ended: false, ...cleared };
    case "done": return { started: true, ended: true, ...cleared };
    case "todo": return { started: false, ended: false, ...cleared };
    case "redo": return { started: true, redo_at: today, redo_reason: reason };
    case "not_applicable": return { not_applicable: true, not_applicable_reason: reason };
    default: return null;
  }
}

async function setWorkItem(deps: FaDataMcpDeps, caller: FaMcpCaller, args: Record<string, unknown>): Promise<FaMcpResult> {
  const offScope = rejectNonFaRun(caller);
  if (offScope) return offScope;
  const resolved = resolveDealId(deps, scopeOf(caller), args.deal_id, writeContextOf(caller));
  if ("failure" in resolved) return resolved.failure;
  const guard = guardProjectRecord(deps, caller, resolved.value);
  if (guard) return guard;

  const phase = String(args.phase).trim();
  const listed = optionLabels(faDbOf(deps), "work_item");
  const names = listed.length > 0 ? listed : FA_WORK_ITEM_NAMES;
  if (!names.includes(phase)) return failure("invalid_input", "没有这一项工作。", { field: "phase", hint: `工作项的名字：${names.join("、")}。` });
  const state = String(args.state);
  const reason = typeof args.reason === "string" ? args.reason.trim() : "";
  if ((state === "redo" || state === "not_applicable") && !reason) {
    return failure("invalid_input", `${ITEM_STATE_LABELS[state]}要先写原因。`, { field: "reason" });
  }
  const fields = itemFields(state, reason, localDayOf(deps.now().toISOString()));
  if (!fields) return failure("invalid_input", "没有这种状态。", { field: "state" });
  if (typeof args.planned_date === "string") fields.planned_date = args.planned_date;

  const resource = resourceOf("deal_progress");
  const existing = deps.service.list("deal_progress", { deal_id: resolved.value, phase }).items[0];
  try {
    const row = existing
      ? deps.service.update("deal_progress", String(existing.id), fields, writeContextOf(caller))
      : deps.service.create("deal_progress", { deal_id: resolved.value, phase, ...fields }, writeContextOf(caller));
    return { status: "ok", message: `“${phase}”已记为${ITEM_STATE_LABELS[state] ?? state}。`, data: compactRow(resource, row) };
  } catch (error) {
    return failOf(error, resource);
  }
}

/* ── 打勾 ── */

async function setDisclosure(deps: FaDataMcpDeps, caller: FaMcpCaller, args: Record<string, unknown>): Promise<FaMcpResult> {
  const offScope = rejectNonFaRun(caller);
  if (offScope) return offScope;
  const owned = ownedRow(deps, caller, "deal_tracklog", String(args.tracklog_id));
  if ("failure" in owned) return owned.failure;
  const found = FA_DISCLOSURE_ITEMS.find(([shortKey]) => shortKey === args.item);
  if (!found) return failure("invalid_input", "没有这一个勾。", { field: "item" });
  const [, column, label] = found;
  const day = args.date === null ? null : String(args.date);
  // 和界面一样：日期记在当天中午。
  const fields: Record<string, unknown> = { [column]: day !== null, [`${column}_at`]: day === null ? null : new Date(`${day}T12:00:00`).toISOString() };
  if (day !== null && FA_FILE_DISCLOSURES.has(column) && owned.row.follow_status === "待推荐") fields.follow_status = "已推荐";
  try {
    const row = deps.service.update("deal_tracklog", String(owned.row.id), fields, writeContextOf(caller));
    const message = day === null ? `已取消“${label}”这个勾。` : `“${label}”已打勾，日期 ${day}。`;
    return { status: "ok", message: fields.follow_status ? `${message}跟进状态从待推荐变成已推荐。` : message, data: compactRow(resourceOf("deal_tracklog"), row) };
  } catch (error) {
    return failOf(error, resourceOf("deal_tracklog"));
  }
}

/* ── 反馈 ── */

interface FeedbackEntry { date?: unknown; text?: unknown; created_by?: unknown; updated_by?: unknown }

/** 旧的单段反馈字段：每一段拼成“250115：…”。和界面的做法一样。 */
function snapshotOf(entries: FeedbackEntry[]): string {
  return entries.map((entry) => `${String(entry.date ?? "").replaceAll("-", "").slice(2)}：${String(entry.text ?? "")}`).join("\n");
}

async function recordFeedback(deps: FaDataMcpDeps, caller: FaMcpCaller, args: Record<string, unknown>): Promise<FaMcpResult> {
  const offScope = rejectNonFaRun(caller);
  if (offScope) return offScope;
  const owned = ownedRow(deps, caller, "deal_tracklog", String(args.tracklog_id));
  if ("failure" in owned) return owned.failure;
  const raw = Array.isArray(owned.row.investor_feedbacks) ? owned.row.investor_feedbacks : [];
  const entries: FeedbackEntry[] = raw.filter((item): item is FeedbackEntry => Boolean(item) && typeof item === "object" && typeof (item as FeedbackEntry).text === "string");
  const action = String(args.action);
  const text = typeof args.text === "string" ? args.text.trim() : "";
  const position = typeof args.position === "number" ? args.position : Number.NaN;
  const me = actorIdOf(deps);

  if (action === "add") {
    if (!text) return failure("invalid_input", "新增反馈要先给 text。", { field: "text" });
    entries.push({ date: localDayOf(deps.now().toISOString()), text, created_by: me });
  } else {
    if (typeof args.position !== "number") {
      return failure("invalid_input", `${action === "edit" ? "改" : "删"}反馈要先给 position，写第几条。`, { field: "position" });
    }
    if (!Number.isInteger(position) || position < 1 || position > entries.length) {
      return failure("invalid_input", `这条对接记录现在有 ${String(entries.length)} 条反馈，没有第 ${String(args.position)} 条。`, { field: "position", hint: "序号从 1 数起，最新的在最后。" });
    }
    if (action === "edit") {
      if (!text) return failure("invalid_input", "改反馈要先给 text。", { field: "text" });
      entries[position - 1] = { ...entries[position - 1]!, text, updated_by: me };
    } else {
      entries.splice(position - 1, 1);
    }
  }
  const disposition = typeof args.disposition === "string" ? args.disposition : undefined;
  const fields: Record<string, unknown> = {
    investor_feedbacks: entries,
    investor_feedback: entries.length > 0 ? snapshotOf(entries) : null,
    ...(disposition ? { disposition } : {}),
  };
  try {
    const row = deps.service.update("deal_tracklog", String(owned.row.id), fields, writeContextOf(caller));
    const verb = action === "add" ? "已记下这条反馈" : action === "edit" ? `已改第 ${String(position)} 条反馈` : `已删第 ${String(position)} 条反馈`;
    return {
      status: "ok",
      message: `${verb}。现在一共 ${String(entries.length)} 条。`,
      data: { id: row.id, disposition: row.disposition ?? null, investor_feedbacks: entries },
    };
  } catch (error) {
    return failOf(error, resourceOf("deal_tracklog"));
  }
}

/* ── 待确认项 ── */

async function decideInbox(deps: FaDataMcpDeps, caller: FaMcpCaller, args: Record<string, unknown>): Promise<FaMcpResult> {
  const offScope = rejectNonFaRun(caller);
  if (offScope) return offScope;
  const generalOnly = rejectGeneralOnly(caller);
  if (generalOnly) return generalOnly;
  if (!deps.inbox) return failure("failed", "待确认项现在用不了。");
  const action = String(args.action);
  const inbox = deps.inbox;
  const userId = inbox.localUserId() ?? "user";
  const done: string[] = [];
  const failed: Array<{ id: string; message: string }> = [];
  for (const id of args.ids as string[]) {
    try {
      // 确认是用户表的态，由助手转达：来源记成助手。
      if (action === "reject") inbox.reject(id, userId);
      else inbox.confirm(id, userId, {}, "agent");
      done.push(id);
    } catch (error) {
      failed.push({ id, message: error instanceof Error ? error.message : String(error) });
    }
  }
  const verb = action === "reject" ? "驳回" : "确认";
  if (failed.length > 0) {
    return { status: "partial", message: `${verb}了 ${String(done.length)} 条，有 ${String(failed.length)} 条没有做成。`, data: { done, failed } };
  }
  return { status: "ok", message: `已${verb} ${String(done.length)} 条。`, data: { done } };
}

export function actionTools(deps: FaDataMcpDeps) {
  return [
    defineTool({
      name: "fa_project_create",
      title: "新建项目",
      description: "新建一个项目。用户要新立项、登记一条新线索时用。名字必填，其余资料之后用 fa_update 补。",
      params: {
        title: text("项目简称。最多 120 个字。", { minLength: 1, maxLength: 120 }),
        fields: object('一开始就要记下的资料，键是 deals 的列名，例如 track、funding_round、founder。'),
      },
      required: ["title"],
      generalOnly: true,
      additive: true,
      execute: async (args, caller) => createProject(deps, caller, args),
    }),

    defineTool({
      name: "fa_transition_deal",
      title: "改项目状态",
      description: "改项目的状态。只在用户明确要求时调用，这是项目的关键节点。能转到哪些状态、要带什么原因见 fa_guide 的 project 篇。",
      params: {
        deal_id: uuid("项目编号。项目对话里不用给。"),
        to: text("新的状态。可选的值见 fa_schema(resource=\"deals\") 里的 status。"),
        reason: text("原因。转不接、丢失、暂停时必须给：不接和丢失用选项里的原因，暂停写一句说明。"),
        competing_fa: text("竞争 FA 的名字。转丢失以前要有；立项评估里还没记时在这里给。"),
      },
      required: ["to"],
      execute: async (args, caller) => transitionDeal(deps, caller, args),
    }),

    defineTool({
      name: "fa_set_work_item",
      title: "记工作项进度",
      description: "记一项工作的进度：开始、完成、改回未开始、重做、不适用，或定计划完成日。工作项的名字见 fa_guide 的 work_items 篇。",
      params: {
        deal_id: uuid("项目编号。项目对话里不用给。"),
        phase: text("工作项的名字，例如“正式启动”。"),
        state: enumeration("doing 开始；done 完成；todo 改回未开始；redo 重做；not_applicable 不适用。", ["doing", "done", "todo", "redo", "not_applicable"]),
        reason: text("重做、不适用时要写的原因。"),
        planned_date: date("计划完成日。"),
      },
      required: ["phase", "state"],
      execute: async (args, caller) => setWorkItem(deps, caller, args),
    }),

    defineTool({
      name: "fa_set_disclosure",
      title: "打勾或取消勾",
      description: "在一条对接记录上打一个带日期的勾，或取消它。",
      params: {
        tracklog_id: uuid("对接记录的编号。"),
        item: enumeration(
          "打哪一个勾：teaser 匿名概要、nda 保密协议、bp BP、dp 数据包、fm 财务模型、dd 尽调资料、ts_issued 机构发出 TS、ts_signed TS 签署完成、spa_issued 机构发出 SPA/SHA、spa_signed SPA/SHA 签署完成、payment 打款。",
          FA_DISCLOSURE_ITEMS.map(([shortKey]) => shortKey),
        ),
        date: nullable(date("打勾的日期。取消勾时给 null。")),
      },
      required: ["tracklog_id", "item", "date"],
      execute: async (args, caller) => setDisclosure(deps, caller, args),
    }),

    defineTool({
      name: "fa_record_feedback",
      title: "记投资人反馈",
      description: "在一条对接记录上追加一条投资人反馈，或者改、删其中一条。要记这家机构的态度也用它。",
      params: {
        tracklog_id: uuid("对接记录的编号。"),
        action: enumeration("add 追加一条；edit 改一条；delete 删一条。", ["add", "edit", "delete"]),
        text: text("反馈的原文。add 和 edit 必须给。"),
        disposition: enumeration(
          `这家机构的态度。${FA_DISPOSITIONS.map(([value, label]) => `${value} ${label}`).join("、")}。`,
          FA_DISPOSITIONS.map(([value]) => value),
        ),
        position: integer("改或删第几条反馈，从 1 数起。edit 和 delete 必须给。", { minimum: 1 }),
      },
      required: ["tracklog_id", "action"],
      execute: async (args, caller) => recordFeedback(deps, caller, args),
    }),

    defineTool({
      name: "fa_inbox_decide",
      title: "处理待确认项",
      description: "确认或驳回待确认项。只在用户明确表态以后调用。",
      params: {
        ids: list("待确认项的编号，从 fa_inbox_list 的结果里取。", text("待确认项的编号。", { minLength: 1 }), { minItems: 1, maxItems: 100 }),
        action: enumeration("confirm 确认；reject 驳回。", ["confirm", "reject"]),
      },
      required: ["ids", "action"],
      generalOnly: true,
      execute: async (args, caller) => decideInbox(deps, caller, args),
    }),
  ];
}

