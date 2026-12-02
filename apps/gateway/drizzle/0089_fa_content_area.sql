CREATE TABLE `fa_projects` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`short_name` text NOT NULL,
	`project_code` text,
	`company_full_name` text,
	`track` text DEFAULT '[]' NOT NULL,
	`funding_round` text,
	`funding_amount` text,
	`status` text DEFAULT 'Leads' NOT NULL,
	`highlights` text,
	`founder` text,
	`founder_contact` text,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deal_owner` text,
	`internal_source` text,
	`external_source_type` text DEFAULT '' NOT NULL,
	`external_source_contact_id` text,
	`external_source_text` text DEFAULT '' NOT NULL,
	`team_members` text DEFAULT '[]' NOT NULL,
	`logo_url` text DEFAULT '' NOT NULL,
	`fa_signing_date` text,
	`fa_expiry_date` text,
	`is_exclusive` integer,
	`fa_fee_rate` text DEFAULT '' NOT NULL,
	`estimated_funding_min` integer,
	`estimated_funding_max` integer,
	`company_address` text DEFAULT '' NOT NULL,
	`team_member_roles` text DEFAULT '{}' NOT NULL,
	`founder_team_background` text DEFAULT '' NOT NULL,
	`funding_history` text DEFAULT '' NOT NULL,
	`business_details` text DEFAULT '' NOT NULL,
	`launch_date` text,
	`priority` text DEFAULT '中' NOT NULL,
	`tracklog_sort_config` text,
	`lose_reason` text DEFAULT '' NOT NULL,
	`investment_logic` text,
	`rejection_reason` text,
	`updated_by` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fa_projects_room_idx` ON `fa_projects` (`room_id`);
--> statement-breakpoint
CREATE INDEX `fa_projects_status_idx` ON `fa_projects` (`status`);
--> statement-breakpoint
CREATE TABLE `fa_deal_progress` (
	`id` text PRIMARY KEY NOT NULL,
	`deal_id` text NOT NULL,
	`phase` text NOT NULL,
	`started` integer DEFAULT false NOT NULL,
	`started_at` text,
	`ended` integer DEFAULT false NOT NULL,
	`ended_at` text,
	`not_applicable` integer DEFAULT false NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fa_deal_progress_deal_phase_idx` ON `fa_deal_progress` (`deal_id`,`phase`);
--> statement-breakpoint
CREATE TABLE `fa_ext_deal_progress` (
	`record_id` text PRIMARY KEY NOT NULL,
	`planned_date` text,
	`redo_at` text,
	`redo_reason` text,
	`not_applicable_reason` text
);
--> statement-breakpoint
CREATE TABLE `fa_deal_tracklog` (
	`id` text PRIMARY KEY NOT NULL,
	`deal_id` text NOT NULL,
	`firm_id` text NOT NULL,
	`contact_id` text,
	`priority` text DEFAULT '中',
	`follow_status` text DEFAULT '待推荐' NOT NULL,
	`investor_feedback` text DEFAULT '',
	`feedback_updated_at` integer,
	`feedback_updated_by` text,
	`teaser_sent` integer DEFAULT false,
	`teaser_sent_at` integer,
	`bp_sent` integer DEFAULT false,
	`bp_sent_at` integer,
	`dp_sent` integer DEFAULT false,
	`dp_sent_at` integer,
	`fm_sent` integer DEFAULT false,
	`fm_sent_at` integer,
	`dd_materials_sent` integer DEFAULT false,
	`dd_materials_sent_at` integer,
	`ts_sent` integer DEFAULT false,
	`ts_sent_at` integer,
	`spa_sha_sent` integer DEFAULT false,
	`spa_sha_sent_at` integer,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`contact_ids` text DEFAULT '[]' NOT NULL,
	`investor_feedbacks` text DEFAULT '[]' NOT NULL,
	`payment_sent` integer DEFAULT false,
	`payment_sent_at` integer,
	`ts_issued` integer DEFAULT false,
	`ts_issued_at` integer,
	`ts_signed` integer DEFAULT false,
	`ts_signed_at` integer,
	`spa_sha_issued` integer DEFAULT false,
	`spa_sha_issued_at` integer,
	`spa_sha_signed` integer DEFAULT false,
	`spa_sha_signed_at` integer,
	`nda_sent` integer DEFAULT false,
	`nda_sent_at` integer,
	`updated_by` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fa_deal_tracklog_deal_firm_idx` ON `fa_deal_tracklog` (`deal_id`,`firm_id`);
--> statement-breakpoint
CREATE INDEX `fa_deal_tracklog_firm_idx` ON `fa_deal_tracklog` (`firm_id`);
--> statement-breakpoint
CREATE TABLE `fa_ext_deal_tracklog` (
	`record_id` text PRIMARY KEY NOT NULL,
	`disposition` text,
	`reasons` text DEFAULT '[]' NOT NULL,
	`next_action` text,
	`owed` text,
	`reopen_condition` text,
	`note` text
);
--> statement-breakpoint
CREATE TABLE `fa_deal_call_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`deal_id` text NOT NULL,
	`meeting_date` text NOT NULL,
	`client_attendees` text DEFAULT '' NOT NULL,
	`internal_attendees` text DEFAULT '[]' NOT NULL,
	`expected_funding_currency` text DEFAULT 'CNY' NOT NULL,
	`expected_funding_amount` real,
	`expected_valuation_currency` text DEFAULT 'CNY' NOT NULL,
	`expected_valuation_amount` real,
	`competing_fa` text DEFAULT '' NOT NULL,
	`score_industry` real,
	`score_team` real,
	`score_competitiveness` real,
	`score_financials` real,
	`score_valuation` real,
	`score_industry_na` integer DEFAULT false NOT NULL,
	`score_team_na` integer DEFAULT false NOT NULL,
	`score_competitiveness_na` integer DEFAULT false NOT NULL,
	`score_financials_na` integer DEFAULT false NOT NULL,
	`score_valuation_na` integer DEFAULT false NOT NULL,
	`meeting_notes` text DEFAULT '' NOT NULL,
	`team_background` text DEFAULT '' NOT NULL,
	`business_details` text DEFAULT '' NOT NULL,
	`funding_history_expectation` text DEFAULT '' NOT NULL,
	`other_notes` text DEFAULT '' NOT NULL,
	`core_shareholders` text DEFAULT '[]' NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fa_deal_call_reports_deal_idx` ON `fa_deal_call_reports` (`deal_id`);
--> statement-breakpoint
CREATE TABLE `fa_deal_closings` (
	`id` text PRIMARY KEY NOT NULL,
	`deal_id` text NOT NULL,
	`firm_id` text NOT NULL,
	`investor_type` text DEFAULT '新股东' NOT NULL,
	`investment_amount` integer DEFAULT 0 NOT NULL,
	`chargeable_amount` integer DEFAULT 0 NOT NULL,
	`fee_rate` real DEFAULT 0 NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text
);
--> statement-breakpoint
CREATE INDEX `fa_deal_closings_deal_idx` ON `fa_deal_closings` (`deal_id`);
--> statement-breakpoint
CREATE TABLE `fa_deal_todos` (
	`id` text PRIMARY KEY NOT NULL,
	`deal_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`deadline` integer NOT NULL,
	`assignees` text DEFAULT '[]' NOT NULL,
	`created_by` text,
	`calendar_event_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`completed` integer DEFAULT false NOT NULL,
	`completed_at` integer,
	`updated_by` text
);
--> statement-breakpoint
CREATE INDEX `fa_deal_todos_deal_idx` ON `fa_deal_todos` (`deal_id`);
--> statement-breakpoint
CREATE TABLE `fa_calendar_events` (
	`id` text PRIMARY KEY NOT NULL,
	`deal_id` text,
	`is_custom` integer DEFAULT false NOT NULL,
	`custom_meeting_name` text DEFAULT '',
	`meeting_type` text NOT NULL,
	`meeting_name` text NOT NULL,
	`start_time` integer NOT NULL,
	`end_time` integer NOT NULL,
	`location_type` text DEFAULT '线下' NOT NULL,
	`location_address` text DEFAULT '',
	`attendees` text DEFAULT '[]' NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`firm_id` text,
	`contact_id` text,
	`notes` text DEFAULT '' NOT NULL,
	`updated_by` text
);
--> statement-breakpoint
CREATE INDEX `fa_calendar_events_deal_idx` ON `fa_calendar_events` (`deal_id`);
--> statement-breakpoint
CREATE INDEX `fa_calendar_events_start_idx` ON `fa_calendar_events` (`start_time`);
--> statement-breakpoint
CREATE TABLE `fa_deal_documents` (
	`id` text PRIMARY KEY NOT NULL,
	`deal_id` text NOT NULL,
	`doc_type` text DEFAULT 'other' NOT NULL,
	`file_name` text NOT NULL,
	`file_url` text NOT NULL,
	`uploaded_by` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `fa_deal_documents_deal_idx` ON `fa_deal_documents` (`deal_id`);
--> statement-breakpoint
CREATE TABLE `fa_watermark_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`document_id` text NOT NULL,
	`watermark_text` text NOT NULL,
	`recipient_type` text DEFAULT 'other' NOT NULL,
	`firm_id` text,
	`contact_id` text,
	`distributed_by` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `fa_watermark_logs_document_idx` ON `fa_watermark_logs` (`document_id`);
--> statement-breakpoint
CREATE TABLE `fa_deal_roadshow_summaries` (
	`id` text PRIMARY KEY NOT NULL,
	`deal_id` text NOT NULL,
	`week_start` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text
);
--> statement-breakpoint
CREATE INDEX `fa_deal_roadshow_summaries_deal_idx` ON `fa_deal_roadshow_summaries` (`deal_id`);
--> statement-breakpoint
CREATE TABLE `fa_investment_firms` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text,
	`org_name` text NOT NULL,
	`org_english_name` text DEFAULT '' NOT NULL,
	`preferred_tracks` text DEFAULT '[]' NOT NULL,
	`org_description` text DEFAULT '' NOT NULL,
	`ic_mechanism` text DEFAULT '' NOT NULL,
	`fund_type` text DEFAULT '[]' NOT NULL,
	`investment_stages` text DEFAULT '[]' NOT NULL,
	`latest_meeting_notes` text DEFAULT '' NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fa_investment_firms_room_idx` ON `fa_investment_firms` (`room_id`);
--> statement-breakpoint
CREATE TABLE `fa_investor_contacts` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text,
	`firm_id` text,
	`name` text NOT NULL,
	`english_name` text DEFAULT '' NOT NULL,
	`preferred_tracks` text DEFAULT '[]' NOT NULL,
	`investment_stages` text DEFAULT '[]' NOT NULL,
	`email` text DEFAULT '' NOT NULL,
	`wechat` text DEFAULT '' NOT NULL,
	`phone` text DEFAULT '' NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`past_investments` text DEFAULT '' NOT NULL,
	`latest_meeting_notes` text DEFAULT '' NOT NULL,
	`education_background` text DEFAULT '' NOT NULL,
	`work_experience` text DEFAULT '' NOT NULL,
	`investment_preference` text DEFAULT '' NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text
);
--> statement-breakpoint
CREATE INDEX `fa_investor_contacts_firm_idx` ON `fa_investor_contacts` (`firm_id`);
--> statement-breakpoint
CREATE TABLE `fa_custom_options` (
	`id` text PRIMARY KEY NOT NULL,
	`category` text NOT NULL,
	`label` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `fa_track_categories` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`parent_id` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `fa_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`chinese_name` text DEFAULT '' NOT NULL,
	`english_name` text DEFAULT '' NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`joined_at` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `fa_ext_deal_state_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`deal_id` text NOT NULL,
	`from_status` text,
	`to_status` text NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`actor_id` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `fa_ext_deal_state_changes_deal_idx` ON `fa_ext_deal_state_changes` (`deal_id`);
--> statement-breakpoint
CREATE TABLE `fa_ext_activity_log` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_id` text,
	`source` text NOT NULL,
	`resource` text NOT NULL,
	`record_id` text NOT NULL,
	`action` text NOT NULL,
	`deal_id` text,
	`changes` text,
	`evidence` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `fa_ext_activity_log_deal_idx` ON `fa_ext_activity_log` (`deal_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE `fa_ext_id_map` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`old_id` text NOT NULL,
	`new_id` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fa_ext_id_map_old_idx` ON `fa_ext_id_map` (`kind`,`old_id`);
