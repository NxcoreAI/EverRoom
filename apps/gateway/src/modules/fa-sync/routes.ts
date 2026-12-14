/**
 * FA 云端同步的接口：设置页的同步状态、立即同步、桌面端把云端登录态交给网关。
 * 方案见 docs/design/fa-cloud-sync-plan.zh-CN.md。
 *
 * 云端连接由桌面端主进程注入（它持有登录令牌）；网关在内存里存一份 FaCloudSession。
 * 没登录时状态返回 connected: false，同步接口返回 409。
 */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyReply } from "fastify";
import { Type } from "@sinclair/typebox";
import { sql } from "drizzle-orm";
import type { FilesService } from "../files/service.js";
import type { FaDataService } from "../fa-data/service.js";
import { FaDataError, faDataHttpStatus } from "../fa-data/errors.js";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import type { FaDb } from "../fa-data/rows.js";
import type { FaCloudClient } from "./sync.js";
import { selectById, type FaRow } from "../fa-data/rows.js";
import { resourceOf } from "../fa-data/resources.js";
import type { FaCloudSession, FaCloudSessionInput } from "./session.js";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import {
  FA_SYNC_RESOURCES,
  adoptRemoteSelfRow,
  rememberRemoteRole,
  cloudIdsOf,
  createFaSyncObserver,
  localToRemotePeople,
  mapLocalActorToRemote,
  mapPersonFields,
  pruneOffboardedProfiles,
  pullResource,
  pushOne,
  pushOutbox,
  pushableOf,
  syncAccountMap,
} from "./sync.js";
import { selectResourceAll } from "./read.js";
import { fetcherViaBridge, importProjectLogos, loadLocalLogos } from "../fa-workbench/import-logos.js";

const Tag = ["fa-sync"];

export interface FaSyncRouteOptions {
  service: FaDataService;
  session: FaCloudSession;
  /** 云端取回的原件进本地文件库；不传时云端取文件接口返回 409。补旧系统头像也走这里存文件。 */
  files?: () => Pick<FilesService, "importFile" | "contentOf" | "catalogContentOf" | "upload"> | null;
}

/** 云端取文件接口的入参：房间可不给，自己按项目查。 */
const Body = Type.Object({ roomId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })) });
const Envelope = Type.Object({ data: Type.Unknown() });

export interface FaSyncStatus {
  connected: boolean;
  /** 待推送的条数。 */
  pending: number;
  /** 推失败、还在重试的条数。 */
  failed: number;
  lastFullSyncAt: string | null;
  resources: Array<{ resource: string; lastFullSyncAt: string | null; error: string | null }>;
}

function readStatus(db: GatewayDatabase, options: FaSyncRouteOptions): FaSyncStatus {
  const runner = db as unknown as FaDb;
  const pending = (runner.get(sql`select count(*) as n from fa_sync_outbox where pushed_at is null`) as { n: number }).n;
  const failed = (runner.get(sql`select count(*) as n from fa_sync_outbox where pushed_at is null and attempts > 0`) as { n: number }).n;
  const states = runner.all(sql`select resource, last_full_sync_at as lastFullSyncAt, last_error as error from fa_sync_state`) as Array<{ resource: string; lastFullSyncAt: number | null; error: string | null }>;
  const byResource = new Map(states.map((row) => [row.resource, row]));
  let lastFullSyncAt: number | null = null;
  for (const row of states) if (row.lastFullSyncAt && (!lastFullSyncAt || row.lastFullSyncAt > lastFullSyncAt)) lastFullSyncAt = row.lastFullSyncAt;
  return {
    connected: options.session.connected(),
    pending,
    failed,
    lastFullSyncAt: lastFullSyncAt ? new Date(lastFullSyncAt).toISOString() : null,
    resources: FA_SYNC_RESOURCES.map((resource) => ({
      resource,
      lastFullSyncAt: byResource.get(resource)?.lastFullSyncAt ? new Date(byResource.get(resource)!.lastFullSyncAt!).toISOString() : null,
      error: byResource.get(resource)?.error ?? null,
    })),
  };
}

const TRIAL_PUSHED_KEY = "fa_sync.trial_pushed";

/**
 * 一轮同步：先推（首次还要把云端没有的本地行推上去），再按顺序整表拉。先推后拉。
 */
async function runSync(db: GatewayDatabase, options: FaSyncRouteOptions): Promise<{ pushed: number; failed: number; pulled: number }> {
  const cloud = options.session.client();
  if (!cloud) throw new Error("not_connected");
  const runner = db as unknown as FaDb;
  const actor = options.session.actorId();
  // 登录人就是云端的一个账号：先把“我”对上，带“我”的字段才换得出云端编号。
  // 首次推送不建账号（建账号要管理员权限，普通成员会 403），只推业务数据。
  if (actor) mapLocalActorToRemote(db, actor);
  syncAccountMap(db);
  let pushed = 0;
  if (runner.get(sql`select 1 from gateway_metadata where key = ${TRIAL_PUSHED_KEY}`) === undefined) {
    pushed += await pushTrialRows(db, options);
    runner.run(sql`insert into gateway_metadata (key, value, updated_at) values (${TRIAL_PUSHED_KEY}, 'complete', ${Date.now()})
      on conflict(key) do update set value = 'complete', updated_at = ${Date.now()}`);
  }
  const outbox = await pushOutbox(db, cloud);
  pushed += outbox.pushed;
  let pulled = 0;
  for (const resource of FA_SYNC_RESOURCES) {
    const summary = await pullResource(db, cloud, resource, undefined, options.service);
    pulled += summary.upserted;
  }
  // 云端的人员档案下来以后，把本地当前用户指到云端的那一行，并记下他在云端的角色。
  if (actor) {
    adoptRemoteSelfRow(db, actor);
    const role = await options.session.role();
    if (role) rememberRemoteRole(db, actor, role);
  }
  // 人员档案表不区分在职：按在职同事目录把离职的档案行清掉，通讯录才不混进离职的人。
  const directory = await options.session.directory().catch(() => []);
  if (directory.length > 0) pruneOffboardedProfiles(runner, directory);
  return { pushed, failed: outbox.failed, pulled };
}

/**
 * 首次推送：本地多出来的行 POST 上去，云端已经有的跳过（拉取时以云端为准）。
 * 人员档案和目录类的表（选项、赛道）由云端管，从这里跳过。
 */
async function pushTrialRows(db: GatewayDatabase, options: FaSyncRouteOptions): Promise<number> {
  const cloud = options.session.client()!;
  const runner = db as unknown as FaDb;
  const people = localToRemotePeople(db);
  let count = 0;
  for (const resource of FA_SYNC_RESOURCES) {
    if (resource === "custom_options" || resource === "track_categories" || resource === "profiles") continue;
    const remoteIds = await cloudIdsOf(cloud, resource);
    for (const row of selectResourceAll(runner, resource)) {
      const id = String(row.id);
      if (remoteIds.has(id)) continue;
      const payload = mapPersonFields(pushableOf(resource, row), people);
      if (!payload) continue;
      await pushOne(cloud, { resource, recordId: id, action: "create", payload });
      count += 1;
    }
  }
  return count;
}

const SessionBody = Type.Object({
  baseUrl: Type.String({ minLength: 1, maxLength: 512 }),
  accessToken: Type.String({ minLength: 1, maxLength: 8192 }),
  userId: Type.String({ minLength: 1, maxLength: 128 }),
  logoBaseUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
  logoToken: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
});

export function faSyncRoutes(db: GatewayDatabase, options: FaSyncRouteOptions): FastifyPluginAsyncTypebox {
  // 写入观察点：人工和助手的写入进箱，写一遍就不会丢。不看登录态：登录态晚到时，先记下再推。
  options.service.observeWrites(createFaSyncObserver(db));
  return async function routes(app) {
    /* 旧系统原件导入收的是原始字节：补上这种类型的解析器（只在这个插件范围内生效）。 */
    app.addContentTypeParser(["application/pdf", "application/octet-stream"], { parseAs: "buffer", bodyLimit: 64 * 1024 * 1024 }, (_request, body, done) => { done(null, body) });
    app.get("/v1/fa-sync/status", { schema: { tags: Tag } }, async () => readStatus(db, options));

    app.post("/v1/fa-sync/run", { schema: { tags: Tag, body: Type.Object({}) } }, async (_request, reply) => {
      if (!options.session.connected()) {
        void reply.code(409);
        return { error: "not_connected", message: "还没有连上云端 FA" };
      }
      return { data: await runSync(db, options) };
    });

    /* 项目文件的原件从云端取：按记录的云端位置下载，存在本地文件库，并把记录的文件地址改成
       本地文件库的编号。之后打开、打水印、分发都用本地的。已经取过的直接返回。
       调用方给出房间编号，存下来的文件归到那个房间。 */
    app.post("/v1/fa-sync/documents/:id/materialize", { schema: { tags: Tag, params: Type.Object({ id: Type.String({ minLength: 1, maxLength: 64 }) }), body: Body, response: { 200: Envelope, 409: Type.Unknown() } } }, async (request, reply) => {
      if (!options.session.connected()) {
        void reply.code(409);
        return { error: "not_connected", message: "还没有连上云端 FA" };
      }
      const client = options.session.client();
      if (!client) {
        void reply.code(409);
        return { error: "not_connected", message: "还没有连上云端 FA" };
      }
      try {
        return { data: await materializeDocumentFile(db, options, client, request.params.id, request.body.roomId) };
      } catch (error) {
        sendMaterializeError(reply, error);
      }
    });

    /* 旧系统导出的项目文件原件逐份导入：文件进本地文件库，记录上只写本地列 local_file_id。
       不经过业务接口的更新：那条路会进推送队列，把本地文件编号推到云端去。
       请求体是原始字节（application/pdf），项目编号和原文件名放请求头；房间按项目查。 */
    app.post("/v1/fa-sync/documents/:id/legacy-import", { schema: { tags: Tag, params: Type.Object({ id: Type.String({ minLength: 1, maxLength: 64 }) }), body: Type.Unknown(), response: { 200: Envelope, 409: Type.Unknown() } } }, async (request, reply) => {
      const files = options.files?.() ?? null;
      if (!files) {
        void reply.code(409);
        return { error: "not_ready", message: "文件服务还没准备好，重启应用后再试" };
      }
      const dealId = String(request.headers["x-fa-deal-id"] ?? "");
      const originalName = decodeURIComponent(String(request.headers["x-fa-file-name"] ?? ""));
      if (!dealId || !originalName) {
        void reply.code(409);
        return { error: "invalid_value", message: "缺少项目编号或原文件名" };
      }
      const body = request.body;
      const buffer = Buffer.isBuffer(body) ? body : Buffer.from(Array.isArray(body) ? body : []);
      if (!buffer.length) {
        void reply.code(409);
        return { error: "invalid_value", message: "没有收到文件内容" };
      }
      try {
        return { data: await importLegacyDocumentFile(db, options, files, request.params.id, dealId, originalName, buffer) };
      } catch (error) {
        sendMaterializeError(reply, error);
      }
    });

    /* 把本地文件库里的原件推到云端：原件在云端存一份，所有客户端都从云端读；本地这份只当缓存。
       已经推过的记录（cloud_object_key 有值、或记录上只有云端路径）直接跳过。 */
    app.post("/v1/fa-sync/documents/:id/publish", { schema: { tags: Tag, params: Type.Object({ id: Type.String({ minLength: 1, maxLength: 64 }) }), body: Type.Object({}), response: { 200: Envelope, 409: Type.Unknown() } } }, async (request, reply) => {
      if (!options.session.connected()) {
        void reply.code(409);
        return;
      }
      const client = options.session.client();
      if (!client) {
        void reply.code(409);
        return;
      }
      try {
        return { data: await publishDocumentFile(db, options, client, request.params.id) };
      } catch (error) {
        sendMaterializeError(reply, error);
      }
    });

    // 桌面端登录后、换令牌后把登录态推进来；登出时传 clear。
    app.post("/v1/fa-sync/session", { schema: { tags: Tag, body: Type.Union([SessionBody, Type.Object({ clear: Type.Literal(true) })]) } }, async (request, reply) => {
      const body = request.body as { clear?: boolean; baseUrl?: string; accessToken?: string; userId?: string; logoBaseUrl?: string; logoToken?: string };
      if (body.clear) {
        options.session.clear();
        return { data: { connected: false } };
      }
      if (!body.baseUrl || !body.accessToken || !body.userId) {
        void reply.code(422);
        return { error: "invalid_value", message: "缺少登录信息" };
      }
      options.session.set({
        baseUrl: body.baseUrl,
        accessToken: body.accessToken,
        userId: body.userId,
        ...(body.logoBaseUrl ? { logoBaseUrl: body.logoBaseUrl } : {}),
        ...(body.logoToken ? { logoToken: body.logoToken } : {}),
      });
      return { data: { connected: true } };
    });

    /* 旧系统的项目头像补到本地：把线上存的项目 logo 下载进本地文件库，项目表的 logo_url 改成本地条目。
       from 是这台机器上已经下好的头像目录（脚本先下载再整批交过来）；没有 from 时交给桌面端的下载程序；
       两样都没有时只整理路径、报出要补多少。 */
    app.post("/v1/fa-sync/import-logos", { schema: { tags: Tag, querystring: Type.Object({ from: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })) }), body: Type.Object({}) } }, async (request, reply) => {
      const files = options.files?.() ?? null;
      const session = options.session.currentSession();
      const fetcher = session?.logoBaseUrl && session.logoToken
        ? fetcherViaBridge(session.logoBaseUrl, session.logoToken)
        : null;
      try {
        const from = request.query.from;
        if (from) {
          const local = await loadLocalLogos(from);
          const fromDisk = { fetch: async (path: string) => local.get(path) ?? null };
          return { data: await importProjectLogos(db, files, fromDisk) };
        }
        return { data: await importProjectLogos(db, files, fetcher) };
      } catch (error) {
        return sendMaterializeError(reply, error);
      }
    });
    /* 换项目头像：本地选一张图存进文件库，再推到云端（项目的 logo_url 改成云端路径）。
       之后所有客户端按云端路径取，本地那份只是缓存。 */
    app.post("/v1/fa-sync/deals/:id/logo", { schema: { tags: Tag, params: Type.Object({ id: Type.String({ minLength: 1, maxLength: 64 }) }), body: Type.Object({ localFileId: Type.String({ minLength: 1, maxLength: 128 }) }), response: { 200: Envelope, 409: Type.Unknown() } } }, async (request, reply) => {
      const session = options.session.currentSession();
      const files = options.files?.() ?? null;
      if (!session || !files) {
        void reply.code(409);
        return { error: "not_connected", message: "还没有连上云端 FA" };
      }
      try {
        return { data: await pushDealLogo(db, options, session, files, request.params.id, request.body.localFileId) };
      } catch (error) {
        sendMaterializeError(reply, error);
      }
    });

    /* 云端对象直接取：项目头像等小文件。按对象路径下载、缓存到本地文件库，返回本地条目编号。
       云端没有这份对象时给 null，界面按没有头像画。 */
    app.post("/v1/fa-sync/objects/materialize", { schema: { tags: Tag, body: Type.Object({ objectKey: Type.String({ minLength: 1, maxLength: 1024 }) }), response: { 200: Envelope, 409: Type.Unknown() } } }, async (request, reply) => {
      const session = options.session.currentSession();
      if (!session) {
        void reply.code(409);
        return { error: "not_connected", message: "还没有连上云端 FA" };
      }
      const files = options.files?.() ?? null;
      if (!files) {
        void reply.code(409);
        return { error: "not_ready", message: "文件服务还没准备好，重启应用后再试" };
      }
      try {
        return { data: await materializeCloudObject(db, session, files, request.body.objectKey) };
      } catch (error) {
        sendMaterializeError(reply, error);
      }
    });
  };
}

/** 换头像：读本地选好的图片，推到云端，返回云端路径。项目行的 logo_url 由下一轮同步写成云端值。 */
async function pushDealLogo(
  db: GatewayDatabase,
  options: FaSyncRouteOptions,
  session: FaCloudSessionInput,
  files: Pick<FilesService, "catalogContentOf" | "contentOf">,
  dealId: string,
  localFileId: string,
): Promise<{ objectKey: string }> {
  const deal = selectById(db as unknown as FaDb, resourceOf("deals"), dealId);
  if (!deal) throw new FaDataError("record_not_found", "项目不存在");
  let content: { buffer: Buffer; mime: string } | null = null;
  try {
    content = await files.catalogContentOf(localFileId);
  } catch (error) {
    if ((error as { code?: string }).code !== "ENOENT") throw error;
  }
  if (!content) {
    try {
      content = await files.contentOf(localFileId);
    } catch (error) {
      if ((error as { code?: string }).code !== "ENOENT") throw error;
    }
  }
  if (!content) throw new FaDataError("not_ready", "本地图片读不出来");
  /* 文件库里存的 mime 不一定可靠（按文件名猜的），以文件内容开头的特征为准。 */
  const mime = imageMimeOf(content.buffer);
  if (!mime) throw new FaDataError("invalid_value", "头像只接受 PNG、JPG、WebP、GIF 图片", "localFileId");
  const objectKey = await uploadLogoToCloud(session, dealId, content.buffer, mime);
  /* 本地先写云端路径：马上刷新界面就能用；同步拉回来时云端也是这个值，不会互相覆盖。 */
  await options.service.update("deals", dealId, { logo_url: objectKey }, { source: "rule" });
  return { objectKey };
}

/** 按文件开头的特征认图片类型；认不出返回 null。 */
function imageMimeOf(buffer: Buffer): string | null {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 6 && buffer.subarray(0, 4).toString("ascii") === "GIF8") return "image/gif";
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

/** 把图片字节 PUT 到云端的项目头像接口。 */
function uploadLogoToCloud(session: FaCloudSessionInput, dealId: string, buffer: Buffer, mime: string): Promise<string> {
  const base = new URL(session.baseUrl.replace(/\/+$/, "") + "/");
  const requester = base.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const request = requester({
      protocol: base.protocol,
      hostname: base.hostname,
      port: base.port || (base.protocol === "https:" ? 443 : 80),
      path: `${base.pathname}fa/deals/${encodeURIComponent(dealId)}/logo`,
      method: "PUT",
      headers: { Authorization: `Bearer ${session.accessToken}`, "Content-Type": mime, "Content-Length": String(buffer.length) },
    }, (response: IncomingMessage) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => { chunks.push(chunk) });
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        type LogoPayload = { data?: { objectKey?: string }; message?: unknown };
        let payload: LogoPayload | null = null;
        try { payload = JSON.parse(text) as LogoPayload } catch { payload = null }
        const status = response.statusCode ?? 0;
        if (status >= 400) { reject(new FaDataError("not_ready", `上传头像失败（${String(status)}）`)); return }
        const objectKey = String(payload?.data?.objectKey ?? "");
        if (!objectKey) { reject(new FaDataError("not_ready", "上传头像后没有拿到云端路径")); return }
        resolve(objectKey);
      });
    });
    request.setTimeout(60_000, () => request.destroy(new Error("上传头像超时")));
    request.on("error", (error) => reject(new FaDataError("not_ready", `连不上云端：${(error as { code?: string }).code ?? error.message}`)));
    request.end(buffer);
  });
}

/** 已有这份云端对象时不再重复下载。 */
function cachedLocalOf(db: GatewayDatabase, objectKey: string): string | null {
  const runner = db as unknown as FaDb;
  const row = runner.get(sql`select local_file_id from fa_cloud_objects where object_key = ${objectKey}`) as { local_file_id: string } | undefined;
  return row?.local_file_id ?? null;
}

/** 按云端对象路径取一份文件（头像等）：下载后进本地文件库，记下路径到本地条目的对应，返回本地编号。 */
async function materializeCloudObject(
  db: GatewayDatabase,
  session: FaCloudSessionInput,
  files: Pick<FilesService, "importFile">,
  objectKey: string,
): Promise<{ fileId: string; cached: boolean } | null> {
  if (!objectKey.startsWith("fa-deal-files/")) throw new FaDataError("invalid_value", "不是云端对象路径", "objectKey");
  const cached = cachedLocalOf(db, objectKey);
  if (cached && isLocalLibraryFile(db, cached)) return { fileId: cached, cached: true };
  const downloaded = await downloadCloudObject(session, objectKey);
  if (downloaded === "missing") return null;
  const name = objectKey.split("/").pop() || "object";
  const imported = await files.importFile({
    sourceKind: "migration",
    sourceKey: `fa-cloud-object:${objectKey}`,
    originalName: name,
    buffer: downloaded.buffer,
    mime: downloaded.mime,
  });
  const runner = db as unknown as FaDb;
  runner.run(sql`insert into fa_cloud_objects (object_key, local_file_id, updated_at) values (${objectKey}, ${imported.fileEntryId}, ${new Date().toISOString()})
    on conflict(object_key) do update set local_file_id = excluded.local_file_id, updated_at = excluded.updated_at`);
  return { fileId: imported.fileEntryId, cached: false };
}

/** 从云端下载一份对象；云端没有时返回 missing。 */
function downloadCloudObject(session: FaCloudSessionInput, objectKey: string): Promise<{ buffer: Buffer; mime: string } | "missing"> {
  /* baseUrl 形如 https://host/api/v1，路径要接在它的 pathname 后面。 */
  const base = new URL(session.baseUrl.replace(/\/+$/, "") + "/");
  const requester = base.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const request = requester({
      protocol: base.protocol,
      hostname: base.hostname,
      port: base.port || (base.protocol === "https:" ? 443 : 80),
      path: `${base.pathname}fa/object?key=${encodeURIComponent(objectKey)}`,
      method: "GET",
      headers: { Authorization: `Bearer ${session.accessToken}` },
    }, (response: IncomingMessage) => {
      if (response.statusCode === 404) { response.resume(); resolve("missing"); return }
      if ((response.statusCode ?? 500) >= 400) { response.resume(); reject(new FaDataError("not_ready", `云端取头像失败（${String(response.statusCode)}）`)); return }
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => { chunks.push(chunk) });
      response.on("end", () => resolve({ buffer: Buffer.concat(chunks), mime: String(response.headers["content-type"] ?? "application/octet-stream").split(";")[0]!.trim() }));
      response.on("error", reject);
    });
    request.setTimeout(60_000, () => request.destroy(new Error("取头像超时")));
    request.on("error", reject);
    request.end();
  });
}

/** 云端取文件接口的错误一律按 FA 数据接口的形状回，界面在出事的地方显示。 */
function sendMaterializeError(reply: FastifyReply, error: unknown): void {
  if (!(error instanceof FaDataError)) throw error;
  void reply.code(faDataHttpStatus(error.code)).send({ error: error.code, message: error.message, field: error.field ?? null });
}

/** 用记录编号取一行；不存在抛 404。 */
async function documentRowOf(client: FaCloudClient, id: string): Promise<FaRow> {
  try {
    return await client.get("deal_documents", id);
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 404) throw new FaDataError("record_not_found", "这份项目文件在云端不存在");
    throw error;
  }
}

/**
 * 一份项目文件的原件从云端取回本地。
 * 已经取过的（记录地址已经是本地文件库的条目）直接返回；云端没补原件的如实说没补。
 * 取回后把记录的 file_url 改成本地文件库的条目编号，后面的打开、水印、分发都用本地这一份。
 */
async function materializeDocumentFile(
  db: GatewayDatabase,
  options: FaSyncRouteOptions,
  client: FaCloudClient,
  id: string,
  roomId?: string,
): Promise<{ fileId: string; cached: boolean }> {
  const files = options.files?.() ?? null;
  if (!files) throw new FaDataError("not_ready", "文件服务还没准备好，重启应用后再试");
  /* 本地记录：不经过业务接口（那条路会把编号按 uuid 校验，测试库里的项目行不一定是），直接查表。 */
  const local = selectById(db as unknown as FaDb, resourceOf("deal_documents"), id);
  if (local && isLocalLibraryFile(db, String(local.local_file_id ?? ""))) return { fileId: String(local.local_file_id), cached: true };

  const row = await documentRowOf(client, id);
  const fileName = String(row.file_name ?? "file");
  /* 存下来的文件归到项目的房间：调用方给了就用；没给按项目查本地那一行。 */
  const targetRoom = roomId || roomOfDeal(db, String(local?.deal_id ?? row.deal_id ?? ""));
  const downloaded = await client.documentFile(id).catch((error: unknown) => {
    const status = (error as { status?: number }).status;
    const message = error instanceof Error ? error.message : "云端文件下载失败";
    if (status === 409) throw new FaDataError("not_ready", message);
    if (status === 404) throw new FaDataError("record_not_found", message);
    throw error;
  });
  const imported = await files.importFile({
    sourceKind: "migration",
    sourceKey: `fa-cloud-file:${id}`,
    originalName: fileName,
    buffer: downloaded.buffer,
    ...(downloaded.mime ? { mime: downloaded.mime } : {}),
    ...(targetRoom ? { roomId: targetRoom } : {}),
  });
  if (local) {
    /* 只写本地列：file_url 是云端记录的一部分，改它会被下一轮拉取冲掉。 */
    await options.service.update("deal_documents", id, { local_file_id: imported.fileEntryId }, { source: "rule" });
  } else {
    /* 云端有、本地还没有这一行：照云端的字段补一行，原件位置用本地编号。 */
    try {
      await options.service.create("deal_documents", {
        id,
        deal_id: row.deal_id,
        doc_type: row.doc_type ?? "other",
        file_name: fileName,
        file_url: String(row.file_url ?? fileName),
        local_file_id: imported.fileEntryId,
      }, { source: "rule" });
    } catch (error) {
      throw new FaDataError("not_ready", `原件已经取回，但本地没有这个项目，记录补不上：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { fileId: imported.fileEntryId, cached: false };
}

/** 把本地文件库里的原件推到云端（成员上传）。云端已有原件的直接返回。 */
async function publishDocumentFile(
  db: GatewayDatabase,
  options: FaSyncRouteOptions,
  client: FaCloudClient,
  id: string,
): Promise<{ uploadId: string; published: boolean }> {
  const row = selectById(db as unknown as FaDb, resourceOf("deal_documents"), id);
  if (!row) throw new FaDataError("record_not_found", "记录不存在");
  const localFileId = String(row.local_file_id ?? "");
  if (!isLocalLibraryFile(db, localFileId)) throw new FaDataError("not_ready", "这份记录没有本地原件可推");
  const cloud = await documentRowOf(client, id);
  if (String(cloud.cloud_object_key ?? "").trim()) {
    return { uploadId: String(cloud.cloud_object_key), published: false };
  }
  const files = options.files?.() ?? null;
  if (!files) throw new FaDataError("not_ready", "文件服务还没准备好，重启应用后再试");
  /* 导入走的是 file-imports，条目在文件库目录里：先按目录条目读，读不到再按普通条目读。 */
  let content: { buffer: Buffer; mime: string; filename: string } | null = null;
  try {
    content = await files.catalogContentOf(localFileId);
  } catch (error) {
    if ((error as { code?: string }).code !== "ENOENT") throw error;
  }
  if (!content) {
    try {
      content = await files.contentOf(localFileId);
    } catch (error) {
      if ((error as { code?: string }).code !== "ENOENT") throw error;
    }
  }
  if (!content) throw new FaDataError("not_ready", "本地原件读不出来");
  let uploaded: { uploadId: string };
  try {
    uploaded = await client.uploadDocumentFile(id, String(row.file_name ?? content.filename ?? "file.pdf"), content.buffer);
  } catch (error) {
    throw new FaDataError("not_ready", `推到云端失败：${error instanceof Error ? error.message : String(error)}`);
  }
  return { uploadId: uploaded.uploadId, published: true };
}

/** 旧系统导出的原件进本地文件库；记录只写本地列，不进推送队列。已经导过的直接返回。 */
async function importLegacyDocumentFile(
  db: GatewayDatabase,
  options: FaSyncRouteOptions,
  files: Pick<FilesService, "importFile">,
  id: string,
  dealId: string,
  originalName: string,
  buffer: Buffer,
): Promise<{ fileId: string; existing: boolean }> {
  const local = selectById(db as unknown as FaDb, resourceOf("deal_documents"), id);
  if (local && isLocalLibraryFile(db, String(local.local_file_id ?? ""))) {
    return { fileId: String(local.local_file_id), existing: true };
  }
  const imported = await files.importFile({
    sourceKind: "migration",
    sourceKey: `fa-legacy-file:${id}`,
    originalName,
    buffer,
    mime: "application/pdf",
    ...(roomOfDeal(db, dealId) ? { roomId: roomOfDeal(db, dealId) } : {}),
  });
  const runner = db as unknown as FaDb;
  if (local) {
    runner.run(sql`update fa_deal_documents set local_file_id = ${imported.fileEntryId} where id = ${id}`);
  } else {
    runner.run(sql`insert into fa_deal_documents (id, deal_id, doc_type, file_name, file_url, local_file_id, created_at)
      values (${id}, ${dealId}, 'other', ${originalName}, ${originalName}, ${imported.fileEntryId}, ${new Date().toISOString()})`);
  }
  return { fileId: imported.fileEntryId, existing: false };
}

/** 项目在本地记的房间编号；项目不在本地时返回空。 */
function roomOfDeal(db: GatewayDatabase, dealId: string): string | undefined {
  if (!dealId) return undefined;
  const deal = selectById(db as unknown as FaDb, resourceOf("deals"), dealId);
  const roomId = deal?.room_id;
  return typeof roomId === "string" && roomId ? roomId : undefined;
}

/** 记录的地址是不是本地文件库里的条目。 */
function isLocalLibraryFile(db: GatewayDatabase, fileUrl: string): boolean {
  if (!/^file-[0-9a-f-]{12,}$/u.test(fileUrl)) return false;
  const runner = db as unknown as FaDb;
  return Boolean(runner.get(sql`select id from file_entries where id = ${fileUrl}`));
}