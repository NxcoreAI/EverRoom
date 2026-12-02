import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import type { FaDb } from "../src/modules/fa-data/rows.js";
import { accessOf, assertFaAccess, claimDataFor, hasFaData, setActiveAccount } from "../src/modules/fa-data/ownership.js";
import { createFaWorkbenchDb } from "./fa-workbench-testkit.js";

/**
 * 本机 FA 数据归属：用户定的规则是“不登录不能用、账号之间隔离”。
 * 用跑全部迁移的临时库，和产品里同一套表结构。
 */

function fixture(): { db: ReturnType<typeof createFaWorkbenchDb>["db"]; cleanup(): void } {
  const test = createFaWorkbenchDb();
  return { db: test.db, cleanup: test.cleanup };
}

/** 造一条 FA 业务数据：归属判断只看 FA 自己的表。 */
function seedFaData(db: ReturnType<typeof createFaWorkbenchDb>["db"], id = "p1"): void {
  (db as unknown as FaDb).run(sql`insert into fa_projects (id, short_name, room_id, status, created_by, created_at, updated_at)
    values (${id}, '测试项目', ${`room-${id}`}, 'Leads', ${id}, ${Date.now()}, ${Date.now()})`);
}

describe("本机 FA 数据归属", () => {
  it("全新空库也要登录；第一个登录的账号开始用，写出数据就归它", () => {
    const { db, cleanup } = fixture();
    try {
      expect(hasFaData(db)).toBe(false);
      // 没登录：空库也锁（用户定的“不登录不能用”）。
      expect(accessOf(db)).toMatchObject({ state: "login-required", canUse: false });
      setActiveAccount(db, "user-a");
      // 空库不锁：没有东西可隔离，谁先写出数据就归谁。
      expect(claimDataFor(db, "user-a")).toBe("user-a");
      expect(accessOf(db)).toMatchObject({ state: "fresh", canUse: true });
      seedFaData(db);
      expect(claimDataFor(db, "user-a")).toBe("user-a");
      expect(accessOf(db)).toMatchObject({ state: "mine", canUse: true, ownerUserId: "user-a", userId: "user-a" });
    } finally {
      cleanup();
    }
  });

  it("本机已有数据、没记过归属：登录的账号激活它，写数据时记下归属", () => {
    const { db, cleanup } = fixture();
    try {
      seedFaData(db);
      setActiveAccount(db, "user-a");
      // 老库升上来：登录了就能用，归属还没记。
      expect(accessOf(db)).toMatchObject({ state: "unclaimed", canUse: true, ownerUserId: null });
      expect(() => assertFaAccess(db)).not.toThrow();
      expect(claimDataFor(db, "user-a")).toBe("user-a");
      expect(accessOf(db)).toMatchObject({ state: "mine", ownerUserId: "user-a" });
    } finally {
      cleanup();
    }
  });

  it("换账号登录：数据锁住，写被拦住，归属不变；登录回原账号就恢复", () => {
    const { db, cleanup } = fixture();
    try {
      seedFaData(db);
      setActiveAccount(db, "user-a");
      claimDataFor(db, "user-a");
      setActiveAccount(db, "user-b");
      expect(accessOf(db)).toMatchObject({ state: "other", canUse: false, ownerUserId: "user-a", userId: "user-b" });
      expect(() => assertFaAccess(db)).toThrow("本机数据属于其他账号");
      setActiveAccount(db, "user-a");
      expect(() => assertFaAccess(db)).not.toThrow();
    } finally {
      cleanup();
    }
  });

  it("登出：有主的数据要登录才能用", () => {
    const { db, cleanup } = fixture();
    try {
      seedFaData(db);
      setActiveAccount(db, "user-a");
      claimDataFor(db, "user-a");
      setActiveAccount(db, null);
      expect(accessOf(db)).toMatchObject({ state: "login-required", canUse: false, ownerUserId: "user-a", userId: null });
      expect(() => assertFaAccess(db)).toThrow("请先登录账号");
    } finally {
      cleanup();
    }
  });

  it("有数据、没记归属：登录后第一次写数据就记下归属", () => {
    const { db, cleanup } = fixture();
    try {
      seedFaData(db);
      setActiveAccount(db, "same-account");
      expect(accessOf(db)).toMatchObject({ state: "unclaimed", canUse: true });
      expect(() => assertFaAccess(db)).not.toThrow();
      expect(claimDataFor(db, "same-account")).toBe("same-account");
      expect(accessOf(db)).toMatchObject({ state: "mine", ownerUserId: "same-account" });
    } finally {
      cleanup();
    }
  });
})
