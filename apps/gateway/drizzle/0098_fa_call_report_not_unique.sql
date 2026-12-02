-- 立项评估（通话报告）去唯一：云端允许一个项目多份，同步整表拉时第二条插不进去。
-- 本地“一个项目一份”由规则层拦着（重复新建返回已有的那一条），列表按时间倒序取第一份。
DROP INDEX IF EXISTS `fa_deal_call_reports_deal_idx`;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `fa_deal_call_reports_deal_idx` ON `fa_deal_call_reports` (`deal_id`);