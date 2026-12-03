/**
 * 项目对投资人的批量匹配：围绕一个项目算出机构名单，附最匹配的 1–2 位联系人。
 *
 * 团队的投资人资料在镜像表里（investment_firms / investor_contacts / investment_events）。
 * Agent 以前只能逐页列表、逐家查投资事件，一个问题跑几百次调用。这里一次算完；落库和缓存由调用方决定。
 *
 * 口径（2026-12-03 用户定稿，见 docs/design/fa-project-investor-match.zh-CN.md）：
 * 1. 硬筛：已是本项目股东；对接记录停在 Pass/Hold 且反馈里没有重启信号。
 *    没有投资记录、也没有本项目对接记录的机构，最高只到待核。
 *    阶段不再一刀切：按错配方向给分（见 4.1.1），阶段没填的留在待核。
 * 2. 分数 100：赛道 40（稀有度加权）、阶段 25（按错配方向）、历史对接 20（按推进深度）、
 *    投资人偏好 10、文字证据 5（只读机构的简介、最近会议记录、投委会机制）。
 *    资料完整度不再加分。
 * 3. 推荐档：分数 ≥ 55，且取硬筛通过者里分数最高的前 5%（最少 5 家）。同分不截断。
 * 4. 同分按机构名排，结果稳定可复现。
 */

import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import type { FaDataService } from "../fa-data/service.js";
import type { FaRow } from "../fa-data/rows.js";

/* ── 默认权重和分档线 ── */

export interface MatchSettings {
  weights: {
    /** 赛道：满分；投过同赛道被投公司取满；只命中偏好赛道按稀有度加权；同一级赛道给相邻分。 */
    track: { max: number; adjacent: number };
    /** 阶段：覆盖或相邻给满分；向下兼容跨两档给 partial；跨三档或向上跨级 0。 */
    stage: { max: number; partial: number; twoAway: number };
    /** 历史对接：按推进深度。 */
    history: { deep: number; roadshow: number; linked: number; hold: number; untouched: number };
    /** 投资人偏好：该机构下联系人偏好命中项目赛道的加分上限。 */
    contact: { max: number };
    /** 文字证据：机构简介、最近会议记录、投委会机制里出现项目赛道关键词。 */
    evidence: { max: number };
  };
  /** 推荐线。 */
  recommendLine: number;
  /** 推荐档占比上限（硬筛通过者里取前多少）。 */
  recommendShare: number;
  /** 推荐档最少几家。 */
  recommendMin: number;
}

export const MATCH_WEIGHTS: MatchSettings["weights"] = {
  track: { max: 40, adjacent: 15 },
  stage: { max: 25, partial: 15, twoAway: 10 },
  history: { deep: 20, roadshow: 15, linked: 8, hold: 15, untouched: 5 },
  contact: { max: 10 },
  evidence: { max: 5 },
};

export const MATCH_TIERS = { recommend: 55 } as const;

export const DEFAULT_MATCH_SETTINGS: MatchSettings = {
  weights: MATCH_WEIGHTS,
  recommendLine: MATCH_TIERS.recommend,
  recommendShare: 0.05,
  recommendMin: 5,
};

/** 赛道稀有度分四档：机构里勾了该赛道的占比越低，说明越专，分数越足。 */
const RARITY_STEPS: ReadonlyArray<readonly [number, number]> = [
  [0.10, 1.0],
  [0.25, 0.7],
  [0.50, 0.4],
  [1.01, 0.2],
];

/** 赛道别名。只收人工整理确认过的写法；没收录的按同名处理，不确定的不硬猜。 */
const TRACK_ALIASES: Readonly<Record<string, string>> = {
  "AI": "人工智能",
  "ai": "人工智能",
  "AI应用": "AI 2C 应用",
  "AI软硬件结合": "AI 硬件",
  "AI infra": "AI Infra",
  "算力硬件": "AI Infra",
  "智能网卡": "AI Infra",
  "机器人": "具身智能",
  "具身智能产业链": "具身智能",
  "AI陪伴机器人": "具身智能",
  "芯片": "半导体",
  "AI芯片": "半导体",
  "半导体设计": "半导体",
  "半导体制造": "半导体",
  "先进封装": "半导体",
  "先进制造": "高端制造",
  "先进制造业": "高端制造",
  "工业科技": "高端制造",
  "工业": "高端制造",
  "智能制造": "制造装备",
  "高端装备": "制造装备",
  "工业自动化": "制造装备",
  "零部件": "其他上游零部件",
  "核心部件（产业自动化相关）": "其他上游零部件",
  "传感设备": "传感器",
  "感知技术": "传感器",
  "生物材料": "新材料",
  "压电材料": "新材料",
  "消费供应链新材料": "新材料",
  "氢能": "新能源",
  "储能": "新能源",
  "固态电池": "新能源",
  "新能源应用": "新能源",
  "新能源终端": "新能源",
  "能源": "新能源",
  "电动化ToB场景": "新能源",
  "医疗": "医疗大健康",
  "医疗健康": "医疗大健康",
  "医工交叉": "医疗大健康",
  "AI制药": "医疗大健康",
  "生物制造": "医疗大健康",
  "合成生物": "医疗大健康",
  "CDMO": "医疗大健康",
  "军工": "航空航天",
  "军事工业": "航空航天",
  "空天技术": "航空航天",
  "汽车产业链": "交通出行",
  "交通": "交通出行",
  "物流交通": "交通出行",
  "消费": "泛消费",
  "新消费": "泛消费",
  "零售&品牌": "泛消费",
  "品牌": "泛消费",
  "电商科技": "泛消费",
  "MCN/网红经济": "泛消费",
  "出海跨境电商": "泛消费",
  "智能小家电": "泛消费",
  "摄像头": "电子产品",
  "磁性器件": "电子产品",
  "智能家居": "家居家具",
  "拉美市场": "出海",
  "硬科技": "前沿科技",
  "科技": "前沿科技",
  "企业服务": "其他",
  "金融科技": "其他",
  "网络通信设备": "其他",
  "工业软件": "其他",
  "物流供应链": "其他",
  "软件": "其他",
  "供应链创新": "其他",
  "物联网": "其他",
  "产业互联网": "其他",
  "TMT": "其他",
  "数据驱动": "其他",
  "自动化驱动": "其他",
  "影视文化": "其他",
  "餐饮零售": "泛消费",
  "美妆个护": "泛消费",
  "食品饮料": "泛消费",
  "医疗服务": "医疗大健康",
};

function asStrings(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => (typeof item === "string" && item.trim() ? [item.trim()] : []));
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed)) return asStrings(parsed);
    } catch {
      return value.trim() ? [value.trim()] : [];
    }
  }
  return [];
}

function overlap(a: readonly string[], b: readonly string[]): string[] {
  const set = new Set(b.map((item) => item.trim()));
  return a.map((item) => item.trim()).filter((item) => item && set.has(item));
}

function aliasOf(track: string): string {
  const trimmed = track.trim();
  return TRACK_ALIASES[trimmed] ?? trimmed;
}

/** 赛道归一：先按别名表换成标准写法，再去重。 */
function normalizeTracks(tracks: readonly string[]): string[] {
  return [...new Set(tracks.map(aliasOf).filter(Boolean))];
}

export type MatchTier = "recommend" | "review" | "excluded";

export interface MatchContact {
  id: string;
  name: string;
  title: string;
  /** 为什么这位联系人值得先找。 */
  why: string;
}

export interface MatchCandidate {
  firmId: string;
  firmName: string;
  score: number;
  tier: MatchTier;
  /** 逐项得分：每项写明依据。 */
  breakdown: Array<{ factor: string; points: number; basis: string }>;
  /** 硬筛出局的理由（只有 excluded 有）。 */
  reasons: string[];
  /** 本项目的跟进状态和最近反馈。 */
  followStatus: string | null;
  lastFeedback: string | null;
  /** 最匹配的 1–2 位联系人。 */
  contacts: MatchContact[];
  /** 投过的公司（最多 6 家）。 */
  portfolio: string[];
  /** 资料缺什么。只提示，不影响分数和分档。 */
  gaps: string[];
  /** 被上限压住：阶段没填，或者没有投资记录也没有本项目对接记录。这类最高只到待核。 */
  capped: boolean;
}

export interface MatchResult {
  project: { dealId: string; title: string; round: string; tracks: string[] };
  counts: { recommend: number; review: number; excluded: number; total: number };
  /** 赛道认知来源：调用方给的、按项目赛道从投资记录里找的、没有。 */
  comparableSource: "input" | "portfolio" | "none";
  /** 出局按理由归类计数。出局者不逐家列出。 */
  excludedSummary: Array<{ reason: string; count: number }>;
  candidates: MatchCandidate[];
  notes: string[];
}

export interface MatchDeps {
  db: GatewayDatabase;
  service: FaDataService;
}

interface FirmRow {
  id: string;
  orgName: string;
  tracks: string[];
  stages: string[];
  description: string;
  meetingNotes: string;
  icMechanism: string;
}

interface ContactRow {
  id: string;
  name: string;
  title: string;
  tracks: string[];
  stages: string[];
}

interface TracklogRow {
  followStatus: string;
  feedback: string;
}

interface InvestmentRow {
  company: string;
  /** self = 这场融资就是本项目；portfolio = 机构投过的其他公司。 */
  relation: "self" | "portfolio";
  /** 这场融资所属的赛道（投资事件的赛道）。 */
  tracks: string[];
}

const CLOSED_FOLLOW = new Set(["Pass", "Hold"]);

/** 反馈原话里的重启信号：出现这些词的机构即使停在 Pass/Hold 也放回名单。 */
const REOPEN_SIGNALS = ["可以", "再聊", "重新", "下次", "有机会", "再看", "保持联系", "等数据", "条件"];

/** 历史对接按推进深度给分。状态只表示清单到了哪一步，不代表接触深度，所以按期归类而不是按“已推荐就高分”。 */
const FOLLOW_DEPTH: Readonly<Record<string, keyof MatchSettings["weights"]["history"]>> = {
  已交割: "deep",
  三方尽调中: "deep",
  持续跟进中: "deep",
  已路演: "deep",
  已推荐: "deep",
  待路演: "roadshow",
  待推荐: "linked",
  Hold: "hold",
  Pass: "hold",
};

function rarityFactor(ratio: number): number {
  for (const [limit, factor] of RARITY_STEPS) if (ratio <= limit) return factor;
  return 0.2;
}

export function matchProject(deps: MatchDeps, deal: FaRow, input: MatchInput = {}): MatchResult {
  const settings = input.settings ?? DEFAULT_MATCH_SETTINGS;
  const weights = settings.weights;
  const dealId = String(deal.id);
  const round = input.round?.trim() || String(deal.funding_round ?? "").trim();
  const projectTracks = normalizeTracks(input.tracks && input.tracks.length > 0 ? input.tracks : asStrings(deal.track));

  const firms = new Map<string, FirmRow>();
  for (const row of deps.service.list("investment_firms", { pageSize: 2000 }).items) {
    firms.set(String(row.id), {
      id: String(row.id),
      orgName: String(row.org_name ?? ""),
      tracks: normalizeTracks(asStrings(row.preferred_tracks)),
      stages: asStrings(row.investment_stages),
      description: String(row.org_description ?? ""),
      meetingNotes: String(row.latest_meeting_notes ?? ""),
      icMechanism: String(row.ic_mechanism ?? ""),
    });
  }

  // 赛道稀有度：勾了该赛道的机构数 ÷ 机构总数。只在本次读进来的机构里算，和分数同一口径。
  const trackCounts = new Map<string, number>();
  for (const firm of firms.values()) {
    for (const track of firm.tracks) trackCounts.set(track, (trackCounts.get(track) ?? 0) + 1);
  }
  const totalFirms = Math.max(1, firms.size);
  const rarityOf = (track: string): number => rarityFactor((trackCounts.get(track) ?? 0) / totalFirms);

  const contactsByFirm = new Map<string, ContactRow[]>();
  for (const row of deps.service.list("investor_contacts", { pageSize: 2000 }).items) {
    const firmId = typeof row.firm_id === "string" && row.firm_id ? row.firm_id : null;
    if (!firmId || !firms.has(firmId)) continue;
    const list = contactsByFirm.get(firmId) ?? [];
    list.push({
      id: String(row.id),
      name: String(row.name ?? ""),
      title: String(row.title ?? ""),
      tracks: normalizeTracks(asStrings(row.preferred_tracks)),
      stages: asStrings(row.investment_stages),
    });
    contactsByFirm.set(firmId, list);
  }

  const tracklogByFirm = new Map<string, TracklogRow>();
  for (const row of deps.service.list("deal_tracklog", { deal_id: dealId, pageSize: 2000 }).items) {
    const firmId = typeof row.firm_id === "string" ? row.firm_id : "";
    if (!firmId) continue;
    tracklogByFirm.set(firmId, {
      followStatus: String(row.follow_status ?? ""),
      feedback: String(row.investor_feedback ?? "").trim(),
    });
  }

  const investmentsByFirm = new Map<string, InvestmentRow[]>();
  for (const row of deps.service.list("investment_events", { pageSize: 2000 }).items) {
    const eventName = String(row.short_name ?? "");
    const eventTracks = normalizeTracks([String(row.primary_track ?? ""), String(row.secondary_track ?? "")]);
    const relation: InvestmentRow["relation"] = row.deal_id === dealId ? "self" : "portfolio";
    for (const eventRound of deps.service.list("investment_event_rounds", { event_id: String(row.id), pageSize: 500 }).items) {
      for (const firmId of asStrings(eventRound.firm_ids)) {
        if (!firmId) continue;
        const list = investmentsByFirm.get(firmId) ?? [];
        list.push({ company: eventName, relation, tracks: eventTracks });
        investmentsByFirm.set(firmId, list);
      }
    }
  }

  // 可比公司：调用方给了就用；没给就按项目赛道从投资记录里找同赛道被投公司。
  let comparableSet = new Set((input.comparables ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean));
  let comparableSource: MatchResult["comparableSource"] = comparableSet.size > 0 ? "input" : "none";
  if (comparableSet.size === 0 && projectTracks.length > 0) {
    const derived = new Set<string>();
    for (const list of investmentsByFirm.values()) {
      for (const item of list) {
        if (item.relation === "portfolio" && overlap(projectTracks, item.tracks).length > 0) derived.add(item.company.toLowerCase());
      }
    }
    if (derived.size > 0) {
      comparableSet = derived;
      comparableSource = "portfolio";
    }
  }

  const roundBand = stageBandOf(round);
  const scored: MatchCandidate[] = [];
  const excluded: MatchCandidate[] = [];
  let firmsWithoutPortfolio = 0;

  for (const firm of firms.values()) {
    const contacts = contactsByFirm.get(firm.id) ?? [];
    const tracklog = tracklogByFirm.get(firm.id) ?? null;
    const investments = investmentsByFirm.get(firm.id) ?? [];
    const portfolio = [...new Set(investments.map((inv) => inv.company))].filter(Boolean);
    const reasons: string[] = [];
    const gaps: string[] = [];

    if (!firm.orgName) gaps.push("机构没有名称");
    if (firm.tracks.length === 0 && contacts.every((c) => c.tracks.length === 0)) gaps.push("没填偏好赛道");
    if (firm.stages.length === 0 && contacts.every((c) => c.stages.length === 0)) gaps.push("没填偏好阶段");
    if (contacts.length === 0) gaps.push("没有联系人");
    if (portfolio.length === 0) {
      gaps.push("没有投资记录");
      firmsWithoutPortfolio += 1;
    }
    if (!firm.description && !firm.meetingNotes && !firm.icMechanism) gaps.push("机构资料没写文字介绍");

    // ── 硬筛 ──
    if (investments.some((inv) => inv.relation === "self")) {
      reasons.push("已是本项目股东");
    }
    if (tracklog && CLOSED_FOLLOW.has(tracklog.followStatus)
      && !REOPEN_SIGNALS.some((signal) => tracklog.feedback.includes(signal))) {
      reasons.push(tracklog.followStatus === "Pass" ? "已 Pass 且无重启信号" : "已暂停且无重启信号");
    }
    const firmStages = [...new Set([...firm.stages, ...contacts.flatMap((c) => c.stages)])]
      .map((stage) => stageBandOf(stage) ?? stage);

    // ── 适配分 ──
    const breakdown: MatchCandidate["breakdown"] = [];
    let score = 0;

    // 赛道 40：投过同赛道被投公司取满；否则只命中偏好赛道，按项目赛道的稀有度加权；无命中但同一级赛道给相邻分。
    const comparableHits = portfolio.filter((company) => comparableSet.has(company.toLowerCase()));
    const trackHits = overlap(projectTracks, firm.tracks);
    if (comparableHits.length > 0) {
      score += weights.track.max;
      breakdown.push({ factor: "赛道", points: weights.track.max, basis: `投过同赛道公司 ${comparableHits.slice(0, 3).join("、")}` });
    } else if (trackHits.length > 0) {
      const rarest = Math.max(...trackHits.map(rarityOf));
      const points = Math.round(weights.track.max * rarest);
      score += points;
      breakdown.push({ factor: "赛道", points, basis: `偏好${trackHits.slice(0, 3).join("、")}（按稀有度计）` });
    } else if (projectTracks.length > 0) {
      const nearby = adjacentTracksOf(firm.tracks, projectTracks);
      if (nearby.length > 0) {
        const rarest = Math.max(...nearby.map(rarityOf));
        const points = Math.round(weights.track.adjacent * rarest);
        score += points;
        breakdown.push({ factor: "赛道", points, basis: `同一级赛道：${nearby.slice(0, 3).join("、")}` });
      }
    }

    // 阶段 25：按错配方向。向下兼容（机构偏好比项目晚）相隔 0/1 档满分、2 档部分分、3 档 0；
    // 向上跨级（偏好比项目早）0 分；阶段没填 0 分，并且最高只到待核。
    const stage = stagePointsOf(firmStages, roundBand, weights.stage);
    if (stage) {
      score += stage.points;
      if (stage.points > 0) breakdown.push({ factor: "阶段", points: stage.points, basis: stage.basis });
      else breakdown.push({ factor: "阶段", points: 0, basis: stage.basis });
    }

    // 历史对接 20：按推进深度。已推荐、已路演、持续跟进、三方尽调、已交割都算推进到了深处。
    if (tracklog) {
      const depth = FOLLOW_DEPTH[tracklog.followStatus];
      const points = depth ? weights.history[depth] : weights.history.untouched;
      score += points;
      breakdown.push({ factor: "历史对接", points, basis: tracklog.followStatus });
    } else {
      score += weights.history.untouched;
      breakdown.push({ factor: "历史对接", points: weights.history.untouched, basis: "从未接触" });
    }

    // 投资人偏好 10：该机构下的联系人偏好命中项目赛道。附上最匹配的 1–2 位。
    const ranked = rankContacts(contacts, projectTracks, roundBand, rarityOf);
    const matchedContacts = ranked.filter((c) => c.hit);
    if (matchedContacts.length > 0) {
      // 同样按稀有度：联系人勾了人人都在的赛道，不算他的偏好特色。
      const rarest = Math.max(...matchedContacts.flatMap((c) => c.hits.map(rarityOf)));
      const points = Math.round(weights.contact.max * rarest);
      score += points;
      breakdown.push({ factor: "投资人偏好", points, basis: `${String(matchedContacts.length)} 位联系人偏好命中：${matchedContacts.slice(0, 2).map((c) => c.contact.name).join("、")}` });
    }

    // 文字证据 5：只看机构级三个字段里有没有项目赛道的关键词。
    const evidence = evidenceOf(firm, projectTracks, new Set(trackCounts.keys()));
    if (evidence) {
      score += weights.evidence.max;
      breakdown.push({ factor: "文字证据", points: weights.evidence.max, basis: `机构资料提到${evidence}` });
    }

    score = Math.min(100, score);
    // 上限：没有投资记录也没有本项目对接记录、或阶段没填的，最高只到待核。分数照常算，只压档位。
    const noStage = firmStages.length === 0;
    const noCaseAndNoTouch = portfolio.length === 0 && !tracklog;
    const capped = noStage || noCaseAndNoTouch;
    if (capped) {
      // 分数够也进不了推荐；原因写进依据，免得人以为算法漏了。
      if (noCaseAndNoTouch) breakdown.push({ factor: "缺案例", points: 0, basis: "没有投资记录、也没对接过，最高到待核" });
      if (noStage) breakdown.push({ factor: "缺阶段", points: 0, basis: "没填偏好阶段，最高到待核" });
    }
    const candidate: MatchCandidate = {
      firmId: firm.id,
      firmName: firm.orgName,
      score,
      tier: "review",
      breakdown,
      reasons,
      followStatus: tracklog?.followStatus ?? null,
      lastFeedback: tracklog?.feedback || null,
      contacts: ranked.slice(0, 2).map((c) => ({ id: c.contact.id, name: c.contact.name, title: c.contact.title, why: c.why })),
      portfolio: portfolio.slice(0, 6),
      gaps,
      capped,
    };
    if (reasons.length > 0) {
      candidate.tier = "excluded";
      excluded.push(candidate);
    } else {
      scored.push(candidate);
    }
  }

  // 推荐档：在「有资格进推荐」的机构里（过推荐线、没有被上限压住）取分数最高的前 5%，最少 5 家。
  // 基数不算被压住的机构：否则它们会把切分线抬高，挤掉本来有案例、有对接的机构。
  scored.sort((a, b) => b.score - a.score || a.firmName.localeCompare(b.firmName));
  const eligible = scored.filter((candidate) => !candidate.capped && candidate.score >= settings.recommendLine);
  const floor = Math.min(settings.recommendMin, eligible.length);
  const byShare = Math.max(floor, Math.ceil(eligible.length * settings.recommendShare));
  const cutScore = byShare > 0 && eligible.length >= byShare ? eligible[byShare - 1]!.score : Number.NEGATIVE_INFINITY;
  for (const candidate of scored) {
    const overLine = !candidate.capped && candidate.score >= settings.recommendLine && candidate.score >= cutScore;
    candidate.tier = overLine ? "recommend" : "review";
  }
  excluded.sort((a, b) => b.score - a.score || a.firmName.localeCompare(b.firmName));

  const reasonCounts = new Map<string, number>();
  for (const candidate of excluded) {
    const reason = candidate.reasons[0] ?? "其他";
    reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
  }

  const notes: string[] = [];
  if (comparableSource === "portfolio") {
    notes.push(`没给可比公司：按项目赛道「${projectTracks.slice(0, 2).join("、")}」从投资记录里找到 ${String(comparableSet.size)} 家同赛道被投公司当认知依据。`);
  }
  if (!round) notes.push("项目没有写轮次，阶段分未计入。");
  else if (!roundBand) notes.push(`轮次「${round}」不在标准阶段表里，阶段分未计入。`);
  if (firmsWithoutPortfolio > 0) notes.push(`${String(firmsWithoutPortfolio)} 家机构在库里没有投资记录，赛道分只按偏好标签算。`);
  if (firms.size === 0) notes.push("机构库是空的，先把机构的赛道、阶段、联系人补进来。");

  return {
    project: { dealId, title: String(deal.short_name ?? ""), round, tracks: projectTracks },
    counts: {
      recommend: scored.filter((c) => c.tier === "recommend").length,
      review: scored.filter((c) => c.tier === "review").length,
      excluded: excluded.length,
      total: firms.size,
    },
    comparableSource,
    excludedSummary: [...reasonCounts.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    candidates: [...scored, ...excluded],
    notes,
  };
}

export interface MatchInput {
  round?: string | undefined;
  tracks?: string[] | undefined;
  /** 可比公司名：投资记录里投过这些公司 = 有认知。不给时按项目赛道自动找。 */
  comparables?: string[] | undefined;
  settings?: MatchSettings | undefined;
}

/** 阶段档。和机构、投资人的偏好阶段选项同名，按由早到晚排。 */
export const STAGE_BANDS = ["早期", "成长期", "中后期", "并购"] as const;

const ROUND_BAND: Readonly<Record<string, (typeof STAGE_BANDS)[number]>> = {
  种子轮: "早期", 天使轮: "早期", "天使+轮": "早期", "天使++轮": "早期", "Pre-A轮": "早期",
  A轮: "成长期", "A+轮": "成长期",
  B轮: "中后期", "B+轮": "中后期", C轮: "中后期", "C+轮": "中后期", D轮: "中后期", E轮: "中后期",
  "Pre-IPO轮": "并购", 并购轮: "并购",
};

/** 偏好阶段写法的归一：资料里有「后期」「中期」这类说法，和选项表里的「中后期」是同一档。 */
const STAGE_ALIASES: Readonly<Record<string, (typeof STAGE_BANDS)[number]>> = {
  前期: "早期",
  中期: "中后期",
  后期: "中后期",
};

export function stageBandOf(round: string): (typeof STAGE_BANDS)[number] | null {
  const trimmed = round.trim();
  if ((STAGE_BANDS as readonly string[]).includes(trimmed)) return trimmed as (typeof STAGE_BANDS)[number];
  return ROUND_BAND[trimmed] ?? STAGE_ALIASES[trimmed] ?? null;
}

/** 两个档的先后差。只用于“阶段完全不重合”这一步判断前后。 */
function bandIndex(band: string): number {
  const index = (STAGE_BANDS as readonly string[]).indexOf(band);
  return index < 0 ? -1 : index;
}

function rankContacts(
  contacts: readonly ContactRow[],
  projectTracks: readonly string[],
  roundBand: string | null,
  rarityOf: (track: string) => number,
): Array<{ contact: ContactRow; hit: boolean; why: string; hits: string[] }> {
  return contacts
    .filter((contact) => contact.name)
    .map((contact) => {
      const trackHits = overlap(projectTracks, contact.tracks);
      const stageHit = roundBand !== null && contact.stages.includes(roundBand);
      const hit = trackHits.length > 0;
      const whyParts: string[] = [];
      if (trackHits.length > 0) whyParts.push(`偏好${trackHits.slice(0, 2).join("、")}`);
      if (stageHit) whyParts.push(`偏好${roundBand}`);
      const why = whyParts.length > 0 ? whyParts.join("，") : "该机构的联系人";
      return { contact, hit, why, trackHits, rank: (hit ? 2 : 0) + (stageHit ? 1 : 0) + Math.max(0, ...trackHits.map(rarityOf)) };
    })
    .sort((a, b) => b.rank - a.rank || a.contact.name.localeCompare(b.contact.name))
    .map(({ contact, hit, why, trackHits }) => ({ contact, hit, why, hits: trackHits }));
}

/** 同一级赛道：机构偏好里的哪个赛道（归一后）与项目赛道共享一个上级。返回共享的那几个赛道名。 */
function adjacentTracksOf(firmTracks: readonly string[], projectTracks: readonly string[]): string[] {
  const parents = (track: string): readonly string[] => TRACK_PARENTS[track] ?? [];
  const hits: string[] = [];
  for (const firmTrack of firmTracks) {
    const firmParents = parents(firmTrack);
    if (firmParents.length === 0) continue;
    if (projectTracks.some((projectTrack) => parents(projectTrack).some((parent) => firmParents.includes(parent)))) hits.push(firmTrack);
  }
  return hits;
}

/**
 * 赛道到一级赛道的对照（取本机赛道分类表的一级名字）。只收已知写法；
 * 没收录的赛道不做相邻判断，避免误配。
 */
const TRACK_PARENTS: Readonly<Record<string, readonly string[]>> = {
  人工智能: ["人工智能"],
  前沿科技: ["前沿科技"],
  高端制造: ["高端制造"],
  医疗大健康: ["医疗大健康"],
  泛消费: ["泛消费"],
  航空航天: ["航空航天"],
  其他: ["其他"],
  "AI 2C 应用": ["人工智能"],
  "AI 硬件": ["人工智能"],
  "AI Infra": ["人工智能"],
  具身智能: ["人工智能"],
  半导体: ["前沿科技", "高端制造"],
  制造装备: ["高端制造"],
  其他上游零部件: ["高端制造"],
  传感器: ["高端制造", "前沿科技"],
  新材料: ["前沿科技", "高端制造"],
  新能源: ["前沿科技"],
  电子产品: ["高端制造"],
  家居家具: ["泛消费"],
  出海: ["泛消费"],
  交通出行: ["泛消费"],
};

/**
 * 阶段分（4.1.1）：向下兼容（机构偏好比项目晚）相隔 0/1 档满分、2 档部分分、3 档 0；
 * 向上跨级（偏好比项目早）0 分；阶段没填不给分（由调用方压到待核）。
 * 机构填了好几个档时取最好的一个。
 */
function stagePointsOf(
  stages: readonly string[],
  roundBand: string | null,
  weights: MatchSettings["weights"]["stage"],
): { points: number; basis: string } | null {
  if (!roundBand || stages.length === 0) return null;
  const target = bandIndex(roundBand);
  if (target < 0) return null;
  let best: { points: number; basis: string } = { points: 0, basis: `偏好阶段比${roundBand}早，投不起这一轮` };
  for (const stage of stages) {
    const index = bandIndex(stage);
    if (index < 0) continue;
    const gap = index - target;
    if (gap < 0) continue; // 向上跨级：不扣也不加
    if (gap === 0) return { points: weights.max, basis: `偏好${stage}，覆盖${roundBand}` };
    if (gap === 1) best = { points: weights.partial, basis: `偏好的${stage}比${roundBand}晚一档，相邻半轮记部分分` };
    if (gap === 2) best = { points: weights.twoAway, basis: `偏好的${stage}比${roundBand}晚两档，扣 15 分` };
    // 晚三档以上仍留在名单里，阶段分 0。
  }
  return best;
}

/** 文字证据：机构的简介、最近会议记录、投委会机制里出现项目赛道名或其一级赛道名。 */
function evidenceOf(firm: FirmRow, projectTracks: readonly string[], knownTracks: ReadonlySet<string>): string | null {
  const text = `${firm.description}\n${firm.meetingNotes}\n${firm.icMechanism}`;
  if (!text.trim()) return null;
  const terms = new Set<string>();
  for (const track of projectTracks) {
    terms.add(track);
    for (const parent of TRACK_PARENTS[track] ?? []) terms.add(parent);
  }
  // 只在赛道词典里的词才算，避免“智能”“制造”这类泛词误命中。
  for (const term of terms) {
    if (term.length < 2) continue;
    if (!knownTracks.has(term) && !projectTracks.includes(term)) continue;
    if (text.includes(term)) return term;
  }
  return null;
}