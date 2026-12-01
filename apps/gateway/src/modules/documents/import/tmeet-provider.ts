import type {
  CanonicalAsset,
  ExternalDocumentListItem,
  ExternalDocumentProvider,
  ExternalDocumentSearchResultItem,
  ExternalDocumentWarning,
} from "@nxcore/agent-contract";
import { objectOf, runTmeetCli, TmeetCliError, textOf, type TmeetCliConfig } from "../agent-export/tmeet-cli.js";
import { ImportConnectorError } from "./oo-runner.js";
import { DeltaUnsupportedError, type ExternalDocumentProviderAdapter, type OlderDocumentsResult, type ProviderCommentsResult, type ProviderListResult } from "./providers.js";

/**
 * 腾讯会议（tmeet CLI）导入适配层。一场有云录制的会议 → 一篇 Room 文档：
 * 智能纪要 → 结构化待办 → 参会人 → 全文转写（按段）。只读 record 域命令
 * （record search / record content），上游返回形状随版本变化，全部走防御性
 * 解析；某一类内容缺失（如未开智能纪要）落 warning 不阻断整篇导入。
 */

const LIST_PAGE_SIZE = 30;
const LIST_MAX_PAGES = 400;
/** 一次列举默认看多长。与 CLI 不带时间范围时的默认一致。 */
const LIST_RECENT_DAYS = 30;
/** 单次 record search 的时间窗。CLI 的上限是 730 天，这里留余量。 */
const LIST_OLDER_WINDOW_DAYS = 180;
const CONTENT_TIMEOUT_MS = 120_000;

/** 一段时间窗里的录制，按 record_file_id 去重；分页直到 has_more 为假。 */
async function listWindow(
  runList: (input: { pageToken?: string; pageSize: number; query?: string; start?: string; end?: string }) => Promise<unknown>,
  range: { start: string; end: string },
  signal: AbortSignal | undefined,
): Promise<{ items: ExternalDocumentListItem[]; seen: number; unparsed: number }> {
  const byId = new Map<string, ExternalDocumentListItem>();
  let seen = 0;
  let unparsed = 0;
  let pageToken: string | undefined;
  for (let page = 0; page < LIST_MAX_PAGES; page += 1) {
    signal?.throwIfAborted();
    const result = await runList({ pageSize: LIST_PAGE_SIZE, ...(pageToken ? { pageToken } : {}), ...range });
    let pageSeen = 0;
    for (const record of collectRecords(result)) {
      pageSeen += 1;
      const mapped = mapRecordItem(record);
      if (!mapped) {
        unparsed += 1;
        continue;
      }
      byId.set(mapped.remoteDocumentId, mapped);
    }
    seen += pageSeen;
    if (pageSeen === 0) break;
    const next = pageTokenOf(result);
    if (!hasMoreOf(result) || !next) break;
    pageToken = next;
  }
  return { items: [...byId.values()], seen, unparsed };
}

async function listRecentFrom(
  runList: (input: { pageToken?: string; pageSize: number; query?: string; start?: string; end?: string }) => Promise<unknown>,
  signal: AbortSignal | undefined,
  before?: Date,
): Promise<ProviderListResult> {
  const end = before ?? new Date();
  const start = new Date(end.getTime() - LIST_RECENT_DAYS * 86_400_000);
  const result = await listWindow(runList, { start: start.toISOString(), end: end.toISOString() }, signal);
  const warnings: ExternalDocumentWarning[] = [];
  if (result.unparsed > 0) warnings.push({ code: "list_unparsed_items", message: `${String(result.unparsed)} 条录制记录无法解析，已跳过` });
  if (result.items.length === 0) {
    warnings.push({
      code: "list_empty_scope_hint",
      message: before
        ? `${before.toLocaleDateString("zh-CN")} 之前的 30 天里没有云录制`
        : "腾讯会议数据源只能看到当前账号有权限的云录制；个人版账号通常只有近期的录制，更早的要在腾讯会议客户端或网页版里开启云录制或开通会员后才能出现",
    });
  }
  return { items: result.items, truncated: false, warnings };
}

/** 历史录制：从 cursor 之后往前翻一个窗口。每调一次消耗一次腾讯会议的接口额度。 */
async function listOlder(
  runList: (input: { pageToken?: string; pageSize: number; query?: string; start?: string; end?: string }) => Promise<unknown>,
  before: Date,
  signal: AbortSignal | undefined,
): Promise<OlderDocumentsResult> {
  const end = before;
  const start = new Date(end.getTime() - LIST_OLDER_WINDOW_DAYS * 86_400_000);
  const result = await listWindow(runList, { start: start.toISOString(), end: end.toISOString() }, signal);
  const warnings: ExternalDocumentWarning[] = [];
  if (result.unparsed > 0) warnings.push({ code: "list_unparsed_items", message: `${String(result.unparsed)} 条录制记录无法解析，已跳过` });
  return {
    items: result.items,
    warnings,
    // 一整段都没有录制：再往前翻不值得花额度，让调用方停下。
    exhausted: result.items.length === 0,
    nextCursor: start.toISOString(),
  };
}

export function tmeetErrorToImportConnectorError(error: TmeetCliError): ImportConnectorError {
  switch (error.kind) {
    case "auth_required":
      return new ImportConnectorError("authentication_required", error.detail);
    case "quota":
      // 次数用完不是故障：上层要把它当“账号限制”告诉人，别混进普通读取失败。
      return new ImportConnectorError("quota_exceeded", error.detail);
    case "environment":
      return new ImportConnectorError("connector_unavailable", error.detail);
    case "timeout":
      return new ImportConnectorError("timeout", error.detail);
    case "permission_missing":
      return new ImportConnectorError("connector_error", `腾讯会议权限不足：${error.detail}`);
    default:
      return new ImportConnectorError("connector_error", error.detail);
  }
}

async function runCli(config: TmeetCliConfig, args: string[], timeoutMs = CONTENT_TIMEOUT_MS): Promise<unknown> {
  try {
    const { data } = await runTmeetCli(config, args, { timeoutMs });
    return data;
  } catch (error) {
    if (error instanceof TmeetCliError) throw tmeetErrorToImportConnectorError(error);
    throw error;
  }
}

/** 时间字段多形状：ISO 字符串 / 秒级（10 位）/ 毫秒级（13 位）时间戳 → ISO。 */
export function tmeetTimeToIso(value: unknown): string | null {
  const text = textOf(value);
  if (!text) return null;
  if (/^\d{13}$/.test(text)) return new Date(Number(text)).toISOString();
  if (/^\d{10}$/.test(text)) return new Date(Number(text) * 1000).toISOString();
  if (Number.isNaN(Date.parse(text))) return null;
  return new Date(text).toISOString();
}

/** 从任意包裹层级里找结果数组（record search 返回 record_files / record_file_list / data.* 等多版本形状）。 */
export function collectRecords(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.map(objectOf);
  const root = objectOf(value);
  for (const key of ["record_files", "record_file_list", "records", "items", "list", "data"]) {
    const nested = root[key];
    if (Array.isArray(nested)) return nested.map(objectOf);
    const nestedObject = objectOf(nested);
    for (const innerKey of ["record_files", "record_file_list", "records", "items", "list"]) {
      if (Array.isArray(nestedObject[innerKey])) {
        return (nestedObject[innerKey] as unknown[]).map(objectOf);
      }
    }
  }
  return [];
}

function pageTokenOf(value: unknown): string | null {
  const root = objectOf(value);
  const data = objectOf(root.data);
  return textOf(root.page_token) ?? textOf(root.next_page_token) ?? textOf(data.page_token) ?? textOf(data.next_page_token);
}

function hasMoreOf(value: unknown): boolean {
  const root = objectOf(value);
  const data = objectOf(root.data);
  const flag = root.has_more ?? root.next_page_token ?? data.has_more;
  return flag === true;
}

function recordFileIdOf(record: Record<string, unknown>): string | null {
  return textOf(record.record_file_id)
    ?? textOf(record.recordFileId)
    ?? textOf(record.file_id)
    ?? textOf(record.id);
}

export function mapRecordItem(record: Record<string, unknown>): ExternalDocumentListItem | null {
  const recordFileId = recordFileIdOf(record);
  if (!recordFileId) return null;
  const title = textOf(record.subject)
    ?? textOf(record.title)
    ?? textOf(objectOf(record.meeting_info).subject)
    ?? textOf(objectOf(record.meeting_info).title)
    ?? `未命名会议录制 ${recordFileId.slice(0, 8)}`;
  const ownerName = (() => {
    const creator = objectOf(record.creator);
    return textOf(creator.user_name)
      ?? textOf(creator.username)
      ?? textOf(creator.display_name)
      ?? textOf(record.creator_name)
      ?? textOf(record.owner_name);
  })();
  return {
    provider: "tencent-meeting",
    remoteDocumentId: recordFileId,
    title,
    sourceUrl: textOf(record.url) ?? textOf(record.share_url) ?? textOf(record.play_url) ?? null,
    updatedAt: tmeetTimeToIso(record.create_time) ?? tmeetTimeToIso(record.created_at) ?? tmeetTimeToIso(record.start_time),
    ownerName,
    origin: "record",
    // 副标题位留空：用户认会议主题不认会议号；在抽屉宽度下多一行小字只增噪音。
    wikiSpaceName: null,
    imported: false,
  };
}

// ── 内容拼装 ───────────────────────────────────────────────────────────────

/** 智能纪要：多形状（summary/title/paragraphs/markdown/content/plain）。 */
export function renderMinutes(data: unknown): { title: string | null; body: string | null } {
  const root = objectOf(data);
  const minutes = objectOf(root.minutes ?? root.smart_minutes ?? root.data ?? root);
  const title = textOf(minutes.title) ?? textOf(minutes.subject) ?? textOf(root.title);
  const markdown = textOf(minutes.markdown)
    ?? textOf(minutes.content)
    ?? textOf(minutes.text)
    ?? textOf(minutes.summary)
    ?? textOf(root.markdown)
    ?? textOf(root.content);
  if (markdown) return { title, body: markdown.trim() };
  const paragraphs = Array.isArray(minutes.paragraphs) ? minutes.paragraphs.map(objectOf) : [];
  const summaryLines = paragraphs
    .map((paragraph) => textOf(paragraph.summary) ?? textOf(paragraph.content) ?? textOf(paragraph.text))
    .filter((line): line is string => line !== null);
  if (summaryLines.length > 0) return { title, body: summaryLines.join("\n\n") };
  return { title: null, body: null };
}

/** 结构化待办：多形状（todos[].{content/name/task, assignee/owner, due_time} 或纯字符串）。 */
export function renderTodos(data: unknown): string | null {
  const root = objectOf(data);
  const todos = Array.isArray(root.todos)
    ? root.todos.map(objectOf)
    : Array.isArray(root.todo_list)
      ? (root.todo_list as unknown[]).map(objectOf)
      : Array.isArray(root.todoList)
        ? (root.todoList as unknown[]).map(objectOf)
        : Array.isArray(root.data) && !("todos" in objectOf(root.data))
          ? (root.data as unknown[]).map(objectOf)
          : Array.isArray(objectOf(root.data).todos)
            ? (objectOf(root.data).todos as unknown[]).map(objectOf)
            : [];
  const lines: string[] = [];
  for (const todo of todos) {
    const content = textOf(todo.content) ?? textOf(todo.task) ?? textOf(todo.name) ?? textOf(todo.title) ?? textOf(todo.text);
    if (!content) continue;
    const assignee = textOf(todo.assignee) ?? textOf(todo.assignee_name) ?? textOf(todo.owner) ?? textOf(objectOf(todo.assignee).user_name);
    const due = tmeetTimeToIso(todo.due_time ?? todo.dueTime ?? todo.deadline);
    const meta = [assignee ? `@${assignee}` : null, due ? `截止 ${due.slice(0, 10)}` : null].filter(Boolean).join(" · ");
    lines.push(`- [ ] ${content}${meta ? `（${meta}）` : ""}`);
  }
  return lines.length > 0 ? lines.join("\n") : null;
}

/** 参会人：paragraphs 的去重发言人（含发言数），或 participants 列表。 */
function renderParticipants(paragraphsData: unknown, minutesData: unknown): string | null {
  const root = objectOf(paragraphsData);
  const paragraphs = Array.isArray(root.paragraphs)
    ? root.paragraphs.map(objectOf)
    : Array.isArray(root.data)
      ? (root.data as unknown[]).map(objectOf)
      : collectRecords(root);
  const speakerCounts = new Map<string, number>();
  for (const paragraph of paragraphs) {
    const speaker = textOf(paragraph.speaker) ?? textOf(paragraph.speaker_name) ?? textOf(paragraph.username) ?? textOf(paragraph.user_name);
    if (speaker) speakerCounts.set(speaker, (speakerCounts.get(speaker) ?? 0) + 1);
  }
  const participants = Array.isArray(objectOf(minutesData).participants)
    ? (objectOf(minutesData).participants as unknown[]).map(objectOf)
    : [];
  for (const participant of participants) {
    const name = textOf(participant.user_name) ?? textOf(participant.username) ?? textOf(participant.display_name) ?? textOf(participant.name);
    if (name && !speakerCounts.has(name)) speakerCounts.set(name, 0);
  }
  if (speakerCounts.size === 0) return null;
  return [...speakerCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => `- ${name}${count > 0 ? `（${String(count)} 段发言）` : ""}`)
    .join("\n");
}

/** 全文转写：paragraphs 列表（speaker / start_time / content）或纯文本 transcript。 */
function renderTranscript(paragraphsData: unknown, transcriptData: unknown): string | null {
  const root = objectOf(paragraphsData);
  const paragraphs = Array.isArray(root.paragraphs)
    ? root.paragraphs.map(objectOf)
    : Array.isArray(root.data)
      ? (root.data as unknown[]).map(objectOf)
      : collectRecords(root);
  if (paragraphs.length > 0) {
    const lines: string[] = [];
    for (const paragraph of paragraphs) {
      const speaker = textOf(paragraph.speaker) ?? textOf(paragraph.speaker_name) ?? textOf(paragraph.username) ?? textOf(paragraph.user_name) ?? "发言人";
      const startTime = textOf(paragraph.start_time) ?? textOf(paragraph.startTime) ?? textOf(paragraph.begin_time);
      const content = textOf(paragraph.content) ?? textOf(paragraph.text) ?? textOf(paragraph.paragraph);
      if (!content) continue;
      const time = startTime ? `[${formatClock(startTime)}] ` : "";
      lines.push(`${time}**${speaker}**：${content}`);
    }
    if (lines.length > 0) return lines.join("\n\n");
  }
  const transcript = objectOf(transcriptData);
  const text = textOf(transcript.transcript)
    ?? textOf(transcript.content)
    ?? textOf(transcript.text)
    ?? textOf(objectOf(transcript.data).content);
  return text ? text.trim() : null;
}

/** 秒数 / 毫秒数 / ISO → mm:ss（超过 1 小时 h:mm:ss）。 */
function formatClock(value: string): string {
  if (/^\d+$/.test(value)) {
    const seconds = value.length >= 13 ? Math.floor(Number(value) / 1000) : Number(value);
    if (!Number.isFinite(seconds)) return value;
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    return h > 0 ? `${String(h)}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${String(date.getMinutes()).padStart(2, "0")}:${String(date.getSeconds()).padStart(2, "0")}`;
}

function stripTitleLine(body: string, title: string | null): string {
  if (!title) return body;
  const lines = body.split(/\r?\n/);
  if (lines[0]?.trim().replace(/^#+\s*/, "").replace(/["*]/g, "").trim() === title.trim()) return lines.slice(1).join("\n").trimStart();
  return body;
}

/** 把纪要正文里的 markdown 标题整体降一级（# → ##），避免与文档结构冲突。 */
function demoteHeadings(body: string): string {
  return body.replace(/^(#{1,5})\s+/gm, "$1# ");
}

// ── 适配器 ────────────────────────────────────────────────────────────────

export function createTencentMeetingImportAdapter(
  runContent: (action: "minutes" | "todos" | "paragraphs" | "transcript", recordFileId: string) => Promise<unknown>,
  runList: (input: { pageToken?: string; pageSize: number; query?: string; start?: string; end?: string }) => Promise<unknown>,
): ExternalDocumentProviderAdapter {
  return {
    provider: "tencent-meeting",
    actionRefs: ["tmeet.record.search", "tmeet.record.content.minutes", "tmeet.record.content.todos", "tmeet.record.content.paragraphs", "tmeet.record.content.transcript"],
    async searchDocuments(query) {
      const result = await runList({ query: query.slice(0, 50), pageSize: LIST_PAGE_SIZE });
      const items: ExternalDocumentSearchResultItem[] = [];
      let skipped = 0;
      for (const record of collectRecords(result)) {
        const mapped = mapRecordItem(record);
        if (mapped) {
          items.push({
            provider: "tencent-meeting",
            remoteDocumentId: mapped.remoteDocumentId,
            title: mapped.title,
            sourceUrl: mapped.sourceUrl,
            updatedAt: mapped.updatedAt,
            ownerName: mapped.ownerName,
          });
        } else {
          skipped += 1;
        }
      }
      const warnings: ExternalDocumentWarning[] = [];
      if (skipped > 0) warnings.push({ code: "search_unparsed_items", message: `${String(skipped)} 条录制记录无法解析，已跳过` });
      return { items, warnings };
    },
    async readDocument(remoteDocumentId) {
      const warnings: ExternalDocumentWarning[] = [];
      // 四路并发：任何一路失败落 warning 不阻断（纪要/转写全空才算无可导入内容）。
      const [minutes, todos, paragraphs, transcript] = await Promise.all([
        runContent("minutes", remoteDocumentId).catch((error: unknown) => ({ __error: describeError(error) })),
        runContent("todos", remoteDocumentId).catch((error: unknown) => ({ __error: describeError(error) })),
        runContent("paragraphs", remoteDocumentId).catch((error: unknown) => ({ __error: describeError(error) })),
        runContent("transcript", remoteDocumentId).catch((error: unknown) => ({ __error: describeError(error) })),
      ]);
      const errOf = (value: unknown): string | null => {
        const record = objectOf(value);
        return typeof record.__error === "string" ? record.__error : null;
      };
      const minutesError = errOf(minutes);
      const todosError = errOf(todos);
      const paragraphsError = errOf(paragraphs);
      const transcriptError = errOf(transcript);
      if (minutesError && !/not.*(enable|support|generat|found)|未开启|生成中|不存在/i.test(minutesError)) {
        warnings.push({ code: "minutes_read_failed", message: `智能纪要读取失败：${minutesError}` });
      }
      if (todosError && !/not.*(enable|support|generat|found)|未开启|生成中|不存在/i.test(todosError)) {
        warnings.push({ code: "todos_read_failed", message: `智能待办读取失败：${todosError}` });
      }
      const minutesRendered = minutesError ? { title: null, body: null } : renderMinutes(minutes);
      const todosRendered = todosError ? null : renderTodos(todos);
      const participantsRendered = paragraphsError ? null : renderParticipants(paragraphs, minutesError ? null : minutes);
      const transcriptRendered = paragraphsError && transcriptError ? null : renderTranscript(paragraphsError ? null : paragraphs, transcriptError ? null : transcript);
      if (!minutesRendered.body && !transcriptRendered && !todosRendered) {
        throw new ImportConnectorError(
          "content_empty",
          `腾讯会议录制 ${remoteDocumentId} 无可导入内容：纪要、待办与转写均为空（未开启智能纪要或转写）`,
        );
      }
      if (!minutesRendered.body) warnings.push({ code: "minutes_empty", message: "该录制未生成智能纪要（可能未开启智能化或仍在生成中）" });
      if (!transcriptRendered) warnings.push({ code: "transcript_empty", message: "该录制无可读转写内容" });

      const sections: string[] = [];
      if (minutesRendered.body) {
        sections.push(`## 智能纪要\n\n${demoteHeadings(stripTitleLine(minutesRendered.body, minutesRendered.title))}`);
      }
      if (todosRendered) sections.push(`## 待办事项\n\n${todosRendered}`);
      if (participantsRendered) sections.push(`## 参会人\n\n${participantsRendered}`);
      if (transcriptRendered) sections.push(`## 全文转写\n\n${transcriptRendered}`);
      const bodyMarkdown = sections.join("\n\n");
      return {
        title: minutesRendered.title ?? `腾讯会议录制 ${remoteDocumentId.slice(0, 8)}`,
        bodyMarkdown,
        sourceUrl: null,
        sourceRevision: null,
        sourceUpdatedAt: null,
        assets: [] as CanonicalAsset[],
        warnings,
      };
    },
    async readComments(): Promise<ProviderCommentsResult> {
      return { comments: [], status: "complete", warnings: [] };
    },
    async listAllDocuments(signal) {
      // 默认只查最近 30 天（1 次调用通常够，账号一个月录不到 30 场）。腾讯会议
      // 命令行按天限次（个人版 10 次，顶配 80 次），历史录制走 listOlderDocuments
      // 由用户手动翻，不在每次列举时顺带翻。
      return listRecentFrom(runList, signal);
    },
    async listOlderDocuments(before, signal) {
      return listOlder(runList, before, signal);
    },
    async listModifiedSince() {
      throw new DeltaUnsupportedError("tmeet record search 无增量语义，走全量列举");
    },
  };
}

function describeError(error: unknown): string {
  if (error instanceof ImportConnectorError) return error.detail;
  if (error instanceof TmeetCliError) return error.detail;
  return error instanceof Error ? error.message : String(error);
}

/** 生产装配：绑定 tmeet CLI 执行器；ensureAuth 在每次调用前做授权门禁（与飞书 lark 同模式）。 */
export function createTencentMeetingImportAdapterFromCli(
  config: TmeetCliConfig,
  options: { ensureAuth?: () => Promise<void> } = {},
): ExternalDocumentProviderAdapter {
  const guard = async (): Promise<void> => { await options.ensureAuth?.(); };
  return createTencentMeetingImportAdapter(
    async (action, recordFileId) => {
      await guard();
      return runCli(config, ["record", "content", "--action", action, "--record-file-id", recordFileId]);
    },
    async (input) => {
      await guard();
      return runCli(config, [
        "record", "search",
        "--page-size", String(input.pageSize),
        ...(input.pageToken ? ["--page-token", input.pageToken] : []),
        ...(input.query ? ["--query", input.query] : []),
        ...(input.start ? ["--start", input.start] : []),
        ...(input.end ? ["--end", input.end] : []),
      ]);
    },
  );
}

/** 从列表缓存里找到该 record_file_id 的会议标题（导入正文标题回退用）。 */
export function tmeetRecordTitleFromCache(items: ExternalDocumentListItem[], recordFileId: string): string | null {
  return items.find((item) => item.remoteDocumentId === recordFileId)?.title ?? null;
}

export type { ExternalDocumentProvider };
