/**
 * FA 内容区的账号锁：本机数据归属不对（没登录、或登录的是别的账号）时，
 * FA 内容区的接口一律 403 —— 界面、助手、本机 MCP、直接调接口都一样。
 * 账号状态接口不锁：界面靠它知道该显示锁屏还是登录。
 */
import type { FastifyPluginAsync } from "fastify";
import fp from "fastify-plugin";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { FaDataError, faDataHttpStatus } from "./errors.js";
import { assertFaAccess } from "./ownership.js";

/** FA 内容区的接口前缀。 */
const FA_CONTENT_PREFIXES = ["/v1/fa", "/v1/fa-workbench", "/v1/fa-materials", "/v1/fa-console", "/v1/fa-meeting", "/v1/fa-archive"];
/** 账号接口自己要看状态、换账号，锁住时也要能调。 */
const FA_ACCOUNT_PREFIXES = ["/v1/fa/account"];

export function faAccessGuard(db: GatewayDatabase) {
  // 用 fastify-plugin 包一层：钩子挂在根实例上，后面注册的所有接口都受它管。
  return fp(async function guard(app) {
    app.addHook("preHandler", async (request, reply) => {
      const path = request.url.split("?")[0] ?? request.url;
      const isAccount = FA_ACCOUNT_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
      if (isAccount) return;
      const isFaContent = FA_CONTENT_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
      if (!isFaContent) return;
      try {
        assertFaAccess(db);
      } catch (error) {
        if (error instanceof FaDataError) {
          return reply.code(faDataHttpStatus(error.code)).send({ error: error.code, message: error.message, field: error.field ?? null });
        }
        throw error;
      }
    });
  }, { name: "fa-access-guard" });
}