/**
 * 核对模型交回来的草稿。模型只负责读转写；能不能进草稿由这里定。
 * 规矩三条：每一条要有来源，来源是一段真的转写加一句真的原话；态度、状态、勾只能取给定的值；
 * 核对不过的不进草稿，放进“拿不准的”给人看。
 */
import { FA_DISPOSITIONS, FA_DISCLOSURE_ITEMS } from "../fa-data-mcp/dictionary.js";
import { zonedTimeToUtc } from "../diary/utils.js";
import { FA_FOLLOW_FORWARD, type FaMeetingContext } from "./prompt.js";
import {
  asList, asRecord, asText, clip, dayOrNull, parseJsonObject, quoteInSegment,
} from "./text.js";
import type { FaMeetingDraft, FaMeetingPoint, FaMeetingScheduleDraft, FaMeetingSegment, FaMeetingSource, FaMeetingUncertain } from "./types.js";

export interface FaDraftParseInput {
  segments: readonly FaMeetingSegment[];
  context: FaMeetingContext;
  /** 助手给不出截止时间时用的默认值，带时区的 ISO。 */
  defaultDeadline: string;
  now: Date;
  truncated: boolean;
}

const MAX_MINUTES = 12;
const MAX_ITEMS = 10;
const MAX_POINT_CHARS = 300;
const NO_SOURCE = "没有来源";
const BAD_SOURCE = "来源对不上那一段转写";

/**
 * 模型写的时间：ISO、带时区或不带的、YYYY-MM-DD HH:mm。不带时区的都按会议所在的时区算。
 * 只给了日期的当作那天 18 点：待办的截止时间多半是“某天下班前”。
 */
export function modelTime(value: unknown, timezone: string): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim();
  const dayOnly = /^(\d{4}-\d{1,2}-\d{1,2})$/u.exec(text);
  if (dayOnly) {
    const day = dayOrNull(dayOnly[1]);
    return day ? zonedTimeToUtc(day, "18:00", timezone).toISOString() : null;
  }
  const zoned = /^(\d{4}-\d{1,2}-\d{1,2})[T ](\d{1,2}:\d{2})(?::\d{2})?$/u.exec(text);
  if (zoned) {
    const day = dayOrNull(zoned[1]);
    return day ? zonedTimeToUtc(day, zoned[2]!.padStart(5, "0"), timezone).toISOString() : null;
  }
  const time = new Date(text);
  return Number.isNaN(time.getTime()) ? null : time.toISOString();
}

export function parseDraft(output: string, input: FaDraftParseInput): FaMeetingDraft {
  const { segments, context } = input;
  const uncertain: FaMeetingUncertain[] = [];
  const sourcesOf = (raw: unknown): { sources: FaMeetingSource[]; broken: boolean } => {
    const sources: FaMeetingSource[] = [];
    let broken = false;
    for (const item of asList(raw)) {
      const record = asRecord(item);
      const index = record?.i;
      const quote = asText(record?.quote);
      const segment = typeof index === "number" && Number.isInteger(index) ? segments[index - 1] : undefined;
      if (!segment || !quote || !quoteInSegment(quote, segment.text)) {
        broken = true;
        continue;
      }
      if (!sources.some((source) => source.i === segment.i && source.quote === quote)) sources.push({ i: segment.i, quote });
    }
    return { sources, broken };
  };
  /** 一条要进了草稿，先过来源这一关。过了返回它的来源，没过记进“拿不准的”。 */
  const admit = (raw: unknown, text: string): FaMeetingSource[] | null => {
    const rawSources = asRecord(raw)?.sources;
    const { sources, broken } = sourcesOf(rawSources);
    if (sources.length === 0) {
      uncertain.push({ text, reason: broken ? BAD_SOURCE : NO_SOURCE });
      return null;
    }
    return sources;
  };
  const pointOf = (raw: unknown): FaMeetingPoint | null => {
    const text = asText(asRecord(raw)?.text);
    if (!text) return null;
    const sources = admit(raw, clip(text, MAX_POINT_CHARS));
    return sources ? { text: clip(text, MAX_POINT_CHARS), sources } : null;
  };

  const root = parseJsonObject(output);
  const dispositionOf = String(asRecord(root.attitude)?.disposition ?? "");
  const knownDisposition = FA_DISPOSITIONS.some(([value]) => value === dispositionOf);

  const minutes = asList(root.minutes).map(pointOf).filter((point): point is FaMeetingPoint => point !== null).slice(0, MAX_MINUTES);
  const attitudeRaw = asRecord(root.attitude);
  let attitude: FaMeetingDraft["attitude"] = null;
  if (attitudeRaw && knownDisposition) {
    const reason = clip(asText(attitudeRaw.reason) ?? "", MAX_POINT_CHARS);
    const sources = admit(attitudeRaw, `态度是${dispositionOf}：${reason}`);
    if (sources) attitude = { disposition: dispositionOf, reason, sources };
  }

  const nextSteps: FaMeetingDraft["nextSteps"] = [];
  for (const item of asList(root.nextSteps).slice(0, MAX_ITEMS)) {
    const record = asRecord(item);
    const text = asText(record?.text);
    if (!text) continue;
    const sources = admit(item, clip(text, MAX_POINT_CHARS));
    if (!sources) continue;
    nextSteps.push({
      text: clip(text, MAX_POINT_CHARS),
      due: dayOrNull(record?.due),
      owner: record?.owner === "them" ? "them" : "us",
      sources,
    });
  }

  const owed: FaMeetingDraft["owed"] = [];
  for (const item of asList(root.owed).slice(0, MAX_ITEMS)) {
    const record = asRecord(item);
    const what = asText(record?.what) ?? asText(record?.text);
    if (!what) continue;
    const sources = admit(item, clip(what, MAX_POINT_CHARS));
    if (!sources) continue;
    owed.push({ what: clip(what, MAX_POINT_CHARS), owner: record?.owner === "them" ? "them" : "us", sources });
  }

  const todos: FaMeetingDraft["todos"] = [];
  for (const item of asList(root.todos).slice(0, MAX_ITEMS)) {
    const record = asRecord(item);
    const title = asText(record?.title) ?? asText(record?.text);
    if (!title) continue;
    const sources = admit(item, clip(title, 60));
    if (!sources) continue;
    const deadline = modelTime(record?.deadline, context.timezone) ?? input.defaultDeadline;
    todos.push({
      title: clip(title, 120),
      description: clip(asText(record?.description) ?? "", 2_000),
      deadline,
      deadlineDefault: modelTime(record?.deadline, context.timezone) === null,
      sources,
    });
  }

  let schedule: FaMeetingScheduleDraft | null = null;
  const scheduleRaw = asRecord(root.schedule);
  if (scheduleRaw) {
    const start = modelTime(scheduleRaw.start, context.timezone);
    const end = modelTime(scheduleRaw.end, context.timezone);
    const title = asText(scheduleRaw.title) ?? "";
    const earliest = input.now.getTime() - 86_400_000;
    const valid = Boolean(title && start && end && new Date(end).getTime() > new Date(start).getTime() && new Date(start).getTime() >= earliest);
    const sources = valid ? admit(root.schedule, `约了下一场会：${clip(title, 60)}`) : null;
    if (sources) {
      const locationType = asText(scheduleRaw.location_type) === "线下" ? "线下" : "线上";
      schedule = {
        title: clip(title, 120),
        startTime: start!,
        endTime: end!,
        meetingType: context.meetingTypes.includes(String(scheduleRaw.meeting_type)) ? String(scheduleRaw.meeting_type) : "其他",
        locationType,
        locationAddress: clip(asText(scheduleRaw.location_address) ?? "", 300),
        sources,
      };
    } else if (title && !valid) {
      uncertain.push({ text: `约了下一场会：${clip(title, 60)}`, reason: "开始或结束的时间不对" });
    }
  }

  // 对接记录：跟进状态只能往前走。已经打过的勾不再提。
  const tracklogRaw = asRecord(root.tracklog);
  const current = context.followStatus && FA_FOLLOW_FORWARD.includes(context.followStatus) ? context.followStatus : null;
  let followStatus: string | null = null;
  let passReason: string | null = null;
  if (tracklogRaw) {
    const wanted = asText(tracklogRaw.follow_status);
    const same = wanted === context.followStatus;
    const sideways = wanted === "Hold" || wanted === "Pass";
    const forward = wanted !== null && FA_FOLLOW_FORWARD.includes(wanted)
      && (current === null || FA_FOLLOW_FORWARD.indexOf(wanted) >= FA_FOLLOW_FORWARD.indexOf(current));
    const reason = clip(asText(tracklogRaw.pass_reason) ?? "", MAX_POINT_CHARS);
    if (wanted && !same && (forward || (sideways && context.followStatus !== "已交割")) && (wanted !== "Pass" || reason !== "")) {
      followStatus = wanted;
      passReason = wanted === "Pass" ? reason : null;
    } else if (wanted && !same) {
      uncertain.push({ text: `跟进状态改成 ${wanted}`, reason: "跟进状态只能往前走，或者缺原因" });
    }
  }
  const ticks: NonNullable<FaMeetingDraft["tracklog"]>["ticks"] = [];
  const sent = new Set(context.sentTicks.map((tick) => tick.label));
  for (const item of asList(tracklogRaw?.ticks).slice(0, MAX_ITEMS)) {
    const record = asRecord(item);
    const found = FA_DISCLOSURE_ITEMS.find(([key]) => key === record?.item);
    const date = dayOrNull(record?.date);
    const label = found?.[2] ?? String(record?.item ?? "");
    if (!found || !date || sent.has(found[2])) continue;
    const sources = admit(item, `打了勾：${label}（${date}）`);
    if (!sources) continue;
    ticks.push({ item: found[0], date, sources });
  }
  const tracklog = followStatus || ticks.length > 0 ? { followStatus, passReason, ticks } : null;

  for (const item of asList(root.uncertain).slice(0, MAX_ITEMS)) {
    const text = asText(asRecord(item)?.text);
    if (!text) continue;
    const { broken } = sourcesOf(asRecord(item)?.sources);
    uncertain.push({ text: clip(text, MAX_POINT_CHARS), reason: broken ? BAD_SOURCE : asText(asRecord(item)?.reason) ?? NO_SOURCE });
  }

  return { minutes, attitude, nextSteps, owed, todos, schedule, tracklog, uncertain, truncated: input.truncated };
}
