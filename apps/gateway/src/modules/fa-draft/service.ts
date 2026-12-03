/**
 * 项目工作底稿的写入调度：网关启动后扫描一遍，之后每 30 分钟看一次；
 * 资料没变过的项目不重写。同一项目两次写之间隔 1 小时（失败隔 10 分钟），和概览总结一个做法。
 *
 * 底稿正文写进项目 Room 的 wiki（知识库）。本机只记哪些项目写过、指纹和状态。
 */
import { eq } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faExtDraftRuns } from "../../infrastructure/database/schema.js";
import type { FaDataService } from "../fa-data/service.js";
import type { FaRow } from "../fa-data/rows.js";
import { WorkingDraftBuilder } from "./builder.js";

export interface DraftLogger {
  info(bindings: Record<string, unknown>, message: string): void;
  warn(bindings: Record<string, unknown>, message: string): void;
}

export interface DraftWikiWriter {
  /** 把一页写进项目 Room 的 wiki。实现由知识服务提供；不可用时返回失败。 */
  write(roomId: string, filename: string, markdown: string): Promise<void>;
  available(): boolean;
}

export interface DraftState {
  state: "writing" | "ready" | "failed";
  generatedAt: string | null;
  pages: number;
  error: string | null;
}

export class FaDraftService {
  private readonly builder: WorkingDraftBuilder;

  constructor(
    private readonly db: GatewayDatabase,
    private readonly service: FaDataService,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.builder = new WorkingDraftBuilder(db, service);
  }

  private rowOf(dealId: string) {
    return this.db.select().from(faExtDraftRuns).where(eq(faExtDraftRuns.dealId, dealId)).get();
  }

  /** 页面读的那一份：写过没有、什么时候写的、有没有失败。 */
  stateOf(roomId: string): DraftState | null {
    const deal = this.service.list("deals", { room_id: roomId }).items[0] ?? null;
    if (!deal) return null;
    const row = this.rowOf(String(deal.id));
    if (!row) return { state: "writing", generatedAt: null, pages: 0, error: null };
    return {
      state: row.state,
      generatedAt: row.state === "ready" ? row.generatedAt.toISOString() : null,
      pages: Array.isArray(row.files) ? row.files.length : 0,
      error: row.error ?? null,
    };
  }

  /** 没写过、或资料变过的项目。只有名字的项目不算。 */
  pendingDeals(): string[] {
    return this.service.list("deals", {}).items.flatMap((deal) => {
      const sources = this.builder.of(deal);
      if (!sources.hasMaterial) return [];
      const row = this.rowOf(String(deal.id));
      if (row && row.fingerprint === sources.fingerprint && row.state !== "failed") return [];
      return [String(deal.id)];
    });
  }

  /** 写一个项目的底稿：先记 writing，逐页写进 wiki，成功记 ready，失败记 failed 和原因。 */
  async compose(dealId: string, writer: DraftWikiWriter): Promise<void> {
    const deal: FaRow = this.service.get("deals", dealId);
    const sources = this.builder.of(deal);
    const roomId = String(deal.room_id);
    this.upsert(dealId, roomId, sources.fingerprint, sources.pages.map((p) => p.filename), "writing", null);
    try {
      if (!writer.available()) throw new Error("项目知识库没有开启");
      for (const page of sources.pages) await writer.write(roomId, page.filename, page.markdown);
      this.upsert(dealId, roomId, sources.fingerprint, sources.pages.map((p) => p.filename), "ready", null);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.upsert(dealId, roomId, sources.fingerprint, [], "failed", message);
      throw error;
    }
  }

  private upsert(dealId: string, roomId: string, fingerprint: string, files: string[], state: DraftState["state"], error: string | null): void {
    const values = { dealId, roomId, fingerprint, files, state, error, generatedAt: this.now() };
    this.db.insert(faExtDraftRuns).values(values).onConflictDoUpdate({
      target: faExtDraftRuns.dealId,
      set: { roomId, fingerprint, files, state, error, generatedAt: values.generatedAt },
    }).run();
  }

  /** 一次扫描：把要写的项目各自排上（交给调度器去抖和限速）。 */
  sweep(): string[] {
    return this.pendingDeals();
  }
}

/** 去抖 + 冷却的调度器。装配点注入 writer 和 logger。 */
export class FaDraftScheduler {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly inFlight = new Set<string>();
  private readonly lastSuccessAt = new Map<string, number>();
  private readonly lastFailureAt = new Map<string, number>();
  private writer: DraftWikiWriter | null = null;
  private service: FaDraftService | null = null;

  constructor(
    private readonly logger: DraftLogger,
    private readonly cooldownMs = 3_600_000,
    private readonly failureCooldownMs = 600_000,
    private readonly debounceMs = 3_000,
  ) {}

  attach(service: FaDraftService, writer: DraftWikiWriter): void {
    this.service = service;
    this.writer = writer;
  }

  get ready(): boolean {
    return this.service !== null && this.writer !== null && this.writer.available();
  }

  kick(dealId: string, reason: string): void {
    if (!this.ready) return;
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

  sweep(): void {
    if (!this.ready || !this.service) return;
    for (const dealId of this.service.sweep()) this.kick(dealId, "sweep");
  }

  private fire(dealId: string, reason: string): void {
    const service = this.service;
    const writer = this.writer;
    if (!service || !writer || this.inFlight.has(dealId)) return;
    this.inFlight.add(dealId);
    void service.compose(dealId, writer)
      .then(() => {
        this.lastSuccessAt.set(dealId, Date.now());
        this.lastFailureAt.delete(dealId);
        this.logger.info({ event: "fa_draft.ready", dealId, reason }, "project working draft written");
      })
      .catch((error: unknown) => {
        this.lastFailureAt.set(dealId, Date.now());
        this.logger.warn(
          { event: "fa_draft.failed", dealId, reason, error: error instanceof Error ? error.message : String(error) },
          "project working draft failed",
        );
      })
      .finally(() => { this.inFlight.delete(dealId); });
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}