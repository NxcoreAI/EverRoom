/**
 * 待确认队列里“资料整理”的条目：确认时把选定的一处写进定论和事实库，驳回时只把这一条撤掉。
 *
 * 条目用现有的“事实”类，载荷 type 是 materials-decision。确认时带的 edits：
 *   { evidenceId } —— 选哪一处；或者 { value, text } —— 自己填一个值。
 */
import { and, eq } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faMaterialConflicts, faMaterialDecisions, faMaterialEvidences } from "../../infrastructure/database/schema.js";
import { writeConfirmedFact } from "../fa-archive/feedback.js";
import type { FaWriteSource } from "../fa-data/rules.js";
import type { FaInboxKindHandler } from "../fa-workbench/inbox-handler.js";
import type { FaInboxRow } from "../fa-workbench/inbox-types.js";
import { FaWorkbenchError } from "../fa-workbench/shared.js";

interface DecisionPayload {
  type?: string;
  decisionId?: string;
  itemKey?: string;
  itemName?: string;
  period?: string;
  conflictId?: string | null;
  sides?: Array<{
    value: number | null;
    text: string | null;
    unit: string | null;
    currency: string | null;
    basis?: string;
    sources?: Array<{ evidenceId: string; fileName: string; place: string; locator: string; part: string }>;
  }>;
}

function payloadOf(item: FaInboxRow): DecisionPayload | null {
  const payload = item.payload as DecisionPayload | null;
  return payload && payload.type === "materials-decision" && payload.decisionId ? payload : null;
}

/** 一处出处的写法：“1.2 亿元”“87 家”“星河科技”。 */
function displayOf(value: number | null, text: string | null, unit: string | null, currency: string | null): string {
  if (text !== null) return text;
  if (value === null) return "";
  if (unit === "%") return `${String(Number(value.toFixed(1)))}%`;
  const money = currency && !["CNY", "元", "%"].includes(currency) ? `${String(Number(value.toFixed(2)))} ${currency}` : `${String(Number(value.toFixed(2)))} ${unit ?? ""}`;
  return money.trim();
}

/** 写进事实库的一句话：“营业收入（2024）为 9,870 万元（定论）”。 */
function factSentence(itemName: string, period: string, display: string): string {
  return `${itemName}${period ? `（${period}）` : ""}：${display}（资料整理定论）`;
}

export class MaterialsInboxHandler implements FaInboxKindHandler {
  readonly kinds = ["fact"] as const;

  constructor(private readonly db: GatewayDatabase, private readonly now: () => Date = () => new Date()) {}

  assertConfirmable(item: FaInboxRow): void {
    const payload = payloadOf(item);
    if (!payload) return;
    const decision = this.db.select().from(faMaterialDecisions).where(eq(faMaterialDecisions.id, payload.decisionId!)).get();
    if (!decision) throw new FaWorkbenchError(`materials_decision_missing:${payload.decisionId!}`);
  }

  confirm(item: FaInboxRow, confirmedBy: string, edits: Record<string, unknown>, _source: FaWriteSource): { writes: Record<string, unknown> | null } {
    const payload = payloadOf(item);
    if (!payload) throw new FaWorkbenchError(`inbox_kind_unconfirmable:${item.kind}`);
    const decision = this.db.select().from(faMaterialDecisions).where(eq(faMaterialDecisions.id, payload.decisionId!)).get();
    if (!decision) throw new FaWorkbenchError(`materials_decision_missing:${payload.decisionId!}`);

    // 选一处，或者自己填一个值。都不给就是没得选。
    const evidenceId = typeof edits.evidenceId === "string" ? edits.evidenceId : null;
    const customValue = typeof edits.value === "number" ? edits.value : null;
    const customText = typeof edits.text === "string" ? edits.text.trim() : null;
    let value: number | null = null;
    let text: string | null = null;
    let unit: string | null = null;
    let currency: string | null = null;
    let chosenEvidenceId: string | null = null;
    let display: string;
    if (evidenceId) {
      const evidence = this.db.select().from(faMaterialEvidences)
        .where(and(eq(faMaterialEvidences.id, evidenceId), eq(faMaterialEvidences.roomId, item.projectRoomId))).get();
      if (!evidence) throw new FaWorkbenchError(`materials_evidence_missing:${evidenceId}`);
      value = evidence.value;
      text = evidence.text;
      unit = evidence.unit;
      currency = evidence.currency;
      chosenEvidenceId = evidence.id;
      display = displayOf(value, text, unit, currency);
    } else if (customText !== null && customText !== "") {
      text = customText;
      display = customText;
    } else if (customValue !== null && Number.isFinite(customValue)) {
      value = customValue;
      const first = this.db.select().from(faMaterialEvidences)
        .where(and(eq(faMaterialEvidences.roomId, item.projectRoomId), eq(faMaterialEvidences.itemKey, decision.itemKey)))
        .get();
      unit = first?.unit ?? null;
      currency = first?.currency ?? null;
      display = displayOf(value, null, unit, currency);
    } else {
      throw new FaWorkbenchError(`materials_choice_required:${item.id}`);
    }

    const at = this.now();
    const factContent = writeConfirmedFact(this.db, {
      roomId: item.projectRoomId,
      content: factSentence(decision.itemName, decision.period, display),
      sourceKind: "reality-event",
      sourceId: item.id,
      evidenceGroupKey: `fa-decision:${decision.id}`,
      at,
      verifiedBy: confirmedBy,
      numeric: {
        ...(value !== null ? { value } : {}),
        ...(unit ? { unit } : {}),
        ...(currency ? { currency } : {}),
        ...(decision.period ? { period: decision.period } : {}),
      },
    });

    this.db.transaction((tx) => {
      tx.update(faMaterialDecisions).set({
        status: "decided",
        evidenceId: chosenEvidenceId,
        value,
        text,
        unit,
        currency,
        decidedBy: confirmedBy,
        decidedAt: at,
        updatedAt: at,
      }).where(eq(faMaterialDecisions.id, decision.id)).run();
      const linked = decision.conflictId
        ? this.db.select({ id: faMaterialConflicts.id }).from(faMaterialConflicts).where(eq(faMaterialConflicts.id, decision.conflictId)).get()?.id ?? null
        : null;
      if (linked) {
        tx.update(faMaterialConflicts).set({
          status: "resolved",
          resolution: { evidenceId: chosenEvidenceId, value, text, decidedBy: confirmedBy, decidedAt: at.toISOString() },
          updatedAt: at,
        }).where(eq(faMaterialConflicts.id, linked)).run();
      }
    });
    return {
      writes: {
        decisionId: decision.id,
        itemKey: decision.itemKey,
        period: decision.period,
        display,
        factContent,
        factGroupKey: `fa-decision:${decision.id}`,
      },
    };
  }

  reject(item: FaInboxRow, _confirmedBy: string): { writes: Record<string, unknown> | null } {
    const payload = payloadOf(item);
    if (!payload) return { writes: null };
    const decision = this.db.select().from(faMaterialDecisions).where(eq(faMaterialDecisions.id, payload.decisionId!)).get();
    if (!decision) return { writes: null };
    const at = this.now();
    this.db.transaction((tx) => {
      // 这一条撤掉，不再进“等你确认”；冲突还在，界面上照样看得到。
      tx.delete(faMaterialDecisions).where(eq(faMaterialDecisions.id, decision.id)).run();
      if (payload.conflictId) {
        tx.update(faMaterialConflicts).set({ inboxItemId: null, updatedAt: at }).where(eq(faMaterialConflicts.id, payload.conflictId)).run();
      }
    });
    return { writes: { decisionId: decision.id, itemKey: decision.itemKey, dismissed: true } };
  }
}