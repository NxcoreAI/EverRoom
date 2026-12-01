/**
 * 会议来源的统一形状：两个平台各写一个，模块其余部分只认这一个接口。
 * 这里还有两样公用的：平台上时间的各种写法，转写文本怎么切成段。
 */
import type { FaMeetingContent, FaMeetingProvider, FaMeetingRemote, FaMeetingSegment } from "../types.js";
import { asList, asRecord, asText, secondsOfClock } from "../text.js";

export interface FaMeetingListWindow {
  from: Date;
  to: Date;
}

export interface FaMeetingListResult {
  items: FaMeetingRemote[];
  warnings: string[];
}

export interface FaMeetingStatusResult {
  ok: boolean;
  /** 没连上的原因。 */
  reason?: string;
}

/** 一个会议来源。命令行、授权、接口形状都藏在实现里。 */
export interface FaMeetingSourceProvider {
  readonly provider: FaMeetingProvider;
  status(): Promise<FaMeetingStatusResult>;
  list(window: FaMeetingListWindow): Promise<FaMeetingListResult>;
  read(remote: FaMeetingRemote): Promise<FaMeetingContent>;
  /** 人贴的一段文字（链接或会议号），找到对应的会。认不出返回空数组。 */
  resolve(text: string): Promise<FaMeetingRemote[]>;
  /**
   * 会后定向：日历里这场会刚结束，按会议号找它的录制，不整段搜。
   * 只给按天限次的平台用（腾讯会议）；没实现就走 list 的全段搜索。
   */
  resolveMeeting?(meetingId: string): Promise<FaMeetingRemote | null>;
}

const SECONDS_EPOCH_MIN = 1_000_000_000;

/** 平台上的时间：ISO 字符串、秒级时间戳（10 位）、毫秒级时间戳（13 位）。数字或数字字符串都认。 */
export function timeOf(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "number" && Number.isFinite(value)) {
    const magnitude = Math.abs(value) >= SECONDS_EPOCH_MIN * 10 ? 1 : SECONDS_EPOCH_MIN <= Math.abs(value) ? 1000 : 0;
    if (magnitude === 0) return null;
    return new Date(value * magnitude);
  }
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim();
  if (/^\d{13}$/u.test(text)) return new Date(Number(text));
  if (/^\d{10}$/u.test(text)) return new Date(Number(text) * 1000);
  const parsed = new Date(text.replace(" ", "T"));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** 一行里的时间戳：带括号的（中英文都认），或者一开头就写的。 */
const TIMESTAMP = /(?:[[({（【]\s*(\d{1,2}:\d{2}(?::\d{2})?)\s*[\])}）】]|^(\d{1,2}:\d{2}(?::\d{2})?)(?=\s|$))/u;
const SPEAKER_MAX = 40;
/** 发言人后面的分隔：冒号、竖线、制表符。 */
const SPEAKER_SPLIT = /^([^：:|，。？！]{1,40})[：:|]\s*(.*)$/u;
/** 发言人包在括号里、后面没有冒号：【王珉】带上你们的财务负责人。 */
const BRACKETED_SPEAKER = /^[[（(【]([^\])）】]{1,40})[\])）】]\s*(.+)$/u;
const BRACKETS = /^[[(（【"“'']+|[\])）】"”'']+$/gu;

/**
 * 把一份转写文本切成段。每行一段。行里带时间戳就记下来；冒号前面短的那一截是发言人。
 * 各家的写法不一样，所以只认这几种形状，认不出的行照旧留作正文。
 */
export function parseTranscriptText(text: string, start = 1): { segments: FaMeetingSegment[] } {
  const segments: FaMeetingSegment[] = [];
  let at = 0;
  let index = start;
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line) continue;
    let body = line;
    const stamp = TIMESTAMP.exec(body);
    if (stamp) {
      const seconds = secondsOfClock(stamp[1] ?? stamp[2] ?? "");
      if (seconds !== null) {
        at = seconds;
        body = body.replace(stamp[0], "").trim();
      }
    }
    let speaker = "";
    const split = SPEAKER_SPLIT.exec(body);
    const bracketed = split ? null : BRACKETED_SPEAKER.exec(body);
    if (split && split[1]!.length <= SPEAKER_MAX) {
      speaker = split[1]!.replace(BRACKETS, "").trim();
      body = split[2] ?? "";
    } else if (bracketed) {
      speaker = bracketed[1]!.trim();
      body = bracketed[2] ?? "";
    }
    if (!body && !speaker) continue;
    segments.push({ i: index, at, speaker, text: body });
    index += 1;
  }
  return { segments };
}

/** 一列名字：只留是文字、不是空的。 */
export function namesOf(value: unknown): string[] {
  const out: string[] = [];
  for (const item of asList(value)) {
    const name = asText(item) ?? asText(asRecord(item)?.name) ?? asText(asRecord(item)?.user_name)
      ?? asText(asRecord(item)?.username) ?? asText(asRecord(item)?.display_name) ?? asText(asRecord(item)?.displayname);
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}
