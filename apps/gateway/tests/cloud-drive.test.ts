import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import Fastify from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { faProjects, gatewayMetadata } from "../src/infrastructure/database/schema.js";
import type { GatewayDatabase } from "../src/infrastructure/database/client.js";
import { createFaWorkbenchDb, seedRoom, type FaTestDb } from "./fa-workbench-testkit.js";
import type { AListClient, AListEntry } from "../src/modules/cloud-drive/alist-client.js";
import { CloudDriveService } from "../src/modules/cloud-drive/service.js";
import { cloudDriveRoutes } from "../src/modules/cloud-drive/routes.js";
import { executeCloudDriveTool, resetCloudDriveRetryStateForTests } from "../src/modules/cloud-drive/tools.js";

/** 假 AList：内存里摆一棵目录树，list/mkdir/put/get 都按树走。 */
class FakeAList {
  readonly dirs = new Set<string>(["/"]);
  readonly files = new Map<string, Buffer>();

  list(path: string): Promise<AListEntry[]> {
    if (!this.dirs.has(path)) return Promise.reject(new Error("object not found"));
    const prefix = path === "/" ? "/" : `${path}/`;
    const names = new Set<string>();
    for (const dir of this.dirs) {
      if (dir === "/" || !dir.startsWith(prefix)) continue;
      const rest = dir.slice(prefix.length);
      if (rest && !rest.includes("/")) names.add(rest);
    }
    for (const file of this.files.keys()) {
      if (!file.startsWith(prefix)) continue;
      const rest = file.slice(prefix.length);
      if (rest && !rest.includes("/")) names.add(rest);
    }
    return Promise.resolve(
      [...names].map((name): AListEntry => ({
        name,
        isDir: this.dirs.has(`${prefix}${name}`),
        size: this.files.get(`${prefix}${name}`)?.byteLength ?? 0,
        modified: null,
      })),
    );
  }
}

interface TestContext {
  db: GatewayDatabase;
  fake: FakeAList;
  service: CloudDriveService;
  cleanup: () => void;
}

let test: TestContext;

function asClient(fake: FakeAList): AListClient {
  return {
    me: () => Promise.resolve("tester"),
    list: (path: string) => fake.list(path),
    mkdir: async (path: string) => { fake.dirs.add(path); },
    get: async (path: string) => {
      if (!fake.files.has(path)) throw new Error("文件不存在");
      return { name: path.slice(path.lastIndexOf("/") + 1), rawUrl: `fake://${path}` };
    },
    put: async (path: string, buffer: Buffer) => { fake.files.set(path, buffer); },
    download: async (rawUrl: string) => fake.files.get(rawUrl.replace(/^fake:\/\//, "")) ?? Buffer.alloc(0),
  } as unknown as AListClient;
}

beforeAll(() => {
  const workbench: FaTestDb = createFaWorkbenchDb();
  const fake = new FakeAList();
  fake.dirs.add("/高能科技");
  fake.dirs.add("/高能科技/立项材料");
  fake.dirs.add("/无关目录");
  const service = new CloudDriveService(workbench.db, { clientFor: () => asClient(fake) });
  test = { db: workbench.db, fake, service, cleanup: workbench.cleanup };
  // 直接落连接配置，绕过 saveConfig 的格式校验（用的假客户端）。
  test.db
    .insert(gatewayMetadata)
    .values({ key: "cloud_drive_config", value: JSON.stringify({ baseUrl: "https://alist.example", token: "tok" }), updatedAt: new Date() })
    .onConflictDoUpdate({ target: gatewayMetadata.key, set: { value: JSON.stringify({ baseUrl: "https://alist.example", token: "tok" }) } })
    .run();
});

afterAll(() => {
  test.cleanup();
});

describe("云盘：挂载关系", () => {
  it("没连接时状态如实报告，操作被拦", async () => {
    const bare = new CloudDriveService(test.db, { clientFor: () => asClient(test.fake) });
    test.db.delete(gatewayMetadata).where(eq(gatewayMetadata.key, "cloud_drive_config")).run();
    const status = await bare.status();
    expect(status.configured).toBe(false);
    await expect(bare.list("/")).rejects.toThrow(/还没有连接/u);
    // 还原给后面的用例。
    test.db
      .insert(gatewayMetadata)
      .values({ key: "cloud_drive_config", value: JSON.stringify({ baseUrl: "https://alist.example", token: "tok" }), updatedAt: new Date() })
      .onConflictDoUpdate({ target: gatewayMetadata.key, set: { value: JSON.stringify({ baseUrl: "https://alist.example", token: "tok" }) } })
      .run();
  });

  it("没配置但有云端会话时走 SaaS：连不上 SaaS 报 reachable=false，配置项不受影响", async () => {
    test.db.delete(gatewayMetadata).where(eq(gatewayMetadata.key, "cloud_drive_config")).run();
    const viaSession = new CloudDriveService(test.db, {
      session: () => ({ baseUrl: "http://127.0.0.1:1", accessToken: "tok" }),
    });
    const status = await viaSession.status();
    expect(status.configured).toBe(true);
    expect(status.baseUrl).toBe("http://127.0.0.1:1");
    expect(status.reachable).toBe(false);
    expect(status.error).toBeTruthy();
    // 还原给后面的用例。
    test.db
      .insert(gatewayMetadata)
      .values({ key: "cloud_drive_config", value: JSON.stringify({ baseUrl: "https://alist.example", token: "tok" }), updatedAt: new Date() })
      .onConflictDoUpdate({ target: gatewayMetadata.key, set: { value: JSON.stringify({ baseUrl: "https://alist.example", token: "tok" }) } })
      .run();
  });

  it("挂载要目录真实存在；挂上后可查、可换、可取消", async () => {
    seedRoom(test.db, "room-mount", "挂载项目", "项目");
    const deal = test.db
      .insert(faProjects)
      .values({ id: "deal-mount", roomId: "room-mount", shortName: "挂载项目" })
      .returning()
      .get();

    await expect(test.service.setMount(deal.id, "/不存在的目录")).rejects.toThrow(/找不到目录/u);

    const mount = await test.service.setMount(deal.id, "/高能科技");
    expect(mount.drivePath).toBe("/高能科技");
    expect(test.service.getMount(deal.id)?.drivePath).toBe("/高能科技");
    // 同一个项目再挂：覆盖，不留第二行。
    await test.service.setMount(deal.id, "/高能科技/立项材料");
    expect(test.service.getMount(deal.id)?.drivePath).toBe("/高能科技/立项材料");
    expect(test.service.removeMount(deal.id)).toBe(true);
    expect(test.service.getMount(deal.id)).toBeNull();
    expect(test.service.removeMount(deal.id)).toBe(false);
  });

  it("建议按项目简称和公司全名匹配目录名，去空白和公司后缀后互相包含", async () => {
    seedRoom(test.db, "room-sug", "建议项目", "项目");
    const deal = test.db
      .insert(faProjects)
      .values({ id: "deal-sug", roomId: "room-sug", shortName: "高能", companyFullName: "高能科技有限公司" })
      .returning()
      .get();
    const suggestions = await test.service.suggestMounts(deal.id);
    const paths = suggestions.map((item) => item.drivePath);
    expect(paths).toContain("/高能科技");
    expect(paths).not.toContain("/无关目录");
  });

  it("第三层目录名也能匹配到：真实目录树是 /谦恒资本/1. Live Deal/项目名", async () => {
    // 照真实的目录树摆：根 → 谦恒资本 → 环节目录 → 项目目录（名字带轮次后缀）。
    test.fake.dirs.add("/谦恒资本");
    test.fake.dirs.add("/谦恒资本/1. Live Deal");
    test.fake.dirs.add("/谦恒资本/1. Live Deal/闪电兔智能_天使轮");
    test.fake.dirs.add("/谦恒资本/1. Live Deal/箭元科技");
    seedRoom(test.db, "room-deep", "深层项目", "项目");
    const deal = test.db
      .insert(faProjects)
      .values({ id: "deal-deep", roomId: "room-deep", shortName: "闪电兔智能" })
      .returning()
      .get();
    const suggestions = await test.service.suggestMounts(deal.id);
    const paths = suggestions.map((item) => item.drivePath);
    expect(paths).toContain("/谦恒资本/1. Live Deal/闪电兔智能_天使轮");
  });

  it("云盘目录用「简称+破折号+轮次」起名时也认：闪电兔—C轮 对上 闪电兔智能", async () => {
    test.fake.dirs.add("/谦恒资本");
    test.fake.dirs.add("/谦恒资本/1. Live Deal");
    test.fake.dirs.add("/谦恒资本/1. Live Deal/闪电兔—C轮");
    test.fake.dirs.add("/谦恒资本/1. Live Deal/无关项目_天使轮");
    seedRoom(test.db, "room-dash", "破折号项目", "项目");
    const deal = test.db
      .insert(faProjects)
      .values({ id: "deal-dash", roomId: "room-dash", shortName: "闪电兔智能" })
      .returning()
      .get();
    const suggestions = await test.service.suggestMounts(deal.id);
    const paths = suggestions.map((item) => item.drivePath);
    expect(paths).toContain("/谦恒资本/1. Live Deal/闪电兔—C轮");
    expect(paths).not.toContain("/谦恒资本/1. Live Deal/无关项目_天使轮");
  });

  it("别名混排的目录名也认：清蓝智汇（Pureblue AI）对上 PurblueAI清蓝_PRE-A轮", async () => {
    test.fake.dirs.add("/谦恒资本/1. Live Deal/PurblueAI清蓝_PRE-A轮");
    seedRoom(test.db, "room-alias", "别名项目", "项目");
    const deal = test.db
      .insert(faProjects)
      .values({ id: "deal-alias", roomId: "room-alias", shortName: "清蓝智汇（Pureblue AI）" })
      .returning()
      .get();
    const suggestions = await test.service.suggestMounts(deal.id);
    const paths = suggestions.map((item) => item.drivePath);
    expect(paths).toContain("/谦恒资本/1. Live Deal/PurblueAI清蓝_PRE-A轮");
  });

  it("英文名带空格的目录：名段不按空格切，别的项目带同头词不误配", async () => {
    test.fake.dirs.add("/谦恒资本/1. Live Deal/Elo Robotics_种子轮");
    test.fake.dirs.add("/谦恒资本/1. Live Deal/Telor Glass_天使轮");
    seedRoom(test.db, "room-elo", "英文名项目", "项目");
    const deal = test.db
      .insert(faProjects)
      .values({ id: "deal-elo", roomId: "room-elo", shortName: "Elo Robotics" })
      .returning()
      .get();
    const hit = await test.service.suggestMounts(deal.id);
    expect(hit.map((item) => item.drivePath)).toContain("/谦恒资本/1. Live Deal/Elo Robotics_种子轮");
    // elorobotics 对 telorglass 只是头四个字母像，不认。
    expect(hit.map((item) => item.drivePath)).not.toContain("/谦恒资本/1. Live Deal/Telor Glass_天使轮");

    seedRoom(test.db, "room-elox", "同头词项目", "项目");
    const elox = test.db
      .insert(faProjects)
      .values({ id: "deal-elox", roomId: "room-elox", shortName: "EloX" })
      .returning()
      .get();
    const miss = await test.service.suggestMounts(elox.id);
    expect(miss.map((item) => item.drivePath)).not.toContain("/谦恒资本/1. Live Deal/Elo Robotics_种子轮");
  });

  it("只共「科技」「工」这类字的目录不误配；全名匹配排最前", async () => {
    test.fake.dirs.add("/谦恒资本/1. Live Deal/箭元科技");
    test.fake.dirs.add("/谦恒资本/1. Live Deal/理工全盛_A轮");
    seedRoom(test.db, "room-sort", "排序项目", "项目");
    const deal = test.db
      .insert(faProjects)
      .values({ id: "deal-sort", roomId: "room-sort", shortName: "箭元科技" })
      .returning()
      .get();
    const suggestions = await test.service.suggestMounts(deal.id);
    const paths = suggestions.map((item) => item.drivePath);
    expect(paths).toContain("/谦恒资本/1. Live Deal/箭元科技");
    expect(paths).not.toContain("/谦恒资本/1. Live Deal/理工全盛_A轮");
  });
});

describe("云盘：挂载目录里的读写", () => {
  it("写入会补齐缺失的子目录，读取拿回原文；路径不允许跳出挂载目录", async () => {
    seedRoom(test.db, "room-io", "读写项目", "项目");
    const deal = test.db
      .insert(faProjects)
      .values({ id: "deal-io", roomId: "room-io", shortName: "读写项目" })
      .returning()
      .get();
    await test.service.setMount(deal.id, "/高能科技");

    const remotePath = await test.service.writeFile(deal.id, "交割/TS-v1.md", Buffer.from("# 条款清单", "utf8"));
    expect(remotePath).toBe("/高能科技/交割/TS-v1.md");
    expect(test.fake.dirs.has("/高能科技/交割")).toBe(true);
    const read = await test.service.readFile(deal.id, "交割/TS-v1.md");
    expect(read.buffer.toString("utf8")).toBe("# 条款清单");
    expect(read.relativePath).toBe("交割/TS-v1.md");

    await expect(test.service.writeFile(deal.id, "../逃逸.md", Buffer.alloc(0))).rejects.toThrow(/不合法/u);
    // 绝对路径不逃逸：被当作挂载目录下的相对路径；挂载目录里没有这个文件，列一遍目录后明确报找不到。
    await expect(test.service.readFile(deal.id, "/etc/passwd")).rejects.toThrow(/找不到|文件不存在/u);
  });

  it("文件名给错时先在挂载目录里找：裸文件名、挂了多层目录的路径都能读到，找不到列出目录", async () => {
    seedRoom(test.db, "room-resolve", "解析项目", "项目");
    const deal = test.db
      .insert(faProjects)
      .values({ id: "deal-resolve", roomId: "room-resolve", shortName: "解析项目" })
      .returning()
      .get();
    await test.service.setMount(deal.id, "/高能科技");
    await test.service.writeFile(deal.id, "4. 融资材料收集/六、财务数据/财务三表.txt", Buffer.from("财务三表内容", "utf8"));
    await test.service.writeFile(deal.id, "4. 融资材料收集/BP.md", Buffer.from("bp 正文", "utf8"));

    // 裸文件名：递归找到一个，按它读（纯文本按原文返回）。
    const bare = await test.service.readText(deal.id, "财务三表.txt");
    expect(bare.relativePath).toBe("4. 融资材料收集/六、财务数据/财务三表.txt");
    expect(bare.text).toBe("财务三表内容");
    // 少了一层目录：按文件名兜底找到同一份。
    const missingLevel = await test.service.readText(deal.id, "六、财务数据/财务三表.txt");
    expect(missingLevel.relativePath).toBe("4. 融资材料收集/六、财务数据/财务三表.txt");
    // 带着外层目录名（像全路径，但前面是多余前缀）：剥掉前缀找到。
    const prefixed = await test.service.readText(deal.id, "融资材料收集/BP.md");
    expect(prefixed.relativePath).toBe("4. 融资材料收集/BP.md");

    // 找不到：报不存在并把挂载目录列出来，而不是把错路径送到云端。
    await expect(test.service.readText(deal.id, "根本不存在的文件.pdf")).rejects.toThrow(/找不到「根本不存在的文件\.pdf」[\s\S]*立项材料/u);
    // 同名两处：报找到几个，要求给完整路径。
    await test.service.writeFile(deal.id, "立项材料/BP.md", Buffer.from("bp2", "utf8"));
    await expect(test.service.readText(deal.id, "BP.md")).rejects.toThrow(/同名文件，请给完整相对路径/u);
  });

  it("读内容：纯文本原样读成文字；二进制没接解析器时如实拒绝，不吐乱码", async () => {
    seedRoom(test.db, "room-text", "文本项目", "项目");
    const deal = test.db
      .insert(faProjects)
      .values({ id: "deal-text", roomId: "room-text", shortName: "文本项目" })
      .returning()
      .get();
    await test.service.setMount(deal.id, "/高能科技");

    await test.service.writeFile(deal.id, "说明.md", Buffer.from("# 标题\n正文", "utf8"));
    const md = await test.service.readText(deal.id, "说明.md");
    expect(md.text).toBe("# 标题\n正文");
    expect(md.format).toBe("text");

    // 假一个 PDF 头：不是真 PDF，但扩展名让解析路径认成文档；没接解析器时明确报错。
    await test.service.writeFile(deal.id, "合同.pdf", Buffer.from("%PDF-1.4 fake", "utf8"));
    await expect(test.service.readText(deal.id, "合同.pdf")).rejects.toThrow(/没有接文档解析|读不了文字|Invalid PDF/u);
  });

  it("接上文档解析后，PDF 读成 markdown 文字", async () => {
    const { PDFDocument, StandardFonts } = await import("pdf-lib");
    const service = new CloudDriveService(test.db, {
      clientFor: () => asClient(test.fake),
      extract: { dataDir: "/tmp/cloud-drive-test-assets", ocr: () => null },
    });
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([300, 200]);
    page.drawText("Term sheet amount 5M", { x: 20, y: 150, size: 14, font: await pdf.embedFont(StandardFonts.Helvetica) });
    const bytes = Buffer.from(await pdf.save());
    await service.writeFile("deal-text", "条款.pdf", bytes);
    const reading = await service.readText("deal-text", "条款.pdf");
    expect(reading.format).toBe("pdf");
    expect(reading.text).toContain("Term sheet amount 5M");
  });
});

describe("云盘：找图与配图素材", () => {
  const PNG = Buffer.from(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63fcff1f0003050200ef9c53c10000000049454e44ae426082",
    "hex",
  );

  it("列图片按目录分组，跳过点目录；文件名随便也能按上级目录判断用途", async () => {
    seedRoom(test.db, "room-img", "找图项目", "项目");
    test.db.insert(faProjects).values({ id: "deal-img", roomId: "room-img", shortName: "找图项目" }).returning().get();
    await test.service.setMount("deal-img", "/高能科技");
    await test.service.writeFile("deal-img", "4. 融资材料/产品图/1.png", PNG);
    await test.service.writeFile("deal-img", "4. 融资材料/产品图/131.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]));
    await test.service.writeFile("deal-img", "4. 融资材料/说明.md", Buffer.from("不是图片", "utf8"));
    await test.service.writeFile("deal-img", ".workbuddy/缓存.png", PNG);

    const scan = await test.service.listImages("deal-img");
    const paths = scan.images.map((image) => image.relativePath);
    expect(paths).toContain("4. 融资材料/产品图/1.png");
    expect(paths).toContain("4. 融资材料/产品图/131.jpg");
    expect(paths).not.toContain("4. 融资材料/说明.md");
    // 以 . 开头的目录是工具痕迹，不当素材。
    expect(paths.some((path) => path.startsWith(".workbuddy"))).toBe(false);

    const result = await executeCloudDriveTool(
      test.service,
      "cloud_drive_images",
      {},
      { kind: "run", roomId: "room-img" },
    );
    expect(result.ok).toBe(true);
    // 按目录分组：组标题是上级目录，助手据它判断用途。
    expect(result.text).toContain("【4. 融资材料/产品图】");
    expect(result.text).toContain("4. 融资材料/产品图/1.png");
  });

  it("目录预算有限时先扫素材目录，跳过后面的报告渲染目录", async () => {
    seedRoom(test.db, "room-prio", "优先项目", "项目");
    test.db.insert(faProjects).values({ id: "deal-prio", roomId: "room-prio", shortName: "优先项目" }).returning().get();
    test.fake.dirs.add("/优先盘");
    await test.service.setMount("deal-prio", "/优先盘");
    test.fake.dirs.add("/优先盘/工作底稿");
    // 平铺一堆渲染目录，排在前面；素材目录排在最后面。
    for (let index = 0; index < 60; index += 1) {
      test.fake.dirs.add(`/优先盘/工作底稿/render_${String(index)}`);
      test.fake.files.set(`/优先盘/工作底稿/render_${String(index)}/page-1.png`, PNG);
    }
    test.fake.dirs.add("/优先盘/4. 融资材料收集");
    test.fake.dirs.add("/优先盘/4. 融资材料收集/八、补充材料");
    test.fake.dirs.add("/优先盘/4. 融资材料收集/八、补充材料/产品图");
    test.fake.files.set("/优先盘/4. 融资材料收集/八、补充材料/产品图/随便起的名字.jpg", PNG);

    const scan = await test.service.listImages("deal-prio");
    // 目录预算用完之前，素材目录必须已经扫到：渲染产物不能把预算吃光。
    expect(scan.images.map((image) => image.relativePath)).toContain("4. 融资材料收集/八、补充材料/产品图/随便起的名字.jpg");
  });

  it("登记图片为配图素材：返回 everroom-material 引用，原图按内容去重", async () => {
    const saved: Array<{ hash: string; bytes: number }> = [];
    const registered: string[] = [];
    const service = new CloudDriveService(test.db, {
      clientFor: () => asClient(test.fake),
      materials: () => ({
        saveImageBlob: async (buffer) => {
          const hash = "a".repeat(64);
          saved.push({ hash, bytes: buffer.byteLength });
          return { contentHash: hash };
        },
      }),
      files: () => ({
        upload: async (input) => {
          registered.push(input.filename);
          return { fileId: "file-img", deduped: false };
        },
      }),
    });
    const material = await service.registerImageAsMaterial("deal-img", "4. 融资材料/产品图/1.png");
    expect(material.ref).toBe(`everroom-material://${"a".repeat(64)}`);
    expect(material.bytes).toBeGreaterThan(0);
    expect(saved).toHaveLength(1);
    expect(registered).toEqual(["1.png"]);
  });

  it("登记不是图片的文件：报路径不合法，不写素材库", async () => {
    await test.service.writeFile("deal-img", "4. 融资材料/产品图/伪图.png", Buffer.from("这不是 PNG", "utf8"));
    await expect(test.service.registerImageAsMaterial("deal-img", "4. 融资材料/产品图/伪图.png"))
      .rejects.toThrow(/不是可识别的图片/u);
  });

  it("云端限流：报 CLOUD_DRIVE_RATE_LIMITED，提示等一下再试且不可重试", async () => {
    resetCloudDriveRetryStateForTests();
    const limited = {
      dealIdOfRoom: () => "deal-img",
      listImages: async () => {
        const error = new Error("云端云盘服务请求失败（429）") as Error & { code: string; retryable: boolean };
        error.code = "CLOUD_DRIVE_RATE_LIMITED";
        error.retryable = true;
        throw error;
      },
    };
    const result = await executeCloudDriveTool(
      limited as never,
      "cloud_drive_images",
      {},
      { kind: "run", roomId: "room-img" },
    );
    expect(result.ok).toBe(false);
    expect(result.code).toBe("CLOUD_DRIVE_RATE_LIMITED");
    expect(result.text).toContain("不要连续重试");
    expect(result.retryable).toBe(false);
    resetCloudDriveRetryStateForTests();
  });
});

describe("云盘：工具的兜底与熔断", () => {
  it("读文件失败带契约错误码：找不到是不可重试的，不会把错路径送到云端", async () => {
    resetCloudDriveRetryStateForTests();
    seedRoom(test.db, "room-guard", "兜底项目", "项目");
    test.db.insert(faProjects).values({ id: "deal-guard", roomId: "room-guard", shortName: "兜底项目" }).returning().get();
    await test.service.setMount("deal-guard", "/高能科技");
    await test.service.writeFile("deal-guard", "材料/条款.md", Buffer.from("条款正文", "utf8"));

    const read = (fileName: string) => executeCloudDriveTool(
      test.service,
      "cloud_drive_read",
      { fileName },
      { kind: "run", roomId: "room-guard" },
    );

    // 裸文件名：兜底找到「材料/条款.md」，结果末尾写明实际读的是哪份。
    const found = await read("条款.md");
    expect(found.ok).toBe(true);
    expect(found.text).toContain("条款正文");
    expect(found.text).toContain("实际读取：材料/条款.md");

    // 找不到：返回 CLOUD_DRIVE_NOT_FOUND，重试也不会变。
    const missing = await read("没有这个.md");
    expect(missing.ok).toBe(false);
    expect(missing.code).toBe("CLOUD_DRIVE_NOT_FOUND");
    expect(missing.retryable).toBe(false);

    // 再连着调同一份：第一次不可重试就停，不再进业务逻辑。
    const again = await read("没有这个.md");
    expect(again.ok).toBe(false);
    expect(again.text).toContain("已经连续失败");
    resetCloudDriveRetryStateForTests();
  });

  it("可重试的失败连续两次后提示停下，成功一次后计数清零", async () => {
    resetCloudDriveRetryStateForTests();
    // 状态接口本身抛错：走工具层的兜底 catch，归成可重试的上游故障。
    const service = {
      status: async () => { throw new Error("云盘连不上"); },
    };
    const call = () => executeCloudDriveTool(service as never, "cloud_drive_status", {}, { kind: "run" });
    const first = await call();
    expect(first.ok).toBe(false);
    const second = await call();
    expect(second.text).toContain("已经连续失败");
    resetCloudDriveRetryStateForTests();
    // 成功一次清零：下一次失败不再沿用上一次的计数。
    const okService = { status: async () => ({ configured: true, reachable: true, baseUrl: "x", username: "u", error: null }) };
    await executeCloudDriveTool(okService as never, "cloud_drive_status", {}, { kind: "run" });
    const afterOk = await executeCloudDriveTool(service as never, "cloud_drive_status", {}, { kind: "run" });
    expect(afterOk.text).not.toContain("已经连续失败");
    resetCloudDriveRetryStateForTests();
  });

  it("带不同 runId 时连续失败计数彼此隔离，熔断文案引导改用已有材料推进", async () => {
    resetCloudDriveRetryStateForTests();
    const service = {
      status: async () => { throw new Error("云盘连不上"); },
    };
    const r1First = await executeCloudDriveTool(service as never, "cloud_drive_status", {}, { kind: "run", runId: "run-a" });
    expect(r1First.text).not.toContain("已经连续失败");
    // 另一个 runId 的首次失败不受 run-a 影响
    const r2First = await executeCloudDriveTool(service as never, "cloud_drive_status", {}, { kind: "run", runId: "run-b" });
    expect(r2First.text).not.toContain("已经连续失败");
    // run-a 第二次失败触发熔断并引导降级推进
    const r1Second = await executeCloudDriveTool(service as never, "cloud_drive_status", {}, { kind: "run", runId: "run-a" });
    expect(r1Second.text).toContain("已经连续失败");
    expect(r1Second.text).toContain("不要停下等待用户确认");
    resetCloudDriveRetryStateForTests();
  });
});

describe("云盘：工具的作用域", () => {
  it("项目作用域工具不受理 http 调用方和无房间的运行", async () => {
    const blocked = await executeCloudDriveTool(test.service, "cloud_drive_write", { fileName: "a.md", text: "x" }, { kind: "http" });
    expect(blocked.ok).toBe(false);
    expect(blocked.text).toContain("scope_blocked");

    const noRoom = await executeCloudDriveTool(test.service, "cloud_drive_mount_info", {}, { kind: "run", roomId: null });
    expect(noRoom.ok).toBe(false);

    const wrongRoom = await executeCloudDriveTool(test.service, "cloud_drive_mount_info", {}, { kind: "run", roomId: "room-io" });
    expect(wrongRoom.ok).toBe(true);
    expect(wrongRoom.text).toContain("/高能科技");
  });

  it("项目对话里列目录默认落在挂载目录；写完的文件列得出来", async () => {
    const before = await executeCloudDriveTool(test.service, "cloud_drive_list", {}, { kind: "run", roomId: "room-io" });
    expect(before.ok).toBe(true);
    expect(before.text).toContain("/高能科技");

    const write = await executeCloudDriveTool(
      test.service,
      "cloud_drive_write",
      { fileName: "简介.md", text: "公司简介" },
      { kind: "run", roomId: "room-io" },
    );
    expect(write.ok).toBe(true);
    const after = await executeCloudDriveTool(test.service, "cloud_drive_list", {}, { kind: "run", roomId: "room-io" });
    expect(after.text).toContain("简介.md");
  });

  it("运行里读纯文本文件，工具返回正文而不是乱码或报错", async () => {
    const read = await executeCloudDriveTool(
      test.service,
      "cloud_drive_read",
      { fileName: "交割/TS-v1.md" },
      { kind: "run", roomId: "room-io" },
    );
    expect(read.ok).toBe(true);
    expect(read.text).toBe("# 条款清单");

    // 源表张冠李戴（文件名写现金流量表、表内实际为资产负债表）：首轮返回即注入显式异常提示
    await test.service.writeFile(
      "deal-io",
      "7. DP 和 FM/202609现金流量表.md",
      Buffer.from("### 资产负债表2026年9期\n\n| 资产 | 期末余额 |\n| 货币资金 | 1426961.3 |", "utf8"),
    );
    const mismatched = await executeCloudDriveTool(
      test.service,
      "cloud_drive_read",
      { fileName: "7. DP 和 FM/202609现金流量表.md" },
      { kind: "run", roomId: "room-io" },
    );
    expect(mismatched.ok).toBe(true);
    expect(mismatched.text).toContain("【数据源异常提示】");
    expect(mismatched.text).toContain("资产负债表");
  });

  it("未挂载目录时，传入以 / 开头的完整云盘路径也能直接读取", async () => {
    test.fake.dirs.add("/谦恒资本");
    test.fake.dirs.add("/谦恒资本/Cyplore");
    test.fake.files.set("/谦恒资本/Cyplore/BP.txt", Buffer.from("锥光核心亮点", "utf8"));
    test.service.removeMount("deal-io");
    try {
      const res = await executeCloudDriveTool(
        test.service,
        "cloud_drive_read",
        { fileName: "/谦恒资本/Cyplore/BP.txt" },
        { kind: "run", roomId: "room-io" },
      );
      expect(res.ok).toBe(true);
      expect(res.text).toContain("锥光核心亮点");
    } finally {
      await test.service.setMount("deal-io", "/高能科技");
    }
  });
});

describe("云盘：上传路由", () => {
  it("multipart 上传落挂载目录，path 字段选子目录；返回云盘完整路径", async () => {
    const app = Fastify().withTypeProvider<TypeBoxTypeProvider>();
    await app.register(cloudDriveRoutes(test.service));
    try {
      const form = new FormData();
      form.append("path", "交割");
      form.append("file", new Blob([Buffer.from("# 会议纪要", "utf8")]), "纪要.md");
      const upload = await app.inject({ method: "POST", url: "/v1/cloud-drive/projects/deal-io/files", payload: form });
      expect(upload.statusCode).toBe(201);
      const saved = upload.json() as { path: string; bytes: number };
      expect(saved.path).toBe("/高能科技/交割/纪要.md");
      expect(test.fake.files.get("/高能科技/交割/纪要.md")?.toString("utf8")).toBe("# 会议纪要");

      // 不带 path：落挂载根目录
      const rootForm = new FormData();
      rootForm.append("file", new Blob([Buffer.from("根目录", "utf8")]), "根文件.txt");
      const root = await app.inject({ method: "POST", url: "/v1/cloud-drive/projects/deal-io/files", payload: rootForm });
      expect((root.json() as { path: string }).path).toBe("/高能科技/根文件.txt");
    } finally {
      await app.close();
    }
  });

  it("path 或文件名带 .. 拒绝；没挂载的项目 400", async () => {
    const app = Fastify().withTypeProvider<TypeBoxTypeProvider>();
    await app.register(cloudDriveRoutes(test.service));
    try {
      const form = new FormData();
      form.append("path", "../逃逸");
      form.append("file", new Blob([Buffer.from("x")]), "a.txt");
      const bad = await app.inject({ method: "POST", url: "/v1/cloud-drive/projects/deal-io/files", payload: form });
      expect(bad.statusCode).toBe(400);

      const unmounted = new FormData();
      unmounted.append("file", new Blob([Buffer.from("x")]), "a.txt");
      const none = await app.inject({ method: "POST", url: "/v1/cloud-drive/projects/deal-none/files", payload: unmounted });
      expect(none.statusCode).toBe(400);
      expect((none.json() as { error: string }).error).toContain("还没有挂");
    } finally {
      await app.close();
    }
  });
});
