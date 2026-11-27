/**
 * FA 接触记录：一个项目里与一个投资人的往来快照——谈到哪一步、态度、下一步、
 * 还欠对方什么。历史互动见 fa_meeting_feedbacks 与项目时间线，这里只存当前状态。
 *
 * 一个项目对一家机构只有一条记录（唯一索引）。"出局"用 status 标记，
 * 明确拒绝且没有重启条件的接触不再参与匹配与推进。
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faDeals, faEngagements } from "../../infrastructure/database/schema.js";
import { FaWorkbenchError, clip, requireRoomOfKind } from "./shared.js";

export type FaEngagementRow = typeof faEngagements.$inferSelect;
export type FaEngagementDisposition = FaEngagementRow["disposition"];

/** 可写字段。projectRoomId 与 institutionRoomId 只在新增时给定，之后不可改。 */
export interface FaEngagementFields {
  dealId?: string | null;
  personRoomId?: string | null;
  step?: string | null;
  disposition?: FaEngagementDisposition;
  reasons?: string[] | null;
  lastContactAt?: Date | null;
  nextAction?: string | null;
  nextDueAt?: Date | null;
  owed?: string | null;
  reopenCondition?: string | null;
  note?: string | null;
  status?: FaEngagementRow["status"];
}

export interface FaEngagementInput extends FaEngagementFields {
  projectRoomId: string;
  institutionRoomId: string;
}

type FaEngagementInsert = typeof faEngagements.$inferInsert;

export class FaEngagementService {
  constructor(private readonly db: GatewayDatabase) {}

  get(id: string): FaEngagementRow | null {
    return this.db.select().from(faEngagements)
      .where(and(eq(faEngagements.id, id), isNull(faEngagements.deletedAt))).get() ?? null;
  }

  /** 一个项目的全部接触（含出局）。 */
  listByProject(projectRoomId: string, includeOut = false): FaEngagementRow[] {
    return this.db.select().from(faEngagements)
      .where(and(
        eq(faEngagements.projectRoomId, projectRoomId),
        isNull(faEngagements.deletedAt),
        ...(includeOut ? [] : [eq(faEngagements.status, "active")]),
      ))
      .orderBy(desc(faEngagements.lastContactAt))
      .all();
  }

  /** 某家机构在全部项目里的接触（机构页的"在谈项目"）。 */
  listByInstitution(institutionRoomId: string): FaEngagementRow[] {
    return this.db.select().from(faEngagements)
      .where(and(
        eq(faEngagements.institutionRoomId, institutionRoomId),
        eq(faEngagements.status, "active"),
        isNull(faEngagements.deletedAt),
      ))
      .orderBy(desc(faEngagements.lastContactAt))
      .all();
  }

  /** 新增或更新一个项目对一家机构的接触。已软删的记录会被恢复。 */
  upsert(input: FaEngagementInput): FaEngagementRow {
    requireRoomOfKind(this.db, input.projectRoomId, "项目");
    requireRoomOfKind(this.db, input.institutionRoomId, "机构");
    const existing = this.db.select().from(faEngagements)
      .where(and(
        eq(faEngagements.projectRoomId, input.projectRoomId),
        eq(faEngagements.institutionRoomId, input.institutionRoomId),
      ))
      .get();
    const dealId = input.dealId !== undefined ? input.dealId : this.activeDealId(input.projectRoomId);
    const values = this.valuesOf({ ...input, dealId });
    const at = new Date();
    if (existing) {
      this.db.update(faEngagements).set({ ...values, deletedAt: null, updatedAt: at })
        .where(eq(faEngagements.id, existing.id)).run();
      return this.get(existing.id)!;
    }
    const id = `eng-${randomUUID()}`;
    this.db.insert(faEngagements).values({
      id,
      projectRoomId: input.projectRoomId,
      institutionRoomId: input.institutionRoomId,
      ...values,
    }).run();
    return this.get(id)!;
  }

  /** 只改传入的字段；交易关联不传则保持原值。 */
  update(id: string, fields: FaEngagementFields): FaEngagementRow {
    const row = this.get(id);
    if (!row) throw new FaWorkbenchError(`engagement_not_found:${id}`);
    this.db.update(faEngagements).set({ ...this.valuesOf(fields), updatedAt: new Date() })
      .where(eq(faEngagements.id, row.id)).run();
    return this.get(id)!;
  }

  private activeDealId(projectRoomId: string): string | null {
    return this.db.select({ id: faDeals.id }).from(faDeals)
      .where(and(
        eq(faDeals.projectRoomId, projectRoomId),
        eq(faDeals.status, "active"),
        isNull(faDeals.deletedAt),
      ))
      .get()?.id ?? null;
  }

  private valuesOf(fields: FaEngagementFields): Partial<FaEngagementInsert> {
    const values: Partial<FaEngagementInsert> = {};
    if (fields.dealId !== undefined) values.dealId = fields.dealId;
    if (fields.personRoomId !== undefined) values.personRoomId = clip(fields.personRoomId, 128);
    if (fields.step !== undefined) values.step = clip(fields.step, 60);
    if (fields.disposition !== undefined) values.disposition = fields.disposition;
    if (fields.reasons !== undefined) values.reasons = (fields.reasons ?? []).slice(0, 5);
    if (fields.lastContactAt !== undefined) values.lastContactAt = fields.lastContactAt;
    if (fields.nextAction !== undefined) values.nextAction = clip(fields.nextAction, 500);
    if (fields.nextDueAt !== undefined) values.nextDueAt = fields.nextDueAt;
    if (fields.owed !== undefined) values.owed = clip(fields.owed, 500);
    if (fields.reopenCondition !== undefined) values.reopenCondition = clip(fields.reopenCondition, 1000);
    if (fields.note !== undefined) values.note = clip(fields.note, 2000);
    if (fields.status !== undefined) values.status = fields.status;
    return values;
  }
}
