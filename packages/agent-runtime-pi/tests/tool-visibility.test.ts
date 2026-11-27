import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StartRuntimeRunInput } from "@nxcore/agent-runtime";
import { afterEach, describe, expect, it } from "vitest";
import { PiAgentRuntime } from "../src/index.js";

/**
 * 工具的显示条件（when）：每次运行开始前判断一次，返回 false 的运行里模型看不到这个工具。
 * FA 数据工具靠它只在 FA 工作台的对话里出现。
 */

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const toolNamesOf = (body: Record<string, unknown> | undefined): string[] =>
  ((body?.tools ?? []) as Array<{ function: { name: string } }>).map((tool) => tool.function.name);

describe("PiAgentRuntime：按运行显隐工具", () => {
  it("带 when 的工具只出现在满足条件的运行里。别的工具不受影响", async () => {
    const requestBodies: Array<Record<string, unknown>> = [];
    const endpoint = createServer((request, response) => {
      let raw = "";
      request.on("data", (chunk) => { raw += chunk.toString(); });
      request.on("end", () => {
        requestBodies.push(JSON.parse(raw) as Record<string, unknown>);
        response.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (delta: Record<string, unknown>, finishReason: string | null) => JSON.stringify({
          id: "chatcmpletion-tool-visibility",
          object: "chat.completion.chunk",
          created: 1,
          model: "nxcore-test-model",
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        });
        response.write(`data: ${chunk({ content: "好" }, null)}\n\n`);
        response.write(`data: ${chunk({}, "stop")}\n\n`);
        response.end("data: [DONE]\n\n");
      });
    });
    await new Promise<void>((resolvePromise) => endpoint.listen(0, "127.0.0.1", resolvePromise));
    const address = endpoint.address();
    if (!address || typeof address === "string") throw new Error("Test endpoint did not bind a TCP port");
    const dataDir = await mkdtemp(join(tmpdir(), "nxcore-pi-tool-visibility-test-"));
    temporaryDirectories.push(dataDir);
    const runtime = new PiAgentRuntime({
      provider: "nxcore-test-provider",
      model: "nxcore-test-model",
      baseUrl: `http://127.0.0.1:${String(address.port)}/v1`,
      apiKey: "nxcore-test-key",
      api: "openai-completions",
      maxTokens: 256,
      contextWindow: 8192,
      temperature: 0.3,
      reasoning: "off",
      sessionsDir: join(dataDir, "sessions"),
      workingDirectory: join(dataDir, "workspace"),
      agentDirectory: join(dataDir, "config"),
    }, {
      tools: [
        {
          name: "always_there",
          label: "一直在",
          description: "没有显示条件的工具",
          parameters: { type: "object", properties: {} },
          execute: async () => ({ content: "{}" }),
        },
        {
          name: "fa_only",
          label: "FA 才有",
          description: "只在 FA 工作台的对话里出现",
          parameters: { type: "object", properties: {} },
          when: (input) => (input.pageLabel ?? "").startsWith("FA "),
          execute: async () => ({ content: "{}" }),
        },
        {
          name: "fa_general_only",
          label: "总助手才有",
          description: "只在 FA 总助手里出现",
          parameters: { type: "object", properties: {} },
          when: (input) => (input.pageLabel ?? "").startsWith("FA ") && !input.roomId,
          execute: async () => ({ content: "{}" }),
        },
        {
          name: "broken_when",
          label: "条件出错",
          description: "显示条件抛错时照常给出",
          parameters: { type: "object", properties: {} },
          when: () => { throw new Error("boom"); },
          execute: async () => ({ content: "{}" }),
        },
      ],
    });

    const run = async (overrides: Partial<StartRuntimeRunInput>): Promise<void> => {
      const started = await runtime.start({
        runId: `run-${overrides.pageLabel}-${String(overrides.roomId)}`,
        sessionId: "agent-session",
        runtimeSessionRef: null,
        prompt: "你好",
        pageLabel: "Agent",
        roomId: null,
        ...overrides,
      } as StartRuntimeRunInput);
      for await (const _event of started.events) { /* consume */ }
    };

    try {
      await run({ pageLabel: "Agent" });
      await run({ pageLabel: "FA 总助手" });
      await run({ pageLabel: "FA 项目", roomId: "room-project" });
      await run({ pageLabel: "Agent", roomId: "room-project", toolsEnabled: false });

      expect(toolNamesOf(requestBodies[0])).toEqual(expect.arrayContaining(["always_there", "broken_when"]));
      expect(toolNamesOf(requestBodies[0])).not.toContain("fa_only");
      expect(toolNamesOf(requestBodies[1])).toEqual(expect.arrayContaining(["always_there", "fa_only", "fa_general_only", "broken_when"]));
      expect(toolNamesOf(requestBodies[2])).toEqual(expect.arrayContaining(["fa_only"]));
      expect(toolNamesOf(requestBodies[2])).not.toContain("fa_general_only");
      // 关掉工具的运行里，没有显示条件的工具也不给。
      expect(toolNamesOf(requestBodies[3])).not.toContain("always_there");
    } finally {
      await runtime.dispose();
      await new Promise<void>((resolvePromise, reject) => endpoint.close((error) => error ? reject(error) : resolvePromise()));
    }
  });
});
