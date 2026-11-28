-- 同事表加“在职目录里有这一行”。离职不删档案行：历史记录里的负责人、参会人要靠它显示姓名。
-- 老库的存量行都是在职，默认 1；加列时自动回填。
ALTER TABLE `fa_profiles` ADD `in_directory` integer DEFAULT true NOT NULL;