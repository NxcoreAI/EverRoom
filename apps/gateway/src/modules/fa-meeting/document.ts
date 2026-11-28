/**
 * 会议记录文档：转写全文、平台自带的纪要和待办、参会人。人确认以后，最前面加一节“确认的纪要”。
 * 存在项目的房间里，所以“资料”里能看到，原文能点开。
 */
import { FA_MEETING_PROVIDER_LABEL, type FaMeetingProvider, type FaMeetingSegment } from "./types.js";
import { clockOf, clip } from "./text.js";

export interface FaMeetingDocInput {
  title: string;
  provider: FaMeetingProvider;
  /** 会议那天的本地日期，YYYY-MM-DD。 */
  day: string | null;
  /** 本地时间写成“14:00–15:00”。 */
  timeRange: string | null;
  project: string | null;
  firm: string | null;
  contact: string | null;
  participants: string[];
  segments: readonly FaMeetingSegment[];
  platformMinutes: string | null;
  platformTodos: string[];
  truncated: boolean;
  /** 确认以后才有：确认的纪要，和确认的时间。 */
  minutes?: string[];
  confirmedAt?: string | null;
}

const TITLE_MAX = 120;

export function meetingDocumentTitle(input: Pick<FaMeetingDocInput, "title" | "day">): string {
  const base = `会议记录 · ${input.title.trim() || "未命名会议"}${input.day ? ` · ${input.day}` : ""}`;
  return clip(base, TITLE_MAX);
}

export function meetingMarkdown(input: FaMeetingDocInput): string {
  const facts = [
    input.timeRange ? `时间：${input.timeRange}` : null,
    `来源：${FA_MEETING_PROVIDER_LABEL[input.provider]}`,
    input.project ? `项目：${input.project}` : null,
    input.firm ? `机构：${input.firm}` : null,
    input.contact ? `投资人：${input.contact}` : null,
  ].filter((line): line is string => line !== null);
  // 一节是一块，块和块之间空一行。
  const blocks: string[] = [facts.map((line) => `- ${line}`).join("\n")];
  if (input.minutes?.length) {
    const confirmed = [`## 确认的纪要`, "", ...input.minutes.map((line) => `- ${line}`)];
    if (input.confirmedAt) confirmed.push("", `确认于 ${input.confirmedAt}。`);
    blocks.push(confirmed.join("\n"));
  }
  if (input.platformMinutes) blocks.push(`## 平台生成的纪要\n\n${input.platformMinutes.trim()}`);
  if (input.platformTodos.length > 0) blocks.push(["## 平台记下的待办", "", ...input.platformTodos.map((todo) => `- ${todo}`)].join("\n"));
  blocks.push(`## 参会人\n\n${input.participants.length > 0 ? input.participants.join("、") : "没有记下参会人"}`);
  const transcript = ["## 全文转写"];
  if (input.truncated) transcript.push("转写很长，助手只整理了前面的部分。下面是全文。");
  blocks.push([...transcript, input.segments.map((segment) => `**[${clockOf(segment.at)}] ${segment.speaker || "发言人"}**：${segment.text}`).join("\n\n")].join("\n\n"));
  return `${blocks.join("\n\n")}\n`;
}
