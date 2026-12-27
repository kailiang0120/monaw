"""Names of the files in a chat's working folder, for picking one by typing `@`."""

from __future__ import annotations

import os
import threading
import time
from collections import deque
from pathlib import Path

from app.agent.conversation_workspace import current_workspace_dir

# Folders a person does not mean when naming a project file; some hold far more files than the project.
_SKIPPED_FOLDERS = {
    ".git", ".hg", ".svn", "node_modules", "bower_components", "__pycache__", ".venv", "venv", ".tox", ".nox",
    ".mypy_cache", ".pytest_cache", ".ruff_cache", ".cache", ".gradle", ".next", ".nuxt", ".turbo", ".parcel-cache",
}
_MAX_ENTRIES = 20_000
_SCAN_SECONDS = 1.5
_CACHE_SECONDS = 15.0  # one list serves the letters of one mention

_cache: tuple[str, float, list[tuple[str, bool]], bool] | None = None
_lock = threading.Lock()


def _scan(base: str) -> tuple[list[tuple[str, bool]], bool]:
    """(path, is_folder) below ``base``, nearest first, and whether the list is complete. Links are not followed."""
    from app.agent.controller_policy import blocked_roots_below
    from app.skills.filesystem.file_ops import _is_link_entry

    blocked = {os.path.normcase(root) for root in blocked_roots_below(base)}
    deadline = time.monotonic() + _SCAN_SECONDS
    found: list[tuple[str, bool]] = []
    pending = deque([("", base)])
    while pending:
        prefix, folder = pending.popleft()
        try:
            with os.scandir(folder) as entries:
                children = sorted(entries, key=lambda entry: entry.name.lower())
        except OSError:
            if not prefix:
                raise
            continue
        for entry in children:
            if len(found) >= _MAX_ENTRIES or time.monotonic() > deadline:
                return found, False
            try:
                is_folder = entry.is_dir(follow_symlinks=False)
                if _is_link_entry(entry) or not (is_folder or entry.is_file()):
                    continue
            except OSError:
                continue
            if is_folder and (entry.name.lower() in _SKIPPED_FOLDERS or os.path.normcase(entry.path) in blocked):
                continue
            path = prefix + entry.name
            found.append((path, is_folder))
            if is_folder:
                pending.append((path + "/", entry.path))
    return found, True


def _rank(path: str, query: str) -> int | None:
    path = path.lower()
    name = path.rpartition("/")[2]
    if name.startswith(query):
        return 0
    if query in name:
        return 1
    return 2 if query in path else None


def search_workspace_files(workspace_dir: str, query: str, limit: int = 30) -> dict:
    """The working folder's files and folders whose name or path contains ``query``, best match first."""
    global _cache
    from app.agent.action_security.sensitive_data import sensitive_path_labels
    from app.agent.controller_policy import _load_runtime_settings

    base = os.path.realpath(workspace_dir or current_workspace_dir())
    with _lock:
        if _cache is None or _cache[0] != base or time.monotonic() - _cache[1] > _CACHE_SECONDS:
            try:
                entries, complete = _scan(base)
            except OSError as exc:
                raise ValueError("The working folder does not exist or cannot be accessed.") from exc
            _cache = (base, time.monotonic(), entries, complete)
        _, _, entries, complete = _cache
    query = query.strip().replace("\\", "/").lower()
    ranked = sorted(
        ((rank, path, is_folder) for path, is_folder in entries if (rank := _rank(path, query)) is not None),
        key=lambda item: item[0],  # stable, so equally good matches keep the nearest first
    )
    # The agent may not open credential files, so they are not offered either.
    private = getattr(_load_runtime_settings().browser, "sensitive_paths", [])
    files = []
    for _, path, is_folder in ranked:
        if sensitive_path_labels(Path(base, path), private):
            continue
        files.append({"path": path, "folder": is_folder})
        if len(files) >= limit:
            break
    return {"files": files, "complete": complete}
