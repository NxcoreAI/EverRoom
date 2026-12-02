import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import type { FaDb } from "../src/modules/fa-data/rows.js";
import { accessOf, assertFaAccess, canClaimUnclaimed, claimDataFor, hasFaData, setActiveAccount } from "../src/modules/fa-data/ownership.js";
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

/** 记一条同事档案：认领资格要看它。 */
function seedProfile(db: ReturnType<typeof createFaWorkbenchDb>["db"], userId: string): void {
  (db as unknown as FaDb).run(sql`insert into fa_profiles (id, user_id, chinese_name, created_at, updated_at)
    values (${`row-${userId}`}, ${userId}, '刘安麒', ${Date.now()}, ${Date.now()})`);
}

/** 记一次云端同步的登录人：认领资格的另一个来源。 */
function seedRemoteRole(db: ReturnType<typeof createFaWorkbenchDb>["db"], userId: string): void {
  (db as unknown as FaDb).run(sql`insert into gateway_metadata (key, value, updated_at) values ('fa_sync.remote_role', ${JSON.stringify({ userId, role: 'super_admin' })}, ${Date.now()})`);
}

describe("本机 FA 数据归属", () => {
  it("全新空库也要登录；登录以后空库归这个账号", () => {
    const { db, cleanup } = fixture();
    try {
      expect(hasFaData(db)).toBe(false);
      // 没登录：空库也锁（用户定的“不登录不能用”）。
      expect(accessOf(db)).toMatchObject({ state: "login-required", canUse: false });
      setActiveAccount(db, "user-a");
      // 空库没有东西可隔离：谁先登录就记成谁的数据。
      expect(claimDataFor(db, "user-a")).toBe("user-a");
      expect(accessOf(db)).toMatchObject({ state: "fresh", canUse: true });
      seedFaData(db);
      expect(accessOf(db)).toMatchObject({ state: "mine", canUse: true, ownerUserId: "user-a", userId: "user-a" });
    } finally {
      cleanup();
    }
  });

  it("本机已有数据、没记过归属：锁住，任何账号登录都不放行（不能谁先登录就归谁）", () => {
    const { db, cleanup } = fixture();
    try {
      seedFaData(db);
      setActiveAccount(db, "user-a");
      // 老库升上来：有数据、没归属，登录了也锁着。
      expect(accessOf(db)).toMatchObject({ state: "unclaimed", canUse: false, ownerUserId: null });
      expect(() => assertFaAccess(db)).toThrow("本机数据还没对到账号");
      // 另一个账号登录：同样锁着，也不会被认领。
      setActiveAccount(db, "user-b");
      expect(accessOf(db)).toMatchObject({ state: "unclaimed", canUse: false });
    } finally {
      cleanup();
    }
  });

  it("认领资格：只有本机同事档案里有、或最近同步过的账号能认领", () => {
    const { db, cleanup } = fixture();
    try {
      seedFaData(db);
      seedProfile(db, "user-a");
      seedRemoteRole(db, "user-b");
      expect(canClaimUnclaimed(db, "user-a")).toBe(true);
      expect(canClaimUnclaimed(db, "user-b")).toBe(true);
      // 同事档案里没有、也没在这台机器同步过：对不上这份数据。
      expect(canClaimUnclaimed(db, "user-x")).toBe(false);
      // 对不上的账号调认领函数也拿不到归属。
      setActiveAccount(db, "user-x");
      expect(claimDataFor(db, "user-x")).toBeNull();
      expect(accessOf(db)).toMatchObject({ state: "unclaimed", canUse: false });
    } finally {
      cleanup();
    }
  });

  it("对得上的账号显式认领：记下归属，之后只有它能用", () => {
    const { db, cleanup } = fixture();
    try {
      seedFaData(db);
      seedProfile(db, "user-a");
      setActiveAccount(db, "user-a");
      expect(claimDataFor(db, "user-a")).toBe("user-a");
      expect(accessOf(db)).toMatchObject({ state: "mine", ownerUserId: "user-a", canUse: true });
      expect(() => assertFaAccess(db)).not.toThrow();
      // 换个账号：锁住。
      setActiveAccount(db, "user-b");
      expect(accessOf(db)).toMatchObject({ state: "other", canUse: false, ownerUserId: "user-a" });
      expect(() => assertFaAccess(db)).toThrow("本机数据属于其他账号");
    } finally {
      cleanup();
    }
  });

  it("登出：有主的数据要登录才能用", () => {
    const { db, cleanup } = fixture();
    try {
      seedFaData(db);
      seedProfile(db, "user-a");
      setActiveAccount(db, "user-a");
      claimDataFor(db, "user-a");
      setActiveAccount(db, null);
      expect(accessOf(db)).toMatchObject({ state: "login-required", canUse: false, ownerUserId: "user-a", userId: null });
      expect(() => assertFaAccess(db)).toThrow("请先登录账号");
    } finally {
      cleanup();
    }
  });

  it("数据删干净、归属记录还在：下一个登录的账号重新拿到归属", () => {
    const { db, cleanup } = fixture();
    try {
      seedFaData(db);
      setActiveAccount(db, "user-a");
      claimDataFor(db, "user-a");
      (db as unknown as FaDb).run(sql`delete from fa_projects`);
      setActiveAccount(db, "new-user");
      expect(accessOf(db)).toMatchObject({ state: "fresh", canUse: true });
      expect(claimDataFor(db, "new-user")).toBe("new-user");
      seedFaData(db);
      expect(accessOf(db)).toMatchObject({ state: "mine", ownerUserId: "new-user" });
    } finally {
      cleanup();
    }
  });
})