import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FA_RESOURCES, type FaResource } from "../src/modules/fa-data/resources.js";
import { FA_PRE_SIGNING_ITEMS, FA_WORK_ITEMS } from "../src/modules/fa-data/work-items.js";
import { FA_MCP_INSTRUCTIONS, FaDataMcpHost } from "../src/modules/fa-data-mcp/host.js";
import { FA_GUIDE_TOPICS, FA_STATUS_MOVES } from "../src/modules/fa-data-mcp/guides.js";
import { noteOf, summaryFieldsOf } from "../src/modules/fa-data-mcp/dictionary.js";
import { createMcpDb, HTTP, type McpDb } from "./fa-data-mcp-testkit.js";
import { guideCatalog, guideText } from "../src/modules/fa-data-mcp/guides.js";
import { FA_PROJECT_STATUSES } from "../src/modules/fa-data/options.js";
import { createProject } from "./fa-data-testkit.js";

/**
 * 说辞和预算。工具说明是常驻在模型上下文里的那一层，写长了分级加载就白做了，所以按字数卡住。
 * 另外守三件事：每一列都有含义、指南里的规则和代码里的相同、方案文档里的说明和代码里的相同。
 */

let test: McpDb;
let host: FaDataMcpHost;

beforeAll(() => {
  test = createMcpDb();
  host = test.host;
});

afterAll(() => {
  test.cleanup();
});

const BUDGET = {
  instructions: 400,
  toolDescription: 90,
  toolDescriptionsTotal: 1200,
  paramDescription: 160,
  /** 模型看到的工具定义（名字、说明、参数）合计的字数。合并进概览自动总结的 fa_project_summary 后多一个工具，放一点余量。 */
  toolDefinitionsTotal: 11_000,
  guide: 1200,
  schema: 4500,
} as const;

function propertiesOf(schema: Record<string, unknown>, path: string): Array<[string, Record<string, unknown>]> {
  const out: Array<[string, Record<string, unknown>]> = [];
  const walk = (node: unknown, at: string): void => {
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    for (const [key, value] of Object.entries(record.properties as Record<string, unknown> | undefined ?? {})) {
      out.push([`${at}.${key}`, value as Record<string, unknown>]);
      walk(value, `${at}.${key}`);
    }
    if (record.items) walk(record.items, `${at}[]`);
  };
  walk(schema, path);
  return out;
}

describe("FA 数据 MCP：常驻的那一层在预算内", () => {
  it("服务说明、每个工具的说明、每个参数的说明都不长", () => {
    const tools = host.listTools();
    expect(FA_MCP_INSTRUCTIONS.length).toBeLessThanOrEqual(BUDGET.instructions);
    let total = 0;
    for (const tool of tools) {
      expect(tool.description.length, tool.name).toBeGreaterThan(0);
      expect(tool.description.length, `${tool.name}：${tool.description}`).toBeLessThanOrEqual(BUDGET.toolDescription);
      total += tool.description.length;
      for (const [path, property] of propertiesOf(tool.inputSchema, tool.name)) {
        expect(typeof property.description, `${path} 要有说明`).toBe("string");
        expect((property.description as string).length, `${path}：${String(property.description)}`).toBeGreaterThan(0);
        expect((property.description as string).length, `${path}：${String(property.description)}`).toBeLessThanOrEqual(BUDGET.paramDescription);
      }
    }
    expect(total).toBeLessThanOrEqual(BUDGET.toolDescriptionsTotal);
  });

  it("模型看到的工具定义合计不超预算。带一个数字，改长了能看出来", () => {
    const tools = host.listTools();
    const size = tools.reduce((sum, tool) => sum + JSON.stringify({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }).length, 0);
    expect(size, "工具定义的字数").toBeLessThanOrEqual(BUDGET.toolDefinitionsTotal);
    // 留一条能对照的记录：常驻部分大约是这个字数的量级。
    expect(size).toBeGreaterThan(8000);
  });

  it("说明里不写实现的细节，不留“以后支持”的占位话", () => {
    const texts = [FA_MCP_INSTRUCTIONS, ...host.listTools().flatMap((tool) => [
      tool.title,
      tool.description,
      ...propertiesOf(tool.inputSchema, tool.name).map(([, property]) => String(property.description)),
    ])];
    for (const text of texts) {
      // 表名（fa_ 开头的列名前缀）、代码里的名字、占位的话，都不该出现在给模型看的文字里。
      expect(text).not.toMatch(/fa_(?!guide\b|schema\b|list\b|get\b|create\b|update\b|delete\b|batch\b|project_create\b|transition_deal\b|set_work_item\b|set_disclosure\b|record_feedback\b|inbox_list\b|inbox_decide\b|document_add\b|distribute\b|export_tracklog\b|import_preview\b|import_run\b|exports\b)/u);
      expect(text).not.toMatch(/FaDataService|即将|暂不支持|coming soon/iu);
      expect(text).not.toMatch(/\bTODO\b|\bTBD\b/u);
    }
  });
});

describe("FA 数据 MCP：按需读的那两层", () => {
  it("每一篇指南都不长，目录里的名字和篇名对得上", async () => {
    const catalog = guideCatalog();
    for (const topic of FA_GUIDE_TOPICS) {
      expect(catalog).toContain(`- ${topic}：`);
      const text = guideText(topic, { optionLabels: (category) => test.service.list("custom_options", { category }).items.map((row) => String(row.label)) });
      expect(text.length, topic).toBeLessThanOrEqual(BUDGET.guide);
    }
  });

  it("每一类记录的字段说明都不长", async () => {
    for (const name of Object.keys(FA_RESOURCES)) {
      const result = await test.call("fa_schema", { resource: name }, HTTP);
      expect(result.status, name).toBe("ok");
      expect((result.text ?? "").length, name).toBeLessThanOrEqual(BUDGET.schema);
    }
  });
});

describe("FA 数据 MCP：字典和指南跟着代码走", () => {
  const columnsOf = (resource: FaResource): string[] => [
    ...resource.columns.map((column) => column.name),
    ...(resource.ext?.columns ?? []).filter((column) => column.name !== "record_id").map((column) => column.name),
  ];

  it("每一列都有含义。只读的资源不在列表里带常用字段以外的列", () => {
    for (const resource of Object.values(FA_RESOURCES)) {
      for (const column of columnsOf(resource)) {
        expect(noteOf(resource, column), `${resource.name}.${column}`).not.toBe("");
      }
      const summary = summaryFieldsOf(resource);
      if (summary) {
        expect(summary[0]).toBe("id");
        for (const name of summary) {
          expect([...columnsOf(resource), ...resource.derived], `${resource.name} 的常用字段 ${name}`).toContain(name);
        }
      }
    }
  });

  it("状态怎么转：说给模型听的那张表，和规则实际放行的一样", () => {
    // 不看规则的代码，看它怎么做：每种状态都真去试一次。
    const allowed: Record<string, string[]> = {};
    for (const from of FA_PROJECT_STATUSES) {
      allowed[from] = [];
      for (const to of FA_PROJECT_STATUSES) {
        if (to === from) continue;
        const deal = createProject(test, `room-move-${from}-${to}`, `从${from}到${to}`, { status: from });
        let blockedByTable = false;
        try {
          test.service.update("deals", String(deal.id), { status: to });
        } catch (error) {
          blockedByTable = (error instanceof Error && error.message.includes("不能直接改成"));
        }
        if (!blockedByTable) allowed[from]!.push(to);
      }
    }
    const sorted = (table: Record<string, readonly string[]>): Record<string, string[]> =>
      Object.fromEntries(Object.entries(table).map(([from, moves]) => [from, [...moves].sort()]));
    expect(sorted(FA_STATUS_MOVES)).toEqual(sorted(allowed));
  });

  it("指南里的规则和代码里的相同", async () => {
    const project = (await test.call("fa_guide", { topic: "project" }, HTTP)).text ?? "";
    for (const [from, moves] of Object.entries(FA_STATUS_MOVES)) {
      if (moves.length === 0) continue;
      const line = project.split("\n").find((entry) => entry.startsWith(`- ${from} `));
      expect(line, `${from} 能转成什么`).toBeDefined();
      for (const to of moves) expect(line).toContain(to);
    }
    const items = (await test.call("fa_guide", { topic: "work_items" }, HTTP)).text ?? "";
    for (const item of [...FA_PRE_SIGNING_ITEMS, ...FA_WORK_ITEMS]) expect(items).toContain(item);
    expect((await test.call("fa_guide", { topic: "tracklog" }, HTTP)).text).toContain("用 fa_set_disclosure");
  });
});

describe("FA 数据 MCP：方案文档和代码对得上", () => {
  it("文档里的工具说明和代码里的一字不差", () => {
    const document = readFileSync(resolve("../../docs/design/fa-data-mcp-plan.zh-CN.md"), "utf8");
    const tools = host.listTools();
    expect(tools.map((tool) => tool.name).join(", ")).not.toBe("");
    for (const tool of tools) {
      expect(document, `${tool.name} 的说明要写进方案文档`).toContain(tool.description);
    }
    const names = tools.map((tool) => tool.name);
    for (const name of names) expect(document).toContain(`\`${name}\``);
    expect(names).toHaveLength(23);
  });
});
