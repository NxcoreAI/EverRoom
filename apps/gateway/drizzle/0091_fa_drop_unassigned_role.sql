-- 团队角色的预置里去掉“未分配”：线上版没分工时存的是空文字，留着一项同步时对不上。
DELETE FROM `fa_custom_options` WHERE `category` = 'team_role' AND `label` = '未分配';
