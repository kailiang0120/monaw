"""Memory manager for orchestration engine conversation state.

Manages per-conversation persistent state including recent messages, rolling summaries,
active tasks, and tool outcomes. Provides context strings for LLM prompts.

Persistence: SQLite database in .runtime/agent.db (replaces JSON files).
Token management: counts context size against the selected model window and
auto-compacts before the provider hard limit.
"""

from __future__ import annotations

import json
import logging
import re
import uuid
from datetime import datetime, timezone

from app.agent.memory_store import MemoryStore
from app.agent.harness.turn_restorer import TurnRestorer, history_message
from app.agent.provider_history import prepare_provider_history
from app.agent.context_usage import (
    DEFAULT_CONTEXT_TOKEN_LIMIT,
    build_context_usage_report,
    count_text_tokens,
    estimate_message_tokens,
    model_compaction_threshold,
    model_context_token_limit,
)
from app.agent.state import ConversationState, TaskState
from app.agent.llm_client import LLMClient
from app.agent.local_models import LocalModelError
from app.agent.database import get_db
from app.agent.runtime_paths import RUNTIME_DIR
from app.agent.upload_files import delete_conversation
from app.agent.response_attachments import SCREEN_SNAPSHOT, resolve_attachment_record, revalidate_attachment_path
from app.agent.run_context import current_control_session_id, current_principal_id
from app.agent.harness.context_protection import protected_failure_ranges
from app.agent.harness.context_budget import ContextBudgetExceeded, input_budget, required_context

_RUNTIME_DIR = RUNTIME_DIR
_CONVERSATIONS_DIR = _RUNTIME_DIR / "conversations"
logger = logging.getLogger(__name__)

# ── Context-window budget ─────────────────────────────────────────────────────
CONTEXT_TOKEN_LIMIT = DEFAULT_CONTEXT_TOKEN_LIMIT
COMPACTION_THRESHOLD = int(DEFAULT_CONTEXT_TOKEN_LIMIT * 0.9)
CHARS_PER_TOKEN = 4
MANUAL_COMPACT_MESSAGE_LIMIT = 1000
MAX_CONVERSATION_SUMMARY_CHARS = 12000

MANUAL_COMPACT_SYSTEM_PROMPT = (
    "You are a separate summarizer for a /compact command. "
    "Do not execute tasks, call tools, or continue the conversation. "
    "Only write a durable continuation summary."
)

MANUAL_COMPACT_PROMPT = (
    "Compact this conversation so the next assistant turn can use the summary "
    "instead of the original chat history.\n\n"
    "Write a concise but complete handoff with these sections:\n"
    "- Current goal\n"
    "- User preferences and constraints\n"
    "- Decisions and important facts\n"
    "- Repo, files, commands, URLs, ids, and tool results that matter\n"
    "- Errors, blockers, and unresolved questions\n"
    "- Current state and next steps\n\n"
    "Preserve exact file paths, commands, URLs, identifiers, settings, and error text. "
    "Drop chit-chat and repeated acknowledgements. Do not invent facts."
)


# ── Module-level helpers (no manager instance required) ───────────────────────

def list_conversation_metadata(**filters) -> list[dict]:
    """Return persisted metadata using database search and pagination."""
    return get_db().list_conversations(**filters)


def create_conversation_file(conversation_id: str, title: str, workspace_dir: str = "") -> dict:
    """Create a new conversation and return its metadata dict."""
    result = get_db().create_conversation(conversation_id, title, workspace_dir, default_chat_workspace=True)
    manager = peek_memory_manager()
    if manager is not None:
        manager._ensure_state(conversation_id, title)
    return result


def delete_conversation_file(conversation_id: str, *, discard_stopped_runs: bool = False) -> bool:
    """Delete a conversation and its uploaded files. Returns True if it existed."""
    return delete_conversation(get_db(), conversation_id, discard_stopped_runs=discard_stopped_runs)


# ── MemoryManager ─────────────────────────────────────────────────────────────


class MemoryManager:
    """Manages conversation memory with SQLite persistence, summarization, and auto-compaction."""

    supports_atomic_turn_finalization = True
    MAX_RECENT_MESSAGES = 10
    LLM_HISTORY_MESSAGES = 24
    MAX_TOOL_OUTCOMES = 5
    RECENT_MESSAGES_IN_CONTEXT = 5

    _history_message = staticmethod(history_message)

    @staticmethod
    def _history_images(message: dict, conversation_id: str) -> list[dict]:
        try:
            references = json.loads(message.get("attachments_json") or "[]")
        except (ValueError, TypeError):
            references = []
        if not isinstance(references, list):
            references = []
        if not references and message.get("role") == "user":
            # Older turns stored upload handles in text but omitted metadata.
            references = [{"id": value} for value in dict.fromkeys(re.findall(r"attachment://([A-Za-z0-9_-]+)", str(message.get("content") or "")))]
        images = []
        for reference in references:
            if not isinstance(reference, dict):
                continue
            record = resolve_attachment_record(
                str(reference.get("id") or ""),
                control_session_id=current_control_session_id(),
                principal_id=current_principal_id(),
                conversation_id=conversation_id,
            )
            if record is None or not record.mime_type.startswith("image/"):
                continue
            if record.kind == SCREEN_SNAPSHOT or reference.get("kind") == SCREEN_SNAPSHOT:
                continue  # Shared with its own message only.
            path = revalidate_attachment_path(record.path)
            if path is not None:
                images.append({"path": str(path), "mime_type": record.mime_type})
        return images

    def __init__(self, llm_client: LLMClient) -> None:
        self._active_states: dict[str, ConversationState] = {}
        self.llm_client = llm_client
        self._db = get_db()
        self.memory_store: MemoryStore | None = None

    def _ensure_state(self, conversation_id: str, title: str = "") -> ConversationState:
        """Load or create a ConversationState, populating from SQLite."""
        if conversation_id in self._active_states:
            state = self._active_states[conversation_id]
            if title and not state.title:
                state.title = title
                self._db.update_conversation(conversation_id, title=title)
            return state

        conv = self._db.get_conversation(conversation_id)
        if conv is None:
            self._db.create_conversation(conversation_id, title or "Untitled")
            conv = self._db.get_conversation(conversation_id)

        recent = self._db.get_recent_messages(conversation_id, self.MAX_RECENT_MESSAGES)
        all_msgs = self._db.get_messages(conversation_id, limit=200)
        tool_outcomes = self._db.get_recent_tool_outcomes(
            conversation_id, self.MAX_TOOL_OUTCOMES
        )
        pending_steps = self._db.get_pending_steps(conversation_id)
        completed_steps = self._db.get_completed_steps(conversation_id)

        state = ConversationState(
            conversation_id=conversation_id,
            title=conv.get("title", title or "Untitled") if conv else (title or "Untitled"),
            recent_messages=[
                self._history_message(m)
                for m in recent
            ],
            all_messages=[
                self._history_message(m)
                for m in all_msgs
            ],
            summary=self._cap_summary(conv.get("summary", "")) if conv else "",
            tool_outcomes=tool_outcomes,
            task_goal=conv.get("task_goal", "") if conv else "",
            pending_steps=[
                {"step_id": s["step_id"], "description": s["description"], "status": s["status"]}
                for s in pending_steps
            ],
            completed_steps=completed_steps,
            context_tokens_estimate=conv.get("context_tokens_estimate", 0) if conv else 0,
            created_at=datetime.fromisoformat(conv["created_at"]) if conv else datetime.now(timezone.utc),
            updated_at=datetime.fromisoformat(conv["updated_at"]) if conv else datetime.now(timezone.utc),
        )

        if title and not state.title:
            state.title = title
            self._db.update_conversation(conversation_id, title=title)

        self._active_states[conversation_id] = state
        return state

    def _build_context_sections(self, state: ConversationState, *, current_turn: str = "") -> list[str]:
        pending_steps = state.pending_steps or []
        parts: list[str] = []
        if state.task_goal.strip() and state.task_goal.strip() != current_turn.strip():
            parts.extend(["## Active Goal", state.task_goal.strip(), ""])
        if pending_steps:
            parts.append("## Remaining Steps")
            for step in pending_steps:
                step_id = step.get("step_id", "step")
                description = step.get("description", "Unnamed step")
                status = step.get("status", "pending")
                parts.append(f"- {step_id}: {description} ({status})")
        if state.tool_outcomes:
            if parts:
                parts.append("")
            parts.append("## Recent Tool Results")
            for outcome in state.tool_outcomes[-self.MAX_TOOL_OUTCOMES:]:
                tool_name = outcome.get("tool", "unknown")
                result = outcome.get("result", "")
                if len(result) > 200:
                    result = result[:200] + "..."
                parts.append(f"- {tool_name}: {result}")

        return parts

    # ── Public API ────────────────────────────────────────────────────────

    def get_or_create(self, conversation_id: str, title: str = "") -> ConversationState:
        """Get existing conversation state or create a new one."""
        return self._ensure_state(conversation_id, title)

    def get_context(self, conversation_id: str, *, current_turn: str = "") -> str:
        """Build memory context string to inject into prompts."""
        state = self.get_or_create(conversation_id)
        return "\n".join(self._build_context_sections(state, current_turn=current_turn)).strip()

    @staticmethod
    def _cap_summary(value: str) -> str:
        text = str(value or "").strip()
        if len(text) <= MAX_CONVERSATION_SUMMARY_CHARS:
            return text
        return text[:MAX_CONVERSATION_SUMMARY_CHARS].rstrip() + "\n[summary truncated]"

    @classmethod
    def _merge_summaries(cls, newest: str, older: str) -> str:
        parts = [str(value or "").strip() for value in (newest, older) if str(value or "").strip()]
        return cls._cap_summary("\n\n".join(parts))

    def set_memory_store(self, store: MemoryStore | None) -> None:
        self.memory_store = store

    def record_compaction(self, conversation_id: str, result: dict) -> None:
        """Persist the compaction checkpoint without exposing the database layer."""
        if result.get("status") not in {"compacted", "unchanged"}:
            return
        summary = str(result.get("summary") or "").strip()
        if not summary:
            return
        source_message_id = self._db.get_last_message_id(conversation_id)
        if source_message_id <= int(result.get("source_message_id") or 0):
            return
        self._db.upsert_conversation_compaction(
            conv_id=conversation_id,
            summary=summary,
            source_message_id=source_message_id,
            message_count=int(result.get("message_count") or 0),
            tokens_before=int(result.get("tokens_before") or 0),
            tokens_after=int(result.get("tokens_after") or 0),
        )

    def build_long_term_memory_context(
        self,
        query: str,
        *,
        conversation_id: str = "",
        workspace: str = "",
    ) -> str:
        """Global and workspace memory relevant to this turn, ready for the system prompt."""
        if self.memory_store is None:
            return ""
        try:
            return self.memory_store.build_prompt(self._memory_query(query, conversation_id), workspace=workspace)
        except Exception as exc:
            logger.warning("Memory prompt unavailable: %s", exc)
            return ""

    async def build_long_term_memory_context_async(self, query: str, *, conversation_id: str = "", workspace: str = "") -> str:
        if self.memory_store is None:
            return ""
        try:
            return await self.memory_store.build_prompt_async(self._memory_query(query, conversation_id), workspace=workspace)
        except Exception as exc:
            logger.warning("Memory prompt unavailable: %s", exc)
            return ""

    def _memory_query(self, query: str, conversation_id: str) -> str:
        if not conversation_id or self.memory_store is None:
            return query
        state = self.get_or_create(conversation_id)
        earlier = [
            str(message.get("content") or "")
            for message in state.recent_messages
            if str(message.get("role") or "") == "user"
        ]
        return self.memory_store.expand_query(query, earlier)

    def schedule_memory_learning(self, *, user_message: str, workspace: str = "") -> None:
        """Learn from the user's message in the background; never delays the turn."""
        if self.memory_store is None:
            return
        try:
            self.memory_store.schedule_learning(user_message=user_message, workspace=workspace)
        except Exception as exc:
            logger.warning("Memory learning could not start: %s", exc)

    def build_approval_review_context(self, conversation_id: str) -> dict:
        """Visible chat context only; summaries are background, never authorization."""
        state = self.get_or_create(conversation_id)
        compaction = self._db.get_conversation_compaction(conversation_id)
        return {
            "summary": str((compaction or {}).get("summary") or state.summary or ""),
            "messages": [
                {"role": row["role"], "content": row.get("content") or ""}
                for row in self._db.get_messages(conversation_id, limit=12)
                if row.get("role") in {"user", "assistant"}
            ],
        }

    def build_llm_messages(self, conversation_id: str, *, provider: str | None = None, model_name: str | None = None) -> list[dict]:
        """Restore visible history and matching private provider state for this model."""
        state = self.get_or_create(conversation_id)
        return TurnRestorer(
            self._db, history_limit=self.LLM_HISTORY_MESSAGES, recent_limit=self.MAX_RECENT_MESSAGES,
            tool_evidence_limit=self.MAX_TOOL_OUTCOMES, images=self._history_images,
        ).restore(
            state, context=self.get_context(conversation_id, current_turn=state.task_goal),
            provider=provider if provider is not None else str(getattr(self.llm_client, "provider", "")),
            model_name=model_name if model_name is not None else str(getattr(self.llm_client, "model_name", "")),
        )

    def _messages_for_manual_compaction(
        self,
        conversation_id: str,
        *,
        after_id: int = 0,
    ) -> list[dict]:
        messages = self._db.get_messages_after(
            conversation_id,
            after_id=after_id,
            limit=MANUAL_COMPACT_MESSAGE_LIMIT,
        )
        for message in messages:
            if message.get("role") == "assistant":
                message["tool_calls"] = self._db.get_tool_calls_for_message(int(message["id"]))
        return messages

    def _format_messages_for_compaction(self, messages: list[dict]) -> str:
        parts: list[str] = []
        for message in messages:
            role = str(message.get("role") or "user")
            message_id = int(message.get("id") or 0)
            content = str(message.get("content") or "").strip()
            parts.append(f"[message {message_id}] {role}: {content}")
            for tool_call in message.get("tool_calls") or []:
                tool_name = str(tool_call.get("tool_name") or "")
                status = str(tool_call.get("status") or "")
                tool_input = str(tool_call.get("input") or "").strip()
                output = str(tool_call.get("output") or "").strip()
                if len(output) > 4000:
                    output = output[:4000].rstrip() + "\n[truncated]"
                parts.append(
                    "[tool call "
                    f"{tool_call.get('id')}] {tool_name} ({status})\n"
                    f"input: {tool_input}\noutput: {output}"
                )
        return "\n\n".join(parts).strip()

    @staticmethod
    def _compaction_prompt(summary: str, transcript: str) -> str:
        parts = [MANUAL_COMPACT_PROMPT]
        if summary:
            parts.extend(["", "Existing compacted context to merge and update:", summary])
        parts.extend(["", "Conversation segment to compact:", transcript])
        return "\n".join(parts).strip()

    def _part_that_fits(self, summary: str, transcript: str) -> tuple[str, str]:
        """Split off what one request can hold. A local server may silently drop the start of a longer one."""
        if getattr(self.llm_client, "provider", "") != "local":
            return transcript, ""
        fixed = f"{MANUAL_COMPACT_SYSTEM_PROMPT}\n{self._compaction_prompt(summary, '')}"
        room = input_budget(self.llm_client) - count_text_tokens(fixed, llm_client=self.llm_client)
        if room < 256:
            raise LocalModelError(
                "This model's context is too small to summarize this chat. Choose a model with more context, "
                "or start a new conversation.", "local_context_exceeded",
            )
        part = transcript[:room * CHARS_PER_TOKEN]
        while (used := count_text_tokens(part, llm_client=self.llm_client)) > room:
            part = part[:len(part) * room * 9 // (used * 10)]
        if len(part) < len(transcript):
            # Prefer to end between messages or lines.
            cut = max(part.rfind("\n\n"), part.rfind("\n"), 0)
            part = part[:cut] if cut > len(part) // 2 else part
        return part, transcript[len(part):]

    async def _summarize_transcript(self, summary: str, transcript: str) -> str:
        """Merge the whole transcript into the summary, or return "" and change nothing."""
        while True:
            part, transcript = self._part_that_fits(summary, transcript)
            summary = self._cap_summary(await self.llm_client.chat(
                messages=[{"role": "user", "content": self._compaction_prompt(summary, part)}],
                system_prompt=MANUAL_COMPACT_SYSTEM_PROMPT,
            ))
            if not summary or not transcript.strip():
                return summary

    async def compact_conversation(self, conversation_id: str) -> dict:
        """Create a durable /compact checkpoint for future turns."""
        self.get_or_create(conversation_id)
        existing = self._db.get_conversation_compaction(conversation_id)
        previous_source_id = int((existing or {}).get("source_message_id") or 0)
        state = self.get_or_create(conversation_id)
        existing_summary = self._merge_summaries(
            str((existing or {}).get("summary") or "").strip(),
            state.summary.strip(),
        )
        messages = self._messages_for_manual_compaction(
            conversation_id,
            after_id=previous_source_id,
        )
        protected = protected_failure_ranges(self._db, conversation_id)
        if protected:
            # Stop before the earliest protected turn so a subsequent failure
            # cannot hide the original error or advance the checkpoint past it.
            messages = [item for item in messages if int(item["id"]) < protected[0][0]]
        if not messages and not existing_summary:
            return {
                "status": "empty",
                "summary": "",
                "message_count": 0,
                "source_message_id": 0,
                "tokens_before": 0,
                "tokens_after": 0,
            }
        if not messages and existing_summary:
            existing_summary_tokens = count_text_tokens(existing_summary, llm_client=self.llm_client)
            return {
                "status": "unchanged",
                "summary": existing_summary,
                "message_count": 0,
                "source_message_id": previous_source_id,
                "tokens_before": existing_summary_tokens,
                "tokens_after": existing_summary_tokens,
            }

        transcript = self._format_messages_for_compaction(messages)
        tokens_before = count_text_tokens(
            "\n\n".join(
                part
                for part in [existing_summary, transcript]
                if part.strip()
            ),
            llm_client=self.llm_client,
        )

        error = ""
        try:
            summary = await self._summarize_transcript(existing_summary, transcript)
        except Exception as exc:
            # A local server's problem is the user's to fix, so its explanation is passed on.
            error = str(exc) if isinstance(exc, LocalModelError) else ""
            logger.warning("/compact summarization failed; leaving history unchanged: %s", exc)
            summary = ""
        if not summary:
            tokens_after = count_text_tokens(existing_summary, llm_client=self.llm_client) if existing_summary else 0
            return {
                "status": "failed",
                "summary": existing_summary,
                "message_count": len(messages),
                "source_message_id": previous_source_id,
                "tokens_before": tokens_before,
                "tokens_after": tokens_after,
                "error": error,
            }

        source_message_id = int(messages[-1].get("id") or previous_source_id)
        tokens_after = count_text_tokens(summary, llm_client=self.llm_client)
        compaction = self._db.upsert_conversation_compaction(
            conv_id=conversation_id,
            summary=summary,
            source_message_id=source_message_id,
            message_count=len(messages),
            tokens_before=tokens_before,
            tokens_after=tokens_after,
        )

        state.all_messages = []
        state.recent_messages = []
        state.summary = ""
        state.context_tokens_estimate = self.estimate_context_tokens(conversation_id, "")
        self._db.update_conversation(
            conversation_id,
            summary="",
            context_tokens_estimate=state.context_tokens_estimate,
        )
        return {
            "status": "compacted",
            "summary": summary,
            "message_count": len(messages),
            "source_message_id": int(compaction["source_message_id"]),
            "tokens_before": tokens_before,
            "tokens_after": tokens_after,
        }

    def add_message(
        self,
        conversation_id: str,
        role: str,
        content: str,
        status: str = "complete",
    ) -> None:
        """Add a message to conversation state and persist to SQLite."""
        state = self.get_or_create(conversation_id)
        msg = {
            "role": role,
            "content": content,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
        state.recent_messages.append(msg)
        state.all_messages.append(msg)

        self._db.add_message(conversation_id, role, content, status=status)

        state.context_tokens_estimate = self.estimate_context_tokens(conversation_id)
        state.updated_at = datetime.now(timezone.utc)
        self._db.update_conversation(
            conversation_id,
            context_tokens_estimate=state.context_tokens_estimate,
        )

    async def add_message_and_maybe_summarize(
        self, conversation_id: str, role: str, content: str
    ) -> None:
        """Add message; if recent_messages exceeds MAX_RECENT_MESSAGES, trigger summarization."""
        self.add_message(conversation_id, role, content)
        state = self.get_or_create(conversation_id)
        if len(state.recent_messages) > self.MAX_RECENT_MESSAGES:
            await self._summarize(conversation_id)

    async def persist_turn(
        self,
        conversation_id: str,
        user_message: str,
        assistant_message: str,
        *,
        tool_calls: list[dict],
        thinking: str = "",
        status: str = "complete",
        response_duration_ms: int | None = None,
        response_attachments: list[dict] | None = None,
        steering_messages: list[str] | None = None,
        steering_questions: list[str] | None = None,
        user_attachments: list[dict] | None = None,
        steering_attachments: list[list[dict]] | None = None,
        steering_tool_call_indexes: list[int] | None = None,
        provider_history: dict | None = None,
        turn_id: str | None = None,
        persist_user_message: bool = True,
        notice: str = "",
        task_progress=None,
        before_commit=None,
    ) -> list[int]:
        """Atomically checkpoint history without waiting on model summarization.

        Context fitting before model requests handles compaction. A stable turn
        ID makes retries safe even after the original process has exited.
        """
        state = self.get_or_create(conversation_id)
        records = (
            [{"role": "user", "content": user_message, "attachments": user_attachments}]
            if persist_user_message else []
        )
        # Each steering message sits where the agent read it: the tool calls made
        # before it go in an assistant message above it, the rest in the reply below.
        tool_calls_saved = 0
        for index, steering_message in enumerate(steering_messages or []):
            question = steering_questions[index] if steering_questions and index < len(steering_questions) else ""
            cut = tool_calls_saved
            if steering_tool_call_indexes and index < len(steering_tool_call_indexes):
                cut = min(max(steering_tool_call_indexes[index], tool_calls_saved), len(tool_calls))
            if question or cut > tool_calls_saved:
                records.append({"role": "assistant", "content": question, "tool_calls": tool_calls[tool_calls_saved:cut]})
                tool_calls_saved = cut
            attached = steering_attachments[index] if steering_attachments and index < len(steering_attachments) else []
            records.append({"role": "user", "content": steering_message, "attachments": attached})
        records.append({
            "role": "assistant", "content": assistant_message, "thinking": thinking, "status": status,
            "response_duration_ms": response_duration_ms, "attachments": response_attachments,
            "tool_calls": tool_calls[tool_calls_saved:],
            "notice": notice,
            "provider_history": prepare_provider_history(provider_history, [
                (user_message, user_attachments or []),
                *[(text, steering_attachments[index] if steering_attachments and index < len(steering_attachments) else [])
                  for index, text in enumerate(steering_messages or [])],
            ]),
        })
        checkpoint_id = turn_id or uuid.uuid4().hex
        if task_progress is not None and status == "complete":
            if task_progress.db is not self._db or task_progress.conversation_id != conversation_id:
                raise ValueError("Task completion must share the turn's database and conversation.")
            with task_progress.answer_commit(assistant_message) as commit_answer:
                def commit_completion(connection):
                    """Commit answer outcomes and durable state in the history transaction."""
                    commit_answer(connection)
                    if before_commit is not None:
                        before_commit(connection)
                user_message_ids, inserted = self._db.persist_turn_messages(
                    checkpoint_id, conversation_id, records, before_commit=commit_completion,
                )
        else:
            user_message_ids, inserted = self._db.persist_turn_messages(
                checkpoint_id, conversation_id, records, before_commit=before_commit,
            )
        # Cache and memory-source bookkeeping happen only after the commit. They
        # must never turn a successful checkpoint into a failed persistence call.
        if inserted:
            now = datetime.now(timezone.utc)
            cached = [{"role": item["role"], "content": item["content"], "timestamp": now.isoformat()} for item in records]
            state.recent_messages.extend(cached)
            state.all_messages.extend(cached)
            state.updated_at = now
            try:
                state.context_tokens_estimate = self.estimate_context_tokens(conversation_id)
                self._db.update_conversation(conversation_id, touch=False, context_tokens_estimate=state.context_tokens_estimate)
            except Exception:
                logger.exception("Could not refresh context estimate after turn commit")
        if self.memory_store is not None:
            try:
                from app.agent.observability.recorder import current_run_id
                self.memory_store.attach_pending_sources(current_run_id(), conversation_id, user_message_ids)
            except Exception as exc:
                logger.warning("Could not attach memory sources: %s", exc)
        return user_message_ids

    def schedule_memory_learning_with_refs(self, *, user_message: str, workspace: str, conversation_id: str, message_ids: list[int]) -> None:
        if self.memory_store is not None:
            refs = tuple(f"{conversation_id}:{message_id}" for message_id in message_ids)
            self.memory_store.schedule_learning(user_message=user_message, workspace=workspace, source_refs=refs)

    def add_tool_outcome(self, conversation_id: str, tool_name: str, result: str) -> None:
        """Record a tool call result for context and persist."""
        state = self.get_or_create(conversation_id)
        outcome = {
            "tool": tool_name,
            "result": result[:200] if result else "",
        }
        state.tool_outcomes.append(outcome)
        if len(state.tool_outcomes) > self.MAX_TOOL_OUTCOMES:
            state.tool_outcomes = state.tool_outcomes[-self.MAX_TOOL_OUTCOMES:]

        self._db.add_tool_outcome(conversation_id, tool_name, result)

        state.context_tokens_estimate = self.estimate_context_tokens(conversation_id)
        state.updated_at = datetime.now(timezone.utc)

    def set_task_goal(self, conversation_id: str, goal: str) -> None:
        """Persist the active task goal for resumable multi-step tasks."""
        state = self.get_or_create(conversation_id)
        state.task_goal = goal.strip()
        state.updated_at = datetime.now(timezone.utc)
        self._db.update_conversation(conversation_id, task_goal=state.task_goal)

    def open_task_progress(self, conversation_id: str, goal: str, workspace: str, *, continuation: bool = False):
        """Restore durable outcomes independently of the current tool batch."""
        from app.agent.harness.task_progress import TaskProgress

        return TaskProgress(self._db, conversation_id, goal, workspace, continuation=continuation)

    def sync_plan_progress(self, conversation_id: str, plan) -> None:
        """Persist current pending/completed plan progress."""
        state = self.get_or_create(conversation_id)
        pending = [
            step.model_dump()
            for step in plan.steps
            if step.status in {"pending", "active", "retrying"}
        ]
        completed = [
            step.description
            for step in plan.steps
            if step.status == "done"
        ]
        state.pending_steps = pending
        state.completed_steps = completed
        state.updated_at = datetime.now(timezone.utc)
        self._db.sync_plan_steps(conversation_id, pending, completed)

    def clear_task_progress(self, conversation_id: str) -> None:
        """Clear the persisted active goal and remaining steps after completion."""
        state = self.get_or_create(conversation_id)
        state.task_goal = ""
        state.pending_steps = []
        state.completed_steps = []
        state.updated_at = datetime.now(timezone.utc)
        self._db.update_conversation(conversation_id, task_goal="")
        self._db.clear_plan_steps(conversation_id)

    def set_active_task(self, conversation_id: str, task: TaskState | None) -> None:
        """Set or clear the active task (transient — not persisted)."""
        state = self.get_or_create(conversation_id)
        state.active_task = task
        state.updated_at = datetime.now(timezone.utc)

    def delete(self, conversation_id: str, *, discard_stopped_runs: bool = False) -> bool:
        """Delete conversation from memory and database."""
        found_memory = conversation_id in self._active_states
        found_db = delete_conversation(self._db, conversation_id, discard_stopped_runs=discard_stopped_runs)
        if found_memory:
            del self._active_states[conversation_id]
        return found_memory or found_db

    def list_conversations(self) -> list[str]:
        """Return all conversation IDs."""
        rows = self._db.list_conversations()
        return [r["id"] for r in rows]

    def list_conversations_metadata(self) -> list[dict]:
        """Return conversation metadata for all conversations, newest first."""
        return self._db.list_conversations()

    def get_messages_for_conversation(
        self, conv_id: str, limit: int = 50, before_id: int | None = None
    ) -> tuple[list[dict], bool]:
        """Fetch messages for frontend display with cursor pagination.

        Returns (messages, has_more).
        """
        messages = self._db.get_messages(conv_id, limit=limit + 1, before_id=before_id)
        has_more = len(messages) > limit
        if has_more:
            messages = messages[1:]
        for message in messages:
            message.pop("provider_history_json", None)
        return messages, has_more

    # ── Token estimation & auto-compaction ────────────────────────────────

    def estimate_tokens(self, text: str) -> int:
        return count_text_tokens(text, llm_client=self.llm_client)

    def estimate_context_tokens(
        self,
        conversation_id: str,
        system_prompt: str = "",
        *,
        tools: list[dict] | None = None,
        current_user_message: str = "",
    ) -> int:
        limit = model_context_token_limit(self.llm_client)
        report = build_context_usage_report(
            memory=self,
            llm_client=self.llm_client,
            conversation_id=conversation_id,
            runtime_prompt_text=system_prompt,
            visible_tools=tools or [],
            hidden_tools=[],
            current_user_message=current_user_message,
            limit=limit,
            compaction_at=model_compaction_threshold(self.llm_client),
        )
        return int(report["used"])

    def estimate_and_report(
        self,
        conversation_id: str,
        system_prompt: str = "",
        *,
        tools: list[dict] | None = None,
        current_user_message: str = "",
    ) -> dict[str, int | float]:
        used = self.estimate_context_tokens(
            conversation_id,
            system_prompt,
            tools=tools,
            current_user_message=current_user_message,
        )
        limit = model_context_token_limit(self.llm_client)
        compaction_at = model_compaction_threshold(self.llm_client)
        percentage = round((used / limit) * 100, 1) if limit else 0.0
        return {
            "used": used,
            "limit": limit,
            "compaction_at": compaction_at,
            "percentage": percentage,
        }

    async def ensure_context_fits(
        self,
        conversation_id: str,
        system_prompt: str = "",
        *,
        tools: list[dict] | None = None,
        current_user_message: str = "",
    ) -> None:
        # Check durable history before restoring the full uncheckpointed suffix. Turn
        # persistence no longer awaits a rolling summary; compact here so
        # deferred work also survives closing and reopening the conversation.
        summary_failed = False
        while True:
            compaction = self._db.get_conversation_compaction(conversation_id)
            source_id = int((compaction or {}).get("source_message_id") or 0)
            pending = self._db.get_messages_after(
                conversation_id, after_id=source_id, limit=self.LLM_HISTORY_MESSAGES + 1,
            )
            if len(pending) <= self.LLM_HISTORY_MESSAGES:
                break
            result = await self.compact_conversation(conversation_id)
            if result.get("status") != "compacted":
                if result.get("status") in {"unchanged", "empty"}:
                    break
                # Continue only with complete history that fits, never a
                # recent-message slice missing the user's earlier constraints.
                logger.warning(
                    "Could not summarize older history; checking full saved context conversation_id=%s status=%s",
                    conversation_id, result.get("status"),
                )
                summary_failed = True
                break
        while True:
            before = self.estimate_context_tokens(
                conversation_id,
                system_prompt,
                tools=tools,
                current_user_message=current_user_message,
            )
            if before <= model_compaction_threshold(self.llm_client):
                break
            if summary_failed:
                break
            compacted = await self._compact(conversation_id)
            if not compacted:
                break
            after = self.estimate_context_tokens(
                conversation_id,
                system_prompt,
                tools=tools,
                current_user_message=current_user_message,
            )
            if after >= before:
                break
        used = self.estimate_context_tokens(
            conversation_id, system_prompt, tools=tools,
            current_user_message=current_user_message,
        )
        budget = input_budget(self.llm_client)
        if used > budget:
            # The live request can still shorten or summarize the steps that worked.
            restored = self.build_llm_messages(conversation_id)
            used -= estimate_message_tokens(restored, llm_client=self.llm_client)
            used += estimate_message_tokens(required_context(restored), llm_client=self.llm_client)
        if used > budget:
            raise ContextBudgetExceeded(
                "Paused: the complete saved conversation and task instructions exceed the context budget. "
                "Compaction could not fit them safely; use a larger-context model or reduce selected tools, "
                "then continue. Your saved instructions and history have not been shortened."
            )

    async def _compact(self, conversation_id: str) -> bool:
        state = self.get_or_create(conversation_id)
        before = self.estimate_context_tokens(conversation_id, "")
        result = await self.compact_conversation(conversation_id)
        if result.get("status") != "compacted":
            return False
        state.context_tokens_estimate = self.estimate_context_tokens(conversation_id, "")
        return state.context_tokens_estimate < before

    async def _summarize(self, conversation_id: str) -> None:
        """Route legacy callers through the same protected checkpoint policy."""
        await self.compact_conversation(conversation_id)


# ── Singleton management ──────────────────────────────────────────────────────

_default_memory_manager: MemoryManager | None = None


def get_memory_manager(llm_client: LLMClient | None = None) -> MemoryManager:
    """Get or create the shared memory manager."""
    global _default_memory_manager
    if _default_memory_manager is None:
        if llm_client is None:
            raise ValueError("llm_client required to initialize memory manager")
        _default_memory_manager = MemoryManager(llm_client)
    elif llm_client is not None:
        _default_memory_manager.llm_client = llm_client
    return _default_memory_manager


def peek_memory_manager() -> MemoryManager | None:
    """Return the shared memory manager if it has already been created."""
    return _default_memory_manager


def get_memory(llm_client: LLMClient | None = None) -> MemoryManager:
    """Backward-compatible alias for the shared memory manager."""
    return get_memory_manager(llm_client)


def delete_memory() -> None:
    """Delete the shared memory manager singleton."""
    global _default_memory_manager
    _default_memory_manager = None
