-- 资料整理功能已去掉（2026-12-02 用户决定）：删掉它建的六张表和留下的任务。
-- 数据已经清空过一轮；这里只删结构，别人的表不动。
DROP TABLE IF EXISTS `fa_material_evidences`;
--> statement-breakpoint
DROP TABLE IF EXISTS `fa_material_conflicts`;
--> statement-breakpoint
DROP TABLE IF EXISTS `fa_material_decisions`;
--> statement-breakpoint
DROP TABLE IF EXISTS `fa_material_web_checks`;
--> statement-breakpoint
DROP TABLE IF EXISTS `fa_material_runs`;
--> statement-breakpoint
DROP TABLE IF EXISTS `fa_material_gap_marks`;
--> statement-breakpoint
DELETE FROM `jobs` WHERE `type` = 'fa.materials.run';