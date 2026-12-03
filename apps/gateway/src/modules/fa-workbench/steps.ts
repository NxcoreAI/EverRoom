/**
 * FA 十五环节与九类关口（名称以飞书产品说明书为准，关口见总方案 7.1 节）。
 *
 * 这是 gateway 侧的单一来源：读接口把环节名与关口名随数据返回，渲染层与
 * Agent 工具不各存一份，改口径只改这里。
 */
import { dayNumber, type FaDayRange } from "./shared.js";

export interface FaStep {
  n: number;
  name: string;
  /** 该环节里需要人做决定的关口；没有则为 null。 */
  gate: string | null;
}

export const FA_STEPS: readonly FaStep[] = [
  { n: 1, name: "项目获取与登记", gate: null },
  { n: 2, name: "初筛与创始人访谈", gate: null },
  { n: 3, name: "评估与内部立项", gate: "立项" },
  { n: 4, name: "委托签约与启动", gate: "启动计划与授权边界" },
  { n: 5, name: "材料收集与核验", gate: null },
  { n: 6, name: "行业研究与融资定位", gate: "叙事与交易策略" },
  { n: 7, name: "BP 与融资材料制作", gate: "对外材料批准" },
  { n: 8, name: "投资人筛选与匹配", gate: "名单与时机" },
  { n: 9, name: "定向触达与约见", gate: "对外发送与披露" },
  { n: 10, name: "路演与会前准备", gate: "对外发送与披露" },
  { n: 11, name: "会后反馈与跟进", gate: "会后回写" },
  { n: 12, name: "尽调与问答", gate: "对外发送与披露" },
  { n: 13, name: "条款与谈判准备", gate: "条款底线" },
  { n: 14, name: "签约交割与收费", gate: "交割与复盘结论" },
  { n: 15, name: "复盘与持续积累", gate: "交割与复盘结论" },
];

export function isFaStep(step: number): boolean {
  return Number.isInteger(step) && step >= 1 && step <= FA_STEPS.length;
}

/** 旧模型的当前环节换算成八种状态：环节 1 是线索，2 到 4 是争取中，5 到 14 是执行中，15 是已交割。 */
export function statusOfStep(step: number): string {
  if (step <= 1) return "Leads";
  if (step <= 4) return "Pitch";
  return step <= 14 ? "执行中" : "已交割";
}

/** 项目档案上的状态换算成环节；认不出的状态按环节 1。跟 statusOfStep 互为反算。 */
export function stepOfStatus(status: string): number {
  if (status === "已交割") return 15;
  if (status === "执行中") return 9;
  if (status === "Pitch") return 6;
  return 1;
}

export function faStepOf(step: number): FaStep {
  const index = Math.min(Math.max(Math.trunc(step), 1), FA_STEPS.length) - 1;
  return FA_STEPS[index]!;
}

export interface FaStepView {
  n: number;
  name: string;
  gate: string | null;
  enteredAt: string;
  /** 项目的第几天，自建档日起，从 1 起；不随环节推进重置。 */
  days: number;
}

/** 项目当前环节的展示信息。没有交易记录时按环节一；天数始终自项目建档日起算。 */
export function faStepView(
  deal: { currentStep: number; stepEnteredAt: Date } | null,
  projectCreatedAt: Date,
  today: FaDayRange,
  timezone: string,
): FaStepView {
  const step = faStepOf(deal?.currentStep ?? 1);
  const enteredAt = deal?.stepEnteredAt ?? projectCreatedAt;
  return {
    n: step.n,
    name: step.name,
    gate: step.gate,
    enteredAt: enteredAt.toISOString(),
    days: today.dayNumber - dayNumber(projectCreatedAt, timezone) + 1,
  };
}
