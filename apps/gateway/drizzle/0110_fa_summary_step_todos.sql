-- 概览页的下一步自动建成待办：每条下一步对应的待办行编号和建时的原话，两列按 next_steps 的顺序对齐。
-- 写完总结就按这两列和待办表逐条核对：建过的跳过（包括勾掉的）；待办被删过的记着原话，按同一句话再找，不重复建。
ALTER TABLE `fa_ext_deal_summaries` ADD `step_todos` text;
--> statement-breakpoint
ALTER TABLE `fa_ext_deal_summaries` ADD `step_todo_steps` text;