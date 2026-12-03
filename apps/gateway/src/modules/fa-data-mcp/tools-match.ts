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
import { failure } from "./result.js";
import { scopeOf } from "./scope.js";
import { faDbOf, resolveDealId, type FaDataMcpDeps } from "./shared.js";
import { defineTool, enumeration, flag, integer, list, object, text } from "./tool.js";

const TIER_LABELS: Readonly<Record<MatchCandidate["tier"], string>> = {
  recommend: "推荐",
  review: "待核",
  excluded: "出局",
};

const TIER_TITLES: ReadonlyArray<[MatchCandidate["tier"], string]> = [
  ["recommend", "推荐（硬筛通过，分数到线并且排在前列）"],
  ["review", "待核（硬筛通过，分数不够或资料缺，需要人判断）"],
];

/** 缓存里记着算法版本：算法改了以后旧缓存自动作废。 */
const ALGORITHM = "v2-rarity";

function storedRow(deps: FaDataMcpDeps, dealId: string): { fingerprint: string; payload: string; generatedAt: Date | null } | null {
  const row = faDbOf(deps).get(sql`select fingerprint, payload, generated_at from fa_ext_deal_matches where deal_id = ${dealId} and algorithm = ${ALGORITHM}`) as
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
    faDbOf(deps).run(sql`insert into fa_ext_deal_matches (deal_id, algorithm, fingerprint, payload, generated_at)
      values (${dealId}, ${ALGORITHM}, ${fingerprint}, ${JSON.stringify(result)}, ${deps.now().getTime()})
      on conflict(deal_id) do update set algorithm = ${ALGORITHM}, fingerprint = excluded.fingerprint, payload = excluded.payload, generated_at = excluded.generated_at`);
  } catch {
    // 表还没迁移时不落库：这次照常返回，下次再算。
  }
}

/** 资料指纹：项目那一行的关键字段、参与匹配的输入、权重和算法版本。任何一项变了，缓存作废。 */
function fingerprintOf(deal: FaRow, inputs: unknown): string {
  const parts = [
    ALGORITHM,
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
  return `赛道 ${String(w.track.max)} 分（投过同赛道公司取满，只命中偏好赛道按稀有度打折，同一级赛道 ${String(w.track.adjacent)} 分）；`
    + `阶段：覆盖满分 ${String(w.stage.max)} 分，相邻半轮 ${String(w.stage.partial)} 分，晚两档 ${String(w.stage.twoAway)} 分；`
    + `历史对接 ${String(w.history.deep)}/${String(w.history.roadshow)}/${String(w.history.linked)}/${String(w.history.untouched)} 分（推进深/待路演/待推荐/从未接触）；`
    + `投资人偏好 ${String(w.contact.max)} 分；文字证据 ${String(w.evidence.max)} 分；`
    + `推荐线 ${String(settings.recommendLine)} 分，另取硬筛通过者的前 ${String(Math.round(settings.recommendShare * 100))}%（最少 ${String(settings.recommendMin)} 家）。`;
}

function candidateLine(c: MatchCandidate, index: number): string {
  const parts: string[] = [];
  if (c.breakdown.length > 0) parts.push(c.breakdown.map((b) => `${b.factor} ${String(b.points)}：${b.basis}`).join("；"));
  if (c.reasons.length > 0) parts.push(`出局理由：${c.reasons.join("；")}`);
  if (c.lastFeedback) parts.push(`最近反馈：${c.lastFeedback.slice(0, 80)}`);
  if (c.contacts.length > 0) parts.push(`联系人：${c.contacts.map((p) => `${p.name}${p.title ? `（${p.title}）` : ""}${p.why ? `——${p.why}` : ""}`).join("、")}`);
  if (c.gaps.length > 0) parts.push(`资料缺：${c.gaps.join("、")}`);
  return `${String(index)}. ${c.firmName}（${String(c.score)} 分，${TIER_LABELS[c.tier]}）\n   ${parts.join("。")}`;
}

/** 给模型看的文字版：先总数和依据，再一档一节，每行一处依据。出局只给汇总，不逐家列。 */
function renderMatch(result: MatchResult, settings: MatchSettings, generatedAt: Date | null): string {
  const p = result.project;
  const lines: string[] = [];
  lines.push(`【${p.title}】轮次 ${p.round || "未填写"}，赛道 ${p.tracks.length > 0 ? p.tracks.join("、") : "未填写"}。`);
  lines.push(`共 ${String(result.counts.total)} 家机构：推荐 ${String(result.counts.recommend)}，待核 ${String(result.counts.review)}，出局 ${String(result.counts.excluded)}。`);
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
  if (result.excludedSummary.length > 0) {
    lines.push("");
    lines.push(`【出局】${String(result.counts.excluded)} 家：${result.excludedSummary.map((item) => `${item.reason} ${String(item.count)} 家`).join("，")}。要看具体某几家，用 tier=excluded。`);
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
    history: { ...MATCH_WEIGHTS.history },
    contact: { ...MATCH_WEIGHTS.contact },
    evidence: { ...MATCH_WEIGHTS.evidence },
  };
  const given = (args.weights ?? {}) as Record<string, unknown>;
  const num = (key: string): number | null => (typeof given[key] === "number" ? given[key] as number : null);
  const apply = (target: Record<string, number>, field: string, key: string): void => {
    const value = num(key);
    if (value !== null) target[field] = value;
  };
  apply(weights.track, "max", "track_max");
  apply(weights.track, "adjacent", "track_adjacent");
  apply(weights.stage, "max", "stage_max");
  apply(weights.stage, "partial", "stage_partial");
  apply(weights.stage, "twoAway", "stage_two_away");
  apply(weights.history, "deep", "history_deep");
  apply(weights.history, "linked", "history_linked");
  apply(weights.history, "untouched", "history_untouched");
  apply(weights.contact, "max", "contact_max");
  apply(weights.evidence, "max", "evidence_max");
  const settings: MatchSettings = {
    weights,
    recommendLine: num("recommend_line") ?? MATCH_TIERS.recommend,
    recommendShare: (num("recommend_share") ?? 5) / 100,
    recommendMin: num("recommend_min") ?? 5,
  };
  return { settings, raw: settings };
}

export function matchTools(deps: FaDataMcpDeps) {
  return [
    defineTool({
      name: "fa_investor_match",
      title: "项目对投资人的批量匹配",
      description: "按团队机构库为项目算投资人候选，分推荐、待核、出局三档，附最匹配的联系人。找候选人只用它，不许逐条筛机构。",
      params: {
        deal_id: text("项目编号。项目对话里不用给；首页里必须给。"),
        round: text("按哪个轮次算阶段分。不给时用项目档案里的轮次。"),
        tracks: list("按哪些赛道算认知分。不给时用项目档案里的赛道。", text("赛道名"), { maxItems: 20 }),
        comparables: list("可比公司名单：库里记着投过这些公司的机构加分。不给时按项目赛道自动找同赛道被投公司。", text("公司名"), { maxItems: 30 }),
        tier: enumeration("只看某一档：recommend 推荐、review 待核、excluded 出局。", ["recommend", "review", "excluded"]),
        limit: integer("最多列几家。默认 25。", { minimum: 1, maximum: 200 }),
        refresh: flag("用最新资料和权重重算。不给时资料没变就用缓存。"),
        weights: object(
          "改权重：给哪几项就改哪几项，其余不变；改过的数值参与缓存指纹。",
          {
            track_max: integer("赛道满分。"),
            stage_max: integer("阶段满分。"),
            stage_partial: integer("阶段相邻半轮（机构比项目晚一档）的分数。"),
            stage_two_away: integer("阶段比项目晚两档的分数。晚三档以上记 0。"),
            history_deep: integer("已推进的对接分。"),
            contact_max: integer("投资人偏好满分。"),
            recommend_line: integer("推荐线分数。"),
            recommend_share: integer("推荐档取硬筛通过者的前百分之几。"),
            recommend_min: integer("推荐档最少几家。"),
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

        // 不给档位时只列推荐和待核；出局只给汇总。要逐家看某档时用 tier。
        const filtered = args.tier
          ? result.candidates.filter((c) => c.tier === String(args.tier))
          : result.candidates.filter((c) => c.tier !== "excluded");
        const limit = typeof args.limit === "number" ? Math.min(200, Math.max(1, args.limit)) : 25;
        const view: MatchResult = { ...result, candidates: filtered.slice(0, limit) };
        const generatedAt = fresh ? deps.now() : cache?.generatedAt ?? null;
        return {
          status: "ok",
          text: renderMatch(view, settings, generatedAt),
          ...(filtered.length > limit ? { hint: `只列了前 ${String(limit)} 家，共 ${String(filtered.length)} 家。用 limit 调大。` } : {}),
          data: {
            project: result.project,
            counts: result.counts,
            comparable_source: result.comparableSource,
            generated_at: generatedAt?.toISOString() ?? null,
            matched: filtered.length,
            candidates: view.candidates,
            ...(args.tier === "excluded" ? { excluded_summary: result.excludedSummary } : {}),
            notes: result.notes,
          },
        };
      },
    }),
  ];
}