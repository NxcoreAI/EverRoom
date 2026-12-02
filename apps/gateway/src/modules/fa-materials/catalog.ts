/**
 * 数据项目录：要整理的每一类数。第一版写在代码里，以后要调整再做成管理端能配的。
 *
 * 每一项有固定的键、名字、所属的组、值的种类和资料里的叫法。认数据项时拿资料里数字旁边的说明
 * 和“叫法”对，取最长的那一个。
 */

export type FaItemGroup = "financing" | "company" | "finance" | "business" | "market" | "team" | "terms" | "other";
export type FaValueKind = "money" | "percent" | "count" | "text" | "date";

export const FA_ITEM_GROUPS: ReadonlyArray<{ key: FaItemGroup; name: string }> = [
  { key: "financing", name: "融资与交易" },
  { key: "company", name: "公司主体" },
  { key: "finance", name: "财务" },
  { key: "business", name: "客户与业务" },
  { key: "market", name: "市场" },
  { key: "team", name: "团队" },
  { key: "terms", name: "交易条款" },
  { key: "other", name: "其他" },
];

/** 项目到了哪一步，这一类数据就该有了。顺序由松到严。 */
export type FaStage = "basic" | "pitch" | "execution";
export const FA_STAGES: ReadonlyArray<{ key: FaStage; name: string }> = [
  { key: "basic", name: "线索" },
  { key: "pitch", name: "Pitch" },
  { key: "execution", name: "执行中" },
];

export interface FaDataItem {
  key: string;
  name: string;
  group: FaItemGroup;
  kind: FaValueKind;
  /** 资料里的中文叫法。 */
  aliases: string[];
  /** 英文缩写，整词对。 */
  abbr?: string[];
  /** 资料里没写单位时按它算。 */
  defaultUnit?: string;
  /** 这些说法后面跟的数不是这一项（例如“净利润增长率”不是“净利润”，靠最长匹配解决；这里放最长匹配解决不了的）。 */
  notAfter?: string[];
  /** 这些说法前面紧挨着的，不是这一项：“新增注册资本”不是注册资本。 */
  notBefore?: string[];
  /** 到了哪一步就该有。到了就要人定下来。 */
  stages?: FaStage[];
  /** 这条项目档案自己有这个数时，资料里没有也不算缺。值的来源见 PROFILE_FIELDS。 */
  fromProfile?: boolean;
}

const item = (key: string, name: string, group: FaItemGroup, kind: FaValueKind, aliases: string[], extra: Partial<FaDataItem> = {}): FaDataItem =>
  ({ key, name, group, kind, aliases, ...extra });

export const FA_DATA_ITEMS: readonly FaDataItem[] = [
  item("finance.revenue", "营业收入", "finance", "money", ["营业收入", "营业总收入", "营收", "销售收入", "经营收入", "总收入", "业务收入", "收入", "主营收入"], { abbr: ["Revenue", "REV", "Operating income"], defaultUnit: "元", stages: ["pitch", "execution"], notAfter: ["增长率", "增长", "增速", "增幅", "同比", "环比", "占比", "构成"] }),
  item("finance.cost", "营业成本", "finance", "money", ["营业成本", "主营业务成本", "销售成本", "运营成本", "成本"], { abbr: ["COGS"], defaultUnit: "元" }),
  item("finance.net_profit", "净利润", "finance", "money", ["归母净利润", "净亏损", "净利润", "净利", "股东应占溢利", "年内溢利"], { abbr: ["Net profit", "NP", "Net income"], defaultUnit: "元", stages: ["pitch", "execution"] }),
  item("finance.gross_profit", "毛利", "finance", "money", ["毛利润", "毛利额", "毛利"], { abbr: ["Gross profit", "GP"], defaultUnit: "元" }),
  item("finance.gross_margin", "毛利率", "finance", "percent", ["毛利率", "销售毛利率", "综合毛利率"], { abbr: ["GM", "Gross margin"], defaultUnit: "%", stages: ["pitch", "execution"] }),
  item("finance.net_margin", "净利率", "finance", "percent", ["销售净利率", "净利率", "净利润率"], { abbr: ["Net margin", "NPM"], defaultUnit: "%" }),
  item("finance.ebitda", "EBITDA", "finance", "money", ["息税折旧摊销前利润", "税息折旧及摊销前利润"], { abbr: ["EBITDA"], defaultUnit: "元" }),
  item("finance.operating_cashflow", "经营性现金流", "finance", "money", ["经营活动产生的现金流量净额", "经营性现金流", "经营活动现金流", "经营现金流"], { abbr: ["Operating cash flow", "OCF", "CFO"], defaultUnit: "元" }),
  item("finance.total_assets", "总资产", "finance", "money", ["资产总额", "总资产", "资产总计"], { defaultUnit: "元" }),
  item("finance.net_assets", "净资产", "finance", "money", ["所有者权益", "股东权益", "净资产", "所有者权益合计", "归属于母公司所有者权益"], { abbr: ["Net assets", "Equity"], defaultUnit: "元" }),
  item("finance.liabilities", "负债", "finance", "money", ["负债总额", "负债合计", "总负债"], { defaultUnit: "元" }),
  item("finance.debt_ratio", "资产负债率", "finance", "percent", ["资产负债率", "负债率"], { defaultUnit: "%" }),
  item("finance.ar", "应收账款", "finance", "money", ["应收账款", "应收款项", "应收帐款"], { abbr: ["Accounts receivable", "AR"], defaultUnit: "元" }),
  item("finance.cash", "货币资金", "finance", "money", ["货币资金", "现金及现金等价物", "现金及等价物", "账面现金", "现金余额", "期末现金"], { defaultUnit: "元" }),
  item("finance.rnd_expense", "研发费用", "finance", "money", ["研发费用", "研发投入", "研发开支", "研发投入金额"], { abbr: ["R&D expense", "R&D"], defaultUnit: "元" }),
  item("finance.tax", "纳税额", "finance", "money", ["纳税总额", "纳税金额", "缴纳税款", "纳税额", "所得税费用"], { defaultUnit: "元" }),
  item("finance.revenue_growth", "营收增长率", "finance", "percent", ["营收同比增长", "营业收入同比增长", "收入同比", "营收增长率", "营收增速", "收入增长率", "收入增速", "营收增长", "收入增长", "营收同比"], { abbr: ["YoY growth", "Revenue growth"], defaultUnit: "%" }),
  item("business.ltv_cac", "LTV/CAC", "business", "count", ["LTV/CAC", "LTV CAC", "投入产出比"], { defaultUnit: "倍" }),
  item("finance.profit_growth", "净利润增长率", "finance", "percent", ["净利润同比增长", "净利润增长率", "净利增速", "利润增长率", "利润增速"], { defaultUnit: "%" }),
  item("finance.arr", "ARR", "finance", "money", ["年度经常性收入"], { abbr: ["ARR"], defaultUnit: "元" }),
  item("finance.mrr", "MRR", "finance", "money", ["月度经常性收入"], { abbr: ["MRR"], defaultUnit: "元" }),

  item("financing.round", "融资轮次", "financing", "text", ["本轮融资", "融资轮次", "融资轮", "轮次", "融资阶段", "天使轮融资", "上一轮融资", "上一轮", "本轮", "这一轮"], { stages: ["basic", "pitch", "execution"], fromProfile: true }),
  item("financing.amount", "本轮融资额", "financing", "money", ["融资金额", "融资额", "本轮融资", "融资规模", "募资金额", "募集金额", "募资净额", "交易对价", "交易金额", "拟融资", "计划融资", "融资"], { defaultUnit: "元", stages: ["pitch", "execution"], fromProfile: true }),
  item("financing.cumulative", "累计融资额", "financing", "money", ["累计融资", "累计募资", "历次融资", "历史融资", "累计融资金额"], { defaultUnit: "元" }),
  item("financing.pre_money", "投前估值", "financing", "money", ["投前估值", "融资前估值"], { abbr: ["Pre-money"], defaultUnit: "元", stages: ["execution"] }),
  item("financing.post_money", "投后估值", "financing", "money", ["投后估值", "融资后估值"], { abbr: ["Post-money"], defaultUnit: "元", stages: ["execution"] }),
  item("financing.valuation", "估值", "financing", "money", ["整体估值", "公司估值", "企业估值", "估值", "市值"], { abbr: ["Valuation"], defaultUnit: "元" }),
  item("financing.stake", "股权比例", "financing", "percent", ["出让股权比例", "出让比例", "出让股权", "股权转让比例", "股权比例", "持股比例", "占股比例", "持股", "股份比例", "出让股份"], { defaultUnit: "%", stages: ["execution"] }),
  item("financing.investors", "投资方", "financing", "text", ["投资机构", "投资方", "领投方", "领投机构", "投资人", "现有投资方", "现有投资人", "领投", "跟投方", "跟投机构"], { stages: ["pitch", "execution"] }),
  item("financing.date", "融资时间", "financing", "date", ["融资时间", "交割时间", "交割日", "预计交割", "签约时间", "完成融资", "融资完成", "融资日期"], {}),
  item("financing.price", "每股价格", "financing", "money", ["每股价格", "每股作价", "每股定价", "每元注册资本", "每股发行价", "发行价", "认购价"], { defaultUnit: "元" }),

  item("company.founded", "成立时间", "company", "date", ["成立时间", "成立日期", "注册时间", "注册日期", "成立于", "创立于", "创办于", "成立"], { stages: ["basic", "pitch", "execution"] }),
  item("company.registered_capital", "注册资本", "company", "money", ["注册资本", "注册资金"], { defaultUnit: "元", stages: ["basic", "pitch", "execution"], notBefore: ["新增", "实缴", "变更", "减少", "认购"] }),
  item("company.employees", "员工人数", "company", "count", ["员工人数（社保缴纳）", "员工人数", "员工数量", "员工总数", "员工数", "团队规模", "全职员工", "人员总数", "在册员工", "正式员工", "公司现有员工", "现有员工", "员工总人数", "员工"], { abbr: ["FTE", "Headcount", "Employees"], defaultUnit: "人" }),
  item("company.legal_rep", "法定代表人", "company", "text", ["法定代表人", "法人代表", "法定代表人姓名"], {}),
  item("company.patents", "专利数量", "company", "count", ["发明专利", "授权专利", "专利数量", "专利数", "专利"], { defaultUnit: "项" }),
  item("company.stores", "门店数", "company", "count", ["门店数量", "门店数", "门店总数", "门店", "网点数", "网点数量"], { defaultUnit: "家" }),

  item("business.gmv", "GMV", "business", "money", ["平台交易总额", "交易总额", "成交总额", "成交金额", "平台交易额", "交易额", "流水"], { abbr: ["GMV", "TPV"], defaultUnit: "元", stages: ["pitch", "execution"] }),
  item("business.paying_customers", "付费客户数", "business", "count", ["付费企业客户数", "付费企业客户", "付费客户数", "付费客户数量", "付费客户", "付费用户数", "付费用户", "付费企业数", "付费企业", "付费账户数"], { defaultUnit: "家", stages: ["pitch", "execution"], notAfter: ["占比", "集中度"] }),
  item("business.customers", "客户数", "business", "count", ["客户数量", "客户总数", "客户数目", "客户数", "累计客户数", "累计客户", "签约客户数", "签约客户", "服务客户数", "服务客户", "合作客户数", "合作客户", "企业客户数", "企业客户", "客户"], { defaultUnit: "家", stages: ["pitch", "execution"], notAfter: ["数", "占比", "集中度"] }),
  item("business.new_customers", "新增客户数", "business", "count", ["新增付费企业客户数", "新增付费客户数", "新增付费客户", "新增客户数", "新增客户", "新签客户数", "新签客户", "新客户数", "新客户", "新签"], { defaultUnit: "家" }),
  item("business.arpu", "客单价", "business", "money", ["客单价", "单客价值", "户均收入", "单客收入", "客户平均收入", "人均消费"], { abbr: ["ARPU", "ARPA", "ACV"], defaultUnit: "元" }),
  item("business.acq_cost", "获客成本", "business", "money", ["获客成本", "单个获客成本", "用户获取成本", "获客费用"], { abbr: ["CAC"], defaultUnit: "元" }),
  item("business.ltv", "客户生命周期价值", "business", "money", ["客户生命周期价值", "生命周期价值", "客户终身价值"], { abbr: ["LTV"], defaultUnit: "元" }),
  item("business.renewal", "续费率", "business", "percent", ["续约率", "续费率", "金额续费率", "复购率", "复购", "续费"], { defaultUnit: "%" }),
  item("business.churn", "流失率", "business", "percent", ["客户流失率", "年流失率", "流失率", "流失"], { abbr: ["Churn"], defaultUnit: "%" }),
  item("business.retention", "留存率", "business", "percent", ["净收入留存率", "净收入留存", "客户留存率", "留存率", "留存"], { abbr: ["NDR", "Retention"], defaultUnit: "%" }),
  item("business.top_customer_share", "前五大客户占比", "business", "percent", ["前五大客户占比", "前五大客户收入占比", "前五大客户合计", "前五大客户", "前五大", "最大客户占比", "大客户占比", "客户集中度", "第一大客户占比"], { defaultUnit: "%" }),
  item("business.contract_value", "合同金额", "business", "money", ["在手订单金额", "在手订单", "中标金额", "订单金额", "合同金额", "签约金额", "累计合同额", "合同总金额", "新增订单"], { abbr: ["Backlog"], defaultUnit: "元" }),
  item("business.orders", "订单量", "business", "count", ["订单数量", "订单总量", "订单数", "订单量", "订单"], { defaultUnit: "单" }),
  item("business.mau", "月活跃用户", "business", "count", ["月度活跃用户", "月活跃用户数", "月活跃用户", "月活用户数", "月活"], { abbr: ["MAU"], defaultUnit: "人" }),
  item("business.dau", "日活跃用户", "business", "count", ["日活跃用户数", "日活跃用户", "日活用户数", "日活"], { abbr: ["DAU"], defaultUnit: "人" }),
  item("business.users", "用户数", "business", "count", ["注册用户数", "注册用户", "累计用户数", "累计用户", "用户数量", "用户总数", "用户数", "活跃用户数", "活跃用户", "用户"], { defaultUnit: "人" }),

  item("market.size", "市场规模", "market", "money", ["市场规模", "市场空间", "行业市场规模", "行业空间", "市场容量", "行业规模", "市场总额"], { abbr: ["TAM", "Market size"], defaultUnit: "元" }),
  item("market.share", "市场份额", "market", "percent", ["市场占有率", "市场份额", "市占率", "市占", "份额"], { abbr: ["Market share"], defaultUnit: "%" }),
  item("market.growth", "行业增速", "market", "percent", ["行业增长率", "行业增速", "市场增速", "市场增长率", "行业年复合增长率", "年复合增长率", "复合增长率", "年均复合增长率", "行业年增速"], { abbr: ["CAGR"], defaultUnit: "%" }),

  item("team.founders", "创始人", "team", "text", ["实际控制人", "控股股东", "创始团队", "创始人"], {}),
  item("team.equity", "创始人持股比例", "team", "percent", ["创始团队持股比例", "创始人持股比例", "创始人合计持股", "实控人持股比例", "创始团队持股", "创始人持股"], { defaultUnit: "%" }),

  item("terms.liquidation_pref", "清算优先权", "terms", "count", ["清算优先倍数", "清算优先权", "清算优先", "清算倍数"], { defaultUnit: "倍", stages: ["execution"] }),
  item("terms.board_seat", "董事席位", "terms", "count", ["董事会席位", "董事席位", "董事个数", "董事人数", "董事数量"], { defaultUnit: "个", stages: ["execution"] }),
  item("terms.vesting", "成熟期", "terms", "count", ["股权成熟期", "成熟期", "归属期", "兑现期"], { abbr: ["Vesting"], defaultUnit: "年", stages: ["execution"] }),
  item("terms.redemption_rate", "回购利率", "terms", "percent", ["回购年化利率", "回购年利率", "回购利率", "回购收益率", "年化收益率"], { defaultUnit: "%", stages: ["execution"] }),
  item("terms.fee", "财务顾问费", "terms", "money", ["财务顾问费用", "财务顾问费", "顾问费金额", "FA费用", "顾问费"], { defaultUnit: "元" }),
  item("terms.fee_rate", "财务顾问费率", "terms", "percent", ["顾问费率", "财务顾问费率", "FA费率", "佣金比例", "费率"], { defaultUnit: "%", stages: ["execution"] }),
];

const ITEMS_BY_KEY = new Map(FA_DATA_ITEMS.map((entry) => [entry.key, entry]));

export function faDataItem(key: string): FaDataItem | null {
  return ITEMS_BY_KEY.get(key) ?? null;
}

export function faGroupName(group: FaItemGroup): string {
  return FA_ITEM_GROUPS.find((entry) => entry.key === group)?.name ?? group;
}

/** 文本类数据项的值怎么取：轮次、日期、人名或机构名。 */
export type FaTextShape = "round" | "date" | "names";
export const TEXT_SHAPE: Readonly<Record<string, FaTextShape>> = {
  "financing.round": "round",
  "financing.date": "date",
  "company.founded": "date",
  "financing.investors": "names",
  "company.legal_rep": "names",
  "team.founders": "names",
};

interface AliasPattern {
  item: FaDataItem;
  pattern: RegExp;
  /** 叫法的原文。 */
  text: string;
  length: number;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 全部叫法，长的在前：重叠时先碰到长的那个（“净利润增长率”先于“净利润”）。 */
const ALIAS_PATTERNS: readonly AliasPattern[] = [
  ...FA_DATA_ITEMS.flatMap((entry) => entry.aliases.map((alias) => ({
    item: entry, pattern: new RegExp(escapeRegExp(alias), "u"), text: alias, length: [...alias].length,
  }))),
  ...FA_DATA_ITEMS.flatMap((entry) => (entry.abbr ?? []).map((abbr) => ({
    item: entry, pattern: new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(abbr)}(?![A-Za-z0-9])`, "iu"), text: abbr, length: [...abbr].length,
  }))),
].sort((left, right) => right.length - left.length);

/** 数字和后面的叫法中间能隔着的东西：单位和空格（“87 家付费客户”“120% 的毛利率”）。 */
const UNIT_GAP = /^\s*(?:万亿|亿|万|千|百|多元|多|余)?\s*(?:美元|港元|人民币|元|%|％|家|个|人|位|名|户|次|单|倍|个百分点)?\s*(?:的)?\s*/u;

export interface ItemMatch {
  item: FaDataItem;
  /** 叫法在数字前面还是后面。 */
  side: "before" | "after";
  /** 叫法在传入的那段文字里从哪里开始。 */
  index: number;
  /** 叫法离数字多远：前面的叫法量到它的结尾，后面的量到它的开头。 */
  distance: number;
  text: string;
}

/**
 * 认说明文字说的是哪个数据项。
 * before 是数字前面的文字，after 是数字后面的文字。前面的叫法取离数字最近的；后面的叫法只认紧挨着数字的。
 * 一样近时取长的。
 */
export function matchItem(before: string, after = ""): ItemMatch | null {
  // 说明的最后一段最像这个数叫法：“新增付费客户数（家）”“员工人数（社保缴纳）”。
  // 先去掉结尾括号里的单位或限定词，看有没有叫法正好落在结尾。
  const trimmed = before.replace(/[\s，,。；;：:、]+$/u, "");
  const guarded = matchItemEndingAt(trimmed.replace(/(?:（[^）]*）|\([^)]*\))\s*$/u, ""));
  if (guarded) return notAfterGuard(guarded, before);

  const lead = UNIT_GAP.exec(after)?.[0].length ?? 0;
  const afterLead = after.slice(lead);
  const candidates: Array<{ match: ItemMatch; length: number }> = [];
  for (const alias of ALIAS_PATTERNS) {
    // 文本和日期类的项（轮次、投资方、成立时间）不走数字，另算。
    if (alias.item.kind === "text" || alias.item.kind === "date") continue;
    let last: RegExpExecArray | null = null;
    for (const found of before.matchAll(new RegExp(alias.pattern.source, `${alias.pattern.flags}g`))) last = found;
    if (last) {
      candidates.push({
        match: { item: alias.item, side: "before", index: last.index, distance: [...before.slice(last.index + last[0].length)].length, text: last[0] },
        length: alias.length,
      });
    }
    const next = alias.pattern.exec(afterLead);
    if (next?.index === 0) {
      candidates.push({
        match: { item: alias.item, side: "after", index: lead, distance: [...after.slice(0, lead)].length, text: next[0] },
        length: alias.length,
      });
    }
  }
  // 近的优先；一样近时取长的。
  candidates.sort((left, right) => left.match.distance - right.match.distance || right.length - left.length);
  // 前后紧挨着“不是这一项”的说法就跳过，试下一个。
  for (const candidate of candidates) {
    const kept = notAfterGuard(candidate.match, before);
    if (kept) return kept;
  }
  return null;
}

/** “营业收入增长率”里的“营业收入”、“新增注册资本”里的“注册资本”：前后紧挨着这些词的，说明这个数不是这一项。 */
function notAfterGuard(found: ItemMatch, before: string): ItemMatch | null {
  if (found.side !== "before") return found;
  const tail = before.slice(found.index + found.text.length);
  if (found.item.notAfter?.some((word) => tail.startsWith(word))) return null;
  const head = before.slice(0, found.index);
  if (found.item.notBefore?.some((word) => head.endsWith(word))) return null;
  return found;
}

/** 这个数的种类能不能算到这一项上：金额项不收百分数，百分数项不收金额。bare 是没写单位的数。 */
export function kindCompatible(item: FaDataItem, tokenKind: "money" | "percent" | "count" | "ratio" | "bare"): boolean {
  if (item.kind === "money") return tokenKind === "money" || tokenKind === "bare" || (tokenKind === "count" && item.defaultUnit === undefined);
  if (item.kind === "percent") return tokenKind === "percent" || tokenKind === "bare";
  if (item.kind === "count") return tokenKind === "count" || tokenKind === "bare" || tokenKind === "ratio";
  return false;
}

/** 说明开头和结尾的连接词、约数词：“约为”“达到”“较”“的”。 */
const LEADING_CONNECTORS = /^(?:的|为|是|达|达到|约为|约|超过|超|近|至|到|较|比|相比|对比|共|合计|总计|共计|有|现有|已|累计|其中|及|和|与|而|则|仍|将|跟)+/u;
const TRAILING_CONNECTORS = /(?:的|较|比|相比|为|是|达|达到|约|至|到|共|有|已|累计|现有|跟)$/u;

/** 去掉说明开头和结尾的连接词、约数词。 */
export function stripConnectors(text: string): string {
  let current = text.trim();
  for (;;) {
    const next = current.replace(LEADING_CONNECTORS, "").replace(TRAILING_CONNECTORS, "").trim();
    if (next === current) return current;
    current = next;
  }
}

/**
 * 数字旁边没有目录里的叫法时，拿它前面的几个字当说法。从最后一个标点往后取，
 * 去掉开头和结尾的连接词和约数词（“约为”“达到”“超过”），最多 16 个字。
 */
export function labelOf(before: string): string {
  const cut = Math.max(...[...before.matchAll(/[，。；：:、,;（(【\[\n]/gu)].map((match) => match.index! + match[0].length), -1) + 1;
  return [...stripConnectors(before.slice(cut).replace(/\s+/gu, " "))].slice(-16).join("");
}

/** 叫法正好落在说明结尾（括号除外）。有几个时取长的。 */
function matchItemEndingAt(core: string): ItemMatch | null {
  if (!core) return null;
  let best: ItemMatch | null = null;
  for (const alias of ALIAS_PATTERNS) {
    if (alias.item.kind === "text" || alias.item.kind === "date") continue;
    if (!core.endsWith(alias.text)) continue;
    if (!new RegExp(`${escapeRegExp(alias.text)}$`, "u").test(core)) continue;
    if (!best || alias.length > [...best.text].length) best = { item: alias.item, side: "before", index: core.length - alias.length, distance: 0, text: core.slice(-alias.length) };
  }
  return best;
}

/** 没归到目录里的数按说法归类：说法去掉空白和括号以后相同，就是同一类。 */
export function labelGroupKey(label: string): string {
  const normalized = label.replace(/[（(][^）)]*[）)]/gu, "").replace(/\s+/gu, "").replace(/[是为达标约超近至]+$/gu, "");
  return normalized ? `label:${[...normalized].slice(-16).join("")}` : "";
}

export const ROUND_PATTERN = /(种子轮|天使轮\s?\+?|天使\+?轮|Pre-?[A-Da-d]\+?轮?|[A-Ea-e]\+?轮|战略轮|战略融资|战略投资|Pre-?IPO|IPO前|上市前融资|并购|老股转让|定向增发)/u;
export const DATE_PATTERN = /(20\d{2}|19\d{2})\s*年\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*日)?|(20\d{2}|19\d{2})\s*[./-]\s*\d{1,2}(?:\s*[./-]\s*\d{1,2})?|(20\d{2}|19\d{2})\s*年(?:度)?/u;

/** 这一项的增长率在目录里是哪一项。没有的对成“某某增长”一类。 */
const GROWTH_OF: Readonly<Record<string, string>> = {
  "finance.revenue": "finance.revenue_growth",
  "finance.net_profit": "finance.profit_growth",
};

/** 数据项和它后面的数字之间只有这些词时，这个数说的是它的增长率：营业收入同比增长 23.5%。 */
const GROWTH_GAP = /^(?:的)?(?:同比|环比|年均|年化|复合|持续|快速|高速|大幅)*(?:同比)?(?:增长|增速|增长率|增幅|上涨|提升|下降|下滑|减少|跌幅)+(?:率|幅度|至|达|达到|约|为|是|超过|超|近)*$/u;

export function growthItemOf(item: FaDataItem): { key: string; name: string } | null {
  const key = GROWTH_OF[item.key];
  return key ? { key, name: faDataItem(key)?.name ?? key } : { key: `label:${item.name}增速`, name: `${item.name}增速` };
}

/** 这段文字里有没有数据项的叫法（连文本、日期类的也算）。有，返回最长的那一个。判断期间该不该算到这个数上时用。 */
export function mentionsItem(text: string): FaDataItem | null {
  let best: { item: FaDataItem; length: number } | null = null;
  for (const alias of ALIAS_PATTERNS) {
    if (!alias.pattern.test(text)) continue;
    if (!best || alias.length > best.length) best = { item: alias.item, length: alias.length };
  }
  return best?.item ?? null;
}

/** 传进来的文字先去掉期间、括号、标点和连接词（extract.ts 的 betweenText）。 */
export function isGrowthGap(gap: string): boolean {
  return GROWTH_GAP.test(gap);
}
