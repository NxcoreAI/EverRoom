/**
 * 云盘工具接到应用里的助手（pi 运行时）上。工具定义和 MCP 端点是同一份。
 * 只在 FA 工作台的对话里出现。项目作用域的工具靠运行绑定的房间换项目编号。
 */
import type { StartRuntimeRunInput } from "@nxcore/agent-runtime";
import type { PiAgentRuntimeTool, PiAgentRuntimeToolResult } from "@nxcore/agent-runtime-pi";
import { isFaRun } from "../fa-data-mcp/scope.js";
import type { CloudDriveService } from "./service.js";
import { CLOUD_DRIVE_TOOLS, executeCloudDriveTool } from "./tools.js";

const READ_ONLY_TOOLS = new Set(["cloud_drive_status", "cloud_drive_list", "cloud_drive_mount_info", "cloud_drive_images"]);

export function createCloudDrivePiTools(service: CloudDriveService): PiAgentRuntimeTool[] {
  return CLOUD_DRIVE_TOOLS.map((definition) => ({
    name: definition.name,
    label: definition.title,
    description: definition.description,
    parameters: definition.inputSchema,
    executionMode: READ_ONLY_TOOLS.has(definition.name) ? ("parallel" as const) : ("sequential" as const),
    when: (input: StartRuntimeRunInput): boolean => isFaRun(input),
    execute: async (input: StartRuntimeRunInput, params: Record<string, unknown>): Promise<PiAgentRuntimeToolResult> => {
      const outcome = await executeCloudDriveTool(service, definition.name, params, {
        kind: "run",
        roomId: input.roomId ?? null,
        runId: input.runId,
      });
      // 失败时把错误码带给运行时：轨迹里不再把失败显示成“已完成”。
      return outcome.ok ? { content: outcome.text } : { content: outcome.text, details: { ok: false, code: outcome.code, retryable: outcome.retryable } };
    },
  }));
}
