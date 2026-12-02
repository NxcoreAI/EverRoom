import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type Database from "better-sqlite3";
import { createDatabase, type GatewayDatabase } from "../src/infrastructure/database/client.js";
import { contextRooms, rooms } from "../src/infrastructure/database/schema.js";
import type { FaWorkbenchEnv } from "../src/modules/fa-workbench/shared.js";

/**
 * FA 工作台测试的公共准备：临时数据库（跑全部迁移）、档案种子、固定时钟。
 * 不是测试文件：文件名不以 .test 结尾。
 */

/** 2026-11-25 11:20，Asia/Shanghai。 */
export const FA_TEST_NOW = new Date("2026-11-25T03:20:00Z");
export const FA_TEST_ENV: FaWorkbenchEnv = { now: () => FA_TEST_NOW, timezone: "Asia/Shanghai" };

const DAY_MS = 86_400_000;

export interface FaTestDb {
  db: GatewayDatabase;
  /** 同一个数据库文件上的连接，需要开事务的地方用。 */
  sqlite: { transaction: (work: () => void) => () => void };
  /** 同一个库的原始连接：断言表里的行、或在测试里造数据，绕开服务层。 */
  connection: Database.Database;
  cleanup: () => void;
}

export function createFaWorkbenchDb(): FaTestDb {
  const root = mkdtempSync(join(tmpdir(), "fa-workbench-test-"));
  const created = createDatabase(join(root, "gateway.sqlite"), resolve("drizzle"));
  return {
    db: created.db,
    sqlite: created.sqlite as unknown as { transaction: (work: () => void) => () => void },
    connection: created.sqlite,
    cleanup: () => {
      created.sqlite.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** 建一份档案：知识库 rooms 表与界面 context_rooms 表同编号，两张表都写。 */
export function seedRoom(
  db: GatewayDatabase,
  id: string,
  title: string,
  kind: "项目" | "机构" | "人物",
  options: { daysAgo?: number; summary?: string } = {},
): void {
  const at = new Date(FA_TEST_NOW.getTime() - (options.daysAgo ?? 10) * DAY_MS);
  db.insert(rooms).values({
    id, title, kind, origin: "user", summary: options.summary ?? null, createdAt: at, updatedAt: at,
  }).run();
  db.insert(contextRooms).values({ id, title, kind, data: {}, createdAt: at, updatedAt: at }).run();
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
