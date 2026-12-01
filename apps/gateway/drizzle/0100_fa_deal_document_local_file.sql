-- 项目文件的原件在本地的哪一份。云端只记旧系统的存储路径，参不参与同步：
-- 只在本地写，同步的推送和拉取都不碰这一列（见 fa-sync/sync.ts 的 LOCAL_ONLY_COLUMNS）。
ALTER TABLE `fa_deal_documents` ADD `local_file_id` text;--> statement-breakpoint
CREATE INDEX `fa_deal_documents_local_file_idx` ON `fa_deal_documents` (`local_file_id`);