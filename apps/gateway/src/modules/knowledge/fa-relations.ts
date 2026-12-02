/**
 * FA 实体级语义关系（fa-industry-iteration 工作项一：语义关系自动抽取）。
 *
 * 数据流：entity-extraction 抽出五类业务关系候选（subject/object 引用本次
 * 抽取实体的规范名）→ router 在实体解析循环中把名字换成已注册实体 id →
 * 本模块 upsert 进 fa_relations → **两端实体都已晋升为 Room 时自动确认并投影
 * 为房图谱类型化边**（room_relations 的 manualType=FA 类型），全程无需人工
 * 介入；端点尚未齐备的行留在 pending，待晋升回填（backfillRoomIds）凑齐
 * 两端时再自动投影。employed_by 自动确认后通过 onAutoConfirmed 回调联动
 * fa_positions 结构化任职档案（由 fa-archive 路由接线，避免模块反向依赖）。
 *
 * 控制台的确认队列因此退化为「纠错队列」：用户只需驳回抽错的关系
 * （dismiss 撤下已投影的房边），正确的不用管。
 *
 * 设计对齐 FA 三表（fa_funds/fa_investments/fa_positions）：来源与证据链、
 * "结构化字段直接读库参与计算，不经模型生成"。
 */

import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { entities, faRelations, roomRelations } from "../../infrastructure/database/schema.js";
import type { FaRelationType } from "./llm.js";

/** 最小 logger 契约（与 KnowledgeServiceLogger 对齐，避免拉 pino 全接口）。 */
export interface FaRelationLogger {
  info(bindings: Record<string, unknown>, message: string): void;
  warn(bindings: Record<string, unknown>, message: string): void;
}

export type FaRelationStatus = "pending" | "confirmed" | "dismissed";

/** 自动确认的 confirmedBy 标记（与用户手动 confirm 的 "user" 区分）。 */
export const FA_AUTO_CONFIRMED_BY = "auto";

/** 自动确认回调：关系已投影房边后触发（fa-archive 用来联动任职档案）。 */
export type FaAutoConfirmedHook = (relation: FaRelationRow) => void;

/** router 抽取后送入的关系候选（实体名已解析为 id）。 */
export interface FaRelationCandidate {
  type: FaRelationType;
  subjectEntityId: string;
  objectEntityId: string;
  title?: string;
  fromYear?: number;
  toYear?: number;
  round?: string;
  role?: "lead" | "co_follow";
  sourceKind?: string;
  sourceId?: string;
  evidence?: string;
}

export interface FaRelationRow {
  id: string;
  type: FaRelationType;
  subjectEntityId: string;
  objectEntityId: string;
  subjectRoomId: string | null;
  objectRoomId: string | null;
  title: string | null;
  fromYear: number | null;
  toYear: number | null;
  round: string | null;
  role: "lead" | "co_follow" | null;
  sourceKind: string | null;
  sourceId: string | null;
  evidence: string | null;
  status: FaRelationStatus;
  confirmedBy: string | null;
  confirmedAt: Date | null;
  roomRelationId: string | null;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface FaRelationDto extends FaRelationRow {
  /** subject/object 的展示名（join entities；实体可能已被归档，null 容错）。 */
  subjectName: string | null;
  objectName: string | null;
  subjectKind: string | null;
  objectKind: string | null;
}

function toRow(record: typeof faRelations.$inferSelect): FaRelationRow {
  return {
    id: record.id,
    type: record.type as FaRelationType,
    subjectEntityId: record.subjectEntityId,
    objectEntityId: record.objectEntityId,
    subjectRoomId: record.subjectRoomId,
    objectRoomId: record.objectRoomId,
    title: record.title,
    fromYear: record.fromYear,
    toYear: record.toYear,
    round: record.round,
    role: record.role as "lead" | "co_follow" | null,
    sourceKind: record.sourceKind,
    sourceId: record.sourceId,
    evidence: record.evidence,
    status: record.status as FaRelationStatus,
    confirmedBy: record.confirmedBy,
    confirmedAt: record.confirmedAt ?? null,
    roomRelationId: record.roomRelationId,
    note: record.note,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export class FaRelationStore {
  private onAutoConfirmed: FaAutoConfirmedHook | null = null;

  constructor(
    private readonly db: GatewayDatabase,
    private readonly logger: FaRelationLogger,
  ) {}

  /** 注入自动确认回调（组合根在 fa-archive 路由注册时接线；可重复调用覆盖）。 */
  setAutoConfirmHook(hook: FaAutoConfirmedHook | null): void {
    this.onAutoConfirmed = hook;
  }

  /**
   * 抽取候选批量入库：同三元组（type+subject+object）已存在则跳过
   * （首轮插入确定；重复出现是同关系在不同资料中的重述，不是新事实）。
   * 端点实体已晋升的（entities.roomId 非空）插入时直接带上 roomId；
   * 两端齐备即刻自动确认 + 投影房边（全自动，不等人工）。
   * 返回新增条数供路由日志。
   */
  ingestCandidates(candidates: FaRelationCandidate[]): number {
    if (candidates.length === 0) return 0;
    const existing = this.db.select({
      type: faRelations.type,
      subjectEntityId: faRelations.subjectEntityId,
      objectEntityId: faRelations.objectEntityId,
    }).from(faRelations)
      .where(inArray(faRelations.type, candidates.map((item) => item.type)))
      .all();
    const seen = new Set(existing.map((row) => `${row.type}\u0000${row.subjectEntityId}\u0000${row.objectEntityId}`));
    // 端点实体的当前 roomId（已晋升则投影条件即刻可满足）
    const entityIds = [...new Set(candidates.flatMap((item) => [item.subjectEntityId, item.objectEntityId]))];
    const promotedRooms = new Map(this.db.select({
      id: entities.id,
      roomId: entities.roomId,
    }).from(entities).where(inArray(entities.id, entityIds)).all()
      .flatMap((row) => (row.roomId ? [[row.id, row.roomId] as const] : [])));
    const now = new Date();
    let inserted = 0;
    for (const candidate of candidates) {
      const fingerprint = `${candidate.type}\u0000${candidate.subjectEntityId}\u0000${candidate.objectEntityId}`;
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      const subjectRoomId = promotedRooms.get(candidate.subjectEntityId) ?? null;
      const objectRoomId = promotedRooms.get(candidate.objectEntityId) ?? null;
      const id = `farel-${randomUUID().slice(0, 12)}`;
      const autoProjectable = subjectRoomId !== null && objectRoomId !== null && subjectRoomId !== objectRoomId;
      this.db.insert(faRelations).values({
        id,
        type: candidate.type,
        subjectEntityId: candidate.subjectEntityId,
        objectEntityId: candidate.objectEntityId,
        subjectRoomId,
        objectRoomId,
        ...(candidate.title ? { title: candidate.title } : {}),
        ...(candidate.fromYear != null ? { fromYear: candidate.fromYear } : {}),
        ...(candidate.toYear != null ? { toYear: candidate.toYear } : {}),
        ...(candidate.round ? { round: candidate.round } : {}),
        ...(candidate.role ? { role: candidate.role } : {}),
        ...(candidate.sourceKind ? { sourceKind: candidate.sourceKind } : {}),
        ...(candidate.sourceId ? { sourceId: candidate.sourceId } : {}),
        ...(candidate.evidence ? { evidence: candidate.evidence } : {}),
        status: "pending",
        createdAt: now,
        updatedAt: now,
      }).run();
      inserted += 1;
      // 两端已齐：落库即自动投影（先插 pending 行再 confirm，让
      // projectToRoomRelation 读到的是完整行）
      if (autoProjectable) this.confirm(id, FA_AUTO_CONFIRMED_BY);
    }
    if (inserted > 0) {
      this.logger.info(
        { event: "knowledge.fa.relation_candidates", inserted, total: candidates.length },
        `FA 关系候选新增 ${inserted} 条（共 ${candidates.length} 条）`,
      );
    }
    return inserted;
  }

  /**
   * 启动补投（幂等）：把「两端 Room 已齐备但仍 pending」的存量行全部自动确认
   * + 投影。覆盖三类历史行：① 自动投影上线前已 backfill 过 roomId 的 pending
   * 行（当时没有自动逻辑）；② rewriteEntity 合并后清空 roomRelationId、随后
   * 重新 backfill 的行；③ 行上的 room 引用已过期（指向被合并的旧 Room），
   * 以 entities.roomId 的实时值为准刷新。dismissed 是终态不受影响。
   *
   * resolveRoomId：可选的合并链解析器（KnowledgeService.canonicalRoomId），
   * 让刷新后的引用跟随 merged → 目标；不传则按原值使用。
   * 返回补投条数供启动日志。
   */
  projectAllReady(resolveRoomId?: (roomId: string) => string): number {
    // ① 以 entities 表为准刷新过期的 Room 引用（不限于 NULL：合并后旧 id 非
    //    空但已不是 active Room，isNull 守卫会漏掉）
    const pending = this.db.select({
      id: faRelations.id,
      subjectEntityId: faRelations.subjectEntityId,
      objectEntityId: faRelations.objectEntityId,
      subjectRoomId: faRelations.subjectRoomId,
      objectRoomId: faRelations.objectRoomId,
    }).from(faRelations).where(eq(faRelations.status, "pending")).all();
    if (pending.length === 0) return 0;
    const entityIds = [...new Set(pending.flatMap((row) => [row.subjectEntityId, row.objectEntityId]))];
    const liveRooms = new Map(this.db.select({ id: entities.id, roomId: entities.roomId })
      .from(entities).where(inArray(entities.id, entityIds)).all()
      .flatMap((row) => (row.roomId ? [[row.id, resolveRoomId ? resolveRoomId(row.roomId) : row.roomId] as const] : [])));
    let projected = 0;
    for (const row of pending) {
      const subjectRoomId = liveRooms.get(row.subjectEntityId) ?? null;
      const objectRoomId = liveRooms.get(row.objectEntityId) ?? null;
      if (subjectRoomId !== row.subjectRoomId || objectRoomId !== row.objectRoomId) {
        this.db.update(faRelations).set({
          subjectRoomId, objectRoomId,
          roomRelationId: null,
          updatedAt: new Date(),
        }).where(eq(faRelations.id, row.id)).run();
      }
      if (!subjectRoomId || !objectRoomId || subjectRoomId === objectRoomId) continue;
      const confirmed = this.confirm(row.id, FA_AUTO_CONFIRMED_BY);
      if (confirmed?.status === "confirmed") projected += 1;
    }
    return projected;
  }

  list(status: FaRelationStatus | "all", limit = 50): FaRelationDto[] {
    const rows = (status === "all"
      ? this.db.select().from(faRelations).orderBy(desc(faRelations.updatedAt))
      : this.db.select().from(faRelations).where(eq(faRelations.status, status)).orderBy(desc(faRelations.updatedAt))
    ).all().slice(0, limit);
    return this.attachNames(rows.map(toRow));
  }

  /** 按 id 批量取（confirm/dismiss 端点回包用）。 */
  listByIds(ids: string[]): FaRelationDto[] {
    if (ids.length === 0) return [];
    const rows = this.db.select().from(faRelations).where(inArray(faRelations.id, ids)).all();
    return this.attachNames(rows.map(toRow));
  }

  /**
   * 实体晋升后回填 Room id（promotion 流程调用）。回填后凡两端 Room 齐备的
   * pending 行自动确认 + 投影房边——这是「先抽关系、后晋升实体」时序下的
   * 全自动补投路径（用户不需要在控制台逐条确认）。
   */
  backfillRoomIds(entityId: string, roomId: string): void {
    const now = new Date();
    const touched = this.db.select({ id: faRelations.id }).from(faRelations)
      .where(and(
        or(eq(faRelations.subjectEntityId, entityId), eq(faRelations.objectEntityId, entityId)),
        or(isNull(faRelations.subjectRoomId), isNull(faRelations.objectRoomId)),
        eq(faRelations.status, "pending"),
      ))
      .all()
      .map((row) => row.id);
    this.db.update(faRelations)
      .set({ subjectRoomId: roomId, updatedAt: now })
      .where(and(eq(faRelations.subjectEntityId, entityId), isNull(faRelations.subjectRoomId)))
      .run();
    this.db.update(faRelations)
      .set({ objectRoomId: roomId, updatedAt: now })
      .where(and(eq(faRelations.objectEntityId, entityId), isNull(faRelations.objectRoomId)))
      .run();
    // 回填可能让某些 pending 行凑齐两端：逐行检查并自动投影
    if (touched.length === 0) return;
    const ready = this.db.select().from(faRelations)
      .where(and(
        inArray(faRelations.id, touched),
        isNotNull(faRelations.subjectRoomId),
        isNotNull(faRelations.objectRoomId),
        eq(faRelations.status, "pending"),
      ))
      .all();
    for (const row of ready) {
      if (row.subjectRoomId === row.objectRoomId) continue;
      this.confirm(row.id, FA_AUTO_CONFIRMED_BY);
    }
  }

  /**
   * 实体合并迁移（对齐 RoomRelationRegistry.rewriteEntity）：from 实体的关系行
   * 改指 target。subject/object 两端合并成同一条（自环）或撞 triple 唯一索引的行删除；
   * 自环（subject==object）无业务含义，一并删除。
   */
  rewriteEntity(fromEntityId: string, toEntityId: string): void {
    if (fromEntityId === toEntityId) return;
    const now = new Date();
    const rows = this.db.select().from(faRelations)
      .where(or(eq(faRelations.subjectEntityId, fromEntityId), eq(faRelations.objectEntityId, fromEntityId)))
      .all();
    if (rows.length === 0) return;
    const existing = new Set(this.db.select({
      type: faRelations.type,
      subjectEntityId: faRelations.subjectEntityId,
      objectEntityId: faRelations.objectEntityId,
    }).from(faRelations).all()
      .map((row) => `${row.type}\u0000${row.subjectEntityId}\u0000${row.objectEntityId}`));
    for (const row of rows) {
      const subjectEntityId = row.subjectEntityId === fromEntityId ? toEntityId : row.subjectEntityId;
      const objectEntityId = row.objectEntityId === fromEntityId ? toEntityId : row.objectEntityId;
      if (subjectEntityId === objectEntityId) {
        this.db.delete(faRelations).where(eq(faRelations.id, row.id)).run();
        continue;
      }
      const fingerprint = `${row.type}\u0000${subjectEntityId}\u0000${objectEntityId}`;
      if (existing.has(fingerprint)) {
        this.db.delete(faRelations).where(eq(faRelations.id, row.id)).run();
        continue;
      }
      existing.add(fingerprint);
      this.db.update(faRelations).set({
        subjectEntityId,
        objectEntityId,
        // 实体换了，旧的 Room 投影引用作废（下次确认/重建时重投影）
        subjectRoomId: null,
        objectRoomId: null,
        roomRelationId: null,
        updatedAt: now,
      }).where(eq(faRelations.id, row.id)).run();
    }
  }

  /**
   * 确认：pending → confirmed。两端均已晋升（subject/object 都有 roomId）时，
   * 同步投影一条房图谱类型化边（manualType=FA 类型；manualFrom/To 定方向）。
   * 自动路径（ingestCandidates / backfillRoomIds）以 confirmedBy="auto" 调用，
   * 投影成功后触发 onAutoConfirmed（fa-archive 据此联动 fa_positions 任职档案）。
   */
  confirm(id: string, confirmedBy: string): FaRelationRow | null {
    const record = this.db.select().from(faRelations).where(eq(faRelations.id, id)).get();
    if (!record || record.deletedAt) return null;
    if (record.status !== "pending") return toRow(record); // 幂等：已确认直接返回
    const now = new Date();
    let roomRelationId: string | null = record.roomRelationId;
    if (record.subjectRoomId && record.objectRoomId && !roomRelationId) {
      roomRelationId = this.projectToRoomRelation(record, now);
    }
    this.db.update(faRelations).set({
      status: "confirmed",
      confirmedBy,
      confirmedAt: now,
      ...(roomRelationId ? { roomRelationId } : {}),
      updatedAt: now,
    }).where(eq(faRelations.id, id)).run();
    const updated = this.db.select().from(faRelations).where(eq(faRelations.id, id)).get();
    this.logger.info(
      { event: "knowledge.fa.relation_confirmed", id, type: record.type, confirmedBy },
      `FA 关系已确认：${record.type}`,
    );
    const row = updated ? toRow(updated) : null;
    if (row && confirmedBy === FA_AUTO_CONFIRMED_BY && this.onAutoConfirmed) {
      try { this.onAutoConfirmed(row); } catch { /* 联动失败不回滚确认 */ }
    }
    return row;
  }

  /**
   * 驳回：pending/confirmed → dismissed。自动投影让正确关系免确认直接上图谱，
   * 驳回因此成为用户的纠错动作——已投影房边的行要撤边（manual 槽位清空，
   * room_relations 行本身保留：它可能同时承载 auto 共现分）。
   * dismissed 是终态：再 confirm 幂等返回 dismissed，不会被自动路径复活
   * （ingestCandidates 指纹跳过 + backfillRoomIds 只处理 pending）。
   */
  dismiss(id: string): FaRelationRow | null {
    const record = this.db.select().from(faRelations).where(eq(faRelations.id, id)).get();
    if (!record || record.deletedAt || record.status === "dismissed") return record ? toRow(record) : null;
    const now = new Date();
    if (record.status === "confirmed" && record.roomRelationId) {
      this.retractRoomRelation(record.roomRelationId, now);
    }
    this.db.update(faRelations)
      .set({ status: "dismissed", roomRelationId: null, updatedAt: now })
      .where(eq(faRelations.id, id))
      .run();
    return toRow({ ...record, status: "dismissed", roomRelationId: null, updatedAt: now });
  }

  /**
   * 撤下自动投影的房边。只清 manual 槽位；若该行没有任何 auto 信号
   * （autoScore 为 0，纯为投影而建），整行删除以免留下永不上屏的死行。
   */
  private retractRoomRelation(roomRelationId: string, now: Date): void {
    const existing = this.db.select().from(roomRelations)
      .where(eq(roomRelations.id, roomRelationId)).get();
    if (!existing) return;
    if (existing.autoScore >= 1) {
      this.db.update(roomRelations).set({
        manualType: null, manualFromRoomId: null, manualToRoomId: null,
        manualLabel: null, manualNote: null,
        updatedAt: now,
      }).where(eq(roomRelations.id, roomRelationId)).run();
      return;
    }
    this.db.delete(roomRelations).where(eq(roomRelations.id, roomRelationId)).run();
  }

  /** 确认时投影房图谱边：复用 room_relations 的行（manual 槽位），方向 manualFrom → manualTo。 */
  private projectToRoomRelation(record: typeof faRelations.$inferSelect, now: Date): string | null {
    const subjectRoomId = record.subjectRoomId!;
    const objectRoomId = record.objectRoomId!;
    if (subjectRoomId === objectRoomId) return null;
    // 排序对（room_relations 的 roomA/roomB 无方向语义，唯一索引要求稳定序）
    const [roomAId, roomBId] = subjectRoomId < objectRoomId
      ? [subjectRoomId, objectRoomId]
      : [objectRoomId, subjectRoomId];
    // room_relations.manualType 无 partner_of：投影为语义最接近的 related + label
    const projectedType = record.type === "partner_of" ? "related" : record.type;
    const manualFromRoomId = record.type === "partner_of" ? null : subjectRoomId;
    const manualToRoomId = record.type === "partner_of" ? null : objectRoomId;
    const existing = this.db.select().from(roomRelations)
      .where(and(eq(roomRelations.roomAId, roomAId), eq(roomRelations.roomBId, roomBId)))
      .get();
    if (existing) {
      // 已有行（auto 共现边常见）：manual 槽位空则补，占用了则只刷 note
      this.db.update(roomRelations).set({
        ...(existing.manualType ? {} : {
          manualType: projectedType,
          manualFromRoomId,
          manualToRoomId,
        }),
        ...(record.evidence && !existing.manualNote ? { manualNote: record.evidence.slice(0, 300) } : {}),
        updatedAt: now,
      }).where(eq(roomRelations.id, existing.id)).run();
      return existing.id;
    }
    const id = `rel-${randomUUID().slice(0, 12)}`;
    this.db.insert(roomRelations).values({
      id,
      roomAId,
      roomBId,
      autoScore: 0,
      autoType: "shared_entity",
      strength: "weak",
      manualType: projectedType,
      ...(manualFromRoomId ? { manualFromRoomId } : {}),
      ...(manualToRoomId ? { manualToRoomId } : {}),
      ...(record.evidence ? { manualNote: record.evidence.slice(0, 300) } : {}),
      createdAt: now,
      updatedAt: now,
    }).run();
    return id;
  }

  private attachNames(rows: FaRelationRow[]): FaRelationDto[] {
    if (rows.length === 0) return [];
    const entityIds = [...new Set(rows.flatMap((row) => [row.subjectEntityId, row.objectEntityId]))];
    const entityRows = this.db.select({
      id: entities.id,
      name: entities.name,
      kind: entities.kind,
    }).from(entities).where(inArray(entities.id, entityIds)).all();
    const byId = new Map(entityRows.map((row) => [row.id, row]));
    return rows.map((row) => ({
      ...row,
      subjectName: byId.get(row.subjectEntityId)?.name ?? null,
      objectName: byId.get(row.objectEntityId)?.name ?? null,
      subjectKind: byId.get(row.subjectEntityId)?.kind ?? null,
      objectKind: byId.get(row.objectEntityId)?.kind ?? null,
    }));
  }
}
