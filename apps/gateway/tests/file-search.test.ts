import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import type { StartRuntimeRunInput } from "@nxcore/agent-runtime";
import { createDatabase } from "../src/infrastructure/database/client.js";
import { fileEntries } from "../src/infrastructure/database/schema.js";
import { FilesService } from "../src/modules/files/service.js";
import { MaterialsService } from "../src/modules/materials/service.js";
import { createFileSearchPiTool } from "../src/modules/files/pi-tools.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) =>
    rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  ));
});

async function catalogForTest() {
  const dataDir = await mkdtemp(join(tmpdir(), "nxcore-file-search-"));
  temporaryDirectories.push(dataDir);
  const database = createDatabase(join(dataDir, "gateway.sqlite"), resolve("drizzle"));
  const service = new FilesService(database.db, dataDir);
  service.initializeCatalog();
  return { ...database, service, dataDir };
}

let sourceSeq = 0;
async function addFile(
  service: FilesService,
  originalName: string,
  options: { content?: string; sourceKind?: "manual-upload" | "agent-generated" } = {},
): Promise<string> {
  sourceSeq += 1;
  const imported = await service.importFile({
    sourceKind: options.sourceKind ?? "manual-upload",
    sourceKey: `manual:search:${sourceSeq}`,
    originalName,
    buffer: Buffer.from(options.content ?? `# ${originalName}\n\nbody ${sourceSeq}\n`, "utf8"),
  });
  return imported.fileEntryId;
}

function runInput(overrides: Partial<StartRuntimeRunInput> = {}): StartRuntimeRunInput {
  return {
    runId: "run-1",
    roomId: null,
    sessionId: "session-1",
    runtimeSessionRef: null,
    prompt: "找一下那份报告",
    pageLabel: "chat",
    ...overrides,
  };
}

describe("FilesService.searchCatalog", () => {
  it("按文件名子串搜索，同时匹配原始文件名与显示名", async () => {
    const test = await catalogForTest();
    const reportId = await addFile(test.service, "智能家居行业调研报告.md");
    await addFile(test.service, "季度预算.md");

    const byName = test.service.searchCatalog("智能家居");
    expect(byName.total).toBe(1);
    expect(byName.items.map((item) => item.id)).toEqual([reportId]);
    expect(byName.items[0]!.originalName).toBe("智能家居行业调研报告.md");

    // 子串命中（不是前缀匹配）。
    expect(test.service.searchCatalog("调研").total).toBe(1);
    expect(test.service.searchCatalog("预算").total).toBe(1);
    expect(test.service.searchCatalog("不存在的名字").total).toBe(0);

    // 重命名后的显示名也参与匹配。
    test.service.renameCatalogEntry(reportId, "智能家居 2026 终稿");
    const byDisplayName = test.service.searchCatalog("终稿");
    expect(byDisplayName.total).toBe(1);
    expect(byDisplayName.items[0]!.displayName).toBe("智能家居 2026 终稿");
  });

  it("按扩展名过滤（.docx / docx / 大写都接受）", async () => {
    const test = await catalogForTest();
    await addFile(test.service, "报告.md");
    const txtId = await addFile(test.service, "备注.txt");

    expect(test.service.searchCatalog("", { extensions: ["txt"] }).items.map((item) => item.id)).toEqual([txtId]);
    expect(test.service.searchCatalog("", { extensions: [".TXT"] }).items.map((item) => item.id)).toEqual([txtId]);
    expect(test.service.searchCatalog("", { extensions: [".md"] }).items.map((item) => item.originalName)).toEqual(["报告.md"]);
    const both = test.service.searchCatalog("", { extensions: ["md", "txt"] });
    expect(both.total).toBe(2);
  });

  it("scope：产物库只出 agent-generated/artifact-imported，资料库是其余来源", async () => {
    const test = await catalogForTest();
    const material = await addFile(test.service, "客户给的报告.md");
    const generated = await addFile(test.service, "你生成的分析报告.docx", { sourceKind: "agent-generated" });

    // 默认 all：两栏都出，AI 才知道库里到底有什么。
    expect(test.service.searchCatalog("报告").items.map((item) => item.id).sort())
      .toEqual([material, generated].sort());

    const artifacts = test.service.searchCatalog("报告", { scope: "artifacts" });
    expect(artifacts.items.map((item) => item.id)).toEqual([generated]);
    expect(artifacts.total).toBe(1);

    const library = test.service.searchCatalog("报告", { scope: "library" });
    expect(library.items.map((item) => item.id)).toEqual([material]);

    // scope 与扩展名/工作区叠加时按 AND 生效。
    expect(test.service.searchCatalog("报告", { scope: "library", extensions: ["docx"] }).total).toBe(0);
  });

  it("排除已删除条目", async () => {
    const test = await catalogForTest();
    const id = await addFile(test.service, "待删除报告.md");
    expect(test.service.searchCatalog("待删除").total).toBe(1);
    test.db.update(fileEntries).set({ deletedAt: new Date() }).where(eq(fileEntries.id, id)).run();
    expect(test.service.searchCatalog("待删除").total).toBe(0);
  });

  it("按更新时间倒序，limit/offset 分页且 total 不受分页影响", async () => {
    const test = await catalogForTest();
    const ids = [
      await addFile(test.service, "报告一.md"),
      await addFile(test.service, "报告二.md"),
      await addFile(test.service, "报告三.md"),
    ];
    const base = Date.parse("2026-01-01T00:00:00.000Z");
    ids.forEach((id, index) => {
      test.db.update(fileEntries).set({ updatedAt: new Date(base + index * 1_000) })
        .where(eq(fileEntries.id, id)).run();
    });

    const page1 = test.service.searchCatalog("报告", { limit: 2 });
    expect(page1.total).toBe(3);
    expect(page1.items.map((item) => item.originalName)).toEqual(["报告三.md", "报告二.md"]);

    const page2 = test.service.searchCatalog("报告", { limit: 2, offset: 2 });
    expect(page2.total).toBe(3);
    expect(page2.items.map((item) => item.originalName)).toEqual(["报告一.md"]);

    // limit 越界收敛到 1..100（防止模型传 10000 把上下文撑爆）。
    expect(test.service.searchCatalog("报告", { limit: 10_000 }).items.length).toBe(3);
    expect(test.service.searchCatalog("报告", { limit: 0 }).items.length).toBe(1);
  });

  it("资料库图片经 file_search 拿到的 materialRef 能按内容哈希取回原字节", async () => {
    const test = await catalogForTest();
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(16, 7),
    ]);
    const imported = await test.service.importFile({
      sourceKind: "manual-upload",
      sourceKey: "manual:search:logo",
      originalName: "产品logo.png",
      buffer: png,
    });
    const tool = createFileSearchPiTool({ files: () => test.service });

    const payload = JSON.parse((await tool.execute(runInput(), {
      extension: ["png", "jpg", "jpeg", "webp", "gif"],
      scope: "library",
    })).content) as { items: Array<{ fileId: string; materialRef?: string }> };

    expect(payload.items).toHaveLength(1);
    expect(payload.items[0]!.fileId).toBe(imported.fileEntryId);
    expect(payload.items[0]!.materialRef).toBe(`everroom-material://${imported.contentHash}`);

    // 引用交给素材取图接口（桌面端回源走的就是它）必须拿得到图片字节。
    const material = await new MaterialsService(test.db, test.dataDir)
      .readByHash(payload.items[0]!.materialRef!.replace("everroom-material://", ""));
    expect(material?.mime).toBe("image/png");
    expect(Buffer.from(material!.buffer).equals(png)).toBe(true);
  });
});

interface SearchOptions {
  extensions?: readonly string[];
  scope?: "all" | "library" | "artifacts";
  limit?: number;
  offset?: number;
}

interface SearchHit {
  id: string;
  originalName: string;
  displayName: string | null;
  updatedAt: string;
  dataType: string | null;
  contentHash: string;
  sourceKind: string;
}

const IMAGE_HASH = "ab".repeat(32);

function imageHit(overrides: Partial<SearchHit> = {}): SearchHit {
  return {
    id: "fe-img",
    originalName: "产品logo.png",
    displayName: null,
    updatedAt: "2026-10-30T10:00:00.000Z",
    dataType: "image",
    contentHash: IMAGE_HASH,
    sourceKind: "manual-upload",
    ...overrides,
  };
}

type SearchCatalogStub = Mock<(
  query: string,
  options?: SearchOptions,
) => { total: number; items: SearchHit[] }>;

describe("file_search pi 工具", () => {
  function toolWith(searchCatalog: SearchCatalogStub) {
    return createFileSearchPiTool({ files: () => ({ searchCatalog }) });
  }

  it("透传 query/extension/workspace/limit，返回 fileId + 文件名 + 时间 + 归属", async () => {
    const searchCatalog: SearchCatalogStub = vi.fn((_query: string, _options?: SearchOptions) => ({
      total: 1,
      items: [{
        id: "fe-9",
        originalName: "智能家居行业调研报告.docx",
        displayName: "调研报告",
        updatedAt: "2026-10-30T10:00:00.000Z",
        dataType: "office-doc",
        contentHash: "cd".repeat(32),
        sourceKind: "manual-upload",
      }],
    }));
    const result = await toolWith(searchCatalog).execute(
      runInput(),
      { query: "调研报告", extension: "docx", limit: 5 },
    );

    expect(searchCatalog).toHaveBeenCalledOnce();
    expect(searchCatalog.mock.calls[0]).toEqual([
      "调研报告",
      { extensions: ["docx"], limit: 5 },
    ]);
    const payload = JSON.parse(result.content) as {
      total: number;
      items: Array<Record<string, unknown>>;
    };
    expect(payload.total).toBe(1);
    expect(payload.items[0]).toMatchObject({
      fileId: "fe-9",
      originalName: "智能家居行业调研报告.docx",
      displayName: "调研报告",
      extension: ".docx",
      kind: "word",
      updatedAt: "2026-10-30T10:00:00.000Z",
    });
    // 非图片条目不带素材引用。
    expect(payload.items[0]).not.toHaveProperty("materialRef");
    expect((result.details as { returned: number }).returned).toBe(1);
  });

  it("extension 可传数组（用户说“刚上传的 logo/图片”时 agent 会传多个扩展名）", async () => {
    const searchCatalog: SearchCatalogStub = vi.fn(() => ({ total: 0, items: [] }));
    await toolWith(searchCatalog).execute(runInput(), {
      query: "logo",
      extension: ["png", "jpg", "jpeg"],
    });
    expect(searchCatalog.mock.calls[0]).toEqual([
      "logo",
      { extensions: ["png", "jpg", "jpeg"], limit: 10 },
    ]);
  });

  it("extension 序列化成 JSON 字符串或逗号分隔时自动解开，不再校验失败", async () => {
    const searchCatalog: SearchCatalogStub = vi.fn(() => ({ total: 0, items: [] }));
    const tool = toolWith(searchCatalog);
    // deepseek 实测：数组参数被写成 JSON 字符串。
    await tool.execute(runInput(), { query: "锥光", extension: '["md", "markdown", "txt"]' });
    expect(searchCatalog.mock.calls[0]![1]).toMatchObject({ extensions: ["md", "markdown", "txt"] });
    await tool.execute(runInput(), { query: "锥光", extension: "png, jpg" });
    expect(searchCatalog.mock.calls[1]![1]).toMatchObject({ extensions: ["png", "jpg"] });
  });

  it("图片条目带 materialRef（everroom-material:// + 内容哈希）；哈希不合法的图片不给引用", async () => {
    const searchCatalog: SearchCatalogStub = vi.fn(() => ({
      total: 2,
      items: [
        imageHit(),
        imageHit({ id: "fe-broken", originalName: "损坏.png", contentHash: "" }),
      ],
    }));
    const payload = JSON.parse((await toolWith(searchCatalog).execute(runInput(), {
      extension: ["png"],
      scope: "library",
    })).content) as { items: Array<{ fileId: string; materialRef?: string }> };

    expect(payload.items[0]!.materialRef).toBe(`everroom-material://${IMAGE_HASH}`);
    // 给不出能回源的引用时宁可不给，免得模型拿去写脚本后落一堆占位图。
    expect(payload.items[1]).not.toHaveProperty("materialRef");
  });

  it("结果全是图片时提示语讲配图，不再讲改 Word；图片与文档混排时两种提示都给", async () => {
    const onlyImages: SearchCatalogStub = vi.fn(() => ({ total: 1, items: [imageHit()] }));
    const imagePayload = JSON.parse(
      (await toolWith(onlyImages).execute(runInput(), { extension: ["png"] })).content,
    ) as { hint: string };
    expect(imagePayload.hint).toContain("materialRef");
    expect(imagePayload.hint).toContain("addImage");
    expect(imagePayload.hint).not.toContain("要改 Word");

    const mixed: SearchCatalogStub = vi.fn(() => ({
      total: 2,
      items: [imageHit(), imageHit({ id: "fe-doc", originalName: "报告.docx", dataType: "office-doc" })],
    }));
    const mixedPayload = JSON.parse(
      (await toolWith(mixed).execute(runInput(), { query: "产品" })).content,
    ) as { hint: string };
    expect(mixedPayload.hint).toContain("要改 Word");
    expect(mixedPayload.hint).toContain("materialRef");
  });

  it("limit 缺省 10、越界收敛 50", async () => {
    const searchCatalog: SearchCatalogStub = vi.fn((_query: string, _options?: SearchOptions) => ({
      total: 0,
      items: [],
    }));
    const tool = toolWith(searchCatalog);

    await tool.execute(runInput(), { query: "x" });
    expect(searchCatalog.mock.calls[0]![1]).toMatchObject({ limit: 10 });

    await tool.execute(runInput(), { query: "x", limit: 999 });
    expect(searchCatalog.mock.calls[1]![1]).toMatchObject({ limit: 50 });


  });

  it("scope=artifacts 透传给服务，并在每条结果与提示里标出产物/资料", async () => {
    const searchCatalog: SearchCatalogStub = vi.fn(() => ({
      total: 2,
      items: [
        {
          id: "fe-art",
          originalName: "季度复盘.pptx",
          displayName: null,
          updatedAt: "2026-10-30T10:00:00.000Z",
          dataType: "office-slides",
          contentHash: "ef".repeat(32),
          sourceKind: "agent-generated",
        },
        {
          id: "fe-src",
          originalName: "客户原始数据.xlsx",
          displayName: null,
          updatedAt: "2026-10-29T10:00:00.000Z",
          dataType: "office-sheet",
          contentHash: "12".repeat(32),
          sourceKind: "manual-upload",
        },
      ],
    }));
    const result = await toolWith(searchCatalog).execute(runInput(), { query: "复盘", scope: "artifacts" });
    expect(searchCatalog.mock.calls[0]![1]).toMatchObject({ scope: "artifacts" });

    const payload = JSON.parse(result.content) as {
      scope: string;
      items: Array<Record<string, unknown>>;
      hint: string;
    };
    expect(payload.scope).toBe("artifacts");
    expect(payload.items[0]).toMatchObject({ scope: "产物", scopeKey: "artifacts", sourceKind: "agent-generated" });
    expect(payload.items[1]).toMatchObject({ scope: "资料", scopeKey: "library" });

    // 不传 scope（整库搜）且两栏都有命中时，提示要把「按 scope 字段挑」说出来。
    const mixed = JSON.parse((await toolWith(searchCatalog).execute(runInput(), { query: "复盘" })).content) as {
      scope: string;
      hint: string;
    };
    expect(mixed.scope).toBe("all");
    expect(mixed.hint).toContain("按 scope 字段");
  });

  it("scope 省略或传不认识的值都按整库搜；空结果提示标出查的是哪一栏", async () => {
    const searchCatalog: SearchCatalogStub = vi.fn(() => ({ total: 0, items: [] }));
    const tool = toolWith(searchCatalog);

    // 省略 = 整库，不向服务层传 scope，提示里说的是「全部文件」。
    const omitted = JSON.parse((await tool.execute(runInput(), { query: "报告" })).content) as { hint: string };
    expect(searchCatalog.mock.calls[0]![1]).not.toHaveProperty("scope");
    expect(omitted.hint).toContain("全部文件");

    // 限定产物库时，空结果要明确告诉模型「查的是产物库」并允许再搜整库。
    const artifacts = JSON.parse(
      (await tool.execute(runInput(), { query: "报告", scope: "artifacts" })).content,
    ) as { hint: string };
    expect(artifacts.hint).toContain("产物里没有");
    expect(artifacts.hint).toContain("scope=all");
    expect(artifacts.hint).toContain("换个关键词");

    // 模型偶尔会瞎编枚举值：按整库兜底，不报错。
    await tool.execute(runInput(), { query: "报告", scope: "乱写" });
    expect(searchCatalog.mock.calls[2]![1]).not.toHaveProperty("scope");
  });

  it("空查询 + 空结果给可执行提示，而不是报错", async () => {
    const result = await toolWith(vi.fn((_query: string, _options?: SearchOptions) => ({ total: 0, items: [] })))
      .execute(runInput(), { query: "找不到" });
    const payload = JSON.parse(result.content) as { total: number; items: unknown[]; hint: string };
    expect(payload.total).toBe(0);
    expect(payload.items).toEqual([]);
    expect(payload.hint).toContain("换个关键词");
  });

  it("文件服务未就绪时报 FILE_SERVICE_UNAVAILABLE", async () => {
    const tool = createFileSearchPiTool({ files: () => null });
    await expect(tool.execute(runInput(), { query: "x" }))
      .rejects.toThrow(/FILE_SERVICE_UNAVAILABLE/);
  });

  it("绑定 roomId 且提供 roomFileIds 时标出 inCurrentRoom 并把当前项目文件排在前面", async () => {
    const searchCatalog: SearchCatalogStub = vi.fn(() => ({
      total: 2,
      items: [
        {
          id: "fe-other",
          originalName: "其他项目财务表.xlsx",
          displayName: null,
          updatedAt: "2026-10-30T11:00:00.000Z",
          dataType: "office-sheet",
          contentHash: "11".repeat(32),
          sourceKind: "manual-upload",
        },
        {
          id: "fe-mine",
          originalName: "本项目财务表.xlsx",
          displayName: null,
          updatedAt: "2026-10-30T10:00:00.000Z",
          dataType: "office-sheet",
          contentHash: "22".repeat(32),
          sourceKind: "manual-upload",
        },
      ],
    }));
    const tool = createFileSearchPiTool({
      files: () => ({ searchCatalog }),
      roomFileIds: (roomId) => roomId === "room-1" ? new Set(["fe-mine"]) : new Set(),
    });
    const res = JSON.parse((await tool.execute({ ...runInput(), roomId: "room-1" }, { query: "财务表" })).content) as {
      items: Array<{ fileId: string; inCurrentRoom?: boolean }>;
      hint: string;
    };
    expect(res.items.map((item) => [item.fileId, item.inCurrentRoom])).toEqual([
      ["fe-mine", true],
      ["fe-other", false],
    ]);
    expect(res.hint).toContain("inCurrentRoom=true");
  });
});