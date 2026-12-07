import { describe, expect, it, vi } from "vitest";
import { evaluateWorkbook } from "@nxcore/document-model";

import { bundledAgentDefinitionsDir } from "../src/config.js";
import { loadBuiltinAgentBundle } from "../src/modules/agent/builtin-bundles.js";
import { OfficeBridgeClient } from "../src/modules/documents/capabilities/office-bridge-client.js";
import { officePlugin } from "../src/modules/documents/capabilities/office-plugin.js";
import { inspectSheetsQuality } from "../src/modules/documents/capabilities/sheets-quality.js";
import type { DocumentExecutionContext } from "../src/modules/documents/capabilities/types.js";
import { applyXlsxOps, readXlsx } from "../src/modules/files/xlsx-edit.js";
import ExcelJS from "exceljs";

const ctx: DocumentExecutionContext = {
  agentSessionId: "session-sheets",
  runId: "run-sheets",
  roomId: "room-sheets",
};

describe("Excel 公式求值引擎（evaluateWorkbook）", () => {
  it("支持跨表引用、SUM/AVERAGE/IF 惰性防除零、SUMIF/NPV/IRR，并保留计算口径列文本说明", () => {
    const res = evaluateWorkbook([
      {
        name: "01-核心假设",
        rows: [
          ["假设项", "2026E", "2027E", "计算口径"],
          ["销量（台）", 300, 3000, "业务假设"],
          ["净单价（元）", 2800, 2600, "=零售价×(1-渠道折扣)"],
          ["单位BOM（元）", 1500, 1350, "供应链报价"],
        ],
      },
      {
        name: "02-损益预测",
        rows: [
          ["项目", "2026E", "2027E", "计算口径"],
          ["营业收入（元）", "='01-核心假设'!B2*'01-核心假设'!B3", "=01-核心假设!C2*01-核心假设!C3", "=销量×单价"],
          ["营业成本（元）", "='01-核心假设'!B2*'01-核心假设'!B4", "='01-核心假设'!C2*'01-核心假设'!C4", "=1,426,961.30 / 528,681.66"],
          ["毛利（元）", "=B2-B3", "=C2-C3", "=收入-成本"],
          ["毛利率", "=IF(B2=0, 0, ROUND(B4/B2, 4))", "=IF(C2=0, 0, ROUND(C4/C2, 4))", "=毛利/收入"],
          ["两年合计收入（元）", "=SUM(B2:C2)", "=AVERAGE(B2:C2)", "汇总"],
          ["正毛利期数", '=COUNTIF(B4:C4, ">0")', '=SUMIF(B2:C2, ">1000000", B4:C4)', "条件统计"],
        ],
      },
      {
        name: "03-投资回报",
        rows: [
          ["指标", "现金流0", "现金流1", "现金流2"],
          ["序列", -1000, 600, 600],
          ["NPV_10%", "=ROUND(NPV(10%, C2:D2)+B2, 2)", "=ROUND(IRR(B2:D2), 4)", "=IF(0=0, 1, 1/0)"],
        ],
      },
    ]);

    expect(res.errors).toEqual([]);
    const pnl = res.sheets[1]!;
    expect(pnl.cells[1]![1]!.value).toBe(840000);
    expect(pnl.cells[1]![2]!.value).toBe(7800000);
    // 未加单引号的 01-核心假设!C2 在落盘公式字符串中自动补齐单引号
    expect(pnl.cells[1]![2]!.formula).toBe("'01-核心假设'!C2*'01-核心假设'!C3");
    // 计算口径列无条件剥离前导 `=` 按纯文本保留（防 Excel 双击触发 #NAME?）
    expect(pnl.cells[1]![3]!.isFormula).toBe(false);
    expect(pnl.cells[1]![3]!.value).toBe("销量×单价");
    expect(pnl.cells[2]![3]!.isFormula).toBe(false);
    expect(pnl.cells[2]![3]!.value).toBe("1,426,961.30 / 528,681.66");
    expect(pnl.cells[3]![1]!.value).toBe(390000);
    expect(pnl.cells[4]![1]!.value).toBe(0.4643);
    expect(pnl.cells[5]![1]!.value).toBe(8640000);
    expect(pnl.cells[5]![2]!.value).toBe(4320000);
    expect(pnl.cells[6]![1]!.value).toBe(2);
    expect(pnl.cells[6]![2]!.value).toBe(3750000);

    const roi = res.sheets[2]!;
    expect(roi.cells[2]![1]!.value).toBe(41.32);
    expect(roi.cells[2]![2]!.value).toBe(0.1307);
    expect(roi.cells[2]![3]!.value).toBe(1);
  });

  it("准确捕获 #REF!、#DIV/0!、#NAME?、#CYCLE!，且 #VALUE! 携带目标单元格坐标与列头", () => {
    const res = evaluateWorkbook([
      {
        name: "假设表",
        rows: [
          ["假设项", "2026E", "档位"],
          ["销量", 300, "forecast"],
        ],
      },
      {
        name: "错误测试",
        rows: [
          ["项", "值"],
          ["跨表丢失", "='不存在的表'!B2"],
          ["除零", "=100/0"],
          ["未知函数", "=UNKNOWNFUNC(1,2)"],
          ["循环A", "=B6+1"],
          ["循环B", "=B5+1"],
          ["误引文本列", "='假设表'!C2*10"],
        ],
      },
    ]);
    const codes = res.errors.map((e) => e.code);
    expect(codes).toContain("#REF!");
    expect(codes).toContain("#DIV/0!");
    expect(codes).toContain("#NAME?");
    expect(codes).toContain("#CYCLE!");
    expect(codes).toContain("#VALUE!");

    const valueErr = res.errors.find((e) => e.code === "#VALUE!")!;
    expect(valueErr.message).toContain("'假设表'!C2");
    expect(valueErr.message).toContain("档位");
  });
});

describe("通用表格公式门禁与分批暂存（SQ-01 + stageOnly）", () => {
  it("inspectSheetsQuality 仅拦截公式报错（SQ-01），不对具体业务领域词汇做固化拦截", () => {
    const withError = inspectSheetsQuality("任意表格", [
      {
        name: "Sheet1",
        rows: [
          ["项", "数值"],
          ["错误公式", "=10/0"],
        ],
      },
    ]);
    expect(withError).toHaveLength(1);
    expect(withError[0]!.checkId).toBe("SQ-01");
    expect(withError[0]!.severity).toBe(5);

    const noFormulaErrors = inspectSheetsQuality("财务预测", [
      {
        name: "Sheet1",
        rows: [
          ["项目", "2026E"],
          ["营业收入", 1000],
          ["净利润", -200],
        ],
      },
    ]);
    expect(noFormulaErrors).toEqual([]);
  });

  it("sheets_create 支持 stageOnly 分批暂存与坐标映射、失败单表补丁合并、同回合增量覆盖与跨回合重置", async () => {
    const bridge = new OfficeBridgeClient({ baseUrl: "http://127.0.0.1:9", token: "t" });
    const generate = vi.spyOn(bridge, "generate").mockResolvedValue({
      fileEntryId: "fe-ok",
      fileVersionId: "fv-ok",
      jobId: "job-ok",
      contentHash: "h-ok",
      blobDeduped: false,
      versionDeduped: false,
      roomRequested: true,
      originalName: "财务预测模型.xlsx",
    });
    const plugin = officePlugin(bridge, null, null);
    const createTool = plugin.tools.find((t) => t.name === "sheets_create")!;

    // 1. 第 1 批 stageOnly=true 仅暂存并返回 1 基坐标映射，不落盘
    const staged = await createTool.execute(
      {
        title: "财务预测模型",
        stageOnly: true,
        sheets: [
          {
            name: "01-假设",
            rows: [
              ["项目", "2026E", "2027E"],
              ["销量", 100, 200],
              ["单价", 500, 480],
            ],
          },
        ],
      },
      ctx,
    );
    expect(generate).not.toHaveBeenCalled();
    expect(staged.structuredContent.staged).toBe(true);
    expect(staged.structuredContent.totalStagedSheets).toBe(1);
    const guide = staged.structuredContent.coordinateGuide as Array<{ cols: string[]; rows: string[] }>;
    expect(guide[0]!.cols).toEqual(["A=项目", "B=2026E", "C=2027E"]);
    expect(guide[0]!.rows).toEqual(["2=销量", "3=单价"]);

    // 2. 第 2 批写错表引用 → SQ-01 拦截且保留全簿草稿，附带全簿坐标提示
    await expect(
      createTool.execute(
        {
          title: "财务预测模型",
          sheets: [
            {
              name: "02-汇总",
              rows: [
                ["项目", "2026E", "2027E"],
                ["收入", "='不存在的表'!B2", "='01-假设'!C2*'01-假设'!C3"],
              ],
            },
          ],
        },
        ctx,
      ),
    ).rejects.toThrow("已自动暂存全部 2 张工作表草稿");
    expect(generate).not.toHaveBeenCalled();

    // 3. 仅重传修正后的「02-汇总」即可合并落盘，并返回通用 evaluatedPreview
    const finalized = await createTool.execute(
      {
        title: "财务预测模型",
        sheets: [
          {
            name: "02-汇总",
            rows: [
              ["项目", "2026E", "2027E"],
              ["收入", "='01-假设'!B2*'01-假设'!B3", "='01-假设'!C2*'01-假设'!C3"],
            ],
          },
        ],
      },
      ctx,
    );
    expect(generate).toHaveBeenCalledOnce();
    expect(generate.mock.calls[0]![0].sheets).toHaveLength(2);
    expect(finalized.structuredContent.sheets).toBe(2);
    expect(String(finalized.structuredContent.hint)).toContain("sheets_edit");
    const preview = finalized.structuredContent.evaluatedPreview as string[];
    expect(preview.some((line) => line.includes("02-汇总·收入") && line.includes("2026E=50,000"))).toBe(true);

    // 4. 落盘成功后草稿立即清空（不诱导继续拿 sheets_create 覆盖重建）
    const freshStage = await createTool.execute(
      {
        title: "财务预测模型",
        stageOnly: true,
        sheets: [{ name: "新表", rows: [["列A", "列B"], ["a", 1]] }],
      },
      ctx,
    );
    expect(freshStage.structuredContent.totalStagedSheets).toBe(1);
    expect(freshStage.structuredContent.stagedSheetNames).toEqual(["新表"]);
  });

  it("main Agent bundle 暴露 sheets_edit 增量工具并装载 financial-modeling 技能", () => {
    const mainBundle = loadBuiltinAgentBundle(bundledAgentDefinitionsDir(), "main");
    expect(mainBundle.tools).toContain("sheets_read");
    expect(mainBundle.tools).toContain("sheets_edit");
    expect(mainBundle.skills).toContain("./skills/financial-modeling");
    const skillPrompt = mainBundle.skillPrompts["financial-modeling"] ?? "";
    expect(skillPrompt).toContain("三表天然必平四大恒等式");
    expect(skillPrompt).toContain("彻底封杀“轧差项 / Plug”");
    expect(skillPrompt).toContain("所得税亏损结转公式");
    expect(skillPrompt).toContain("sheets_edit");
    expect(skillPrompt).toContain("落盘即收口");
  });

  it("applyXlsxOps（sheets_edit）增量修改单元格后自动重算全簿公式缓存值（零 None 缓存）", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("01-核心假设");
    ws.addRow(["项目", "2026E", "2027E"]);
    ws.addRow(["销量", 100, 200]);
    ws.addRow(["单价", 500, 400]);
    ws.addRow(["收入", { formula: "B2*B3", result: 50000 }, { formula: "C2*C3", result: 80000 }]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    // 仅增量修改 B2 销量为 150、且把 B4 改为新公式（不手传 value），应自动重算 B4 缓存为 75000
    const edited = await applyXlsxOps(buf, [
      {
        type: "set_cells",
        sheet: "01-核心假设",
        cells: [
          { address: "B2", value: 150 },
          { address: "C4", formula: "C2*C3+1000" },
        ],
      },
    ]);
    const read = await readXlsx(edited.buffer, { sheet: "01-核心假设", range: "A1:D5", maxRows: 5, maxColumns: 4 });
    expect(read.sheet?.rows[3]?.[1]).toEqual({ formula: "B2*B3", result: 75000 });
    expect(read.sheet?.rows[3]?.[2]).toEqual({ formula: "C2*C3+1000", result: 81000 });
  });
});
