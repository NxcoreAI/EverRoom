export const DOCUMENT_ARTIFACT_SCHEMA_VERSION = 2 as const;
export const DOCUMENT_PARSER_REVISION = "document-understanding@3";

export type CanonicalDocumentFormat =
  | "pdf" | "docx" | "xlsx" | "pptx" | "legacy-office"
  | "html" | "eml" | "text" | "csv" | "json" | "image";

export type DocumentBlockType =
  | "heading"
  | "paragraph"
  | "list-item"
  | "table"
  | "figure"
  | "chart"
  | "formula"
  | "header"
  | "footer";

export type DocumentEvidenceMethod = "native" | "text-layer" | "ocr" | "vlm" | "fused";

export interface DocumentEvidence {
  method: DocumentEvidenceMethod;
  nativeRef?: string;
  assetId?: string;
  /** 文字识别出来的块：在它所属的那张图里的位置，比例，0 到 1，原点在左上角。 */
  imageBox?: [number, number, number, number];
}

export interface CanonicalDocumentPage {
  pageNo: number;
  width: number | null;
  height: number | null;
  imageAssetId: string | null;
  renderStatus: "not-run" | "completed" | "failed";
  textLayerStatus: "present" | "absent" | "low-confidence" | "not-applicable";
  ocrStatus: "not-needed" | "not-run" | "completed" | "failed";
}

export interface CanonicalDocumentBlock {
  id: string;
  type: DocumentBlockType;
  pageNo: number | null;
  bbox: [number, number, number, number] | null;
  readingOrder: number;
  content: string;
  confidence: number;
  source: DocumentEvidence;
}

export interface CanonicalDocumentTableCell {
  row: number;
  column: number;
  rowSpan: number;
  columnSpan: number;
  content: string;
  nativeRef?: string;
  /** 这一格在页上的位置。PDF 的表有，别的格式没有。 */
  bbox?: [number, number, number, number] | null;
}

export interface CanonicalDocumentTable {
  id: string;
  pageNo: number | null;
  sheetName?: string;
  bbox: [number, number, number, number] | null;
  cells: CanonicalDocumentTableCell[];
  confidence: number;
  source: DocumentEvidence;
  /** 表头是第几行，从 0 数。 */
  headerRow?: number;
  /** 工作表是隐藏的。 */
  hidden?: boolean;
  /** PDF：这张表从这一页的第几行开始（从 1 数）。写整份文字时表放在这个位置。 */
  firstLine?: number;
  /** 这张表后面紧跟的那一块的阅读序号。找表题（表上面那一句话）用。 */
  precedesBlock?: number;
}

export interface CanonicalDocumentAsset {
  id: string;
  kind: "page-image" | "embedded-image" | "chart" | "attachment";
  pageNo: number | null;
  mime: string;
  contentHash: string | null;
  storageRef: string | null;
  sourceRef?: string;
}

export interface DocumentParseQuality {
  status: "complete" | "partial" | "failed";
  nativeTextCoverage: number;
  ocrCoverage: number;
  visualCoverage: number;
  requiresReview: boolean;
}

export interface CanonicalDocumentArtifact {
  schemaVersion: typeof DOCUMENT_ARTIFACT_SCHEMA_VERSION;
  document: {
    fileEntryId: string;
    fileVersionId: string;
    contentHash: string;
    filename: string;
    format: CanonicalDocumentFormat;
    parserRevision: string;
    visualRevision: string | null;
    visualModel: string | null;
  };
  pages: CanonicalDocumentPage[];
  blocks: CanonicalDocumentBlock[];
  tables: CanonicalDocumentTable[];
  assets: CanonicalDocumentAsset[];
  warnings: string[];
  quality: DocumentParseQuality;
}

export interface ParsedDocumentResult {
  id: string;
  artifact: CanonicalDocumentArtifact;
  markdown: string;
  deduplicated: boolean;
  createdAt: string;
  updatedAt: string;
}
