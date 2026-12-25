"""Files attached to chats: which chat each belongs to, and removing them with it.

Uploads live in ``uploads/<conversation id>/<upload id>/``. A file attached before
its chat existed is in ``uploads/pending/<upload id>/``, and only the message that
used it says which chat it belongs to.
"""

from __future__ import annotations

import json
import re
import shutil
import time
from pathlib import Path
from typing import Any

from app.agent import response_attachments
from app.agent.runtime_paths import RUNTIME_DIR

# Telegram files that arrived before their chat was known have no owner to look up.
_SHARED_FOLDERS = {"telegram"}
_PENDING = "pending"
_SAFE_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
_HANDLE = re.compile(r"attachment://([A-Za-z0-9_-]+)")
# An upload can still be on its way to a message, so leave recent ones alone.
_UNUSED_AFTER_SECONDS = 24 * 60 * 60


def uploads_root() -> Path:
    return RUNTIME_DIR / "uploads"


def _remove_folder(folder: Path) -> None:
    root = uploads_root()
    if folder.is_symlink() or not folder.is_dir():
        return
    if folder.resolve(strict=False).is_relative_to(root.resolve(strict=False)) and folder != root:
        shutil.rmtree(folder, ignore_errors=True)


def _message_upload_ids(rows: Any) -> set[str]:
    found: set[str] = set()
    for row in rows:
        found.update(_HANDLE.findall(str(row["content"] or "")))
        try:
            saved = json.loads(row["attachments_json"] or "[]")
        except (TypeError, ValueError):
            continue
        for item in saved if isinstance(saved, list) else []:
            if isinstance(item, dict) and _SAFE_ID.fullmatch(str(item.get("id") or "")):
                found.add(str(item["id"]))
    return found


def conversation_upload_ids(db: Any, conversation_id: str) -> set[str]:
    return _message_upload_ids(db.fetchall(
        "SELECT content, attachments_json FROM messages WHERE conversation_id = ? AND role = 'user'",
        (conversation_id,),
    ))


def delete_conversation(db: Any, conversation_id: str, *, discard_stopped_runs: bool = False) -> bool:
    """Delete a chat and the files attached to it. Files in the user's own folders are never touched."""
    upload_ids = conversation_upload_ids(db, conversation_id)
    if not db.delete_conversation(conversation_id, discard_stopped_runs=discard_stopped_runs):
        return False
    if _SAFE_ID.fullmatch(conversation_id) and conversation_id not in {_PENDING, *_SHARED_FOLDERS}:
        _remove_folder(uploads_root() / conversation_id)
    for upload_id in upload_ids:
        _remove_folder(uploads_root() / _PENDING / upload_id)
    response_attachments.forget_missing_attachments()
    return True


def discard_upload(db: Any, upload_id: str, *, control_session_id: str) -> bool:
    """Remove a file that was uploaded but never sent. One a message uses stays with its chat."""
    record = response_attachments.uploaded_record(upload_id, control_session_id=control_session_id)
    if record is None:
        return False
    folder = Path(record.path).parent
    if folder.name != upload_id or folder.parent.parent != uploads_root():
        return False
    if db.fetchone(
        "SELECT 1 FROM messages WHERE role = 'user' AND (instr(attachments_json, ?) OR instr(content, ?)) LIMIT 1",
        (upload_id, upload_id),
    ) is not None:
        return False
    _remove_folder(folder)
    response_attachments.forget_missing_attachments()
    return True


def _is_recent(folder: Path) -> bool:
    try:
        return time.time() - folder.stat().st_mtime < _UNUSED_AFTER_SECONDS
    except OSError:
        return True


def upload_folders(db: Any, root: Path) -> tuple[list[Path], list[Path]]:
    """Folders whose chat still exists, and folders no chat uses any more."""
    if not root.is_dir():
        return [], []
    conversations = {str(row["id"]) for row in db.fetchall("SELECT id FROM conversations")}
    pending_ids: set[str] | None = None
    used: list[Path] = []
    unused: list[Path] = []
    for folder in root.iterdir():
        if folder.name == _PENDING and folder.is_dir():
            if pending_ids is None:
                pending_ids = _message_upload_ids(db.fetchall(
                    "SELECT content, attachments_json FROM messages WHERE role = 'user' "
                    "AND (attachments_json != '' OR instr(content, 'attachment://'))"
                ))
            for item in folder.iterdir():
                (used if item.name in pending_ids or _is_recent(item) else unused).append(item)
        elif folder.name in conversations or folder.name in _SHARED_FOLDERS or not folder.is_dir() or _is_recent(folder):
            used.append(folder)
        else:
            unused.append(folder)
    return used, unused
