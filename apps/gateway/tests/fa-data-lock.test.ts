import Fastify from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { describe, expect, it } from "vitest";

import { faAccountRoutes } from "../src/modules/fa-data/account-routes.js";
import { faAccessGuard } from "../src/modules/fa-data/access-guard.js";
import { faDataRoutes } from "../src/modules/fa-data/routes.js";
import { claimDataFor, setActiveAccount } from "../src/modules/fa-data/ownership.js";
import { sql } from "drizzle-orm";
import type { FaDb } from "../src/modules/fa-data/rows.js";
import { createFaDataDb, createProject } from "./fa-data-testkit.js";
import { seedRoom } from "./fa-workbench-testkit.js";

/**
 * 本机数据锁：账号归属不是当前账号（或没登录）时，FA 内容区接口读写一律 403；
 * 账号状态接口不锁，界面靠它显示锁屏。
 */

async function setup() {
  const test = createFaDataDb();
  const app = Fastify().withTypeProvider<TypeBoxTypeProvider>();
  // 和产品里一样先挂账号锁，再挂接口。
  await app.register(faAccessGuard(test.db));
  await app.register(faAccountRoutes(test.db));
  await app.register(faDataRoutes(test.db, { service: test.service }));
  await app.ready();
  return { test, app };
}

const payload = (response: { json: () => unknown }): Record<string, unknown> => response.json() as Record<string, unknown>;
/** 取一条记录：外面包一层 data。 */
const dataOf = (response: { json: () => unknown }): Record<string, unknown> => payload(response).data as Record<string, unknown>;

describe("FA 数据锁：账号归属不对时写被拦下", () => {
  it("数据的主人能写；换了账号（或登出）写 403；读照常", async () => {
    const { test, app } = await setup();
    try {
      // 先有一条数据，再登录、确认归属（产品里桌面端在用户确认后调认领接口）。
      createProject(test, "room-lock", "锁测试项目", { short_name: "锁测试项目" });
      seedRoom(test.db, "room-lock-2", "第二个项目", "项目");
      // 账号先交给网关（认领要用当前登录的账号）；数据本来就在：直接按认领规则记归属，
      // 这里测的是锁，不是认领接口。同事档案里记上这个账号，才有资格认领。
      await app.inject({ method: "POST", url: "/v1/fa/account", payload: { userId: "user-a" } });
      (test.db as unknown as FaDb).run(sql`insert into fa_profiles (id, user_id, chinese_name, created_at, updated_at)
        values ('row-user-a', 'user-a', '刘安麒', ${Date.now()}, ${Date.now()})`);
      setActiveAccount(test.db, "user-a");
      expect(claimDataFor(test.db, "user-a")).toBe("user-a");

      const own = await app.inject({ method: "POST", url: "/v1/fa/deals", payload: { room_id: "room-lock-2", short_name: "自己的项目" } });
      expect(own.statusCode).toBe(201);
      const ownId = String(dataOf(own).id);

      // 数据的主人读得到。
      const ownRead = await app.inject({ method: "GET", url: "/v1/fa/deals?room_id=room-lock-2" });
      expect(ownRead.statusCode).toBe(200);

      // 换账号：读写都拦（账号状态接口自己除外）。
      await app.inject({ method: "POST", url: "/v1/fa/account", payload: { userId: "user-b" } });
      const read = await app.inject({ method: "GET", url: "/v1/fa/deals?room_id=room-lock-2" });
      expect(read.statusCode).toBe(403);
      const ownership = await app.inject({ method: "GET", url: "/v1/fa/account/ownership" });
      expect(ownership.statusCode).toBe(200);
      expect(payload(ownership).data).toMatchObject({ state: "other", canUse: false });
      const blocked = await app.inject({ method: "POST", url: "/v1/fa/deals", payload: { room_id: "room-lock-2", short_name: "别人的项目" } });
      expect(blocked.statusCode).toBe(403);
      expect(payload(blocked)).toMatchObject({ error: "forbidden" });

      // 登出：同样拦。
      await app.inject({ method: "POST", url: "/v1/fa/account", payload: { userId: null } });
      const afterLogout = await app.inject({ method: "POST", url: "/v1/fa/deals", payload: { room_id: "room-lock-2", short_name: "登出后写" } });
      expect(afterLogout.statusCode).toBe(403);

      // 换回原账号：恢复（同一个项目只能有一个：改以前先看得到，写通道也开着）。
      await app.inject({ method: "POST", url: "/v1/fa/account", payload: { userId: "user-a" } });
      const back = await app.inject({ method: "GET", url: "/v1/fa/deals?room_id=room-lock-2" });
      expect(back.statusCode).toBe(200);
      const again = await app.inject({ method: "PATCH", url: `/v1/fa/deals/${ownId}`, payload: { highlights: "又回来改" } });
      expect(again.statusCode).toBe(200);
    } finally {
      await app.close();
      test.cleanup();
    }
  });
})