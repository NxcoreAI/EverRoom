/**
 * 项目与投资人的批量匹配（只读计算，不落库；落库和缓存由调用方决定）。
 *
 * 为什么需要：团队的投资人资料在镜像表里（733 家机构、505 位投资人、1400 多条对接记录）。
 * Agent 以前只能逐页列表、逐家查投资事件，一个问题跑几百次调用。这里一次算完，
 * 结果按分档给出，每档带依据。
 *
 * 和 fa-archive/matching.ts 的区别：那边按「机构房间」（rooms.kind=机构）筛，服务的是
 * 调试页；本机真实数据里没有机构房间，机构信息在镜像表里。所以这里按镜像表算。
 *
 * 算法口径（与用户讨论后定；调权重只改 MATCH_WEIGHTS 或调用时传 settings）：
 * 1. 硬筛只看已经确定的事：已经是本项目股东（库里记着它投过这场融资）；
 *    对接记录停在 Pass/Hold，且反馈原话里没有「可以」「再聊」「重新看」这类重启信号。
 *    其余一律不排除——团队资料大量缺字段，缺字段不能当出局理由，只记成资料缺口。
 * 2. 适配分 100 分：赛道 30、阶段 25、直接认识 20、跟进状态 15、资料完整度 10。
 * 3. 分档：已对接（本项目有对接记录）→ 推荐（分 ≥ 推荐线）→ 待核（其余）→ 出局（硬筛）。
 */

import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import type { FaDataService } from "../fa-data/service.js";
import type { FaRow } from "../fa-data/rows.js";

/* ── 默认权重和分档线 ── */

export interface MatchSettings {
  weights: {
    /** 投过可比公司的数量，每家几分，最多多少。 */
    track: { comparableEach: number; comparableMax: number; trackEach: number; trackMax: number };
    /** 投资人偏好的阶段与项目轮次吻合。 */
    stage: { fit: number; partial: number };
    /** 对接过的联系人能直接找到人：有几位、最多多少。 */
    access: { each: number; max: number };
    /** 跟进状态：正在推荐、持续跟进、没接触过。 */
    status: { active: number; following: number; untouched: number };
    /** 机构资料完整度：有赛道、有阶段、有联系人各占一份，满分。 */
    completeness: { max: number };
  };
  /** 推荐线：没对接过的机构分数到这里进「推荐」，否则进「待核」。 */
  recommendLine: number;
}

export const MATCH_WEIGHTS: MatchSettings["weights"] = {
  track: { comparableEach: 15, comparableMax: 30, trackEach: 5, trackMax: 20 },
  stage: { fit: 25, partial: 12 },
  access: { each: 10, max: 20 },
  status: { active: 15, following: 10, untouched: 5 },
  completeness: { max: 10 },
};

export const MATCH_TIERS = { recommend: 55 } as const;

export const DEFAULT_MATCH_SETTINGS: MatchSettings = { weights: MATCH_WEIGHTS, recommendLine: MATCH_TIERS.recommend };

const EARLY_STAGE = ["种子轮", "天使轮", "天使+轮", "天使++轮", "Pre-A轮"];
const GROWTH_STAGE = ["A轮", "A+轮", "B轮", "B+轮", "C轮", "C+轮", "D轮", "E轮"];
const LATE_STAGE = ["Pre-IPO轮", "并购轮"];

const ACTIVE_FOLLOW = new Set(["待推荐", "已推荐", "待路演"]);
const FOLLOWING = new Set(["持续跟进中", "已路演", "三方尽调中", "已交割"]);
const CLOSED_FOLLOW = new Set(["Pass", "Hold"]);

/** 反馈原话里的重启信号：出现这些词的机构即使停在 Pass/Hold 也放回名单。 */
const REOPEN_SIGNALS = ["可以", "再聊", "重新", "下次", "有机会", "再看", "保持联系", "等数据", "条件"];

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

function stageBucketOf(round: string): string | null {
  if (EARLY_STAGE.includes(round)) return "早期";
  if (GROWTH_STAGE.includes(round)) return "成长期";
  if (LATE_STAGE.includes(round)) return "后段";
  return null;
}

/** 阶段吻合：机构或投资人填的偏好阶段与项目轮次属于同一档。 */
function stagePoints(round: string, stages: readonly string[], weights: MatchSettings["weights"]["stage"]): { points: number; basis: string } | null {
  const bucket = stageBucketOf(round);
  if (!bucket) return null;
  if (stages.length === 0) return { points: weights.partial, basis: "机构和投资人没填阶段（资料缺）" };
  if (stages.includes(bucket)) return { points: weights.fit, basis: `偏好${bucket}，与${round}吻合` };
  return null;
}

export interface MatchInput {
  round?: string | undefined;
  tracks?: string[] | undefined;
  /** 可比公司名：投资记录里投过这些公司 = 有认知。不给时按项目赛道自动找。 */
  comparables?: string[] | undefined;
  settings?: MatchSettings | undefined;
}

export interface MatchCandidate {
  firmId: string;
  firmName: string;
  score: number;
  tier: "engaged" | "recommend" | "review" | "excluded";
  /** 逐项得分：每项写明依据。 */
  breakdown: Array<{ factor: string; points: number; basis: string }>;
  /** 硬筛出局的理由（只有 excluded 有）。 */
  reasons: string[];
  /** 本次对接的状态和最近反馈。 */
  followStatus: string | null;
  lastFeedback: string | null;
  /** 能直接找到的人。 */
  contacts: Array<{ id: string; name: string; title: string }>;
  /** 投过的公司（最多 6 家）。 */
  portfolio: string[];
  /** 资料缺什么。 */
  gaps: string[];
}

export interface MatchResult {
  project: { dealId: string; title: string; round: string; tracks: string[] };
  /** 汇总数字：各档几家。 */
  counts: {
    /** 真正接触过的（跟进状态不是 待推荐）。 */
    engaged: number;
    /** 名单里只是列着的（跟进状态是 待推荐），还没接触。 */
    linkedOnly: number;
    recommend: number;
    review: number;
    excluded: number;
    total: number;
  };
  /** 赛道认知来源：调用方给的、按项目赛道从投资记录里找的、没有。 */
  comparableSource: "input" | "portfolio" | "none";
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

/**
 * 一次算完。三张镜像表各读一次，然后在内存里对每一家算分，不做逐家查询。
 */
export function matchProject(deps: MatchDeps, deal: FaRow, input: MatchInput = {}): MatchResult {
  const settings = input.settings ?? DEFAULT_MATCH_SETTINGS;
  const weights = settings.weights;
  const dealId = String(deal.id);
  const round = input.round?.trim() || String(deal.funding_round ?? "").trim();
  const tracks = (input.tracks && input.tracks.length > 0 ? input.tracks : asStrings(deal.track))
    .map((t) => t.trim()).filter(Boolean);

  const firms = new Map<string, FirmRow>();
  for (const row of deps.service.list("investment_firms", { pageSize: 2000 }).items) {
    firms.set(String(row.id), {
      id: String(row.id),
      orgName: String(row.org_name ?? ""),
      tracks: asStrings(row.preferred_tracks),
      stages: asStrings(row.investment_stages),
    });
  }

  const contactsByFirm = new Map<string, ContactRow[]>();
  for (const row of deps.service.list("investor_contacts", { pageSize: 2000 }).items) {
    const firmId = typeof row.firm_id === "string" && row.firm_id ? row.firm_id : null;
    if (!firmId || !firms.has(firmId)) continue;
    const list = contactsByFirm.get(firmId) ?? [];
    list.push({
      id: String(row.id),
      name: String(row.name ?? ""),
      title: String(row.title ?? ""),
      tracks: asStrings(row.preferred_tracks),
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
    const eventTracks = [row.primary_track, row.secondary_track].map((t) => String(t ?? "").trim()).filter(Boolean);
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
  if (comparableSet.size === 0 && tracks.length > 0) {
    const derived = new Set<string>();
    for (const list of investmentsByFirm.values()) {
      for (const item of list) {
        if (item.relation === "portfolio" && overlap(tracks, item.tracks).length > 0) derived.add(item.company.toLowerCase());
      }
    }
    if (derived.size > 0) {
      comparableSet = derived;
      comparableSource = "portfolio";
    }
  }

  const candidates: MatchCandidate[] = [];
  let firmsWithoutPortfolio = 0;

  for (const firm of firms.values()) {
    const contacts = contactsByFirm.get(firm.id) ?? [];
    const tracklog = tracklogByFirm.get(firm.id) ?? null;
    const investments = investmentsByFirm.get(firm.id) ?? [];
    const portfolio = [...new Set(investments.map((inv) => inv.company))].filter(Boolean);
    const comparableHits = portfolio.filter((company) => comparableSet.has(company.toLowerCase()));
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

    // ── 硬筛 ──
    if (investments.some((inv) => inv.relation === "self")) {
      reasons.push("已是本项目股东（库里记着它投过这场融资），不走新介绍");
    }
    if (tracklog && CLOSED_FOLLOW.has(tracklog.followStatus)
      && !REOPEN_SIGNALS.some((signal) => tracklog.feedback.includes(signal))) {
      reasons.push(tracklog.followStatus === "Pass" ? "已 Pass，反馈里没有重启信号" : "已暂停，反馈里没有重启信号");
    }

    // ── 适配分 ──
    const breakdown: MatchCandidate["breakdown"] = [];
    let score = 0;

    const contactTracks = contacts.flatMap((c) => c.tracks);
    const trackHits = [...new Set([...overlap(tracks, firm.tracks), ...overlap(tracks, contactTracks)])];
    if (comparableHits.length > 0) {
      const points = Math.min(weights.track.comparableMax, comparableHits.length * weights.track.comparableEach);
      score += points;
      breakdown.push({ factor: "赛道认知", points, basis: `投过${comparableHits.slice(0, 3).map((c) => investments.find((inv) => inv.company === c)?.company ?? c).join("、")}${comparableHits.length > 3 ? " 等" : ""}` });
    } else if (trackHits.length > 0) {
      const points = Math.min(weights.track.trackMax, trackHits.length * weights.track.trackEach);
      score += points;
      breakdown.push({ factor: "偏好赛道", points, basis: `偏好${trackHits.slice(0, 3).join("、")}` });
    }

    const contactStages = contacts.flatMap((c) => c.stages);
    const stages = [...new Set([...firm.stages, ...contactStages])];
    const stage = stagePoints(round, stages, weights.stage);
    if (stage) {
      score += stage.points;
      breakdown.push({ factor: "阶段吻合", points: stage.points, basis: stage.basis });
    }

    const reachable = contacts.filter((c) => c.name);
    if (reachable.length > 0) {
      const points = Math.min(weights.access.max, reachable.length * weights.access.each);
      score += points;
      breakdown.push({ factor: "直接认识", points, basis: `${String(reachable.length)} 位联系人：${reachable.slice(0, 3).map((c) => c.name).join("、")}` });
    }

    if (tracklog) {
      const points = ACTIVE_FOLLOW.has(tracklog.followStatus)
        ? weights.status.active
        : FOLLOWING.has(tracklog.followStatus) ? weights.status.following : 0;
      if (points > 0) {
        score += points;
        breakdown.push({ factor: "跟进状态", points, basis: tracklog.followStatus });
      }
    } else {
      score += weights.status.untouched;
      breakdown.push({ factor: "没接触过", points: weights.status.untouched, basis: "本项目还没有对接记录" });
    }

    const completenessHits = [firm.tracks.length > 0, firm.stages.length > 0, contacts.length > 0].filter(Boolean).length;
    const completePoints = Math.round((completenessHits / 3) * weights.completeness.max);
    if (completePoints > 0) {
      score += completePoints;
      breakdown.push({ factor: "资料完整", points: completePoints, basis: `${String(completenessHits)}/3 项齐全` });
    }

    score = Math.min(100, score);
    // 分档：硬筛出局优先；真正接触过（不是只列进名单）的进「已对接」；其余按分数分推荐/待核。
    const linkedOnly = tracklog?.followStatus === "待推荐";
    const tier: MatchCandidate["tier"] = reasons.length > 0
      ? "excluded"
      : tracklog && !linkedOnly ? "engaged"
        : score >= settings.recommendLine ? "recommend" : "review";

    candidates.push({
      firmId: firm.id,
      firmName: firm.orgName,
      score,
      tier,
      breakdown,
      reasons,
      followStatus: tracklog?.followStatus ?? null,
      lastFeedback: tracklog?.feedback || null,
      contacts: reachable.map((c) => ({ id: c.id, name: c.name, title: c.title })),
      portfolio: portfolio.slice(0, 6),
      gaps,
    });
  }

  candidates.sort((a, b) => tierWeight(b.tier) - tierWeight(a.tier) || b.score - a.score || a.firmName.localeCompare(b.firmName));

  const counts = {
    engaged: candidates.filter((c) => c.tier === "engaged").length,
    linkedOnly: candidates.filter((c) => c.followStatus === "待推荐" && c.tier !== "excluded").length,
    recommend: candidates.filter((c) => c.tier === "recommend").length,
    review: candidates.filter((c) => c.tier === "review").length,
    excluded: candidates.filter((c) => c.tier === "excluded").length,
    total: candidates.length,
  };

  const notes: string[] = [];
  if (comparableSource === "portfolio") {
    notes.push(`没给可比公司：按项目赛道「${tracks.slice(0, 2).join("、")}」从投资记录里找到 ${String(comparableSet.size)} 家同赛道被投公司当认知依据。`);
  }
  if (!round) notes.push("项目没有写轮次，阶段分未计入。");
  else if (!stageBucketOf(round)) notes.push(`轮次「${round}」不在标准阶段表里，阶段分未计入。`);
  if (firmsWithoutPortfolio > 0) notes.push(`${String(firmsWithoutPortfolio)} 家机构在库里没有投资记录，赛道分按偏好标签算，可能偏低。`);
  if (firms.size === 0) notes.push("机构库是空的，先把机构的赛道、阶段、联系人补进来。");

  return {
    project: { dealId, title: String(deal.short_name ?? ""), round, tracks },
    counts,
    comparableSource,
    candidates,
    notes,
  };
}

function tierWeight(tier: MatchCandidate["tier"]): number {
  return tier === "engaged" ? 3 : tier === "recommend" ? 2 : tier === "review" ? 1 : 0;
}