/** FA 资料整理：各处共用的类型。 */
import type { Basis } from "./numbers.js";
import type { ConflictKind } from "./conflicts.js";
import type { EvidenceKind } from "./extract.js";

export interface MaterialFileRef {
  fileEntryId: string;
  fileVersionId: string | null;
  fileName: string;
  contentHash: string;
}

/** 一次整理里某份文件的情况。 */
export interface FileOutcome {
  fileEntryId: string;
  fileName: string;
  status: "parsed" | "reused" | "failed";
  evidences: number;
  warnings: string[];
  error?: string;
}

export interface RunStats {
  files: number;
  /** 真正读了内容的有几份；读不了的（格式不支持、旧邮件这类）不算。 */
  read: number;
  /** 归到项目名下但没有读的份数。 */
  skipped: number;
  parsed: number;
  reused: number;
  failed: number;
  evidences: number;
  conflicts: number;
  /** 这台机器上没开模型时，没归类的说法有多少个。 */
  unlabeled: number;
}

/** 读视图里的一个数据项（一期一个数）。 */
export interface DataItemView {
  itemKey: string;
  itemName: string;
  groupKey: string;
  groupName: string;
  kind: EvidenceKind;
  period: string;
  basis: Basis | "unknown";
  /** 定下来用的值和它的出处。没有定论时是空的。 */
  value: number | null;
  text: string | null;
  unit: string | null;
  currency: string | null;
  approx: boolean;
  decided: boolean;
  decidedBy: string | null;
  /** 几处资料都有、数目一致的那个值（没有定论时给人看）。 */
  consensus: boolean;
  hasConflict: boolean;
  sources: Array<{
    evidenceId: string;
    fileId: string;
    fileName: string;
    place: string;
    locator: string;
    part: string;
    quote: string;
    value: number | null;
    text: string | null;
    unit: string | null;
    currency: string | null;
    approx: boolean;
  }>;
}

export interface ConflictView {
  id: string;
  kind: ConflictKind;
  itemKey: string;
  itemName: string;
  period: string;
  title: string;
  summary: string;
  status: "open" | "resolved" | "dismissed";
  inboxItemId: string | null;
  detail: Record<string, unknown>;
  sides: Array<Record<string, unknown>>;
}

export interface GapView {
  key: string;
  kind: "material" | "item";
  title: string;
  detail: string;
  /** 点过“确实没有”的时间。 */
  markedAt: string | null;
}

export interface WebCheckView {
  id: string;
  subject: string;
  itemKey: string;
  itemName: string;
  class: "match" | "mismatch" | "web_only" | "internal_only";
  webValue: string;
  internalValue: string;
  url: string | null;
  title: string | null;
  siteName: string | null;
  quote: string;
  publishedAt: string | null;
  retrievedAt: string;
}

export interface MaterialsSummary {
  roomId: string;
  state: "never" | "queued" | "running" | "ready" | "failed";
  lastRun: {
    id: string;
    status: "queued" | "running" | "done" | "failed";
    trigger: string;
    stats: RunStats;
    error: string | null;
    finishedAt: string | null;
  } | null;
  counts: { files: number; evidences: number; conflicts: number; decisions: number; gaps: number; web: number };
  items: DataItemView[];
  conflicts: ConflictView[];
  gaps: GapView[];
  web: WebCheckView[];
}