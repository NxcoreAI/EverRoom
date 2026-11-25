/**
 * 思考占满输出预算的识别与恢复提示。
 *
 * 带默认思考的模型可能把整段输出预算（max_tokens）花在思考上：正文和工具调用一个
 * 都没发出就以 length 收尾（2026-11-25 两次 BP PPT 运行的最后一轮都是
 * output=8192、reasoning=8192）。pi 对此不做处理，整轮直接判失败——它只管另外两种
 * length：带工具调用时让模型重发，输出没到模型预算上限时压缩上下文后重试一次。
 *
 * 恢复不放大输出预算：这里的预算是模型的整段输出预算，放大后可能超过上游上限，
 * 最坏还要多等几倍的时间。改为在同一 run 内追加一轮纠偏，让模型直接执行。
 */
export interface OutputLimitMessageLike {
  stopReason: string;
  usage?: { reasoning?: number };
  content: unknown;
}

/**
 * 追加恢复轮时发给模型的纠偏提示。不写「基于已有思考」：pi-ai 发请求时会跳过没有
 * 正文也没有工具调用的 assistant 消息，模型看不到被截断的那段思考。
 */
export const OUTPUT_LIMIT_RECOVERY_TEXT = [
  "上一条回复把输出预算全部花在了思考上，还没有给出任何正文或工具调用，就被输出上限截断了。",
  "不要从头重新分析或规划，也不要展开长篇思考。",
  "直接根据对话里已有的信息执行下一步：需要工具就立即发起工具调用，否则直接给出最终答复。",
].join("");

/**
 * 模型回复是否「思考占满输出预算」：以 length 收尾，预算花在了思考上，正文和工具
 * 调用都是空；没有模型回复时为 false。思考的证据取内容块，或用量里显式的思考
 * token 数；两者都没有的空回复不算——那更像是上下文占满窗口、上游没留出输出
 * 空间，纠偏帮不上忙。
 */
export function isThinkingOnlyOutputLimit(message: OutputLimitMessageLike | undefined): boolean {
  if (!message || message.stopReason !== "length" || !Array.isArray(message.content)) return false;
  let thought = false;
  for (const block of message.content) {
    if (!block || typeof block !== "object") continue;
    const record = block as { type?: unknown; text?: unknown; thinking?: unknown };
    if (record.type === "toolCall") return false;
    if (record.type === "text" && typeof record.text === "string" && record.text.trim().length > 0) return false;
    if (record.type === "thinking" && typeof record.thinking === "string" && record.thinking.trim().length > 0) {
      thought = true;
    }
  }
  return thought || (message.usage?.reasoning ?? 0) > 0;
}
