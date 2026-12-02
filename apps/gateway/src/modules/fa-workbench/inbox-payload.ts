/**
 * FA 待确认队列里各类条目的专属内容（payload / writes 的 JSON 结构）与解析。
 *
 * 日期在 JSON 里存 ISO 字符串，读出时还原成 Date。结构不合法时抛领域错误，
 * 不静默当成空值——队列条目是写档案的依据，宁可报错也不猜。
 */
import type { FaEngagementFields } from "./engagement-views.js";
import type { FaInboxRow } from "./inbox-types.js";
import { FaWorkbenchError } from "./shared.js";

export interface FaInboxTask {
  title: string;
  assignee: string | null;
  dueAt: Date;
}

/** 会后反馈在队列里的专属内容。 */
export interface FaFeedbackPayload {
  feedbackId: string;
  /** 对话里卡片前面的一句话，由起草方给出。 */
  lead: string | null;
  /** 这场会在 room_local_actions 里的日程行。 */
  scheduleActionId: string | null;
  /** 确认后写入接触记录的内容；null = 不动接触记录。 */
  engagement: FaEngagementFields | null;
  /** 确认后生成的跟进任务；null = 不生成。 */
  task: FaInboxTask | null;
}

/** 机构信号或人物观点的待确认内容。 */
export interface FaSignalPayload {
  scope: "institution" | "person";
  text: string;
  /** 来源说明（会议反馈、面谈、公开报道）。 */
  source: string | null;
}

/** 自动入库写了什么；撤销时据此删除。 */
export interface FaAutoWrites {
  factGroupKey: string | null;
  taskIds: string[];
  /** 自动入库时在新表 deal_todos 里建的待办；撤销时删掉。 */
  todoIds?: string[];
}

export const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

export const asString = (value: unknown): string | null => (typeof value === "string" ? value : null);

export const asDate = (value: unknown): Date | null => {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const asStringArray = (value: unknown): string[] | null =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : null;

export function engagementFieldsOf(value: unknown): FaEngagementFields | null {
  const record = asRecord(value);
  if (!record) return null;
  const fields: FaEngagementFields = {};
  const step = asString(record.step);
  if (step !== null) fields.step = step;
  const lastContactAt = asDate(record.lastContactAt);
  if (lastContactAt !== null) fields.lastContactAt = lastContactAt;
  const nextAction = asString(record.nextAction);
  if (nextAction !== null) fields.nextAction = nextAction;
  const nextDueAt = asDate(record.nextDueAt);
  if (nextDueAt !== null) fields.nextDueAt = nextDueAt;
  const owed = asString(record.owed);
  if (owed !== null) fields.owed = owed;
  const note = asString(record.note);
  if (note !== null) fields.note = note;
  const status = asString(record.status);
  if (status === "active" || status === "out") fields.status = status;
  return fields;
}

export function taskOf(value: unknown): FaInboxTask | null {
  const record = asRecord(value);
  const title = asString(record?.title);
  const dueAt = asDate(record?.dueAt);
  if (!record || !title || !dueAt) return null;
  return { title, assignee: asString(record.assignee), dueAt };
}

export function feedbackPayloadOf(item: FaInboxRow): FaFeedbackPayload {
  const raw = asRecord(item.payload);
  const feedbackId = asString(raw?.feedbackId);
  if (!feedbackId) throw new FaWorkbenchError(`inbox_payload_invalid:${item.id}`);
  return {
    feedbackId,
    lead: asString(raw?.lead),
    scheduleActionId: asString(raw?.scheduleActionId),
    engagement: engagementFieldsOf(raw?.engagement),
    task: taskOf(raw?.task),
  };
}

export function signalPayloadOf(item: FaInboxRow): FaSignalPayload {
  const raw = asRecord(item.payload);
  const text = asString(raw?.text)?.trim();
  if (!text) throw new FaWorkbenchError(`inbox_payload_invalid:${item.id}`);
  return {
    scope: raw?.scope === "person" ? "person" : "institution",
    text,
    source: asString(raw?.source),
  };
}

export function autoWritesOf(item: FaInboxRow): FaAutoWrites {
  const raw = asRecord(item.writes);
  return {
    factGroupKey: asString(raw?.factGroupKey),
    taskIds: asStringArray(raw?.taskIds) ?? [],
    todoIds: asStringArray(raw?.todoIds) ?? [],
  };
}
