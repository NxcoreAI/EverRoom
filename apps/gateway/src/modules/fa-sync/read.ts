import { sql } from "drizzle-orm";
import { resourceOf, tableName } from "../fa-data/resources.js";
import { toApiRow, type FaDb, type FaRow } from "../fa-data/rows.js";

/** 一张本地表全部的行，接口上的形状（下划线列名、时间 ISO），给首次推送用。 */
export function selectResourceAll(db: FaDb, resource: string): FaRow[] {
  const def = resourceOf(resource);
  const base = db.all(sql`select * from ${sql.identifier(tableName(def.table))}`) as Record<string, unknown>[];
  const extById = new Map<string, Record<string, unknown>>();
  if (def.ext) {
    for (const row of db.all(sql`select * from ${sql.identifier(tableName(def.ext.table))}`) as Record<string, unknown>[]) {
      extById.set(String(row.record_id), row);
    }
  }
  return base.map((row) => toApiRow(def, row, extById.get(String(row.id)) ?? null));
}