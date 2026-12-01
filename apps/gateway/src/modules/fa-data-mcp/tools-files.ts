/**
 * 文件类的工具：登记项目文件、分发、导出对接清单、看备份和导入备份。
 * 前三个要把文件写到用户电脑上，后两个要走备份导入的服务。依赖没给时这些工具不登记。
 */
import { mkdir, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { listTracklogForExport, buildTracklogWorkbook } from "../fa-data/tracklog-export.js";
import { resourceOf } from "../fa-data/resources.js";
import type { FaRow } from "../fa-data/rows.js";
import { watermarkPdf } from "../fa-data/watermark.js";
import { compactRow, failOf, recordInsightOf, resolveDealId, writeContextOf, type FaDataMcpDeps } from "./shared.js";
import { failure, type FaMcpResult } from "./result.js";
import { rejectGeneralOnly, rejectNonFaRun, scopeOf, type FaMcpCaller } from "./scope.js";
import { defineTool, enumeration, list, text, uuid } from "./tool.js";

const TO_PROJECT_CHAT = "写进某个项目的事，请用户到那个项目的对话里做。";
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const MAX_DISTRIBUTE = 50;

/** 谁刚看过哪一份备份。导入以前要先看过同一路径。 */
const previewed = new Map<string, { path: string; at: number }>();

/** 项目下的读：项目对话里只能看当前项目；别处给了编号就能看。 */
function readableDeal(deps: FaDataMcpDeps, caller: FaMcpCaller, given: unknown): { row: FaRow } | { failure: FaMcpResult } {
  const resolved = resolveDealId(deps, scopeOf(caller), given, writeContextOf(caller));
  if ("failure" in resolved) return resolved;
  try {
    return { row: deps.service.get("deals", resolved.value) };
  } catch (error) {
    return { failure: failOf(error, resourceOf("deals")) };
  }
}

/** 项目下的写：读得到，还要在能改的范围里。 */
function writableDeal(deps: FaDataMcpDeps, caller: FaMcpCaller, given: unknown): { row: FaRow } | { failure: FaMcpResult } {
  const deal = readableDeal(deps, caller, given);
  if ("failure" in deal) return deal;
  if (scopeOf(caller).mode === "general") return { failure: failure("scope_blocked", "总助手不改项目档案。", { hint: TO_PROJECT_CHAT }) };
  return deal;
}

/** 文件名里不能有斜杠和冒号。 */
function safeName(value: string): string {
  return value.replace(/[\\/:*?"<>|]/gu, "_").trim() || "未命名";
}

/** 同一个文件夹里已经有这个名字时，后面加 (2)、(3)。 */
async function unusedPath(directory: string, stem: string, extension: string): Promise<string> {
  for (let count = 1; count < 1000; count += 1) {
    const candidate = join(directory, `${stem}${count === 1 ? "" : ` (${String(count)})`}${extension}`);
    const exists = await stat(candidate).then(() => true, () => false);
    if (!exists) return candidate;
  }
  return join(directory, `${stem}-${String(Date.now())}${extension}`);
}

/** 文件名里带着类别就按它归，否则记成“其他”。和界面的做法一样。 */
function guessKind(name: string): string {
  const lower = name.toLowerCase();
  if (/teaser|匿名概要/u.test(lower)) return "teaser";
  if (/\bbp\b|(?<![a-z])bp(?![a-z])/u.test(lower)) return "bp";
  if (/deck|pitch/i.test(lower)) return "pitch_deck";
  return "other";
}

async function addDocument(deps: FaDataMcpDeps, caller: FaMcpCaller, args: Record<string, unknown>): Promise<FaMcpResult> {
  const offScope = rejectNonFaRun(caller);
  if (offScope) return offScope;
  const deal = writableDeal(deps, caller, args.deal_id);
  if ("failure" in deal) return deal.failure;
  const path = String(args.path).trim();
  if (!/\.pdf$/iu.test(path)) return failure("invalid_input", "只能登记 PDF 文件。", { field: "path" });
  const exists = await stat(path).then((info) => info.isFile(), () => false);
  if (!exists) return failure("invalid_input", "这台电脑上找不到这个文件。", { field: "path", hint: "请用户确认文件的完整路径。" });
  let fileId: string;
  try {
    fileId = (await deps.files!.importPdf({ path, roomId: String(deal.row.room_id) })).fileId;
  } catch (error) {
    return failure("failed", `文件没有存进文件库：${error instanceof Error ? error.message : String(error)}`, { field: "path" });
  }
  const originalName = basename(path);
  const fileName = typeof args.name === "string" && args.name.trim() ? args.name.trim() : originalName;
  const fields = {
    deal_id: String(deal.row.id),
    doc_type: typeof args.doc_type === "string" ? args.doc_type : guessKind(originalName),
    file_name: fileName,
    file_url: fileId,
  };
  try {
    const row = deps.service.create("deal_documents", fields, writeContextOf(caller));
    return { status: "ok", message: `已登记项目文件“${fileName}”。`, data: compactRow(resourceOf("deal_documents"), row) };
  } catch (error) {
    return failOf(error, resourceOf("deal_documents"));
  }
}

async function distribute(deps: FaDataMcpDeps, caller: FaMcpCaller, args: Record<string, unknown>): Promise<FaMcpResult> {
  const offScope = rejectNonFaRun(caller);
  if (offScope) return offScope;
  const resource = resourceOf("deal_documents");
  let document: FaRow;
  try {
    document = deps.service.get("deal_documents", String(args.document_id));
  } catch (error) {
    return failOf(error, resource);
  }
  const deal = writableDeal(deps, caller, document.deal_id);
  if ("failure" in deal) return deal.failure;
  const kind = String(document.doc_type);
  if (kind !== "teaser" && kind !== "bp") {
    return failure("invalid_input", "只能分发 Teaser 或 BP。", { field: "document_id", hint: "用 fa_list 给 resource deal_documents 和 filters {\"deal_id\":…} 找这两种文件。" });
  }
  const ids = [...new Set(args.tracklog_ids as string[])];
  const targets: Array<{ row: FaRow; firm: string }> = [];
  for (const id of ids) {
    let row: FaRow | undefined;
    try {
      row = deps.service.get("deal_tracklog", id);
    } catch (error) {
      return failOf(error, resourceOf("deal_tracklog"));
    }
    if (row.deal_id !== document.deal_id) return failure("invalid_input", "这条对接记录不属于这份文件所在的项目。", { field: "tracklog_ids", data: { tracklog_id: id } });
    const firm = String(deps.service.list("investment_firms", { id: String(row.firm_id) }).items[0]?.org_name ?? "机构");
    targets.push({ row, firm });
  }

  let original: Buffer;
  try {
    original = await deps.files!.readFile(String(document.file_url));
  } catch {
    return failure("not_found", "原文件读不出来了，可能已经被移走或删除。", { field: "document_id" });
  }
  const bytes = new Uint8Array(original.buffer, original.byteOffset, original.byteLength);
  const directory = join(deps.exportsDir!, safeName(String(deal.row.short_name)));
  await mkdir(directory, { recursive: true });
  const stem = String(document.file_name).replace(/\.pdf$/iu, "");
  const files: Array<{ firm: string; path: string }> = [];
  const logs: Array<{ document_id: string; watermark_text: string; recipient_type: string; firm_id: string; contact_id: string | null }> = [];
  for (const target of targets) {
    const watermarkText = `仅供${target.firm}参考`;
    const pdf = await watermarkPdf(bytes, watermarkText);
    const path = await unusedPath(directory, `${safeName(stem)}-${safeName(target.firm)}`, ".pdf");
    await writeFile(path, Buffer.from(pdf));
    files.push({ firm: target.firm, path });
    const contactId = target.row.contact_id;
    logs.push({
      document_id: String(document.id),
      watermark_text: watermarkText,
      recipient_type: "firm",
      firm_id: String(target.row.firm_id),
      contact_id: typeof contactId === "string" ? contactId : null,
    });
  }
  // 文件都存下来以后才记分发记录。记录一记，对接记录上对应的勾由规则打上。
  const context = writeContextOf(caller);
  const failed: Array<{ firm: string; message: string }> = [];
  for (const log of logs) {
    try {
      deps.service.create("watermark_logs", log, context);
    } catch (error) {
      failed.push({ firm: String(deps.service.list("investment_firms", { id: log.firm_id }).items[0]?.org_name ?? log.firm_id), message: error instanceof Error ? error.message : String(error) });
    }
  }
  const lead = `已给 ${String(files.length)} 家机构各存一份带水印的文件。`;
  if (failed.length > 0) {
    return { status: "partial", message: `${lead}有 ${String(failed.length)} 家的分发记录没有记上。`, data: { files, failed } };
  }
  recordInsightOf(deps, caller, String(document.deal_id), {
    kind: "file",
    title: `分发 ${String(document.file_name)}`,
    body: `发给 ${targets.map((target) => target.firm).join("、")}，带水印。`,
    documentId: String(document.id),
  });
  return { status: "ok", message: `${lead}分发记录已记上。`, data: { files, logged: logs.length } };
}

async function exportTracklog(deps: FaDataMcpDeps, caller: FaMcpCaller, args: Record<string, unknown>): Promise<FaMcpResult> {
  const deal = readableDeal(deps, caller, args.deal_id);
  if ("failure" in deal) return deal.failure;
  const followStatus = typeof args.follow_status === "string" && args.follow_status ? args.follow_status : undefined;
  const rows = listTracklogForExport(deps.service, String(deal.row.id), followStatus);
  if (rows.length === 0) return { status: "empty", message: "没有要导出的对接记录。" };
  const workbook = await buildTracklogWorkbook(deps.service, deal.row, rows);
  const directory = join(deps.exportsDir!, safeName(String(deal.row.short_name)));
  await mkdir(directory, { recursive: true });
  const day = localDay(deps.now());
  const path = await unusedPath(directory, `对接清单-${day}${followStatus ? `-${safeName(followStatus)}` : ""}`, ".xlsx");
  await writeFile(path, workbook);
  return { status: "ok", message: `已导出 ${String(rows.length)} 条对接记录。`, data: { path, rows: rows.length } };
}

/** 网关所在电脑上的日期，YYYYMMDD。 */
function localDay(date: Date): string {
  const pad = (part: number): string => String(part).padStart(2, "0");
  return `${String(date.getFullYear())}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

export function fileTools(deps: FaDataMcpDeps): ReturnType<typeof defineTool>[] {
  const tools: ReturnType<typeof defineTool>[] = [];
  if (deps.files) {
    tools.push(defineTool({
      name: "fa_document_add",
      title: "登记项目文件",
      description: "把用户电脑上的一份 PDF 登记成项目文件。只在用户给出文件路径时调用。",
      params: {
        deal_id: uuid("项目编号。项目对话里不用给。"),
        path: text("PDF 在用户电脑上的完整路径。"),
        doc_type: enumeration("文件种类。不给时按文件名认，认不出记为 other。", ["pitch_deck", "teaser", "bp", "other"]),
        name: text("显示的文件名。不给时用原文件名。"),
      },
      required: ["path"],
      additive: true,
      execute: async (args, caller) => addDocument(deps, caller, args),
    }));

    if (deps.exportsDir) {
      tools.push(defineTool({
        name: "fa_distribute",
        title: "分发文件",
        description: "给选中的机构各存一份带水印的项目文件，并记分发记录。对接记录上对应的勾和跟进状态会跟着变。文件存在应用数据目录的 fa-exports 下，返回保存的位置。",
        params: {
          document_id: uuid("项目文件的编号。要是一份 Teaser 或 BP。"),
          tracklog_ids: list("发给哪些机构：对接记录的编号。", uuid("对接记录的编号。"), { minItems: 1, maxItems: MAX_DISTRIBUTE }),
        },
        required: ["document_id", "tracklog_ids"],
        execute: async (args, caller) => distribute(deps, caller, args),
      }));
    }
  }
  if (deps.exportsDir) {
    tools.push(defineTool({
      name: "fa_export_tracklog",
      title: "导出对接清单",
      description: "把一个项目的对接记录导成 Excel 表，返回文件的位置。可以只导某一种跟进状态的。",
      params: {
        deal_id: uuid("项目编号。项目对话里不用给。"),
        follow_status: text("只导这种跟进状态的记录。不给就全部导。"),
      },
      execute: async (args, caller) => exportTracklog(deps, caller, args),
    }));
  }
  if (deps.backup) {
    tools.push(
      defineTool({
        name: "fa_import_preview",
        title: "查看备份内容",
        description: "看一份备份里有什么：每张表有多少行、能不能导入。只读。导入以前必须先调用它。",
        params: {
          path: text("备份文件在用户电脑上的完整路径。"),
        },
        required: ["path"],
        readOnly: true,
        generalOnly: true,
        execute: async (args, caller) => {
          const offScope = rejectNonFaRun(caller) ?? rejectGeneralOnly(caller);
          if (offScope) return offScope;
          const path = String(args.path).trim();
          try {
            const preview = await deps.backup!.preview(path);
            previewed.set(caller.sessionId, { path, at: Date.now() });
            return { status: "ok", message: "要看的就是这些。要导入就调 fa_import_run，给同一个路径。", data: preview };
          } catch (error) {
            return failure("invalid_input", `这份备份看不了：${error instanceof Error ? error.message : String(error)}`, { field: "path" });
          }
        },
      }),
      defineTool({
        name: "fa_import_run",
        title: "导入备份",
        description: "导入刚才用 fa_import_preview 看过的那份备份。只补本地没有的记录。",
        params: {
          path: text("备份文件的完整路径，要和刚才看过的是同一个。"),
        },
        required: ["path"],
        generalOnly: true,
        execute: async (args, caller) => {
          const offScope = rejectNonFaRun(caller) ?? rejectGeneralOnly(caller);
          if (offScope) return offScope;
          const path = String(args.path).trim();
          const seen = previewed.get(caller.sessionId);
          // 看过的那一份十分钟内有效。路径写错了不清掉看过的记录，改对了还能导。
          if (seen && Date.now() - seen.at > PREVIEW_TTL_MS) previewed.delete(caller.sessionId);
          if (!seen || seen.path !== path || Date.now() - seen.at > PREVIEW_TTL_MS) {
            return failure("preview_required", "导入以前要先看过这一份备份里有什么。这次没有导入。", {
              field: "path", hint: "先调 fa_import_preview 给同一个路径，把内容告诉用户，用户同意后再导入。",
            });
          }
          previewed.delete(caller.sessionId);
          try {
            const result = await deps.backup!.run(path);
            return { status: "ok", message: "导入完成。", data: result };
          } catch (error) {
            return failure("failed", `导入没有完成：${error instanceof Error ? error.message : String(error)}`, { field: "path" });
          }
        },
      }),
    );
  }
  return tools;
}

