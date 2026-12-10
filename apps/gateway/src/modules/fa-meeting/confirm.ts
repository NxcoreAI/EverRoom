/**
 * 人确认草稿以后，写进新表。只写新表，不写旧模型的那几张。
 *
 * 四样写在一个事务里：约好的下一场会（日程）、对接记录、待办、会议记录文档。任何一样写不进去，四样都不写。
 * 写入人记本地当前用户（点确认的人），来源记“助手”，依据记是哪一场会、哪一条待确认。
 */
import { sql } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { dateInTimezone, zonedTimeToUtc } from "../diary/utils.js";
import { FaDataError } from "../fa-data/errors.js";
import { resourceOf } from "../fa-data/resources.js";
import { selectWhere } from "../fa-data/rows.js";
import type { FaDataService } from "../fa-data/service.js";
import { FA_DISPOSITIONS } from "../fa-data-mcp/dictionary.js";
import { myKeyOf, tracklogOf } from "./data.js";
import { dispositionLabel, feedbackEntriesOf, type FeedbackEntry } from "./brief.js";
import { FaMeetingError } from "./errors.js";
import { clip, isoOrNull } from "./text.js";
import type { FaMeetingDraft, FaMeetingSelection } from "./types.js";

export interface FaMeetingApplyRecord {
  id: string;
  dealId: string | null;
  firmId: string | null;
  contactId: string | null;
  title: string;
  startTime: Date | null;
}

export interface FaMeetingApplyResult {
  tracklogId: string | null;
  todoIds: string[];
  /** 约好的下一场会建成的日程。 */
  eventId: string | null;
  /** 写进对接记录的反馈原文。 */
  feedback: string | null;
  /** 会议卡上摘要那一块：我方的下一步、待交付事项、态度和原因。 */
  nextSteps: string[];
  owed: string[];
  disposition: string | null;
  reason: string | null;
}

export interface FaMeetingApplyDeps {
  db: GatewayDatabase;
  faData: FaDataService;
  timezone: string;
  now: () => Date;
}

const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const FEEDBACK_MAX = 1_000;

/** 勾的简称对应的列。和对接记录资源的写法一致。 */
const TICK_COLUMNS: Readonly<Record<string, { flag: string; at: string }>> = {
  teaser: { flag: "teaser_sent", at: "teaser_sent_at" },
  nda: { flag: "nda_sent", at: "nda_sent_at" },
  bp: { flag: "bp_sent", at: "bp_sent_at" },
  dp: { flag: "dp_sent", at: "dp_sent_at" },
  fm: { flag: "fm_sent", at: "fm_sent_at" },
  dd: { flag: "dd_materials_sent", at: "dd_materials_sent_at" },
  ts_issued: { flag: "ts_issued", at: "ts_issued_at" },
  ts_signed: { flag: "ts_signed", at: "ts_signed_at" },
  spa_issued: { flag: "spa_sha_issued", at: "spa_sha_issued_at" },
  spa_signed: { flag: "spa_sha_signed", at: "spa_sha_signed_at" },
  payment: { flag: "payment_sent", at: "payment_sent_at" },
};

/** 规则拦下或权限不够，都原样告诉人；这一次确认什么都不写。 */
function blocked(error: unknown): FaMeetingError {
  if (error instanceof FaDataError) {
    const reason = error.code === "forbidden" ? `权限不足，写不进这个项目：${error.message}` : error.message;
    return new FaMeetingError("confirm_blocked", reason);
  }
  return error instanceof FaMeetingError ? error : new FaMeetingError("confirm_blocked", error instanceof Error ? error.message : String(error));
}

/** 人改了态度：只认给定的几种。改成 unknown 等于不改。 */
export function dispositionOf(draft: FaMeetingDraft, selection: FaMeetingSelection | null): string | null {
  if (selection?.disposition) {
    if (selection.disposition === "unknown") return null;
    return FA_DISPOSITIONS.some(([value]) => value === selection.disposition) ? selection.disposition : null;
  }
  return draft.attitude?.disposition ?? null;
}

/** 写进对接记录的那条反馈：态度和原因，加上我方的下一步。 */
export function feedbackTextOf(draft: FaMeetingDraft, disposition: string | null, reason: string | null): string | null {
  const parts: string[] = [];
  if (disposition) parts.push(`${dispositionLabel(disposition)}：${reason ?? ""}`);
  const ours = draft.nextSteps.filter((step) => step.owner === "us").map((step) => `${step.text}${step.due ? `（${step.due} 前）` : ""}`);
  if (ours.length > 0) parts.push(`下一步：${ours.join("；")}`);
  if (parts.length === 0 && draft.minutes.length > 0) parts.push(draft.minutes.slice(0, 3).map((point) => point.text).join("；"));
  return parts.length > 0 ? clip(parts.join("。"), FEEDBACK_MAX) : null;
}

/** 确认时人带的取舍。形状不对就报错，不猜。 */
export function selectionOf(edits: Record<string, unknown>): FaMeetingSelection {
  const out: FaMeetingSelection = {};
  if (edits.skipTodos !== undefined) {
    const value = edits.skipTodos;
    if (!Array.isArray(value) || !value.every((n) => typeof n === "number" && Number.isInteger(n))) {
      throw new FaMeetingError("invalid_input", "不要的待办要写成整数的数组");
    }
    out.skipTodos = value as number[];
  }
  if (edits.skipSchedule === true) out.skipSchedule = true;
  if (edits.skipFollowStatus === true) out.skipFollowStatus = true;
  if (edits.disposition !== undefined) {
    if (typeof edits.disposition !== "string") throw new FaMeetingError("invalid_input", "态度要是一段文字");
    out.disposition = edits.disposition;
  }
  return out;
}

/** 核对完一条都没剩下：不进“等你确认”，按失败重试。 */
export function isDraftEmpty(draft: FaMeetingDraft): boolean {
  return draft.minutes.length === 0 && draft.attitude === null && draft.nextSteps.length === 0 && draft.owed.length === 0
    && draft.todos.length === 0 && draft.schedule === null && draft.tracklog === null;
}

/** 旧的单段反馈字段：每一条拼成“261127：…”（年月日各取两位），和界面、助手的写法一样。 */
function snapshotOf(entries: FeedbackEntry[]): string {
  return entries.map((entry) => `${entry.date.replaceAll("-", "").slice(2)}：${entry.text}`).join("\n");
}

export function applyDraft(deps: FaMeetingApplyDeps, record: FaMeetingApplyRecord, draft: FaMeetingDraft, selection: FaMeetingSelection | null, inboxItemId: string | null): FaMeetingApplyResult {
  const now = deps.now();
  const { db, faData } = deps;
  const context = { source: "agent" as const, evidence: { kind: "meeting", recordId: record.id, ...(inboxItemId ? { inboxItemId } : {}) } };
  return db.transaction((): FaMeetingApplyResult => {
    // 各张表里记的人是登录账号的编号，和界面上选人的写法一样。
    const myKey = myKeyOf(db);
    const day = record.startTime ? dateInTimezone(record.startTime, deps.timezone) : dateInTimezone(now, deps.timezone);

    // 1) 约好的下一场会。建成以后对接记录由现有规则自己往前走。
    let eventId: string | null = null;
    try {
      if (draft.schedule && !selection?.skipSchedule && record.dealId) {
        const deal = selectWhere(db, resourceOf("deals"), sql`id = ${record.dealId}`) ?? null;
        const name = draft.schedule.title || `${String(deal?.short_name ?? "")}·${draft.schedule.meetingType}`;
        const created = faData.create("calendar_events", {
          deal_id: record.dealId,
          firm_id: record.firmId,
          contact_id: record.contactId,
          is_custom: false,
          meeting_type: draft.schedule.meetingType,
          meeting_name: name,
          start_time: draft.schedule.startTime,
          end_time: draft.schedule.endTime,
          location_type: draft.schedule.locationType,
          location_address: draft.schedule.locationAddress,
          attendees: myKey ? [myKey] : [],
          notes: "",
        }, context);
        eventId = String(created.id);
      }
    } catch (error) {
      throw blocked(error);
    }

    // 2) 对接记录：追加一条反馈，改态度、下一步、待交付事项、跟进状态和勾。
    let tracklogId: string | null = null;
    let feedback: string | null = null;
    // 会议卡摘要用的几段：下一步和待交付事项只算我方的，和写进对接记录的取舍一致。
    const disposition = dispositionOf(draft, selection);
    const reason = draft.attitude?.reason ?? null;
    const ours = draft.nextSteps.filter((step) => step.owner === "us");
    const owedSummary = draft.owed.filter((item) => item.owner === "us").map((item) => item.what);
    const nextSteps = ours.map((step) => `${step.text}${step.due ? `（${step.due} 前）` : ""}`);
    try {
      if (record.dealId && record.firmId) {
        const existing = tracklogOf(db, record.dealId, record.firmId);
        const entries = existing ? feedbackEntriesOf(existing) : [];
        feedback = feedbackTextOf(draft, disposition, reason);
        if (feedback) entries.push({ date: day, text: feedback, created_by: myKey });
        const dueDays = ours.map((step) => step.due).filter((value): value is string => value !== null).sort();
        const owedNow = draft.owed.filter((item) => item.owner === "us").map((item) => item.what);
        const patch: Record<string, unknown> = {
          contact_ids: [...new Set([...list(existing?.contact_ids), ...(record.contactId ? [record.contactId] : [])])],
        };
        if (entries.length > 0) {
          patch.investor_feedbacks = entries;
          patch.investor_feedback = snapshotOf(entries);
        }
        for (const tick of draft.tracklog?.ticks ?? []) {
          const columns = TICK_COLUMNS[tick.item];
          if (columns && existing?.[columns.flag] !== true) {
            patch[columns.flag] = true;
            patch[columns.at] = zonedTimeToUtc(tick.date, "12:00", deps.timezone).toISOString();
          }
        }
        if (draft.tracklog?.followStatus && !selection?.skipFollowStatus) patch.follow_status = draft.tracklog.followStatus;
        const ext: Record<string, unknown> = { last_contact_at: day };
        if (disposition) ext.disposition = disposition;
        if (ours.length > 0) {
          ext.next_action = clip(ours.map((step) => step.text).join("；"), 500);
          ext.next_due_at = dueDays[0] ? zonedTimeToUtc(dueDays[0], "18:00", deps.timezone).toISOString() : null;
        }
        if (owedNow.length > 0) ext.owed = clip(owedNow.join("；"), 500);
        if (draft.tracklog?.followStatus === "Pass" && draft.tracklog.passReason) ext.reasons = [draft.tracklog.passReason];
        if (existing) {
          const saved = faData.update("deal_tracklog", String(existing.id), { ...patch, ...ext }, context);
          tracklogId = String(saved.id);
        } else {
          const created = faData.create("deal_tracklog", {
            deal_id: record.dealId,
            firm_id: record.firmId,
            contact_id: record.contactId,
            priority: "中",
            follow_status: draft.tracklog?.followStatus ?? "待推荐",
            ...patch,
            ...ext,
          }, context);
          tracklogId = String(created.id);
        }
      }
    } catch (error) {
      throw blocked(error);
    }

    // 3) 待办。每条一条，日程由现有规则跟着建。
    const todoIds: string[] = [];
    try {
      const skipped = new Set(selection?.skipTodos ?? []);
      if (record.dealId) {
        draft.todos.forEach((todo, index) => {
          if (skipped.has(index)) return;
          const created = faData.create("deal_todos", {
            deal_id: record.dealId,
            title: todo.title,
            description: todo.description,
            deadline: isoOrNull(todo.deadline) ?? now.toISOString(),
            assignees: myKey ? [myKey] : [],
          }, { ...context, evidence: { ...context.evidence, sources: todo.sources } });
          todoIds.push(String(created.id));
        });
      }
    } catch (error) {
      throw blocked(error);
    }

    return { tracklogId, todoIds, eventId, feedback, nextSteps, owed: owedSummary, disposition, reason };
  });
}
