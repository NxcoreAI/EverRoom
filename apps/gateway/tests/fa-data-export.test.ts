import ExcelJS from "exceljs";
import Fastify from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FA_MGMT_VISIT_TYPE, FA_ROADSHOW_TYPE } from "../src/modules/fa-data/options.js";
import { faDataRoutes } from "../src/modules/fa-data/routes.js";
import { tracklogExportRoutes } from "../src/modules/fa-data/tracklog-export-routes.js";
import { listTracklogForExport } from "../src/modules/fa-data/tracklog-export.js";
import { claimDataFor, setActiveAccount } from "../src/modules/fa-data/ownership.js";
import { createFaDataDb, createProject, type FaDataDb } from "./fa-data-testkit.js";

/**
 * 导出一个项目的对接记录。列照线上版的导出，共 21 列：
 * 序号、机构名称、投资人、优先级、路演时间、管访时间、跟进状态、投资人反馈、Teaser、NDA、BP、DP、FM、尽调资料、
 * TS 发送、TS 机构发出、TS 完成签署、SPA/SHA 发送、SPA/SHA 机构发出、SPA/SHA 完成签署、打款。
 */
const HEADERS = [
  "序号", "机构名称", "投资人", "优先级", "路演时间", "管访时间", "跟进状态", "投资人反馈",
  "Teaser", "NDA", "BP", "DP", "FM", "尽调资料",
  "TS 发送", "TS 机构发出", "TS 完成签署", "SPA/SHA 发送", "SPA/SHA 机构发出", "SPA/SHA 完成签署", "打款",
];
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

let test: FaDataDb;
const build = () => Fastify().withTypeProvider<TypeBoxTypeProvider>();
let app: ReturnType<typeof build>;

/** 测试里自己算一遍本地时间，不依赖跑测试的机器在哪个时区。 */
function local(iso: string, withTime = true): string {
  const date = new Date(iso);
  const two = (value: number): string => String(value).padStart(2, "0");
  const day = `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  return withTime ? `${day} ${two(date.getHours())}:${two(date.getMinutes())}` : day;
}

async function sheetOf(buffer: Buffer): Promise<{ cells: string[][]; headerBold: boolean; frozen: boolean }> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const sheet = workbook.worksheets[0]!;
  const cells: string[][] = [];
  for (let number = 1; number <= sheet.rowCount; number += 1) {
    const row = sheet.getRow(number);
    cells.push(HEADERS.map((_header, index) => String(row.getCell(index + 1).value ?? "")));
  }
  return { cells, headerBold: sheet.getRow(1).getCell(1).font?.bold === true, frozen: sheet.views[0]?.state === "frozen" };
}

const exportUrl = (dealId: string, status = ""): string =>
  `/v1/fa/tracklog/export?deal_id=${dealId}${status ? `&follow_status=${encodeURIComponent(status)}` : ""}`;

beforeAll(async () => {
  test = createFaDataDb();
  // 本机数据归属：有数据、没记归属时锁着；先登录再显式认领（产品里由桌面端在用户确认后调）。
  setActiveAccount(test.db, "user-test");
  claimDataFor(test.db, "user-test");
  app = build();
  // 两个插件一起登记，和网关上一样：写死的导出路径要排在通用的 /v1/fa/:resource/:id 前面。
  await app.register(faDataRoutes(test.db));
  await app.register(tracklogExportRoutes(test.db));
  await app.ready();
});

afterAll(async () => {
  await app.close();
  test.cleanup();
});

describe("FA 内容区：导出机构清单", () => {
  it("列是线上版那 21 列，顺序照抄；表头加粗，首行冻结；没有对接记录时只有表头", async () => {
    const deal = createProject(test, "proj-export-empty", "空清单");
    const response = await app.inject({ method: "GET", url: exportUrl(String(deal.id)) });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe(XLSX_TYPE);
    expect(response.headers["content-disposition"]).toBe(`attachment; filename*=UTF-8''${encodeURIComponent("空清单-机构清单.xlsx")}`);
    const sheet = await sheetOf(response.rawPayload);
    expect(sheet.cells).toEqual([HEADERS]);
    expect(sheet.headerBold).toBe(true);
    expect(sheet.frozen).toBe(true);
  });

  it("按跟进状态的固定先后排，再按机构名称；每一列的值对得上，时间按本地时区写", async () => {
    const deal = createProject(test, "proj-export", "星析科技");
    const id = String(deal.id);
    const firm = (org_name: string): string => String(test.service.create("investment_firms", { org_name }).id);
    const jia = firm("甲川资本");
    const yi = firm("乙峦资本");
    const bing = firm("丙汀资本");
    const person = String(test.service.create("investor_contacts", { firm_id: jia, name: "周明" }).id);
    const teaserAt = "2026-11-20T08:00:00.000Z";
    const tsSentAt = "2026-11-18T08:00:00.000Z";
    const tsIssuedAt = "2026-11-21T08:00:00.000Z";
    const tsSignedAt = "2026-11-25T08:00:00.000Z";
    // 建的顺序和导出的顺序故意不一样。
    test.service.create("deal_tracklog", {
      deal_id: id, firm_id: yi, follow_status: "持续跟进中", contact_ids: [person], priority: "高", investor_feedback: "想看数据室",
      teaser_sent: true, teaser_sent_at: teaserAt,
    });
    // 清单是空的，退回用那一个联系人。
    test.service.create("deal_tracklog", { deal_id: id, firm_id: jia, follow_status: "已路演", contact_id: person });
    test.service.create("deal_tracklog", {
      deal_id: id, firm_id: bing, follow_status: "已交割", ts_sent_at: tsSentAt, ts_issued_at: tsIssuedAt, ts_signed_at: tsSignedAt,
    });
    const event = (firmId: string, meetingType: string, start: string): void => {
      test.service.create("calendar_events", { deal_id: id, firm_id: firmId, meeting_type: meetingType, meeting_name: "会", start_time: start, end_time: new Date(new Date(start).getTime() + 3_600_000).toISOString() });
    };
    // 路演有两场，导出里写最早的那一场。排了路演不影响“持续跟进中”和“已路演”这两行。
    event(yi, FA_ROADSHOW_TYPE, "2026-12-10T02:00:00.000Z");
    event(yi, FA_ROADSHOW_TYPE, "2026-12-03T02:00:00.000Z");
    event(jia, FA_MGMT_VISIT_TYPE, "2026-11-26T01:30:00.000Z");

    const response = await app.inject({ method: "GET", url: exportUrl(id) });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-disposition"]).toBe(`attachment; filename*=UTF-8''${encodeURIComponent("星析科技-机构清单.xlsx")}`);
    const { cells } = await sheetOf(response.rawPayload);
    // 没给优先级的行，库里默认是“中”。
    const row = (first: string[], ticks: string[] = []): string[] => [...first, ...HEADERS.slice(8).map((_header, index) => ticks[index] ?? "")];
    expect(cells).toEqual([
      HEADERS,
      row(["1", "丙汀资本", "", "中", "", "", "已交割", ""], ["", "", "", "", "", "", local(tsSentAt, false), local(tsIssuedAt, false), local(tsSignedAt, false)]),
      row(["2", "乙峦资本", "周明", "高", local("2026-12-03T02:00:00.000Z"), "", "持续跟进中", "想看数据室"], [local(teaserAt, false)]),
      row(["3", "甲川资本", "周明", "中", "", local("2026-11-26T01:30:00.000Z"), "已路演", ""]),
    ]);
  });

  it("同一种跟进状态按机构名称排；筛选一种跟进状态只剩那一种", () => {
    const deal = createProject(test, "proj-export-tie", "同名次");
    const id = String(deal.id);
    const yi = String(test.service.list("investment_firms", { q: "乙峦资本" }).items[0]!.id);
    const jia = String(test.service.list("investment_firms", { q: "甲川资本" }).items[0]!.id);
    test.service.create("deal_tracklog", { deal_id: id, firm_id: yi, follow_status: "待推荐" });
    test.service.create("deal_tracklog", { deal_id: id, firm_id: jia, follow_status: "待推荐" });

    expect(listTracklogForExport(test.service, id).map((row) => row.firm_id)).toEqual([jia, yi]);
    expect(listTracklogForExport(test.service, id, "待推荐")).toHaveLength(2);
    expect(listTracklogForExport(test.service, id, "已路演")).toHaveLength(0);
  });

  it("筛选值不是跟进状态时报 invalid_query；同一个键给多次时取第一个", async () => {
    const deal = createProject(test, "proj-export-filter", "筛选");
    const id = String(deal.id);
    const bad = await app.inject({ method: "GET", url: exportUrl(id, "不存在的状态") });
    expect(bad.statusCode).toBe(422);
    expect(bad.json()).toEqual({ error: "invalid_query", message: "不在九种跟进状态里", field: "follow_status" });

    const twice = await app.inject({ method: "GET", url: `${exportUrl(id)}&follow_status=${encodeURIComponent("已路演")}&follow_status=${encodeURIComponent("不存在的状态")}` });
    expect(twice.statusCode).toBe(200);
  });

  it("参数不对逐项指明；项目不在是 404；写死的导出路径不会被通用的读写接口接走", async () => {
    const deal = createProject(test, "proj-export-errors", "报错");
    const missing = await app.inject({ method: "GET", url: "/v1/fa/tracklog/export" });
    expect(missing.statusCode).toBe(422);
    expect(missing.json()).toEqual({ error: "invalid_query", message: "要是不带前缀的 uuid", field: "deal_id" });

    const notUuid = await app.inject({ method: "GET", url: exportUrl("deal-1") });
    expect(notUuid.statusCode).toBe(422);
    expect(notUuid.json()).toMatchObject({ error: "invalid_query", field: "deal_id" });

    const unknown = await app.inject({ method: "GET", url: `${exportUrl(String(deal.id))}&page=2` });
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json()).toMatchObject({ error: "invalid_query", field: "page" });

    const absent = await app.inject({ method: "GET", url: exportUrl("00000000-0000-4000-8000-000000000000") });
    expect(absent.statusCode).toBe(404);
    expect(absent.json()).toMatchObject({ error: "record_not_found" });

    // 空的筛选值等于不筛。
    const blank = await app.inject({ method: "GET", url: `${exportUrl(String(deal.id))}&follow_status=` });
    expect(blank.statusCode).toBe(200);
  });
});
