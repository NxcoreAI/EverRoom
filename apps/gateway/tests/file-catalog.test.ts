import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Fastify from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDatabase } from "../src/infrastructure/database/client.js";
import { FilesService } from "../src/modules/files/service.js";
import { storageRelPath } from "../src/modules/files/storage.js";
import { filesRoutes } from "../src/modules/files/routes.js";
import { FileClusteringService } from "../src/modules/files/clustering-service.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) =>
    rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  ));
});

async function catalogForTest() {
  const dataDir = await mkdtemp(join(tmpdir(), "nxcore-file-catalog-"));
  temporaryDirectories.push(dataDir);
  const database = createDatabase(join(dataDir, "gateway.sqlite"), resolve("drizzle"));
  const service = new FilesService(database.db, dataDir);
  service.initializeCatalog();
  return { ...database, service, dataDir };
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (check()) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 5));
  }
  throw new Error("condition not reached");
}

describe("unified file catalog", () => {
  it("references local files without retaining an internal original mirror", async () => {
    const test = await catalogForTest();
    const buffer = Buffer.from("# shared", "utf8");
    const sourcePath = join(test.dataDir, "shared.md");
    await writeFile(sourcePath, buffer);
    const first = await test.service.importFile({
      sourceKind: "manual-upload", sourceKey: "manual:1", originalName: "shared.md", buffer,
    });
    const second = await test.service.importLocalFileReference({
      sourceKind: "local-folder", sourceKey: "local:source:item", originalName: "shared.md",
      sourcePath, contentHash: createHash("sha256").update(buffer).digest("hex"), byteSize: buffer.byteLength,
      localSourceId: "source", localItemId: "item",
    });

    expect(first.fileEntryId).not.toBe(second.fileEntryId);
    expect(second.blobDeduped).toBe(false);
    expect(test.service.catalogStoragePathOf(second.fileEntryId)).toBe(sourcePath);
    // The only CAS object belongs to the manual upload; the local projection
    // merely shares its metadata and never creates another mirror.
    expect(test.sqlite.prepare("SELECT COUNT(*) count FROM file_entries").get()).toMatchObject({ count: 2 });
    expect(test.sqlite.prepare("SELECT COUNT(*) count FROM file_blobs").get()).toMatchObject({ count: 1 });
    test.sqlite.close();
  });

  it("marks a broken local link missing while retaining parsed markdown", async () => {
    const test = await catalogForTest();
    const buffer = Buffer.from("# retained markdown");
    const sourcePath = join(test.dataDir, "draft.md");
    await writeFile(sourcePath, buffer);
    const imported = await test.service.importLocalFileReference({
      sourceKind: "local-folder", sourceKey: "local:s:i", originalName: "draft.md", sourcePath,
      contentHash: createHash("sha256").update(buffer).digest("hex"), byteSize: buffer.byteLength,
      localSourceId: "s", localItemId: "i",
    });
    expect(imported.contentHash).toBe(createHash("sha256").update(buffer).digest("hex"));
    await expect(readFile(join(test.dataDir, storageRelPath(imported.contentHash)))).rejects.toThrow();
    const parsedId = test.service.ensureParsed(imported.contentHash, buffer.toString("utf8"), "markdown@1");
    test.service.touchVersionParsed(imported.fileEntryId, imported.fileVersionId, parsedId, "event-local");
    await rm(sourcePath);

    expect(test.service.catalogStoragePathOf(imported.fileEntryId)).toBeNull();
    expect(test.service.catalogMarkdownOf(imported.fileEntryId)).toBe("# retained markdown");
    expect(test.service.listCatalog().items[0]).toMatchObject({ processingState: "missing", parsed: true });
    test.sqlite.close();
  });

  it("recovers a running file job and disposes only after its worker settles", async () => {
    const test = await catalogForTest();
    const imported = await test.service.importFile({
      sourceKind: "manual-upload", sourceKey: "manual:recover", originalName: "recover.md", buffer: Buffer.from("body"),
    });
    test.sqlite.prepare("UPDATE jobs SET status = 'running' WHERE id = ?").run(imported.jobId);
    test.service.initializeCatalog();
    let release!: () => void;
    const blocked = new Promise<void>((resolveBlocked) => { release = resolveBlocked; });
    const parsedId = test.service.ensureParsed(imported.contentHash, "body", "markdown@1");
    const ingestor = vi.fn(async () => {
      await blocked;
      return { eventId: "event-1", parsedId, dataType: "document" };
    });
    test.service.setVersionIngestor(ingestor);
    await waitFor(() => ingestor.mock.calls.length === 1);
    const disposing = test.service.dispose();
    let disposed = false;
    void disposing.then(() => { disposed = true; });
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    expect(disposed).toBe(false);
    release();
    await disposing;
    expect(test.sqlite.prepare("SELECT status FROM jobs WHERE id = ?").get(imported.jobId)).toMatchObject({ status: "completed" });
    test.sqlite.close();
  });

  it("exposes one capability registry and filters unsupported formats", async () => {
    const test = await catalogForTest();
    const extensions = test.service.capabilities().map((item) => item.extension);
    expect(extensions).toContain(".docx");
    expect(extensions).toContain(".doc");
    expect(extensions).toContain(".docm");
    expect(extensions).toContain(".xls");
    expect(extensions).toContain(".xlsm");
    expect(extensions).toContain(".ppt");
    expect(extensions).toContain(".pptm");
    expect(extensions).toContain(".pdf");
    // 旧版格式（odt）能经 LibreOffice 转换后读；系统导出的 JSON 也算资料（2026-11 起收）。
    expect(extensions).toContain(".odt");
    expect(extensions).toContain(".json");
    await expect(test.service.importFile({
      sourceKind: "manual-upload", sourceKey: "manual:mp4", originalName: "unsupported.mp4", buffer: Buffer.from("mp4"),
    })).rejects.toThrow("不支持的文件格式");
    // JSON 现在能进文件库（统一导入路径会解析它）。
    await expect(test.service.importFile({
      sourceKind: "manual-upload", sourceKey: "manual:json", originalName: "ok.json", buffer: Buffer.from("{}"),
    })).resolves.toBeTruthy();
    expect(test.sqlite.prepare("SELECT COUNT(*) count FROM file_entries").get()).toMatchObject({ count: 1 });
    test.sqlite.close();
  });

  it("accepts the streaming multipart import contract", async () => {
    const test = await catalogForTest();
    const app = Fastify().withTypeProvider<TypeBoxTypeProvider>();
    await app.register(filesRoutes(test.service));
    const form = new FormData();
    form.append("metadata", JSON.stringify({
      sourceKind: "manual-upload", sourceKey: "manual:multipart", originalName: "stream.md",
    }));
    form.append("file", new Blob(["# streamed"]), "stream.md");
    const response = await app.inject({ method: "POST", url: "/v1/file-imports", payload: form });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({ versionDeduped: false });
    expect(test.service.listCatalog()).toMatchObject({ total: 1 });
    await app.close();
    await test.service.dispose();
    test.sqlite.close();
  });

  it("clusters exact content deterministically and lets users pin the shared title", async () => {
    const test = await catalogForTest();
    const clustering = new FileClusteringService(test.db, null, null, null);
    test.service.setVersionClassifier((entryId, versionId) => clustering.enqueue(entryId, versionId));
    clustering.initialize();
    const buffer = Buffer.from("# Launch plan\n\nMilestones", "utf8");
    const first = await test.service.importFile({
      sourceKind: "manual-upload", sourceKey: "manual:cluster-a", originalName: "plan.md", buffer,
    });
    const parsedId = test.service.ensureParsed(first.contentHash, buffer.toString("utf8"), "markdown@1");
    test.service.touchVersionParsed(first.fileEntryId, first.fileVersionId, parsedId, "event-a");
    await waitFor(() => Boolean(test.service.listCatalog().items[0]?.clusterId));

    const copyPath = join(test.dataDir, "copy.md");
    await writeFile(copyPath, buffer);
    const second = await test.service.importLocalFileReference({
      sourceKind: "local-folder", sourceKey: "local:cluster-b", originalName: "copy.md", sourcePath: copyPath,
      contentHash: createHash("sha256").update(buffer).digest("hex"), byteSize: buffer.byteLength,
      localSourceId: "cluster", localItemId: "copy",
    });
    test.service.touchVersionParsed(second.fileEntryId, second.fileVersionId, parsedId, "event-b");
    await waitFor(() => test.service.listCatalog().items.every((item) => Boolean(item.clusterId)));
    const catalog = test.service.listCatalog().items;
    expect(new Set(catalog.map((item) => item.clusterId)).size).toBe(1);
    const clusterId = catalog[0]!.clusterId!;
    expect(clustering.pinTitle(clusterId, "2026 Launch Plan")).toMatchObject({
      canonicalTitle: "2026 Launch Plan", titlePinned: true, titleSource: "user",
    });
    expect(test.service.listCatalog().items.every((item) => item.sharedTitle === "2026 Launch Plan")).toBe(true);
    await clustering.dispose();
    await test.service.dispose();
    test.sqlite.close();
  });

  it("catalogEntry 目录超过一页时仍能按 id 命中（分页兜底）", async () => {
    const test = await catalogForTest();
    const deep = {
      id: "file-deep", originalName: "deep.pptx", displayName: null, sharedTitle: "deep.pptx",
      sourceKind: "agent-generated", sourceLabel: "Agent 生成", relativePath: null, provider: null,
      bytes: 1, dataType: "slides", agentCategory: null, summary: null, tags: [],
      processingState: "ready", clusterId: null, contentHash: "a".repeat(64), currentVersionId: null,
      parsed: false, updatedAt: new Date().toISOString(),
    } as never;
    const pages = new Map<number, { items: never[]; total: number }>([
      [0, { items: [], total: 250 }],
      [200, { items: [deep], total: 250 }],
    ]);
    vi.spyOn(test.service, "listCatalog").mockImplementation(((limit = 100, offset = 0) => (
      pages.get(offset) ?? { items: [], total: 250 }
    )) as never);
    expect(test.service.catalogEntry("file-deep")).toMatchObject({ id: "file-deep", originalName: "deep.pptx" });
    expect(test.service.catalogEntry("file-missing")).toBeNull();
    await test.service.dispose();
    test.sqlite.close();
  });

  it("accepts artifact-imported office uploads as a first-class source kind", async () => {
    const test = await catalogForTest();
    const imported = await test.service.importFileStream({
      sourceKind: "artifact-imported", sourceKey: "artifact:path:case1", originalName: "方案.docx",
      stream: Readable.from([Buffer.from("PK\u0003\u0004 stub")]),
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      roomId: "room-1", pipelines: { room: true, wiki: false, memory: true },
    });
    expect(imported.fileEntryId).toBeTruthy();
    // 目录回读带出来源与标签（产物导入），渲染端产物库按该 kind 分流。
    expect(test.service.catalogEntry(imported.fileEntryId)).toMatchObject({
      sourceKind: "artifact-imported",
      sourceLabel: "产物导入",
      originalName: "方案.docx",
    });
    // 同 sourceKey 重导入命中同一 entry（版本链），不铸新条目。
    const again = await test.service.importFileStream({
      sourceKind: "artifact-imported", sourceKey: "artifact:path:case1", originalName: "方案.docx",
      stream: Readable.from([Buffer.from("PK\u0003\u0004 v2")]),
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      roomId: "room-1", pipelines: { room: true, wiki: false, memory: true },
    });
    expect(again.fileEntryId).toBe(imported.fileEntryId);
    expect(again.versionDeduped).toBe(false);
    await test.service.dispose();
    test.sqlite.close();
  });
});
