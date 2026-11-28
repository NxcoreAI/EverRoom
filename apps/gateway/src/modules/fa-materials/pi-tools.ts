/**
 * 主 Agent 的两个工具：写材料以前取核实结果；资料还没整理过时直接发起整理。
 *
 * fa_materials_check：一个项目现在定下来的数、还没定的冲突、缺的材料和数据。
 * fa_materials_organize：把这个项目的资料整理一遍（读文件、找数据、找冲突）。
 *
 * 工具行为上的规矩（动笔先核实、正文只用定论、缺口用占位）写在 agents/main/SYSTEM.md。
 */
import type { PiAgentRuntimeTool } from "@nxcore/agent-runtime-pi";
import { Type } from "@sinclair/typebox";
import { and, eq, isNull } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faDeals, faMaterialRuns, rooms } from "../../infrastructure/database/schema.js";
import type { FaMaterialsService } from "./service.js";
import { buildMaterialsSummary } from "./views.js";

export interface FaMaterialsToolDeps {
  db: GatewayDatabase;
  service: () => FaMaterialsService | null;
}

/** 用户口中的项目名或项目房间号 → 项目房间号。先按编号，再按名字（同名取最近更新的一个）。 */
export function resolveProjectRoom(db: GatewayDatabase, input: string): { roomId: string; title: string } | null {
  const key = input.trim();
  if (!key) return null;
  const byId = db.select({ id: rooms.id, title: rooms.title }).from(rooms)
    .where(and(eq(rooms.id, key), eq(rooms.kind, "项目"))).get();
  if (byId) return { roomId: byId.id, title: byId.title };
  const projects = db.select({ id: rooms.id, title: rooms.title, updatedAt: rooms.updatedAt }).from(rooms)
    .where(eq(rooms.kind, "项目")).all();
  const exact = projects.filter((room) => room.title === key).sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime())[0];
  if (exact) return { roomId: exact.id, title: exact.title };
  const contains = projects.filter((room) => room.title.includes(key) || key.includes(room.title)).sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime())[0];
  return contains ? { roomId: contains.id, title: contains.title } : null;
}

function displayValue(value: number | null, text: string | null, unit: string | null, currency: string | null, approx: boolean): string {
  if (text !== null) return text;
  if (value === null) return "";
  const shown = unit === "%" ? `${String(Number(value.toFixed(1)))}%`
    : currency && !["CNY", "元"].includes(currency) ? `${String(Number(value.toFixed(2)))} ${currency}`
    : `${String(Number(value.toFixed(2)))} ${unit ?? ""}`;
  return `${approx ? "约 " : ""}${shown.trim()}`;
}

/** 核实结果写成一段给助手读的文字。 */
export function materialsBrief(db: GatewayDatabase, roomId: string): { state: string; text: string } {
  const summary = buildMaterialsSummary(db, roomId);
  const deal = db.select({ currentStep: faDeals.currentStep }).from(faDeals)
    .where(and(eq(faDeals.projectRoomId, roomId), eq(faDeals.status, "active"), isNull(faDeals.deletedAt))).get();
  const lines: string[] = [];
  lines.push(`【项目】${summary.roomId}（整理状态：${summary.state === "never" ? "还没整理过" : summary.state === "ready" ? "已整理" : summary.state}；资料 ${String(summary.counts.files)} 份，出处 ${String(summary.counts.evidences)} 处，未决冲突 ${String(summary.counts.conflicts)} 处，缺口 ${String(summary.counts.gaps)} 个）`);
  const decided = summary.items.filter((item) => item.decided);
  lines.push(`【定论（正文里只写这些）】${decided.length} 项`);
  for (const item of decided.slice(0, 60)) {
    lines.push(`- ${item.itemName}${item.period ? `（${item.period}）` : ""}：${displayValue(item.value, item.text, item.unit, item.currency, false)}${item.decidedBy ? `（${item.decidedBy} 确认）` : ""}`);
  }
  const openConflicts = summary.conflicts.filter((conflict) => conflict.status === "open");
  lines.push(`【还没定的冲突（不写进正文，在回复里列出来等人定）】${openConflicts.length} 处`);
  for (const conflict of openConflicts.slice(0, 40)) {
    lines.push(`- ${conflict.title}：${conflict.summary}`);
  }
  const undecided = summary.items.filter((item) => !item.decided && item.hasConflict);
  if (undecided.length > 0) {
    lines.push(`【有冲突还没定论的数据项】${undecided.length} 项`);
    for (const item of undecided.slice(0, 20)) {
      lines.push(`- ${item.itemName}${item.period ? `（${item.period}）` : ""}：${item.sources.slice(0, 3).map((source) => `${displayValue(source.value, source.text, source.unit, source.currency, source.approx)}（${source.fileName}）`).join(" / ")}`);
    }
  }
  lines.push(`【该有而没有的（正文用【】占位）】${summary.gaps.length} 项`);
  for (const gap of summary.gaps.slice(0, 40)) lines.push(`- ${gap.title}（${gap.detail}）`);
  if (summary.web.length > 0) {
    const mismatches = summary.web.filter((check) => check.class === "mismatch");
    lines.push(`【联网核对：和公开信息对不上的】${mismatches.length} 条`);
    for (const check of mismatches.slice(0, 20)) lines.push(`- ${check.itemName}：内部 ${check.internalValue} / 网上 ${check.webValue}（${check.siteName ?? check.url ?? ""}）`);
  }
  void deal;
  return { state: summary.state, text: lines.join("\n") };
}

const ProjectRef = Type.Object({
  project: Type.String({ minLength: 1, maxLength: 200, description: "项目名或项目房间编号（roomId）" }),
}, { additionalProperties: false });

export function createFaMaterialsPiTools(deps: FaMaterialsToolDeps): PiAgentRuntimeTool[] {
  const check: PiAgentRuntimeTool = {
    name: "fa_materials_check",
    label: "取项目的资料核实结果（定论、没定的冲突、缺口）",
    description:
      "读一个项目的资料核实结果：已经定下来的数（人确认过的定论）、还没定的冲突、缺的材料和数据、联网核对对不上的地方。"
      + "写 BP、协议、尽调问答、会前简报等任何带项目数字的材料以前必须先调用它；正文里的项目数字只用定论，"
      + "还没定的冲突不写进正文、在回复里列出来，缺口用【】占位。"
      + "返回 state=never 说明这个项目还没整理过资料：改用 fa_materials_organize 先发起整理。",
    parameters: ProjectRef,
    executionMode: "sequential",
    execute: async (_input: unknown, params: Record<string, unknown>) => {
      const project = typeof params.project === "string" ? params.project : "";
      const room = resolveProjectRoom(deps.db, project);
      if (!room) throw new Error(`PROJECT_NOT_FOUND: 没有叫“${project}”的项目`);
      const brief = materialsBrief(deps.db, room.roomId);
      return { content: brief.text };
    },
  };
  const organize: PiAgentRuntimeTool = {
    name: "fa_materials_organize",
    label: "发起一个项目的资料整理",
    description:
      "把这个项目的资料整理一遍：读各个文件、找出数据和出处、找出对不上的地方、把要人定的放进“等你确认”。"
      + "fa_materials_check 返回 state=never 或资料刚更新过时用。整理要跑一会儿：先告诉用户已经在整理，不要干等；"
      + "需要马上用的数，先按材料原文写并说明哪些数还在核实。",
    parameters: ProjectRef,
    executionMode: "sequential",
    execute: async (_input: unknown, params: Record<string, unknown>) => {
      const project = typeof params.project === "string" ? params.project : "";
      const room = resolveProjectRoom(deps.db, project);
      if (!room) throw new Error(`PROJECT_NOT_FOUND: 没有叫“${project}”的项目`);
      const service = deps.service();
      if (!service) throw new Error("MATERIALS_SERVICE_UNAVAILABLE");
      const runId = service.schedule(room.roomId, "agent");
      void service.processJobs().catch(() => undefined);
      const run = deps.db.select().from(faMaterialRuns).where(eq(faMaterialRuns.id, runId)).get();
      return { content: `已在整理“${room.title}”的资料（任务 ${runId}，状态 ${run?.status ?? "queued"}）。整理完以后用 fa_materials_check 取结果。` };
    },
  };
  return [check, organize];
}