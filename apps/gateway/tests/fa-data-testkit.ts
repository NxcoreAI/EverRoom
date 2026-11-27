import { ensureFaLocalData } from "../src/modules/fa-data/backfill.js";
import { FaDataError } from "../src/modules/fa-data/errors.js";
import type { FaRow } from "../src/modules/fa-data/rows.js";
import { FaDataService } from "../src/modules/fa-data/service.js";
import { createFaWorkbenchDb, seedRoom, type FaTestDb } from "./fa-workbench-testkit.js";

/**
 * FA 内容区接口测试的公共准备：临时数据库（跑全部迁移）、本地当前用户和选项表的预置、固定时钟。
 * 不是测试文件：文件名不以 .test 结尾。
 */

/** 2026-11-27 11:00，Asia/Shanghai。 */
export const FA_DATA_NOW = new Date("2026-11-27T03:00:00Z");

export interface FaDataDb extends FaTestDb {
  service: FaDataService;
  /** 建库时抄了多少行。空库里只有选项表的预置，这里都是 0。 */
  backfilled: ReturnType<typeof ensureFaLocalData>;
}

export function createFaDataDb(): FaDataDb {
  const test = createFaWorkbenchDb();
  const backfilled = ensureFaLocalData(test.db, FA_DATA_NOW);
  return { ...test, service: new FaDataService(test.db, () => FA_DATA_NOW), backfilled };
}

/** 建一个项目：先有项目的房间，再在接口上新增一行。extra 是要一起给的字段。 */
export function createProject(
  test: FaDataDb,
  roomId: string,
  title: string,
  extra: FaRow = {},
  context: { source?: "human" | "agent"; evidence?: unknown } = {},
): FaRow {
  seedRoom(test.db, roomId, title, "项目");
  return test.service.create("deals", { room_id: roomId, short_name: title, ...extra }, context);
}

/** 领域错误的代码；不是领域错误返回 undefined。 */
export function codeOf(error: unknown): string | undefined {
  return error instanceof FaDataError ? error.code : undefined;
}

/** 出错的列；不是领域错误、或者错误没有指明列时返回 undefined。 */
export function fieldOf(error: unknown): string | undefined {
  return error instanceof FaDataError ? error.field : undefined;
}
