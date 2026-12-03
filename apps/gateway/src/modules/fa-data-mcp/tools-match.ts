/**
 * 投资人匹配：围绕一个项目，用团队累积的机构、投资人、投资记录和对接记录算一份一对多名单。
 *
 * 一个工具做三件事：算（或读缓存）、按档筛选查看、改权重后重算。
 * 结果存在 fa_ext_deal_matches，一个项目一行，带资料指纹：资料或权重变了才重算。
 */
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { matchProject, MATCH_TIERS, MATCH_WEIGHTS, type MatchCandidate, type MatchResult, type MatchSettings } from "../fa-data/project-match.js";
import type { FaRow } from "../fa-data/rows.js";
import { failure, type FaMcpResult } from "./result.js";
import { scopeOf } from "./scope.js";
import { faDbOf, resolveDealId, type FaDataMcpDeps } from "./shared.js";
import { defineTool, enumeration, flag, integer, list, object, text } from "./tool.js";

const TIER_LABELS: Readonly<Record<MatchCandidate["tier"], string>> = {
  engaged: "已接触",
  recommend: "推荐",
  review: "待核",
  excluded: "出局",
};

const TIER_TITLES: ReadonlyArray<[MatchCandidate["tier"], string]> = [
  ["engaged", "已接触（本项目已经沟通过，优先从这里跟进）"],
  ["recommend", "推荐（硬筛通过，分数够）"],
  ["review", "待核（分数不够或资料缺，需要人判断）"],
  ["excluded", "出局（硬筛没通过，给理由）"],
];

function storedRow(deps: FaDataMcpDeps, dealId: string): { fingerprint: string; payload: string; generatedAt: Date | null } | null {
  const row = faDbOf(deps).get(sql`select fingerprint, payload, generated_at from fa_ext_deal_matches where deal_id = ${dealId}`) as
    | { fingerprint: string; payload: string; generated_at: number | string | null }
    | undefined;
  if (!row) return null;
  const raw = row.generated_at;
  return {
    fingerprint: row.fingerprint,
    payload: row.payload,
    generatedAt: raw === null ? null : new Date(typeof raw === "number" ? raw : Date.parse(String(raw))),
  };
}

function saveMatch(deps: FaDataMcpDeps, dealId: string, fingerprint: string, result: MatchResult): void {
  try {
    faDbOf(deps).run(sql`insert into fa_ext_deal_matches (deal_id, fingerprint, payload, generated_at)
      values (${dealId}, ${fingerprint}, ${JSON.stringify(result)}, ${deps.now().getTime()})
      on conflict(deal_id) do update set fingerprint = excluded.fingerprint, payload = excluded.payload, generated_at = excluded.generated_at`);
  } catch {
    // 表还没迁移时不落库：这次照常返回，下次再算。
  }
}

/** 资料指纹：项目那一行的关键字段、参与匹配的输入、权重。任何一项变了，缓存作废。 */
function fingerprintOf(deal: FaRow, inputs: unknown): string {
  const parts = [
    String(deal.id),
    String(deal.short_name ?? ""),
    String(deal.funding_round ?? ""),
    JSON.stringify(deal.track ?? []),
    JSON.stringify(deal.updated_at ?? ""),
    JSON.stringify(inputs),
  ];
  return createHash("sha1").update(parts.join("\u0000")).digest("hex");
}

function weightsText(settings: MatchSettings): string {
  const w = settings.weights;
  return `赛道：投过每家可比公司 ${String(w.track.comparableEach)} 分（最多 ${String(w.track.comparableMax)}），只看偏好赛道每家 ${String(w.track.trackEach)} 分（最多 ${String(w.track.trackMax)}）；`
    + `阶段：吻合 ${String(w.stage.fit)} 分，没填阶段 ${String(w.stage.partial)} 分；`
    + `直接认识：每位联系人 ${String(w.access.each)} 分（最多 ${String(w.access.max)}）；`
    + `跟进：正在推荐 ${String(w.status.active)} 分，持续跟进 ${String(w.status.following)} 分，没接触过 ${String(w.status.untouched)} 分；`
    + `资料完整度最高 ${String(w.completeness.max)} 分；推荐线 ${String(settings.recommendLine)} 分（默认 ${String(MATCH_TIERS.recommend)}）。`;
}

function candidateLine(c: MatchCandidate, index: number): string {
  const parts: string[] = [];
  if (c.breakdown.length > 0) parts.push(c.breakdown.map((b) => `${b.factor} ${String(b.points)}：${b.basis}`).join("；"));
  if (c.reasons.length > 0) parts.push(`出局理由：${c.reasons.join("；")}`);
  if (c.lastFeedback) parts.push(`最近反馈：${c.lastFeedback.slice(0, 80)}`);
  if (c.contacts.length > 0) parts.push(`联系人：${c.contacts.slice(0, 3).map((p) => `${p.name}${p.title ? `（${p.title}）` : ""}`).join("、")}`);
  if (c.gaps.length > 0) parts.push(`资料缺：${c.gaps.join("、")}`);
  return `${String(index)}. ${c.firmName}（${String(c.score)} 分，${TIER_LABELS[c.tier]}）\n   ${parts.join("。")}`;
}

/** 给模型看的文字版：先总数和依据，再一档一节，每行一处依据。 */
function renderMatch(result: MatchResult, settings: MatchSettings, generatedAt: Date | null): string {
  const p = result.project;
  const lines: string[] = [];
  lines.push(`【${p.title}】轮次 ${p.round || "未填写"}，赛道 ${p.tracks.length > 0 ? p.tracks.join("、") : "未填写"}。`);
  lines.push(`共 ${String(result.counts.total)} 家机构：接触过 ${String(result.counts.engaged)}，名单里还没接触 ${String(result.counts.linkedOnly)}，推荐 ${String(result.counts.recommend)}，待核 ${String(result.counts.review)}，出局 ${String(result.counts.excluded)}。`);
  if (generatedAt) lines.push(`名单算于 ${generatedAt.toISOString().slice(0, 16).replace("T", " ")}。资料和权重没变时给的是缓存。`);
  for (const note of result.notes) lines.push(note);

  let remaining = result.candidates.length;
  for (const [tier, title] of TIER_TITLES) {
    if (remaining <= 0) break;
    const rows = result.candidates.filter((c) => c.tier === tier);
    if (rows.length === 0) continue;
    lines.push("");
    lines.push(`【${title}】${String(rows.length)} 家`);
    const slice = rows.slice(0, remaining);
    for (const row of slice) lines.push(candidateLine(row, result.candidates.indexOf(row) + 1));
    remaining -= slice.length;
    if (rows.length > slice.length) lines.push(`（这一档还有 ${String(rows.length - slice.length)} 家没列出。用 tier 参数只看这一档。）`);
  }
  lines.push("");
  lines.push(`权重：${weightsText(settings)}`);
  return lines.join("\n");
}

/** 默认权重的一份可改副本。 */
function settingsFrom(args: Record<string, unknown>): { settings: MatchSettings; raw: unknown } {
  const weights = {
    track: { ...MATCH_WEIGHTS.track },
    stage: { ...MATCH_WEIGHTS.stage },
    access: { ...MATCH_WEIGHTS.access },
    status: { ...MATCH_WEIGHTS.status },
    completeness: { ...MATCH_WEIGHTS.completeness },
  };
  const given = (args.weights ?? {}) as Record<string, unknown>;
  const num = (key: string): number | null => (typeof given[key] === "number" ? given[key] as number : null);
  const apply = (target: Record<string, number>, key: string, field: string, value: number | null): void => {
    if (value !== null) target[field] = value;
  };
  apply(weights.track, "comparable_each", "comparableEach", num("comparable_each"));
  apply(weights.track, "comparable_max", "comparableMax", num("comparable_max"));
  apply(weights.track, "track_each", "trackEach", num("track_each"));
  apply(weights.track, "track_max", "trackMax", num("track_max"));
  apply(weights.stage, "stage_fit", "fit", num("stage_fit"));
  apply(weights.stage, "stage_partial", "partial", num("stage_partial"));
  apply(weights.access, "access_each", "each", num("access_each"));
  apply(weights.access, "access_max", "max", num("access_max"));
  apply(weights.status, "status_active", "active", num("status_active"));
  apply(weights.status, "status_following", "following", num("status_following"));
  apply(weights.status, "status_untouched", "untouched", num("status_untouched"));
  apply(weights.completeness, "completeness_max", "max", num("completeness_max"));
  const recommendLine = num("recommend_line") ?? MATCH_TIERS.recommend;
  return { settings: { weights, recommendLine }, raw: { weights, recommendLine } };
}

export function matchTools(deps: FaDataMcpDeps) {
  return [
    defineTool({
      name: "fa_investor_match",
      title: "项目对投资人的批量匹配",
      description: "按团队机构库为项目算投资人候选，分已接触、推荐、待核、出局四档，带依据。找候选人只用它，不许逐条筛机构。",
      params: {
        deal_id: text("项目编号。项目对话里不用给；首页里必须给。"),
        round: text("按哪个轮次算阶段分。不给时用项目档案里的轮次。"),
        tracks: list("按哪些赛道算认知分。不给时用项目档案里的赛道。", text("赛道名"), { maxItems: 20 }),
        comparables: list("可比公司名单：库里记着投过这些公司的机构加分。不给时按项目赛道自动找同赛道被投公司。", text("公司名"), { maxItems: 30 }),
        tier: enumeration("只看某一档：engaged 已接触、recommend 推荐、review 待核、excluded 出局。", ["engaged", "recommend", "review", "excluded"]),
        limit: integer("每一档最多列几家。默认 25。", { minimum: 1, maximum: 200 }),
        refresh: flag("用最新资料和权重重算。不给时资料没变就用缓存。"),
        weights: object(
          "改权重：给哪几项就改哪几项，其余不变；改过的数值参与缓存指纹。",
          {
            comparable_each: integer("赛道认知：每家可比公司几分。"),
            track_each: integer("偏好赛道：每个赛道几分。"),
            stage_fit: integer("阶段吻合：几分。"),
            access_each: integer("直接认识：每位联系人几分。"),
            status_active: integer("跟进中：几分。"),
            recommend_line: integer("推荐线：分数到这里进推荐。"),
          },
        ),
      },
      readOnly: true,
      execute: async (args, caller) => {
        const scope = scopeOf(caller);
        const dealId = resolveDealId(deps, scope, args.deal_id);
        if ("failure" in dealId) return dealId.failure;
        const deal = deps.service.list("deals", { id: dealId.value }).items[0];
        if (!deal) return failure("not_found", "找不到这个项目。", { hint: "先用 fa_list 给 resource deals 和 search 找到项目编号。" });

        const { settings, raw } = settingsFrom(args);
        const fingerprint = fingerprintOf(deal, raw);
        const cache = storedRow(deps, dealId.value);
        const fresh = args.refresh === true || !cache || cache.fingerprint !== fingerprint;

        let result: MatchResult;
        if (fresh) {
          result = matchProject({ db: deps.db, service: deps.service }, deal, {
            round: typeof args.round === "string" ? args.round : undefined,
            tracks: Array.isArray(args.tracks) ? args.tracks as string[] : undefined,
            comparables: Array.isArray(args.comparables) ? args.comparables as string[] : undefined,
            settings,
          });
          saveMatch(deps, dealId.value, fingerprint, result);
        } else {
          result = JSON.parse(cache.payload) as MatchResult;
        }

        const filtered = args.tier
          ? result.candidates.filter((c) => c.tier === String(args.tier))
          : result.candidates;
        const limit = typeof args.limit === "number" ? Math.min(200, Math.max(1, args.limit)) : 25;
        const view: MatchResult = { ...result, candidates: filtered.slice(0, limit) };
        const generatedAt = fresh ? deps.now() : cache?.generatedAt ?? null;
        const result_: FaMcpResult = {
          status: "ok",
          text: renderMatch(view, settings, generatedAt),
          ...(filtered.length > limit ? { hint: `这一档只列了前 ${String(limit)} 家，共 ${String(filtered.length)} 家。用 limit 调大。` } : {}),
          data: {
            project: result.project,
            counts: result.counts,
            comparable_source: result.comparableSource,
            generated_at: generatedAt?.toISOString() ?? null,
            matched: filtered.length,
            candidates: view.candidates,
            notes: result.notes,
          },
        };
        return result_;
      },
    }),
  ];
}