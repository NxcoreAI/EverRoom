-- 会前简报多存几样：助手写的参会简报和对外版，导出过的 Word、PDF 的记录，以及报告自己的进度。
-- 都加在已有表上，可空；老库升级只加列，不动已有行。
ALTER TABLE `fa_meeting_briefs` ADD `report` text;
--> statement-breakpoint
ALTER TABLE `fa_meeting_briefs` ADD `shareable` text;
--> statement-breakpoint
ALTER TABLE `fa_meeting_briefs` ADD `exports` text;
--> statement-breakpoint
ALTER TABLE `fa_meeting_briefs` ADD `report_state` text;
--> statement-breakpoint
ALTER TABLE `fa_meeting_briefs` ADD `report_attempts` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `fa_meeting_briefs` ADD `report_next_at` integer;
--> statement-breakpoint
ALTER TABLE `fa_meeting_briefs` ADD `report_generated_at` integer;