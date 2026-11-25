import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PiAgentRuntime,
  type PiAgentRuntimeConfig,
  type PiAgentRuntimeIntegration,
  type PiAgentRuntimeTool,
} from "../src/index.js";
import { extractCapturableMessages } from "../src/memory/extension.js";
import {
  isThinkingOnlyOutputLimit,
  OUTPUT_LIMIT_RECOVERY_TEXT,
  type OutputLimitMessageLike,
} from "../src/output-limit-recovery.js";

/**
 * 带默认思考的模型会把整段输出预算花在思考上：正文和工具调用一个都没发出就以
 * length 收尾。2026-11-25 两次 BP PPT 运行的最后一轮都是 output=8192、
 * reasoning=8192。pi 自己的流重试与压缩重试都走完之后，运行时在同一 run 内追加
 * 一轮纠偏；每个 run 只恢复一次。
 */

const MAX_TOKENS = 64;
const OUTPUT_LIMIT_ERROR = "本次处理达到模型输出上限，未能生成最终结论。已保留处理过程，请缩小范围后重试。";

const temporary: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("思考占满输出预算的识别", () => {
  const cut = (overrides: Partial<OutputLimitMessageLike> = {}): OutputLimitMessageLike => ({
    stopReason: "length",
    usage: { reasoning: MAX_TOKENS },
    content: [{ type: "thinking", thinking: "想了很久" }],
    ...overrides,
  });

  it("length 收尾、预算花在思考上、没有正文和工具调用时才恢复", () => {
    expect(isThinkingOnlyOutputLimit(cut())).toBe(true);
    // 上游不回传思考原文、只在用量里给出思考 token 数，同样算。
    expect(isThinkingOnlyOutputLimit(cut({ content: [] }))).toBe(true);
  });

  it("已经有正文或工具调用时不恢复", () => {
    expect(isThinkingOnlyOutputLimit(cut({
      content: [{ type: "thinking", thinking: "想了很久" }, { type: "text", text: "写了一半" }],
    }))).toBe(false);
    // 只有空白字符等于没有正文。
    expect(isThinkingOnlyOutputLimit(cut({
      content: [{ type: "text", text: " \n" }],
    }))).toBe(true);
    expect(isThinkingOnlyOutputLimit(cut({
      content: [{ type: "toolCall", id: "call-1", name: "read", arguments: {} }],
    }))).toBe(false);
  });

  it("看不出预算花在思考上的空回复不恢复", () => {
    // 上下文占满窗口时上游也会回一个空的 length，纠偏帮不上忙。
    expect(isThinkingOnlyOutputLimit(cut({ content: [], usage: { reasoning: 0 } }))).toBe(false);
    const withoutUsage = cut({ content: [] });
    delete withoutUsage.usage;
    expect(isThinkingOnlyOutputLimit(withoutUsage)).toBe(false);
  });

  it("不是 length 收尾时不恢复", () => {
    expect(isThinkingOnlyOutputLimit(cut({ stopReason: "stop" }))).toBe(false);
    expect(isThinkingOnlyOutputLimit(cut({ stopReason: "error" }))).toBe(false);
    expect(isThinkingOnlyOutputLimit(cut({ stopReason: "aborted" }))).toBe(false);
  });
});

interface Frame {
  reasoning?: string;
  content?: string;
  toolCall?: { id: string; name: string; arguments: string };
  finish?: string | null;
  outputTokens?: number;
}

/** OpenAI 兼容的流式响应：每帧一个 chunk，带 outputTokens 的帧附带 usage。 */
function sse(frames: Frame[]): Response {
  const chunks = frames.map((frame) => JSON.stringify({
    id: "chatcmpl-output-limit",
    object: "chat.completion.chunk",
    created: 1,
    model: "nxcore-test-model",
    choices: [{
      index: 0,
      delta: {
        ...(frame.reasoning ? { reasoning_content: frame.reasoning } : {}),
        ...(frame.content ? { content: frame.content } : {}),
        ...(frame.toolCall ? {
          tool_calls: [{
            index: 0,
            id: frame.toolCall.id,
            type: "function",
            function: { name: frame.toolCall.name, arguments: frame.toolCall.arguments },
          }],
        } : {}),
      },
      finish_reason: frame.finish ?? null,
    }],
    ...(frame.outputTokens === undefined ? {} : {
      usage: {
        prompt_tokens: 10,
        completion_tokens: frame.outputTokens,
        total_tokens: 10 + frame.outputTokens,
        completion_tokens_details: { reasoning_tokens: frame.outputTokens },
      },
    }),
  }));
  return new Response(`${chunks.map((chunk) => `data: ${chunk}\n\n`).join("")}data: [DONE]\n\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

/** 思考占满输出预算：只有 reasoning，没有任何正文或工具调用就以 length 收尾。 */
function thinkingOnlyCut(reasoning = "先梳理一下需求……", outputTokens = MAX_TOKENS): Response {
  return sse([{ reasoning }, { finish: "length", outputTokens }]);
}

function answered(content: string): Response {
  return sse([{ content }, { finish: "stop", outputTokens: 4 }]);
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

type RequestBody = Record<string, unknown>;
/** 替身上游的回复：固定响应，或按请求体与中止信号生成响应的函数。 */
type MockReply = Response | ((body: RequestBody, signal: AbortSignal | null | undefined) => Response | Promise<Response>);

interface Harness {
  /** 发给模型的请求体，按先后顺序。 */
  bodies: RequestBody[];
  /** 发给记忆服务的请求路径，按先后顺序。 */
  memoryRequests: string[];
  finished: Array<{ runId: string; outcome: string }>;
  runtime: PiAgentRuntime;
}

const MEMORY_RECALL_PATHS = ["/v3/atomic/search", "/v3/core/read", "/v3/scenario/ls", "/v3/conversation/search"];

async function createHarness(
  replies: MockReply[],
  options: { integration?: PiAgentRuntimeIntegration; config?: Partial<PiAgentRuntimeConfig> } = {},
): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), "pi-output-limit-recovery-"));
  temporary.push(root);
  const bodies: RequestBody[] = [];
  const memoryRequests: string[] = [];
  vi.stubGlobal("fetch", async (target: unknown, init?: { body?: unknown; signal?: AbortSignal | null }) => {
    const url = new URL(String(target));
    const body = JSON.parse(String(init?.body ?? "{}")) as RequestBody;
    if (url.hostname === "memory.test") {
      // 记忆服务一律失败：记忆调用失败会静默降级，这里只需要数请求数。
      memoryRequests.push(url.pathname);
      return new Response("{}", { status: 500, headers: { "content-type": "application/json" } });
    }
    bodies.push(body);
    const reply = replies[bodies.length - 1] ?? answered("兜底答复");
    return typeof reply === "function" ? reply(body, init?.signal) : reply;
  });
  const integration = options.integration ?? {};
  const finished: Harness["finished"] = [];
  const runtime = new PiAgentRuntime({
    provider: "openai",
    model: "nxcore-test-model",
    baseUrl: "https://example.test/v1",
    apiKey: "test-key",
    api: "openai-completions",
    maxTokens: MAX_TOKENS,
    contextWindow: 128_000,
    temperature: 0.3,
    reasoning: "medium",
    sessionsDir: join(root, "sessions"),
    workingDirectory: join(root, "ws"),
    agentDirectory: join(root, "agent"),
    builtinTools: [],
    systemPrompt: "你是测试助手。",
    ...options.config,
  }, {
    ...integration,
    onRunFinished: async (input, outcome) => {
      finished.push({ runId: input.runId, outcome });
      await integration.onRunFinished?.(input, outcome);
    },
  });
  return { bodies, memoryRequests, finished, runtime };
}

const runInput = (overrides: Record<string, unknown> = {}) => ({
  runId: "run-1",
  sessionId: "session-1",
  runtimeSessionRef: null,
  prompt: "创建文档",
  pageLabel: "首页",
  roomId: null,
  ...overrides,
}) as never;

async function drain(runtime: PiAgentRuntime, input: ReturnType<typeof runInput>) {
  const run = await runtime.start(input);
  const events: Array<{ type: string; payload?: unknown }> = [];
  for await (const event of run.events) events.push(event);
  return { run, events };
}

/** 请求里所有 user 消息的纯文本（content 可能是字符串，也可能是 text 块数组）。 */
function userTexts(body: RequestBody): string[] {
  return (body.messages as Array<{ role?: string; content: unknown }>)
    .filter((message) => message.role === "user")
    .map((message) => {
      if (typeof message.content === "string") return message.content;
      if (!Array.isArray(message.content)) return "";
      return message.content
        .map((part) => (part && typeof part.text === "string" ? part.text : ""))
        .join("");
    });
}

/** 请求里是否带上了输出上限的纠偏提示。 */
function carriesRecovery(body: RequestBody): boolean {
  return userTexts(body).some((text) => text.includes(OUTPUT_LIMIT_RECOVERY_TEXT));
}

/** 请求实际发出的输出预算（字段名随上游兼容设置变化）。 */
function budgetOf(body: RequestBody): number {
  return Number(body.max_tokens ?? body.max_completion_tokens);
}

const WRITE_DOCUMENT_TOOL: PiAgentRuntimeTool = {
  name: "context_room_write_begin",
  label: "开始创建 Room 文档",
  description: "创建当前 Room 的文档",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      mode: { type: "string", enum: ["create"] },
      title: { type: "string" },
      format: { type: "string", enum: ["markdown"] },
    },
    required: ["mode", "title", "format"],
  },
  executionMode: "sequential",
  execute: async () => ({ content: JSON.stringify({ state: "open" }) }),
};

/** 一次完整的创建文档工具调用。 */
function toolCall(): Response {
  return sse([{
    toolCall: {
      id: "call-1",
      name: "context_room_write_begin",
      arguments: '{"mode":"create","title":"测试文档","format":"markdown"}',
    },
  }, { finish: "tool_calls", outputTokens: 6 }]);
}

describe("PiAgentRuntime 对思考占满输出预算的恢复", () => {
  it("恢复后成功：同一 run 内追加一轮，预算不变，run 正常完成", async () => {
    const { bodies, finished, runtime } = await createHarness([thinkingOnlyCut(), answered("等于 2")]);

    const { events } = await drain(runtime, runInput({ toolsEnabled: false }));
    await runtime.dispose();

    expect(bodies).toHaveLength(2);
    expect(carriesRecovery(bodies[0]!)).toBe(false);
    expect(userTexts(bodies[1]!).at(-1)).toBe(OUTPUT_LIMIT_RECOVERY_TEXT);
    // 不放大输出预算。
    expect(budgetOf(bodies[1]!)).toBe(budgetOf(bodies[0]!));
    // 事件顺序不变：仍然只有一个 run.started / message.started，以 completed 收尾。
    expect(events.slice(0, 2).map((event) => event.type)).toEqual(["run.started", "message.started"]);
    expect(events.filter((event) => event.type === "message.started")).toHaveLength(1);
    expect(events.slice(-2).map((event) => event.type)).toEqual(["message.completed", "run.completed"]);
    expect(events.some((event) => event.type === "run.failed")).toBe(false);
    expect(events.find((event) => event.type === "message.completed")?.payload).toMatchObject({
      role: "assistant",
      content: "等于 2",
      usage: { output: MAX_TOKENS + 4 },
    });
    expect(finished).toEqual([{ runId: "run-1", outcome: "completed" }]);
  });

  it("请求的输出预算被上下文压低时同样恢复", async () => {
    // pi 每次请求都把预算压到「上下文窗口 − 当前上下文 − 4096」。窗口很小时实际预算
    // 远低于配置值，截断处的输出 token 到不了配置的预算。
    const cutAtRequestBudget = (body: RequestBody): Response =>
      thinkingOnlyCut("先梳理一下需求……", budgetOf(body));
    const { bodies, runtime } = await createHarness([
      cutAtRequestBudget,
      answered("等于 2"),
    ], { config: { contextWindow: 4200 } });

    const { events } = await drain(runtime, runInput({ toolsEnabled: false }));
    await runtime.dispose();

    expect(budgetOf(bodies[0]!)).toBeGreaterThan(0);
    expect(budgetOf(bodies[0]!)).toBeLessThan(MAX_TOKENS);
    expect(bodies).toHaveLength(2);
    expect(carriesRecovery(bodies[1]!)).toBe(true);
    expect(events.find((event) => event.type === "message.completed")?.payload).toMatchObject({ content: "等于 2" });
    expect(events.at(-1)?.type).toBe("run.completed");
  });

  it("恢复后仍是 length：只恢复一次，沿用原报错", async () => {
    const { bodies, finished, runtime } = await createHarness([
      thinkingOnlyCut(),
      thinkingOnlyCut("又被截断了……"),
      answered("不应该有第三次请求"),
    ]);

    const { events } = await drain(runtime, runInput({ toolsEnabled: false }));
    await runtime.dispose();

    expect(bodies).toHaveLength(2);
    expect(carriesRecovery(bodies[1]!)).toBe(true);
    expect(events.at(-1)).toEqual({ type: "run.failed", payload: { message: OUTPUT_LIMIT_ERROR } });
    expect(events.some((event) => event.type === "message.completed" || event.type === "run.completed")).toBe(false);
    expect(finished).toEqual([{ runId: "run-1", outcome: "failed" }]);
  });

  it("恢复轮自己出错时，对用户仍报输出上限", async () => {
    const badRequest = (): Response => new Response(JSON.stringify({
      error: { type: "invalid_request_error", message: "malformed request" },
    }), { status: 400, headers: { "content-type": "application/json" } });
    const { bodies, finished, runtime } = await createHarness([
      thinkingOnlyCut(),
      badRequest,
      answered("不应该有第三次请求"),
    ]);

    const { events } = await drain(runtime, runInput({ toolsEnabled: false }));
    await runtime.dispose();

    expect(bodies).toHaveLength(2);
    expect(events.at(-1)).toEqual({ type: "run.failed", payload: { message: OUTPUT_LIMIT_ERROR } });
    expect(finished).toEqual([{ runId: "run-1", outcome: "failed" }]);
  });

  it("length 但已经有正文：不恢复，按原样报错", async () => {
    const { bodies, runtime } = await createHarness([
      sse([{ content: "写了一半" }, { finish: "length", outputTokens: MAX_TOKENS }]),
    ]);

    const { events } = await drain(runtime, runInput({ toolsEnabled: false }));
    await runtime.dispose();

    expect(bodies).toHaveLength(1);
    expect(events.some((event) => event.type === "message.delta")).toBe(true);
    expect(events.at(-1)).toEqual({ type: "run.failed", payload: { message: OUTPUT_LIMIT_ERROR } });
  });

  it("length 且带工具调用：pi 自己让模型重发，不叠加纠偏", async () => {
    const executed: string[] = [];
    const { bodies, runtime } = await createHarness([
      sse([{
        toolCall: {
          id: "call-1",
          name: "context_room_write_begin",
          arguments: '{"mode":"create","title":"测试文档","format":"markdown"}',
        },
      }, { finish: "length", outputTokens: MAX_TOKENS }]),
      answered("重发后的完整答复"),
    ], {
      integration: {
        tools: [{
          ...WRITE_DOCUMENT_TOOL,
          execute: async (input) => {
            executed.push(input.runId);
            return { content: JSON.stringify({ state: "open" }) };
          },
        }],
      },
    });

    const { events } = await drain(runtime, runInput());
    await runtime.dispose();

    expect(bodies).toHaveLength(2);
    expect(bodies.some(carriesRecovery)).toBe(false);
    // 被截断的工具调用不会被执行，模型拿到错误后重发。
    expect(executed).toEqual([]);
    expect(events.some((event) => event.type === "tool.failed")).toBe(true);
    expect(events.find((event) => event.type === "message.completed")?.payload).toMatchObject({ content: "重发后的完整答复" });
    expect(events.at(-1)?.type).toBe("run.completed");
  });

  it("用户已经插话时不叠加纠偏", async () => {
    const requestStarted = deferred();
    const respond = deferred();
    const { bodies, runtime } = await createHarness([
      () => {
        requestStarted.resolve();
        return respond.promise.then(() => thinkingOnlyCut());
      },
      answered("带补充的答复"),
    ]);

    const run = await runtime.start(runInput({ toolsEnabled: false }));
    const events: Array<{ type: string; payload?: unknown }> = [];
    const drained = (async () => {
      for await (const event of run.events) events.push(event);
    })();
    await requestStarted.promise;
    await runtime.sendInput("run-1", "直接给结论");
    respond.resolve();
    await drained;
    await runtime.dispose();

    expect(bodies).toHaveLength(2);
    expect(userTexts(bodies[1]!).at(-1)).toBe("直接给结论");
    expect(bodies.some(carriesRecovery)).toBe(false);
    expect(events.find((event) => event.type === "message.completed")?.payload).toMatchObject({ content: "带补充的答复" });
    expect(events.at(-1)?.type).toBe("run.completed");
  });

  it("恢复轮是完整的一轮 Agent 回合：可以先调用工具再继续", async () => {
    const executed: string[] = [];
    const { bodies, runtime } = await createHarness([
      thinkingOnlyCut(),
      toolCall(),
      answered("文档已创建"),
    ], {
      integration: {
        tools: [{
          ...WRITE_DOCUMENT_TOOL,
          execute: async (input) => {
            executed.push(input.runId);
            return { content: JSON.stringify({ state: "open" }) };
          },
        }],
      },
    });

    const { events } = await drain(runtime, runInput());
    await runtime.dispose();

    expect(bodies).toHaveLength(3);
    expect(userTexts(bodies[1]!).at(-1)).toBe(OUTPUT_LIMIT_RECOVERY_TEXT);
    expect(executed).toEqual(["run-1"]);
    expect(JSON.stringify(bodies[2])).toContain('"role":"tool"');
    expect(events.filter((event) => event.type === "tool.completed")).toHaveLength(1);
    expect(events.find((event) => event.type === "message.completed")?.payload).toMatchObject({ content: "文档已创建" });
    expect(events.at(-1)?.type).toBe("run.completed");
  });

  it("恢复轮不重复召回记忆", async () => {
    const { bodies, memoryRequests, runtime } = await createHarness([
      thinkingOnlyCut(),
      answered("等于 2"),
    ], {
      config: {
        memory: {
          baseUrl: "https://memory.test",
          apiKey: "test-key",
          serviceId: "svc",
          teamId: "team",
          agentId: "agent",
          userId: "user",
          recallLimit: 5,
          charBudget: 2_000,
        },
      },
    });

    const { events } = await drain(runtime, runInput());
    await runtime.dispose();

    expect(bodies).toHaveLength(2);
    expect(events.at(-1)?.type).toBe("run.completed");
    // 召回由四路请求组成；整个 run（含恢复轮）只召回一次。
    const recalls = memoryRequests.filter((path) => MEMORY_RECALL_PATHS.includes(path));
    expect(recalls).toHaveLength(MEMORY_RECALL_PATHS.length);
  });

  it("恢复轮进行中用户取消：仍按 cancelled 收尾", async () => {
    const recoveryStarted = deferred();
    // 恢复轮的响应：吐出一段思考后一直不结束；请求被中止时让流报错（等价于真实连接被断开）。
    const hanging = (signal: AbortSignal | null | undefined): Response => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        signal?.addEventListener("abort", () => {
          controller.error(new DOMException("This operation was aborted", "AbortError"));
        }, { once: true });
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({
          id: "chatcmpl-output-limit",
          object: "chat.completion.chunk",
          created: 1,
          model: "nxcore-test-model",
          choices: [{ index: 0, delta: { reasoning_content: "重新想一下……" }, finish_reason: null }],
        })}\n\n`));
      },
    }), { status: 200, headers: { "content-type": "text/event-stream" } });
    const { bodies, finished, runtime } = await createHarness([
      thinkingOnlyCut(),
      (_body, signal) => {
        recoveryStarted.resolve();
        return hanging(signal);
      },
    ]);

    const run = await runtime.start(runInput({ toolsEnabled: false }));
    const events: Array<{ type: string; payload?: unknown }> = [];
    const drained = (async () => {
      for await (const event of run.events) events.push(event);
    })();
    await recoveryStarted.promise;
    await expect.poll(() => events.filter((event) => event.type === "reasoning.delta").length).toBe(2);
    await runtime.cancel("run-1");
    await drained;
    await runtime.dispose();

    expect(bodies).toHaveLength(2);
    expect(events.at(-1)).toEqual({ type: "run.cancelled", payload: {} });
    expect(events.some((event) => event.type === "run.failed" || event.type === "run.completed")).toBe(false);
    expect(finished).toEqual([{ runId: "run-1", outcome: "cancelled" }]);
  });

  describe("与 pi 自己的恢复的先后顺序", () => {
    /** 一次足以触发 pi 压缩的长会话：工具返回约三万 token，随后思考占满输出预算。 */
    async function runWithCompactableHistory(retryCutAgain: boolean) {
      const bigRead: PiAgentRuntimeTool = {
        name: "big_read",
        label: "读取大文件",
        description: "读取一个大文件",
        parameters: { type: "object", properties: {} },
        execute: async () => ({ content: "资".repeat(120_000) }),
      };
      const { bodies, runtime } = await createHarness([
        sse([{
          toolCall: { id: "call-1", name: "big_read", arguments: "{}" },
        }, { finish: "tool_calls", outputTokens: 5 }]),
        thinkingOnlyCut("先想一下……", 10),
        answered("这是压缩摘要。"),
        retryCutAgain ? thinkingOnlyCut("又被截断了……", 10) : answered("压缩重试后的答复"),
        answered("纠偏后的答复"),
      ], {
        integration: { tools: [bigRead] },
        config: { contextWindow: 200_000 },
      });
      const { events } = await drain(runtime, runInput({ prompt: "读文件后总结" }));
      await runtime.dispose();
      return { bodies, events };
    }

    it("pi 自己的压缩重试成功时不追加纠偏", async () => {
      const { bodies, events } = await runWithCompactableHistory(false);

      expect(events.some((event) => event.type === "context.compaction")).toBe(true);
      expect(bodies.map(carriesRecovery)).toEqual([false, false, false, false]);
      expect(events.find((event) => event.type === "message.completed")?.payload).toMatchObject({ content: "压缩重试后的答复" });
      expect(events.at(-1)?.type).toBe("run.completed");
    });

    it("pi 自己的压缩重试仍被截断后，才追加纠偏", async () => {
      const { bodies, events } = await runWithCompactableHistory(true);

      // 前四次依次是：工具调用、截断、压缩摘要、压缩后重试；纠偏排在它们之后。
      expect(bodies.map(carriesRecovery)).toEqual([false, false, false, false, true]);
      expect(events.find((event) => event.type === "message.completed")?.payload).toMatchObject({ content: "纠偏后的答复" });
      expect(events.at(-1)?.type).toBe("run.completed");
    });
  });

  it("纠偏消息不进记忆回写：用户请求只回写一次", () => {
    const run = { originalPrompt: "创建文档", pageLabel: "首页" };
    // 第一个 Agent 回合在截断处结束，恢复回合以纠偏开头。
    const cutTurn = extractCapturableMessages([
      { role: "user", content: [{ type: "text", text: "当前工作区：首页\n\n用户请求：创建文档" }] },
    ], run);
    const recoveryTurn = extractCapturableMessages([
      { role: "user", content: [{ type: "text", text: OUTPUT_LIMIT_RECOVERY_TEXT }] },
      { role: "assistant", content: [{ type: "text", text: "文档已创建，标题是测试文档。" }] },
    ], run);

    expect(cutTurn).toEqual([
      { role: "user", content: "[workspace: 首页] 创建文档", timestamp: expect.any(String) },
    ]);
    expect(recoveryTurn).toEqual([
      { role: "assistant", content: "文档已创建，标题是测试文档。", timestamp: expect.any(String) },
    ]);
  });

  it("纠偏消息不进下一轮的对话摘要", async () => {
    const { bodies, runtime } = await createHarness([
      toolCall(),
      thinkingOnlyCut(),
      answered("文档已创建"),
      answered("第二份也创建好了"),
    ], { integration: { tools: [WRITE_DOCUMENT_TOOL] } });

    const first = await drain(runtime, runInput());
    const second = await drain(runtime, runInput({
      runId: "run-2",
      runtimeSessionRef: first.run.runtimeSessionRef,
      prompt: "再创建一份文档",
    }));
    await runtime.dispose();

    expect(first.events.at(-1)?.type).toBe("run.completed");
    expect(bodies).toHaveLength(4);
    const nextRunRequest = JSON.stringify(bodies[3]);
    expect(nextRunRequest).toContain("用户：创建文档");
    expect(nextRunRequest).toContain("助手：文档已创建");
    expect(nextRunRequest).not.toContain(OUTPUT_LIMIT_RECOVERY_TEXT);
    expect(second.events.at(-1)?.type).toBe("run.completed");
  });
});
