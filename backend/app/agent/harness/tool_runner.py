"""Own tool dispatch, permission waits, ordered results, and recovery guards."""

from __future__ import annotations

import asyncio
import json
import time
from dataclasses import dataclass
from typing import Callable

from app.agent.approval_review import AutoReviewState
from app.agent.action_identity import action_invocation
from app.agent.action_security.destination_policy import canonical_origin
from app.agent.action_security.sensitive_data import public_tool_arguments, redact_sensitive
from app.agent.execution_gate import ExecutionGateService
from app.agent.durable.operation_execution import prepare_tool_operation
from app.agent.harness.tool_batch import ActiveToolCall, ToolBatchLedger, TrackedToolCall
from app.agent.harness.browser_workflow import BrowserWorkflow
from app.agent.harness.tool_executor import ToolExecutor
from app.agent.harness.tool_policy import ToolPolicy, ToolPolicyDecision
from app.agent.harness.tool_recovery import ToolRecovery, GuardedToolResult
from app.agent.harness.tool_protocol import ToolCallRequest as HarnessToolCallRequest, ToolCallResult, payload_status
from app.agent.harness.turn_lifecycle import TurnLifecycle, TurnOutcome
from app.agent.harness.turn_observer import TurnObserver
from app.agent.harness.turn_transcript import TurnTranscript
from app.agent.harness.visual_check import VisualCheck
from app.agent.harness.workers import unfinished_workers
from app.agent.iteration_budget import IterationBudget
from app.agent.llm_client import LLMClient
from app.agent.memory_manager import MemoryManager
from app.agent.state import ExecutionPlan, PlanStep
from app.agent.steering import SteeringInbox
from app.agent.tool_registry import ToolRegistry, can_parallelize
from app.agent.tool_observations import (
    DEVTOOLS_PREFIX, DEVTOOLS_STEP_DESCRIPTIONS, compact_tool_observation, extract_image_attachments,
    is_devtools_tool, tool_error_code,
)


@dataclass
class PreparedToolCall(TrackedToolCall):
    step_id: str
    plan_step: PlanStep | None
    arguments: dict
    tool_dict: dict
    policy_decision: ToolPolicyDecision
    obs_tool_started_at: float = 0.0
    rejection: GuardedToolResult | None = None
    action_id: str = ""
    operation_id: str = ""


@dataclass(frozen=True)
class BatchOutcome:
    pause: TurnOutcome | None = None


def _browser_preview_content(output: str) -> dict:
    """MCP can report a failed call inside a successful transport result."""
    payload = json.loads(output)
    if payload.get("ok") is False or payload.get("is_error") or payload.get("isError"):
        return {}
    return payload.get("structured_content") or payload.get("structuredContent") or {}


class ToolBatchRunner:
    def __init__(
        self, *, registry: ToolRegistry, executor: ToolExecutor, execution_gate: ExecutionGateService,
        memory: MemoryManager, client: LLMClient, budget: IterationBudget,
        transcript: TurnTranscript, lifecycle: TurnLifecycle, observer: TurnObserver,
        steering: SteeringInbox | None, user_request: Callable[[], str], progress: Callable[[], str],
        max_parallel: int, max_identical_calls: int, stuck_rounds_limit: int, guard_blocks_limit: int,
        visual_check: VisualCheck | None = None,
    ) -> None:
        self.registry, self.executor, self.execution_gate = registry, executor, execution_gate
        self.memory, self.llm_client, self.budget = memory, client, budget
        self.transcript, self.lifecycle, self.observer = transcript, lifecycle, observer
        self.conversation_id = lifecycle.conversation_id
        self.emit = lifecycle.publisher.publish_nowait
        self.steering, self.user_request, self.progress = steering, user_request, progress
        self.STUCK_ROUNDS_LIMIT, self.GUARD_BLOCKS_LIMIT = stuck_rounds_limit, guard_blocks_limit
        self.ledger = ToolBatchLedger()
        self.history: list[dict] = []
        self.last_tool_name = ""
        self.review_state = AutoReviewState()
        self.review_history: dict = {}
        self.policy = ToolPolicy(max_identical_calls=max_identical_calls)
        self.policy.begin_turn()
        self._parallel_semaphore = asyncio.Semaphore(max_parallel)
        self._browser_capture_lock = asyncio.Lock()
        self._gate_lock = asyncio.Lock()
        self._call_states: dict[str, str] = {}
        self.pause: TurnOutcome | None = None
        self.recovery = ToolRecovery(observer, stuck_rounds_limit=stuck_rounds_limit, guard_blocks_limit=guard_blocks_limit)
        self.browser_workflow = BrowserWorkflow()
        self._execution_plan: ExecutionPlan | None = None
        self._sync_plan_progress = getattr(memory, "sync_plan_progress", None)
        self.task_progress = None
        self.visual_check = visual_check

    def initialize_review_history(self) -> None:
        build = getattr(self.memory, "build_approval_review_context", None)
        self.review_history = build(self.conversation_id) if callable(build) else {}

    def persistable_calls(self) -> list[dict]:
        return [dict(call) for call in self.history] + self.ledger.persistable_calls()

    async def cancel(self, reason_code: str = "user_stopped") -> None:
        await self.ledger.cancel_tasks()
        self.ledger.mark_cancelled(
            worker_state="stopping" if unfinished_workers(self.conversation_id) else "stopped",
            observe=self._observe_cancelled_call, reason_code=reason_code,
        )

    @staticmethod
    def _describe_tool_step(tool_name: str, arguments: dict) -> str:
        if is_devtools_tool(tool_name):
            short_name = tool_name[len(DEVTOOLS_PREFIX):]
            if short_name == "navigate_page":
                direction = str(arguments.get("type") or "url").strip().lower()
                if direction in {"back", "forward"}:
                    return f"Go {direction} in the browser page"
                if direction == "reload":
                    return "Reload the browser page"
                return "Open the requested browser page"
            return DEVTOOLS_STEP_DESCRIPTIONS.get(short_name, f"Run browser action `{short_name}`")
        if tool_name == "browser_fetch":
            return "Fetch the requested web page"
        return f"Run `{tool_name}`"

    @classmethod
    def _build_execution_plan(cls, message: str, tool_calls: list[dict]) -> ExecutionPlan:
        steps: list[PlanStep] = []
        for index, call in enumerate(tool_calls, start=1):
            tool_name = str(call.get("name", "tool"))
            arguments = call.get("arguments", {})
            if not isinstance(arguments, dict):
                arguments = {}
            steps.append(
                PlanStep(
                    step_id=f"tool-{index}",
                    description=cls._describe_tool_step(tool_name, arguments),
                    tool_hints=[tool_name],
                    success_criteria=f"`{tool_name}` returns a successful result or a clear recoverable error.",
                )
            )
        return ExecutionPlan(original_message=message, steps=steps)

    @staticmethod
    def _tool_output_status(tool_output: str, fallback: str = "ok") -> str:
        try:
            payload = json.loads(tool_output) if isinstance(tool_output, str) else tool_output
        except (json.JSONDecodeError, TypeError):
            return fallback
        status = payload_status(payload)
        if status == "cancelled":
            return "cancelled"
        if status in {"error", "blocked", "denied", "failed"}:
            return "error"
        return fallback

    def _observe_cancelled_call(self,
        call: ActiveToolCall,
        status: str,
        output: str,
        error_code: str,
        duration_ms: int | None,
    ) -> None:
        self.observer.tool_finished(
            call.tool_name or "tool",
            output,
            status,
            call.call_id,
            call.obs_started_at or time.perf_counter(),
            error_code=error_code,
            duration_ms=duration_ms,
        )


    def _record_call_result(self, prepared: PreparedToolCall, result: ToolCallResult, *, timed: bool = True) -> None:
        self.ledger.record_result(prepared.active_key, result, timed=timed)


    def _refresh_phase(self) -> None:
        waiting = next((state for state in self._call_states.values() if state in {"approval_required", "access_grant_required"}), None)
        if waiting:
            self.lifecycle.transition(self.lifecycle.state.waiting_for, waiting)
        elif self._call_states:
            self.lifecycle.transition(self.lifecycle.state.tool_execution)

    def _emit_gate_event(self, event: dict, key: str) -> None:
        kind = str(event.get("event"))
        if kind in {"approval_required", "access_grant_required"}:
            durable_run = getattr(self.lifecycle, "durable_run", None)
            wait_for_approval = getattr(durable_run, "wait_for_approval", None)
            if callable(wait_for_approval):
                wait_for_approval()
            self._call_states[key] = kind
        elif kind in {"approval_resolved", "tool_resumed"}:
            self._call_states[key] = "running"
            if not {"approval_required", "access_grant_required"}.intersection(self._call_states.values()):
                # A refused call never dispatches, so nothing else would end the wait.
                approval_settled = getattr(getattr(self.lifecycle, "durable_run", None), "approval_settled", None)
                if callable(approval_settled):
                    approval_settled()
        self._refresh_phase()
        self.emit(event)


    async def _invoke_prepared_tool(self, prepared: PreparedToolCall) -> ToolCallResult:
        with action_invocation(prepared.tool_name, prepared.arguments) as invocation:
            prepared.action_id = invocation.action_id
            return await self._invoke_owned_tool(prepared)

    async def _invoke_owned_tool(self, prepared: PreparedToolCall) -> ToolCallResult:
        """Invoke one preflighted tool and wait on any gate it raises.

        Waiting here instead of after the whole batch shows the prompt
        as soon as this call needs it, while sibling calls keep running.
        """
        tool_name = str(prepared.tool_name)
        call_id = str(prepared.call_id)
        operation_execution = None
        operation_prepared = False
        settlement_attempted = False

        async def _execute(tool_dict: dict, arguments: dict) -> ToolCallResult:
            nonlocal operation_execution, operation_prepared
            async with self._parallel_semaphore:
                blocked = self.review_state.blocked_output(tool_name, arguments)
                if blocked:
                    return ToolCallResult.from_output(call_id=call_id, name=tool_name, output=blocked)
                if self.lifecycle.pause_requested:
                    return ToolCallResult.from_output(
                        call_id=call_id,
                        name=tool_name,
                        output=json.dumps({
                            "status": "cancelled",
                            "reason_code": "pause_requested",
                            "error": "The run is pausing before the next tool action.",
                        }),
                    )
                if self.steering is not None and self.steering.pending:
                    return ToolCallResult.from_output(
                        call_id=call_id, name=tool_name,
                        output=json.dumps({"status": "cancelled", "reason_code": "user_steered", "error": "Skipped so the agent can read the new user instruction."}),
                    )
                self._call_states[prepared.active_key] = "running"
                self._refresh_phase()
                if not operation_prepared and not (self.task_progress is not None and tool_name == "task_plan"):
                    metadata = tool_dict.get("metadata") if isinstance(tool_dict.get("metadata"), dict) else {}
                    operation_execution = prepare_tool_operation(
                        getattr(self.lifecycle, "durable_run", None),
                        tool_name=tool_name,
                        trusted_builtin=metadata.get("durable_builtin") is True,
                        lifecycle=self.lifecycle,
                    )
                    operation_prepared = True
                    prepared.operation_id = getattr(operation_execution, "operation_id", "")
                return await self.executor.execute(
                    budget=self.budget,
                    tool_dict=tool_dict,
                    arguments=arguments,
                    call_id=call_id,
                    operation_execution=operation_execution,
                )

        async def _rerun_after_grant(_budget: IterationBudget, tool_dict: dict, arguments: dict) -> str:
            # Keep the original call_id so Stop and timeouts still reach the re-run.
            return (await _execute(tool_dict, arguments)).output

        try:
            result = await _execute(prepared.tool_dict, prepared.arguments)
            self._record_call_result(prepared, result)
            if ExecutionGateService.check_pending_status(result.output) is None:
                if operation_execution is not None:
                    settlement_attempted = True
                    operation_execution.settle(result.output)
                return result
            async with self._gate_lock:
                output = await self.execution_gate.resolve_pending_output(
                    tool_output=result.output,
                    tool_dict=prepared.tool_dict,
                    arguments=prepared.arguments,
                    budget=self.budget,
                    execute_tool=_rerun_after_grant,
                    emit=lambda event: self._emit_gate_event(event, prepared.active_key),
                    review_client=self.llm_client,
                    user_request=self.user_request(),
                    review_context={**self.review_history, "progress": self.progress(),
                                    "tool_evidence": self.history},
                    review_state=self.review_state,
                    review_is_current=lambda: (
                        (self.steering is None or not self.steering.pending)
                        and not self.lifecycle.pause_requested
                    ),
                    call_id=call_id,
                    operation_execution=operation_execution,
                    pause_requested=lambda: self.lifecycle.pause_requested,
                )
            result = ToolCallResult.from_output(call_id=call_id, name=tool_name, output=output)
            self._record_call_result(prepared, result, timed=False)
            if operation_execution is not None and not settlement_attempted:
                settlement_attempted = True
                operation_execution.settle(result.output)
            return result
        except asyncio.CancelledError as exc:
            stopped_output = getattr(exc, "tool_output", None)
            if stopped_output:
                self._record_call_result(prepared, ToolCallResult.from_output(
                    call_id=call_id, name=tool_name, output=stopped_output), timed=False)
            if operation_execution is not None and not settlement_attempted:
                settlement_attempted = True
                try:
                    operation_execution.settle(
                        stopped_output,
                        cancelled=not bool(stopped_output),
                    )
                except Exception:
                    pass
            raise
        except Exception as exc:
            self.observer.error(
                str(exc),
                error_type=type(exc).__name__,
                metadata={"phase": "tool_call", "tool": tool_name, "call_id": call_id},
            )
            result = ToolCallResult.from_output(
                call_id=call_id,
                name=tool_name,
                output=json.dumps({"status": "error", "error": str(exc)}),
                fallback_status="error",
            )
            if operation_execution is not None and not settlement_attempted:
                settlement_attempted = True
                try:
                    operation_execution.settle(result.output)
                except Exception:
                    pass
            self._record_call_result(prepared, result)
            return result
        finally:
            self._call_states.pop(prepared.active_key, None)
            self._refresh_phase()


    def _report_escaped_tool_error(self, prepared: PreparedToolCall, exc: BaseException) -> None:
        self.observer.error(
            str(exc),
            error_type=type(exc).__name__,
            metadata={
                "phase": "tool_call",
                "tool": str(prepared.tool_name),
                "call_id": str(prepared.call_id),
            },
        )


    async def _process_tool_result(self, prepared: PreparedToolCall, tool_result: ToolCallResult, *, guarded: GuardedToolResult | None = None) -> None:
        """Apply the ordered result guards and publish the call's final result."""

        call_id = str(prepared.call_id)
        step_id = str(prepared.step_id)
        plan_step = prepared.plan_step
        tool_name = str(prepared.tool_name)
        arguments = prepared.arguments
        policy_decision = prepared.policy_decision
        status = "ok" if tool_result.status == "ok" else "error"
        tool_output = tool_result.output
        durable_run = getattr(self.lifecycle, "durable_run", None)
        run_id = str(getattr(durable_run, "run_id", "") or getattr(self.lifecycle, "run_id", "") or "")
        if tool_name in {"computer_functions_get_window_state", "computer_functions_act"}:
            self.lifecycle.capture_browser_frame = None

        if self.task_progress is not None and prepared.tool_name != "task_plan":
            evidence = self.task_progress.record(prepared, tool_result, self.lifecycle.durable_run)
            payload = tool_result.normalized_output
            tool_output = json.dumps({**payload, "task_evidence": evidence} if payload is not None else {
                "status": tool_result.status, "result": tool_output, "task_evidence": evidence,
            }, ensure_ascii=False)

        if (status == "ok" and tool_name.startswith("fs_") and not arguments.get("dry_run")
                and ((prepared.tool_dict or {}).get("metadata") or {}).get("mutates_state") is True):
            self.policy.note_file_change(tool_name, arguments)

        guarded = guarded or self.recovery.observe_result(
            tool_name=tool_name, arguments=arguments, call_id=call_id,
            tool_output=tool_output, status=self._tool_output_status(tool_output, status),
            tool=prepared.tool_dict,
        )
        raw_tool_output, status, recovery_prompt = guarded.output, guarded.status, guarded.recovery_prompt
        self.pause = guarded.pause or self.pause
        self.ledger.record_output(prepared.active_key, raw_tool_output, status)
        active_call = self.ledger.get(prepared.active_key)
        image_attachments = extract_image_attachments(tool_name, raw_tool_output)
        if self.visual_check is not None:
            metadata = (prepared.tool_dict or {}).get("metadata", {}) or {}
            self.visual_check.observe(tool_name, raw_tool_output, mutates=metadata.get("mutates_state") is True,
                                      images=bool(image_attachments))
        if tool_name in {
            "computer_functions_get_window_state", "computer_functions_act", "mcp__chrome-devtools__take_screenshot",
        }:
            from app.agent.live_view import remember_desktop_target, remember_frame

            if tool_name in {"computer_functions_get_window_state", "computer_functions_act"}:
                await asyncio.to_thread(remember_desktop_target, run_id, tool_name, raw_tool_output)
            if image_attachments and status in {"ok", "error"}:
                await asyncio.to_thread(remember_frame, run_id, image_attachments, tool_name)
        browser_preview = None
        if tool_name == "mcp__chrome-devtools__new_page" and status == "ok":
            try:
                content = _browser_preview_content(raw_tool_output)
                page_id, origin = content.get("page_id"), content.get("page_origin")
                if (content.get("page_phantom") is True and str(page_id).isdecimal()
                        and origin and canonical_origin(origin) == origin):
                    browser_preview = self._register_browser_live_capture(page_id, origin, run_id)
            except (ValueError, TypeError, AttributeError):
                pass
        tool_result = ToolCallResult.from_output(
            call_id=call_id,
            name=tool_name,
            output=raw_tool_output,
            fallback_status="ok" if status == "ok" else "error",
            metadata={"policy": policy_decision.metadata},
        )
        self.recovery.record_result(tool_name, arguments, policy_decision, raw_tool_output)

        self.emit({
            "event": "tool_end",
            "data": {
                "action_id": prepared.action_id,
                "tool": tool_name,
                "output": redact_sensitive(raw_tool_output),
                "status": status,
                "call_id": call_id,
                "risk": policy_decision.risk,
                **({"browser_preview": browser_preview} if browser_preview else {}),
            },
        })
        self.observer.tool_finished(
            tool_name,
            raw_tool_output,
            status,
            call_id,
            prepared.obs_tool_started_at,
            risk=policy_decision.risk,
            error_code=tool_error_code(raw_tool_output) if status != "ok" else "",
            duration_ms=active_call.duration_ms if active_call is not None else None,
        )
        if active_call is not None:
            active_call.observability_finished = True
        if plan_step is not None:
            verified = status == "ok"
            plan_step.status = "done" if verified else "failed"
            if self.task_progress is None and callable(self._sync_plan_progress):
                self._sync_plan_progress(self.conversation_id, self._execution_plan)
            self.emit({
                "event": "observation",
                "data": {
                    "step_id": step_id,
                    "verified": verified,
                    "detail": compact_tool_observation(tool_name, raw_tool_output) if verified else raw_tool_output,
                },
            })
            self.emit({
                "event": "step_complete",
                "data": {
                    "step_id": step_id,
                    "status": "done" if verified else "failed",
                },
            })

        self.memory.add_tool_outcome(self.conversation_id, tool_name, raw_tool_output)
        self.history.append(
            {
                "tool_name": tool_name,
                "input": json.dumps(public_tool_arguments(tool_name, arguments), ensure_ascii=False),
                "output": redact_sensitive(raw_tool_output),
                "status": "complete" if status == "ok" else status,
            }
        )

        self.ledger.finish(prepared.active_key)
        self.transcript.add_tool_result(tool_result, images=image_attachments)
        if recovery_prompt:
            self.transcript.append({"role": "user", "content": recovery_prompt})
        workflow_hint = self.browser_workflow.observe(tool_name, arguments, raw_tool_output, status)
        if workflow_hint and not recovery_prompt:
            self.transcript.append({"role": "user", "content": workflow_hint})
        from app.agent.playbooks import record_tool_attempt

        record_tool_attempt(run_id, self.user_request(), tool_name, arguments, raw_tool_output, status)

    def _register_browser_live_capture(self, page_id: int | str, page_origin: str, run_id: str) -> dict[str, str]:
        """Expose a run-owned, gated refresh callback for its Phantom page."""
        preview = {"page_id": str(page_id), "origin": page_origin}

        async def capture() -> dict:
            inbox = getattr(self, "steering", None)
            input_generation = inbox.input_generation if inbox is not None else None

            def input_interrupted_capture() -> bool:
                return inbox is not None and (
                    inbox.input_request_id is not None or inbox.input_generation != input_generation
                )

            if (self.lifecycle.outcome is not None or self.lifecycle.pause_requested
                    or input_interrupted_capture()
                    or str(getattr(getattr(self.lifecycle, "durable_run", None), "run_id", "") or "") != run_id):
                return {"available": False}
            async with self._browser_capture_lock:
                if self.lifecycle.outcome is not None or self.lifecycle.pause_requested or input_interrupted_capture():
                    return {"available": False}
                step_id = "live-frame-" + str(int(time.monotonic() * 1000))
                tool_name = "mcp__chrome-devtools__capture_live_frame"
                dispatched = self.registry.dispatch(tool_name, {"pageId": page_id})
                if dispatched is None:
                    return {"available": False}
                tool_dict, arguments = dispatched["tool"], dispatched["arguments"]
                bridge = tool_dict.get("mcp_bridge") or {}
                if (bridge.get("server_name") != "chrome-devtools"
                        or bridge.get("original_tool_name") != "capture_live_frame"
                        or bridge.get("skill") != "browser-use" or tool_dict.get("visible_to_model") is not False):
                    return {"available": False}
                decision = self.policy.decide(
                    request=HarnessToolCallRequest(step_id, tool_name, arguments),
                    registry=self.registry, arguments=arguments,
                )
                if not decision.allowed:
                    return {"available": False}
                from app.agent.durable.operation_execution import prepare_tool_operation
                with action_invocation(tool_name, arguments) as invocation:
                    operation = prepare_tool_operation(
                        getattr(self.lifecycle, "durable_run", None), tool_name=tool_name,
                        trusted_builtin=True,
                        lifecycle=self.lifecycle,
                    )
                    result = await self.executor.execute(
                        budget=self.budget, tool_dict=tool_dict, arguments=arguments,
                        call_id=invocation.action_id, operation_execution=operation,
                    )
                    if operation is not None:
                        operation.settle(result.output)
                if result.status != "ok" or input_interrupted_capture():
                    return {"available": False}
                try:
                    structured = _browser_preview_content(result.output)
                    if (str(structured.get("page_id")) != preview["page_id"] or structured.get("page_origin") != page_origin
                            or not isinstance(structured.get("image_base64"), str)):
                        return {"available": False}
                    from app.agent.live_view import remember_frame_bytes
                    frame = await asyncio.to_thread(
                        remember_frame_bytes, run_id, structured["image_base64"],
                        str(structured.get("mime_type") or "image/jpeg"),
                        "Browser page " + page_origin, "browser_live",
                    )
                    if frame is None:
                        return {"available": False}
                    return {**frame, "browser_preview": preview}
                except (ValueError, TypeError, AttributeError):
                    return {"available": False}

        self.lifecycle.capture_browser_frame = capture
        return preview

    async def _flush_prepared_tool_calls(self, prepared_calls: list[PreparedToolCall]) -> None:
        """Invoke and process the calls collected before a serial barrier."""
        if not prepared_calls:
            return
        calls = list(prepared_calls)
        prepared_calls.clear()
        if len(calls) > 1:
            from app.agent.playbooks import mark_trace_blocker

            mutation_tools = {
                "mcp__chrome-devtools__new_page", "mcp__chrome-devtools__click",
                "mcp__chrome-devtools__fill",
            }
            if any(call.tool_name in mutation_tools for call in calls):
                durable_run = getattr(self.lifecycle, "durable_run", None)
                run_id = str(getattr(durable_run, "run_id", "") or getattr(self.lifecycle, "run_id", "") or "")
                mark_trace_blocker(run_id, self.user_request(), "Parallel mutating tool calls cannot be compiled with reliable step order")
        results = await self.ledger.run(
            calls,
            self._invoke_prepared_tool,
            parallel=len(calls) > 1,
            report_escaped_error=self._report_escaped_tool_error,
        )
        for prepared, result in zip(calls, results):
            await self._process_tool_result(prepared, result)

    def _prepare(self, call: dict, steps: dict[str, PlanStep]) -> PreparedToolCall:
        step_id = str(call.get("step_id") or "")
        call_id = str(call.get("call_id") or step_id or call.get("name") or "tool-call")
        step = steps.get(step_id)
        if step is not None:
            step.status = "active"
            self._sync_plan()
            self.emit({"event": "step_start", "data": {"step_id": step_id, "description": step.description}})
        name, arguments = str(call["name"]), call["arguments"]
        self.last_tool_name = name
        dispatched = self.registry.dispatch(name, arguments)
        rejection = None
        if dispatched is None:
            tool = {"name": name}
            decision = self.policy.decide(
                request=HarnessToolCallRequest(call_id, name, arguments), registry=self.registry, arguments=arguments,
            )
            rejection = GuardedToolResult(json.dumps({
                "status": "error", "code": decision.metadata.get("code", "unknown_tool"),
                "error": decision.reason or f"Unknown tool '{name}'",
            }), "error")
        else:
            tool, arguments = dispatched["tool"], dispatched["arguments"]
            name = self.last_tool_name = str(tool["name"])
            errors = dispatched.get("validation_errors") or []
            if errors:
                decision = ToolPolicyDecision(allowed=False, risk="low")
                rejection = GuardedToolResult(json.dumps({
                    "status": "error", "reason_code": "invalid_tool_arguments",
                    "error": "; ".join(errors), "expected_schema": tool.get("parameters", {}),
                }), "error")
            else:
                decision = self.policy.decide(
                    request=HarnessToolCallRequest(call_id, name, arguments, step_id or None),
                    registry=self.registry, arguments=arguments,
                )
        return PreparedToolCall("", call_id, name, step_id, step, arguments, tool, decision, rejection=rejection)

    def _sync_plan(self) -> None:
        if self.task_progress is None and callable(self._sync_plan_progress):
            self._sync_plan_progress(self.conversation_id, self._execution_plan)

    def _start(self, prepared: PreparedToolCall) -> None:
        prepared.obs_tool_started_at = self.observer.tool_started(
            prepared.tool_name, prepared.arguments, prepared.call_id, prepared.policy_decision.risk,
        )
        prepared.active_key = self.ledger.register(
            call_id=prepared.call_id, tool_name=prepared.tool_name, arguments=prepared.arguments,
            obs_started_at=prepared.obs_tool_started_at,
        )
        self.emit({"event": "tool_start", "data": {
            "tool": prepared.tool_name, "input": prepared.arguments,
            "call_id": prepared.call_id, "risk": prepared.policy_decision.risk,
        }})

    async def execute(self, calls: list[dict]) -> BatchOutcome:
        if self.lifecycle.review_requested:
            self.pause = TurnOutcome(
                summary="",
                status="error",
                reason_code=self.lifecycle.review_reason_code or "external_effect_unknown",
            )
            return BatchOutcome(self.pause)
        if self.lifecycle.pause_requested:
            self.pause = TurnOutcome(summary="", status="paused", reason_code="user_pause")
            return BatchOutcome(self.pause)
        self.recovery.begin_round()
        self._execution_plan = self._build_execution_plan(self.user_request(), calls)
        steps = {step.step_id: step for step in self._execution_plan.steps}
        self.emit({"event": "plan", "data": self._execution_plan.to_dict()})
        self._sync_plan()
        for batch in can_parallelize(calls, self.registry.get_tool):
            if self.lifecycle.review_requested:
                self.pause = TurnOutcome(
                    summary="",
                    status="error",
                    reason_code=self.lifecycle.review_reason_code or "external_effect_unknown",
                )
                break
            if self.lifecycle.pause_requested:
                self.pause = TurnOutcome(summary="", status="paused", reason_code="user_pause")
                break
            pending: list[PreparedToolCall] = []
            for call in batch:
                if self.pause is not None or self.lifecycle.review_requested or self.lifecycle.pause_requested:
                    break
                prepared = self._prepare(call, steps)
                if prepared.rejection is not None or not prepared.policy_decision.allowed:
                    # Preflight errors are serial barriers: commit preceding
                    # results before publishing this call's ordered result.
                    await self._flush_prepared_tool_calls(pending)
                    if self.pause is not None:
                        break
                    guarded = prepared.rejection or self.recovery.policy_blocked(
                        tool_name=prepared.tool_name, arguments=prepared.arguments,
                        call_id=prepared.call_id, policy_decision=prepared.policy_decision,
                    )
                    self._start(prepared)
                    result = ToolCallResult.from_output(
                        call_id=prepared.call_id, name=prepared.tool_name, output=guarded.output, fallback_status="error",
                    )
                    self._record_call_result(prepared, result)
                    await self._process_tool_result(prepared, result, guarded=guarded)
                else:
                    self._start(prepared)
                    pending.append(prepared)
            await self._flush_prepared_tool_calls(pending)
            if self.lifecycle.review_requested:
                self.pause = TurnOutcome(
                    summary="",
                    status="error",
                    reason_code=self.lifecycle.review_reason_code or "external_effect_unknown",
                )
                break
            if self.lifecycle.pause_requested:
                self.pause = TurnOutcome(summary="", status="paused", reason_code="user_pause")
                break
            if self.pause is not None:
                break
        self.pause = self.pause or self.recovery.finish_round(len(calls))
        if self.recovery.round_hint and self.pause is None:
            self.transcript.append({"role": "user", "content": self.recovery.round_hint})
            self.emit({"event": "progress", "data": {"content": "The recent results are unchanged; checking another approach."}})
        return BatchOutcome(self.pause)

    async def replay_playbook_steps(self, calls: list[dict]) -> list[dict]:
        """Execute deterministic steps through this turn's normal policy/gate/journal path.

        Intentionally does not recurse into ``execute``: the already-owned runner
        retains its ledger, cancellation, gate, and action-scope state.
        """
        results: list[dict] = []
        for call in calls:
            if (self.lifecycle.pause_requested or self.lifecycle.review_requested
                    or (self.steering is not None and self.steering.pending)):
                break
            prepared = self._prepare(call, {})
            if prepared.rejection is not None or not prepared.policy_decision.allowed:
                guarded = prepared.rejection or self.recovery.policy_blocked(
                    tool_name=prepared.tool_name, arguments=prepared.arguments,
                    call_id=prepared.call_id, policy_decision=prepared.policy_decision,
                )
                self._start(prepared)
                result = ToolCallResult.from_output(call_id=prepared.call_id, name=prepared.tool_name,
                                                   output=guarded.output, fallback_status="error")
                self._record_call_result(prepared, result)
                await self._process_tool_result(prepared, result, guarded=guarded)
            else:
                self._start(prepared)
                await self._flush_prepared_tool_calls([prepared])
                result = self.ledger.get(prepared.active_key)
                # _process_tool_result persists and releases the ledger item.
                # Read the ordered history entry instead, which is redacted for
                # transcript persistence; replay only uses the status metadata.
                result_payload = self.history[-1] if self.history else {}
                results.append({"status": result_payload.get("status", "error"),
                                "output": result_payload.get("output", "")})
                if results[-1]["status"] not in {"ok", "complete"}:
                    break
                continue
            entry = self.history[-1] if self.history else {}
            results.append({"status": entry.get("status", "error"), "output": entry.get("output", "")})
            if results[-1]["status"] not in {"ok", "complete"}:
                break
        return results
