/**
 * 打水印的接口：一份项目文件加一句水印文字，返回打了水印的 PDF。
 * 不存文件、不写记录（方案 5.4）：界面把文件存到用户自己的电脑，再走写入接口记一条分发记录。
 */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyReply } from "fastify";
import { Type } from "@sinclair/typebox";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { actorOf } from "./actor.js";
import { FaDataError, faDataHttpStatus } from "./errors.js";
import { resourceOf } from "./resources.js";
import { assertDocumentAccessible } from "./rules.js";
import { selectById } from "./rows.js";
import { watermarkPdf, watermarkTextOf } from "./watermark.js";

export interface FaWatermarkRouteOptions {
  /** 按文件库的条目编号读原文件。读不到就抛错。 */
  readFile: (fileId: string) => Promise<Buffer>;
  /** 注入时钟，测试用。 */
  now?: () => Date;
}

const Name = Type.String({ minLength: 1, maxLength: 64 });
const RecordParams = Type.Object({ id: Name });
const Tag = ["fa-data"];

/** 领域错误映射成 404 / 422；其他错误交给全局错误处理。 */
function sendError(reply: FastifyReply, error: unknown): void {
  if (!(error instanceof FaDataError)) throw error;
  void reply.code(faDataHttpStatus(error.code)).send({
    error: error.code,
    message: error.message,
    field: error.field ?? null,
  });
}

export function watermarkRoutes(db: GatewayDatabase, options: FaWatermarkRouteOptions): FastifyPluginAsyncTypebox {
  return async function routes(app) {
    app.post("/v1/fa/documents/:id/watermark", { schema: { tags: Tag, params: RecordParams, body: Type.Unknown() } }, async (request, reply) => {
      try {
        const document = selectById(db, resourceOf("deal_documents"), request.params.id);
        if (!document) throw new FaDataError("record_not_found", "文件不存在");
        assertDocumentAccessible(db, document.id, actorOf(db));
        const text = watermarkTextOf((request.body as { watermark_text?: unknown } | null)?.watermark_text);
        let original: Buffer;
        try {
          original = await options.readFile(String(document.file_url));
        } catch {
          throw new FaDataError("record_not_found", "原文件读不出来了，可能已经被移走或删除", "document_id");
        }
        const pdf = await watermarkPdf(new Uint8Array(original.buffer, original.byteOffset, original.byteLength), text);
        const name = `${String(document.file_name).replace(/\.pdf$/iu, "")}-已打水印.pdf`;
        return reply.code(200)
          .header("content-type", "application/pdf")
          .header("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(name)}`)
          .send(Buffer.from(pdf));
      } catch (error) {
        sendError(reply, error);
      }
    });
  };
}
