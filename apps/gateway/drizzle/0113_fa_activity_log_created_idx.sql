-- 清理历史由云端整表拉取产生的无变更空 update 活动记录，避免 fa_ext_activity_log 无限膨胀。
DELETE FROM `fa_ext_activity_log` WHERE `action` = 'update' AND (`changes` IS NULL OR `changes` = '[]') AND `evidence` IS NULL;
--> statement-breakpoint
-- 列表按 created_at 倒序取最近活动记录时走索引，避免全表排序阻塞启动。
CREATE INDEX IF NOT EXISTS `fa_ext_activity_log_created_idx` ON `fa_ext_activity_log` (`created_at`);
