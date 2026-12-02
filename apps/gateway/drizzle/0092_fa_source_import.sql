-- 数据迁移的流水：哪一次从哪个备份导了什么。只用来在设置页里看上次导的是哪一份。
CREATE TABLE IF NOT EXISTS `fa_source_imports` (
  `id` text PRIMARY KEY NOT NULL,
  `file_name` text NOT NULL,
  `file_size` integer NOT NULL,
  `tables` text NOT NULL,
  `result` text NOT NULL,
  `created_at` integer NOT NULL
);
