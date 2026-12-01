/**
 * 会前简报导出：参会简报 → 真实 Word（走桌面 office-bridge 的生成引擎），
 * 需要 PDF 时再把那份 Word 转成 PDF（同一套渲染引擎），两份都进文件库。
 * 导出过的编号记回简报行，界面上显示“已导出”。
 */
import type { OfficeBridgeClient } from "../documents/capabilities/office-bridge-client.js";
import { errorMessage, FaMeetingError } from "./errors.js";
import { briefByEvent, updateBrief, type FaMeetingBriefRow } from "./store.js";
import type { FaMeetingBriefExports, FaMeetingReport, FaMeetingReportBlock } from "./types.js";
import type { FaMeetingParts } from "./brief-points.js";

export interface FaBriefExportParts extends FaMeetingParts {
  /** 桌面端注入才有。没有时如实报“导不出来”。 */
  readonly officeBridge: OfficeBridgeClient | null;
}

const esc = (value: string): string =>
  value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;");

const HTML_MAX = 400_000;

/** 一段怎么变成 HTML。只写 title/claims/text/questions 里有的东西，不多加。 */
function blockHtml(block: FaMeetingReportBlock): string {
  const title = `<h2>${esc(block.title)}</h2>`;
  if (block.kind === "paragraph") return `${title}<p>${esc(block.text ?? "")}</p>`;
  if (block.kind === "qa") {
    const rows = (block.questions ?? []).map((question, index) => {
      const answer = block.claims[index]?.text ?? "";
      return `<h3>${esc(question)}</h3><p>${esc(answer)}</p>`;
    });
    return `${title}${rows.join("")}`;
  }
  return `${title}<ul>${block.claims.map((claim) => `<li>${esc(claim.text)}</li>`).join("")}</ul>`;
}

export interface BriefHtmlInput {
  projectTitle: string;
  firmTitle: string;
  meetingTitle: string;
  meetingType: string;
  whenLabel: string;
  attendees: string[];
  opening: string;
  blocks: FaMeetingReportBlock[];
}

/** 参会简报整页 HTML。受限标签只用到 h1/h2/h3/p/ul/li，和 office_create 的规则一致。 */
export function briefHtml(input: BriefHtmlInput): string {
  const meta = [
    input.whenLabel ? `时间：${input.whenLabel}` : "",
    input.meetingType ? `类型：${input.meetingType}` : "",
    input.firmTitle ? `机构：${input.firmTitle}` : "",
    input.attendees.length > 0 ? `参会人：${input.attendees.join("、")}` : "",
  ].filter(Boolean);
  const parts = [
    `<h1>${esc(input.projectTitle || input.meetingTitle)}</h1>`,
    `<p>${meta.map(esc).join(" · ")}</p>`,
    input.opening ? `<blockquote><p>${esc(input.opening)}</p></blockquote>` : "",
    ...input.blocks.map(blockHtml),
  ].filter(Boolean);
  return parts.join("");
}

/** 文件名：项目 · 会前简报 · 日期.docx。文件名里不能有斜杠和冒号。 */
export function briefFileName(projectTitle: string, meetingTitle: string, day: string): string {
  const base = [projectTitle || meetingTitle || "会前简报", "会前简报", day].filter(Boolean).join(" · ");
  return `${base.replace(/[\\/:*?"<>|]/gu, "_").trim().slice(0, 100)}.docx`;
}

export interface BriefExportOutcome {
  docx: FaMeetingBriefExports["docx"];
  pdf: FaMeetingBriefExports["pdf"];
}

export class FaBriefExports {
  constructor(private readonly parts: FaBriefExportParts) {}

  /** 读导出记录。没导出过是 null。 */
  exportsOf(eventId: string): FaMeetingBriefExports {
    const row = briefByEvent(this.parts.deps.db, eventId);
    const saved = row?.exports as FaMeetingBriefExports | null | undefined;
    const one = (value: FaMeetingBriefExports["docx"]): FaMeetingBriefExports["docx"] =>
      value && typeof value.fileId === "string" && value.fileId ? value : null;
    return { docx: one(saved?.docx ?? null), pdf: one(saved?.pdf ?? null) };
  }

  private save(row: FaMeetingBriefRow, exports: FaMeetingBriefExports): void {
    updateBrief(this.parts.deps.db, row.id, { exports }, this.parts.now());
  }

  private rowOf(eventId: string): FaMeetingBriefRow {
    const row = briefByEvent(this.parts.deps.db, eventId);
    if (!row || (!row.report && !row.shareable)) throw new FaMeetingError("not_ready", "这份简报还没写出可以导出的内容。到会前 72 小时内会自动写，也可以先在简报里点“重写”。");
    return row;
  }

  /** 导出：没有 Word 就先生成 Word；要 PDF 就在 Word 的基础上转 PDF。各一份进文件库。 */
  async export(eventId: string, options: { pdf: boolean; title: string; projectTitle: string; meetingTitle: string; meetingType: string; whenLabel: string; attendees: string[]; day: string }): Promise<BriefExportOutcome> {
    if (!this.parts.officeBridge) throw new FaMeetingError("not_ready", "导出需要桌面端的 Word 引擎，现在用不了。");
    const row = this.rowOf(eventId);
    const report = row.report as FaMeetingReport | null;
    if (!report) throw new FaMeetingError("not_ready", "这份简报还没有可以导出的正文。");
    const html = briefHtml({
      projectTitle: options.projectTitle,
      firmTitle: "",
      meetingTitle: options.meetingTitle,
      meetingType: options.meetingType,
      whenLabel: options.whenLabel,
      attendees: options.attendees,
      opening: report.opening,
      blocks: report.blocks,
    });
    if (html.length > HTML_MAX) throw new FaMeetingError("invalid_input", "简报太长，导出的正文超过了 Word 引擎的长度上限。");

    let docx = this.exportsOf(eventId).docx;
    if (!docx) {
      let generated;
      try {
        generated = await this.parts.officeBridge.generate({
          title: options.title,
          html,
          roomId: null,
          fileName: briefFileName(options.projectTitle, options.meetingTitle, options.day),
          // 同一场会、同一份简报：重导就是版本更新，不会多一份。
          idempotencyKey: `fa-brief:${eventId}`,
        });
      } catch (error) {
        throw new FaMeetingError("not_ready", `Word 没生成出来：${errorMessage(error)}`);
      }
      if (!generated.fileEntryId) throw new FaMeetingError("not_ready", "Word 生成了，但没有进文件库。");
      docx = { fileId: generated.fileEntryId, originalName: generated.originalName, at: this.parts.now().toISOString() };
      this.save(row, { docx, pdf: this.exportsOf(eventId).pdf });
    }
    let pdf = this.exportsOf(eventId).pdf;
    if (options.pdf && !pdf) {
      try {
        const exported = await this.parts.officeBridge.exportPdf({ fileId: docx.fileId, roomId: null });
        pdf = { fileId: exported.fileId, originalName: exported.originalName, at: this.parts.now().toISOString() };
        this.save(row, { docx, pdf });
      } catch (error) {
        throw new FaMeetingError("not_ready", `Word 生成了，转成 PDF 时失败了：${errorMessage(error)}。可以先打开 Word 那一份。`);
      }
    }
    return { docx, pdf };
  }
}