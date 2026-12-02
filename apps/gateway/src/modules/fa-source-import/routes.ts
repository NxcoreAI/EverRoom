/**
 * 数据迁移的接口：看一份备份里有什么，然后导进来。
 *
 * POST /v1/fa/source-import/preview  { path }  只读：返回每张表的行数，不动数据。
 * POST /v1/fa/source-import/run      { path }  导入：返回各表导了几行、跳过了什么。
 * path 是用户电脑上那份备份的完整路径；桌面端选好文件以后把路径交过来。
 */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyReply } from "fastify";
import { Type } from "@sinclair/typebox";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { ensureFaLocalData } from "../fa-data/backfill.js";
import { FaDataError, faDataHttpStatus } from "../fa-data/errors.js";
import { FaSourceImportService } from "./service.js";

export interface FaSourceImportRouteOptions {
  /** 同一个数据库文件上的连接，用来开事务。 */
  sqlite: { transaction: (work: () => void) => unknown };
  /** 注入时钟，测试用。 */
  now?: () => Date;
}

const Body = Type.Object({ path: Type.String({ minLength: 1, maxLength: 4096 }) });
const Tag = ["fa-data"];

export function faSourceImportRoutes(db: GatewayDatabase, options: FaSourceImportRouteOptions): FastifyPluginAsyncTypebox {
  const service = new FaSourceImportService(db, options.sqlite, options.now ?? (() => new Date()));
  const sendError = (reply: FastifyReply, error: unknown): never => {
    if (error instanceof FaDataError) {
      void reply.code(faDataHttpStatus(error.code)).send({ error: error.code, message: error.message, field: error.field ?? null });
    }
    throw error;
  };
  return async function routes(app) {
    app.post("/v1/fa/source-import/preview", { schema: { tags: Tag, body: Body } }, async (request, reply) => {
      try {
        return { data: await service.preview(request.body.path) };
      } catch (error) {
        return sendError(reply, error);
      }
    });
    app.post("/v1/fa/source-import/run", { schema: { tags: Tag, body: Body } }, async (request, reply) => {
      try {
        const data = await service.run(request.body.path);
        // 导进来的项目要在界面的房间表里有一行才能对话。这一步下次启动时也会补；这里紧跟导入补上，不用等重启。
        // 补数据出错不改导入的结果，照旧在启动时再补。
        try {
          ensureFaLocalData(db);
        } catch (error) {
          request.log.error({ err: error }, "fa content area backfill after import failed");
        }
        return { data };
      } catch (error) {
        return sendError(reply, error);
      }
    });
    app.get("/v1/fa/source-import/last", { schema: { tags: Tag } }, async (_request, reply) => {
      try {
        return { data: service.lastImport() };
      } catch (error) {
        return sendError(reply, error);
      }
    });
  };
}