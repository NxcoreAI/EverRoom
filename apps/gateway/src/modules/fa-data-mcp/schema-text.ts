/**
 * 字段说明的文字：分级加载的第二层。fa_schema 和 MCP 资源 fa://schema/<资源名> 都用它。
 * 列从资源登记表读，含义从字段字典读，可选的值和同事从当时的库里读。
 */
import { sql } from "drizzle-orm";
import type { FaColumn } from "../fa-data/resources.js";
import { columnOf, type FaResource } from "../fa-data/resources.js";
import { aboutOf, FA_RESOURCE_LABELS, kindLabel, noteOf, optionSourceOf, personColumnsOf, referencesOf } from "./dictionary.js";
import { faDbOf, type FaDataMcpDeps } from "./shared.js";

/** 一类值最多列这么多。 */
const LIST_LIMIT = 60;

function columnsOf(resource: FaResource): FaColumn[] {
  return [...resource.columns, ...(resource.ext?.columns ?? [])].filter((column) => column.name !== "record_id");
}

function optionValues(source: { readonly category: string } | { readonly values: readonly string[] }, deps: FaDataMcpDeps): string[] {
  if ("values" in source) return [...source.values];
  if (source.category === "__tracks__") {
    const rows = faDbOf(deps).all(sql`select name from fa_track_categories where parent_id is null or parent_id = 'N' order by sort_order, name`) as Array<{ name: string }>;
    return rows.map((row) => row.name);
  }
  return faDbOf(deps)
    .all(sql`select label from fa_custom_options where category = ${source.category} order by sort_order, label`)
    .map((row) => String((row as { label: unknown }).label ?? ""));
}

function cut(values: readonly string[]): string {
  const shown = values.slice(0, LIST_LIMIT).join("、");
  return values.length > LIST_LIMIT ? `${shown} 等 ${String(values.length)} 个` : shown;
}

/** 一类记录的字段说明。 */
export function schemaText(resource: FaResource, deps: FaDataMcpDeps): string {
  const lines: string[] = [];
  lines.push(`${FA_RESOURCE_LABELS[resource.name]}（${resource.name}）`);
  lines.push(`${aboutOf(resource.name)}。`);
  lines.push(`${resource.projectScoped ? "属于项目的记录。" : ""}${resource.readOnly ? "只能看，不能新增、修改、删除。" : "可以新增、修改、删除。"}`);
  lines.push("格式：日期写 YYYY-MM-DD；时间带时区，例如 2026-01-05T14:00:00+08:00；编号是 uuid。");

  const fields: string[] = [];
  const managed: string[] = [];
  for (const column of columnsOf(resource)) {
    if (column.managed && !resource.derived.includes(column.name)) {
      managed.push(column.name);
      continue;
    }
    const marks = [column.required ? "必填" : "", column.nullable ? "可为空" : ""].filter(Boolean).join(" ");
    fields.push(`- ${column.name} ${kindLabel(column.kind)}${marks ? ` ${marks}` : ""} ${noteOf(resource, column.name)}`.trim());
  }
  lines.push("字段（写的时候键用列名）：");
  lines.push(...fields);
  if (managed.length > 0) lines.push(`由服务填，不用给：${managed.join("、")}。`);

  lines.push(`能筛选的列（取相等的值）：${cut(resource.filters)}。`);
  if (resource.search.length > 0) lines.push(`能搜索的列（用 search）：${cut(resource.search)}。`);
  lines.push(`能排序的列（用 sort）：${cut(resource.sort)}。`);
  const ranged = [...new Set([...resource.filters, ...resource.sort])].filter((name) => {
    const kind = columnOf(resource, name)?.column.kind;
    return kind === "timestamp" || kind === "date";
  });
  if (ranged.length > 0) lines.push(`能按范围筛的列（列名加 _gte 不早于、_lte 不晚于）：${cut(ranged)}。`);

  const optionLines: string[] = [];
  for (const column of columnsOf(resource)) {
    const source = optionSourceOf(resource, column.name);
    if (!source) continue;
    const values = optionValues(source, deps);
    optionLines.push(`- ${column.name}：${values.length > 0 ? cut(values) : "（库里还没有可选的值，照用户给的原样写）"}`);
    if ("category" in source && source.category === "__tracks__") optionLines.push("  二级赛道用 fa_list 给 resource track_categories，按 parent_id 查。");
  }
  if (optionLines.length > 0) lines.push("可选的值：", ...optionLines);

  const persons = personColumnsOf(resource);
  if (persons.length > 0) {
    const rows = faDbOf(deps).all(sql`select id, chinese_name from fa_profiles order by created_at, id`) as Array<{ id: string; chinese_name: string | null }>;
    lines.push(`同事（这些列填同事的编号：${persons.join("、")}）：`);
    lines.push(...rows.map((row) => `- ${row.chinese_name?.trim() || "（没有名字）"}：${row.id}`));
  }

  const references = referencesOf(resource);
  if (references.length > 0) {
    lines.push(`关联：${references.map(({ column, target }) => `${column} 是${target === "__room__" ? "房间的编号" : `${FA_RESOURCE_LABELS[target]}（${target}）的编号`}`).join("；")}。`);
  }
  return lines.join("\n");
}
