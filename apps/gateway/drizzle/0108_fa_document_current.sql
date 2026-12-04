-- 项目文件里哪一版是当前版：同一份文件的各版里只标一版，历史版留着备查。只在本机用，不同步云端。
ALTER TABLE `fa_deal_documents` ADD `is_current` integer DEFAULT true NOT NULL;
