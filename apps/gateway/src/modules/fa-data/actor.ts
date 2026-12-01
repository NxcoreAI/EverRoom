/**
 * 本地当前用户：用这台机器的人，和他的角色。登录接上以前只有他一个；导入进来的同事是线上账号，不是他。
 * 别处不再自己查同事表。以前各处按“创建时间最早的一行”找，导入以后最早的是线上账号，人就认错了。
 */
import { sql } from "drizzle-orm";
import { FaDataError } from "./errors.js";
import { resourceOf } from "./resources.js";
import { insertRow, type FaDb } from "./rows.js";

export interface FaActor {
  /** 同事表里这一行的编号（fa_profiles.id），记作者、记活动用它。 */
  readonly id: string;
  /**
   * 记在人名字段里的编号（fa_profiles.user_id）。线上版和导入的数据里，团队的成员、负责人、指派、参会人都记这个；
   * 本地自建的行这两样是同一个值。
   */
  readonly personId: string;
  readonly name: string;
  /** 超级管理员：不是项目成员、也不是创建人，也能改。 */
  readonly superAdmin: boolean;
}

/** gateway_metadata 里记“本地当前用户是同事表里的哪一行”的键。 */
const LOCAL_ACTOR_KEY = "fa_local_actor";

interface ProfileRow {
  id: string;
  user_id: string | null;
  chinese_name: string | null;
}

/** 本地当前用户那一行；没建过返回 undefined。只读。
 *  记过的按记的找。记下这一条以前建的库没有记：应用自己建的那一行，行编号等于账号编号，按这个认。 */
export function localActorRowOf(db: FaDb): ProfileRow | undefined {
  const marked = db.get(sql`select value from gateway_metadata where key = ${LOCAL_ACTOR_KEY}`) as { value: string } | undefined;
  if (marked) {
    const row = db.get(sql`select id, user_id, chinese_name from fa_profiles where id = ${marked.value}`) as ProfileRow | undefined;
    if (row) return row;
  }
  return db.get(sql`select id, user_id, chinese_name from fa_profiles where id = user_id order by created_at, id limit 1`) as ProfileRow | undefined;
}

/** 角色：本地导过备份，或者连着云端团队（同步过账号），本地当前用户就是全局的超级管理员（用户定的）。
 *  这两种库里有的是整个团队的数据，成员记的是线上账号；他有整份数据，就该什么都能改。线上版的 super_admin 也不受成员和创建人的限制。
 *  只在自己的本地库里用的人不给这个身份：那里只有他自己的数据，照成员的判法走。 */
export function isLocalSuperAdmin(db: FaDb): boolean {
  if (db.get(sql`select 1 from fa_source_imports limit 1`) !== undefined) return true;
  return db.get(sql`select 1 from fa_sync_account_map limit 1`) !== undefined;
}

/** 现在的本地当前用户和他的角色；还没建好是 null。只读的地方用它：读不该报“还没建好”。 */
export function actorOrNullOf(db: FaDb): FaActor | null {
  const row = localActorRowOf(db);
  return row ? { id: row.id, personId: row.user_id ?? row.id, name: row.chinese_name ?? "", superAdmin: isLocalSuperAdmin(db) } : null;
}

/**
 * 界面用的角色和“能不能删”：导过备份的本地库是超级管理员；连着云端团队的，按云端角色。
 * 同步每轮把登录人的角色记在 gateway_metadata（fa_sync.remote_role）。
 */
export function localRoleOf(db: FaDb): "super_admin" | "admin" | "user" {
  if (isLocalSuperAdmin(db)) return "super_admin";
  const row = db.get(sql`select value from gateway_metadata where key = 'fa_sync.remote_role'`) as { value: string } | undefined;
  if (row) {
    try {
      const role = (JSON.parse(row.value) as { role?: unknown }).role;
      if (role === "super_admin" || role === "admin" || role === "user") return role;
    } catch {
      // 记坏了按普通成员。
    }
  }
  return "user";
}

/** 线上版判法：删机构和投资人只给管理员以上。 */
export function canDeleteRows(db: FaDb): boolean {
  const role = localRoleOf(db);
  return role === "super_admin" || role === "admin";
}

/** 现在的本地当前用户和他的角色。没建好就报“还没建好”。 */
export function actorOf(db: FaDb): FaActor {
  const actor = actorOrNullOf(db);
  if (!actor) throw new FaDataError("not_ready", "本地当前用户还没有建好，重启应用后再试");
  return actor;
}

/** 本地当前用户的行编号。没有就建一行，并把“是他”记下来。重复执行不会多建。 */
export function ensureLocalActor(db: FaDb, now: Date): string {
  const existing = localActorRowOf(db);
  const id = existing?.id ?? crypto.randomUUID();
  if (!existing) {
    insertRow(db, resourceOf("profiles"), { id, user_id: id, created_at: now.toISOString(), updated_at: now.toISOString() });
  }
  db.run(sql`insert or ignore into gateway_metadata (key, value, updated_at) values (${LOCAL_ACTOR_KEY}, ${id}, ${now.getTime()})`);
  return id;
}
