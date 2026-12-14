/**
 * 项目概览的自动总结：后台的 fa-summary Agent 按项目现在的资料写一段，不靠用户先聊天。
 *
 * 什么时候写：网关启动时给没有总结、或资料已经变过的项目补一次，之后每 10 分钟再看一次；
 * 界面打开没写过总结的项目时也按一下同一个调度器。同一项目两次成功之间隔 1 小时，失败隔 10 分钟，
 * 和 Room 的概览再生调度一个做法。
 *
 * note：用户还没找助手做过事、也没有总结的时候，概览页上写一句说明。项目有了第一条助手成果以后不再写。
 * 项目没有资料可读（只有名字）时不写总结：空转没有意义。
 */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faExtDealSummaries } from "../../infrastructure/database/schema.js";
import { actorOrNullOf } from "../fa-data/actor.js";
import type { FaDataService } from "../fa-data/service.js";
import type { FaResourceName } from "../fa-data/resources.js";
import type { FaRow } from "../fa-data/rows.js";
import { invokeAgent } from "../agent/invoke.js";
import { BUILTIN_AGENT_IDS, type AgentResolver } from "../agent/resolver.js";
import { dateInTimezone, zonedTimeToUtc } from "../diary/utils.js";

export interface FaSummarySchedulerLogger {
  info(bindings: Record<string, unknown>, message: string): void;
  warn(bindings: Record<string, unknown>, message: string): void;
}

export interface FaSummaryText {
  overview: string;
  status: string;
  nextSteps: string[];
}

/** 写入待办时带上的一句话：谁建的、建的是哪一条下一步。动态页显示它，用户一眼看出哪来的。 */
const TODO_SOURCE_PREFIX = "按项目概览的下一步自动建成";
const TODO_SOURCE_SEPARATOR = "：";
/** 自动建的待办再过几天到期：三天后下午两点（和界面上手动建时的默认一致）。 */
const TODO_DUE_DAYS = 3;
const TODO_DUE_TIME = "14:00";

/**
 * 自动建的待办是不是这一条：按写入时写进说明的那句话认。
 * 云端拉下来的同一条也带着这句话（说明列照推照收），所以拉下来以后照样认得出来。
 * 同步模块按同一句话判断“云端还没有这种待办”，改这里要一起改 fa-sync/sync.ts 的 AUTO_TODO_PREFIX。
 */
export function isAutoTodo(row: FaRow): boolean {
  return String(row.description ?? "").startsWith(`${TODO_SOURCE_PREFIX}${TODO_SOURCE_SEPARATOR}`);
}

/** 总结行里这一轮建的待办清单（step_todo_history）：坏了或者没有都给空。 */
function historyOf(row: { stepTodoHistory?: unknown } | null | undefined): Array<{ id: string; step: string; createdAt: string }> {
  const value = row?.stepTodoHistory;
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const entry = item as { id?: unknown; step?: unknown; createdAt?: unknown } | null;
    if (!entry || typeof entry.id !== "string" || typeof entry.step !== "string") return [];
    return [{ id: entry.id, step: entry.step, createdAt: typeof entry.createdAt === "string" ? entry.createdAt : "" }];
  });
}

/** 这一轮的步骤对上的一批待办，并回历史里：已有的认回原来的建的时间，新的记现在。 */
function mergeHistory(
  history: ReadonlyArray<{ id: string; step: string; createdAt: string }>,
  links: ReadonlyArray<{ id: string; step: string } | null>,
  now: string,
): Array<{ id: string; step: string; createdAt: string }> {
  const known = new Map(history.map((entry) => [entry.id, entry]));
  for (const link of links) {
    if (!link) continue;
    const entry = known.get(link.id);
    if (entry) known.set(link.id, { ...entry, step: link.step });
    else known.set(link.id, { id: link.id, step: link.step, createdAt: now });
  }
  return [...known.values()];
}

/** 上一轮建的待办在提示词里最多列几条：待办多了也不必全列。 */
const CONTEXT_TODO_LIMIT = 12;
/** 提示词里的历史段只讲最近这阵建的：更早的用户早就不看了。 */
const CONTEXT_TODO_DAYS = 30;

/**
 * 提示词里的一段：上一轮建的待办现在怎么样了。助手写新一轮时看这些待办的去向，
 * 没做完的不要重复写进下一步，做完、撤掉、情况变了的按现在写。
 * 没建过、或者都过期太久时给空串，提示词里不留一段空话。
 */
function previousContext(
  service: FaDataService,
  previous: { stepTodoHistory?: unknown } | null | undefined,
  now: Date,
  timezone: string,
): string {
  const history = historyOf(previous);
  if (history.length === 0) return "";
  const todos = new Map(service.list("deal_todos", {}).items.map((row) => [String(row.id), row]));
  const day = (iso: unknown): string => {
    const text = String(iso ?? "");
    if (!text) return "";
    const at = new Date(text);
    return Number.isNaN(at.getTime()) ? "" : dateInTimezone(at, timezone);
  };
  const today = dateInTimezone(now, timezone);
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  const recent = [...history]
    .filter((entry) => {
      const createdAt = Date.parse(entry.createdAt);
      return Number.isNaN(createdAt) || todayMs - createdAt <= CONTEXT_TODO_DAYS * 86_400_000;
    })
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, CONTEXT_TODO_LIMIT);
  if (recent.length === 0) return "";
  const lines = recent.map((entry) => {
    const todo = todos.get(entry.id);
    const due = todo ? day(todo.deadline) : "";
    const state = !todo ? "已删掉（用户撤回）" : todo.completed
      ? `已完成${todo.completed_at ? `（${day(todo.completed_at)}）` : ""}`
      : `未完成（截止 ${due || "未定"}${due && due < today ? "，已超期" : ""}）`;
    return `- ${entry.step} —— ${state}`;
  });
  return [
    "【助手按上一轮的下一步建好的待办】",
    ...lines,
    "还没做完的不要再写进 nextSteps（待办列表里已经有了）；做完的、撤掉的、情况变了的，按现在的事实写下一步。",
  ].join("\n");
}

export interface FaSummaryView extends FaSummaryText {
  /**
   * 旧字段：每条下一步对应的待办编号。概览卡上已经不再画下一步（2026-12-14 起，助手建好待办就够了），
   * 这里留空，等确认没有别的读者再删。
   */
  stepTodos: Array<{ id: string; title: string } | null>;
  /** 一句说明：没写过总结、也没有助手成果时给用户看。 */
  note: string;
  generatedAt: string | null;
  /** 写总结时读进去的资料和现在的不一样：还在等下一次重写。 */
  stale: boolean;
  /**
   * 有下一步还没有建成待办的记录（这一步上线以前写下的总结、或者写的时候没建成）。
   * 读接口见到它顺带补建一次，不花模型调用。
   */
  todoMissing: boolean;
  /** 概览卡上的一句话：补建待办、或者待办刚有变动时给用户看一眼。平时是空串。 */
  notice: string;
}

/** 没有总结、也没有助手成果时给用户看的一句说明。 */
export const FA_SUMMARY_NOTE = "还没找助手做过事。助手会自动按项目资料写一段概览，也可以直接到对话里让助手总结、起草或整理。";

function text(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function textArray(value: unknown, maxItems: number, maxLength: number): string[] {
  return Array.isArray(value)
    ? value.flatMap((item) => {
        const normalized = text(item, maxLength);
        return normalized ? [normalized] : [];
      }).slice(0, maxItems)
    : [];
}

/** 解析模型的输出：只要一个 JSON 对象，外面套了代码围栏也不要紧。 */
export function parseFaSummary(content: string): FaSummaryText {
  const normalized = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const start = normalized.indexOf("{");
  const end = normalized.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("fa_summary_invalid_output");
  const value = JSON.parse(normalized.slice(start, end + 1)) as unknown;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("fa_summary_invalid_output");
  const record = value as Record<string, unknown>;
  return {
    overview: text(record.overview, 600),
    status: text(record.status, 600),
    nextSteps: textArray(record.nextSteps, 5, 200),
  };
}

export interface FaSummarySources {
  /** 资料的内容指纹：变了就该重写。 */
  fingerprint: string;
  /** 给模型看的纯文字。 */
  content: string;
  /** 有没有可写的东西：只有名字的项目不算。 */
  hasMaterial: boolean;
}

function section(title: string, lines: string[]): string {
  return lines.length ? `【${title}】\n${lines.join("\n")}` : "";
}

export class FaSummarySourcesReader {
  constructor(
    private readonly service: FaDataService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  of(deal: FaRow): FaSummarySources {
    const dealId = String(deal.id);
    const list = (resource: FaResourceName, filter: Record<string, unknown> = {}): FaRow[] =>
      this.service.list(resource, { deal_id: dealId, ...filter }).items;
    const tracklog = list("deal_tracklog");
    const progress = list("deal_progress");
    const todos = list("deal_todos");
    const events = list("calendar_events");
    const documents = list("deal_documents");
    const closings = list("deal_closings");
    const report = list("deal_call_reports")[0] ?? null;
    const now = this.now();
    const nowMs = now.getTime();
    const todayMs = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`);

    const openTodos = todos.filter((row) => !row.completed);
    const upcoming = events
      .filter((row) => Date.parse(String(row.start_time)) >= nowMs)
      .sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)))
      .slice(0, 5);
    const firmNames = new Map<string, string>();
    const firmName = (id: unknown): string => {
      if (typeof id !== "string" || !id) return "";
      const known = firmNames.get(id);
      if (known) return known;
      const name = String(this.service.list("investment_firms", { id }).items[0]?.org_name ?? id);
      firmNames.set(id, name);
      return name;
    };

    const content = [
      section("项目", [
        `名字：${String(deal.short_name ?? "")}`,
        deal.company_full_name ? `公司全称：${String(deal.company_full_name)}` : "",
        deal.founder ? `创始人：${String(deal.founder)}` : "",
        Array.isArray(deal.track) && deal.track.length ? `赛道：${(deal.track as string[]).join("、")}` : "",
        `状态：${String(deal.status ?? "")}`,
        deal.funding_round ? `轮次：${String(deal.funding_round)}` : "",
        deal.funding_amount ? `拟融资：${String(deal.funding_amount)}` : "",
        deal.highlights ? `简介：${String(deal.highlights)}` : "",
        deal.investment_logic ? `投资逻辑：${String(deal.investment_logic)}` : "",
      ].filter(Boolean)),
      section("工作项进度", progress.map((row) => {
        const state = row.ended ? "已完成" : row.not_applicable ? "不适用" : row.redo_at ? "要重做" : row.started ? "进行中" : "未开始";
        return `${String(row.phase)}：${state}${row.redo_reason ? `（${String(row.redo_reason)}）` : ""}`;
      })),
      section("对接过的机构", tracklog.map((row) => {
        const feedback = (typeof row.investor_feedback === "string" ? row.investor_feedback : "").trim().split("\n").filter(Boolean).pop() ?? "";
        const ticks = [row.teaser_sent ? "已发 Teaser" : "", row.bp_sent ? "已发 BP" : "", row.ts_issued ? "拿到 TS" : ""].filter(Boolean).join("、");
        return `${firmName(row.firm_id)}：${String(row.follow_status)}${ticks ? ` · ${ticks}` : ""}${feedback ? ` · 最近的反馈：${feedback}` : ""}${row.owed ? ` · 还欠：${String(row.owed)}` : ""}`;
      })),
      section("待办", openTodos.map((row) => {
        const due = String(row.deadline ?? "").slice(0, 10);
        const late = due ? Math.round((todayMs - Date.parse(`${due}T00:00:00Z`)) / 86_400_000) : 0;
        return `${String(row.title)}${due ? `（${late > 0 ? `超期 ${String(late)} 天` : `截止 ${due}`}）` : ""}`;
      })),
      section("近期的会", upcoming.map((row) => {
        const firm = firmName(row.firm_id);
        return `${String(row.start_time).slice(0, 10)} ${String(row.meeting_name || row.meeting_type || "会议")}${firm ? ` · ${firm}` : ""}`;
      })),
      section("资料", documents.map((row) => `${String(row.file_name)}（${String(row.doc_type)}）`)),
      section("交割", closings.map((row) => `${firmName(row.firm_id)}：${String(row.investment_amount ?? 0)}`)),
      report?.meeting_notes ? section("立项评估的纪要", [String(report.meeting_notes).replace(/<[^>]+>/gu, " ").slice(0, 600)]) : "",
    ].filter(Boolean).join("\n\n");

    // 建好项目那一行时，规则会自动铺一份未开始的工作项表：那不算资料。其余几种记录才算。
    const materialCount = tracklog.length + openTodos.length + events.length + documents.length + closings.length + (report ? 1 : 0);
    return {
      fingerprint: createHash("sha1").update(content).digest("hex"),
      content: content || `名字：${String(deal.short_name ?? "")}\n状态：${String(deal.status ?? "")}`,
      hasMaterial: materialCount > 0,
    };
  }
}

export class FaSummaryService {
  private readonly reader: FaSummarySourcesReader;

  constructor(
    private readonly db: GatewayDatabase,
    private readonly service: FaDataService,
    private readonly now: () => Date = () => new Date(),
    /** 算“几天后到期”用的时区：后台调度不经过界面，装配点给整机时区。 */
    private readonly timezone = "Asia/Shanghai",
  ) {
    this.reader = new FaSummarySourcesReader(service, now);
  }

  private dealOfRoom(roomId: string): FaRow | null {
    return this.service.list("deals", { room_id: roomId }).items[0] ?? null;
  }

  private rowOf(dealId: string) {
    return this.db.select().from(faExtDealSummaries).where(eq(faExtDealSummaries.dealId, dealId)).get();
  }

  /**
   * 这一条下一步的待办记录：编号、建的时候那句话。
   * 只看编号在不在待办表里：勾掉了也算建过、删了也算见过了，两种都不再建，免得用户处理过的待办又回来。
   */
  private linkOf(linkedIds: readonly (string | null)[], linkedSteps: readonly (string | null)[], index: number): { id: string; step: string } | null {
    const id = linkedIds[index];
    if (!id) return null;
    return { id, step: linkedSteps[index] ?? "" };
  }

  /** 概览页读的那一份。没写过时给一份空总结：note 里有说明，stale 为真（正在等你打开后补写）。 */
  get(roomId: string): { summary: FaSummaryView | null } {
    const deal = this.dealOfRoom(roomId);
    if (!deal) return { summary: null };
    const dealId = String(deal.id);
    const row = this.rowOf(dealId);
    const sources = this.reader.of(deal);
    if (!row) {
      const hasInsight = this.service.list("deal_insights", { deal_id: dealId }).items.length > 0;
      return { summary: { overview: "", status: "", nextSteps: [], stepTodos: [], note: hasInsight ? "" : FA_SUMMARY_NOTE, generatedAt: null, stale: true, todoMissing: false, notice: "" } };
    }
    const nextSteps = Array.isArray(row.nextSteps) ? row.nextSteps : [];
    const linkedIds = Array.isArray(row.stepTodos) ? row.stepTodos : [];
    const linkedSteps = Array.isArray(row.stepTodoSteps) ? row.stepTodoSteps : [];
    const todos = new Map(this.service.list("deal_todos", { deal_id: dealId }).items.map((item) => [String(item.id), item]));
    const todoOf = (index: number): { id: string; title: string } | null => {
      const link = this.linkOf(linkedIds, linkedSteps, index);
      const todo = link ? todos.get(link.id) : undefined;
      if (todo) return todo.completed ? null : { id: String(todo.id), title: String(todo.title) };
      // 记着的编号不在（同步跳过时记了 null）：这一步要是还没算处理过，按原话找同一条。
      const step = (nextSteps[index] ?? "").trim();
      if (!link && !step) return null;
      if (link && link.step === step) return null;
      const same = step ? [...todos.values()].find((row) => !row.completed && String(row.title).trim() === step) : undefined;
      return same ? { id: String(same.id), title: String(same.title) } : null;
    };
    const stepTodos = nextSteps.map((_, index) => todoOf(index));
    // 有下一步、这一条却没有记录（老总结、或者写的时候没建成）：读的人提示一下，下次扫描会补。
    const todoMissing = nextSteps.some((step, index) => Boolean(step.trim()) && !linkedIds[index]);
    // 建过的自动待办还在不在：删掉、勾掉了说明用户处理过，新一轮概览该改写；读接口顺带按原话补回、或者重新写一次。
    const mismatchedStepTodos = stepTodos.some((todo, index) => Boolean(nextSteps[index]?.trim()) && !todo && Boolean(linkedIds[index]));
    return {
      summary: {
        overview: row.overview,
        status: row.status,
        nextSteps,
        stepTodos,
        note: row.note ?? "",
        generatedAt: row.generatedAt.toISOString(),
        stale: row.sourceFingerprint !== sources.fingerprint,
        todoMissing,
        // 空处说一句“马上建”，不用等整段重写：还有步骤没建成，或者有自动待办刚被删掉（见 advanceStepTodos）。
        notice: todoMissing ? "已按这份概览补建待办。" : mismatchedStepTodos ? "待办有变动，正在按这份概览补。" : "",
      },
    };
  }

  /** 要补写总结的项目：没写过，或资料已经变过；只有名字、没有资料的不算。 */
  pendingDeals(): string[] {
    return this.service.list("deals", {}).items.flatMap((deal) => {
      const row = this.rowOf(String(deal.id));
      const sources = this.reader.of(deal);
      if (!sources.hasMaterial) return [];
      if (row && row.sourceFingerprint === sources.fingerprint) return [];
      return [String(deal.id)];
    });
  }

  /**
   * 把下一步里还没建的建成待办。写完总结、以及读到老总结时都走这里，用户不用再点。
   * 一条一条核：
   * - 这一句话和记着的原话一样：记着原编号（勾掉、删掉都算处理过，不再建）；
   * - 待办表里已经有一条没勾掉的同一句话：认它，不建重；
   * - 这一步换了说法、原待办还是自动建的那一条：把标题换成新的说法，不另建；
   * - 其余才建一条。
   * 返回每条下一步的记录（编号、原话；空格子记 null），写回总结行给下次核对用。
   */
  private ensureStepTodos(dealId: string, steps: readonly string[], linkedIds: readonly (string | null)[], linkedSteps: readonly (string | null)[]): Array<{ id: string; step: string } | null> {
    const todos = this.service.list("deal_todos", { deal_id: dealId }).items;
    const byTitle = new Map(
      // 自动待办不按标题认：它的标题可能已经跟着改过的下一步换过（说明里还是原话），按标题认回旧的那一条会把它再改一遍。
      todos.filter((row) => !row.completed && !isAutoTodo(row)).map((row) => [String(row.title).trim(), String(row.id)]),
    );
    // 自动待办按说明里的原话认：记着的编号没了（同步跳过时记下 null）时，靠它把同一条认回来。
    const autoByStep = new Map<string, string[]>();
    for (const row of todos) {
      if (row.completed || !isAutoTodo(row)) continue;
      const step = String(row.description ?? "").slice(TODO_SOURCE_PREFIX.length + TODO_SOURCE_SEPARATOR.length).trim();
      autoByStep.set(step, [...(autoByStep.get(step) ?? []), String(row.id)]);
    }
    const usedIds = new Set<string>();
    // 这一轮里同一句话已经对上的待办：两条下一步说同一句时，两条都指向同一条，不多建。
    const claimed = new Map<string, string>();
    const last = this.localDueDay(TODO_DUE_DAYS);
    const deadline = zonedTimeToUtc(last, TODO_DUE_TIME, this.timezone).toISOString();
    const assignee = actorOrNullOf(this.db)?.personId ?? null;
    return steps.map((step, index) => {
      const title = step.trim();
      if (!title) return null;
      const already = claimed.get(title);
      if (already) return { id: already, step: title };
      const settle = (id: string): { id: string; step: string } => {
        claimed.set(title, id);
        usedIds.add(id);
        return { id, step: title };
      };
      const linkedId = linkedIds[index] ?? null;
      const knownStep = (linkedSteps[index] ?? "").trim();
      // 和记着的原话一样：原编号留着。待办勾掉、删掉都算处理过，不再建——用户删的待办不自动建回来。
      // 被删掉的那一条，如果用户又自己建了同一句话的待办，认新的那一条。
      if (linkedId && knownStep === title) {
        // 待办还在、没勾掉、也没被前面的步骤认领（两条下一步一句话时只算一条）：就是它。
        const linked = todos.find((row) => String(row.id) === linkedId);
        if (linked && !linked.completed && !usedIds.has(linkedId)) return settle(linkedId);
        // 被删掉、勾掉，或者记着的那条已经被前面的步骤认领：同一句话还有没勾掉、没人认领的一条就认它。
        // 先认人自己建的（标题就是这句话），再认同一句原始下一步自动建的那一条。
        const sameId = byTitle.get(title) ?? autoByStep.get(knownStep)?.find((candidate) => !usedIds.has(candidate));
        if (!linked && sameId && !usedIds.has(sameId)) return settle(sameId);
        return { id: linkedId, step: title };
      }
      // 这一句话已经有一条没勾掉的待办（自己建过、早先的步骤换了说法）：认它，不再多建一条。
      // 前面的步骤已经用过的待办不算（两条下一步说了同一句）。
      const existing = byTitle.get(title);
      const free = existing && !usedIds.has(existing) ? existing : undefined;
      if (free) return settle(free);
      // 记着的编号没了（同步跳过时记下 null）、原话还在：同一句原始下一步自动建的那一条认回来。
      const recovered = linkedId ? undefined : autoByStep.get(knownStep || title)?.find((candidate) => !usedIds.has(candidate));
      if (recovered) return settle(recovered);
      if (linkedId) {
        // 这一步换了说法，原待办还是自动建的那一条（标题没被人改过）：把标题换成新的说法，不另建。
        // 标题已经是这句话（换过的说法又换回来）：也认它。
        const linkedTodo = todos.find((row) => String(row.id) === linkedId);
        if (linkedTodo && !linkedTodo.completed && !usedIds.has(linkedId) && (String(linkedTodo.title).trim() === knownStep || String(linkedTodo.title).trim() === title)) {
          if (String(linkedTodo.title).trim() !== title) {
            this.service.update("deal_todos", linkedId, { title }, { source: "agent", evidence: { summary: "next_steps", step: title } });
          }
          return settle(linkedId);
        }
      }
      const created = this.service.create("deal_todos", {
        deal_id: dealId,
        title,
        description: `${TODO_SOURCE_PREFIX}${TODO_SOURCE_SEPARATOR}${title}`,
        deadline,
        assignees: assignee ? [assignee] : [],
      }, { source: "agent", evidence: { summary: "next_steps", step: title } });
      return settle(String(created.id));
    });
  }

  private writeStepTodos(dealId: string, links: ReadonlyArray<{ id: string; step: string } | null>, history: ReadonlyArray<{ id: string; step: string; createdAt: string }>): void {
    this.db.update(faExtDealSummaries)
      .set({ stepTodos: links.map((link) => link?.id ?? null), stepTodoSteps: links.map((link) => link?.step ?? null), stepTodoHistory: [...history] })
      .where(eq(faExtDealSummaries.dealId, dealId))
      .run();
  }

  /** 读到老总结（有下一步、没有记录）时补建：只走核对和建待办，不花模型调用。 */
  repairStepTodos(roomId: string): void {
    const deal = this.dealOfRoom(roomId);
    if (!deal) return;
    const dealId = String(deal.id);
    const row = this.rowOf(dealId);
    if (!row) return;
    const steps = Array.isArray(row.nextSteps) ? row.nextSteps : [];
    const linkedIds = Array.isArray(row.stepTodos) ? row.stepTodos : [];
    const linkedSteps = Array.isArray(row.stepTodoSteps) ? row.stepTodoSteps : [];
    try {
      // 已经建过、还在的待办不再记进历史：这一列只在写完总结、建好待办时重写，修复不该把当时的时间冲掉。
      this.writeStepTodos(dealId, this.ensureStepTodos(dealId, steps, linkedIds, linkedSteps), historyOf(row));
    } catch (error) {
      console.warn("[fa-summary] step todo repair failed:", error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * 读接口顺带推一步（不花模型调用）：有下一步没建成待办的补建；建过的自动待办被删掉、勾掉了，
   * 说明用户处理过，重写一次概览（概览卡上不画下一步，写新一轮的提示词会看到这些待办的去向）。
   */
  advanceStepTodos(roomId: string, kick?: (dealId: string) => void): void {
    const deal = this.dealOfRoom(roomId);
    if (!deal) return;
    const dealId = String(deal.id);
    const row = this.rowOf(dealId);
    if (!row) return;
    const steps = Array.isArray(row.nextSteps) ? row.nextSteps : [];
    const linkedIds = Array.isArray(row.stepTodos) ? row.stepTodos : [];
    if (steps.some((step, index) => Boolean(step.trim()) && !linkedIds[index])) {
      this.repairStepTodos(roomId);
      // 补建会把待办的资料改一遍：资料指纹变了，下一轮扫描自然会重写，这里不用再排。
      return;
    }
    const todos = new Map(this.service.list("deal_todos", { deal_id: dealId }).items.map((item) => [String(item.id), item]));
    const gone = steps.some((step, index) => {
      if (!step.trim() || !linkedIds[index]) return false;
      const todo = todos.get(String(linkedIds[index]));
      return !todo || Boolean(todo.completed);
    });
    if (gone) {
      this.forceRewrite(dealId);
      kick?.(dealId);
    }
  }

  /** 把这一行标成过时：下一轮扫描会重写（调用方的冷却和闸门照旧）。 */
  private forceRewrite(dealId: string): void {
    this.db.update(faExtDealSummaries).set({ sourceFingerprint: "" }).where(eq(faExtDealSummaries.dealId, dealId)).run();
  }

  /** 从今天往后再数几天的日期，按整机时区算。 */
  private localDueDay(days: number): string {
    const today = dateInTimezone(this.now(), this.timezone);
    const date = new Date(`${today}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  /** 按项目现在的资料写一次，然后把还没建的下一步建成待办。没配模型时由调用方先拦住，这里不兜底。 */
  async regenerate(dealId: string, resolver: AgentResolver): Promise<void> {
    const deal = this.service.get("deals", dealId);
    const sources = this.reader.of(deal);
    const hasInsight = this.service.list("deal_insights", { deal_id: dealId }).items.length > 0;
    const previous = this.rowOf(dealId);
    const prompt = [
      '按下面的项目资料，写项目概览。只输出 JSON：{"overview":"…","status":"…","nextSteps":["…"]}。',
      '概览写“项目是什么、现在到哪一步”，不超过两段；nextSteps 写接下来要做的事，最多五条，每条一句话。',
      '助手已经按上一轮的下一步建了待办，这些待办也会作为上下文给你。还没处理完的不要再写进 nextSteps；已经完成、撤掉、或者情况变了的，按现在的事实写。',
      '',
      sources.content,
      previousContext(this.service, previous, this.now(), this.timezone),
    ].filter((part) => part !== "").join("\n\n");
    const content = await invokeAgent(resolver, BUILTIN_AGENT_IDS.faSummary, prompt, {
      pageLabel: "FA project summary internal workflow",
      timeoutMs: 90_000,
    });
    const parsed = parseFaSummary(content);
    const now = this.now();
    const values = {
      dealId,
      overview: parsed.overview,
      status: parsed.status,
      nextSteps: parsed.nextSteps,
      stepTodos: [] as Array<string | null>,
      stepTodoSteps: [] as Array<string | null>,
      stepTodoHistory: historyOf(previous),
      note: hasInsight ? null : FA_SUMMARY_NOTE,
      sourceFingerprint: sources.fingerprint,
      generatedAt: now,
    };
    // 上一轮记着的待办编进这一轮：记着的编号和原话照搬（勾掉、删掉的也搬），同一句话认回原来那一条，不重头建。
    const carriedIds = previous && Array.isArray(previous.stepTodos) ? previous.stepTodos : [];
    const carriedSteps = previous && Array.isArray(previous.stepTodoSteps) ? previous.stepTodoSteps : [];
    this.db.insert(faExtDealSummaries).values(values).onConflictDoUpdate({
      target: faExtDealSummaries.dealId,
      set: {
        overview: values.overview,
        status: values.status,
        nextSteps: values.nextSteps,
        stepTodos: values.stepTodos,
        stepTodoSteps: values.stepTodoSteps,
        stepTodoHistory: values.stepTodoHistory,
        note: values.note,
        sourceFingerprint: values.sourceFingerprint,
        generatedAt: values.generatedAt,
      },
    }).run();
    // 先记总结、再建待办：待办建不出来（项目被删、当前用户没建好）不拖累总结。
    // 建完把指纹换成建完以后的资料：待办本身进了资料，不换的话刚写完的总结立刻又算过时、白花一次模型调用。
    try {
      const links = this.ensureStepTodos(dealId, parsed.nextSteps, carriedIds, carriedSteps);
      this.writeStepTodos(dealId, links, mergeHistory(historyOf(previous), links, now.toISOString()));
      this.db.update(faExtDealSummaries)
        .set({ sourceFingerprint: this.reader.of(this.service.get("deals", dealId)).fingerprint })
        .where(eq(faExtDealSummaries.dealId, dealId))
        .run();
    } catch (error) {
      console.warn("[fa-summary] step todos failed:", error instanceof Error ? error.message : String(error));
    }
  }
}

/**
 * 去抖 + 冷却的后台调度（照 Room 的概览再生调度）：同一项目两次成功隔 1 小时，失败隔 10 分钟；
 * 正在写的项目来了新请求就跳过这一轮（下一次扫描或打开会再排）。
 */
export class FaSummaryScheduler {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly inFlight = new Set<string>();
  private readonly lastSuccessAt = new Map<string, number>();
  private readonly lastFailureAt = new Map<string, number>();

  constructor(
    private readonly logger: FaSummarySchedulerLogger,
    private readonly cooldownMs = 3_600_000,
    private readonly failureCooldownMs = 600_000,
    private readonly debounceMs = 2_000,
  ) {}

  /** 按一下：这个项目该重写了（界面打开、定时扫描）。 */
  kick(dealId: string, reason: string): void {
    if (!this.regenerate) return;
    const now = Date.now();
    if (now - (this.lastSuccessAt.get(dealId) ?? 0) < this.cooldownMs) return;
    if (now - (this.lastFailureAt.get(dealId) ?? 0) < this.failureCooldownMs) return;
    const existing = this.timers.get(dealId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.timers.delete(dealId);
      this.fire(dealId, reason);
    }, this.debounceMs);
    timer.unref();
    this.timers.set(dealId, timer);
  }

  /** 调度器要知道怎么真的写：由装配点注入，测试里换成假的。 */
  attach(regenerate: (dealId: string) => Promise<void>): void {
    this.regenerate = regenerate;
  }

  private regenerate: ((dealId: string) => Promise<void>) | null = null;

  private fire(dealId: string, reason: string): void {
    const regenerate = this.regenerate;
    if (!regenerate || this.inFlight.has(dealId)) return;
    this.inFlight.add(dealId);
    void regenerate(dealId)
      .then(() => {
        this.lastSuccessAt.set(dealId, Date.now());
        this.lastFailureAt.delete(dealId);
        this.logger.info({ event: "fa_summary.regenerated", dealId, reason }, "project summary regenerated");
      })
      .catch((error: unknown) => {
        this.lastFailureAt.set(dealId, Date.now());
        this.logger.warn(
          { event: "fa_summary.failed", dealId, reason, error: error instanceof Error ? error.message : String(error) },
          "project summary regeneration failed",
        );
      })
      .finally(() => { this.inFlight.delete(dealId); });
  }

  /** 一次扫描：把要补写的项目各自排上。 */
  sweep(dealIds: readonly string[]): void {
    for (const dealId of dealIds) this.kick(dealId, "sweep");
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}