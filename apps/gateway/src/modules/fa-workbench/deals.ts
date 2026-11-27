/**
 * FA 交易：一个项目的一次融资（股权融资 / 老股转让 / 并购），承载融资条款、
 * 当前环节与计划。一个项目同时只有一笔进行中的交易——由 fa_deals 上的
 * 部分唯一索引保证，服务层只负责幂等地取到它。
 *
 * 环节推进是关口动作（总方案 7.1 节），只由人的操作触发；每次推进记入
 * stepHistory，供项目时间线展示"环节变化"。
 */
import { and, eq, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faDeals } from "../../infrastructure/database/schema.js";
import { isFaStep } from "./steps.js";
import { FaWorkbenchError, clip, requireRoomOfKind } from "./shared.js";

export type FaDealRow = typeof faDeals.$inferSelect;
export type FaDealType = FaDealRow["dealType"];

export interface FaDealPatch {
  dealType?: FaDealType;
  round?: string | null;
  askAmount?: number | null;
  askCurrency?: string | null;
  valuation?: number | null;
  valuationCurrency?: string | null;
  targetCloseAt?: Date | null;
  plan?: string | null;
}

type FaDealInsert = typeof faDeals.$inferInsert;

function assertNonNegative(name: "ask_amount" | "valuation", value: number | null | undefined): void {
  if (value !== undefined && value !== null && !(value >= 0)) {
    throw new FaWorkbenchError(`${name}_invalid:${String(value)}`);
  }
}

export class FaDealService {
  constructor(
    private readonly db: GatewayDatabase,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get(id: string): FaDealRow | null {
    return this.db.select().from(faDeals)
      .where(and(eq(faDeals.id, id), isNull(faDeals.deletedAt))).get() ?? null;
  }

  activeForProject(projectRoomId: string): FaDealRow | null {
    return this.db.select().from(faDeals)
      .where(and(
        eq(faDeals.projectRoomId, projectRoomId),
        eq(faDeals.status, "active"),
        isNull(faDeals.deletedAt),
      ))
      .get() ?? null;
  }

  /** 全部进行中的交易，按项目编号索引。 */
  activeByProject(): Map<string, FaDealRow> {
    const rows = this.db.select().from(faDeals)
      .where(and(eq(faDeals.status, "active"), isNull(faDeals.deletedAt))).all();
    return new Map(rows.map((row) => [row.projectRoomId, row]));
  }

  /** 取项目进行中的交易；没有就建一笔默认交易（环节一）。幂等。 */
  ensureForProject(projectRoomId: string): FaDealRow {
    const existing = this.activeForProject(projectRoomId);
    if (existing) return existing;
    requireRoomOfKind(this.db, projectRoomId, "项目");
    const now = this.now();
    this.db.insert(faDeals).values({
      id: `deal-${randomUUID()}`,
      projectRoomId,
      currentStep: 1,
      stepEnteredAt: now,
      stepHistory: [{ step: 1, enteredAt: now.getTime() }],
      status: "active",
    }).onConflictDoNothing().run();
    const created = this.activeForProject(projectRoomId);
    if (!created) throw new FaWorkbenchError(`deal_create_failed:${projectRoomId}`);
    return created;
  }

  update(id: string, patch: FaDealPatch): FaDealRow {
    assertNonNegative("ask_amount", patch.askAmount);
    assertNonNegative("valuation", patch.valuation);
    const row = this.requireRow(id);
    const at = this.now();
    this.db.update(faDeals).set({ ...this.patchValues(patch), updatedAt: at })
      .where(eq(faDeals.id, row.id)).run();
    return this.requireRow(id);
  }

  /** 推进或回退到某个环节，并把这次变化记入历史。原地不动时不记录。 */
  moveToStep(id: string, step: number, at: Date = this.now()): FaDealRow {
    if (!isFaStep(step)) throw new FaWorkbenchError(`fa_step_invalid:${step}`);
    const row = this.requireRow(id);
    if (row.currentStep === step) return row;
    this.db.update(faDeals).set({
      currentStep: step,
      stepEnteredAt: at,
      stepHistory: [...row.stepHistory, { step, enteredAt: at.getTime() }],
      updatedAt: at,
    }).where(eq(faDeals.id, row.id)).run();
    return this.requireRow(id);
  }

  private requireRow(id: string): FaDealRow {
    const row = this.get(id);
    if (!row) throw new FaWorkbenchError(`deal_not_found:${id}`);
    return row;
  }

  private patchValues(patch: FaDealPatch): Partial<FaDealInsert> {
    const values: Partial<FaDealInsert> = {};
    if (patch.dealType !== undefined) values.dealType = patch.dealType;
    if (patch.round !== undefined) values.round = clip(patch.round, 40);
    if (patch.askAmount !== undefined) values.askAmount = patch.askAmount;
    if (patch.askCurrency !== undefined) values.askCurrency = clip(patch.askCurrency, 8);
    if (patch.valuation !== undefined) values.valuation = patch.valuation;
    if (patch.valuationCurrency !== undefined) values.valuationCurrency = clip(patch.valuationCurrency, 8);
    if (patch.targetCloseAt !== undefined) values.targetCloseAt = patch.targetCloseAt;
    if (patch.plan !== undefined) values.plan = clip(patch.plan, 2000);
    return values;
  }
}
