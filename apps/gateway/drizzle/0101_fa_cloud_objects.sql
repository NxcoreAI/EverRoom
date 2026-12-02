-- 云端对象到本地缓存的对应：按云端对象路径（项目头像等）取过一次以后，
-- 同一个客户端再取时直接用本地文件库那一份，不再下载。只存对应关系，不存字节。
CREATE TABLE IF NOT EXISTS `fa_cloud_objects` (
  `object_key` text PRIMARY KEY NOT NULL,
  `local_file_id` text NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fa_cloud_objects_local_file_idx` ON `fa_cloud_objects` (`local_file_id`);