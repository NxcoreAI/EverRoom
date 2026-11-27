import { describe, expect, it } from "vitest";
import {
  FA_PRE_SIGNING_ITEMS,
  FA_WORK_ITEMS,
  progressOfStep,
  statusOfStep,
} from "../src/modules/fa-data/work-items.js";

const done = (step: number): string[] => progressOfStep(step).filter((item) => item.state === "done").map((item) => item.phase);
const running = (step: number): string[] => progressOfStep(step).filter((item) => item.state === "in_progress").map((item) => item.phase);

describe("FA 内容区：十五个环节和十六项工作的对照", () => {
  it("状态换算：环节 1 是线索，2 到 4 是争取中，5 到 14 是执行中，15 是已交割", () => {
    expect(statusOfStep(1)).toBe("Leads");
    expect([2, 3, 4].map(statusOfStep)).toEqual(["Pitch", "Pitch", "Pitch"]);
    expect([5, 10, 14].map(statusOfStep)).toEqual(["执行中", "执行中", "执行中"]);
    expect(statusOfStep(15)).toBe("已交割");
  });

  it("工作项的名字和顺序：签约前三项加客户图的十六项", () => {
    expect(FA_PRE_SIGNING_ITEMS).toEqual(["项目获取与登记", "初筛与创始人访谈", "评估与内部立项"]);
    expect(FA_WORK_ITEMS).toHaveLength(16);
    expect(FA_WORK_ITEMS.slice(0, 4)).toEqual(["正式启动", "行业研究", "管理层访谈", "BP和Teaser"]);
    expect(FA_WORK_ITEMS.slice(-3)).toEqual(["投资人打款", "PR", "交割收款"]);
  });

  it("每个环节都有一项在进行中，十五个环节都覆盖到", () => {
    for (let step = 1; step <= 14; step += 1) expect(running(step).length, `环节 ${String(step)}`).toBeGreaterThan(0);
    expect(running(15)).toEqual([]);
  });

  it("签约前：只列对应的那一项进行中，前面的记已完成", () => {
    expect(progressOfStep(1)).toEqual([{ phase: "项目获取与登记", state: "in_progress" }]);
    expect(running(2)).toEqual(["初筛与创始人访谈"]);
    expect(done(2)).toEqual(["项目获取与登记"]);
    expect(running(3)).toEqual(["评估与内部立项"]);
    expect(done(3)).toEqual(["项目获取与登记", "初筛与创始人访谈"]);
  });

  it("一个环节对应好几项时，这几项都记进行中，不替用户猜哪一项做完了", () => {
    expect(done(4)).toEqual([...FA_PRE_SIGNING_ITEMS]);
    expect(running(4)).toEqual(["正式启动"]);
    expect(running(5)).toEqual(["正式启动"]);
    expect(running(6)).toEqual(["行业研究", "管理层访谈"]);
    expect(running(7)).toEqual(["BP和Teaser", "数据包", "财务模型"]);
    expect(done(7)).toEqual([...FA_PRE_SIGNING_ITEMS, "正式启动", "行业研究", "管理层访谈"]);
    expect(running(9)).toEqual(["路演培训", "投资人预沟通"]);
    expect(running(10)).toEqual(["正式路演"]);
    expect(running(11)).toEqual(["正式路演"]);
  });

  it("完成与否只看环节先后：在尽调那一环时，TS 还没开始；在条款那一环时，TS 和 SPA/SHA 都在进行中", () => {
    expect(running(12)).toEqual(["三方尽调"]);
    expect(done(12)).not.toContain("TS");
    expect(done(12)).toContain("正式路演");
    expect(running(13)).toEqual(["TS", "SPA/SHA"]);
    expect(done(13)).toContain("三方尽调");
    expect(running(14)).toEqual(["SPA/SHA", "投资人打款", "交割收款", "PR"]);
    expect(done(14)).toContain("TS");
  });

  it("已交割：十六项全部记已完成，一项都不在进行中", () => {
    expect(done(15)).toEqual([...FA_PRE_SIGNING_ITEMS, ...FA_WORK_ITEMS]);
    expect(running(15)).toEqual([]);
  });
});
