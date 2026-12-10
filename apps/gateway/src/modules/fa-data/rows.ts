/**
 * 读一行、写一行的底层做法。接口上一律是 API 形式的行（FaRow）：时间是 ISO 字符串，真假是 true/false。
 * 库里的形式只在这个文件里出现。
 */
import { sql, type SQL } from "drizzle-orm";
import { identifier, tableName, type FaColumn, type FaResource } from "./resources.js";
import { toApiValue, toDbValue } from "./values.js";
import { storedInYuan, yuanInStorage } from "./money.js";
import { withCard } from "./call-report-note.js";

export type FaRow = Record<string, unknown>;
type RawRow = Record<string, unknown>;

function toApi(columns: readonly FaColumn[], raw: RawRow): FaRow {
  const row: FaRow = {};
  for (const column of columns) row[column.name] = toApiValue(column.kind, raw[column.name] ?? null);
  return row;
}

/** 库里的两行（基础表一行、扩展表一行）并成接口上的一行，再补上计算列。 */
export function toApiRow(resource: FaResource, base: RawRow, ext: RawRow | null): FaRow {
  const row = toApi(resource.columns, base);
  for (const column of resource.ext?.columns ?? []) {
    if (column.name !== "record_id") row[column.name] = toApiValue(column.kind, ext?.[column.name] ?? null);
  }
  if (resource.derived.includes("fa_fee")) {
    row.fa_fee = Math.round(((row.investment_amount as number | null) ?? 0) * ((row.fee_rate as number | null) ?? 0)) / 100;
  }
  // 记为万元的金额列，接口上一律换成元：界面、助手、同步都按元读，不用各自再记一遍单位。
  for (const column of resource.columns) {
    const value = row[column.name];
    if (typeof value !== "number") continue;
    const inYuan = storedInYuan(resource.name, column.name, value);
    if (inYuan !== value) row[column.name] = inYuan;
  }
  // 立项评估的判断卡：结论、三条理由、风险、决定日期存在备注列里，接口上拆成单独的字段。
  const shaped = resource.derived.includes("review_card") ? withCard(row) : row;
  return shaped;
}

/** 接口上的值转成库里的值，只收这几列里、调用方给了的。金额列按登记表换回旧库的记法。 */
export function dbValuesOf(columns: readonly FaColumn[], values: FaRow, resource?: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const column of columns) {
    if (Object.hasOwn(values, column.name)) {
      const dbValue = toDbValue(column.kind, values[column.name]);
      out[column.name] = resource ? yuanInStorage(resource, column.name, dbValue) : dbValue;
    }
  }
  return out;
}

/** 最小的一组执行方法：网关的连接和事务都满足。 */
export interface FaDb {
  run(query: SQL): unknown;
  get(query: SQL): unknown;
  all(query: SQL): unknown[];
}

export function selectById(db: FaDb, resource: FaResource, id: string): FaRow | null {
  const base = db.get(sql`select * from ${identifier(tableName(resource.table))} where id = ${id}`) as RawRow | undefined;
  if (!base) return null;
  const ext = resource.ext
    ? (db.get(sql`select * from ${identifier(tableName(resource.ext.table))} where record_id = ${id}`) as RawRow | undefined) ?? null
    : null;
  return toApiRow(resource, base, ext);
}

/** 按条件取一行。where 是调用方拼好的条件，只用来按编号和外键找，不带模糊匹配。 */
export function selectWhere(db: FaDb, resource: FaResource, where: SQL): FaRow | null {
  const base = db.get(sql`select * from ${identifier(tableName(resource.table))} where ${where}`) as RawRow | undefined;
  if (!base) return null;
  const id = String(base.id);
  const ext = resource.ext
    ? (db.get(sql`select * from ${identifier(tableName(resource.ext.table))} where record_id = ${id}`) as RawRow | undefined) ?? null
    : null;
  return toApiRow(resource, base, ext);
}

/** 按条件取多行，返回接口上的形式。order 由调用方给，只用登记过的列。 */
export function selectAllWhere(db: FaDb, resource: FaResource, where: SQL): FaRow[] {
  const base = db.all(sql`select * from ${identifier(tableName(resource.table))} where ${where}`) as RawRow[];
  return joinExt(db, resource, base);
}

function joinExt(db: FaDb, resource: FaResource, base: RawRow[]): FaRow[] {
  const ids = base.map((row) => String(row.id));
  const extById = new Map<string, RawRow>();
  if (resource.ext && ids.length > 0) {
    const rows = db.all(sql`select * from ${identifier(tableName(resource.ext.table))} where record_id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`) as RawRow[];
    for (const row of rows) extById.set(String(row.record_id), row);
  }
  return base.map((row) => toApiRow(resource, row, extById.get(String(row.id)) ?? null));
}

/** 写扩展表的那一行：有就改，没有就补一行。values 是接口上的形式。没有给扩展列就什么都不做，不建空行。 */
function writeExt(db: FaDb, resource: FaResource, id: string, values: FaRow): void {
  if (!resource.ext) return;
  const extra = dbValuesOf(resource.ext.columns, values);
  const names = Object.keys(extra);
  if (names.length === 0) return;
  const table = identifier(tableName(resource.ext.table));
  const assignments = sql.join(names.map((name) => sql`${identifier(name)} = ${extra[name]}`), sql`, `);
  if (db.get(sql`select 1 from ${table} where record_id = ${id}`) !== undefined) {
    db.run(sql`update ${table} set ${assignments} where record_id = ${id}`);
    return;
  }
  db.run(sql`insert into ${table} (record_id, ${sql.join(names.map(identifier), sql`, `)}) values (${id}, ${sql.join(names.map((name) => sql`${extra[name]}`), sql`, `)})`);
}

/** 新增一行。values 是接口上的形式，要包含编号和由服务填的那几列。 */
export function insertRow(db: FaDb, resource: FaResource, values: FaRow): void {
  const base = dbValuesOf(resource.columns, values, resource.name);
  const names = Object.keys(base);
  db.run(sql`insert into ${identifier(tableName(resource.table))} (${sql.join(names.map(identifier), sql`, `)}) values (${sql.join(names.map((name) => sql`${base[name]}`), sql`, `)})`);
  writeExt(db, resource, String(values.id), values);
}

/** 改一行。patch 是接口上的形式；基础列和扩展列分开改。 */
export function updateRow(db: FaDb, resource: FaResource, id: string, patch: FaRow): void {
  const base = dbValuesOf(resource.columns, patch, resource.name);
  const names = Object.keys(base);
  if (names.length > 0) {
    db.run(sql`update ${identifier(tableName(resource.table))} set ${sql.join(names.map((name) => sql`${identifier(name)} = ${base[name]}`), sql`, `)} where id = ${id}`);
  }
  writeExt(db, resource, id, patch);
}

export function deleteRow(db: FaDb, resource: FaResource, id: string): void {
  db.run(sql`delete from ${identifier(tableName(resource.table))} where id = ${id}`);
  if (resource.ext) db.run(sql`delete from ${identifier(tableName(resource.ext.table))} where record_id = ${id}`);
}
