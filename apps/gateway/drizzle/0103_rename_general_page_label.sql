-- 界面上的“总助手”改叫“首页”。工作台对话的页面标签跟着换，
-- 老会话也一起换，升级后以前那段对话还在。项目前缀 `FA ` 不变。
UPDATE `agent_sessions` SET `page_label` = 'FA 首页' WHERE `page_label` = 'FA 总助手';
