/**
 * 工作项的名字，以及旧模型的十五个环节各对应哪几项工作。
 *
 * 签约前三项用产品说明书的名字。其余十六项是客户“项目甘特图”上的叫法，名字和顺序照抄（用户 2026-11-26 定的）。
 * 第三项在客户的库里存的名字带着客户机构的名字，我们存“管理层访谈”；同步时由同步模块对上。
 *
 * 对照表由架构会话起草（2026-11-27），用户还没有确认过，没定的四点：
 * TS 在三方尽调前面还是后面；PR 放哪；管理层访谈、财务模型、路演培训各并进哪个环节；十六项是项目级的汇总，实际每个投资人各走一遍。
 */
export const FA_PRE_SIGNING_ITEMS = ["项目获取与登记", "初筛与创始人访谈", "评估与内部立项"] as const;
export type FaPreSigningItem = (typeof FA_PRE_SIGNING_ITEMS)[number];

export const FA_WORK_ITEMS = [
  "正式启动", "行业研究", "管理层访谈", "BP和Teaser", "数据包", "财务模型", "投资人清单梳理", "路演培训",
  "投资人预沟通", "正式路演", "TS", "三方尽调", "SPA/SHA", "投资人打款", "PR", "交割收款",
] as const;
export type FaWorkItem = (typeof FA_WORK_ITEMS)[number];

/** 十五个环节各对应哪几项。环节 5 和 11 在客户图上没有对应的项，让前一项延续过来，这样每个环节都有一项在进行中。 */
const STEP_ITEMS: Readonly<Record<number, readonly string[]>> = {
  1: ["项目获取与登记"],
  2: ["初筛与创始人访谈"],
  3: ["评估与内部立项"],
  4: ["正式启动"],
  5: ["正式启动"],
  6: ["行业研究", "管理层访谈"],
  7: ["BP和Teaser", "数据包", "财务模型"],
  8: ["投资人清单梳理"],
  9: ["路演培训", "投资人预沟通"],
  10: ["正式路演"],
  11: ["正式路演"],
  12: ["三方尽调"],
  13: ["TS", "SPA/SHA"],
  14: ["SPA/SHA", "投资人打款", "交割收款", "PR"],
  15: [],
};

/** 旧模型的当前环节换算成八种状态：环节 1 是线索，2 到 4 是争取中，5 到 14 是执行中，15 是已交割。 */
export function statusOfStep(step: number): string {
  if (step <= 1) return "Leads";
  if (step <= 4) return "Pitch";
  return step <= 14 ? "执行中" : "已交割";
}

export interface FaProgressSeed {
  readonly phase: string;
  readonly state: "in_progress" | "done";
}

/**
 * 旧数据在环节 N 时，每项工作记成什么。只用于本机的旧数据。
 * 这个环节对应的工作项全部记进行中，不替用户猜其中哪一项做完了；只对应前面各个环节的项记已完成；其余不建行。
 * 完成与否只看环节先后，不看客户图上的先后。
 */
export function progressOfStep(step: number): FaProgressSeed[] {
  const inProgress = STEP_ITEMS[step] ?? [];
  const done = new Set<string>();
  if (step >= 4) for (const item of FA_PRE_SIGNING_ITEMS) done.add(item);
  for (let earlier = 1; earlier < Math.min(step, 15); earlier += 1) {
    for (const item of STEP_ITEMS[earlier] ?? []) done.add(item);
  }
  if (step >= 15) for (const item of FA_WORK_ITEMS) done.add(item);
  for (const item of inProgress) done.delete(item);
  const order = [...FA_PRE_SIGNING_ITEMS, ...FA_WORK_ITEMS];
  return [
    ...order.filter((phase) => done.has(phase)).map((phase) => ({ phase, state: "done" as const })),
    ...inProgress.map((phase) => ({ phase, state: "in_progress" as const })),
  ];
}
