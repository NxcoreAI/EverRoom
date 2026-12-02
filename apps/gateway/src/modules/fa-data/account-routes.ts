/**
 * 本机数据的账号归属：桌面端主进程在登录、恢复会话、登出时把“现在是谁”交给网关。
 *
 * 规则在 ownership.ts。这个接口做三件事：记当前账号、报现在的状况（能不能用、归谁）、
 * 用户确认后显式认领一份没记归属的本机数据。
 * 哪台机器是谁在用，只有桌面端知道（它持有登录令牌），所以账号从桌面端推来，不在网关里自己查。
 */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { accessOf, activeAccountOf, canClaimUnclaimed, claimDataFor, loginClaims, rebindLocalActor, setActiveAccount } from "./ownership.js";

const Tag = ["fa-data"];

const Body = Type.Object({
  userId: Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
});

/** 显式认领：桌面端在用户确认“本机数据归这个账号”以后发来。 */
const ClaimBody = Type.Object({
  userId: Type.String({ minLength: 1, maxLength: 128 }),
});

function viewOf(db: GatewayDatabase): { state: ReturnType<typeof accessOf>["state"]; ownerUserId: string | null; userId: string | null; canUse: boolean } {
  const access = accessOf(db);
  return { state: access.state, ownerUserId: access.ownerUserId, userId: access.userId, canUse: access.canUse };
}

export function faAccountRoutes(db: GatewayDatabase, options: { afterAccount?: () => void } = {}): FastifyPluginAsyncTypebox {
  return async function routes(app) {
    app.get("/v1/fa/account/ownership", { schema: { tags: Tag } }, async () => ({ data: viewOf(db) }));

    app.post("/v1/fa/account", { schema: { tags: Tag, body: Body } }, async (request) => {
      const userId = request.body.userId;
      // 归属记过以后不自动改：别的账号登录、原账号注销，数据都保持锁住（用户定的隔离）。
      // 要换账号用这份数据，只能先删本机数据（设置页“数据管理”）。数据删干净了（归属没删掉的边角），
      // 下一个登录的账号重新拿到归属。
      if (userId) {
        loginClaims(db, userId);
        // 本地当前用户跟着换成这个账号的人：认证过的数据，作者和“我”才对得上。
        if (accessOf(db, userId).canUse) {
          rebindLocalActor(db, userId);
          // 启动时账号还没交来、补数据跳过了的：账号一到，把该补的补上。
          options.afterAccount?.();
        }
      } else {
        setActiveAccount(db, null);
      }
      return { data: viewOf(db) };
    });

    // 显式认领：只给和这份数据对得上的账号（本机同事档案里有它，或这台机器最近同步过它）。
    // 别的账号、没登录时一律不认：不给“登录一下就把别人的数据接手了”留口子。
    app.post("/v1/fa/account/claim", { schema: { tags: Tag, body: ClaimBody } }, async (request, reply) => {
      const userId = request.body.userId;
      if (activeAccountOf(db) !== userId) {
        return reply.code(403).send({ error: "forbidden", message: "认领本机数据必须用当前登录的账号" });
      }
      if (!canClaimUnclaimed(db, userId)) {
        return reply.code(403).send({ error: "forbidden", message: "这个账号和本机数据对不上，不能认领" });
      }
      claimDataFor(db, userId);
      if (accessOf(db, userId).canUse) {
        rebindLocalActor(db, userId);
        // 认领成功：该补的数据补上（和登录交账号走同一条回调）。
        options.afterAccount?.();
      }
      return { data: viewOf(db) };
    });
  };
}

/** 启动补数据前问一次：这份数据现在归谁、能不能用。 */
export function currentFaAccess(db: GatewayDatabase): { state: ReturnType<typeof accessOf>["state"]; canUse: boolean } {
  const access = accessOf(db);
  return { state: access.state, canUse: access.canUse };
}
