"""Shared process execution helpers for local and container runners."""

from __future__ import annotations

import locale
import os
import signal
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass
from typing import Callable

from app.agent.sandbox.artifacts import write_artifact as _write_artifact
from app.agent.sandbox.models import SandboxExecutionRequest, SandboxExecutionResult
from app.agent.sandbox.path_policy import write_artifact_manifest

_DEFAULT_MAX_OUTPUT_BYTES = 1048576


def _truncate(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    return text[:limit] + "\n...[truncated]"


def _truncate_start(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    return "...[truncated]\n" + text[-limit:]


def _tail_lines(text: str, limit: int) -> str:
    if limit <= 0:
        return text
    lines = text.splitlines(keepends=True)
    return "".join(lines[-limit:])


def _format_output(text: str, *, max_chars: int, tail_lines: int = 0, return_mode: str = "full") -> str:
    normalized_mode = (return_mode or "full").strip().lower()
    if tail_lines > 0 or normalized_mode == "tail":
        return _truncate_start(_tail_lines(text, tail_lines or 200), max_chars)
    if normalized_mode == "summary":
        return _truncate_start(_tail_lines(text, tail_lines or 80), max_chars)
    if normalized_mode == "head_tail" and len(text) > max_chars:
        half = max(1, max_chars // 2)
        return text[:half] + "\n...[truncated middle]...\n" + text[-half:]
    return _truncate(text, max_chars)


@dataclass(slots=True)
class _CappedProcessResult:
    returncode: int | None
    stdout: str
    stderr: str
    timed_out: bool = False
    cancelled: bool = False


def _trim_cut_utf8(data: bytes, *, at_start: bool) -> bytes:
    """Drop the partial UTF-8 character left where output was omitted."""
    if at_start:
        index = 0
        while index < min(3, len(data)) and data[index] & 0xC0 == 0x80:
            index += 1
        return data[index:]
    for back in range(1, min(4, len(data) + 1)):
        byte = data[-back]
        if byte & 0xC0 == 0x80:
            continue
        width = 4 if byte >= 0xF0 else 3 if byte >= 0xE0 else 2 if byte >= 0xC0 else 1
        return data[:-back] if width > back else data
    return data


def decode_output(data: bytes) -> str:
    """Decode process output as UTF-8, or per line in the system encoding."""
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        legacy = locale.getencoding()
        lines = []
        for line in data.splitlines(keepends=True):
            try:
                lines.append(line.decode("utf-8"))
            except UnicodeDecodeError:
                lines.append(line.decode(legacy, errors="replace"))
        text = "".join(lines)
    return text.replace("\r\n", "\n").replace("\r", "\n")


class OutputCapture:
    """Keep the start and the most recent end of a stream within a byte limit."""

    def __init__(self, limit: int) -> None:
        self._head_limit = max(1, int(limit) // 2)
        self._tail_limit = max(1, int(limit) - self._head_limit)
        self._head = bytearray()
        self._tail = bytearray()
        self._omitted = 0
        self._lock = threading.Lock()

    def write(self, chunk: bytes) -> None:
        with self._lock:
            room = self._head_limit - len(self._head)
            if room > 0:
                self._head += chunk[:room]
                chunk = chunk[room:]
            self._tail += chunk
            overflow = len(self._tail) - self._tail_limit
            if overflow > 0:
                del self._tail[:overflow]
                self._omitted += overflow

    def text(self) -> str:
        with self._lock:
            head, tail, omitted = bytes(self._head), bytes(self._tail), self._omitted
        if not omitted:
            return decode_output(head + tail)
        start = decode_output(_trim_cut_utf8(head, at_start=False))
        end = decode_output(_trim_cut_utf8(tail, at_start=True))
        return f"{start}\n...[{omitted} bytes omitted]...\n{end}"

    def read_from(self, stream) -> None:
        if stream is None:
            return
        while chunk := stream.read1(65536):
            self.write(chunk)


def _resource_int(request: SandboxExecutionRequest, key: str, default: int) -> int:
    try:
        return max(1, int((request.resources or {}).get(key) or default))
    except (TypeError, ValueError):
        return default


def _bounded_timeout(request: SandboxExecutionRequest) -> int:
    requested = max(1, int(request.timeout or 1))
    configured = _resource_int(request, "timeout_seconds", requested)
    return min(requested, configured)


def _output_captures(request: SandboxExecutionRequest) -> tuple[OutputCapture, OutputCapture]:
    """Split the configured output budget between stdout and stderr."""
    total = _resource_int(request, "max_output_bytes", _DEFAULT_MAX_OUTPUT_BYTES)
    stderr = max(1, total // 4)
    return OutputCapture(total - stderr), OutputCapture(stderr)


def _local_popen_kwargs() -> dict[str, object]:
    if os.name == "nt":
        # A private console keeps the UTF-8 code page set by shell_command()
        # away from any console Monaw itself was started in.
        return {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW}
    return {"start_new_session": True}


def _run_command_capped(
    command: list[str],
    request: SandboxExecutionRequest,
    *,
    popen_kwargs: dict | None = None,
    on_timeout: Callable[[subprocess.Popen[bytes]], None] | None = None,
    on_cancel: Callable[[subprocess.Popen[bytes]], None] | None = None,
    use_request_cwd: bool = True,
    use_request_env: bool = True,
) -> _CappedProcessResult:
    stdout_capture, stderr_capture = _output_captures(request)
    cwd = (request.workdir or None) if use_request_cwd else None
    env = request.env if use_request_env else None
    proc = subprocess.Popen(
        command,
        cwd=cwd,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        **(popen_kwargs or {}),
    )
    stdout_thread = threading.Thread(target=stdout_capture.read_from, args=(proc.stdout,), daemon=True)
    stderr_thread = threading.Thread(target=stderr_capture.read_from, args=(proc.stderr,), daemon=True)
    stdout_thread.start()
    stderr_thread.start()
    timed_out = False
    cancelled = False
    try:
        deadline = time.monotonic() + _bounded_timeout(request)
        while proc.poll() is None:
            cancel_event = request.cancel_event
            if cancel_event is not None and cancel_event.is_set():
                cancelled = True
                if on_cancel is not None:
                    on_cancel(proc)
                elif on_timeout is not None:
                    on_timeout(proc)
                elif proc.poll() is None:
                    proc.kill()
                break
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                timed_out = True
                if on_timeout is not None:
                    on_timeout(proc)
                elif proc.poll() is None:
                    proc.kill()
                break
            try:
                proc.wait(timeout=min(0.1, remaining))
            except subprocess.TimeoutExpired:
                continue
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=3)
    finally:
        stdout_thread.join(timeout=1)
        stderr_thread.join(timeout=1)
    return _CappedProcessResult(
        returncode=proc.returncode,
        stdout=stdout_capture.text(),
        stderr=stderr_capture.text(),
        timed_out=timed_out,
        cancelled=cancelled,
    )


def _run_local_process(
    request: SandboxExecutionRequest,
    metadata: dict[str, object],
    command: list[str],
) -> SandboxExecutionResult:
    """Run a local shell command and build the common execution result."""
    started_at = time.monotonic()
    try:
        completed = _run_command_capped(
            command,
            request,
            popen_kwargs=_local_popen_kwargs(),
            on_timeout=_kill_process_tree,
            on_cancel=_kill_process_tree,
        )
        cancelled = bool(completed.cancelled)
        duration_ms = int((time.monotonic() - started_at) * 1000)
        raw_stdout = completed.stdout or ""
        raw_stderr = completed.stderr or ""
        stdout = _format_output(
            raw_stdout,
            max_chars=max(1, int(request.max_stdout or 8192)),
            tail_lines=int(request.tail_lines or 0),
            return_mode=request.return_mode,
        )
        stderr = _format_output(
            raw_stderr,
            max_chars=max(1, int(request.max_stderr or 4096)),
            tail_lines=int(request.tail_lines or 0),
            return_mode=request.return_mode,
        )
        command_id = uuid.uuid4().hex[:12]
        stdout_path = ""
        stderr_path = ""
        if request.save_output_to or raw_stdout != stdout or raw_stderr != stderr:
            stdout_path = _write_artifact(command_id, "stdout", raw_stdout)
            stderr_path = _write_artifact(command_id, "stderr", raw_stderr)
        manifest_path = write_artifact_manifest(
            command_id,
            {"stdout_path": stdout_path, "stderr_path": stderr_path},
        )
        metadata["artifacts"] = {
            "stdout_path": stdout_path,
            "stderr_path": stderr_path,
            "manifest_path": manifest_path,
        }
        return SandboxExecutionResult(
            status="error" if completed.timed_out or completed.returncode != 0 else "ok",
            exit_code=completed.returncode,
            duration_ms=duration_ms,
            timed_out=completed.timed_out,
            cancelled=cancelled,
            command_id=command_id,
            stdout=stdout,
            stderr=stderr,
            stdout_path=stdout_path,
            stderr_path=stderr_path,
            shell=request.shell,
            shell_command=command[0],
            workdir=request.workdir,
            env_keys=list(request.env_metadata.get("explicit_env_keys", [])),
            sandbox=metadata,
            error=(
                "Command cancelled."
                if cancelled
                else "Command timed out." if completed.timed_out else ""
            ),
        )
    except Exception as exc:
        return SandboxExecutionResult(
            status="error",
            error=str(exc),
            shell=request.shell,
            workdir=request.workdir,
            env_keys=list(request.env_metadata.get("explicit_env_keys", [])),
            sandbox=metadata,
        )


def _kill_process_tree(proc: subprocess.Popen[bytes]) -> None:
    if proc.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
            capture_output=True,
            text=True,
            check=False,
        )
        return
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        return
    except Exception:
        proc.kill()


def _script_suffix(shell: str) -> str:
    return {"powershell": ".ps1", "pwsh": ".ps1", "cmd": ".cmd", "bash": ".sh"}[shell.lower()]


# PowerShell reports only the script's own success, so a failing native command
# or cmdlet at the end of the script would otherwise exit 0. Windows PowerShell
# also clears $? when a successful native command wrote to a redirected stderr.
# Errors the command itself chose to silence are not failures.
_POWERSHELL_EXIT = r"""
if ($?) { exit 0 }
if ($LASTEXITCODE) { exit $LASTEXITCODE }
if (-not $Error.Count -or "$ErrorActionPreference" -in 'SilentlyContinue', 'Ignore') { exit 0 }
if ("$($Error[0].FullyQualifiedErrorId)" -like 'NativeCommandError*') { exit 0 }
if ("$($Error[0].InvocationInfo.Line)" -match '-(ErrorAction|EA)[\s:]+[''"]?(SilentlyContinue|Ignore|0)\b') { exit 0 }
exit 1
"""
_POWERSHELL_UTF8 = (
    "try { [Console]::InputEncoding = [Console]::OutputEncoding = $OutputEncoding = "
    "New-Object System.Text.UTF8Encoding $false } catch { }; "
)


def _write_script(command: str, shell: str) -> str:
    requested = shell.lower()
    powershell = requested in {"powershell", "pwsh"}
    if powershell:
        command = f"{command}\n{_POWERSHELL_EXIT}"
    elif requested == "cmd":
        command = f"@chcp 65001 >nul 2>&1\n{command}"
    with tempfile.NamedTemporaryFile(
        mode="w",
        # Windows PowerShell reads a script without a BOM in the ANSI code page.
        encoding="utf-8-sig" if powershell else "utf-8",
        newline="\n" if requested == "bash" else None,
        suffix=_script_suffix(shell),
        delete=False,
    ) as handle:
        handle.write(command)
        return handle.name


def shell_command(shell: str, script_path: str) -> list[str]:
    requested = shell.lower()
    if requested in {"powershell", "pwsh"}:
        shell_exe = shutil.which("pwsh") or shutil.which("powershell") or "powershell"
        quoted_path = script_path.replace("'", "''")
        return [
            shell_exe,
            "-NoLogo",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            f"{_POWERSHELL_UTF8}& '{quoted_path}'; "
            "if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }; exit 0",
        ]
    if requested == "cmd":
        return ["cmd.exe", "/C", script_path]
    if requested == "bash":
        return [shutil.which("bash") or "bash", script_path]
    raise ValueError(f"Unsupported shell '{shell}'")
