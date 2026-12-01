import { join } from "node:path";
import { FakeAgentRuntime } from "@nxcore/agent-runtime/testing";
import {
  PiAgentRuntime,
  type PiAgentRuntimeTool,
  type RoomMemorySearch,
  type RoomMemorySnapshot,
} from "@nxcore/agent-runtime-pi";
import { UnconfiguredAgentRuntime, type AgentRuntime } from "@nxcore/agent-runtime";
import { bundledAgentDefinitionsDir, type GatewayConfig } from "../../config.js";
import type { DocumentMcpHost } from "../documents/mcp-host.js";
import { createDocumentPiToolsWithRoomBindings } from "../documents/pi-tools.js";
import { SLIDES_TOOL_NAMES } from "../documents/capabilities/office-plugin.js";
import { createOpenConnectorPiTools } from "@nxcore/connectors-module/open-connector-tools.js";
import type { FormatMappingService } from "../connectors/format-mapping-service.js";
import type { ConnectorManager } from "@nxcore/connectors-module/manager.js";
import type { DiaryAgentGenerator } from "../diary/agent-generator.js";
import { createWebSearchPiTools } from "./web-search-tools.js";
import { createLiteDelegatePiTools } from "./lite-delegate-tools.js";
import { OpenAiCompletionAgentRuntime } from "./openai-completion-runtime.js";
import { AgentResolver, BUILTIN_AGENT_IDS, type AgentDefinition } from "./resolver.js";
import type { AgentDebugTraceStore } from "../agent-debug/trace-store.js";
import { loadBuiltinAgentBundle } from "./builtin-bundles.js";
import type { ExternalCallBudgetService } from "../external-calls/service.js";

export interface AgentRuntimeIntegrationOptions {
  tools?: readonly PiAgentRuntimeTool[];
  agentResolver?: AgentResolver;
  externalCalls?: ExternalCallBudgetService;
  /** 会话级 Room wiki 解析（plan §6.1 resolveKnowledge），knowledge 模块注入。 */
  resolveKnowledgeWikiIds?: (input: {
    runId: string;
    sessionId: string;
    runtimeSessionRef: string | null;
    prompt: string;
    pageLabel: string;
    roomId: string | null;
  }) => Promise<string[]>;
  /** 限定 Room 记忆注入：run 绑定 Room 时取该 Room 的甄选记忆快照（memory 模块注入）。 */
  resolveRoomMemories?: (input: {
    runId: string;
    sessionId: string;
    runtimeSessionRef: string | null;
    prompt: string;
    pageLabel: string;
    roomId: string | null;
  }) => Promise<RoomMemorySnapshot[]>;
  /** memory_search 的 room_id 过滤（Room 绑定记忆快照内检索）。 */
  roomMemorySearch?: RoomMemorySearch;
}

function agentDirectories(config: GatewayConfig, agentId: string) {
  const root = join(config.dataDir, "agent", "runtimes", agentId);
  return {
    root,
    sessionsDir: join(root, "sessions"),
    workingDirectory: join(root, "workspace"),
    agentDirectory: join(root, "config"),
  };
}

function definition(config: GatewayConfig, input: Omit<AgentDefinition, "configDirectory" | "kind">): AgentDefinition {
  return {
    ...input,
    configDirectory: agentDirectories(config, input.id).agentDirectory,
    kind: "builtin",
  };
}

function builtin(id: (typeof BUILTIN_AGENT_IDS)[keyof typeof BUILTIN_AGENT_IDS]) {
  return loadBuiltinAgentBundle(bundledAgentDefinitionsDir(), id);
}

/**
 * pi 配置四要素齐全才算可用（与 runtime-config 的 isPrimaryConfigured 同判据）。
 * 未配置（pi 模式 + env 全空 + runtime config 尚未保存）返回占位 runtime，
 * 见各工厂的降级分支。
 */
export function isPiRuntimeConfigured(
  pi: { provider: string; model: string; baseUrl: string; apiKey: string } | null | undefined,
): boolean {
  return Boolean(pi && pi.provider && pi.model && pi.baseUrl && pi.apiKey);
}

function withAgentDirectories(
  config: GatewayConfig,
  agentId: string,
  pi: NonNullable<GatewayConfig["pi"]>,
): NonNullable<GatewayConfig["pi"]> {
  const directories = agentDirectories(config, agentId);
  return {
    ...pi,
    runtimeId: `pi:${agentId}`,
    sessionsDir: directories.sessionsDir,
    workingDirectory: directories.workingDirectory,
    agentDirectory: directories.agentDirectory,
  };
}

export function createAgentRuntime(
  config: GatewayConfig,
  mcpHost: DocumentMcpHost,
  knowledge?: AgentRuntimeIntegrationOptions,
): AgentRuntime {
  return createUserFacingRuntime(config, mcpHost, knowledge, BUILTIN_AGENT_IDS.primary, config.pi, true)
    ?? new UnconfiguredAgentRuntime(BUILTIN_AGENT_IDS.primary);
}

/**
 * 用户档 runtime 统一装配（main / main-direct / main-lite 共用）：
 * 同一 primary 人设 bundle、同套工具（文档/连接器/联网搜索/knowledge），
 * 差异仅在 pi 配置与 lite 委派工具。返回 null＝该 pi 未配置（调用方
 * 决定占位或跳过注册）。
 */
function createUserFacingRuntime(
  config: GatewayConfig,
  mcpHost: DocumentMcpHost,
  knowledge: AgentRuntimeIntegrationOptions | undefined,
  agentId: string,
  pi: GatewayConfig["pi"],
  liteDelegate: boolean,
): AgentRuntime | null {
  if (config.agentRuntime === "fake") return new FakeAgentRuntime();
  if (!pi || !isPiRuntimeConfigured(pi)) return null;
  const bundle = builtin(BUILTIN_AGENT_IDS.primary);
  const directories = agentDirectories(config, agentId);
  const routedRoomByRun = new Map<string, string>();
  return new PiAgentRuntime({
    ...withAgentDirectories(config, agentId, pi),
    bashSandbox: {
      allowedRoots: [directories.workingDirectory],
      timeoutMs: 30_000,
    },
    runtimeRole: "user-facing",
    skillsEnabled: true,
    skillPrompts: bundle.skillPrompts,
    systemPrompt: bundle.systemPrompt,
  }, {
    tools: [
      ...(knowledge?.tools ?? []),
      // PPT 四件套归 slides 子代理独占（create：slides-planner 方案 → slides-builder 落页；
      // edit：slides-builder 直改）：用户档（main/main-direct/main-lite）
      // 剔除，改走 slides_draft 调度；doc-writer 消费点另有 allowlist 不受影响。
      ...createDocumentPiToolsWithRoomBindings(mcpHost, routedRoomByRun)
        .filter((tool) => !(SLIDES_TOOL_NAMES as readonly string[]).includes(tool.name)),
      // 会话门控：cliConnector 恒在场（create-server 归一化），baseUrl 空 =
      // 登出态，不暴露 oo 工具；会话热更新后经 hotReloadAgentRuntimes 重建。
      ...(config.cliConnector?.baseUrl
        ? createOpenConnectorPiTools(config.cliConnector, undefined, knowledge?.externalCalls)
        : []),
      ...(config.webSearch && knowledge?.agentResolver
        ? createWebSearchPiTools(knowledge.agentResolver, knowledge.externalCalls)
        : []),
      // Smart 档专属：轻量模型可用时才暴露委派工具（primary/lite 档不挂）。
      ...(liteDelegate && knowledge?.agentResolver && isPiRuntimeConfigured(config.litePi)
        ? createLiteDelegatePiTools(knowledge.agentResolver)
        : []),
    ],
    promptGuidelines: mcpHost.capabilities.promptGuidelines(),
    ...(knowledge?.resolveKnowledgeWikiIds
      ? { resolveKnowledgeWikiIds: knowledge.resolveKnowledgeWikiIds }
      : {}),
    ...(knowledge?.resolveRoomMemories
      ? { resolveRoomMemories: knowledge.resolveRoomMemories }
      : {}),
    ...(knowledge?.roomMemorySearch
      ? { roomMemorySearch: knowledge.roomMemorySearch }
      : {}),
    onRunFinished: async (input, outcome) => {
      routedRoomByRun.delete(input.runId);
      await mcpHost.finishAgentRun(input.sessionId, outcome, input.runId);
    },
    ...(knowledge?.externalCalls
      ? {
          executeMcpCall: (input, tool, invoke) => knowledge.externalCalls!.execute("MCP", tool, {
            source: "agent",
            runId: input.runId,
            correlationId: input.sessionId,
          }, async (markDispatched) => {
            markDispatched();
            return invoke();
          }),
        }
      : {}),
  });
}

export function createBackgroundAgentRuntime(config: GatewayConfig): AgentRuntime {
  const bundle = builtin(BUILTIN_AGENT_IDS.transcriptionSummary);
  if (config.agentRuntime === "fake") return new FakeAgentRuntime();
  // 转写总结有独立模型档（transcriptionSummaryPi）；段未配置时回退 background。
  const tier = isPiRuntimeConfigured(config.transcriptionSummaryPi)
    ? config.transcriptionSummaryPi!
    : config.backgroundPi;
  if (!isPiRuntimeConfigured(tier)) {
    return new UnconfiguredAgentRuntime(BUILTIN_AGENT_IDS.transcriptionSummary);
  }
  const { memory: _memory, ...pi } = tier!;
  return new PiAgentRuntime({
    ...withAgentDirectories(config, BUILTIN_AGENT_IDS.transcriptionSummary, pi),
    // 后台总结是机器对机器 JSON 提取：不继承 primary 的 reasoning——
    // 推理既白烧输出预算（长转写 JSON 更易 maxTokens 截断），且部分代理
    // （litellm anthropic 协议）直接拒绝 reasoning_effort 参数。
    reasoning: "off",
    runtimeRole: "internal",
    skillsEnabled: true,
    skillPrompts: bundle.skillPrompts,
    systemPrompt: bundle.systemPrompt,
  });
}

/**
 * ingest 过滤器专用 Runtime（ingest-filter-agent-plan §4.2）：
 * 独立目录（ingest-filter 子目录），memory + knowledge 集成但**只读工具**——
 * memory_search / wiki_search / wiki_read，无任何写路径，无 bash，无内置工具。
 *
 * 记忆隔离（§4.1）由装配与 run 侧共同保证：这里不给 mcp、不给写工具；
 * filter-agent.ts 的 run 显式传 captureMemory/recallMemory 双 false。
 * 与 background runtime（显式剥 memory）不同：过滤器需要只读记忆检索。
 */
export function createIngestFilterAgentRuntime(
  config: GatewayConfig,
  resolveWikiIds?: (input: { roomId: string | null }) => Promise<string[]>,
): AgentRuntime | null {
  if (config.agentRuntime === "fake" || !isPiRuntimeConfigured(config.backgroundPi)) return null;
  const bundle = builtin(BUILTIN_AGENT_IDS.ingestFilter);
  const { mcp: _mcp, ...pi } = config.backgroundPi!;
  return new PiAgentRuntime({
    ...pi,
    includeBashTool: false,
    builtinTools: [],
    maxToolCallsPerRun: config.ingestFilter.maxToolCalls,
    runtimeRole: "internal",
    // 过滤器输出是给程序 JSON.parse 的：必须挂机器对机器的 bundle 人设，
    // 否则落到默认聊天人设（"最终答复要总结"），模型会在数组前后加说明文字
    skillsEnabled: false,
    systemPrompt: bundle.systemPrompt,
    sessionsDir: join(pi.sessionsDir, "ingest-filter"),
    workingDirectory: join(pi.workingDirectory, "ingest-filter"),
    agentDirectory: join(pi.agentDirectory, "ingest-filter"),
  }, resolveWikiIds ? { resolveKnowledgeWikiIds: resolveWikiIds } : {});
}

/** 写作风格定性层的隔离内部 runtime（无工具、无记忆/knowledge，ingest-filter 同款）。 */
export function createWritingStyleRuntime(config: GatewayConfig): AgentRuntime | null {
  if (config.agentRuntime === "fake" || !isPiRuntimeConfigured(config.backgroundPi)) return null;
  const { mcp: _mcp, ...pi } = config.backgroundPi!;
  return new PiAgentRuntime({
    ...pi,
    includeBashTool: false,
    builtinTools: [],
    maxToolCallsPerRun: 1,
    runtimeRole: "internal",
    sessionsDir: join(pi.sessionsDir, "writing-style"),
    workingDirectory: join(pi.workingDirectory, "writing-style"),
    agentDirectory: join(pi.agentDirectory, "writing-style"),
  });
}

/** 文档索引回溯（blockIndexMark）的 LLM 兜底：writing-style 同款隔离内部 runtime。 */
export function createIndexBackfillRuntime(config: GatewayConfig): AgentRuntime | null {
  if (config.agentRuntime === "fake" || !isPiRuntimeConfigured(config.backgroundPi)) return null;
  const { mcp: _mcp, ...pi } = config.backgroundPi!;
  return new PiAgentRuntime({
    ...pi,
    includeBashTool: false,
    builtinTools: [],
    maxToolCallsPerRun: 1,
    runtimeRole: "internal",
    sessionsDir: join(pi.sessionsDir, "index-backfill"),
    workingDirectory: join(pi.workingDirectory, "index-backfill"),
    agentDirectory: join(pi.agentDirectory, "index-backfill"),
  });
}

/** 批量导入归房分类器：index-backfill 同款隔离内部 runtime（无工具、单次调用）。 */
export function createImportClassifierRuntime(config: GatewayConfig): AgentRuntime | null {
  if (config.agentRuntime === "fake" || !isPiRuntimeConfigured(config.backgroundPi)) return null;
  const { mcp: _mcp, ...pi } = config.backgroundPi!;
  return new PiAgentRuntime({
    ...pi,
    includeBashTool: false,
    builtinTools: [],
    maxToolCallsPerRun: 1,
    runtimeRole: "internal",
    sessionsDir: join(pi.sessionsDir, "import-classifier"),
    workingDirectory: join(pi.workingDirectory, "import-classifier"),
    agentDirectory: join(pi.agentDirectory, "import-classifier"),
  });
}

/** 会话标题生成：import-classifier 同款隔离内部 runtime（无工具、单次调用）。 */
export function createSessionTitleRuntime(config: GatewayConfig): AgentRuntime | null {
  if (config.agentRuntime === "fake" || !isPiRuntimeConfigured(config.backgroundPi)) return null;
  const { mcp: _mcp, ...pi } = config.backgroundPi!;
  return new PiAgentRuntime({
    ...pi,
    includeBashTool: false,
    builtinTools: [],
    maxToolCallsPerRun: 1,
    runtimeRole: "internal",
    // 标题是单行机器输出：与 background runtime 同理不继承 primary reasoning。
    reasoning: "off",
    sessionsDir: join(pi.sessionsDir, "session-title"),
    workingDirectory: join(pi.workingDirectory, "session-title"),
    agentDirectory: join(pi.agentDirectory, "session-title"),
  });
}

/** 文档速览（文章级 AI 摘要）：index-backfill 同款隔离内部 runtime（无工具、单次调用）。 */
export function createDocumentOverviewRuntime(config: GatewayConfig): AgentRuntime | null {
  if (config.agentRuntime === "fake" || !isPiRuntimeConfigured(config.backgroundPi)) return null;
  const { mcp: _mcp, ...pi } = config.backgroundPi!;
  return new PiAgentRuntime({
    ...pi,
    includeBashTool: false,
    builtinTools: [],
    maxToolCallsPerRun: 1,
    runtimeRole: "internal",
    sessionsDir: join(pi.sessionsDir, "document-overview"),
    workingDirectory: join(pi.workingDirectory, "document-overview"),
    agentDirectory: join(pi.agentDirectory, "document-overview"),
  });
}

/** 日记使用隔离的 Pi Runtime，只暴露来源清单读取工具。 */
export function createDiaryAgentRuntime(
  config: GatewayConfig,
  generator: DiaryAgentGenerator,
): AgentRuntime | null {
  if (config.agentRuntime === "fake" || !isPiRuntimeConfigured(config.backgroundPi)) return null;
  const bundle = builtin(BUILTIN_AGENT_IDS.diary);
  const { memory: _memory, knowledge: _knowledge, ...pi } = config.backgroundPi!;
  return new PiAgentRuntime({
    ...pi,
    runtimeId: `pi:${BUILTIN_AGENT_IDS.diary}`,
    maxTokens: config.diaryMaxTokens ?? Math.max(pi.maxTokens, 16_384),
    includeBashTool: false,
    maxToolCallsPerRun: 128,
    runtimeRole: "internal",
    skillsEnabled: true,
    skillPrompts: bundle.skillPrompts,
    systemPrompt: bundle.systemPrompt,
    sessionsDir: join(pi.sessionsDir, "diary"),
    workingDirectory: join(pi.workingDirectory, "diary"),
    agentDirectory: join(pi.agentDirectory, "diary"),
  }, { tools: generator.tools() });
}

export function registerDiaryAgent(
  resolver: AgentResolver,
  config: GatewayConfig,
  generator: DiaryAgentGenerator,
): void {
  const bundle = builtin(BUILTIN_AGENT_IDS.diary);
  resolver.register(definition(config, {
    id: BUILTIN_AGENT_IDS.diary,
    name: bundle.name,
    description: bundle.description,
  }), () => createDiaryAgentRuntime(config, generator)
    ?? new UnconfiguredAgentRuntime(BUILTIN_AGENT_IDS.diary));
}

/**
 * 会议前后自动化用的隔离内部 runtime（后台把一场会的转写整理成草稿、给会前简报写要点）：
 * 无工具、单次调用、机器对机器，人设从自己的 bundle 读。档位用后台模型。
 */
export function createFaMeetingRuntime(config: GatewayConfig): AgentRuntime | null {
  if (config.agentRuntime === "fake") return null;
  if (!isPiRuntimeConfigured(config.backgroundPi)) return null;
  const bundle = builtin(BUILTIN_AGENT_IDS.faMeeting);
  const { mcp: _mcp, ...pi } = config.backgroundPi!;
  return new PiAgentRuntime({
    ...withAgentDirectories(config, BUILTIN_AGENT_IDS.faMeeting, pi),
    includeBashTool: false,
    builtinTools: [],
    maxToolCallsPerRun: 1,
    runtimeRole: "internal",
    // 输出是给程序 JSON.parse 的：不继承 primary 的 reasoning，免得把输出预算花在思考上。
    reasoning: "off",
    skillsEnabled: false,
    systemPrompt: bundle.systemPrompt,
  });
}

/**
 * 项目概览总结用的隔离内部 runtime：无工具、单次调用、机器对机器，人设从自己的 bundle 读。
 * 档位用后台模型。和会议自动化同一个做法。
 */
export function createFaSummaryRuntime(config: GatewayConfig): AgentRuntime | null {
  if (config.agentRuntime === "fake") return null;
  if (!isPiRuntimeConfigured(config.backgroundPi)) return null;
  const bundle = builtin(BUILTIN_AGENT_IDS.faSummary);
  const { mcp: _mcp, ...pi } = config.backgroundPi!;
  return new PiAgentRuntime({
    ...withAgentDirectories(config, BUILTIN_AGENT_IDS.faSummary, pi),
    includeBashTool: false,
    builtinTools: [],
    maxToolCallsPerRun: 1,
    runtimeRole: "internal",
    reasoning: "off",
    skillsEnabled: false,
    systemPrompt: bundle.systemPrompt,
  });
}

export function registerFaSummaryAgent(resolver: AgentResolver, config: GatewayConfig): void {
  const bundle = builtin(BUILTIN_AGENT_IDS.faSummary);
  resolver.register(definition(config, {
    id: BUILTIN_AGENT_IDS.faSummary,
    name: bundle.name,
    description: bundle.description,
  }), () => createFaSummaryRuntime(config) ?? new UnconfiguredAgentRuntime(BUILTIN_AGENT_IDS.faSummary));
}

export function registerFaMeetingAgent(resolver: AgentResolver, config: GatewayConfig): void {
  const bundle = builtin(BUILTIN_AGENT_IDS.faMeeting);
  resolver.register(definition(config, {
    id: BUILTIN_AGENT_IDS.faMeeting,
    name: bundle.name,
    description: bundle.description,
  }), () => createFaMeetingRuntime(config) ?? new UnconfiguredAgentRuntime(BUILTIN_AGENT_IDS.faMeeting));
}

export function createCursorCompletionRuntime(config: GatewayConfig): AgentRuntime {
  const bundle = builtin(BUILTIN_AGENT_IDS.cursorCompletion);
  if (config.agentRuntime === "fake") return new FakeAgentRuntime();
  if (!isPiRuntimeConfigured(config.cursorCompletionPi)) {
    return new UnconfiguredAgentRuntime(BUILTIN_AGENT_IDS.cursorCompletion);
  }
  return new PiAgentRuntime({
    ...withAgentDirectories(config, BUILTIN_AGENT_IDS.cursorCompletion, config.cursorCompletionPi!),
    runtimeRole: "internal",
    skillsEnabled: true,
    skillPrompts: bundle.skillPrompts,
    systemPrompt: bundle.systemPrompt,
  });
}

/**
 * 对话侧建议（输入框空态补全 + 新对话推荐提问）的隔离内部 runtime：
 * 无工具/记忆，单次调用。档位优先 cursorCompletionPi（qwen-flash 低延迟档），
 * 未配置时回退 background——两者都是机器对机器短输出，reasoning 一律关闭。
 */
export function createConversationSuggestionRuntime(config: GatewayConfig): AgentRuntime | null {
  if (config.agentRuntime === "fake") return null;
  const tier = isPiRuntimeConfigured(config.cursorCompletionPi)
    ? config.cursorCompletionPi!
    : config.backgroundPi;
  if (!isPiRuntimeConfigured(tier)) return null;
  const { mcp: _mcp, ...pi } = tier!;
  return new PiAgentRuntime({
    ...pi,
    includeBashTool: false,
    builtinTools: [],
    maxToolCallsPerRun: 1,
    runtimeRole: "internal",
    reasoning: "off",
    sessionsDir: join(pi.sessionsDir, "conversation-suggestion"),
    workingDirectory: join(pi.workingDirectory, "conversation-suggestion"),
    agentDirectory: join(pi.agentDirectory, "conversation-suggestion"),
  });
}

export function createAgentResolver(config: GatewayConfig, agentDebugStore?: AgentDebugTraceStore): AgentResolver {
  const resolver = new AgentResolver(agentDebugStore);
  // 工厂闭包读「活」config（applyRuntimeConfig 原地 patch 的同一对象），
  // 而不是捕获启动时快照——AgentResolver.reload 重跑工厂时才能拿到
  // runtime config 热应用后的 knowledge.llm / webSearch。
  const knowledgeLlm = config.knowledge?.llm;
  if (knowledgeLlm) {
    const id = BUILTIN_AGENT_IDS.knowledge;
    const bundle = builtin(id);
    const directories = agentDirectories(config, id);
    resolver.register(definition(config, {
      id,
      name: bundle.name,
      description: bundle.description,
    }), () => {
      const llm = config.knowledge?.llm;
      if (!llm) return new UnconfiguredAgentRuntime(id);
      return new OpenAiCompletionAgentRuntime({
      runtimeId: id,
      ...llm,
      systemPrompt: bundle.systemPrompt,
      skillPrompts: bundle.skillPrompts,
      temperature: 0.1,
      maxTokens: 4_096,
      timeoutMs: 60_000,
      ...directories,
    });
    });
  }
  if (config.webSearch) {
    const bundle = builtin(BUILTIN_AGENT_IDS.webSearch);
    const directories = agentDirectories(config, BUILTIN_AGENT_IDS.webSearch);
    resolver.register(definition(config, {
      id: BUILTIN_AGENT_IDS.webSearch,
      name: bundle.name,
      description: bundle.description,
    }), () => {
      const webSearch = config.webSearch;
      if (!webSearch) return new UnconfiguredAgentRuntime(BUILTIN_AGENT_IDS.webSearch);
      return new OpenAiCompletionAgentRuntime({
        runtimeId: BUILTIN_AGENT_IDS.webSearch,
        ...webSearch,
        systemPrompt: bundle.systemPrompt,
        requestOptions: { enable_search: true },
        includeProviderErrorBody: false,
        ...directories,
      });
    });
  }
  return resolver;
}

/**
 * 动态注册 webSearch agent（boot 时 env 未配、runtime config 保存后才生效）。
 * 与 createAgentResolver 的注册体一致；已注册时跳过。
 */
export function registerWebSearchAgentIfMissing(resolver: AgentResolver, config: GatewayConfig): boolean {
  if (!config.webSearch || resolver.has(BUILTIN_AGENT_IDS.webSearch)) return false;
  const bundle = builtin(BUILTIN_AGENT_IDS.webSearch);
  const directories = agentDirectories(config, BUILTIN_AGENT_IDS.webSearch);
  resolver.register(definition(config, {
    id: BUILTIN_AGENT_IDS.webSearch,
    name: bundle.name,
    description: bundle.description,
  }), () => {
    const webSearch = config.webSearch;
    if (!webSearch) return new UnconfiguredAgentRuntime(BUILTIN_AGENT_IDS.webSearch);
    return new OpenAiCompletionAgentRuntime({
      runtimeId: BUILTIN_AGENT_IDS.webSearch,
      ...webSearch,
      systemPrompt: bundle.systemPrompt,
      requestOptions: { enable_search: true },
      includeProviderErrorBody: false,
      ...directories,
    });
  });
  return true;
}

export function registerPrimaryAgent(
  resolver: AgentResolver,
  config: GatewayConfig,
  mcpHost: DocumentMcpHost,
  integrations: AgentRuntimeIntegrationOptions,
): void {
  const bundle = builtin(BUILTIN_AGENT_IDS.primary);
  resolver.register(definition(config, {
    id: BUILTIN_AGENT_IDS.primary,
    name: bundle.name,
    description: bundle.description,
  }), () => createAgentRuntime(
    config,
    mcpHost,
    { ...integrations, agentResolver: resolver },
  ));
}

/**
 * 会话档位的两个衍生 runtime：
 * - main-direct（primary 档）：与 main 同装配，仅无 lite 委派工具；
 * - main-lite（lite 档）：litePi 配置齐全才注册（未配置＝lite 档隐藏）。
 * 人设复用 primary bundle（同人格，不同引擎）。
 */
export function registerModelTierAgents(
  resolver: AgentResolver,
  config: GatewayConfig,
  mcpHost: DocumentMcpHost,
  integrations: AgentRuntimeIntegrationOptions,
): void {
  const bundle = builtin(BUILTIN_AGENT_IDS.primary);
  resolver.register(definition(config, {
    id: BUILTIN_AGENT_IDS.primaryDirect,
    name: `${bundle.name}（直连）`,
    description: `${bundle.description} 强模型直连档：不委派轻量模型。`,
  }), () => createUserFacingRuntime(
    config,
    mcpHost,
    { ...integrations, agentResolver: resolver },
    BUILTIN_AGENT_IDS.primaryDirect,
    config.pi,
    false,
  ) ?? new UnconfiguredAgentRuntime(BUILTIN_AGENT_IDS.primaryDirect));
  registerLiteAgentIfMissing(resolver, config, mcpHost, integrations);
}

/** 动态注册 main-lite（boot 时未配置 litePi、runtime config 保存后生效）。 */
export function registerLiteAgentIfMissing(
  resolver: AgentResolver,
  config: GatewayConfig,
  mcpHost: DocumentMcpHost,
  integrations: AgentRuntimeIntegrationOptions,
): boolean {
  if (!isPiRuntimeConfigured(config.litePi) || resolver.has(BUILTIN_AGENT_IDS.lite)) return false;
  const bundle = builtin(BUILTIN_AGENT_IDS.primary);
  resolver.register(definition(config, {
    id: BUILTIN_AGENT_IDS.lite,
    name: `${bundle.name}（轻量）`,
    description: `${bundle.description} 轻量模型档：简单对话直答。`,
  }), () => createUserFacingRuntime(
    config,
    mcpHost,
    { ...integrations, agentResolver: resolver },
    BUILTIN_AGENT_IDS.lite,
    config.litePi,
    false,
  ) ?? new UnconfiguredAgentRuntime(BUILTIN_AGENT_IDS.lite));
  return true;
}

export function createConnectorMapperAgentRuntime(
  config: GatewayConfig,
  formatMappingService: FormatMappingService,
): AgentRuntime | null {
  const bundle = builtin(BUILTIN_AGENT_IDS.connectorMapper);
  if (config.agentRuntime === "fake" || !isPiRuntimeConfigured(config.backgroundPi)) return null;
  const { memory: _memory, mcp: _mcp, ...pi } = config.backgroundPi!;
  return new PiAgentRuntime({
    ...withAgentDirectories(config, BUILTIN_AGENT_IDS.connectorMapper, {
      ...pi,
      includeBashTool: false,
      builtinTools: [],
      maxToolCallsPerRun: 32,
      runtimeRole: "internal",
      skillsEnabled: true,
      skillPrompts: bundle.skillPrompts,
    }),
    systemPrompt: bundle.systemPrompt,
  }, {
    tools: [formatMappingService.createSubmitTool()],
  });
}

export function registerConnectorMapperAgent(
  resolver: AgentResolver,
  config: GatewayConfig,
  formatMappingService: FormatMappingService,
): void {
  const bundle = builtin(BUILTIN_AGENT_IDS.connectorMapper);
  if (config.agentRuntime !== "fake" && !config.backgroundPi) return;
  resolver.register(definition(config, {
    id: BUILTIN_AGENT_IDS.connectorMapper,
    name: bundle.name,
    description: bundle.description,
  }), () => createConnectorMapperAgentRuntime(config, formatMappingService)
    // 未配置 AI 时注册占位：映射生成不可用，源保持 pending（不假装成功）。
    ?? new UnconfiguredAgentRuntime(BUILTIN_AGENT_IDS.connectorMapper));
}

export function registerTranscriptionSummaryAgent(resolver: AgentResolver, config: GatewayConfig): void {
  const bundle = builtin(BUILTIN_AGENT_IDS.transcriptionSummary);
  resolver.register(definition(config, {
    id: BUILTIN_AGENT_IDS.transcriptionSummary,
    name: bundle.name,
    description: bundle.description,
  }), () => createBackgroundAgentRuntime(config));
}

export function registerCursorCompletionAgent(resolver: AgentResolver, config: GatewayConfig): void {
  const bundle = builtin(BUILTIN_AGENT_IDS.cursorCompletion);
  resolver.register(definition(config, {
    id: BUILTIN_AGENT_IDS.cursorCompletion,
    name: bundle.name,
    description: bundle.description,
  }), () => createCursorCompletionRuntime(config));
}
