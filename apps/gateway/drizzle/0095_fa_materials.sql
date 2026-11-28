-- FA 资料整理与冲突核对：出处、冲突、定论、联网核对、整理记录、缺口标记。只在本机，不进同步。
CREATE TABLE IF NOT EXISTS `fa_material_evidences` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`file_entry_id` text NOT NULL,
	`file_version_id` text NOT NULL,
	`item_key` text NOT NULL,
	`item_name` text NOT NULL,
	`group_key` text NOT NULL,
	`kind` text NOT NULL,
	`value` real,
	`unit` text,
	`currency` text,
	`text` text,
	`period` text DEFAULT '' NOT NULL,
	`period_raw` text DEFAULT '' NOT NULL,
	`basis` text DEFAULT 'unknown' NOT NULL,
	`caliber` text DEFAULT '' NOT NULL,
	`approx` integer DEFAULT 0 NOT NULL,
	`quote` text NOT NULL,
	`label_raw` text DEFAULT '' NOT NULL,
	`part` text NOT NULL,
	`locator` text NOT NULL,
	`place` text DEFAULT '' NOT NULL,
	`confidence` real DEFAULT 1 NOT NULL,
	`run_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fa_material_evidences_room_item_idx` ON `fa_material_evidences` (`room_id`,`item_key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fa_material_evidences_room_file_idx` ON `fa_material_evidences` (`room_id`,`file_entry_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fa_material_evidences_run_idx` ON `fa_material_evidences` (`run_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `fa_material_conflicts` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`item_key` text NOT NULL,
	`item_name` text NOT NULL,
	`group_key` text NOT NULL,
	`period` text DEFAULT '' NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`summary` text NOT NULL,
	`detail` text NOT NULL,
	`evidence_ids` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`inbox_item_id` text,
	`resolution` text,
	`first_run_id` text NOT NULL,
	`last_run_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fa_material_conflicts_room_status_idx` ON `fa_material_conflicts` (`room_id`,`status`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fa_material_conflicts_room_item_idx` ON `fa_material_conflicts` (`room_id`,`item_key`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `fa_material_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`item_key` text NOT NULL,
	`item_name` text NOT NULL,
	`group_key` text NOT NULL,
	`period` text DEFAULT '' NOT NULL,
	`status` text NOT NULL,
	`inbox_item_id` text,
	`evidence_id` text,
	`value` real,
	`unit` text,
	`currency` text,
	`text` text,
	`note` text DEFAULT '' NOT NULL,
	`conflict_id` text,
	`decided_by` text,
	`decided_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fa_material_decisions_room_status_idx` ON `fa_material_decisions` (`room_id`,`status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `fa_material_web_checks` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`subject` text NOT NULL,
	`item_key` text NOT NULL,
	`item_name` text NOT NULL,
	`class` text NOT NULL,
	`web_value` text DEFAULT '' NOT NULL,
	`internal_value` text DEFAULT '' NOT NULL,
	`evidence_ids` text DEFAULT '[]' NOT NULL,
	`url` text,
	`title` text,
	`site_name` text,
	`quote` text DEFAULT '' NOT NULL,
	`published_at` text,
	`retrieved_at` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fa_material_web_checks_room_item_idx` ON `fa_material_web_checks` (`room_id`,`item_key`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `fa_material_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`status` text NOT NULL,
	`trigger` text DEFAULT 'manual' NOT NULL,
	`stats` text DEFAULT '{}' NOT NULL,
	`error` text,
	`created_at` integer NOT NULL,
	`finished_at` integer
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fa_material_runs_room_idx` ON `fa_material_runs` (`room_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `fa_material_gap_marks` (
	`room_id` text NOT NULL,
	`key` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`marked_by` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `fa_material_gap_marks_room_key_idx` ON `fa_material_gap_marks` (`room_id`,`key`);
