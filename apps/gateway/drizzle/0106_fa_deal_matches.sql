-- 项目对投资人的批量匹配结果：一个项目一行，带资料指纹，资料或权重变了重算。
CREATE TABLE IF NOT EXISTS `fa_ext_deal_matches` (
	`deal_id` text PRIMARY KEY NOT NULL,
	`algorithm` text DEFAULT 'v1' NOT NULL,
	`fingerprint` text NOT NULL,
	`payload` text NOT NULL,
	`generated_at` integer NOT NULL
);
--> statement-breakpoint
-- 项目工作底稿的本地账：哪些项目写过、资料指纹、写入状态。底稿正文在项目 Room 的 wiki 里。
CREATE TABLE IF NOT EXISTS `fa_ext_draft_runs` (
	`deal_id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`fingerprint` text NOT NULL,
	`files` text DEFAULT '[]' NOT NULL,
	`state` text DEFAULT 'writing' NOT NULL,
	`error` text,
	`generated_at` integer NOT NULL
);