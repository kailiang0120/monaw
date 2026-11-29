"""Capture an individual Windows window without bringing it to the foreground."""
from __future__ import annotations

import ctypes
import ctypes.wintypes
from pathlib import Path

from app.skills.computer_use.screen_geometry import physical_pixels


@physical_pixels
def capture_background_window_image(hwnd: int):
    """Use PrintWindow(PW_RENDERFULLCONTENT) and return pixels without writing a file.

    This does not activate the window or move the pointer. Some applications do
    not implement PrintWindow and return a blank or failed capture; callers
    should report that rather than substituting pixels from the visible desktop.
    """
    if not hwnd:
        raise ValueError("A valid window handle is required.")

    import win32gui
    import win32ui
    from PIL import Image

    if not win32gui.IsWindow(hwnd):
        raise ValueError("The target window no longer exists.")
    if getattr(win32gui, "IsIconic", None) and win32gui.IsIconic(hwnd):
        raise ValueError("The target window is minimized and cannot be captured in the background.")
    left, top, right, bottom = win32gui.GetWindowRect(hwnd)
    width, height = right - left, bottom - top
    if width <= 0 or height <= 0:
        raise ValueError("The target window has no capturable area.")

    window_dc = win32gui.GetWindowDC(hwnd)
    source_dc = memory_dc = bitmap = previous_bitmap = None
    try:
        source_dc = win32ui.CreateDCFromHandle(window_dc)
        memory_dc = source_dc.CreateCompatibleDC()
        bitmap = win32ui.CreateBitmap()
        bitmap.CreateCompatibleBitmap(source_dc, width, height)
        previous_bitmap = memory_dc.SelectObject(bitmap)
        # PW_RENDERFULLCONTENT asks DWM to render the complete client content.
        print_window = ctypes.windll.user32.PrintWindow
        print_window.argtypes = [ctypes.wintypes.HWND, ctypes.wintypes.HDC, ctypes.wintypes.UINT]
        print_window.restype = ctypes.wintypes.BOOL
        if not print_window(hwnd, memory_dc.GetSafeHdc(), 0x00000002):
            raise RuntimeError("PrintWindow could not capture the target window.")
        info = bitmap.GetInfo()
        bits = bitmap.GetBitmapBits(True)
        image = Image.frombytes("RGB", (info["bmWidth"], info["bmHeight"]), bits, "raw", "BGRX", 0, 1)
        if image.getbbox() is None:
            raise RuntimeError("PrintWindow returned a blank window image.")
        rect = {"x": left, "y": top, "width": width, "height": height}
        return image, rect
    finally:
        try:
            if memory_dc is not None and previous_bitmap is not None:
                memory_dc.SelectObject(previous_bitmap)
        finally:
            try:
                if bitmap is not None:
                    win32gui.DeleteObject(bitmap.GetHandle())
            finally:
                try:
                    if memory_dc is not None:
                        memory_dc.DeleteDC()
                finally:
                    try:
                        if source_dc is not None:
                            source_dc.DeleteDC()
                    finally:
                        win32gui.ReleaseDC(hwnd, window_dc)


def capture_background_window(hwnd: int, output_path: str | Path) -> dict[str, int]:
    """Use PrintWindow and save a capture for existing tool observation flows."""
    image, rect = capture_background_window_image(hwnd)
    destination = Path(output_path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    image.save(destination, format="PNG")
    return rect
