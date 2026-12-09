import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** 去掉注释以后的语句数。 */
function statementCount(sql: string): number {
  return sql.replace(/--[^\n]*/g, "").split(";").map((part) => part.trim()).filter(Boolean).length;
}

/**
 * 0101 修过：一个文件里两条语句却没有分隔符，执行到第二条就失败。
 * 现在所有迁移按同一口径过一遍：多条语句的每个分号后面都要有 drizzle 的分隔标记。
 */
describe("迁移 SQL 的语句分隔", () => {
  it("多语句的迁移文件每条语句之间都有 --> statement-breakpoint", async () => {
    const dir = resolve("drizzle");
    const offenders: string[] = [];
    for (const file of await readdir(dir)) {
      if (!file.endsWith(".sql")) continue;
      const sql = await readFile(join(dir, file), "utf8");
      const statements = statementCount(sql);
      const breakpoints = sql.split("--> statement-breakpoint").length - 1;
      if (statements > 1 && breakpoints !== statements - 1) offenders.push(`${file}（${statements} 条语句，${breakpoints} 个分隔符）`);
    }
    expect(offenders).toEqual([]);
  });
});