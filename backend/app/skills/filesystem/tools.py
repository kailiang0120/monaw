from __future__ import annotations

import json
import os
from collections.abc import Iterable
from pathlib import Path
from typing import Any, Callable

from app.agent.controller_policy import ActionType, resolve_permission
from app.agent.durable.operation_execution import without_effect
from app.agent.execution_resume import register_executor
from app.skills.computer_use import window_ops
from app.skills.filesystem import file_ops
from app.skills.filesystem.file_preview import preview_file


_MAX_BATCH_ITEMS = 50
_TRANSFER_ITEM = {
    "type": "object",
    "properties": {
        "source": {"type": "string"},
        "destination": {"type": "string"},
        "overwrite": {"type": "boolean", "default": False},
        "create_parents": {"type": "boolean", "default": True},
    },
    "required": ["source", "destination"],
}


def _explorer_reveal(path: str) -> str:
    path_obj = Path(path)
    return window_ops._ctrl_select_in_explorer(str(path_obj.parent), path_obj.name)


def _batch_results(items, fn):
    results = []
    for item in items or []:
        try:
            result = fn(item)
            decoded = json.loads(result) if isinstance(result, str) else result
        except Exception as exc:
            decoded = {"status": "error", "error": str(exc)}
        results.append(decoded)
        status = decoded.get("status")
        if status in {"blocked", "pending_approval", "pending_access_grant", "error"}:
            terminal = dict(decoded)
            terminal["results"] = results
            terminal["count"] = len(results)
            return json.dumps(terminal, ensure_ascii=False)
    return json.dumps({"status": "ok", "operation": "batch", "results": results, "count": len(results)}, ensure_ascii=False)


def _batch_error(error: str) -> str:
    return without_effect(json.dumps(
        {"status": "error", "reason_code": "invalid_batch", "error": f"{error} Nothing was changed.",
         "results": [], "count": 0},
        ensure_ascii=False,
    ))


def _pinned(path: object) -> str:
    # An approval can resume elsewhere; keep the folder the user was shown.
    return file_ops._policy_target_path(path) if isinstance(path, str) and path.strip() else ""


def _transfer_items(items: object) -> list[dict[str, Any]]:
    normalized = []
    for number, item in enumerate(items if isinstance(items, list) else [], start=1):
        if not isinstance(item, dict) or set(item) - _TRANSFER_ITEM["properties"].keys():
            raise ValueError(f"Item {number} may only contain source, destination, overwrite and create_parents.")
        source, destination = _pinned(item.get("source")), _pinned(item.get("destination"))
        if not source or not destination:
            raise ValueError(f"Item {number} needs a source and a destination.")
        normalized.append({
            "source": source,
            "destination": destination,
            "overwrite": bool(item.get("overwrite", False)),
            "create_parents": bool(item.get("create_parents", True)),
        })
    return normalized


def _transfer_problem(operation: str, item: dict[str, Any]) -> str:
    """Why this item cannot start, checked for the whole list before any change."""
    source, destination = file_ops._resolve_path(item["source"]), file_ops._resolve_path(item["destination"])
    for path in (item["source"], item["destination"]):
        if file_ops._validate_path_shape(path, operation=operation):
            return f"The path is not allowed: {path}."
    if not source.exists():
        return f"Source not found: {source}."
    overlap = file_ops._overlap_error(source, destination, operation=operation)
    if overlap:
        return f"Source and destination overlap: {source} -> {destination}."
    if file_ops._same_resolved_path(source, destination):
        return ""
    if destination.exists() and not item["overwrite"]:
        return f"Destination already exists: {destination}."
    if not destination.parent.exists() and not item["create_parents"]:
        return f"Parent directory does not exist: {destination.parent}."
    return ""


def _gate_batch(
    tool_name: str,
    targets: list[tuple[ActionType, str]],
    description: str,
    payload: dict[str, Any],
    problems: Callable[[], Iterable[str]],
    approved: bool,
) -> str | None:
    """Settle permission for every target first, with one approval for the list."""
    confirmation = None
    targets = list(dict.fromkeys(targets))
    for action, path in targets:
        if file_ops._sensitive_path_blocked(path):
            return without_effect(json.dumps({"status": "blocked", "reason_code": "sensitive_file_blocked",
                "error": f"Known credential files require a dedicated trusted flow: {path}"}, ensure_ascii=False))
        decision = resolve_permission(action, target_path=path, consume_once_grants=False)
        if decision.blocked:
            return without_effect(file_ops._blocked_result(decision))
        if approved:
            continue
        if decision.requires_access_grant:
            return file_ops._pending_access_grant_result(
                decision, path=path, action_context=description,
                requested_access=file_ops._p3_grant_access_name(action),
            )
        if decision.requires_confirmation and confirmation is None:
            confirmation = (action, path, decision)
    problem = next(filter(None, problems()), "")
    if problem:
        return _batch_error(problem)
    if approved:
        return None
    for action, path in targets:
        resolve_permission(action, target_path=path)  # Use up one-time grants.
    if confirmation is None:
        return None
    action, path, decision = confirmation
    return file_ops._pending_approval_result(
        decision, tool_name=tool_name, action_type=action.value, path=path,
        action_description=description, payload_args=payload,
    )


def _run_batch(
    tool_name: str,
    items: list,
    *,
    payload_key: str,
    targets: list[tuple[ActionType, str]],
    lines: list[str],
    problems: Callable[[], Iterable[str]],
    run_item: Callable[[Any], str],
    approved: bool,
) -> str:
    verb = tool_name.split("_")[1].title()
    description = f"{verb} {len(items)} item{'s' if len(items) != 1 else ''}: " + "; ".join(lines)
    gate = _gate_batch(tool_name, targets, description, {payload_key: items}, problems, approved)
    if gate is None:
        return _batch_results(items, run_item)
    pending = json.loads(gate)
    if pending["status"] not in {"pending_approval", "pending_access_grant"}:
        return gate
    # One pending result with no earlier item proves that nothing has run yet.
    return json.dumps({**pending, "results": [pending], "count": 1}, ensure_ascii=False)


def _transfer_many(tool_name: str, items: object, *, approved: bool) -> str:
    operation = tool_name.split("_")[1]
    try:
        batch = _transfer_items(items)
    except ValueError as exc:
        return _batch_error(str(exc))
    if not 0 < len(batch) <= _MAX_BATCH_ITEMS:
        return _batch_error(f"A batch needs 1 to {_MAX_BATCH_ITEMS} items.")
    destinations = [os.path.normcase(item["destination"]) for item in batch]
    if len(set(destinations)) != len(destinations):
        return _batch_error("Two items have the same destination.")
    source_action = ActionType.READ if operation == "copy" else ActionType.MUTATE
    targets = [target for item in batch for target in (
        (source_action, item["source"]), (ActionType.MUTATE, item["destination"]))]
    gate_first = [] if operation == "copy" else [
        # Replacing a folder removes its whole tree, so it is gated as a delete.
        (ActionType.DELETE, item["destination"]) for item in batch
        if item["overwrite"] and file_ops._resolve_path(item["destination"]).is_dir()
        and not file_ops._same_resolved_path(
            file_ops._resolve_path(item["source"]), file_ops._resolve_path(item["destination"]))
    ]
    handler = file_ops.fs_copy if operation == "copy" else file_ops.fs_move

    def run_item(item: dict[str, Any]) -> str:
        return handler(item["source"], item["destination"], item["overwrite"], item["create_parents"], _bypass_gate=True)

    return _run_batch(
        tool_name, batch, payload_key="items", targets=gate_first + targets,
        lines=[f"{item['source']} -> {item['destination']}{' (overwrite)' if item['overwrite'] else ''}" for item in batch],
        problems=lambda: (_transfer_problem(operation, item) for item in batch),
        run_item=run_item, approved=approved,
    )


def _delete_many(paths: object, *, approved: bool) -> str:
    batch = [_pinned(path) for path in paths] if isinstance(paths, list) else []
    if not 0 < len(batch) <= _MAX_BATCH_ITEMS or not all(batch):
        return _batch_error(f"A batch needs 1 to {_MAX_BATCH_ITEMS} paths.")
    if len({os.path.normcase(path) for path in batch}) != len(batch):
        return _batch_error("The same path is listed twice.")
    targets = [(ActionType.DELETE, path) for path in batch]

    def problem(path: str) -> str:
        if file_ops._validate_path_shape(path, operation="delete"):
            return f"The path is not allowed: {path}."
        return "" if file_ops._resolve_path(path).exists() else f"Path not found: {path}."

    return _run_batch(
        "fs_delete_many", batch, payload_key="paths", targets=targets, lines=batch,
        problems=lambda: map(problem, batch),
        run_item=lambda path: file_ops.fs_delete(path, _bypass_gate=True), approved=approved,
    )


def _fs_copy_many(items: list[dict]) -> str:
    return _transfer_many("fs_copy_many", items, approved=False)


def _fs_move_many(items: list[dict]) -> str:
    return _transfer_many("fs_move_many", items, approved=False)


def _fs_delete_many(paths: list[str]) -> str:
    return _delete_many(paths, approved=False)


register_executor(
    "fs_copy_many", lambda raw: _transfer_many("fs_copy_many", json.loads(raw).get("items"), approved=True))
register_executor(
    "fs_move_many", lambda raw: _transfer_many("fs_move_many", json.loads(raw).get("items"), approved=True))
register_executor("fs_delete_many", lambda raw: _delete_many(json.loads(raw).get("paths"), approved=True))


_DIRECTORY_WALK_TIMEOUT_SECONDS = 60.0
_DIRECTORY_WALK_CALLABLES = {file_ops.file_list, file_ops.file_glob, file_ops.file_tree, file_ops.file_search}


def _params(properties: dict[str, Any], required: list[str] | None = None) -> dict[str, Any]:
    return {"type": "object", "properties": properties, "required": required or []}


def _tool(
    name: str,
    description: str,
    parameters: dict[str, Any],
    callable_: Callable,
    *,
    domain: str = "filesystem",
    visible: bool = True,
    deprecated_alias_for: str = "",
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    tool = {
        "name": name,
        "description": description,
        "parameters": parameters,
        "callable": callable_,
        "domain": domain,
        "execution_mode": "sync_stateless",
        "affinity_group": None,
        "visible_to_model": visible,
        "metadata": metadata or {"parallel_safe": False, "resource_locks": ["filesystem"], "mutates_state": True},
    }
    if deprecated_alias_for:
        tool["deprecated_alias_for"] = deprecated_alias_for
    if callable_ in _DIRECTORY_WALK_CALLABLES:
        # Backstop so a slow walk surfaces as a tool error instead of an endless spinner.
        tool["timeout_seconds"] = _DIRECTORY_WALK_TIMEOUT_SECONDS
    return tool


def _legacy_alias(
    name: str,
    canonical_name: str,
    parameters: dict[str, Any],
    callable_: Callable,
    *,
    domain: str = "filesystem",
    metadata: dict[str, Any],
) -> dict[str, Any]:
    return _tool(
        name,
        f"Legacy alias for {canonical_name}.",
        parameters,
        callable_,
        domain=domain,
        visible=False,
        deprecated_alias_for=canonical_name,
        metadata=metadata,
    )


_PATH = {"path": {"type": "string", "description": "Local filesystem path."}}
_PATH_PARAMS = _params(_PATH, ["path"])
_TREE_PARAMS = _params(
    {**_PATH, "depth": {"type": "integer", "default": 2}, "limit": {"type": "integer", "default": 200}},
    ["path"],
)
_HASH_PARAMS = _params({**_PATH, "algorithm": {"type": "string", "default": "sha256"}}, ["path"])
_COPY_MOVE_PARAMS = _params(
    {
        "source": {"type": "string"},
        "destination": {"type": "string"},
        "overwrite": {"type": "boolean", "default": False},
        "create_parents": {"type": "boolean", "default": True},
        "dry_run": {"type": "boolean", "default": False},
    },
    ["source", "destination"],
)
_LEGACY_COPY_MOVE_PARAMS = _params(
    {"source": {"type": "string"}, "destination": {"type": "string"}},
    ["source", "destination"],
)
_READ_METADATA = {"parallel_safe": True, "resource_locks": [], "mutates_state": False, "risk_level": "low"}
_MUTATE_METADATA = {"parallel_safe": False, "resource_locks": ["filesystem"], "mutates_state": True, "risk_level": "medium"}
_DELETE_METADATA = {"parallel_safe": False, "resource_locks": ["filesystem"], "mutates_state": True, "risk_level": "high"}
_EXPLORER_METADATA = {"parallel_safe": False, "resource_locks": ["desktop", "explorer"], "mutates_state": True, "risk_level": "low"}
_BATCH_METADATA = {
    "parallel_safe": False,
    "resource_locks": ["filesystem"],
    "mutates_state": True,
    "risk_level": "medium",
    "dynamic_load": True,
    "search_tags": ["batch", "multiple files", "bulk", "copy many", "move many", "delete many"],
}


def register_tools(registry, _settings=None) -> None:
    registry.extend(
        [
            _tool(
                "fs_stat",
                "Return existence and metadata for a file or directory.",
                _PATH_PARAMS,
                file_ops.file_stat,
                metadata=_READ_METADATA,
            ),
            _tool(
                "fs_list",
                "List files in a directory. Use pattern and recursive=true for glob-style discovery.",
                _params(
                    {
                        **_PATH,
                        "pattern": {"type": "string", "default": "*"},
                        "recursive": {"type": "boolean", "default": False},
                        "limit": {"type": "integer", "default": 200},
                    },
                    ["path"],
                ),
                file_ops.file_list,
                metadata=_READ_METADATA,
            ),
            _tool(
                "fs_tree",
                "Return a shallow directory tree.",
                _TREE_PARAMS,
                file_ops.file_tree,
                metadata=_READ_METADATA,
            ),
            _tool(
                "fs_read",
                "Read a size-limited slice of a local file.",
                _params(
                    {
                        **_PATH,
                        "start": {"type": "integer", "default": 0},
                        "max_bytes": {"type": "integer", "default": 65536},
                        "encoding": {"type": "string", "default": "utf-8"},
                    },
                    ["path"],
                ),
                file_ops.file_read,
                metadata=_READ_METADATA,
            ),
            {
                **_tool(
                    "preview_file",
                    "Look at a local web page (.html, .svg), PowerPoint deck (.pptx) or picture. Returns pictures of it, for a "
                    "page on desktop and phone, plus script errors, missing files and sideways scrolling. Use it to check "
                    "visual work before finishing.",
                    _PATH_PARAMS,
                    preview_file,
                    metadata={**_READ_METADATA, "parallel_safe": False, "observation": True, "repeat_safe": True},
                ),
                "execution_mode": "async",
                # PowerPoint alone may take 100 s to start and export.
                "timeout_seconds": 130.0,
            },
            _tool(
                "fs_search",
                "Search text files under a file or directory.",
                _params(
                    {
                        **_PATH,
                        "query": {"type": "string"},
                        "glob": {"type": "string", "default": "**/*"},
                        "max_results": {"type": "integer", "default": 50},
                        "case_sensitive": {"type": "boolean", "default": False},
                    },
                    ["path", "query"],
                ),
                file_ops.file_search,
                metadata=_READ_METADATA,
            ),
            _tool(
                "fs_hash",
                "Hash a local file.",
                _HASH_PARAMS,
                file_ops.file_hash,
                metadata=_READ_METADATA,
            ),
            _tool(
                "fs_write",
                "Write text to a local file.",
                _params(
                    {
                        **_PATH,
                        "content": {"type": "string", "default": ""},
                        "overwrite": {"type": "boolean", "default": False},
                        "create_parents": {"type": "boolean", "default": True},
                        "encoding": {"type": "string", "default": "utf-8"},
                        "dry_run": {"type": "boolean", "default": False},
                    },
                    ["path", "content"],
                ),
                file_ops.file_write,
                metadata=_MUTATE_METADATA,
            ),
            _tool(
                "fs_append",
                "Append text to a local file.",
                _params(
                    {
                        **_PATH,
                        "content": {"type": "string", "default": ""},
                        "create_parents": {"type": "boolean", "default": True},
                        "encoding": {"type": "string", "default": "utf-8"},
                        "dry_run": {"type": "boolean", "default": False},
                    },
                    ["path", "content"],
                ),
                file_ops.file_append,
                metadata=_MUTATE_METADATA,
            ),
            _tool(
                "fs_patch",
                "Replace text in a local file.",
                _params(
                    {
                        **_PATH,
                        "old": {"type": "string"},
                        "new": {"type": "string", "default": ""},
                        "count": {"type": "integer", "default": 1},
                        "encoding": {"type": "string", "default": "utf-8"},
                        "dry_run": {"type": "boolean", "default": False},
                    },
                    ["path", "old", "new"],
                ),
                file_ops.file_patch,
                metadata=_MUTATE_METADATA,
            ),
            _tool(
                "fs_mkdir",
                "Create a directory.",
                _params(
                    {
                        **_PATH,
                        "parents": {"type": "boolean", "default": True},
                        "exist_ok": {"type": "boolean", "default": True},
                        "dry_run": {"type": "boolean", "default": False},
                    },
                    ["path"],
                ),
                file_ops.fs_mkdir,
                metadata=_MUTATE_METADATA,
            ),
            _tool(
                "fs_copy",
                "Copy a file or directory.",
                _COPY_MOVE_PARAMS,
                file_ops.fs_copy,
                metadata=_MUTATE_METADATA,
            ),
            _tool(
                "fs_move",
                "Move a file or directory.",
                _COPY_MOVE_PARAMS,
                file_ops.fs_move,
                metadata=_MUTATE_METADATA,
            ),
            _tool(
                "fs_rename",
                "Rename a file or directory within its current parent directory.",
                _params(
                    {
                        **_PATH,
                        "new_name": {"type": "string"},
                        "overwrite": {"type": "boolean", "default": False},
                        "dry_run": {"type": "boolean", "default": False},
                    },
                    ["path", "new_name"],
                ),
                file_ops.fs_rename,
                metadata=_MUTATE_METADATA,
            ),
            _tool(
                "fs_delete",
                "Delete a file or directory.",
                _params(
                    {
                        **_PATH,
                        "recursive": {"type": "boolean", "default": True},
                        "dry_run": {"type": "boolean", "default": False},
                    },
                    ["path"],
                ),
                file_ops.fs_delete,
                metadata=_DELETE_METADATA,
            ),
            _tool(
                "explorer_open",
                "Open a folder in Windows Explorer.",
                _PATH_PARAMS,
                window_ops._ctrl_open_folder,
                domain="desktop",
                metadata=_EXPLORER_METADATA,
            ),
            _tool(
                "explorer_reveal",
                "Open Windows Explorer and reveal a specific file or folder.",
                _PATH_PARAMS,
                _explorer_reveal,
                domain="desktop",
                metadata=_EXPLORER_METADATA,
            ),
            _tool(
                "fs_copy_many",
                f"Copy 1 to {_MAX_BATCH_ITEMS} files or folders with one approval for the list. Stops at the first error; no Undo.",
                _params({"items": {"type": "array", "items": _TRANSFER_ITEM}}, ["items"]),
                _fs_copy_many,
                visible=False,
                metadata=_BATCH_METADATA,
            ),
            _tool(
                "fs_move_many",
                f"Move 1 to {_MAX_BATCH_ITEMS} files or folders with one approval for the list. Stops at the first error; no Undo.",
                _params({"items": {"type": "array", "items": _TRANSFER_ITEM}}, ["items"]),
                _fs_move_many,
                visible=False,
                metadata=_BATCH_METADATA,
            ),
            _tool(
                "fs_delete_many",
                f"Delete 1 to {_MAX_BATCH_ITEMS} files or folders with one approval for the list. Stops at the first error; no Undo.",
                _params({"paths": {"type": "array", "items": {"type": "string"}}}, ["paths"]),
                _fs_delete_many,
                visible=False,
                metadata=_BATCH_METADATA,
            ),
            _legacy_alias("file_reader", "fs_read", _PATH_PARAMS, file_ops.read_file_compat, metadata=_READ_METADATA),
            _legacy_alias("file_stat", "fs_stat", _PATH_PARAMS, file_ops.file_stat, metadata=_READ_METADATA),
            _legacy_alias("file_exists", "fs_stat", _PATH_PARAMS, file_ops.file_exists, metadata=_READ_METADATA),
            _legacy_alias("file_tree", "fs_tree", _TREE_PARAMS, file_ops.file_tree, metadata=_READ_METADATA),
            _legacy_alias("file_hash", "fs_hash", _HASH_PARAMS, file_ops.file_hash, metadata=_READ_METADATA),
            _legacy_alias("open_folder", "explorer_open", _PATH_PARAMS, window_ops._ctrl_open_folder, domain="desktop", metadata=_EXPLORER_METADATA),
            _legacy_alias("select_in_explorer", "explorer_reveal", _PATH_PARAMS, _explorer_reveal, domain="desktop", metadata=_EXPLORER_METADATA),
            _legacy_alias("create_folder", "fs_mkdir", _PATH_PARAMS, file_ops.fs_mkdir, metadata=_MUTATE_METADATA),
            _legacy_alias("copy", "fs_copy", _LEGACY_COPY_MOVE_PARAMS, file_ops.fs_copy, metadata=_MUTATE_METADATA),
            _legacy_alias("move", "fs_move", _LEGACY_COPY_MOVE_PARAMS, file_ops.fs_move, metadata=_MUTATE_METADATA),
            _legacy_alias("delete", "fs_delete", _PATH_PARAMS, file_ops.fs_delete, metadata=_DELETE_METADATA),
            _legacy_alias(
                "create_file",
                "fs_write",
                _params(
                    {
                        **_PATH,
                        "content": {"type": "string", "default": ""},
                        "file_type": {"type": "string", "enum": ["text", "xlsx", "docx"], "default": "text"},
                    },
                    ["path"],
                ),
                file_ops.create_file_compat,
                metadata=_MUTATE_METADATA,
            ),
            _legacy_alias(
                "file_list",
                "fs_list",
                _params(
                    {
                        **_PATH,
                        "pattern": {"type": "string", "default": "*"},
                        "recursive": {"type": "boolean", "default": False},
                        "limit": {"type": "integer", "default": 200},
                    },
                    ["path"],
                ),
                file_ops.file_list,
                metadata=_READ_METADATA,
            ),
            _legacy_alias(
                "file_glob",
                "fs_list",
                _params({**_PATH, "pattern": {"type": "string", "default": "**/*"}, "limit": {"type": "integer", "default": 200}}, ["path"]),
                file_ops.file_glob,
                metadata=_READ_METADATA,
            ),
            _legacy_alias(
                "file_read",
                "fs_read",
                _params(
                    {
                        **_PATH,
                        "start": {"type": "integer", "default": 0},
                        "max_bytes": {"type": "integer", "default": 65536},
                        "encoding": {"type": "string", "default": "utf-8"},
                    },
                    ["path"],
                ),
                file_ops.file_read,
                metadata=_READ_METADATA,
            ),
            _legacy_alias(
                "file_write",
                "fs_write",
                _params(
                    {
                        **_PATH,
                        "content": {"type": "string", "default": ""},
                        "overwrite": {"type": "boolean", "default": False},
                        "create_parents": {"type": "boolean", "default": True},
                        "encoding": {"type": "string", "default": "utf-8"},
                        "dry_run": {"type": "boolean", "default": False},
                    },
                    ["path", "content"],
                ),
                file_ops.file_write,
                metadata=_MUTATE_METADATA,
            ),
            _legacy_alias(
                "file_append",
                "fs_append",
                _params(
                    {
                        **_PATH,
                        "content": {"type": "string", "default": ""},
                        "create_parents": {"type": "boolean", "default": True},
                        "encoding": {"type": "string", "default": "utf-8"},
                        "dry_run": {"type": "boolean", "default": False},
                    },
                    ["path", "content"],
                ),
                file_ops.file_append,
                metadata=_MUTATE_METADATA,
            ),
            _legacy_alias(
                "file_patch",
                "fs_patch",
                _params(
                    {
                        **_PATH,
                        "old": {"type": "string"},
                        "new": {"type": "string", "default": ""},
                        "count": {"type": "integer", "default": 1},
                        "encoding": {"type": "string", "default": "utf-8"},
                        "dry_run": {"type": "boolean", "default": False},
                    },
                    ["path", "old", "new"],
                ),
                file_ops.file_patch,
                metadata=_MUTATE_METADATA,
            ),
            _legacy_alias(
                "file_search",
                "fs_search",
                _params(
                    {
                        **_PATH,
                        "query": {"type": "string"},
                        "glob": {"type": "string", "default": "**/*"},
                        "max_results": {"type": "integer", "default": 50},
                        "case_sensitive": {"type": "boolean", "default": False},
                    },
                    ["path", "query"],
                ),
                file_ops.file_search,
                metadata=_READ_METADATA,
            ),
            _legacy_alias(
                "rename",
                "fs_rename",
                _params({**_PATH, "new_name": {"type": "string"}}, ["path", "new_name"]),
                file_ops.fs_rename,
                metadata=_MUTATE_METADATA,
            ),
        ]
    )
