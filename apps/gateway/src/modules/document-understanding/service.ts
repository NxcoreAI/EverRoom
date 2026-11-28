import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { and, eq } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { fileEntries, parsedDocuments } from "../../infrastructure/database/schema.js";
import type { LocalOcr } from "../../infrastructure/local-ocr.js";
import type { FilesService } from "../files/service.js";
import type { DocumentOcrClient } from "../perception/vlm-client.js";
import { renderPdfPage, storePageAsset } from "./pdf.js";
import { readDocument } from "./readers/index.js";
import { supportedExtension } from "./readers/kinds.js";
import {
  DOCUMENT_ARTIFACT_SCHEMA_VERSION,
  DOCUMENT_PARSER_REVISION,
  type CanonicalDocumentArtifact,
  type ParsedDocumentResult,
} from "./types.js";

function dtoOf(row: typeof parsedDocuments.$inferSelect, deduplicated: boolean): ParsedDocumentResult {
  return {
    id: row.id,
    artifact: row.artifact as unknown as CanonicalDocumentArtifact,
    markdown: row.markdown,
    deduplicated,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export class DocumentUnderstandingService {
  private readonly parseInFlight = new Map<string, Promise<ParsedDocumentResult | null>>();

  constructor(
    private readonly db: GatewayDatabase,
    private readonly files: FilesService,
    private visual: DocumentOcrClient | null = null,
    private readonly dataDir: string | null = null,
    /** 随包的本机文字识别。图和扫描页靠它读字，不联网。 */
    private readonly localOcr: LocalOcr | null = null,
  ) {}

  replaceVisualProvider(visual: DocumentOcrClient | null): void {
    this.visual = visual;
  }

  supports(filename: string): boolean {
    return supportedExtension(extname(filename).slice(1));
  }

  get(fileVersionId: string): ParsedDocumentResult | null {
    const row = this.db.select().from(parsedDocuments)
      .where(and(
        eq(parsedDocuments.fileVersionId, fileVersionId),
        eq(parsedDocuments.parserRevision, DOCUMENT_PARSER_REVISION),
      )).get();
    return row ? dtoOf(row, true) : null;
  }

  markdownForFile(fileEntryId: string): string | null {
    const row = this.db.select({ markdown: parsedDocuments.markdown })
      .from(fileEntries)
      .innerJoin(parsedDocuments, and(
        eq(parsedDocuments.fileVersionId, fileEntries.currentVersionId),
        eq(parsedDocuments.parserRevision, DOCUMENT_PARSER_REVISION),
      ))
      .where(eq(fileEntries.id, fileEntryId))
      .get();
    return row?.markdown ?? null;
  }

  async parseVersion(fileEntryId: string, fileVersionId: string): Promise<ParsedDocumentResult | null> {
    const context = this.files.getVersionContext(fileEntryId, fileVersionId);
    if (!context) throw new Error("document_file_version_not_found");
    if (!this.supports(context.entry.originalName)) return null;
    const existing = this.get(fileVersionId);
    if (existing) return existing;

    const active = this.parseInFlight.get(fileVersionId);
    if (active) return active;
    const parsing = this.parseVersionOnce(fileEntryId, fileVersionId, context);
    this.parseInFlight.set(fileVersionId, parsing);
    try {
      return await parsing;
    } finally {
      if (this.parseInFlight.get(fileVersionId) === parsing) {
        this.parseInFlight.delete(fileVersionId);
      }
    }
  }

  /**
   * 读一份文件：页、块、表、图、整份文字。各种格式的读法在 readers/ 里。
   * 邮件的附件和压缩包里的文件不在这里入库，读的时候列在块里。
   */
  private async parseVersionOnce(
    fileEntryId: string,
    fileVersionId: string,
    context: NonNullable<ReturnType<FilesService["getVersionContext"]>>,
  ): Promise<ParsedDocumentResult> {
    const buffer = await readFile(context.storagePath);
    const reading = await readDocument({
      filename: context.entry.originalName,
      buffer,
      dataDir: this.dataDir,
      ocr: this.localOcr,
    });
    const warnings = [
      "page-rendering-not-run",
      reading.format === "pdf" ? "advanced-layout-analysis-not-run" : "layout-coordinates-not-available",
      "visual-analysis-not-run",
      ...(reading.format === "pdf" ? ["ocr-not-run"] : []),
      ...reading.warnings,
    ];
    const artifact: CanonicalDocumentArtifact = {
      schemaVersion: DOCUMENT_ARTIFACT_SCHEMA_VERSION,
      document: {
        fileEntryId,
        fileVersionId,
        contentHash: context.version.contentHash,
        filename: context.entry.originalName,
        format: reading.format,
        parserRevision: DOCUMENT_PARSER_REVISION,
        visualRevision: null,
        visualModel: null,
      },
      pages: reading.pages,
      blocks: reading.blocks,
      tables: reading.tables,
      assets: reading.assets,
      warnings,
      quality: {
        status: "partial",
        nativeTextCoverage: reading.pages.length > 0
          ? reading.pages.filter((page) => page.textLayerStatus === "present").length / reading.pages.length
          : reading.blocks.length > 0 ? 1 : 0,
        ocrCoverage: reading.pages.length > 0
          ? reading.pages.filter((page) => page.ocrStatus === "completed").length / reading.pages.length
          : 0,
        visualCoverage: 0,
        requiresReview: true,
      },
    };
    const now = new Date();
    const id = `pdoc-${randomUUID()}`;
    this.db.insert(parsedDocuments).values({
      id,
      fileVersionId,
      parserRevision: DOCUMENT_PARSER_REVISION,
      format: reading.format,
      artifact: artifact as unknown as Record<string, unknown>,
      markdown: reading.markdown,
      quality: artifact.quality as unknown as Record<string, unknown>,
      createdAt: now,
      updatedAt: now,
    }).onConflictDoNothing().run();
    const stored = this.get(fileVersionId);
    if (!stored) throw new Error("document_artifact_persist_failed");
    return { ...stored, deduplicated: stored.id !== id };
  }

  async analyzePdfVisuals(
    fileEntryId: string,
    fileVersionId: string,
    privacyPolicy: "local_only" | "external_vlm_allowed",
  ): Promise<ParsedDocumentResult> {
    if (privacyPolicy !== "external_vlm_allowed") throw new Error("document_external_vlm_not_allowed");
    if (!this.visual) throw new Error("vlm_not_configured");
    if (!this.dataDir) throw new Error("document_asset_store_not_configured");
    const parsed = await this.parseVersion(fileEntryId, fileVersionId);
    if (!parsed) throw new Error("document_format_not_supported");
    if (parsed.artifact.document.format !== "pdf") throw new Error("document_visual_ocr_pdf_only");
    const context = this.files.getVersionContext(fileEntryId, fileVersionId);
    if (!context) throw new Error("document_file_version_not_found");

    const buffer = await readFile(context.storagePath);
    const artifact = structuredClone(parsed.artifact);
    const visualRevision = "document-vlm-ocr@2";
    const sameVisualRevision = artifact.document.visualRevision === visualRevision
      && artifact.document.visualModel === this.visual.model;
    const candidates = artifact.pages.filter((page) =>
      !sameVisualRevision || page.ocrStatus !== "completed");
    if (sameVisualRevision && candidates.length === 0) {
      return { ...parsed, deduplicated: true };
    }
    const analyzedPages = new Set<number>(sameVisualRevision
      ? artifact.pages.filter((page) => page.ocrStatus === "completed").map((page) => page.pageNo)
      : []);
    const failedPages = new Set<number>();
    let readingOrder = artifact.blocks.reduce((maximum, block) => Math.max(maximum, block.readingOrder), 0);

    for (const page of candidates) {
      try {
        const image = await renderPdfPage(buffer, page.pageNo);
        const asset = await storePageAsset(this.dataDir, image, page.pageNo);
        artifact.assets = artifact.assets.filter((item) => item.pageNo !== page.pageNo || item.kind !== "page-image");
        artifact.assets.push(asset);
        page.imageAssetId = asset.id;
        page.renderStatus = "completed";
        const ocr = await this.visual.ocrDocumentPage({ buffer: image, mime: "image/png" });
        artifact.blocks = artifact.blocks.filter((block) =>
          block.pageNo !== page.pageNo || block.source.method !== "vlm");
        const ocrBlocks = ocr.blocks.length > 0 || !ocr.text
          ? ocr.blocks
          : [{
              type: "paragraph" as const,
              text: ocr.text,
              bbox: [0, 0, 1, 1] as [number, number, number, number],
              confidence: 0.5,
            }];
        for (const block of ocrBlocks) {
          readingOrder += 1;
          artifact.blocks.push({
            id: `block-${readingOrder}`,
            type: block.type,
            pageNo: page.pageNo,
            bbox: page.width !== null && page.height !== null
              ? [
                  block.bbox[0] * page.width,
                  block.bbox[1] * page.height,
                  block.bbox[2] * page.width,
                  block.bbox[3] * page.height,
                ]
              : null,
            readingOrder,
            content: block.text,
            confidence: block.confidence,
            source: {
              method: "vlm",
              assetId: asset.id,
              nativeRef: `vlm-ocr:${this.visual.model}:page:${page.pageNo}`,
            },
          });
        }
        page.ocrStatus = "completed";
        analyzedPages.add(page.pageNo);
      } catch {
        page.renderStatus = page.imageAssetId ? "completed" : "failed";
        page.ocrStatus = "failed";
        failedPages.add(page.pageNo);
      }
    }

    artifact.blocks.sort((left, right) =>
      (left.pageNo ?? Number.MAX_SAFE_INTEGER) - (right.pageNo ?? Number.MAX_SAFE_INTEGER)
      || left.readingOrder - right.readingOrder);
    artifact.blocks.forEach((block, index) => {
      block.readingOrder = index + 1;
      block.id = `block-${index + 1}`;
    });
    artifact.document.visualRevision = visualRevision;
    artifact.document.visualModel = this.visual.model;
    artifact.warnings = artifact.warnings.filter((warning) => ![
        "page-rendering-not-run",
        "visual-analysis-not-run",
        "ocr-not-run",
        "layout-coordinates-not-available",
        "advanced-layout-analysis-not-run",
        "visual-ocr-not-needed",
        "page-rendering-partial",
      "visual-ocr-partial-failure",
      ].includes(warning)
      && !warning.startsWith("visual-ocr-failed-pages:"));
    if (analyzedPages.size < artifact.pages.length) artifact.warnings.push("page-rendering-partial");
    if (failedPages.size > 0) {
      artifact.warnings.push("visual-ocr-partial-failure");
      artifact.warnings.push(`visual-ocr-failed-pages:${[...failedPages].sort((a, b) => a - b).join(",")}`);
    }
    artifact.warnings.push("advanced-layout-analysis-not-run");
    artifact.quality = {
      status: "partial",
      nativeTextCoverage: artifact.pages.length > 0
        ? artifact.pages.filter((page) => page.textLayerStatus === "present").length / artifact.pages.length
        : 0,
      ocrCoverage: artifact.pages.length > 0 ? analyzedPages.size / artifact.pages.length : 0,
      visualCoverage: artifact.pages.length > 0 ? analyzedPages.size / artifact.pages.length : 0,
      requiresReview: artifact.warnings.length > 0 || failedPages.size > 0,
    };
    const markdown = artifact.pages.map((page) => {
      const pageBlocks = artifact.blocks.filter((block) => block.pageNo === page.pageNo);
      const nativeBlocks = pageBlocks.filter((block) => block.source.method !== "vlm");
      const projectionBlocks = nativeBlocks.length > 0
        ? nativeBlocks
        : pageBlocks.filter((block) => block.source.method === "vlm");
      const content = projectionBlocks
        .map((block) => block.content)
        .join("\n\n");
      return `## 第 ${page.pageNo} 页${content ? `\n\n${content}` : ""}`;
    }).join("\n\n");
    const now = new Date();
    this.db.update(parsedDocuments).set({
      artifact: artifact as unknown as Record<string, unknown>,
      markdown,
      quality: artifact.quality as unknown as Record<string, unknown>,
      updatedAt: now,
    }).where(eq(parsedDocuments.id, parsed.id)).run();
    const stored = this.get(fileVersionId);
    if (!stored) throw new Error("document_artifact_persist_failed");
    return { ...stored, deduplicated: false };
  }
}
