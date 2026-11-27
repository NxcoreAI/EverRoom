/**
 * 项目的资料：挂在项目名下的文档，加上知识库归到这个项目的文件（含网页剪藏）。
 *
 * 会议录音和项目之间没有关联记录，这里列不出来；会前简报是按需生成的，不落盘。
 */
import { inArray } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { fileEntries } from "../../infrastructure/database/schema.js";
import { roomDocumentsOf } from "./queries.js";
import { requireRoomOfKind } from "./shared.js";

export type FaMaterialKind = "doc" | "web" | "file";

export interface FaMaterialItem {
  kind: FaMaterialKind;
  id: string;
  title: string;
  /** 最近更新时间；清单按它倒序。 */
  at: string;
  /** 文档：来源（native 或 import）；文件：扩展名。 */
  detail: string | null;
}

/** 知识库归到某个 Room 名下的文件，形状同 KnowledgeService.listRoomFiles。 */
export interface FaRoomFileRow {
  id: string;
  originalName: string;
  sourceKind: string;
  uploadedAt: Date;
  updatedAt: Date;
}

export type FaRoomFileLister = (roomId: string) => FaRoomFileRow[];

const MATERIAL_LIMIT = 200;
const MARKDOWN_FILE_PATTERN = /\.(?:md|markdown)$/i;

export function buildProjectMaterials(
  db: GatewayDatabase,
  projectRoomId: string,
  listRoomFiles?: FaRoomFileLister,
): { items: FaMaterialItem[] } {
  requireRoomOfKind(db, projectRoomId, "项目");
  const documents = roomDocumentsOf(db, projectRoomId);
  const items: FaMaterialItem[] = documents.map((doc) => ({
    kind: "doc" as const,
    id: doc.documentId,
    title: doc.title,
    at: doc.updatedAt.toISOString(),
    detail: doc.origin,
  }));

  // 已转成文档的 md 原件不再列（与 Room 资料页"同名文档在则隐藏原件"同一条规则）。
  const documentTitles = new Set(documents.map((doc) => doc.title));
  const files = (listRoomFiles?.(projectRoomId) ?? []).filter((file) => !(
    MARKDOWN_FILE_PATTERN.test(file.originalName)
    && documentTitles.has(file.originalName.replace(MARKDOWN_FILE_PATTERN, "").trim())
  ));
  if (files.length > 0) {
    const extensions = new Map(
      db.select({ id: fileEntries.id, extension: fileEntries.extension })
        .from(fileEntries).where(inArray(fileEntries.id, files.map((file) => file.id))).all()
        .map((row) => [row.id, row.extension]),
    );
    for (const file of files) {
      const extension = extensions.get(file.id);
      items.push({
        kind: file.sourceKind === "web-clipper" ? "web" : "file",
        id: file.id,
        title: file.originalName,
        at: file.updatedAt.toISOString(),
        detail: extension ? extension.replace(/^\./, "").toUpperCase() : null,
      });
    }
  }

  items.sort((a, b) => b.at.localeCompare(a.at));
  return { items: items.slice(0, MATERIAL_LIMIT) };
}
