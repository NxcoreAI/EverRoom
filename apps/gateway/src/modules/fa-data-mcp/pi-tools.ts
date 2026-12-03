/**
 * FA 数据工具接到应用里的助手（pi 运行时）上。
 * 工具定义和 MCP 端点是同一份。只在 FA 工作台的对话里出现，别的对话里不加载。
 */
import type { StartRuntimeRunInput } from "@nxcore/agent-runtime";
import type { PiAgentRuntimeTool, PiAgentRuntimeToolResult } from "@nxcore/agent-runtime-pi";
import type { FaDataMcpHost } from "./host.js";
import { textOf } from "./result.js";
import { isFaRun } from "./scope.js";

export function callerOfRun(input: StartRuntimeRunInput) {
  return {
    kind: "run" as const,
    sessionId: input.sessionId,
    ...(input.runId ? { runId: input.runId } : {}),
    roomId: input.roomId ?? null,
    pageLabel: input.pageLabel,
    prompt: input.originalPrompt ?? input.prompt,
  };
}

/** 每条运行都带上的使用规矩：有些事只能用专门的工具做，不许绕着通用工具自己拼。 */
const PROMPT_GUIDELINES: Readonly<Record<string, readonly string[]>> = {
  fa_investor_match: [
    "找投资人候选人、问「还能推给谁」「哪些机构没接触过」「这家适不适合」时，一律用 fa_investor_match 一次出整个项目的名单。",
    "不要用 fa_list 逐页翻机构或投资人自己筛：机构库有七百多家，逐条查又慢，口径也会和上次对不上。",
  ],
};

export function createFaDataPiTools(host: FaDataMcpHost): PiAgentRuntimeTool[] {
  return host.listTools().map((definition) => ({
    name: definition.name,
    label: definition.title,
    description: definition.description,
    parameters: definition.inputSchema,
    ...(PROMPT_GUIDELINES[definition.name] ? { promptGuidelines: [...PROMPT_GUIDELINES[definition.name]!] } : {}),
    executionMode: definition.annotations.readOnlyHint ? "parallel" as const : "sequential" as const,
    // 页面标签以 "FA " 开头的是 FA 工作台的对话。只给首页的工具，在绑定了房间的项目对话里不给。
    when: (input: StartRuntimeRunInput): boolean => isFaRun(input) && !(definition.generalOnly && Boolean(input.roomId)),
    execute: async (input: StartRuntimeRunInput, params: Record<string, unknown>): Promise<PiAgentRuntimeToolResult> => {
      const result = await host.callTool(definition.name, params, callerOfRun(input));
      // 正文已经在 content 里；details 给界面的事件用，不再带一份正文。
      const { text: _text, ...details } = result;
      return { content: textOf(result), details };
    },
  }));
}
