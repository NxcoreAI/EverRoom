-- FA 云端同步：出站箱、同步状态、账号对照。方案 docs/design/fa-cloud-sync-plan.zh-CN.md。
-- 出站箱一行对应本地一条记录的最新一次待推送写入；推成功记 pushed_at。
CREATE TABLE IF NOT EXISTS `fa_sync_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`resource` text NOT NULL,
	`record_id` text NOT NULL,
	`action` text NOT NULL,
	`payload` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`created_at` integer NOT NULL,
	`pushed_at` integer
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fa_sync_outbox_pending_idx` ON `fa_sync_outbox` (`pushed_at`,`created_at`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `fa_sync_outbox_record_idx` ON `fa_sync_outbox` (`resource`,`record_id`);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `fa_sync_state` (
	`resource` text PRIMARY KEY NOT NULL,
	`cursor` text,
	`last_full_sync_at` integer,
	`last_error` text
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `fa_sync_account_map` (
	`local_id` text PRIMARY KEY NOT NULL,
	`remote_id` text NOT NULL,
	`email` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `fa_sync_account_map_remote_idx` ON `fa_sync_account_map` (`remote_id`);