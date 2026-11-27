/**
 * FA 待确认队列的行类型。单独成文件，避免服务与内容解析互相引用。
 */
import type { faInboxItems } from "../../infrastructure/database/schema.js";

export type FaInboxRow = typeof faInboxItems.$inferSelect;
export type FaInboxKind = FaInboxRow["kind"];
export type FaInboxTier = FaInboxRow["tier"];
export type FaInboxStatus = FaInboxRow["status"];

export interface FaInboxCreateInput {
  kind: FaInboxKind;
  tier: Exclude<FaInboxTier, "auto">;
  title: string;
  meta?: string | null;
  occurredAt?: Date;
  projectRoomId: string;
  institutionRoomId?: string | null;
  personRoomId?: string | null;
  sourceRef?: string | null;
  payload: Record<string, unknown>;
}
