/**
 * FA 云端同步的接口：设置页的同步状态、立即同步、桌面端把云端登录态交给网关。
 * 方案见 docs/design/fa-cloud-sync-plan.zh-CN.md。
 *
 * 云端连接由桌面端主进程注入（它持有登录令牌）；网关在内存里存一份 FaCloudSession。
 * 没登录时状态返回 connected: false，同步接口返回 409。
 */
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import { sql } from "drizzle-orm";
import type { FaDataService } from "../fa-data/service.js";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import type { FaDb } from "../fa-data/rows.js";
import type { FaCloudSession } from "./session.js";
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

const Tag = ["fa-sync"];

export interface FaSyncRouteOptions {
  service: FaDataService;
  session: FaCloudSession;
}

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
    const summary = await pullResource(db, cloud, resource);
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
});

export function faSyncRoutes(db: GatewayDatabase, options: FaSyncRouteOptions): FastifyPluginAsyncTypebox {
  // 写入观察点：人工和助手的写入进箱，写一遍就不会丢。
  options.service.observeWrites(createFaSyncObserver(db, { actorId: () => options.session.actorId() }));
  return async function routes(app) {
    app.get("/v1/fa-sync/status", { schema: { tags: Tag } }, async () => readStatus(db, options));

    app.post("/v1/fa-sync/run", { schema: { tags: Tag, body: Type.Object({}) } }, async (_request, reply) => {
      if (!options.session.connected()) {
        void reply.code(409);
        return { error: "not_connected", message: "还没有连上云端 FA" };
      }
      return { data: await runSync(db, options) };
    });

    // 桌面端登录后、换令牌后把登录态推进来；登出时传 clear。
    app.post("/v1/fa-sync/session", { schema: { tags: Tag, body: Type.Union([SessionBody, Type.Object({ clear: Type.Literal(true) })]) } }, async (request, reply) => {
      const body = request.body as { clear?: boolean; baseUrl?: string; accessToken?: string; userId?: string };
      if (body.clear) {
        options.session.clear();
        return { data: { connected: false } };
      }
      if (!body.baseUrl || !body.accessToken || !body.userId) {
        void reply.code(422);
        return { error: "invalid_value", message: "缺少登录信息" };
      }
      options.session.set({ baseUrl: body.baseUrl, accessToken: body.accessToken, userId: body.userId });
      return { data: { connected: true } };
    });
  };
}