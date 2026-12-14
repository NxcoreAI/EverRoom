-- 概览的下一步已经不画在卡上，改成写进下一次概览的提示词里：这一列记这一轮建的待办（编号、原话、建的时间）。
-- 概览卡上不再有“下一步”，助手建好待办就够了；提示词带着这些待办的去向，没做完的不再重复写进下一步。
ALTER TABLE `fa_ext_deal_summaries` ADD `step_todo_history` text;
--> statement-breakpoint
-- 已有的行把记着的待办抄进历史：建的时间取待办自己的创建时间，认不出时用总结的生成时间。
UPDATE `fa_ext_deal_summaries` AS s
SET `step_todo_history` = (
  SELECT json_group_array(json_object(
    'id', e.value,
    'step', coalesce(json_extract(s.`step_todo_steps`, '$[' || e.key || ']'), ''),
    'createdAt', coalesce(
      strftime('%Y-%m-%dT%H:%M:%fZ', t.`created_at` / 1000.0, 'unixepoch'),
      strftime('%Y-%m-%dT%H:%M:%fZ', s.`generated_at` / 1000.0, 'unixepoch')
    )
  ))
  FROM json_each(s.`step_todos`) AS e
  LEFT JOIN `fa_deal_todos` AS t ON t.id = e.value
  WHERE e.value IS NOT NULL
)
WHERE s.`step_todos` IS NOT NULL
  AND json_valid(s.`step_todos`)
  AND json_array_length(s.`step_todos`) > 0;