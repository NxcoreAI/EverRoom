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

export function createFaDataPiTools(host: FaDataMcpHost): PiAgentRuntimeTool[] {
  return host.listTools().map((definition) => ({
    name: definition.name,
    label: definition.title,
    description: definition.description,
    parameters: definition.inputSchema,
    executionMode: definition.annotations.readOnlyHint ? "parallel" as const : "sequential" as const,
    // 页面标签以 "FA " 开头的是 FA 工作台的对话。只给总助手的工具，在绑定了房间的项目对话里不给。
    when: (input: StartRuntimeRunInput): boolean => isFaRun(input) && !(definition.generalOnly && Boolean(input.roomId)),
    execute: async (input: StartRuntimeRunInput, params: Record<string, unknown>): Promise<PiAgentRuntimeToolResult> => {
      const result = await host.callTool(definition.name, params, callerOfRun(input));
      // 正文已经在 content 里；details 给界面的事件用，不再带一份正文。
      const { text: _text, ...details } = result;
      return { content: textOf(result), details };
    },
  }));
}
