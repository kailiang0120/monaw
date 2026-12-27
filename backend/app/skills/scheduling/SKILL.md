---
name: scheduling
description: Create and manage local scheduled agent tasks, including cron schedules, from chat.
display_name: Scheduled tasks
summary: Create and manage one-time, interval, and cron-based agent tasks.
version: 1.0.0
enabled_by_default: true
always: true
tier: internal
---

Use scheduled task tools when the user asks the agent to run a prompt later, repeatedly, or on a cron schedule.

Rules:
- For natural-language scheduling requests, convert the request into a clear title, prompt, schedule kind, timezone, and cron expression or interval.
- Use `scheduled_task_create` to create cron, interval, or one-time tasks.
- Use `scheduled_task_list` to find a task and its id, `scheduled_task_run_now` to run it at once, and `scheduled_task_delete` to remove it. No tool edits a task: the user can edit it under Scheduled in the sidebar, or you can delete it and create a new one when they agree.
- These tools are hidden until needed: call `tool_search` with a query like `scheduled task cron`.
- Keep confirmations short and include the next run time returned by the tool.
