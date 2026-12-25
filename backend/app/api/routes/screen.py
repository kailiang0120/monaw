"""One screen snapshot at a time, taken because the user asked for it."""

from __future__ import annotations

import asyncio
import base64

from fastapi import APIRouter, HTTPException

from app.agent.settings_store import build_runtime_namespace, load_agent_settings
from app.config import settings
from app.schemas import ScreenDestinationOut, ScreenSnapshotOut, ScreenSnapshotRequest

router = APIRouter()
_capture = asyncio.Lock()


@router.post("/screen/snapshot", response_model=ScreenSnapshotOut)
async def take_screen_snapshot(body: ScreenSnapshotRequest):
    """Windows only, and only for the desktop app itself: renderer tokens do not carry this scope."""
    from app.skills.computer_use.screen_snapshot import SnapshotUnavailable, capture_display

    if _capture.locked():
        raise HTTPException(status_code=409, detail="A snapshot is already being taken.")
    async with _capture:
        try:
            shot = await asyncio.to_thread(capture_display, (body.x, body.y, body.width, body.height))
        except SnapshotUnavailable as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
    encoded = base64.b64encode(shot.pop("png")).decode("ascii")
    return {**shot, "data_url": f"data:image/png;base64,{encoded}"}


@router.get("/screen/destination", response_model=ScreenDestinationOut)
async def get_screen_destination():
    """Where a snapshot would go with the model selected now, and whether that model can read it."""
    from app.agent.runtime import get_runtime
    from app.agent.screen_snapshots import describe_destination

    merged = build_runtime_namespace(settings, load_agent_settings(settings))
    return await describe_destination(get_runtime(merged).llm_client, merged)
