-- 金额口径统一到元之前的存量修正：旧库（线上系统）里项目档案的预计融资按万元存，其余金额按元存。
-- 本地这一列在 2026-12-04 被一次错误的换算写过：写入路径把“接口上的元”又除了一万，整列变成了小数或小整数。
-- 原来整万的值从小数反推得回（0.1 → 1000），从 1 到 9999 之间的整数无法和真实的“一万”区分，这条迁移不动它们，
-- 也不判断数值合不合理：那是录入的事，留给用户自己改。
UPDATE `fa_projects`
SET `estimated_funding_min` = CAST(ROUND(`estimated_funding_min` * 10000) AS INTEGER)
WHERE `estimated_funding_min` IS NOT NULL
  AND typeof(`estimated_funding_min`) = 'real'
  AND ABS(`estimated_funding_min`) > 0
  AND ABS(`estimated_funding_min`) < 1;
--> statement-breakpoint
UPDATE `fa_projects`
SET `estimated_funding_max` = CAST(ROUND(`estimated_funding_max` * 10000) AS INTEGER)
WHERE `estimated_funding_max` IS NOT NULL
  AND typeof(`estimated_funding_max`) = 'real'
  AND ABS(`estimated_funding_max`) > 0
  AND ABS(`estimated_funding_max`) < 1;
-- 理工全盛：这次事故前是 100000000 / 200000000（旧库按万元记时就是 1 亿、2 亿），被写成 10000 / 20000，
-- 这个值从数据本身推不回来，按事故前读到的原值写回。条件带上现在的值，用户已经改过就不动。
--> statement-breakpoint
UPDATE `fa_projects`
SET `estimated_funding_min` = 100000000, `estimated_funding_max` = 200000000
WHERE `id` = '9b6250b5-af6e-49b5-b532-f78c9ae7e59e'
  AND `estimated_funding_min` = 10000
  AND `estimated_funding_max` = 20000;
