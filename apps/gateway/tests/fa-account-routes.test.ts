import Fastify from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { gatewayMetadata } from "../src/infrastructure/database/schema.js";
import { faAccountRoutes } from "../src/modules/fa-data/account-routes.js";
import type { FaDb } from "../src/modules/fa-data/rows.js";
import { accessOf, claimDataFor, dataOwnerOf } from "../src/modules/fa-data/ownership.js";
import { createFaWorkbenchDb } from "./fa-workbench-testkit.js";

/** 造一条 FA 业务数据：没有数据时归属不算数，所以测归属先得有数据。 */
function seedProject(db: Parameters<typeof accessOf>[0]): void {
  (db as unknown as FaDb).run(sql`insert into fa_projects (id, short_name, room_id, status, created_by, created_at, updated_at)
    values ('p1', '测试项目', 'room-p1', 'Leads', 'p1', ${Date.now()}, ${Date.now()})`);
}

/** 记一条同事档案：显式认领要看它。 */
function seedProfile(db: Parameters<typeof accessOf>[0], userId: string): void {
  (db as unknown as FaDb).run(sql`insert into fa_profiles (id, user_id, chinese_name, created_at, updated_at)
    values (${`row-${userId}`}, ${userId}, '刘安麒', ${Date.now()}, ${Date.now()})`);
}

/** 账号归属接口：桌面端登录、登出时把“现在是谁”交给网关，设置页和内容区读它；认领要显式确认。 */

async function setup() {
  const test = createFaWorkbenchDb();
  const app = Fastify().withTypeProvider<TypeBoxTypeProvider>();
  await app.register(faAccountRoutes(test.db));
  await app.ready();
  return { test, app };
}

describe("FA 账号归属接口", () => {
  it("交来账号：有数据、没记归属时锁住，不自动认领；显式认领以后才有主人", async () => {
    const { test, app } = await setup();
    try {
      seedProject(test.db);
      seedProfile(test.db, "user-a");
      const set = await app.inject({ method: "POST", url: "/v1/fa/account", payload: { userId: "user-a" } });
      expect(set.statusCode).toBe(200);
      // 有数据、没归属：登录不自动认领，数据锁着。
      expect(set.json().data).toMatchObject({ state: "unclaimed", userId: "user-a", ownerUserId: null, canUse: false });

      const claimed = await app.inject({ method: "POST", url: "/v1/fa/account/claim", payload: { userId: "user-a" } });
      expect(claimed.statusCode).toBe(200);
      expect(claimed.json().data).toMatchObject({ state: "mine", userId: "user-a", ownerUserId: "user-a", canUse: true });

      const read = await app.inject({ method: "GET", url: "/v1/fa/account/ownership" });
      expect(read.statusCode).toBe(200);
      expect(read.json().data).toMatchObject({ state: "mine", userId: "user-a", ownerUserId: "user-a", canUse: true });
      expect(dataOwnerOf(test.db)).toBe("user-a");
    } finally {
      await app.close();
      test.cleanup();
    }
  });

  it("不认识这份数据的账号不能认领", async () => {
    const { test, app } = await setup();
    try {
      seedProject(test.db);
      seedProfile(test.db, "user-a");
      await app.inject({ method: "POST", url: "/v1/fa/account", payload: { userId: "user-x" } });
      const claimed = await app.inject({ method: "POST", url: "/v1/fa/account/claim", payload: { userId: "user-x" } });
      expect(claimed.statusCode).toBe(403);
      expect(claimed.json()).toMatchObject({ error: "forbidden" });
      expect(dataOwnerOf(test.db)).toBe(null);
    } finally {
      await app.close();
      test.cleanup();
    }
  });

  it("认领只能用当前登录的账号", async () => {
    const { test, app } = await setup();
    try {
      seedProject(test.db);
      seedProfile(test.db, "user-a");
      await app.inject({ method: "POST", url: "/v1/fa/account", payload: { userId: "user-a" } });
      const claimed = await app.inject({ method: "POST", url: "/v1/fa/account/claim", payload: { userId: "user-b" } });
      expect(claimed.statusCode).toBe(403);
      expect(dataOwnerOf(test.db)).toBe(null);
    } finally {
      await app.close();
      test.cleanup();
    }
  });

  it("换个账号登录：归属不变，数据锁住", async () => {
    const { test, app } = await setup();
    try {
      seedProject(test.db);
      seedProfile(test.db, "user-a");
      await app.inject({ method: "POST", url: "/v1/fa/account", payload: { userId: "user-a" } });
      await app.inject({ method: "POST", url: "/v1/fa/account/claim", payload: { userId: "user-a" } });
      const other = await app.inject({ method: "POST", url: "/v1/fa/account", payload: { userId: "user-b" } });
      expect(other.json().data).toMatchObject({ state: "other", userId: "user-b", ownerUserId: "user-a", canUse: false });
    } finally {
      await app.close();
      test.cleanup();
    }
  });

  it("登出：传 null 清掉当前账号，数据要登录才能用", async () => {
    const { test, app } = await setup();
    try {
      seedProject(test.db);
      seedProfile(test.db, "user-a");
      await app.inject({ method: "POST", url: "/v1/fa/account", payload: { userId: "user-a" } });
      await app.inject({ method: "POST", url: "/v1/fa/account/claim", payload: { userId: "user-a" } });
      const cleared = await app.inject({ method: "POST", url: "/v1/fa/account", payload: { userId: null } });
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json().data).toMatchObject({ state: "login-required", userId: null, ownerUserId: "user-a", canUse: false });
    } finally {
      await app.close();
      test.cleanup();
    }
  });

  it("删过本机数据以后（数据一条不剩），下一个登录的账号重新拿到归属", async () => {
    const { test, app } = await setup();
    try {
      // 数据删干净、归属记录还在（删库时没连归属一起删的边角）：空库归属不算数，
      // 谁先登录就先记到谁名下。
      await test.db.insert(gatewayMetadata).values({ key: "fa_data_owner", value: "old-user" });
      expect(dataOwnerOf(test.db)).toBe("old-user");
      // 空库时 accessOf 按 fresh 处理，不看旧归属。
      expect(accessOf(test.db, "new-user")).toMatchObject({ state: "fresh", canUse: true });
      await app.inject({ method: "POST", url: "/v1/fa/account", payload: { userId: "new-user" } });
      expect(claimDataFor(test.db, "new-user")).toBe("new-user");
      const row = (await test.db.select().from(gatewayMetadata).where(eq(gatewayMetadata.key, "fa_data_owner")))[0];
      expect(row?.value).toBe("new-user");
    } finally {
      await app.close();
      test.cleanup();
    }
  });
})