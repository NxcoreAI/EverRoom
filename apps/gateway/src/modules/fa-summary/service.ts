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
import type { FaDataService } from "../fa-data/service.js";
import type { FaResourceName } from "../fa-data/resources.js";
import type { FaRow } from "../fa-data/rows.js";
import { invokeAgent } from "../agent/invoke.js";
import { BUILTIN_AGENT_IDS, type AgentResolver } from "../agent/resolver.js";

export interface FaSummarySchedulerLogger {
  info(bindings: Record<string, unknown>, message: string): void;
  warn(bindings: Record<string, unknown>, message: string): void;
}

export interface FaSummaryText {
  overview: string;
  status: string;
  nextSteps: string[];
}

export interface FaSummaryView extends FaSummaryText {
  /** 一句说明：没写过总结、也没有助手成果时给用户看。 */
  note: string;
  generatedAt: string | null;
  /** 写总结时读进去的资料和现在的不一样：还在等下一次重写。 */
  stale: boolean;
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
  ) {
    this.reader = new FaSummarySourcesReader(service, now);
  }

  private dealOfRoom(roomId: string): FaRow | null {
    return this.service.list("deals", { room_id: roomId }).items[0] ?? null;
  }

  private rowOf(dealId: string) {
    return this.db.select().from(faExtDealSummaries).where(eq(faExtDealSummaries.dealId, dealId)).get();
  }

  /** 概览页读的那一份。没写过时给一份空总结：note 里有说明，stale 为真（正在等你打开后补写）。 */
  get(roomId: string): { summary: FaSummaryView | null } {
    const deal = this.dealOfRoom(roomId);
    if (!deal) return { summary: null };
    const row = this.rowOf(String(deal.id));
    const sources = this.reader.of(deal);
    if (!row) {
      const hasInsight = this.service.list("deal_insights", { deal_id: String(deal.id) }).items.length > 0;
      return { summary: { overview: "", status: "", nextSteps: [], note: hasInsight ? "" : FA_SUMMARY_NOTE, generatedAt: null, stale: true } };
    }
    return {
      summary: {
        overview: row.overview,
        status: row.status,
        nextSteps: Array.isArray(row.nextSteps) ? row.nextSteps : [],
        note: row.note ?? "",
        generatedAt: row.generatedAt.toISOString(),
        stale: row.sourceFingerprint !== sources.fingerprint,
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

  /** 按项目现在的资料写一次。没配模型时由调用方先拦住，这里不兜底。 */
  async regenerate(dealId: string, resolver: AgentResolver): Promise<void> {
    const deal = this.service.get("deals", dealId);
    const sources = this.reader.of(deal);
    const hasInsight = this.service.list("deal_insights", { deal_id: dealId }).items.length > 0;
    const prompt = [
      '按下面的项目资料，写项目概览。只输出 JSON：{"overview":"…","status":"…","nextSteps":["…"]}。',
      "",
      sources.content,
    ].join("\n");
    const content = await invokeAgent(resolver, BUILTIN_AGENT_IDS.faSummary, prompt, {
      pageLabel: "FA project summary internal workflow",
      timeoutMs: 90_000,
    });
    const parsed = parseFaSummary(content);
    const values = {
      dealId,
      overview: parsed.overview,
      status: parsed.status,
      nextSteps: parsed.nextSteps,
      note: hasInsight ? null : FA_SUMMARY_NOTE,
      sourceFingerprint: sources.fingerprint,
      generatedAt: this.now(),
    };
    this.db.insert(faExtDealSummaries).values(values).onConflictDoUpdate({
      target: faExtDealSummaries.dealId,
      set: {
        overview: values.overview,
        status: values.status,
        nextSteps: values.nextSteps,
        note: values.note,
        sourceFingerprint: values.sourceFingerprint,
        generatedAt: values.generatedAt,
      },
    }).run();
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