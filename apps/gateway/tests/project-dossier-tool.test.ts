import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  documents,
  faDealCallReports,
  faDealDocuments,
  faDealTracklog,
  faInvestmentFirms,
  faProjects,
  fileBlobs,
  fileEntries,
  fileVersions,
  parsedDocuments,
  projectCloudMounts,
  roomDocumentLinks,
} from "../src/infrastructure/database/schema.js";
import type { CloudDriveService } from "../src/modules/cloud-drive/service.js";
import { FaDataService } from "../src/modules/fa-data/service.js";
import { createProjectDossierPiTool } from "../src/modules/fa-materials/project-dossier-tool.js";
import { createFaWorkbenchDb, FA_TEST_NOW, seedRoom, type FaTestDb } from "./fa-workbench-testkit.js";

let test: FaTestDb;
let faData: FaDataService;

beforeAll(() => {
  test = createFaWorkbenchDb();
  faData = new FaDataService(test.db, () => FA_TEST_NOW);
});

afterAll(() => {
  test.cleanup();
});

describe("project_dossier 工具", () => {
  it("仅在绑定项目/Room 的运行中暴露", () => {
    const tool = createProjectDossierPiTool({
      db: test.db,
      faDataService: () => faData,
      knowledgeService: () => null,
      roomOverviewService: () => null,
      cloudDriveService: () => null,
    });
    expect(tool.when?.({
      runId: "r1", sessionId: "s1", runtimeSessionRef: null, prompt: "test", pageLabel: "FA 首页", roomId: null,
    })).toBe(false);
    expect(tool.when?.({
      runId: "r2", sessionId: "s1", runtimeSessionRef: null, prompt: "test", pageLabel: "FA 项目", roomId: "room-1",
    })).toBe(true);
  });

  it("单次调用聚合档案、立项评估、投资人反馈、Room 文档、项目文件（去重与图片 ref）及未挂载云盘提示", async () => {
    seedRoom(test.db, "room-dossier-1", "智算星云", "项目");
    test.db.insert(faProjects).values({
      id: "deal-dossier-1",
      roomId: "room-dossier-1",
      shortName: "智算星云",
      companyFullName: "智算星云科技有限公司",
      track: ["AI基础设施与数据安全"],
      fundingRound: "Pre-A",
      fundingAmount: "3000万",
      status: "执行中",
      highlights: "算力调度效率提升 3 倍",
    }).run();

    test.db.insert(faDealCallReports).values({
      id: "cr-1",
      dealId: "deal-dossier-1",
      meetingDate: "2026-11-20",
      businessDetails: "主营 GPU 集群虚拟化软件，已签约 4 家头部客户。",
      teamBackground: "核心团队来自一线云厂商系统内核组。",
      fundingHistoryExpectation: "天使轮 1000 万，本轮拟融资 3000 万。",
      meetingNotes: "<p>创始人预期明年 ARR 翻倍至 6000 万。</p>",
      scoreIndustry: 88,
      scoreTeam: 90,
      scoreCompetitiveness: 85,
      scoreFinancials: 80,
      scoreValuation: 78,
    }).run();

    test.db.insert(faInvestmentFirms).values({
      id: "firm-1",
      orgName: "星辰创投",
    }).run();
    test.db.insert(faDealTracklog).values({
      id: "tl-1",
      dealId: "deal-dossier-1",
      firmId: "firm-1",
      followStatus: "已路演",
      bpSent: true,
      investorFeedback: "关注毛利率与大客户续约率",
    }).run();

    test.db.insert(documents).values({
      id: "doc-1",
      title: "访谈纪要",
      contentJson: { type: "doc", content: [] },
      origin: "native",
      createdAt: FA_TEST_NOW,
      updatedAt: FA_TEST_NOW,
    }).run();
    test.db.insert(roomDocumentLinks).values({
      roomId: "room-dossier-1",
      documentId: "doc-1",
    }).run();

    const hashImg = "a".repeat(64);
    const hashPdf1 = "b".repeat(64);
    const hashPdf2 = "c".repeat(64);
    const hashMd = "d".repeat(64);
    for (const [hash, path, mime] of [
      [hashImg, "/tmp/1", "image/png"],
      [hashPdf1, "/tmp/2", "application/pdf"],
      [hashPdf2, "/tmp/3", "application/pdf"],
      [hashMd, "/tmp/4", "text/markdown"],
    ] as const) {
      test.db.insert(fileBlobs).values({
        contentHash: hash,
        storagePath: path,
        byteSize: 128,
        mime,
        createdAt: FA_TEST_NOW,
      }).run();
    }

    const oldTime = new Date(FA_TEST_NOW.getTime() - 3_600_000);
    const newerTime = FA_TEST_NOW;
    for (const row of [
      { id: "fe-img", name: "产品架构图.png", ext: ".png", hash: hashImg, at: newerTime },
      { id: "fe-bp-v1", name: "智算星云BP_v1.pdf", ext: ".pdf", hash: hashPdf1, at: oldTime },
      { id: "fe-bp-v2", name: "智算星云BP_v2.pdf", ext: ".pdf", hash: hashPdf2, at: newerTime },
      { id: "fe-md", name: "访谈纪要.md", ext: ".md", hash: hashMd, at: oldTime },
    ]) {
      test.db.insert(fileEntries).values({
        id: row.id,
        sourceKind: "manual-upload",
        sourceKey: `manual:${row.id}`,
        originalName: row.name,
        extension: row.ext,
        currentVersionId: `fv-${row.id}`,
        state: "ready",
        createdAt: row.at,
        updatedAt: row.at,
      }).run();
      test.db.insert(fileVersions).values({
        id: `fv-${row.id}`,
        fileEntryId: row.id,
        versionNo: 1,
        contentHash: row.hash,
        parserId: "test",
        parserVersion: 1,
        status: "parsed",
        createdAt: row.at,
      }).run();
    }
    test.db.insert(faDealDocuments).values({
      id: "dd-bp-v2",
      dealId: "deal-dossier-1",
      docType: "bp",
      fileName: "智算星云BP_v2.pdf",
      fileUrl: "fe-bp-v2",
      localFileId: "fe-bp-v2",
    }).run();

    const tool = createProjectDossierPiTool({
      db: test.db,
      faDataService: () => faData,
      knowledgeService: () => ({
        resolveRoomWikiId: () => "wiki-1",
        listRoomFiles: () => [
          {
            id: "fe-img",
            originalName: "产品架构图.png",
            bytes: 128,
            title: null,
            status: "ready",
            decidedBy: "auto",
            confidence: 1,
            sourceKind: "manual-upload",
            uploadedAt: newerTime,
            versionNo: 1,
            updatedAt: newerTime,
          },
          {
            id: "fe-bp-v1",
            originalName: "智算星云BP_v1.pdf",
            bytes: 128,
            title: null,
            status: "ready",
            decidedBy: "auto",
            confidence: 1,
            sourceKind: "manual-upload",
            uploadedAt: oldTime,
            versionNo: 1,
            updatedAt: oldTime,
          },
          {
            id: "fe-md",
            originalName: "访谈纪要.md",
            bytes: 128,
            title: null,
            status: "ready",
            decidedBy: "auto",
            confidence: 1,
            sourceKind: "manual-upload",
            uploadedAt: oldTime,
            versionNo: 1,
            updatedAt: oldTime,
          },
        ],
      }),
      roomOverviewService: () => ({
        get: () => ({
          roomId: "room-dossier-1",
          overview: [{ id: "c1", text: "专注 GPU 集群虚拟化" }],
          status: [{ id: "c2", text: "Pre-A 轮路演推进中" }],
          entities: [{ id: "c3", text: "智算星云" }],
          nextSteps: [],
          timeline: [],
        } as never),
      }),
      cloudDriveService: () => null,
    });

    const res = await tool.execute({
      runId: "run-1",
      sessionId: "sess-1",
      runtimeSessionRef: null,
      prompt: "做份 BP",
      pageLabel: "FA 项目",
      roomId: "room-dossier-1",
    }, {});
    const data = JSON.parse(res.content) as {
      ok: boolean;
      deal: {
        profile: Record<string, unknown>;
        callReport: Record<string, unknown>;
        investorFeedback: { totalEngagements: number; bpSentCount: number; recentItems: Array<{ firm: string; feedback: string }> };
      };
      roomDocuments: { total: number; items: Array<{ documentId: string; title: string }> };
      projectFiles: {
        total: number;
        items: Array<{ fileId: string; materialRef?: string; docType?: string }>;
        dedupeHint: string | null;
      };
      cloudDrive: { status: string };
      roomOverview: { hasWiki: boolean; overview: string[] };
    };

    expect(data.ok).toBe(true);
    expect(data.deal.profile.short_name).toBe("智算星云");
    expect(data.deal.callReport.business_details).toContain("GPU 集群虚拟化");
    expect(data.deal.callReport.team_background).toContain("内核组");
    expect(data.deal.callReport.meeting_notes).toBe("创始人预期明年 ARR 翻倍至 6000 万。");
    expect(data.deal.investorFeedback.totalEngagements).toBe(1);
    expect(data.deal.investorFeedback.bpSentCount).toBe(1);
    expect(data.deal.investorFeedback.recentItems[0]).toMatchObject({
      firm: "星辰创投",
      feedback: "关注毛利率与大客户续约率",
    });

    expect(data.roomDocuments.total).toBe(1);
    expect(data.roomDocuments.items[0]!.documentId).toBe("doc-1");

    // 过滤掉了与 Room 文档同名的 访谈纪要.md；保留了图片与两个版本的 BP 并附带去重提示
    const fileIds = data.projectFiles.items.map((f) => f.fileId);
    expect(fileIds).not.toContain("fe-md");
    expect(fileIds).toContain("fe-img");
    expect(fileIds).toContain("fe-bp-v2");
    expect(data.projectFiles.items.find((f) => f.fileId === "fe-img")?.materialRef).toBe(`everroom-material://${hashImg}`);
    expect(data.projectFiles.items.find((f) => f.fileId === "fe-bp-v2")?.docType).toBe("bp");
    expect(data.projectFiles.dedupeHint).toContain("只读最新一版");

    expect(data.cloudDrive.status).toBe("not_mounted");
    expect(data.roomOverview.hasWiki).toBe(true);
    expect(data.roomOverview.overview).toEqual(["专注 GPU 集群虚拟化"]);
  });

  it("云盘已挂载时返回浅层目录结构，不可达时优雅降级不抛错", async () => {
    seedRoom(test.db, "room-dossier-cloud", "云盘项目", "项目");
    test.db.insert(faProjects).values({
      id: "deal-dossier-cloud",
      roomId: "room-dossier-cloud",
      shortName: "云盘项目",
      status: "执行中",
    }).run();
    test.db.insert(projectCloudMounts).values({
      projectId: "deal-dossier-cloud",
      drivePath: "/谦恒资本/云盘项目",
      mountedAt: FA_TEST_NOW,
    }).run();

    const okCloud = {
      dealIdOfRoom: () => "deal-dossier-cloud",
      getMount: () => ({ dealId: "deal-dossier-cloud", drivePath: "/谦恒资本/云盘项目", mountedAt: FA_TEST_NOW }),
      list: async (path: string) => {
        if (path === "/谦恒资本/云盘项目") {
          return [
            { name: "财务数据", isDir: true, size: 0, modified: null },
            { name: "项目简介.pdf", isDir: false, size: 100, modified: null },
          ];
        }
        return [{ name: "2025三表.xlsx", isDir: false, size: 200, modified: null }];
      },
    } as unknown as CloudDriveService;

    const okTool = createProjectDossierPiTool({
      db: test.db,
      faDataService: () => faData,
      knowledgeService: () => null,
      roomOverviewService: () => null,
      cloudDriveService: () => okCloud,
    });
    const okRes = JSON.parse((await okTool.execute({
      runId: "r-ok", sessionId: "s1", runtimeSessionRef: null, prompt: "p", pageLabel: "FA 项目", roomId: "room-dossier-cloud",
    }, {})).content) as { cloudDrive: { status: string; rootFiles: string[]; subdirs: Array<{ path: string; files: string[] }> } };
    expect(okRes.cloudDrive.status).toBe("mounted");
    expect(okRes.cloudDrive.rootFiles).toEqual(["项目简介.pdf"]);
    expect(okRes.cloudDrive.subdirs[0]).toEqual({ path: "财务数据", files: ["财务数据/2025三表.xlsx"], dirs: [] });

    const brokenCloud = {
      dealIdOfRoom: () => "deal-dossier-cloud",
      getMount: () => ({ dealId: "deal-dossier-cloud", drivePath: "/谦恒资本/云盘项目", mountedAt: FA_TEST_NOW }),
      list: async () => { throw new Error("network unreachable"); },
    } as unknown as CloudDriveService;
    const brokenTool = createProjectDossierPiTool({
      db: test.db,
      faDataService: () => faData,
      knowledgeService: () => null,
      roomOverviewService: () => null,
      cloudDriveService: () => brokenCloud,
    });
    const brokenRes = JSON.parse((await brokenTool.execute({
      runId: "r-bad", sessionId: "s1", runtimeSessionRef: null, prompt: "p", pageLabel: "FA 项目", roomId: "room-dossier-cloud",
    }, {})).content) as { cloudDrive: { status: string; error: string } };
    expect(brokenRes.cloudDrive.status).toBe("unreachable");
    expect(brokenRes.cloudDrive.error).toContain("network unreachable");

    // 14 个标准 FA 目录并存时，「7. DP 和 FM」与「10. 交易结构」排进第一梯队，不被截断遗漏
    const fourteenDirs = [
      "1. 行业研究和初步尽调", "2. 项目 Pitch", "3. NDA 和 FA 协议", "4. 融资材料收集",
      "5. 路演培训和周报", "6. BP 和 Teaser", "7. DP 和 FM", "8. 外发材料留底",
      "9. TS", "10. 交易结构", "11. 三方尽调材料", "12. 交易文件", "13. PR 稿", "14. 交割收款",
    ];
    const fullDealCloud = {
      dealIdOfRoom: () => "deal-dossier-cloud",
      getMount: () => ({ dealId: "deal-dossier-cloud", drivePath: "/谦恒资本/云盘项目", mountedAt: FA_TEST_NOW }),
      list: async (path: string) => {
        if (path === "/谦恒资本/云盘项目") {
          return fourteenDirs.map((name) => ({ name, isDir: true, size: 0, modified: null }));
        }
        return [{ name: "sample.xlsx", isDir: false, size: 100, modified: null }];
      },
    } as unknown as CloudDriveService;
    const fullTool = createProjectDossierPiTool({
      db: test.db,
      faDataService: () => faData,
      knowledgeService: () => null,
      roomOverviewService: () => null,
      cloudDriveService: () => fullDealCloud,
    });
    const fullRes = JSON.parse((await fullTool.execute({
      runId: "r-14", sessionId: "s1", runtimeSessionRef: null, prompt: "p", pageLabel: "FA 项目", roomId: "room-dossier-cloud",
    }, {})).content) as { cloudDrive: { subdirs: Array<{ path: string }> } };
    const listedPaths = fullRes.cloudDrive.subdirs.map((d) => d.path);
    expect(listedPaths).toContain("7. DP 和 FM");
    expect(listedPaths).toContain("10. 交易结构");
    expect(listedPaths).toContain("6. BP 和 Teaser");
    expect(listedPaths.indexOf("7. DP 和 FM")).toBeLessThan(listedPaths.indexOf("13. PR 稿"));
  });

  it("从本项目已解析的 BP 文档提取内嵌图片 materialRef，按页码排序并排除 agent 生成产物", async () => {
    seedRoom(test.db, "room-dossier-img", "光影科技", "项目");
    test.db.insert(faProjects).values({
      id: "deal-dossier-img",
      roomId: "room-dossier-img",
      shortName: "光影科技",
      status: "执行中",
    }).run();

    const hashBp = "1".repeat(64);
    const hashGen = "2".repeat(64);
    const imgHero = "a1".repeat(32);
    const imgTech = "b2".repeat(32);
    const imgFromGen = "c3".repeat(32);

    for (const [hash, path, mime] of [
      [hashBp, "/tmp/bp.pdf", "application/pdf"],
      [hashGen, "/tmp/teaser.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    ] as const) {
      test.db.insert(fileBlobs).values({
        contentHash: hash,
        storagePath: path,
        byteSize: 256,
        mime,
        createdAt: FA_TEST_NOW,
      }).run();
    }

    for (const row of [
      { id: "fe-bp-img", name: "光影科技_BP_v3.pdf", ext: ".pdf", hash: hashBp, sourceKind: "manual-upload" as const },
      { id: "fe-gen-teaser", name: "光影科技_Teaser.pptx", ext: ".pptx", hash: hashGen, sourceKind: "agent-generated" as const },
    ]) {
      test.db.insert(fileEntries).values({
        id: row.id,
        sourceKind: row.sourceKind,
        sourceKey: `${row.sourceKind}:${row.id}`,
        originalName: row.name,
        extension: row.ext,
        currentVersionId: `fv-${row.id}`,
        state: "ready",
        createdAt: FA_TEST_NOW,
        updatedAt: FA_TEST_NOW,
      }).run();
      test.db.insert(fileVersions).values({
        id: `fv-${row.id}`,
        fileEntryId: row.id,
        versionNo: 1,
        contentHash: row.hash,
        parserId: "test",
        parserVersion: 1,
        status: "parsed",
        createdAt: FA_TEST_NOW,
      }).run();
    }

    test.db.insert(faDealDocuments).values({
      id: "dd-bp-img",
      dealId: "deal-dossier-img",
      docType: "bp",
      fileName: "光影科技_BP_v3.pdf",
      fileUrl: "fe-bp-img",
      localFileId: "fe-bp-img",
    }).run();

    test.db.insert(parsedDocuments).values([
      {
        id: "pd-bp-img",
        fileVersionId: "fv-fe-bp-img",
        parserRevision: "test",
        format: "pdf",
        artifact: {
          blocks: [
            { id: "b1", kind: "heading", pageNo: 1, text: "光影科技 A 轮商业计划书", order: 1 },
            { id: "b2", kind: "heading", pageNo: 6, text: "核心光学引擎架构", order: 2 },
          ],
          assets: [
            { id: "a2", kind: "embedded-image", pageNo: 6, mime: "image/png", contentHash: imgTech, storageRef: null },
            { id: "a1", kind: "embedded-image", pageNo: 1, mime: "image/jpeg", contentHash: imgHero, storageRef: null },
            { id: "a3", kind: "page-image", pageNo: 1, mime: "image/png", contentHash: "d4".repeat(32), storageRef: null },
          ],
        },
        markdown: "",
        quality: { status: "complete", nativeTextCoverage: 1, ocrCoverage: 0, visualCoverage: 0, requiresReview: false },
        createdAt: FA_TEST_NOW,
        updatedAt: FA_TEST_NOW,
      },
      {
        id: "pd-gen-teaser",
        fileVersionId: "fv-fe-gen-teaser",
        parserRevision: "test",
        format: "pptx",
        artifact: {
          blocks: [],
          assets: [
            { id: "ag1", kind: "embedded-image", pageNo: 1, mime: "image/png", contentHash: imgFromGen, storageRef: null },
          ],
        },
        markdown: "",
        quality: { status: "complete", nativeTextCoverage: 1, ocrCoverage: 0, visualCoverage: 0, requiresReview: false },
        createdAt: FA_TEST_NOW,
        updatedAt: FA_TEST_NOW,
      },
    ]).run();

    const tool = createProjectDossierPiTool({
      db: test.db,
      faDataService: () => faData,
      knowledgeService: () => ({
        resolveRoomWikiId: () => null,
        listRoomFiles: () => [
          {
            id: "fe-gen-teaser",
            originalName: "光影科技_Teaser.pptx",
            bytes: 256,
            title: null,
            status: "ready",
            decidedBy: "auto",
            confidence: 1,
            sourceKind: "agent-generated",
            uploadedAt: FA_TEST_NOW,
            versionNo: 1,
            updatedAt: FA_TEST_NOW,
          },
        ],
      }),
      roomOverviewService: () => null,
      cloudDriveService: () => null,
    });

    const res = JSON.parse((await tool.execute({
      runId: "r-img", sessionId: "s1", runtimeSessionRef: null, prompt: "写 Teaser", pageLabel: "FA 项目", roomId: "room-dossier-img",
    }, {})).content) as {
      projectFiles: {
        embeddedImages?: Array<{ materialRef: string; sourceFileName: string; pageNo: number | null; pageHint?: string }>;
      };
    };

    expect(res.projectFiles.embeddedImages).toEqual([
      {
        materialRef: `everroom-material://${imgHero}`,
        sourceFileId: "fe-bp-img",
        sourceFileName: "光影科技_BP_v3.pdf",
        docType: "bp",
        pageNo: 1,
        pageHint: "光影科技 A 轮商业计划书",
      },
      {
        materialRef: `everroom-material://${imgTech}`,
        sourceFileId: "fe-bp-img",
        sourceFileName: "光影科技_BP_v3.pdf",
        docType: "bp",
        pageNo: 6,
        pageHint: "核心光学引擎架构",
      },
    ]);
  });
});
