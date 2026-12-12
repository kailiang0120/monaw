"""Workspace-scoped inputs and independently checked CSV evidence for local workflows."""
from __future__ import annotations

import csv
import hashlib
import io
import os
from collections import Counter
from pathlib import Path, PureWindowsPath

from app.agent.controller_policy import resolve_permission
from app.agent.conversation_workspace import validate_workspace_dir
from app.agent.file_mutation.fingerprint import fingerprint_path
from app.agent.inventory import MAX_BYTES, InventoryConfig, read_source, sample_bytes
from app.agent.permission_actions import ActionType
from app.agent.run_context import current_interactive
from app.agent.runtime_paths import WORKSPACE_DIR

CSV_COLUMNS = ["Date", "SKU", "Location", "Finding", "Change", "Reason", "Shop", "Warehouse",
               "Shop rows", "Warehouse rows", "Confirmed rules"]


def _permitted(path: Path, action: ActionType, confirm_write: bool = False):
    decision = resolve_permission(action, target_path=str(path), allow_session_grants=False)
    confirmed = current_interactive() and confirm_write and action == ActionType.MUTATE
    if not decision.allowed or (decision.requires_confirmation and not confirmed):
        raise ValueError(f"Check permissions for {path.name}. {decision.reason}")


def _inside(root: Path, relative: str) -> Path:
    win = PureWindowsPath(relative)
    if (not relative or win.drive or win.root or ".." in win.parts
            or any(ch in relative for ch in '*?:<>"|{}\x00')
            or any(part.endswith((" ", ".")) or PureWindowsPath(part).is_reserved() for part in win.parts)):
        raise ValueError(f"Choose an exact relative path inside the workspace: {relative}")
    path = root.joinpath(*win.parts)
    if path.resolve() != path or not path.is_relative_to(root):
        raise ValueError(f"Links and paths outside the workspace are not allowed: {relative}")
    return path


def prepare(config: InventoryConfig, day: str, confirm_write: bool):
    if config.sample:
        config = InventoryConfig(sample=True, rules=config.rules)
        root = None
    else:
        workspace = validate_workspace_dir(config.workspace_dir)
        root = Path(workspace) if workspace else WORKSPACE_DIR.resolve()
        if not current_interactive() and root != Path(config.workspace_dir):
            raise ValueError("The scheduled workspace changed. Select and verify the folder again.")
        config = config.model_copy(update={"workspace_dir": str(root)})
    names, paths = {}, {}
    for side in ("shop", "warehouse"):
        source = getattr(config, side)
        name = source.path.replace("{date}", day)
        names[side] = name
        if root is not None:
            path = _inside(root, name)
            if path.suffix.lower() not in (".csv", ".xlsx"):
                raise ValueError(f"{side}: use a CSV or XLSX report.")
            _permitted(path, ActionType.READ)
            if not path.is_file():
                raise ValueError(f"Missing {side} report: {name}. Check the workspace and date.")
            paths[side] = path
    output_dir = None
    if root is not None:
        if paths["shop"].samefile(paths["warehouse"]):
            raise ValueError("Select two different reports.")
        output_dir = _inside(root, config.output_dir)
        if not output_dir.is_dir():
            raise ValueError("Choose an existing output directory inside the workspace.")
        _permitted(output_dir, ActionType.MUTATE, confirm_write)

    rows, hashes = {}, []
    for side, name in names.items():
        try:
            if root is None:
                data = sample_bytes(side, day)
            else:
                data = fingerprint_path(paths[side], include_bytes=True, max_bytes=MAX_BYTES).data
                if data is None:
                    raise ValueError("The input file disappeared.")
            hashes.append(hashlib.sha256(data).hexdigest())
            rows[side] = read_source(data, getattr(config, side), day)
        except (ValueError, OSError) as exc:
            raise ValueError(f"{side} ({name}): {exc}") from exc
    for side in names:
        if getattr(config, side).sheet:
            names[side] += " · " + getattr(config, side).sheet
    return config, names, rows, hashes, output_dir


def _safe(value: str):
    # Text cells in spreadsheet apps must never be interpreted as formulas.
    return "'" + value if value.lstrip().startswith(("=", "+", "-", "@")) or value.startswith(("\t", "\r", "\n")) else value


def evidence_csv(result: dict) -> bytes:
    stream = io.StringIO(newline="")
    writer = csv.writer(stream)
    writer.writerow(CSV_COLUMNS)
    for item in result["findings"]:
        def evidence(side):
            return " | ".join(f"#{r['row']} {r['sku']} {r['quantity']} {r['unit']} {r['supplier']}"
                              for r in item[side])
        writer.writerow([_safe(v) for v in [
            result["business_date"], item["sku"], item["location"], item["status"], item["change"],
            item["reason"], result["sources"]["shop"], result["sources"]["warehouse"],
            evidence("shop"), evidence("warehouse"),
            ", ".join(f"{r['kind']}={r['value']}" for r in item["rules"] if r["value"]),
        ]])
    return stream.getvalue().encode("utf-8-sig")


def verify_output(path: Path, expected: bytes):
    _permitted(path, ActionType.READ)
    try:
        fingerprint = fingerprint_path(path, include_bytes=True, max_bytes=len(expected))
        if fingerprint.data != expected:
            raise ValueError("Output verification failed. The saved CSV does not match the computed rows.")
    except OSError as exc:
        raise ValueError(f"Output verification failed. Cannot reopen {path.name}.") from exc


def write_result(directory: Path | None, result: dict, batch: str, confirm_write: bool):
    expected = evidence_csv(result)
    # Reparse the export even for a sample so the download is a checked artifact.
    parsed = csv.reader(io.StringIO(expected.decode("utf-8-sig"), newline=""), strict=True)
    error = "Output verification failed. Check the exported fields and classification counts."
    counts = Counter()
    try:
        if next(parsed, None) != CSV_COLUMNS:
            raise ValueError(error)
        for item in result["findings"]:
            row = next(parsed, [])
            if len(row) != len(CSV_COLUMNS) or row[:6] != [
                result["business_date"], _safe(item["sku"]), _safe(item["location"]),
                item["status"], item["change"], _safe(item["reason"]),
            ]:
                raise ValueError(error)
            counts[row[3]] += 1
            if row[4]:
                counts[row[4]] += 1
        if next(parsed, None) is not None or counts != result["counts"]:
            raise ValueError(error)
    except csv.Error as exc:
        raise ValueError(f"Output verification failed. Cannot parse the CSV: {exc}") from exc
    if directory is None:
        # Samples are downloadable, without creating files in a real workspace.
        result["output"] = ""
    else:
        name = f"inventory-{result['business_date']}-{batch[:16]}.csv"
        path = _inside(directory, name)
        _permitted(path, ActionType.MUTATE, confirm_write)
        _permitted(path, ActionType.READ)
        try:
            with path.open("xb") as target:
                target.write(expected)
                target.flush()
                os.fsync(target.fileno())
        except FileExistsError:
            # A previous process may have stopped between writing and committing history.
            pass
        verify_output(path, expected)
        result["output"] = str(path)
    result["evidence"] = {"sha256": hashlib.sha256(expected).hexdigest(), "rows": len(result["findings"])}
