-- 项目与云盘目录的挂载关系：一个项目一条（project_id 主键），改挂即覆盖。
CREATE TABLE IF NOT EXISTS `project_cloud_mounts` (
	`project_id` text PRIMARY KEY NOT NULL,
	`drive_path` text NOT NULL,
	`mounted_at` integer NOT NULL
);
