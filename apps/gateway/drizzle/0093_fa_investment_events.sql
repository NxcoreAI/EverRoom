-- 投资事件库：市场上别的公司的融资情况。一家公司一条，下面挂各轮融资记录。列照线上库的 investment_events 和 investment_event_rounds。
CREATE TABLE IF NOT EXISTS `fa_investment_events` (
	`id` text PRIMARY KEY NOT NULL,
	`deal_id` text,
	`short_name` text NOT NULL,
	`company_full_name` text DEFAULT '' NOT NULL,
	`primary_track` text DEFAULT '' NOT NULL,
	`secondary_track` text DEFAULT '' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `fa_investment_event_rounds` (
	`id` text PRIMARY KEY NOT NULL,
	`event_id` text NOT NULL,
	`funding_date` text DEFAULT '' NOT NULL,
	`funding_round` text DEFAULT '' NOT NULL,
	`investor_firms` text DEFAULT '[]' NOT NULL,
	`investor_contacts` text DEFAULT '[]' NOT NULL,
	`firm_ids` text DEFAULT '[]' NOT NULL,
	`contact_ids` text DEFAULT '[]' NOT NULL,
	`funding_amount` text DEFAULT '' NOT NULL,
	`valuation` text DEFAULT '' NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text,
	`fa_info` text DEFAULT '[]' NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fa_investment_event_rounds_event_idx` ON `fa_investment_event_rounds` (`event_id`);
