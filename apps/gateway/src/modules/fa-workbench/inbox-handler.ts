/**
 * 待确认队列的扩展点。新的条目种类不改 FaInboxService 的分派，在这里登记一个处理器。
 * 队列自己管状态（待确认、已确认、已驳回）和“已处理”的列表；处理器只管这种条目确认或驳回时写什么。
 */
import type { FaWriteSource } from "../fa-data/rules.js";
import type { FaInboxRow } from "./inbox-types.js";

export interface FaInboxApplyResult {
  /** 写了什么，记在条目上，界面的“已处理”里能看到。没有写是 null。 */
  writes: Record<string, unknown> | null;
}

export interface FaInboxKindHandler {
  readonly kinds: readonly FaInboxRow["kind"][];
  /** edits 是确认时带的取舍，形状由处理器自己定。抛 FaWorkbenchError 时这一条留在待确认。 */
  confirm(item: FaInboxRow, confirmedBy: string, edits: Record<string, unknown>, source: FaWriteSource): FaInboxApplyResult;
  reject(item: FaInboxRow, confirmedBy: string): FaInboxApplyResult;
  /** 批量确认以前先问一句：这一条现在能不能确认。不能就抛 FaWorkbenchError。 */
  assertConfirmable?(item: FaInboxRow): void;
}
