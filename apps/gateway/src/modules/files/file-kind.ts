import { isNull, ne, notInArray, or, type SQL } from "drizzle-orm";
import { fileEntries } from "../../infrastructure/database/schema.js";

/**
 * 产物库口径：Agent 生成 + 用户导入的产物。其余 sourceKind 一律归资料库。
 *
 * Agent 侧为什么要这个维度：用户在界面里看到的是「资料库 / 产物」两个分区，
 * 说「产物库里那本 PPT」时模型只有文件名和扩展名可依，靠猜。file_search 带上
 * scope 才能把「产物」这个说法翻成确定过滤条件。
 *
 * 定义在此（而非 service.ts）：service.ts 依赖本模块的 effectiveIngestPipelines，
 * 反向导入会成环。
 */
export const ARTIFACT_SOURCE_KINDS: readonly FileSourceKind[] = ["agent-generated", "artifact-imported"];

/** 文件来源枚举（与 schema fileEntries.sourceKind 同集）。 */
export type FileSourceKind = "manual-upload" | "local-folder" | "connector" | "migration" | "web-clipper" | "legacy-upload" | "agent-generated" | "artifact-imported";

/** 扩展名 → Agent 路由用的文件类型标签（决定该用 file_read / word_agent_* / slides_*）。 */
export const FILE_KIND_BY_EXTENSION: Record<string, string> = {
  ".docx": "word",
  ".doc": "word",
  ".xlsx": "excel",
  ".xls": "excel",
  ".pptx": "slides",
  ".ppt": "slides",
  ".pdf": "pdf",
  ".md": "markdown",
  ".txt": "text",
  ".csv": "csv",
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
  ".webp": "image",
  ".gif": "image",
  ".bmp": "image",
  ".tif": "image",
  ".tiff": "image",
  ".heic": "image",
  ".html": "html",
  ".htm": "html",
  ".eml": "email",
  ".msg": "email",
};

/**
 * 正文能被 file_read 读出来的类型：Office/PDF 走 document-understanding 解析，
 * 其余靠入库时落下的 Markdown。图片只有字节，读不出正文。
 */
const READABLE_KINDS = new Set(["word", "excel", "slides", "pdf", "markdown", "text", "csv", "html", "email"]);

/** 取小写扩展名（带点）与该用哪种工具读它——file_search 与 library_browse 共用一份口径。 */
export function describeFileKind(originalName: string): { extension: string; kind: string; readable: boolean } {
  const match = /(\.[^./\\]+)$/.exec(originalName.trim());
  const extension = match?.[1]?.toLowerCase() ?? "";
  const kind = FILE_KIND_BY_EXTENSION[extension] ?? "file";
  return { extension, kind, readable: READABLE_KINDS.has(kind) };
}

/** 条目属于「产物」还是「资料」——与界面两个页签同一口径。 */
export function scopeLabelOf(sourceKind: string): { scope: "产物" | "资料"; scopeKey: "artifacts" | "library" } {
  const isArtifact = (ARTIFACT_SOURCE_KINDS as readonly string[]).includes(sourceKind);
  return isArtifact
    ? { scope: "产物", scopeKey: "artifacts" }
    : { scope: "资料", scopeKey: "library" };
}

/** 三条摄取链路开关（与 FileImportInput.pipelines 同形）。 */
export interface IngestPipelines {
  room: boolean;
  wiki: boolean;
  memory: boolean;
}

/**
 * 产物（agent-generated / artifact-imported）不进 Room 抽取链路。
 *
 * 为什么（fa-ts-eval 2026-11-23 实测）：Agent 生成的 TS 被当普通文件走 room 管线后，
 * 其中的**算术错误**（持股 10.00%，实为 11.11%）被抽取成 `room_entity_facts` 且 grade=fact——
 * 而同 Room 所有真实材料的事实都是 opinion 档。生成产物比真实材料"更可信"，下一次
 * 任何 Agent 读 Room 上下文就拿它当已确认事实，形成自我背书的闭环。
 * 产物本身仍归属 Room（roomSourceMemberships 不受影响，Room 里可见），只是不再被
 * 抽成事实/实体；memory 链路保留（它是"我们写过什么"的记忆，不是"事实"）。
 *
 * 对非产物来源原样透传；调用方未指定 pipelines 时也返回 undefined（走 ingest 策略层默认）。
 */
export function effectiveIngestPipelines(
  sourceKind: string,
  pipelines: IngestPipelines | undefined,
): IngestPipelines | undefined {
  if (!pipelines) return undefined;
  const isArtifact = (ARTIFACT_SOURCE_KINDS as readonly string[]).includes(sourceKind);
  if (!isArtifact) return pipelines;
  return { room: false, wiki: false, memory: pipelines.memory };
}

/**
 * 读侧守卫：从 room_entity_facts 查询里剔除"来源是产物文件"的事实行。
 *
 * 用法：在已 `leftJoin(fileEntries, and(eq(fileEntries.id, facts.sourceId), eq(facts.sourceKind, 'file'))))`
 * 的查询上 `.where(..., notFromArtifactFile(roomEntityFacts))`。
 *
 * 为什么写侧已堵（effectiveIngestPipelines）还要读侧再拦：① 存量——堵之前已回流的
 * 事实还在库里（2026-11-23 实测 10 条，含 grade=fact 的算术错误）；② 其他写入路径
 * （如 knowledge 内部重抽）可能绕过 files 入口。两道加起来才是防御纵深。
 * 行保留不删：永久删除由源文件删除级联负责，恢复免重抽。
 */
export function notFromArtifactFile(
  facts: typeof import("../../infrastructure/database/schema.js").roomEntityFacts,
): SQL {
  return or(
    ne(facts.sourceKind, "file"),
    isNull(fileEntries.id),
    notInArray(fileEntries.sourceKind, [...ARTIFACT_SOURCE_KINDS]),
  )!;
}
