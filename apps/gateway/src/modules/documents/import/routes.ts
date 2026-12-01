import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import type { ExternalDocumentProvider } from "@nxcore/agent-contract";
import { ImportServiceError, type DocumentImportService } from "./service.js";

const providerSchema = Type.Union([Type.Literal("feishu"), Type.Literal("notion"), Type.Literal("tencent-meeting")]);
const idText = { minLength: 1, maxLength: 256 } as const;

function errorPayload(error: unknown): { status: number; body: Record<string, unknown> } | null {
  if (!(error instanceof ImportServiceError)) return null;
  return {
    status: error.statusCode,
    body: { error: error.code, message: error.message, ...(error.details ?? {}) },
  };
}

export function documentImportRoutes(service: DocumentImportService): FastifyPluginAsyncTypebox {
  return async (app) => {
    app.post("/v1/document-import/search", {
      schema: {
        tags: ["document-import"],
        body: Type.Object({
          provider: providerSchema,
          query: Type.String({ minLength: 1, maxLength: 120 }),
          connectionName: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
        }, { additionalProperties: false }),
      },
    }, async (request, reply) => {
      try {
        return await service.search(
          request.body.provider,
          request.body.query,
          request.body.connectionName,
        );
      } catch (error) {
        const mapped = errorPayload(error);
        if (mapped) return reply.code(mapped.status).send(mapped.body);
        throw error;
      }
    });

    app.post("/v1/document-import/list", {
      schema: {
        tags: ["document-import"],
        body: Type.Object({
          provider: providerSchema,
          connectionName: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
          /** true = 只读上次列举缓存（面板打开即时回显）；未命中返回空列表。 */
          cachedOnly: Type.Optional(Type.Boolean()),
          /** full = 全量列举替换缓存（手动重新拉取 / 每日对账）；delta = 有缓存
           *  时增量合并，无缓存或增量不可用自动回退全量。 */
          mode: Type.Optional(Type.Union([Type.Literal("full"), Type.Literal("delta")])),
        }, { additionalProperties: false }),
      },
    }, async (request, reply) => {
      try {
        const { provider, connectionName, cachedOnly, mode } = request.body;
        if (cachedOnly) {
          const cached = service.getCachedList(provider, connectionName);
          if (cached) return cached;
          return { provider, items: [], truncated: false, warnings: [], fetchedAt: null };
        }
        return await service.listAllDocuments(provider, connectionName, mode ?? "full");
      } catch (error) {
        const mapped = errorPayload(error);
        if (mapped) return reply.code(mapped.status).send(mapped.body);
        throw error;
      }
    });

    /** 往前翻一段历史（腾讯会议按天限次，历史由用户手动翻，每翻一次花一次额度）。 */
    app.post("/v1/document-import/list-older", {
      schema: {
        tags: ["document-import"],
        body: Type.Object({
          provider: providerSchema,
          connectionName: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
          /** 从这个时间点往前翻；缺省从缓存里最老的一条开始。 */
          before: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
        }, { additionalProperties: false }),
      },
    }, async (request, reply) => {
      try {
        return await service.listOlderDocuments(request.body.provider, request.body.connectionName, request.body.before);
      } catch (error) {
        const mapped = errorPayload(error);
        if (mapped) return reply.code(mapped.status).send(mapped.body);
        throw error;
      }
    });

    app.post("/v1/document-import/preview", {
      schema: {
        tags: ["document-import"],
        body: Type.Object({
          provider: providerSchema,
          remoteDocumentId: Type.String(idText),
          connectionName: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
        }, { additionalProperties: false }),
      },
    }, async (request, reply) => {
      try {
        return await service.preview(
          request.body.provider,
          request.body.remoteDocumentId,
          request.body.connectionName,
        );
      } catch (error) {
        const mapped = errorPayload(error);
        if (mapped) return reply.code(mapped.status).send(mapped.body);
        throw error;
      }
    });

    app.post("/v1/document-import/runs", {
      schema: {
        tags: ["document-import"],
        body: Type.Object({
          runId: Type.String(idText),
          roomId: Type.String(idText),
          targetDocumentId: Type.Optional(Type.String(idText)),
        }, { additionalProperties: false }),
      },
    }, async (request, reply) => {
      try {
        return await service.commitToRoom(request.body);
      } catch (error) {
        const mapped = errorPayload(error);
        if (mapped) return reply.code(mapped.status).send(mapped.body);
        throw error;
      }
    });

    app.get("/v1/document-import/runs/:id", {
      schema: { tags: ["document-import"] },
    }, async (request, reply) => {
      try {
        return service.getRun((request.params as { id: string }).id);
      } catch (error) {
        const mapped = errorPayload(error);
        if (mapped) return reply.code(mapped.status).send(mapped.body);
        throw error;
      }
    });

    app.post("/v1/document-import/runs/:id/cancel", {
      schema: { tags: ["document-import"] },
    }, async (request, reply) => {
      try {
        return service.cancelRun((request.params as { id: string }).id);
      } catch (error) {
        const mapped = errorPayload(error);
        if (mapped) return reply.code(mapped.status).send(mapped.body);
        throw error;
      }
    });

    app.post("/v1/rooms/:roomId/documents/:documentId/check-external-update", {
      schema: {
        tags: ["document-import"],
        params: Type.Object({
          roomId: Type.String(idText),
          documentId: Type.String(idText),
        }),
      },
    }, async (request, reply) => {
      const { roomId, documentId } = request.params;
      try {
        return await service.checkExternalUpdate(roomId, documentId);
      } catch (error) {
        const mapped = errorPayload(error);
        if (mapped) return reply.code(mapped.status).send(mapped.body);
        throw error;
      }
    });

    app.get("/v1/rooms/:roomId/documents/:documentId/import-history", {
      schema: {
        tags: ["document-import"],
        params: Type.Object({
          roomId: Type.String(idText),
          documentId: Type.String(idText),
        }),
      },
    }, async (request, reply) => {
      const { roomId, documentId } = request.params;
      try {
        return await service.importHistory(roomId, documentId);
      } catch (error) {
        const mapped = errorPayload(error);
        if (mapped) return reply.code(mapped.status).send(mapped.body);
        throw error;
      }
    });

    app.get("/v1/document-import/room-imports/:id/diff", {
      schema: { tags: ["document-import"] },
    }, async (request, reply) => {
      try {
        return await service.candidateDiff((request.params as { id: string }).id);
      } catch (error) {
        const mapped = errorPayload(error);
        if (mapped) return reply.code(mapped.status).send(mapped.body);
        throw error;
      }
    });

    app.get("/v1/document-import/room-imports/:id/diff-structured", {
      schema: { tags: ["document-import"] },
    }, async (request, reply) => {
      try {
        return await service.candidateStructuredDiff((request.params as { id: string }).id);
      } catch (error) {
        const mapped = errorPayload(error);
        if (mapped) return reply.code(mapped.status).send(mapped.body);
        throw error;
      }
    });

    app.post("/v1/document-import/room-imports/:id/apply", {
      schema: { tags: ["document-import"] },
    }, async (request, reply) => {
      try {
        return await service.applyCandidate((request.params as { id: string }).id);
      } catch (error) {
        const mapped = errorPayload(error);
        if (mapped) return reply.code(mapped.status).send(mapped.body);
        throw error;
      }
    });
  };
}

export type { ExternalDocumentProvider };
