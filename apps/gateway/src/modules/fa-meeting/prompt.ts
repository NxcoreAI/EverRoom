/**
 * 给模型看的文字：系统提示、会后整理的提示、会前要点的提示。
 * 这里只拼文字。模型的输出在 draft.ts、brief.ts 里核对。
 */
import { FA_DISPOSITIONS, FA_DISCLOSURE_ITEMS } from "../fa-data-mcp/dictionary.js";
import { FA_FOLLOW_STATUS_ORDER } from "../fa-data/options.js";
import { clockOf } from "./text.js";
import type { FaMeetingSegment } from "./types.js";

/** 跟进状态只许往前走。先后照九种状态的次序倒过来。 */
export const FA_FOLLOW_FORWARD: readonly string[] = [...FA_FOLLOW_STATUS_ORDER.slice(0, 7)].reverse();

/** 一次整理最多读多少字的转写。大约三小时的会。 */
export const MAX_TRANSCRIPT_CHARS = 60_000;

export interface FaMeetingContext {
  projectTitle: string;
  firmTitle: string | null;
  contactName: string | null;
  contactTitle: string | null;
  meetingType: string;
  meetingStart: string;
  /** 本地日期，YYYY-MM-DD。 */
  today: string;
  timezone: string;
  colleagueNames: string[];
  followStatus: string | null;
  /** 已经打了的勾，和日期。 */
  sentTicks: Array<{ label: string; date: string | null }>;
  latestFeedback: string | null;
  nextAction: string | null;
  owed: string | null;
  meetingTypes: string[];
}

/** 转写太长时只给前面的一部分，剩下的不读。 */
export function fitSegments(segments: readonly FaMeetingSegment[]): { segments: FaMeetingSegment[]; truncated: boolean } {
  let total = 0;
  const kept: FaMeetingSegment[] = [];
  for (const segment of segments) {
    total += segment.text.length;
    if (total > MAX_TRANSCRIPT_CHARS && kept.length > 0) break;
    kept.push(segment);
  }
  return { segments: kept, truncated: kept.length < segments.length };
}

const sourceExample = '{"i": 段号, "quote": "那一段里的一句原话"}';
const sourceRule = `sources 是来源的数组，每个来源是 ${sourceExample}。i 只能是下面转写里有的段号。`;

export function draftPrompt(context: FaMeetingContext, segments: readonly FaMeetingSegment[], platformMinutes: string | null): string {
  const lines = segments.map((segment) => JSON.stringify({ i: segment.i, at: clockOf(segment.at), speaker: segment.speaker, text: segment.text }));
  const dispositions = FA_DISPOSITIONS.map(([value, label]) => `${value}（${label}）`).join("、");
  const ticks = FA_DISCLOSURE_ITEMS.map(([key, , label]) => `${key}（${label}）`).join("、");
  return [
    "## 这场会",
    `- 项目：${context.projectTitle}`,
    `- 对方机构：${context.firmTitle ?? "（没有记）"}`,
    `- 对方投资人：${context.contactName ?? "（没有记）"}${context.contactTitle ? `，${context.contactTitle}` : ""}`,
    `- 会议类型：${context.meetingType}；开始时间：${context.meetingStart}`,
    `- 今天：${context.today}（时区 ${context.timezone}）`,
    `- 我方同事：${context.colleagueNames.join("、") || "（没有记）"}`,
    "",
    "## 对接记录现在的样子",
    `- 跟进状态：${context.followStatus ?? "（没有记）"}`,
    `- 已经发过的材料：${context.sentTicks.length > 0 ? context.sentTicks.map((tick) => `${tick.label}${tick.date ? `（${tick.date}）` : ""}`).join("、") : "（没有）"}`,
    `- 最近一条反馈：${context.latestFeedback ? JSON.stringify(context.latestFeedback.slice(0, 300)) : "（没有）"}`,
    `- 上次记的下一步：${context.nextAction ? JSON.stringify(context.nextAction) : "（没有）"}`,
    `- 上次记的还欠对方：${context.owed ? JSON.stringify(context.owed) : "（没有）"}`,
    "",
    "## 转写（每行一段）",
    ...lines,
    ...(platformMinutes ? ["", "## 平台自己生成的纪要（可以参考，结论仍要以转写为准）", platformMinutes.slice(0, 6_000)] : []),
    "",
    "## 要你输出的 JSON",
    "{",
    '  "minutes": 纪要要点，3 到 8 条。每条 {"text": 一句话, "sources": [...]}',
    `  "attitude": 投资人对这个项目的态度。{"disposition": 取 ${dispositions}、unknown 之一, "reason": 一两句原因, "sources": [...]}。会上看不出来给 null`,
    '  "next_steps": 下一步。每条 {"text": 做什么, "due": "YYYY-MM-DD 或 null", "owner": "us（我方做）或 them（对方做）", "sources": [...]}',
    '  "owed": 我方答应给对方、还没给的东西。每条 {"what": 东西, "owner": "us 或 them", "sources": [...]}',
    '  "todos": 给我方建的待办。每条 {"title": 简称，不超过 20 个字, "description": 具体内容, "deadline": "YYYY-MM-DD HH:mm 或 null", "sources": [...]}',
    `  "schedule": 会上说定了的下一场会。{"title": 会议名, "start": "YYYY-MM-DD HH:mm", "end": "YYYY-MM-DD HH:mm", "meeting_type": 取 ${context.meetingTypes.join("、")} 之一, "location_type": "线上 或 线下", "location_address": "地址或链接，没有给空串", "sources": [...]}。没有说定给 null`,
    `  "tracklog": 对接记录该怎么变。{"follow_status": 取 ${FA_FOLLOW_FORWARD.join("、")}、Hold、Pass 之一，或 null（不变）, "pass_reason": "改成 Pass 时的原因，否则 null", "ticks": 每项 {"item": 取 ${ticks} 之一, "date": "YYYY-MM-DD", "sources": [...]}}。会上没有提到、不用变的给 null`,
    '  "uncertain": 拿不准的事。每条 {"text": 一句话, "sources": [...]}',
    "}",
    "",
    "几条判断的规矩：",
    `- 跟进状态只能往前走：${FA_FOLLOW_FORWARD.join(" → ")}。现在已经是“${context.followStatus ?? "待推荐"}”，往回退的不要写。`,
    "- 态度是“拒绝”时，tracklog 的 follow_status 写 Pass，并给 pass_reason。",
    "- 会上只是提到“会发”“在看”，不算已经发了。已经发过的材料不要再打勾。",
    "- 时间一律按上面的时区写。相对的说法（下周三）换算成具体日期。",
    sourceRule,
  ].join("\n");
}

/** 会前要点：让对方关注什么、上次说到哪、今天不宜承诺什么。 */
export function briefPointsPrompt(input: {
  projectTitle: string;
  firmTitle: string | null;
  meetingType: string;
  lines: Array<{ text: string; source?: string }>;
}): string {
  return [
    "## 这场会前的资料",
    `- 项目：${input.projectTitle}；对方机构：${input.firmTitle ?? "（没有记）"}；会议类型：${input.meetingType}`,
    "- 下面每一行是一条记录，方括号里是它的编号。",
    ...input.lines.map((line) => `- [${line.source ?? "-"}] ${line.text}`),
    "",
    "## 要你输出的 JSON",
    '{"points": [{"text": 一句话, "basis": ["上面出现过的编号"]}, ...]}',
    "",
    "写 3 到 6 条要点，给去开会的人看：",
    "1. 对方是谁、关注什么（看机构的偏好和以前提过的问题）。",
    "2. 上次说到哪（看最近的反馈、下一步、还欠对方的东西）。",
    "3. 今天不宜承诺什么（看还没给的东西、没定的数字、对方以前的顾虑）。",
    "每条不超过 60 个字。每条至少引一个编号，编号必须原样出自上面的方括号。资料里没有依据的要点不要写。资料不够就少写几条。",
  ].join("\n");
}
