/**
 * 本机 FA 数据的归属：这份数据属于哪个云端账号。
 *
 * 规则（用户定的）：数据不登录不能用，账号之间隔离。用法：
 * - 本机已有数据、从没记过归属（老版本升级或导过备份）：第一次登录的账号激活这份数据，记下它的编号。
 * - 记过归属：只有同一个账号能用这份数据；别的账号登录或没登录时，数据锁住。
 * - 全新机器：登录把新数据记成这个账号的。
 *
 * 桌面端主进程在登录、恢复会话、登出时把“当前账号”交给网关（/v1/fa/account）；
 * 归属记在 gateway_metadata。导出、打水印和读网关本地表的功能也按账号锁：这些功能会带出整份数据。
 */
import { sql } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { FaDataError } from "./errors.js";
import type { FaDb } from "./rows.js";

/** gateway_metadata 里记“这份数据属于哪个账号”的键。 */
const OWNER_KEY = "fa_data_owner";
/** gateway_metadata 里记“现在登录的是哪个账号”的键。桌面端推来；登出即清。 */
const ACTIVE_KEY = "fa_active_account";

export type FaOwnershipState =
  /** 全新库，没有业务数据：登录后归这个账号。 */
  | "fresh"
  /** 有数据，没记过归属：登录后归这个账号，也就是“激活”。 */
  | "unclaimed"
  /** 归属就是当前账号。 */
  | "mine"
  /** 归属是别的账号。 */
  | "other"
  /** 没登录，但这份数据已经有主：要登录才能用。 */
  | "login-required";

/** 算归属要看的业务表。房间、知识库不算：它们是别的模块的地盘，这里只认 FA 自己的数据。 */
const DATA_TABLES = [
  "fa_projects",
  "fa_investor_contacts",
  "fa_investment_firms",
  "fa_deal_tracklog",
  "fa_deal_documents",
  "fa_source_imports",
] as const;


export interface FaAccessView {
  state: FaOwnershipState;
  /** 这份数据属于哪个账号；没记过是 null。 */
  ownerUserId: string | null;
  /** 现在登录的账号；没登录是 null。 */
  userId: string | null;
  /** 现在能不能用这份数据。 */
  canUse: boolean;
}

export class FaAccessError extends FaDataError {
  constructor(message = "本机数据属于其他账号，换回原账号登录再用") {
    super("forbidden", message);
    this.name = "FaAccessError";
  }
}

export class FaUnclaimedError extends FaDataError {
  constructor(message = "本机数据还没有账号认领，登录后自动归当前账号") {
    super("forbidden", message);
    this.name = "FaUnclaimedError";
  }
}

export class FaLoginRequiredError extends FaDataError {
  constructor(message = "请先登录账号，再用本机数据") {
    super("forbidden", message);
    this.name = "FaLoginRequiredError";
  }
}

function metadataOf(db: GatewayDatabase, key: string): string | null {
  const row = (db as unknown as FaDb).get(sql`select value from gateway_metadata where key = ${key}`) as { value: string } | undefined;
  return row?.value || null;
}

function setMetadata(db: GatewayDatabase, key: string, value: string, now: Date): void {
  (db as unknown as FaDb).run(sql`insert into gateway_metadata (key, value, updated_at) values (${key}, ${value}, ${now.getTime()})
    on conflict(key) do update set value = ${value}, updated_at = ${now.getTime()}`);
}

function clearMetadata(db: GatewayDatabase, key: string): void {
  (db as unknown as FaDb).run(sql`delete from gateway_metadata where key = ${key}`);
}

/** 这份数据归哪个账号；没记过是 null。 */
export function dataOwnerOf(db: GatewayDatabase): string | null {
  return metadataOf(db, OWNER_KEY);
}

/** 现在登录的账号是谁；没登录是 null。 */
export function activeAccountOf(db: GatewayDatabase): string | null {
  return metadataOf(db, ACTIVE_KEY);
}

/** 本机有没有 FA 的业务数据。只看 FA 自己的表，不看房间和知识库。 */
export function hasFaData(db: GatewayDatabase): boolean {
  const runner = db as unknown as FaDb;
  for (const table of DATA_TABLES) {
    if (runner.get(sql`select 1 from ${sql.identifier(table)} limit 1`) !== undefined) return true;
  }
  return false;
}

/**
 * 现在的账号能不能用这份数据：用户定的规则是“数据不登录不能用”，所以没登录一律不能用（空库也一样）。
 * 空库还没有归属：登录的账号开始用，写出第一条数据时记到它名下。
 */
export function accessOf(db: GatewayDatabase, userId: string | null = activeAccountOf(db)): FaAccessView {
  if (!userId) return { state: "login-required", ownerUserId: dataOwnerOf(db), userId: null, canUse: false };
  if (!hasFaData(db)) return { state: "fresh", ownerUserId: null, userId, canUse: true };
  const ownerUserId = dataOwnerOf(db);
  if (ownerUserId) {
    return ownerUserId === userId
      ? { state: "mine", ownerUserId, userId, canUse: true }
      : { state: "other", ownerUserId, userId, canUse: false };
  }
  return { state: "unclaimed", ownerUserId: null, userId, canUse: false };
}

/**
 * 登录以后把数据交给这个账号：没记过归属的按“激活”记下；记过别人名下的返回原归属。
 * 一条数据都没有时不记：空库谁都能开始用，谁先写出数据就归谁（数据删干净以后也是这样，归属作废）。
 */
export function claimDataFor(db: GatewayDatabase, userId: string, now: Date = new Date()): string {
  if (!hasFaData(db)) {
    // 空库：归属不算数（accessOf 按 fresh 处理），谁现在登录就记谁，谁先写出数据就归谁。
    setMetadata(db, OWNER_KEY, userId, now);
    return userId;
  }
  const ownerUserId = dataOwnerOf(db);
  if (ownerUserId) return ownerUserId;
  setMetadata(db, OWNER_KEY, userId, now);
  return userId;
}

/**
 * 账号交来时认领：这是“第一个登录的账号”那一刻，有数据、没归属的库在这里定主人。
 * 返回认领结果；别的账号已经占着的库不动。
 */
export function loginClaims(db: GatewayDatabase, userId: string): FaAccessView {
  claimDataFor(db, userId);
  setActiveAccount(db, userId);
  return accessOf(db, userId);
}

/** 本次网关进程里上一次同步本地当前用户是哪个账号。启动时是 null：第一次用数据时同步一次。 */
let reboundAccount: string | null = null;

/**
 * 本地当前用户和账号对齐：数据归谁，本地当前用户就是谁的云端档案行。
 * - 云端同步下来的人员档案里没有这一行：按账号编号补一行（名字留空，云端拉下来以后会补上）。
 * - 有：把“本地当前用户”指到这一行（导入过备份的库，本地当前用户可能还指着旧的自建行）。
 * 只在账号换了、或者进程刚起来时做一次；新建档案行不推回云端（第一次同步时对不上，下次拉取按云端算）。
 */
export function rebindLocalActor(db: GatewayDatabase, userId: string | null, now: Date = new Date()): void {
  if (!userId) {
    reboundAccount = null;
    return;
  }
  if (reboundAccount === userId) return;
  reboundAccount = userId;
  // 一条数据都没有：先不建档案行（用了以后在启动补数据里建，和以前一样）。
  if (!hasFaData(db)) return;
  const runner = db as unknown as FaDb;
  const existing = runner.get(sql`select id from fa_profiles where id = ${userId} or user_id = ${userId} order by id = ${userId} desc limit 1`) as { id: string } | undefined;
  let rowId = existing?.id;
  if (!rowId) {
    rowId = userId;
    runner.run(sql`insert into fa_profiles (id, user_id, created_at, updated_at) values (${userId}, ${userId}, ${now.getTime()}, ${now.getTime()})`);
  }
  // 指向这一行：旧的自建行不删（作者记录还指着它），只换“本地当前用户”这面旗。
  runner.run(sql`insert into gateway_metadata (key, value, updated_at) values ('fa_local_actor', ${rowId}, ${now.getTime()})
    on conflict(key) do update set value = ${rowId}, updated_at = ${now.getTime()}`);
  // 账号对照表同样指过去，推送时“我”才换得出云端编号。
  runner.run(sql`delete from fa_sync_account_map where local_id <> ${rowId} and remote_id = ${userId}`);
  runner.run(sql`insert into fa_sync_account_map (local_id, remote_id, email, created_at) values (${rowId}, ${userId}, null, ${now.getTime()})
    on conflict(local_id) do update set remote_id = ${userId}`);
}

/** 桌面端交来当前登录账号；登出时传 null 清掉。 */
export function setActiveAccount(db: GatewayDatabase, userId: string | null, now: Date = new Date()): void {
  if (!userId) {
    clearMetadata(db, ACTIVE_KEY);
    return;
  }
  setMetadata(db, ACTIVE_KEY, userId, now);
}

/**
 * 这次请求所在的账号能不能用数据。能就顺手记下归属（第一次用的账号就是它的）。
 * 不传账号时用网关记着的当前账号。
 */
export function assertFaAccess(db: GatewayDatabase, userId: string | null = activeAccountOf(db)): void {
  const access = accessOf(db, userId);
  if (access.canUse) {
    if (userId && access.state !== "fresh") claimDataFor(db, userId);
    return;
  }
  if (access.state === "unclaimed") throw new FaUnclaimedError();
  throw userId ? new FaAccessError() : new FaLoginRequiredError();
}