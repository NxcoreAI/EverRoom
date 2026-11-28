/**
 * 飞书会议的来源。走随包的 lark-cli，一律用用户本人的身份（--as user）。
 * - 列会议：vc +search 查已结束的会议，再逐场取它关联的妙记和智能纪要（vc +detail）。
 * - 列妙记：minutes +search，查我拥有和我参与的两份，并起来。本机音视频生成的妙记走这条路。
 * - 取转写：有妙记用妙记的文字记录；只有智能纪要时用纪要的逐字稿。
 * 飞书的接口按月有额度。额度用完时报 99991403，这里翻成 quota，调用方停下自动搜索。
 * 命令行和授权是注入的，测试里换成假的。
 */
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LarkCliError, larkAuthStatus, runLarkCli, type LarkCliConfig } from "../../documents/agent-export/lark-cli.js";
import { FaMeetingProviderError } from "../errors.js";
import { asList, asRecord, asText } from "../text.js";
import type { FaMeetingContent, FaMeetingRemote } from "../types.js";
import {
  namesOf, parseTranscriptText, timeOf,
  type FaMeetingListResult, type FaMeetingListWindow, type FaMeetingSourceProvider, type FaMeetingStatusResult,
} from "./provider.js";

export interface FaLarkRunOptions {
  stdin?: string;
}
export type FaLarkRun = (args: string[], options?: FaLarkRunOptions) => Promise<unknown>;

const USER = ["--as", "user"] as const;
const PAGE_SIZE = 30;
const RUN_TIMEOUT_MS = 180_000;
const MINUTES_URL = /\/minutes\/([a-z0-9]{6,})/iu;
const DOC_URL = /\/(?:docx|wiki)\/([a-z0-9_-]{8,})/iu;
const MEETING_NUMBER = /^\d{9}$/u;
const DAY_MS = 86_400_000;

/** 把命令行的错误翻成来源的错误。额度用完单独算一类。 */
export function larkFailure(error: unknown): FaMeetingProviderError {
  if (error instanceof FaMeetingProviderError) return error;
  if (error instanceof LarkCliError) {
    if (/quota has been exceeded|99991403/iu.test(error.detail)) return new FaMeetingProviderError("quota", "飞书接口的本月调用额度已用完，下月 1 号恢复");
    if (error.kind === "auth_required" || error.kind === "scope_missing") return new FaMeetingProviderError("auth_required", error.detail);
    return new FaMeetingProviderError("cli", error.detail);
  }
  return new FaMeetingProviderError("cli", error instanceof Error ? error.message : String(error));
}

/** 本地时间写成带时区的 ISO：2026-11-27T14:00:00+08:00。飞书的 --start、--end 要这种写法。 */
export function zonedIso(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string): number => Number(parts.find((part) => part.type === type)?.value);
  const pad = (value: number): string => String(value).padStart(2, "0");
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  const offsetMinutes = Math.round((asUtc - date.getTime()) / 60_000);
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absolute = Math.abs(offsetMinutes);
  return `${String(get("year"))}-${pad(get("month"))}-${pad(get("day"))}T${pad(get("hour"))}:${pad(get("minute"))}:${pad(get("second"))}${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

/** 文档读回来的正文带着标题标签这类标记。切段以前去掉，免得标题成了一段发言。 */
export function plainTranscript(markdown: string): string {
  return markdown.replace(/<title[^>]*>[\s\S]*?<\/title>/giu, "").replace(/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?>/giu, "").trim();
}

/** 妙记的时长是毫秒数；超过一天的多半不是时长。 */
function durationOf(value: unknown): number | null {
  return typeof value === "number" && value > 0 && value < DAY_MS ? value : null;
}

const remoteOf = (input: Omit<FaMeetingRemote, "provider" | "participants">): FaMeetingRemote => ({ provider: "feishu", participants: [], ...input });
const isQuota = (error: unknown): boolean => error instanceof FaMeetingProviderError && error.code === "quota";

/** 生产装配：绑定 lark-cli。config 为空表示没有配命令行。 */
export function feishuProviderOf(config: LarkCliConfig | null, deps: { outputDir: string; timezone: string }): FaMeetingSourceProvider {
  return createFeishuMeetingProvider(config, {
    ...deps,
    authorized: async () => (await larkAuthStatus(config!)).userAvailable,
    run: (args, options) => runLarkCli(config!, args, options?.stdin === undefined ? { timeoutMs: RUN_TIMEOUT_MS } : { timeoutMs: RUN_TIMEOUT_MS, stdin: options.stdin }).then((result) => result.data),
  });
}

export function createFeishuMeetingProvider(
  config: { executable: string } | null,
  deps: { authorized: () => Promise<boolean>; run?: FaLarkRun; outputDir: string; timezone: string },
): FaMeetingSourceProvider {
  const notConfigured = async (): Promise<never> => { throw new FaMeetingProviderError("not_configured", "飞书的命令行没有配置"); };
  const run: FaLarkRun = deps.run ?? notConfigured;
  /** 调命令行，并把错误翻成来源的错误。 */
  const exec = async (args: string[]): Promise<unknown> => {
    try {
      return await run(args);
    } catch (error) {
      throw larkFailure(error);
    }
  };

  /** 一份妙记在平台上的样子。不带产物的开关时只返回基础信息。 */
  const minuteOf = async (token: string, known: Pick<FaMeetingRemote, "title" | "startTime" | "endTime" | "meetingId" | "noteId">): Promise<FaMeetingRemote> => {
    const raw = await exec(["minutes", "+detail", "--minute-tokens", token, ...USER]);
    const minute = asRecord(asList(asRecord(raw)?.minutes)[0]);
    if (!minute) throw new FaMeetingProviderError("not_found", `飞书上找不到这份妙记：${token}`);
    if (asText(minute.error)) throw new FaMeetingProviderError("cli", `飞书妙记读不到：${asText(minute.error)}`);
    return remoteOf({
      remoteId: token,
      remoteUrl: `https://meetings.feishu.cn/minutes/${token}`,
      title: asText(minute.title) ?? known.title,
      startTime: known.startTime,
      endTime: known.endTime,
      meetingId: known.meetingId,
      minuteToken: token,
      noteId: asText(minute.note_id) ?? known.noteId,
    });
  };

  /** 一场会议：带不带妙记、智能纪要。两样都没有的会没有可读的内容，不导入。 */
  const meetingOf = async (meetingId: string): Promise<FaMeetingRemote | null> => {
    const raw = await exec(["vc", "+detail", "--meeting-ids", meetingId, ...USER]);
    const meeting = asRecord(asList(asRecord(raw)?.meetings)[0]);
    if (!meeting) return null;
    if (asText(meeting.error)) throw new FaMeetingProviderError("cli", `飞书会议读不到：${asText(meeting.error)}`);
    const minuteToken = asText(meeting.minute_token);
    const noteId = asText(meeting.note_id);
    if (!minuteToken && !noteId) return null;
    return remoteOf({
      remoteId: minuteToken ?? `note:${String(noteId)}`,
      remoteUrl: null,
      title: asText(meeting.topic) ?? asText(meeting.title) ?? "飞书会议",
      startTime: timeOf(meeting.start_time),
      endTime: timeOf(meeting.end_time),
      meetingId,
      minuteToken,
      noteId,
    });
  };

  /** 搜最近一段时间的会议和妙记。三步各自认额度错误：哪一步用完就记下哪一步，另两步照常试。 */
  const list = async (window: FaMeetingListWindow): Promise<FaMeetingListResult> => {
    const warnings: string[] = [];
    const items: FaMeetingRemote[] = [];
    const add = (remote: FaMeetingRemote): void => {
      if (!items.some((item) => item.remoteId === remote.remoteId)) items.push(remote);
    };
    const start = zonedIso(window.from, deps.timezone);
    const end = zonedIso(window.to, deps.timezone);
    // 单条读不到（没有权限、已经删除）不挡别的会。
    const tolerant = async (work: () => Promise<FaMeetingRemote | null>, what: string): Promise<FaMeetingRemote | null> => {
      try {
        return await work();
      } catch (error) {
        if (isQuota(error)) throw error;
        warnings.push(`${what}读不到：${error instanceof Error ? error.message : String(error)}`);
        return null;
      }
    };
    const quotaSteps: string[] = [];
    const step = async (label: string, work: () => Promise<void>): Promise<void> => {
      try {
        await work();
      } catch (error) {
        if (isQuota(error)) quotaSteps.push(label);
        else throw error;
      }
    };

    await step("搜会议", async () => {
      const search = asRecord(await exec(["vc", "+search", "--start", start, "--end", end, "--page-size", String(PAGE_SIZE), ...USER]));
      for (const item of asList(search?.items)) {
        const record = asRecord(item);
        const meetingId = asText(record?.id) ?? asText(record?.meeting_id);
        if (!meetingId) continue;
        const remote = await tolerant(() => meetingOf(meetingId), `飞书会议 ${meetingId} `);
        if (remote) add(remote);
      }
    });
    for (const [flag, label] of [["--participant-ids", "参与的妙记"], ["--owner-ids", "拥有的妙记"]] as const) {
      await step(label, async () => {
        const search = asRecord(await exec(["minutes", "+search", flag, "me", "--start", start, "--end", end, "--page-size", String(PAGE_SIZE), ...USER]));
        for (const item of asList(search?.items)) {
          const record = asRecord(item);
          const token = asText(record?.minute_token) ?? asText(record?.token);
          if (!token) continue;
          const startTime = timeOf(record?.start_time) ?? timeOf(record?.create_time) ?? timeOf(record?.create_at) ?? timeOf(record?.created_at) ?? null;
          const duration = durationOf(record?.duration);
          const remote = await tolerant(() => minuteOf(token, {
            title: asText(record?.title) ?? "飞书妙记", startTime,
            endTime: startTime && duration !== null ? new Date(startTime.getTime() + duration) : null,
            meetingId: null, noteId: null,
          }), "飞书妙记");
          if (remote) add(remote);
        }
      });
    }
    // 三个搜索都报额度用完，才算这一路停了。
    if (quotaSteps.length === 3) throw new FaMeetingProviderError("quota", "飞书的会议和妙记搜索本月调用额度已用完，下月 1 号恢复");
    for (const consumed of quotaSteps) warnings.push(`${consumed}的搜索额度已用完`);
    return { items, warnings };
  };

  /** 取转写。有妙记走妙记；只有智能纪要时，合并版的读逐字稿文件，普通版的读逐字稿文档。 */
  const read = async (remote: FaMeetingRemote): Promise<FaMeetingContent> => {
    let text = "";
    let platformMinutes: string | null = null;
    const todos: string[] = [];
    if (remote.minuteToken) {
      await mkdir(deps.outputDir, { recursive: true });
      const raw = await exec(["minutes", "+detail", "--minute-tokens", remote.minuteToken, "--transcript", "--summary", "--todo", "--output-dir", deps.outputDir, "--overwrite", ...USER]);
      const minute = asRecord(asList(asRecord(raw)?.minutes)[0]);
      if (asText(minute?.error)) throw new FaMeetingProviderError("cli", `飞书妙记读不到：${asText(minute?.error)}`);
      const artifacts = asRecord(minute?.artifacts);
      text = await transcriptFile(deps.outputDir, asText(artifacts?.transcript_file), remote.minuteToken);
      platformMinutes = asText(artifacts?.summary);
      for (const todo of asList(artifacts?.todos)) {
        const line = asText(todo) ?? asText(asRecord(todo)?.content) ?? asText(asRecord(todo)?.text) ?? asText(asRecord(todo)?.title);
        if (line) todos.push(line);
      }
    } else if (remote.noteId) {
      const detail = asRecord(await exec(["note", "+detail", "--note-id", remote.noteId, ...USER]));
      if (asText(detail?.note_display_type) === "unified") {
        const directory = await mkdtemp(join(tmpdir(), "fa-meeting-note-"));
        const file = join(directory, "transcript.txt");
        try {
          await exec(["note", "+transcript", "--note-id", remote.noteId, "--output", file, "--transcript-format", "plain_text", "--overwrite", ...USER]);
          text = plainTranscript(await readFile(file, "utf8"));
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      } else {
        const verbatim = asText(detail?.verbatim_doc_token);
        if (!verbatim) throw new FaMeetingProviderError("not_found", "这场会的智能纪要没有逐字稿");
        const document = asRecord(await exec(["docs", "+fetch", "--doc", verbatim, "--doc-format", "markdown", ...USER]));
        text = plainTranscript(asText(asRecord(document?.document)?.content) ?? "");
      }
    }
    const segments = parseTranscriptText(text).segments;
    const participants = [...remote.participants];
    for (const segment of segments) {
      if (segment.speaker && !participants.includes(segment.speaker)) participants.push(segment.speaker);
    }
    if (remote.meetingId) {
      // 参会人名单只是锦上添花：取不到不影响整理。
      const raw = await exec(["vc", "meeting", "get", "--params", JSON.stringify({ meeting_id: remote.meetingId, with_participants: true }), ...USER]).catch(() => null);
      const data = asRecord(raw);
      for (const name of namesOf(data?.participants ?? asRecord(data?.meeting)?.participants ?? data?.participant_list)) {
        if (!participants.includes(name)) participants.push(name);
      }
    }
    return { segments, platformMinutes, platformTodos: todos, participants, url: remote.remoteUrl };
  };

  /** 人贴的一段文字（链接或会议号）换成会议。认不出返回空数组。 */
  const resolveText = async (input: string): Promise<FaMeetingRemote[]> => {
    const text = input.trim();
    const minuteToken = MINUTES_URL.exec(text)?.[1];
    if (minuteToken) {
      const info = asRecord(await exec(["minutes", "minutes", "get", "--params", JSON.stringify({ minute_token: minuteToken }), ...USER]));
      const data = asRecord(info?.minute) ?? info;
      const startTime = timeOf(data?.start_time) ?? timeOf(data?.create_time) ?? timeOf(data?.create_at) ?? null;
      const duration = durationOf(data?.duration);
      return [await minuteOf(minuteToken, {
        title: asText(data?.title) ?? "飞书妙记", startTime,
        endTime: startTime && duration !== null ? new Date(startTime.getTime() + duration) : null,
        meetingId: null, noteId: asText(data?.note_id),
      })];
    }
    const number = MEETING_NUMBER.exec(text)?.[0];
    if (number) {
      const search = asRecord(await exec(["vc", "+search", "--query", number, "--page-size", "5", ...USER]));
      const out: FaMeetingRemote[] = [];
      for (const item of asList(search?.items).slice(0, 3)) {
        const meetingId = asText(asRecord(item)?.id) ?? asText(asRecord(item)?.meeting_id);
        if (!meetingId) continue;
        const remote = await meetingOf(meetingId);
        if (remote) out.push(remote);
      }
      return out;
    }
    const documentToken = DOC_URL.exec(text)?.[1];
    if (documentToken) {
      // 智能纪要的文档：正文里带着妙记的链接，或者纪要的编号（vc-transcribe-tab）。
      const document = asRecord(await exec(["docs", "+fetch", "--doc", documentToken, "--doc-format", "markdown", ...USER]));
      const content = asText(asRecord(document?.document)?.content) ?? "";
      const linkedMinutes = MINUTES_URL.exec(content)?.[1];
      if (linkedMinutes) return resolveText(`https://meetings.feishu.cn/minutes/${linkedMinutes}`);
      const noteId = /<vc-transcribe-tab[^>]*vc-node-id="([^"]+)"/iu.exec(content)?.[1];
      if (!noteId) return [];
      const title = /^<title[^>]*>([^<]*)<\/title>/iu.exec(content)?.[1]?.trim() || "飞书智能纪要";
      return [remoteOf({ remoteId: `note:${noteId}`, remoteUrl: null, title, startTime: null, endTime: null, meetingId: null, minuteToken: null, noteId })];
    }
    return [];
  };

  return {
    provider: "feishu",
    status: async (): Promise<FaMeetingStatusResult> => {
      if (!config) return { ok: false, reason: "飞书的命令行没有配置" };
      try {
        return (await deps.authorized()) ? { ok: true } : { ok: false, reason: "飞书账号没有登录" };
      } catch (error) {
        return { ok: false, reason: larkFailure(error).message };
      }
    },
    list,
    read,
    resolve: resolveText,
  };
}

/** 妙记的文字记录存在文件里。接口给了路径就用它；没给就在输出目录里找。都没有返回空串。 */
async function transcriptFile(outputDir: string, declared: string | null, token: string): Promise<string> {
  const candidates = declared ? [declared] : [];
  try {
    const entries = await readdir(outputDir, { recursive: true });
    for (const entry of entries) {
      const path = join(outputDir, String(entry));
      if (/\.(?:txt|md)$/iu.test(path) && (path.includes(token) || /transcript/iu.test(path))) candidates.push(path);
    }
  } catch {
    // 目录还没有建，或者读不了：下面按找不到处理。
  }
  for (const path of candidates) {
    try {
      const text = await readFile(path, "utf8");
      if (text.trim()) return text;
    } catch {
      // 这一个读不了，试下一个。
    }
  }
  return "";
}
