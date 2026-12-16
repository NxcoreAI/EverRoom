import type {
  PiAgentRuntimeTool,
  PiAgentRuntimeToolResult,
} from "@nxcore/agent-runtime-pi";
import type { StartRuntimeRunInput } from "@nxcore/agent-runtime";
import { isFaRun } from "../fa-data-mcp/scope.js";
import { requestsDocumentModification } from "../agent/document-intent.js";
import {
  documentToolErrorPayload,
  type DocumentMcpHost,
  type DocumentMcpToolResult,
} from "./mcp-host.js";

const EXTERNAL_SERVICE_REQUEST = /(?:Gmail|GitHub|Notion|Google\s*Drive|Slack|Dropbox|Outlook|日历|邮件|邮箱|云盘|第三方服务|OAuth)/iu;
const EXPLICIT_EXTERNAL_SAAS_REQUEST = /(?:Gmail|GitHub|Notion|Google\s*Drive|Slack|Dropbox|Outlook|第三方服务|OAuth)/iu;
const EXPLICIT_EVERROOM_DOCUMENT_TARGET = /(?:(?:EverRoom|NxCore|Context\s*Room|ContextRoom|某个\s*Room|指定\s*Room|Room|房间).{0,24}(?:文档|文件|页面)|(?:文档|文件|页面).{0,24}(?:EverRoom|NxCore|Context\s*Room|ContextRoom|Room|房间)|(?:保存|写入|存入|落盘|创建).{0,24}(?:EverRoom|NxCore|Context\s*Room|ContextRoom|Room|房间))/iu;
const DOCUMENT_ROUTE_MISMATCH = "Context Room tool route mismatch";
class DocumentRouteMismatchError extends Error {
  constructor() {
    super(`${DOCUMENT_ROUTE_MISMATCH}: the user explicitly requested an external connected service. Use connector_search and the connector workflow; do not list or write Context Rooms.`);
    this.name = "DocumentRouteMismatchError";
  }
}

function toPiResult(result: DocumentMcpToolResult): PiAgentRuntimeToolResult {
  const texts: string[] = [];
  const images: Array<{ data: string; mimeType: string }> = [];
  for (const item of result.content) {
    if (item.type === "text") {
      texts.push(item.text);
    } else if (item.type === "image") {
      images.push({ data: item.data, mimeType: item.mimeType });
    }
  }
  return {
    content: texts.join("\n"),
    ...(images.length > 0 ? { images } : {}),
    details: result.structuredContent,
  };
}

export function createDocumentPiTools(host: DocumentMcpHost): PiAgentRuntimeTool[] {
  return createDocumentPiToolsWithRoomBindings(host, new Map());
}

export function createDocumentPiToolsWithRoomBindings(
  host: DocumentMcpHost,
  routedRoomByRun: Map<string, string>,
): PiAgentRuntimeTool[] {
  return host.listTools().map((definition) => ({
    name: definition.name,
    label: definition.title,
    description: definition.description,
    parameters: definition.inputSchema,
    promptSnippet: definition.title,
    promptGuidelines: [definition.description],
    executionMode: "sequential",
    execute: async (input, params) => {
      const originalPrompt = input.originalPrompt ?? input.prompt;
      const isRoomDocumentTool = definition.name.startsWith("context_room_") || definition.name === "route_mindmap_finalize";
      const externalPattern = isFaRun(input) ? EXPLICIT_EXTERNAL_SAAS_REQUEST : EXTERNAL_SERVICE_REQUEST;
      if (isRoomDocumentTool && externalPattern.test(originalPrompt) && !EXPLICIT_EVERROOM_DOCUMENT_TARGET.test(originalPrompt)) {
        throw new DocumentRouteMismatchError();
      }
      try {
        const requestedRoomId = typeof params.roomId === "string" ? params.roomId.trim() : "";
        const previouslyRoutedRoomId = routedRoomByRun.get(input.runId);
        const fixedRoomId = input.roomId ?? previouslyRoutedRoomId ?? null;
        if (requestedRoomId && fixedRoomId && requestedRoomId !== fixedRoomId) {
          throw new Error("ROOM_SELECTION_MISMATCH: The document target differs from the Room already bound to this run");
        }
        let roomId = fixedRoomId;
        if (definition.name === "context_room_write_begin" && !roomId) {
          // availableRooms 是开跑快照：同一 run 内 context_room_create 新建的房间
          // 不在其中，须以实时注册表兜底，否则新建房间的首次写入被误拒。
          const roomKnown = input.availableRooms?.some((room) => room.id === requestedRoomId)
            || host.roomExists(requestedRoomId);
          if (!roomKnown) {
            throw new Error("ROOM_SELECTION_REQUIRED: Choose one valid Room from available_rooms or call context_room_list");
          }
          roomId = requestedRoomId;
        }
        const result = await host.callTool(
          definition.name,
          params,
          {
            agentSessionId: input.sessionId,
            runId: input.runId,
            roomId,
            availableRooms: input.availableRooms ?? [],
            ...(input.activeDocument ? { activeDocument: input.activeDocument } : {}),
            ...(input.activeFile ? { activeFile: input.activeFile } : {}),
          },
        );
        // document_list 的 selectionRequired 是桌面端“选择要编辑的文档”卡片的唯一
        // 触发源；运行本身没有改/写文档诉求时（模型顺路列文档很常见）一律压掉，
        // 否则离开文档页后旧工具结果会把空卡片顶回智能区。
        if (definition.name === "context_room_document_list" && result.structuredContent.selectionRequired === true) {
          const promptText = String(input.originalPrompt ?? input.prompt ?? "");
          if (!requestsDocumentModification(promptText)) {
            const payload = { ...result.structuredContent, selectionRequired: false };
            return {
              content: JSON.stringify(payload),
              details: payload,
            };
          }
        }
        if (definition.name === "context_room_write_begin") {
          const selectedRoomId = typeof result.structuredContent.roomId === "string"
            ? result.structuredContent.roomId
            : roomId;
          if (selectedRoomId) routedRoomByRun.set(input.runId, selectedRoomId);
        } else if (definition.name === "context_room_write_commit" || definition.name === "context_room_write_abort") {
          routedRoomByRun.delete(input.runId);
        }
        return toPiResult(result);
      } catch (error) {
        throw new Error(JSON.stringify(documentToolErrorPayload(error)), { cause: error });
      }
    },
    classifyFailure: (error: unknown, _input: StartRuntimeRunInput, _params: Record<string, unknown>) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!(error instanceof DocumentRouteMismatchError) && !message.includes(DOCUMENT_ROUTE_MISMATCH)) return null;
      return {
        category: "route_mismatch",
        recoverable: true,
        recommendedTool: "connector_search",
        instruction: "Use the external service named in the original user request. Do not call any context_room_* tool unless the user explicitly names 谦恒资本, Context Room, or a Room as the destination.",
        retryKey: "external-service-to-context-room",
        maxAttempts: 1,
      };
    },
  }));
}
