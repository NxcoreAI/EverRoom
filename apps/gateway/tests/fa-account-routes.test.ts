import Fastify from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { gatewayMetadata } from "../src/infrastructure/database/schema.js";
import { faAccountRoutes } from "../src/modules/fa-data/account-routes.js";
import type { FaDb } from "../src/modules/fa-data/rows.js";
import { accessOf, claimDataFor, dataOwnerOf } from "../src/modules/fa-data/ownership.js";
import { createFaWorkbenchDb } from "./fa-workbench-testkit.js";
import { sql } from "drizzle-orm";

/** 造一条 FA 业务数据：没有数据时归属不算数，所以测归属先得有数据。 */
function seedProject(db: Parameters<typeof accessOf>[0]): void {
  (db as unknown as FaDb).run(sql`insert into fa_projects (id, short_name, room_id, status, created_by, created_at, updated_at)
    values ('p1', '测试项目', 'room-p1', 'Leads', 'p1', ${Date.now()}, ${Date.now()})`);
}

/** 账号归属接口：桌面端登录、登出时把“现在是谁”交给网关，设置页和内容区读它。 */

async function setup() {
  const test = createFaWorkbenchDb();
  const app = Fastify().withTypeProvider<TypeBoxTypeProvider>();
  await app.register(faAccountRoutes(test.db));
  await app.ready();
  return { test, app };
}

describe("FA 账号归属接口", () => {
  it("交来账号：有数据时第一次登录的账号就是数据的主人；再读拿到归属", async () => {
    const { test, app } = await setup();
    try {
      seedProject(test.db);
      const set = await app.inject({ method: "POST", url: "/v1/fa/account", payload: { userId: "user-a" } });
      expect(set.statusCode).toBe(200);
      expect(set.json().data).toMatchObject({ ownerUserId: "user-a", userId: "user-a", canUse: true });

      const read = await app.inject({ method: "GET", url: "/v1/fa/account/ownership" });
      expect(read.statusCode).toBe(200);
      expect(read.json().data).toMatchObject({ state: "mine", userId: "user-a", ownerUserId: "user-a", canUse: true });
      expect(dataOwnerOf(test.db)).toBe("user-a");
    } finally {
      await app.close();
      test.cleanup();
    }
  });

  it("换个账号登录：归属不变，数据锁住", async () => {
    const { test, app } = await setup();
    try {
      seedProject(test.db);
      await app.inject({ method: "POST", url: "/v1/fa/account", payload: { userId: "user-a" } });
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
      await app.inject({ method: "POST", url: "/v1/fa/account", payload: { userId: "user-a" } });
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
      // 模拟数据删干净、归属记录没删掉的边角状态：空库归属不算数，谁先写数据归谁。
      await test.db.insert(gatewayMetadata).values({ key: "fa_data_owner", value: "old-user" });
      expect(dataOwnerOf(test.db)).toBe("old-user");
      await app.inject({ method: "POST", url: "/v1/fa/account", payload: { userId: "new-user" } });
      expect(accessOf(test.db, "new-user")).toMatchObject({ state: "fresh", canUse: true });
      seedProject(test.db);
      expect(claimDataFor(test.db, "new-user")).toBe("new-user");
      expect(accessOf(test.db, "new-user")).toMatchObject({ state: "mine", ownerUserId: "new-user", canUse: true });
      const row = (await test.db.select().from(gatewayMetadata).where(eq(gatewayMetadata.key, "fa_data_owner")))[0];
      expect(row?.value).toBe("new-user");
    } finally {
      await app.close();
      test.cleanup();
    }
  });
})