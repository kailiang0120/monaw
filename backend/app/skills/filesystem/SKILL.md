---
name: filesystem
description: Windows filesystem operations with policy gating.
display_name: File management
summary: Read, write, search, and manage files through policy-gated tools.
version: 1.0.0
enabled_by_default: true
always: true
tier: internal
os:
  - windows
---

Use these tools for file and folder operations.

Rules:
- Prefer `fs_stat`, `fs_list`, `fs_tree`, `fs_read`, `fs_search`, `fs_hash`, `fs_write`, `fs_append`, `fs_patch`, `fs_mkdir`, `fs_copy`, `fs_move`, `fs_rename`, and `fs_delete` for direct file and folder work.
- Find files by name with `fs_list` (`pattern`, `recursive=true`) and by content with `fs_search`.
- To copy, move, or delete several files with one approval, load `fs_copy_many`, `fs_move_many`, or `fs_delete_many` with `tool_search`. These batches cannot be undone from Monaw.
- Use `explorer_open` or `explorer_reveal` only when the user needs Windows Explorer to open or show a path.
- Prefer exact paths over descriptions.
- Delete is high-risk and may require approval.
