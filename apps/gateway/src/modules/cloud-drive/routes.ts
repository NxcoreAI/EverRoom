/**
 * 云盘的界面接口。走网关全局令牌。
 *
 * GET    /v1/cloud-drive/status                       连接状态
 * PUT    /v1/cloud-drive/config                       保存 AList 地址和令牌（保存前验证）
 * GET    /v1/cloud-drive/list?path=                   浏览目录
 * GET    /v1/cloud-drive/projects/:dealId/suggest     按项目名找的备选目录
 * GET    /v1/cloud-drive/projects/:dealId/mount       当前挂载
 * PUT    /v1/cloud-drive/projects/:dealId/mount       挂载或改挂 { drivePath }
 * DELETE /v1/cloud-drive/projects/:dealId/mount       取消挂载
 * POST   /v1/cloud-drive/projects/:dealId/files      multipart 上传到挂载目录（path 字段可选子目录）
 */
import multipart from "@fastify/multipart";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import type { CloudDriveService } from "./service.js";

const Tag = ["cloud-drive"];

const DealIdParams = Type.Object({ dealId: Type.String({ minLength: 1 }) });

/** 单个上传文件的上限。busboy 的 fileSize 要略高于它，让超限走完整流的检查报 413。 */
const UPLOAD_MAX_BYTES = 512 * 1024 * 1024;

function errorOf(message: string): { error: string } {
  return { error: message };
}

export function cloudDriveRoutes(service: CloudDriveService): FastifyPluginAsyncTypebox {
  return async function routes(app) {
    await app.register(multipart, {
      limits: { fileSize: UPLOAD_MAX_BYTES + 1024 * 1024, files: 1 },
    });

    app.get("/v1/cloud-drive/status", { schema: { tags: Tag } }, async () => service.status());

    app.get(
      "/v1/cloud-drive/projects/:dealId/local-dir",
      { schema: { tags: Tag, params: DealIdParams } },
      async (request) => ({ path: service.getLocalMountDir(request.params.dealId) }),
    );

    app.put(
      "/v1/cloud-drive/local-root",
      {
        schema: {
          tags: Tag,
          body: Type.Object({
            rootPath: Type.Union([Type.String(), Type.Null()]),
          }),
        },
      },
      async (request, reply) => {
        try {
          return await service.setLocalNutstoreRoot(request.body.rootPath);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return reply.code(400).send({ error: "local_root_invalid", message });
        }
      },
    );

    app.put(
      "/v1/cloud-drive/config",
      {
        schema: {
          tags: Tag,
          body: Type.Object({
            baseUrl: Type.String({ minLength: 1 }),
            token: Type.String({ minLength: 1 }),
          }),
        },
      },
      async (request) => service.saveConfig(request.body),
    );

    app.get(
      "/v1/cloud-drive/list",
      { schema: { tags: Tag, querystring: Type.Object({ path: Type.Optional(Type.String()) }) } },
      async (request) => {
        const path = typeof request.query.path === "string" ? request.query.path : "/";
        return { path, entries: await service.list(path) };
      },
    );

    app.get(
      "/v1/cloud-drive/projects/:dealId/suggest",
      { schema: { tags: Tag, params: DealIdParams } },
      async (request) => ({ suggestions: await service.suggestMounts(request.params.dealId) }),
    );

    app.get(
      "/v1/cloud-drive/projects/:dealId/mount",
      { schema: { tags: Tag, params: DealIdParams } },
      async (request, reply) => {
        const mount = service.getMount(request.params.dealId);
        if (!mount) return reply.code(404).send({ error: "not_mounted" });
        return mount;
      },
    );

    app.put(
      "/v1/cloud-drive/projects/:dealId/mount",
      {
        schema: {
          tags: Tag,
          params: DealIdParams,
          body: Type.Object({ drivePath: Type.String({ minLength: 2 }) }),
        },
      },
      async (request, reply) => {
        try {
          return await service.setMount(request.params.dealId, request.body.drivePath);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return reply.code(400).send({ error: "mount_failed", message });
        }
      },
    );

    app.delete(
      "/v1/cloud-drive/projects/:dealId/mount",
      { schema: { tags: Tag, params: DealIdParams } },
      async (request, reply) => {
        const removed = service.removeMount(request.params.dealId);
        if (!removed) return reply.code(404).send({ error: "not_mounted" });
        return reply.code(204).send();
      },
    );

    app.post(
      "/v1/cloud-drive/projects/:dealId/files",
      { schema: { tags: Tag, params: DealIdParams } },
      async (request, reply) => {
        const file = await request.file();
        if (!file) return reply.code(400).send(errorOf("file_part_required"));
        const pathField = file.fields.path;
        const subPath = pathField && !Array.isArray(pathField) && pathField.type === "field"
          ? String(pathField.value).trim().replace(/^\/+|\/+$/g, "")
          : "";
        const fileName = file.filename;
        if (!fileName.trim()) return reply.code(400).send(errorOf("filename_required"));
        if (subPath.includes("..") || fileName.includes("..")) {
          return reply.code(400).send(errorOf("file_name_invalid"));
        }
        let buffer: Buffer;
        try {
          buffer = await file.toBuffer();
        } catch {
          return reply.code(413).send(errorOf("too_large"));
        }
        if (file.file.truncated) return reply.code(413).send(errorOf("too_large"));
        if (buffer.byteLength === 0) return reply.code(400).send(errorOf("empty_file"));
        if (buffer.byteLength > UPLOAD_MAX_BYTES) return reply.code(413).send(errorOf("too_large"));
        try {
          const remotePath = await service.writeFile(
            request.params.dealId,
            subPath ? `${subPath}/${fileName}` : fileName,
            buffer,
          );
          return reply.code(201).send({ path: remotePath, bytes: buffer.byteLength });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return reply.code(400).send(errorOf(message));
        }
      },
    );
  };
}
