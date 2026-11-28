-- 会议前后自动化：工作过程的表，只在本机，不进同步。
CREATE TABLE IF NOT EXISTS `fa_meeting_records` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`remote_id` text NOT NULL,
	`remote_url` text,
	`title` text DEFAULT '' NOT NULL,
	`start_time` integer,
	`end_time` integer,
	`participants` text DEFAULT '[]' NOT NULL,
	`deal_id` text,
	`firm_id` text,
	`contact_id` text,
	`event_id` text,
	`match` text,
	`state` text DEFAULT 'unmatched' NOT NULL,
	`inbox_item_id` text,
	`document_id` text,
	`content_hash` text,
	`segment_count` integer DEFAULT 0 NOT NULL,
	`transcript` text,
	`platform_minutes` text,
	`platform_todos` text DEFAULT '[]' NOT NULL,
	`draft` text,
	`result` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `fa_meeting_records_remote_idx` ON `fa_meeting_records` (`provider`,`remote_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fa_meeting_records_deal_idx` ON `fa_meeting_records` (`deal_id`,`start_time`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fa_meeting_records_event_idx` ON `fa_meeting_records` (`event_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fa_meeting_records_state_idx` ON `fa_meeting_records` (`state`,`next_attempt_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `fa_meeting_briefs` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`deal_id` text,
	`firm_id` text,
	`contact_id` text,
	`input_hash` text,
	`points` text,
	`state` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer,
	`generated_at` integer,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `fa_meeting_briefs_event_idx` ON `fa_meeting_briefs` (`event_id`);
