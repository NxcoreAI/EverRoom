/**
 * 会前简报的工具：主助手能读一场会的参会简报，能把它导出成 Word / PDF 放进文件库。
 * 和界面上简报页的“导出 Word / 导出 PDF”走同一条网关服务，不另造一套。
 */
import type { FaMeetingService } from "../fa-meeting/service.js";
import { FaMeetingError } from "../fa-meeting/errors.js";
import { failure } from "./result.js";
import { rejectNonFaRun, type FaMcpCaller } from "./scope.js";
import { flag, text, defineTool } from "./tool.js";

const EVENT_ID = text("这场会的编号（日历里的一天会的 id）。用户说“明天上午那场会”时，先从 fa_list 的 calendar_events 里找到它。", { minLength: 1 });
const IS_EVENT = /^[A-Za-z0-9-]{1,64}$/u;

/** 会议模块的错误翻成工具结果，不抛。 */
function meetingFailure(error: unknown) {
  if (error instanceof FaMeetingError) {
    return failure(error.code === "not_found" ? "not_found" : "failed", error.message, {
      hint: error.code === "not_ready" ? "简报还没写出正文时，到会前 48 小时内会自动写；也可以请用户在简报页点重写。" : undefined,
    });
  }
  return failure("failed", error instanceof Error ? error.message : String(error));
}

export function briefTools(deps: { meeting: () => FaMeetingService | null }) {
  return [
    defineTool({
      name: "fa_meeting_brief",
      title: "读会前简报",
      description: "读一场会的会前简报：参会简报、对外版正文、导出过的 Word / PDF。会后整理不在这里。",
      params: { event_id: EVENT_ID },
      required: ["event_id"],
      readOnly: true,
      execute: async (args, caller: FaMcpCaller) => {
        const offScope = rejectNonFaRun(caller);
        if (offScope) return offScope;
        const meeting = deps.meeting();
        if (!meeting) return failure("failed", "会议服务现在用不了。");
        const eventId = String(args.event_id ?? "").trim();
        if (!IS_EVENT.test(eventId)) return failure("invalid_input", "会议编号不对。", { field: "event_id" });
        try {
          const brief = await meeting.brief(eventId);
          return {
            status: "ok",
            data: {
              meeting: brief.meeting,
              project: brief.project,
              firm: brief.firm,
              contact: brief.contact,
              points: brief.points,
              report: brief.report,
              exports: brief.exports,
            },
            hint: "report.state=ready 时把参会简报和对外版按原样讲给用户；对外版是给创始人看的正文。",
          };
        } catch (error) {
          return meetingFailure(error);
        }
      },
    }),
    defineTool({
      name: "fa_meeting_brief_export",
      title: "导出会前简报成 Word / PDF",
      description: "把一场会的参会简报导出成 Word，放进文件库；pdf=true 时再导出一份 PDF。导出过的不会重复生成。",
      params: { event_id: EVENT_ID, pdf: flag("是否同时导出 PDF。用户只要 Word 时省略。") },
      required: ["event_id"],
      additive: true,
      execute: async (args, caller: FaMcpCaller) => {
        const offScope = rejectNonFaRun(caller);
        if (offScope) return offScope;
        const meeting = deps.meeting();
        if (!meeting) return failure("failed", "会议服务现在用不了。");
        const eventId = String(args.event_id ?? "").trim();
        if (!IS_EVENT.test(eventId)) return failure("invalid_input", "会议编号不对。", { field: "event_id" });
        try {
          const exports = await meeting.exportBrief(eventId, { pdf: args.pdf === true });
          return {
            status: "ok",
            data: exports,
            hint: "两份都在文件库里；回复里告知文件名即可，不要重复导出。",
          };
        } catch (error) {
          return meetingFailure(error);
        }
      },
    }),
  ];
}