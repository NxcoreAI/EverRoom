CREATE TABLE `fa_deals` (
	`id` text PRIMARY KEY NOT NULL,
	`project_room_id` text NOT NULL,
	`deal_type` text DEFAULT 'equity' NOT NULL,
	`round` text,
	`ask_amount` real,
	`ask_currency` text,
	`valuation` real,
	`valuation_currency` text,
	`target_close_at` integer,
	`current_step` integer DEFAULT 1 NOT NULL,
	`step_entered_at` integer NOT NULL,
	`step_history` text NOT NULL,
	`plan` text,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE INDEX `fa_deals_project_idx` ON `fa_deals` (`project_room_id`,`status`);--> statement-breakpoint
CREATE INDEX `fa_deals_status_idx` ON `fa_deals` (`status`,`current_step`);--> statement-breakpoint
CREATE UNIQUE INDEX `fa_deals_active_project_idx` ON `fa_deals` (`project_room_id`) WHERE "fa_deals"."status" = 'active';--> statement-breakpoint
CREATE TABLE `fa_engagements` (
	`id` text PRIMARY KEY NOT NULL,
	`deal_id` text,
	`project_room_id` text NOT NULL,
	`institution_room_id` text NOT NULL,
	`person_room_id` text,
	`step` text,
	`disposition` text DEFAULT 'none' NOT NULL,
	`reasons` text,
	`last_contact_at` integer,
	`next_action` text,
	`next_due_at` integer,
	`owed` text,
	`reopen_condition` text,
	`note` text,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE INDEX `fa_engagements_project_idx` ON `fa_engagements` (`project_room_id`,`status`);--> statement-breakpoint
CREATE INDEX `fa_engagements_institution_idx` ON `fa_engagements` (`institution_room_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `fa_engagements_project_institution_idx` ON `fa_engagements` (`project_room_id`,`institution_room_id`);--> statement-breakpoint
CREATE TABLE `fa_inbox_items` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`tier` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`title` text NOT NULL,
	`meta` text,
	`occurred_at` integer NOT NULL,
	`project_room_id` text NOT NULL,
	`deal_id` text,
	`institution_room_id` text,
	`person_room_id` text,
	`source_ref` text,
	`payload` text,
	`writes` text,
	`resolved_by` text,
	`resolved_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE INDEX `fa_inbox_items_status_idx` ON `fa_inbox_items` (`status`,`tier`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `fa_inbox_items_project_idx` ON `fa_inbox_items` (`project_room_id`,`status`);--> statement-breakpoint
CREATE INDEX `fa_inbox_items_institution_idx` ON `fa_inbox_items` (`institution_room_id`);--> statement-breakpoint
ALTER TABLE `room_local_actions` ADD `assignee` text;
