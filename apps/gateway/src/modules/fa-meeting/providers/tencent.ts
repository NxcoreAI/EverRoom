/**
 * 腾讯会议的来源。走随包的 tmeet 命令行：
 * - 列录制：record search，按时间范围或会议号。
 * - 取内容：record content 的智能纪要、待办、分段发言、全文。
 * 上游返回的形状随版本变，这里一律宽容解析。命令行和授权是注入的，测试里换成假的。
 */
import { runTmeetCli, tmeetAuthStatus, TmeetCliError, objectOf, textOf, type TmeetCliConfig } from "../../documents/agent-export/tmeet-cli.js";
import { collectRecords, mapRecordItem, renderMinutes, renderTodos, tmeetTimeToIso } from "../../documents/import/tmeet-provider.js";
import { FaMeetingProviderError } from "../errors.js";
import { asText } from "../text.js";
import { namesOf, parseTranscriptText, timeOf, type FaMeetingListResult, type FaMeetingSourceProvider, type FaMeetingStatusResult } from "./provider.js";
import type { FaMeetingContent, FaMeetingRemote, FaMeetingSegment } from "../types.js";

/** 腾讯会议里还没有这场会的录制：不是故障，记录落成“没有转写”，定时再读。 */
export class FaMeetingRemoteError extends Error {}

/** record search 的一条结果 → 会议记录。形状随版本变，一律宽容解析。 */
export function remoteOf(raw: unknown): FaMeetingRemote | null {
  const record = objectOf(raw);
  const mapped = mapRecordItem(record);
  if (!mapped) return null;
  const info = objectOf(record.meeting_info);
  // 真实字段是 record_start_time / meeting_start_time（record search 的返回里
  // 没有 start_time）；漏掉它们时记录的开始时间永远是空，会直接被判成“对不上项目”。
  const start = timeOf(record.record_start_time) ?? timeOf(record.meeting_start_time)
    ?? timeOf(record.start_time) ?? timeOf(info.start_time) ?? timeOf(record.start) ?? null;
  const end = timeOf(record.record_end_time) ?? timeOf(record.end_time) ?? timeOf(info.end_time) ?? timeOf(record.end) ?? null;
  const creator = objectOf(record.creator);
  const creatorName = textOf(creator.user_name) ?? textOf(creator.username) ?? textOf(record.creator_name) ?? null;
  const participants = namesOf(record.participants ?? record.participant_list ?? record.invitees);
  if (creatorName && !participants.includes(creatorName)) participants.push(creatorName);
  return {
    provider: "tencent-meeting",
    remoteId: mapped.remoteDocumentId,
    remoteUrl: mapped.sourceUrl,
    title: mapped.title,
    startTime: start,
    endTime: end,
    participants,
    meetingId: textOf(record.meeting_id) ?? textOf(info.meeting_id) ?? textOf(record.meeting_code) ?? null,
    minuteToken: null,
    noteId: null,
  };
}

/** 按会议号找到这场会这次录制对应的 record_file_id。只给“会后定向拉取”用：会议号来自日历，录制可能还没生成。 */
export function createTencentMeetingRemoteResolver(config: TmeetCliConfig): (meetingId: string) => Promise<FaMeetingRemote | null> {
  return async (meetingId) => {
    const until = new Date();
    const since = new Date(until.getTime() - 7 * 86_400_000);
    const raw = await runTmeetCli(config, [
      "record", "search", "--meeting-code", meetingId, "--page-size", "5",
      "--start", since.toISOString(), "--end", until.toISOString(),
    ], { timeoutMs: 120_000 }).then((result) => result.data);
    const records = collectRecords(raw)
      .map((record) => ({ record, remote: remoteOf(record) }))
      .filter((item): item is { record: Record<string, unknown>; remote: FaMeetingRemote } => item.remote !== null);
    if (records.length === 0) return null;
    // 同一场会可能有视频、转写几个文件：优先转写，其次智能纪要最全的那一个。
    const preferred = records.find((item) => textOf(item.record.file_type) === "transcript") ?? records[0]!;
    return preferred.remote;
  };
}

export type FaTmeetRun = (args: string[]) => Promise<unknown>;

const PAGE_SIZE = 30;
const MAX_PAGES = 3;
const ACTIONS = ["minutes", "todos", "paragraphs", "transcript"] as const;
const EPOCH_MIN = 1_000_000_000;

/** 腾讯会议的 MCP/CLI 使用次数用完（随包 CLI 调用云接口按次数计费）。 */
function isUsageQuotaError(message: string): boolean {
  return /500246|使用次数已达上限|次数已用完|purchase more|usage (limit|quota)/i.test(message);
}

/** 把命令行的错误分成四类：没登录、额度用完、别的命令行错误。 */
export function tmeetFailure(error: unknown): FaMeetingProviderError {
  if (error instanceof FaMeetingProviderError) return error;
  if (error instanceof TmeetCliError) {
    if (error.kind === "auth_required") return new FaMeetingProviderError("auth_required", error.detail);
    return new FaMeetingProviderError(isUsageQuotaError(error.detail) ? "quota" : "cli", error.detail);
  }
  const message = error instanceof Error ? error.message : String(error);
  return new FaMeetingProviderError(isUsageQuotaError(message) ? "quota" : "cli", message);
}

/** 生产装配：绑定 tmeet 命令行。config 为空表示没有配命令行。 */
export function tencentProviderOf(config: TmeetCliConfig | null): FaMeetingSourceProvider {
  return createTencentMeetingProvider(config, {
    authorized: async () => (await tmeetAuthStatus(config!)).userAuthorized,
    ...(config ? { resolveMeeting: createTencentMeetingRemoteResolver(config) } : {}),
  });
}

export function createTencentMeetingProvider(
  config: Pick<TmeetCliConfig, "executable" | "configDirectory"> | null,
  deps: {
    authorized: () => Promise<boolean>;
    run?: FaTmeetRun;
    resolveMeeting?: (meetingId: string) => Promise<FaMeetingRemote | null>;
  },
): FaMeetingSourceProvider {
  const run: FaTmeetRun = deps.run ?? ((args) => runTmeetCli(config!, args, { timeoutMs: 120_000 }).then((result) => result.data));

  const recordOf = remoteOf;

  const search = async (filters: string[], warnings: string[]): Promise<FaMeetingRemote[]> => {
    const out: FaMeetingRemote[] = [];
    let pageToken: string | null = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const raw = await run(["record", "search", "--page-size", String(PAGE_SIZE), ...filters, ...(pageToken ? ["--page-token", pageToken] : [])]);
      const root = objectOf(raw);
      const data = objectOf(root.data);
      const records = collectRecords(raw);
      let seen = 0;
      for (const record of records) {
        seen += 1;
        const remote = recordOf(record);
        if (remote && !out.some((item) => item.remoteId === remote.remoteId)) out.push(remote);
      }
      if (seen === 0) break;
      const next = textOf(root.page_token) ?? textOf(root.next_page_token) ?? textOf(data.page_token) ?? textOf(data.next_page_token) ?? null;
      const more = root.has_more === true || data.has_more === true;
      if (!more || !next) break;
      pageToken = next;
    }
    if (out.length === 0) warnings.push("腾讯会议在这段时间里没有返回录制");
    return out;
  };

  return {
    provider: "tencent-meeting",
    async status(): Promise<FaMeetingStatusResult> {
      if (!config) return { ok: false, reason: "腾讯会议的命令行没有配置" };
      try {
        return (await deps.authorized()) ? { ok: true } : { ok: false, reason: "腾讯会议账号没有登录" };
      } catch (error) {
        return { ok: false, reason: tmeetFailure(error).message };
      }
    },
    async list(window): Promise<FaMeetingListResult> {
      const warnings: string[] = [];
      try {
        const items = await search(["--start", window.from.toISOString(), "--end", window.to.toISOString()], warnings);
        return { items, warnings };
      } catch (error) {
        throw tmeetFailure(error);
      }
    },
    async read(remote): Promise<FaMeetingContent> {
      // 腾讯会议按天限次：先花 1 次 record search 换一个 record_file_id，内容
      // 读全了再返回；任何一路都读不到时抛错，记录落成“没有转写”等下一次
      // 定时重读，不会因为失败而反复花 search 的额度。
      if (!remote.remoteId) throw new FaMeetingRemoteError(`腾讯会议里还没有这场会的录制：${remote.title}`);
      const id = remote.remoteId;
      const results = await Promise.all(ACTIONS.map((action) => run(["record", "content", "--action", action, "--record-file-id", id])
        .then((value) => ({ action, value, error: null as FaMeetingProviderError | null }), (error: unknown) => ({ action, value: null, error: tmeetFailure(error) }))));
      const failed = results.filter((result) => result.error !== null);
      // 四样都没取到，是登录或命令行的问题；有的没取到只是这项没开，不算错。
      if (failed.length === results.length) throw failed[0]!.error!;
      const valueOf = (action: (typeof ACTIONS)[number]): unknown => results.find((result) => result.action === action && !result.error)?.value ?? null;

      const paragraphsRaw = valueOf("paragraphs");
      const root = objectOf(paragraphsRaw);
      const paragraphs = Array.isArray(root.paragraphs) ? root.paragraphs.map(objectOf)
        : Array.isArray(root.data) ? (root.data as unknown[]).map(objectOf)
          : collectRecords(paragraphsRaw);
      const segments: FaMeetingSegment[] = [];
      const participants = [...remote.participants];
      paragraphs.forEach((paragraph, index) => {
        const content = textOf(paragraph.content) ?? textOf(paragraph.text) ?? textOf(paragraph.paragraph);
        if (!content) return;
        const speaker = textOf(paragraph.speaker) ?? textOf(paragraph.speaker_name) ?? textOf(paragraph.username) ?? textOf(paragraph.user_name) ?? "发言人";
        segments.push({ i: index + 1, at: offsetOf(paragraph.start_time ?? paragraph.startTime ?? paragraph.begin_time, remote), speaker, text: content });
        if (speaker !== "发言人" && !participants.includes(speaker)) participants.push(speaker);
      });
      if (segments.length === 0) {
        const transcript = valueOf("transcript");
        const flat = objectOf(transcript);
        const text = textOf(flat.transcript) ?? textOf(flat.content) ?? textOf(flat.text) ?? textOf(objectOf(flat.data).content) ?? null;
        if (text) segments.push(...parseTranscriptText(text).segments);
      }
      const minutes = renderMinutes(valueOf("minutes"));
      // 平台的待办是一行一条，后面带着“@谁 · 截止几号”：这里只要事情本身。
      const todos = (renderTodos(valueOf("todos")) ?? "").split("\n")
        .map((line) => line.replace(/^-\s*\[[ x]\]\s*/u, "").replace(/（(?:@[^（）]*|截止 [^（）]*)(?: · 截止 [^（）]*)?）$/u, "").trim())
        .filter(Boolean);
      return { segments, platformMinutes: minutes.body, platformTodos: todos, participants, url: remote.remoteUrl };
    },
    ...(deps.resolveMeeting
      ? {
          async resolveMeeting(meetingId: string): Promise<FaMeetingRemote | null> {
            try {
              return await deps.resolveMeeting!(meetingId);
            } catch (error) {
              throw tmeetFailure(error);
            }
          },
        }
      : {}),
    async resolve(text): Promise<FaMeetingRemote[]> {
      const code = /^\d{9,12}$/u.exec(text.trim())?.[0];
      if (!code) return [];
      const warnings: string[] = [];
      const until = new Date();
      const since = new Date(until.getTime() - 400 * 86_400_000);
      try {
        return await search(["--meeting-code", code, "--start", since.toISOString(), "--end", until.toISOString()], warnings);
      } catch (error) {
        throw tmeetFailure(error);
      }
    },
  };
}

/** 分段发言里的时间：离会议开始多少秒。给的是时间戳就减去会议开始时间。 */
function offsetOf(value: unknown, remote: FaMeetingRemote): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    const text = asText(value);
    if (!text) return 0;
    const parsed = tmeetTimeToIso(text);
    if (parsed && remote.startTime) return Math.max(0, Math.round((new Date(parsed).getTime() - remote.startTime.getTime()) / 1000));
    return Number(text) || 0;
  }
  if (value >= EPOCH_MIN && remote.startTime) return Math.max(0, Math.round((value * (value >= EPOCH_MIN * 10 ? 1 : 1000) - remote.startTime.getTime()) / 1000));
  return Math.round(value);
}
