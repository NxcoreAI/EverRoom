/**
 * FA 资料整理与冲突核对的表：出处、冲突、定论、联网核对、整理记录、缺口标记。
 *
 * 只在本机，不进同步。内容的长相由 modules/fa-materials 管，这里只存 JSON 文本。
 * 单独一个文件，在 schema.ts 里整份转出去，这样不改 schema.ts 里别的表。
 */
import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

const createdAt = (name: string) => integer(name, { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date());

/** 出处：一个数据项在某份资料里出现的一处。编号按文件版本、位置、原文算，同一份文件重新整理时编号不变。 */
export const faMaterialEvidences = sqliteTable(
  "fa_material_evidences",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    fileEntryId: text("file_entry_id").notNull(),
    fileVersionId: text("file_version_id").notNull(),
    /** 数据项目录里的键；没归到目录里的写成“label:”加资料里的说法。 */
    itemKey: text("item_key").notNull(),
    itemName: text("item_name").notNull(),
    groupKey: text("group_key").notNull(),
    kind: text("kind", { enum: ["money", "percent", "count", "text", "date"] }).notNull(),
    /** 数值，换算到基础单位（元、个）。文本和日期类的值在 text 里。 */
    value: real("value"),
    unit: text("unit"),
    currency: text("currency"),
    text: text("text"),
    /** 归一后的期间：2024、2024H1、2024Q3、2024-01~2024-09、2024-06-30、TTM。认不出是空串。 */
    period: text("period").notNull().default(""),
    periodRaw: text("period_raw").notNull().default(""),
    basis: text("basis", { enum: ["actual", "forecast", "target", "unknown"] }).notNull().default("unknown"),
    /** 口径说明，几项用“ · ”连起来：付费 · 含税 · 经审计。 */
    caliber: text("caliber").notNull().default(""),
    /** 约数：约、超、近、区间。 */
    approx: integer("approx", { mode: "boolean" }).notNull().default(false),
    quote: text("quote").notNull(),
    labelRaw: text("label_raw").notNull().default(""),
    /** 来自正文、表格、图（识别出来的）、图表（文件里带的数据）。 */
    part: text("part", { enum: ["text", "table", "image", "chart"] }).notNull(),
    /** 原文位置：块或表格格子的编号，拿它能取回那一处。 */
    locator: text("locator").notNull(),
    /** 给人看的位置：第 3 页、Sheet1!B2、第 5 页的图。 */
    place: text("place").notNull().default(""),
    confidence: real("confidence").notNull().default(1),
    runId: text("run_id").notNull(),
    createdAt: createdAt("created_at"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    index("fa_material_evidences_room_item_idx").on(table.roomId, table.itemKey),
    index("fa_material_evidences_room_file_idx").on(table.roomId, table.fileEntryId),
    index("fa_material_evidences_run_idx").on(table.runId),
  ],
);

/** 冲突：同一个数据项有几处对不上。编号按涉及的出处分算，出处不变时编号不变。 */
export const faMaterialConflicts = sqliteTable(
  "fa_material_conflicts",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    itemKey: text("item_key").notNull(),
    itemName: text("item_name").notNull(),
    groupKey: text("group_key").notNull(),
    period: text("period").notNull().default(""),
    kind: text("kind", {
      enum: ["value", "caliber", "period", "unit", "text_table", "image_text", "arithmetic"],
    }).notNull(),
    title: text("title").notNull(),
    /** 一句话说清哪里对不上。 */
    summary: text("summary").notNull(),
    /** 明细：每一处的值、单位、期间、口径、出处。 */
    detail: text("detail", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    evidenceIds: text("evidence_ids", { mode: "json" }).$type<string[]>().notNull(),
    status: text("status", { enum: ["open", "resolved", "dismissed"] }).notNull().default("open"),
    inboxItemId: text("inbox_item_id"),
    /** 定论：选了哪一处或者填了什么、谁定的、什么时候定的。 */
    resolution: text("resolution", { mode: "json" }).$type<Record<string, unknown>>(),
    firstRunId: text("first_run_id").notNull(),
    lastRunId: text("last_run_id").notNull(),
    createdAt: createdAt("created_at"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    index("fa_material_conflicts_room_status_idx").on(table.roomId, table.status),
    index("fa_material_conflicts_room_item_idx").on(table.roomId, table.itemKey),
  ],
);

/** 定论：一个数据项某一期定下来用哪个数。还没定的是“要定的数字”，定了的是取数时的依据。 */
export const faMaterialDecisions = sqliteTable(
  "fa_material_decisions",
  {
    /** 项目、数据项、期间拼出来的编号，一项一期只有一条。 */
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    itemKey: text("item_key").notNull(),
    itemName: text("item_name").notNull(),
    groupKey: text("group_key").notNull(),
    period: text("period").notNull().default(""),
    status: text("status", { enum: ["pending", "decided"] }).notNull(),
    inboxItemId: text("inbox_item_id"),
    /** 选的是哪一处出处。自己填的值这里是空。 */
    evidenceId: text("evidence_id"),
    value: real("value"),
    unit: text("unit"),
    currency: text("currency"),
    text: text("text"),
    note: text("note").notNull().default(""),
    conflictId: text("conflict_id"),
    decidedBy: text("decided_by"),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
    createdAt: createdAt("created_at"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [index("fa_material_decisions_room_status_idx").on(table.roomId, table.status)],
);

/** 联网核对：网上查到的一个数和内部资料对照的结果。一行一个来源。 */
export const faMaterialWebChecks = sqliteTable(
  "fa_material_web_checks",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    /** 检索时用的主体名：公司名或机构名。出站的只有它。 */
    subject: text("subject").notNull(),
    itemKey: text("item_key").notNull(),
    itemName: text("item_name").notNull(),
    /** 一致、不一致、只有网上有、只有内部有。 */
    class: text("class", { enum: ["match", "mismatch", "web_only", "internal_only"] }).notNull(),
    webValue: text("web_value").notNull().default(""),
    internalValue: text("internal_value").notNull().default(""),
    evidenceIds: text("evidence_ids", { mode: "json" }).$type<string[]>().notNull().default([]),
    url: text("url"),
    title: text("title"),
    siteName: text("site_name"),
    quote: text("quote").notNull().default(""),
    publishedAt: text("published_at"),
    retrievedAt: text("retrieved_at").notNull(),
    createdAt: createdAt("created_at"),
  },
  (table) => [index("fa_material_web_checks_room_item_idx").on(table.roomId, table.itemKey)],
);

/** 整理记录：一个项目每整理一次留一行。 */
export const faMaterialRuns = sqliteTable(
  "fa_material_runs",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    status: text("status", { enum: ["queued", "running", "done", "failed"] }).notNull(),
    trigger: text("trigger", { enum: ["auto", "manual", "agent"] }).notNull().default("manual"),
    stats: text("stats", { mode: "json" }).$type<Record<string, unknown>>().notNull().default({}),
    error: text("error"),
    createdAt: createdAt("created_at"),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  },
  (table) => [index("fa_material_runs_room_idx").on(table.roomId, table.createdAt)],
);

/** 缺口标记：这一项确实没有，点过以后不再提醒。 */
export const faMaterialGapMarks = sqliteTable(
  "fa_material_gap_marks",
  {
    roomId: text("room_id").notNull(),
    key: text("key").notNull(),
    note: text("note").notNull().default(""),
    markedBy: text("marked_by").notNull().default(""),
    createdAt: createdAt("created_at"),
  },
  (table) => [uniqueIndex("fa_material_gap_marks_room_key_idx").on(table.roomId, table.key)],
);
