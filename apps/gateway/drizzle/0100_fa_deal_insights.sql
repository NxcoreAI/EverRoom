-- 概览页上的助手成果：助手在项目对话里做完一件事，按一段话写在这里。
-- 人自己改的写入不产生这一行；对话记录本身不在这里。
CREATE TABLE `fa_ext_deal_insights` (
	`id` text PRIMARY KEY NOT NULL,
	`deal_id` text NOT NULL,
	`kind` text DEFAULT 'task' NOT NULL,
	`title` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`document_id` text,
	`session_id` text,
	`actor_id` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `fa_ext_deal_insights_deal_idx` ON `fa_ext_deal_insights` (`deal_id`,`created_at`);
--> statement-breakpoint
-- 项目概览的自动总结：后台按项目现在的资料写一段，不靠用户先聊天；项目有了第一条助手成果时写一条 note。
CREATE TABLE `fa_ext_deal_summaries` (
	`deal_id` text PRIMARY KEY NOT NULL,
	`overview` text DEFAULT '' NOT NULL,
	`status` text DEFAULT '' NOT NULL,
	`next_steps` text DEFAULT '[]' NOT NULL,
	`note` text,
	`source_fingerprint` text DEFAULT '' NOT NULL,
	`generated_at` integer NOT NULL
);