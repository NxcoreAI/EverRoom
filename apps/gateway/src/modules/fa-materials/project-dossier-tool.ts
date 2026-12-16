/**
 * 项目全景资料单次盘点工具（project_dossier）。
 *
 * 绑定项目/Room 会话的起手第一站：一次调用聚合 FA 结构化档案、立项评估、
 * 路演/投资人反馈、Room 云文档清单、归属项目的文件库条目（含图片 materialRef
 * 与多版本去重提示）、云盘挂载浅层目录（带 2.5s 超时优雅降级）及 Room 总览，
 * 避免助手为了摸清项目现状连调 8~12 次盘点工具。
 */
import { Type } from "@sinclair/typebox";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { StartRuntimeRunInput } from "@nxcore/agent-runtime";
import type { PiAgentRuntimeTool } from "@nxcore/agent-runtime-pi";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import {
  faDealDocuments,
  faInvestmentFirms,
  faProjects,
  fileEntries,
  fileVersions,
  parsedDocuments,
} from "../../infrastructure/database/schema.js";
import type { CloudDriveService } from "../cloud-drive/service.js";
import type { RoomOverviewService } from "../context-rooms/overview-service.js";
import type { FaRow } from "../fa-data/rows.js";
import type { FaDataService } from "../fa-data/service.js";
import { roomDocumentsOf } from "../fa-workbench/queries.js";
import { describeFileKind, scopeLabelOf } from "../files/file-kind.js";
import type { KnowledgeService } from "../knowledge/service.js";

const CLOUD_DRIVE_LIST_TIMEOUT_MS = 3_500;
const MAX_ROOM_DOCUMENTS = 50;
const MAX_PROJECT_FILES = 80;
const MAX_EMBEDDED_IMAGES = 24;
const MAX_CLOUD_SUBDIRS = 14;
const MAX_OVERVIEW_CHARS = 2_000;
const MAX_CALL_REPORT_CHARS = 2_000;
const MARKDOWN_FILE_PATTERN = /\.(?:md|markdown)$/i;
/** 第一梯队：财务模型（DP/FM）、BP/Teaser、股权交易结构（Cap Table）首轮必出。 */
const TIER0_DIR_PATTERN = /(?:财务|(?<![A-Za-z])FM(?![A-Za-z])|(?<![A-Za-z])DP(?![A-Za-z])|(?<![A-Za-z])BP(?![A-Za-z])|Teaser|交易结构|Cap\s*Table)/i;
/** 第二梯队：尽调、融资材料、业务产品与条款清单。 */
const TIER1_DIR_PATTERN = /(?:材料|产品|尽调|(?<![A-Za-z])L?DD(?![A-Za-z])|业务|数据|商业|融资|Pitch|(?<![A-Za-z])TS(?![A-Za-z]))/i;
const SKIP_DIR_PATTERN = /render|渲染|deliver|交付|页图|diff|contact_/i;

function cloudDirPriority(name: string): number {
  if (TIER0_DIR_PATTERN.test(name)) return 0;
  if (TIER1_DIR_PATTERN.test(name)) return 1;
  return 2;
}

const DEAL_IGNORED_FIELDS = new Set([
  "tracklog_sort_config",
  "board_rank",
  "logo_url",
  "created_by",
  "updated_by",
]);

export interface ProjectDossierToolDeps {
  db: GatewayDatabase;
  faDataService: () => FaDataService | null;
  knowledgeService: () => Pick<KnowledgeService, "listRoomFiles" | "resolveRoomWikiId"> | null;
  roomOverviewService: () => Pick<RoomOverviewService, "get"> | null;
  cloudDriveService: () => CloudDriveService | null;
}

function stripHtml(text: string): string {
  return text.replace(/<[^>]+>/gu, " ").replace(/\s+/gu, " ").trim();
}

function clipText(value: unknown, maxChars: number): string {
  if (typeof value !== "string") return "";
  const cleaned = stripHtml(value);
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
}

function isNonEmptyBusinessValue(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value as Record<string, unknown>).length > 0;
  return true;
}

function compactDeal(deal: FaRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(deal)) {
    if (DEAL_IGNORED_FIELDS.has(key)) continue;
    if (!isNonEmptyBusinessValue(value)) continue;
    out[key] = typeof value === "string" && value.length > 1_200 ? `${value.slice(0, 1_200)}…` : value;
  }
  return out;
}

function stemKeyOf(filename: string): string {
  return filename
    .replace(/\.[^./\\]+$/u, "")
    .replace(/(?:^|[-_\s])v\d+(?:\.\d+)?$/iu, "")
    .replace(/\(\d+\)$/u, "")
    .replace(/(?:副本|终稿|最新|修改版|draft|final)$/iu, "")
    .replace(/[-_\s]+/gu, "")
    .toLowerCase();
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}_timeout`)), timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function formatCloudDriveEntryPath(root: string, fullDir: string, name: string): string {
  const normalizedRoot = root.replace(/\/+$/u, "");
  const normalizedDir = fullDir.replace(/\/+$/u, "");
  const relDir = normalizedDir === normalizedRoot
    ? ""
    : normalizedDir.startsWith(`${normalizedRoot}/`)
      ? normalizedDir.slice(normalizedRoot.length + 1)
      : normalizedDir.replace(/^\/+/u, "");
  return relDir ? `${relDir}/${name}` : name;
}

function buildDealSection(
  db: GatewayDatabase,
  faData: FaDataService,
  roomId: string,
): { dealId: string; summary: Record<string, unknown> } | null {
  const deal = faData.list("deals", { room_id: roomId, pageSize: 1 }).items[0];
  if (!deal) return null;
  const dealId = String(deal.id);

  const rawCallReport = faData.list("deal_call_reports", { deal_id: dealId, pageSize: 1 }).items[0];
  let callReport: Record<string, unknown> | null = null;
  if (rawCallReport) {
    let remaining = MAX_CALL_REPORT_CHARS;
    const takeClipped = (value: unknown): string | undefined => {
      if (remaining <= 0) return undefined;
      const text = clipText(value, Math.min(800, remaining));
      if (!text) return undefined;
      remaining -= text.length;
      return text;
    };
    const businessDetails = takeClipped(rawCallReport.business_details);
    const teamBackground = takeClipped(rawCallReport.team_background);
    const fundingHistoryExpectation = takeClipped(rawCallReport.funding_history_expectation);
    const meetingNotes = takeClipped(rawCallReport.meeting_notes);
    callReport = {
      meeting_date: rawCallReport.meeting_date,
      expected_funding_currency: rawCallReport.expected_funding_currency,
      expected_funding_amount: rawCallReport.expected_funding_amount,
      expected_valuation_currency: rawCallReport.expected_valuation_currency,
      expected_valuation_amount: rawCallReport.expected_valuation_amount,
      scores: {
        industry: rawCallReport.score_industry_na ? "N/A" : rawCallReport.score_industry,
        team: rawCallReport.score_team_na ? "N/A" : rawCallReport.score_team,
        competitiveness: rawCallReport.score_competitiveness_na ? "N/A" : rawCallReport.score_competitiveness,
        financials: rawCallReport.score_financials_na ? "N/A" : rawCallReport.score_financials,
        valuation: rawCallReport.score_valuation_na ? "N/A" : rawCallReport.score_valuation,
      },
      ...(businessDetails ? { business_details: businessDetails } : {}),
      ...(teamBackground ? { team_background: teamBackground } : {}),
      ...(fundingHistoryExpectation ? { funding_history_expectation: fundingHistoryExpectation } : {}),
      ...(meetingNotes ? { meeting_notes: meetingNotes } : {}),
    };
  }

  const closings = faData.list("deal_closings", { deal_id: dealId, pageSize: 50 }).items.map((row) => ({
    firm_id: row.firm_id,
    investor_type: row.investor_type,
    investment_amount: row.investment_amount,
    fee_rate: row.fee_rate,
  }));

  const roadshowNotes = faData.list("deal_roadshow_summaries", { deal_id: dealId, pageSize: 8 }).items.map((row) => {
    const out: Record<string, unknown> = { id: row.id };
    for (const [k, v] of Object.entries(row)) {
      if (k === "id" || k === "deal_id" || k === "created_by" || k === "updated_by") continue;
      if (isNonEmptyBusinessValue(v)) {
        out[k] = typeof v === "string" ? clipText(v, 300) : v;
      }
    }
    return out;
  });

  const tracklogRows = faData.list("deal_tracklog", { deal_id: dealId, pageSize: 200 }).items;
  const byFollowStatus: Record<string, number> = {};
  let bpSentCount = 0;
  let tsIssuedCount = 0;
  const feedbackCandidates: FaRow[] = [];
  for (const row of tracklogRows) {
    const status = String(row.follow_status ?? "未知");
    byFollowStatus[status] = (byFollowStatus[status] ?? 0) + 1;
    if (row.bp_sent) bpSentCount += 1;
    if (row.ts_issued) tsIssuedCount += 1;
    if (
      (typeof row.investor_feedback === "string" && row.investor_feedback.trim())
      || (Array.isArray(row.investor_feedbacks) && row.investor_feedbacks.length > 0)
      || (typeof row.owed === "string" && row.owed.trim())
    ) {
      feedbackCandidates.push(row);
    }
  }
  const topFeedback = feedbackCandidates.slice(0, 8);
  const firmIds = [...new Set(topFeedback.map((row) => String(row.firm_id)).filter(Boolean))];
  const firmNames = new Map<string, string>();
  if (firmIds.length > 0) {
    for (const firm of db.select({ id: faInvestmentFirms.id, orgName: faInvestmentFirms.orgName })
      .from(faInvestmentFirms)
      .where(inArray(faInvestmentFirms.id, firmIds))
      .all()) {
      firmNames.set(firm.id, firm.orgName);
    }
  }
  const recentFeedback = topFeedback.map((row) => ({
    firm: firmNames.get(String(row.firm_id)) ?? String(row.firm_id),
    follow_status: row.follow_status,
    ...(typeof row.disposition === "string" && row.disposition ? { disposition: row.disposition } : {}),
    ...(typeof row.owed === "string" && row.owed.trim() ? { owed: row.owed.trim() } : {}),
    ...(typeof row.investor_feedback === "string" && row.investor_feedback.trim()
      ? { feedback: clipText(row.investor_feedback, 300) }
      : {}),
  }));

  return {
    dealId,
    summary: {
      profile: compactDeal(deal),
      ...(callReport ? { callReport } : {}),
      ...(closings.length > 0 ? { closings } : {}),
      ...(roadshowNotes.length > 0 ? { roadshowNotes } : {}),
      investorFeedback: {
        totalEngagements: tracklogRows.length,
        byFollowStatus,
        bpSentCount,
        tsIssuedCount,
        recentItems: recentFeedback,
      },
    },
  };
}

function buildProjectFilesSection(
  db: GatewayDatabase,
  roomId: string,
  dealId: string | null,
  documentTitles: ReadonlySet<string>,
  knowledge: Pick<KnowledgeService, "listRoomFiles" | "resolveRoomWikiId"> | null,
) {
  const docTypeByFileId = new Map<string, string>();
  const orderedIds = new Set<string>();

  for (const roomFile of knowledge?.listRoomFiles(roomId) ?? []) {
    if (MARKDOWN_FILE_PATTERN.test(roomFile.originalName)
      && documentTitles.has(roomFile.originalName.replace(MARKDOWN_FILE_PATTERN, "").trim())) {
      continue;
    }
    orderedIds.add(roomFile.id);
  }

  if (dealId) {
    const dealDocs = db.select({
      docType: faDealDocuments.docType,
      fileUrl: faDealDocuments.fileUrl,
      localFileId: faDealDocuments.localFileId,
      isCurrent: faDealDocuments.isCurrent,
    })
      .from(faDealDocuments)
      .where(eq(faDealDocuments.dealId, dealId))
      .all();
    for (const doc of dealDocs) {
      if (doc.isCurrent === false) continue;
      for (const candidateId of [doc.localFileId, doc.fileUrl]) {
        if (typeof candidateId === "string" && candidateId.trim()) {
          const id = candidateId.trim();
          orderedIds.add(id);
          if (doc.docType) docTypeByFileId.set(id, doc.docType);
        }
      }
    }
  }

  const allIds = [...orderedIds];
  if (allIds.length === 0) return { items: [], embeddedImages: [] as EmbeddedImageRef[], dedupeHint: null as string | null };

  const rows = db.select({
    id: fileEntries.id,
    originalName: fileEntries.originalName,
    displayName: fileEntries.displayName,
    sourceKind: fileEntries.sourceKind,
    updatedAt: fileEntries.updatedAt,
    currentVersionId: fileEntries.currentVersionId,
    contentHash: fileVersions.contentHash,
  })
    .from(fileEntries)
    .leftJoin(fileVersions, eq(fileEntries.currentVersionId, fileVersions.id))
    .where(and(inArray(fileEntries.id, allIds), isNull(fileEntries.deletedAt)))
    .all();

  rows.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());

  const stemGroups = new Map<string, string[]>();
  const items = rows.slice(0, MAX_PROJECT_FILES).map((row) => {
    const described = describeFileKind(row.originalName);
    const { scope } = scopeLabelOf(row.sourceKind);
    const hash = row.contentHash ?? "";
    const materialRef = described.kind === "image" && /^[a-f0-9]{64}$/.test(hash)
      ? `everroom-material://${hash}`
      : undefined;
    const label = row.displayName ?? row.originalName;
    const stem = stemKeyOf(label);
    if (stem) {
      const group = stemGroups.get(stem) ?? [];
      group.push(label);
      stemGroups.set(stem, group);
    }
    return {
      fileId: row.id,
      originalName: row.originalName,
      ...(row.displayName ? { displayName: row.displayName } : {}),
      ...(docTypeByFileId.get(row.id) ? { docType: docTypeByFileId.get(row.id) } : {}),
      extension: described.extension,
      kind: described.kind,
      readable: described.readable,
      scope,
      ...(materialRef ? { materialRef } : {}),
      updatedAt: row.updatedAt.toISOString(),
    };
  });

  const embeddedImages = collectEmbeddedImages(db, rows.slice(0, MAX_PROJECT_FILES), docTypeByFileId);

  const duplicateGroups = [...stemGroups.values()].filter((names) => names.length > 1);
  const dedupeHint = duplicateGroups.length > 0
    ? `检测到同主题多版本文件（如 ${duplicateGroups.slice(0, 3).map((g) => g.slice(0, 2).join(" / ")).join("；")}），列表中已按更新时间倒序排，只读最新一版即可，不要逐份重读。`
    : null;

  return { items, embeddedImages, dedupeHint };
}

interface EmbeddedImageRef {
  materialRef: string;
  sourceFileId: string;
  sourceFileName: string;
  docType?: string;
  pageNo: number | null;
  pageHint?: string;
}

function isBpLikeFile(fileName: string, docType?: string): boolean {
  if (docType === "bp" || docType === "pitch_deck") return true;
  return /(?<![A-Za-z])(?:BP|Pitch|Deck)(?![A-Za-z])|商业计划书/i.test(fileName);
}

/** 从本项目已解析的非产物文档（如 BP PDF/PPTX）中提取内嵌图片引用，供 PPT/Teaser 直接复用。 */
function collectEmbeddedImages(
  db: GatewayDatabase,
  rows: Array<{
    id: string;
    originalName: string;
    displayName: string | null;
    sourceKind: string;
    currentVersionId: string | null;
  }>,
  docTypeByFileId: ReadonlyMap<string, string>,
): EmbeddedImageRef[] {
  const candidates = rows
    .filter((row) => {
      if (!row.currentVersionId) return false;
      const { scopeKey } = scopeLabelOf(row.sourceKind);
      if (scopeKey === "artifacts") return false;
      return describeFileKind(row.originalName).kind !== "image";
    })
    .sort((a, b) => {
      const aBp = isBpLikeFile(a.displayName ?? a.originalName, docTypeByFileId.get(a.id)) ? 0 : 1;
      const bBp = isBpLikeFile(b.displayName ?? b.originalName, docTypeByFileId.get(b.id)) ? 0 : 1;
      return aBp - bBp;
    });

  const versionIds = candidates.map((row) => row.currentVersionId!).filter(Boolean);
  if (versionIds.length === 0) return [];

  const parsedRows = db.select({
    fileVersionId: parsedDocuments.fileVersionId,
    artifact: parsedDocuments.artifact,
  })
    .from(parsedDocuments)
    .where(inArray(parsedDocuments.fileVersionId, versionIds))
    .all();

  const artifactByVersion = new Map(parsedRows.map((row) => [row.fileVersionId, row.artifact]));
  const seenHashes = new Set<string>();
  const out: EmbeddedImageRef[] = [];

  for (const row of candidates) {
    if (out.length >= MAX_EMBEDDED_IMAGES) break;
    const artifact = row.currentVersionId ? artifactByVersion.get(row.currentVersionId) : null;
    const rawAssets = artifact && Array.isArray(artifact.assets)
      ? artifact.assets as Array<{ kind?: unknown; mime?: unknown; contentHash?: unknown; pageNo?: unknown }>
      : [];
    if (rawAssets.length === 0) continue;

    const pageHintByPage = new Map<number, string>();
    const rawBlocks = artifact && Array.isArray(artifact.blocks)
      ? artifact.blocks as Array<{ pageNo?: unknown; text?: unknown }>
      : [];
    for (const block of rawBlocks) {
      if (typeof block?.pageNo !== "number" || pageHintByPage.has(block.pageNo)) continue;
      const text = typeof block.text === "string" ? block.text.replace(/\s+/gu, " ").trim() : "";
      if (text) pageHintByPage.set(block.pageNo, text.length > 40 ? `${text.slice(0, 40)}…` : text);
    }

    const docType = docTypeByFileId.get(row.id);
    const sourceFileName = row.displayName ?? row.originalName;
    const embedded = rawAssets
      .filter((asset): asset is { kind: string; mime: string; contentHash: string; pageNo?: number | null } =>
        asset?.kind === "embedded-image"
        && typeof asset.mime === "string"
        && asset.mime.startsWith("image/")
        && typeof asset.contentHash === "string"
        && /^[a-f0-9]{64}$/.test(asset.contentHash),
      )
      .sort((a, b) => (typeof a.pageNo === "number" ? a.pageNo : 9999) - (typeof b.pageNo === "number" ? b.pageNo : 9999));

    for (const asset of embedded) {
      if (out.length >= MAX_EMBEDDED_IMAGES) break;
      const hash = asset.contentHash;
      if (seenHashes.has(hash)) continue;
      seenHashes.add(hash);
      const pageNo = typeof asset.pageNo === "number" ? asset.pageNo : null;
      const pageHint = pageNo !== null ? pageHintByPage.get(pageNo) : undefined;
      out.push({
        materialRef: `everroom-material://${hash}`,
        sourceFileId: row.id,
        sourceFileName,
        ...(docType ? { docType } : {}),
        pageNo,
        ...(pageHint ? { pageHint } : {}),
      });
    }
  }
  return out;
}

async function buildCloudDriveSection(
  cloudDrive: CloudDriveService | null,
  dealId: string | null,
): Promise<Record<string, unknown>> {
  if (!dealId || !cloudDrive) {
    return {
      status: "not_mounted",
      hint: "本项目未挂载云盘目录，请勿再调用任何 cloud_drive_* 工具，直接使用上方 deal / roomDocuments / projectFiles 材料推进。",
    };
  }
  const mount = cloudDrive.getMount(dealId);
  if (!mount) {
    return {
      status: "not_mounted",
      hint: "本项目未挂载云盘目录，请勿再调用任何 cloud_drive_* 工具，直接使用上方 deal / roomDocuments / projectFiles 材料推进。",
    };
  }
  const root = mount.drivePath.replace(/\/+$/u, "") || "/";
  const deadline = Date.now() + CLOUD_DRIVE_LIST_TIMEOUT_MS;
  try {
    const rootEntries = await withTimeout(cloudDrive.list(root), CLOUD_DRIVE_LIST_TIMEOUT_MS, "cloud_drive_list");
    const rootFiles: string[] = [];
    const candidateDirs: string[] = [];
    let imageCount = 0;
    for (const entry of rootEntries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isDir) {
        if (!SKIP_DIR_PATTERN.test(entry.name)) candidateDirs.push(entry.name);
      } else {
        rootFiles.push(entry.name);
        if (describeFileKind(entry.name).kind === "image") imageCount += 1;
      }
    }
    candidateDirs.sort((a, b) => {
      return cloudDirPriority(a) - cloudDirPriority(b) || a.localeCompare(b);
    });
    const subdirs: Array<{ path: string; files: string[]; dirs: string[] }> = [];
    for (const dirName of candidateDirs.slice(0, MAX_CLOUD_SUBDIRS)) {
      const remaining = deadline - Date.now();
      if (remaining <= 150) break;
      const fullSubdir = root === "/" ? `/${dirName}` : `${root}/${dirName}`;
      try {
        const subEntries = await withTimeout(cloudDrive.list(fullSubdir), remaining, "cloud_drive_subdir");
        const files: string[] = [];
        const dirs: string[] = [];
        for (const sub of subEntries) {
          if (sub.name.startsWith(".")) continue;
          if (sub.isDir) {
            dirs.push(formatCloudDriveEntryPath(root, fullSubdir, `${sub.name}/`));
          } else {
            files.push(formatCloudDriveEntryPath(root, fullSubdir, sub.name));
            if (describeFileKind(sub.name).kind === "image") imageCount += 1;
          }
        }
        subdirs.push({ path: dirName, files: files.slice(0, 30), dirs: dirs.slice(0, 15) });
      } catch {
        // 单个子目录失败或超时跳过，不阻断整体盘点。
      }
    }
    return {
      status: "mounted",
      drivePath: mount.drivePath,
      rootFiles: rootFiles.slice(0, 30),
      rootDirs: candidateDirs,
      subdirs,
      imageCount,
      hint: "读云盘文件请直接用上方给出的相对路径调用 cloud_drive_read；找 PPT 配图调一次 cloud_drive_images。",
    };
  } catch (error) {
    return {
      status: "unreachable",
      drivePath: mount.drivePath,
      error: error instanceof Error ? error.message : String(error),
      hint: "云盘当前不可达，请勿重试 cloud_drive_*，直接基于本地与 Room 材料继续完成任务。",
    };
  }
}

function buildRoomOverviewSection(
  overviewService: Pick<RoomOverviewService, "get"> | null,
  knowledge: Pick<KnowledgeService, "listRoomFiles" | "resolveRoomWikiId"> | null,
  roomId: string,
): Record<string, unknown> {
  const hasWiki = Boolean(knowledge?.resolveRoomWikiId(roomId));
  if (!overviewService) return { hasWiki };
  try {
    const projection = overviewService.get(roomId);
    let budget = MAX_OVERVIEW_CHARS;
    const takeSection = (claims: ReadonlyArray<{ text: string }>): string[] => {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const claim of claims) {
        const text = claim.text.trim();
        if (!text || seen.has(text) || budget <= 0) continue;
        seen.add(text);
        const clipped = text.length > budget ? `${text.slice(0, budget)}…` : text;
        budget -= clipped.length;
        out.push(clipped);
      }
      return out;
    };
    return {
      hasWiki,
      overview: takeSection(projection.overview),
      status: takeSection(projection.status),
      entities: takeSection(projection.entities),
    };
  } catch {
    return { hasWiki };
  }
}

/** 收集归属当前 Room（知识库文件 + FA 项目登记文件）的本地 fileEntryId 集合。 */
export function collectProjectFileIds(
  db: GatewayDatabase,
  roomId: string,
  knowledge: Pick<KnowledgeService, "listRoomFiles"> | null,
): Set<string> {
  const ids = new Set<string>();
  for (const roomFile of knowledge?.listRoomFiles(roomId) ?? []) {
    ids.add(roomFile.id);
  }
  const project = db.select({ id: faProjects.id }).from(faProjects).where(eq(faProjects.roomId, roomId)).get();
  if (project) {
    const dealDocs = db.select({
      fileUrl: faDealDocuments.fileUrl,
      localFileId: faDealDocuments.localFileId,
    }).from(faDealDocuments).where(eq(faDealDocuments.dealId, project.id)).all();
    for (const doc of dealDocs) {
      if (typeof doc.localFileId === "string" && doc.localFileId.trim()) ids.add(doc.localFileId.trim());
      if (typeof doc.fileUrl === "string" && doc.fileUrl.trim()) ids.add(doc.fileUrl.trim());
    }
  }
  return ids;
}

export function createProjectDossierPiTool(deps: ProjectDossierToolDeps): PiAgentRuntimeTool {
  return {
    name: "project_dossier",
    label: "盘点当前项目全部资料与档案",
    description:
      "在绑定项目/Room 的会话里，单次调用一次性盘点当前项目的全部可用上下文："
      + "FA 项目档案与立项评估/路演/投资人反馈（deal）、Room 云文档 ID 列表（roomDocuments）、"
      + "归属本项目的文件库条目 ID 与图片 materialRef（projectFiles）、云盘挂载浅层目录（cloudDrive）及 Room 总览（roomOverview）。"
      + "做 BP、财务预测、尽调梳理或综合问答时，第一步先调用本工具，随后按返回的精确 documentId / fileId / 云盘相对路径直接精读所需核心材料，"
      + "不要再逐项调用 fa_list / context_room_document_list / cloud_drive_mount_info 重复盘点。",
    parameters: Type.Object({}, { additionalProperties: false }),
    executionMode: "parallel",
    when: (input: StartRuntimeRunInput): boolean => Boolean(input.roomId),
    execute: async (input: StartRuntimeRunInput) => {
      const roomId = input.roomId?.trim();
      if (!roomId) {
        return {
          content: JSON.stringify({
            ok: false,
            error: "ROOM_REQUIRED",
            message: "当前会话未绑定项目或 Room。",
          }),
        };
      }

      const faData = deps.faDataService();
      const knowledge = deps.knowledgeService();
      const dealResult = faData ? buildDealSection(deps.db, faData, roomId) : null;
      const dealId = dealResult?.dealId ?? deps.cloudDriveService()?.dealIdOfRoom(roomId) ?? null;

      const roomDocs = roomDocumentsOf(deps.db, roomId).slice(0, MAX_ROOM_DOCUMENTS).map((doc) => ({
        documentId: doc.documentId,
        title: doc.title,
        origin: doc.origin,
        updatedAt: doc.updatedAt.toISOString(),
      }));
      const docTitles = new Set(roomDocs.map((doc) => doc.title));
      const filesSection = buildProjectFilesSection(deps.db, roomId, dealId, docTitles, knowledge);
      const cloudDrive = await buildCloudDriveSection(deps.cloudDriveService(), dealId);
      const roomOverview = buildRoomOverviewSection(deps.roomOverviewService(), knowledge, roomId);

      const payload = {
        ok: true,
        roomId,
        ...(dealResult ? { deal: dealResult.summary } : { deal: null }),
        roomDocuments: {
          total: roomDocs.length,
          items: roomDocs,
          ...(roomDocs.length > 0 ? { hint: "读文档正文直接调用 context_room_document_read(documentId)，无需再调 context_room_document_list。" } : {}),
        },
        projectFiles: {
          total: filesSection.items.length,
          items: filesSection.items,
          ...(filesSection.embeddedImages.length > 0 ? {
            embeddedImages: filesSection.embeddedImages,
            embeddedImagesHint: "以上为本项目已解析文档（如 BP PDF/PPTX）中提取的内嵌图片 materialRef，按 BP 优先、页码升序排列；可直接原样用于 PPT/Teaser 的 addImage.path。",
          } : {}),
          ...(filesSection.dedupeHint ? { dedupeHint: filesSection.dedupeHint } : {}),
        },
        cloudDrive,
        roomOverview,
        nextStepGuidance:
          "已拿到本项目全部档案与资料索引：请直接挑选 2~5 份最新且最相关的核心材料按 documentId / fileId / 云盘相对路径并行精读，"
          + "禁止再调 fa_list 重复拉项目基础表、禁止在 cloudDrive 为 not_mounted/unreachable 时再调 cloud_drive_*、禁止换词盲搜。",
      };

      return {
        content: JSON.stringify(payload),
        details: {
          roomId,
          hasDeal: Boolean(dealResult),
          roomDocumentCount: roomDocs.length,
          projectFileCount: filesSection.items.length,
          embeddedImageCount: filesSection.embeddedImages.length,
          cloudDriveStatus: cloudDrive.status,
        },
      };
    },
  };
}
