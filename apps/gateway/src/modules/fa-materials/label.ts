/**
 * 给没归类的说法归类：拿数据项目录（名字、叫法）和资料里的说法一起交给助手，
 * 让它说每个说法对应目录里的哪一项（或者说不属于任何一项）。
 *
 * 只有助手能用模型。没配模型时调用方根本不建这个函数，全部按规则归类。
 * 回答的格式：一行一个，“说法<TAB>数据项的键”，不属于任何一项的键写 0。
 */
import { FA_DATA_ITEMS } from "./catalog.js";

/** 一次问多少条。太多助手答不全，太少调用多。 */
const BATCH = 60;

export function labelPrompt(labels: string[]): string {
  const catalog = FA_DATA_ITEMS.map((item) => `${item.key}\t${item.name}\t${item.aliases.slice(0, 8).join("、")}`).join("\n");
  return [
    "你是资料助手。下面是一份数据项目录，和一批从投资资料里找到、还没归类的说法。",
    "请判断每个说法说的是目录里的哪一项。只输出对应关系，一行一条，格式：说法<TAB>数据项的键。",
    "不属于任何一项的，键写 0。看不清、拿不准的也写 0。不要输出别的字。",
    "",
    "数据项目录（键<TAB>名字<TAB>常见叫法）：",
    catalog,
    "",
    "要归类的说法：",
    ...labels,
  ].join("\n");
}

/** 把助手的回答拆成“说法 → 键”。键不存在的当 0。 */
export function parseLabels(answer: string): Array<{ label: string; item: string | null }> {
  const valid = new Set(FA_DATA_ITEMS.map((item) => item.key));
  const out: Array<{ label: string; item: string | null }> = [];
  for (const line of answer.split(/\r?\n/u)) {
    const match = /^\s*(.+?)\s*\t\s*([a-z][a-z0-9_.]*|0)\s*$/u.exec(line);
    if (!match) continue;
    out.push({ label: match[1]!, item: match[2] === "0" || !valid.has(match[2]!) ? null : match[2]! });
  }
  return out;
}

export function chunks<T>(items: T[], size = BATCH): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

export interface LabelRecogniser {
  (labels: string[]): Promise<Array<{ label: string; item: string | null }>>;
}

/** 用助手的一次调用做一个归类函数。invoke 是 invokeAgent 包好的那一条。 */
export function createLabelRecogniser(invoke: (prompt: string) => Promise<string>): LabelRecogniser {
  return async (labels) => {
    const results: Array<{ label: string; item: string | null }> = [];
    for (const batch of chunks(labels)) {
      try {
        const answer = await invoke(labelPrompt(batch));
        results.push(...parseLabels(answer));
      } catch {
        // 这一批没答上：留作没归类，不影响别的。
      }
    }
    return results;
  };
}