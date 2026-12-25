import asyncio
import json
import re
import shutil
import uuid
from pathlib import Path
from types import SimpleNamespace

import pytest
from telegram.error import BadRequest

from app.agent import response_attachments as attachments_module
from app.agent.llm_constants import GEMINI_CHAT_MODELS, OPENAI_CHAT_MODELS
from app.agent.response_attachments import collect_response_attachments, resolve_attachment_path
from app.agent.settings_store import AgentSettings
from app.agent.speech_to_text import (
    VOICE_INPUT_NOT_CONFIGURED_MESSAGE,
    SpeechToTextNotConfigured,
)
from app.integrations.telegram import agent_bridge as telegram_agent_bridge
from app.integrations.telegram import bridge as telegram_bridge
from app.integrations.telegram.agent_bridge import (
    TelegramAgentBridge,
    TelegramEffortSummary,
    TelegramModelSummary,
    TelegramTurnResult,
    simplify_telegram_text,
    split_telegram_message,
)
from app.integrations.telegram.bridge import (
    COMMANDS,
    TELEGRAM_AUTH_CONFIG_KEY,
    TELEGRAM_PERMISSION_CALLBACK_PREFIX,
    TelegramAuthorization,
    _ensure_authorized,
    _format_effort_options,
    _format_model_options,
    _format_resume_options,
    _help_message,
    _parse_id_set,
    _permission_notice,
    _download_telegram_file,
    _handle_authorized_message,
    permission_callback,
    prepare_telegram_message_input,
    register_bot_commands,
    send_response_attachments,
)
from app.integrations.telegram.session import TelegramSessionStore, default_conversation_id


def _workspace_tmp_dir() -> Path:
    # Short name: Windows rejects paths over 260 characters, and uploads nest a few levels deeper.
    path = Path.cwd() / f".tmp-{uuid.uuid4().hex[:12]}"
    path.mkdir(parents=True, exist_ok=False)
    return path


def test_telegram_conversation_id_is_stable_and_valid():
    conv_id = default_conversation_id("-1001234567890", thread_id=42)

    assert conv_id == default_conversation_id("-1001234567890", thread_id=42)
    assert len(conv_id) <= 64
    assert re.fullmatch(r"[A-Za-z0-9_-]+", conv_id)
    assert conv_id.startswith("telegram_")


def test_telegram_session_store_persists_current_and_new_session():
    tmp_dir = _workspace_tmp_dir()
    try:
        store = TelegramSessionStore(tmp_dir / "sessions.json")

        first = store.get_current(12345)
        assert first == store.get_current(12345)

        second = store.start_new(12345)
        assert second != first
        assert store.get_current(12345) == second

        reloaded = TelegramSessionStore(tmp_dir / "sessions.json")
        assert reloaded.get_current(12345) == second

        reloaded.set_current(12345, first)
        assert reloaded.get_current(12345) == first
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_telegram_session_store_persists_model_selection():
    tmp_dir = _workspace_tmp_dir()
    try:
        store = TelegramSessionStore(tmp_dir / "sessions.json")

        selection = store.set_model_selection(
            "conv-alpha",
            provider="openai",
            model_name="gpt-5.6-luna",
        )

        assert selection == {"provider": "openai", "model_name": "gpt-5.6-luna"}
        assert store.get_model_selection("conv-alpha") == selection

        reloaded = TelegramSessionStore(tmp_dir / "sessions.json")
        assert reloaded.get_model_selection("conv-alpha") == selection
        assert reloaded.clear_model_selection("conv-alpha") is True
        assert reloaded.get_model_selection("conv-alpha") is None
        assert reloaded.clear_model_selection("conv-alpha") is False
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_telegram_session_store_persists_effort_selection():
    tmp_dir = _workspace_tmp_dir()
    try:
        store = TelegramSessionStore(tmp_dir / "sessions.json")

        assert store.set_effort_selection("conv-alpha", "high") == "high"
        assert store.get_effort_selection("conv-alpha") == "high"

        reloaded = TelegramSessionStore(tmp_dir / "sessions.json")
        assert reloaded.get_effort_selection("conv-alpha") == "high"
        assert reloaded.clear_effort_selection("conv-alpha") is True
        assert reloaded.get_effort_selection("conv-alpha") == ""
        assert reloaded.clear_effort_selection("conv-alpha") is False
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_telegram_authorization_parses_and_matches_user_or_chat_ids():
    authorization = TelegramAuthorization(
        allowed_user_ids=_parse_id_set("101, 202", setting_name="TEST_USER_IDS"),
        allowed_chat_ids=_parse_id_set("-100303", setting_name="TEST_CHAT_IDS"),
    )
    user_allowed = SimpleNamespace(
        effective_user=SimpleNamespace(id=202),
        effective_chat=SimpleNamespace(id=999),
    )
    chat_allowed = SimpleNamespace(
        effective_user=SimpleNamespace(id=404),
        effective_chat=SimpleNamespace(id=-100303),
    )
    rejected = SimpleNamespace(
        effective_user=SimpleNamespace(id=404),
        effective_chat=SimpleNamespace(id=505),
    )

    assert authorization.is_authorized(user_allowed) is True
    assert authorization.is_authorized(chat_allowed) is True
    assert authorization.is_authorized(rejected) is False


def test_telegram_authorization_rejects_invalid_config_ids():
    with pytest.raises(RuntimeError, match="non-integer"):
        _parse_id_set("123, abc", setting_name="TEST_USER_IDS")


def test_telegram_bot_requires_allowlist_by_default(monkeypatch):
    monkeypatch.setattr(telegram_bridge.settings, "telegram_allowed_user_ids", "")
    monkeypatch.setattr(telegram_bridge.settings, "telegram_allowed_chat_ids", "")
    monkeypatch.setattr(telegram_bridge.settings, "telegram_allow_all", False)
    monkeypatch.setattr(telegram_bridge, "load_agent_settings", lambda _settings: AgentSettings())

    with pytest.raises(RuntimeError, match="TELEGRAM_ALLOWED_USER_IDS"):
        telegram_bridge.build_application("123:abc")


def test_ensure_authorized_sends_rejection_for_unknown_chat():
    calls = []

    class Bot:
        async def send_message(self, **kwargs):
            calls.append(kwargs)

    update = SimpleNamespace(
        effective_user=SimpleNamespace(id=111),
        effective_chat=SimpleNamespace(id=222),
    )
    context = SimpleNamespace(
        application=SimpleNamespace(
            bot_data={
                TELEGRAM_AUTH_CONFIG_KEY: TelegramAuthorization(
                    allowed_user_ids=frozenset({999}),
                    allowed_chat_ids=frozenset(),
                )
            }
        ),
        bot=Bot(),
    )

    assert asyncio.run(_ensure_authorized(update, context)) is False
    assert calls == [
        {
            "chat_id": 222,
            "text": "This Telegram chat is not authorized for this agent.",
        }
    ]


def test_split_telegram_message_respects_safe_chunk_size():
    chunks = split_telegram_message("a" * 9000, max_length=3800)

    assert len(chunks) == 3
    assert all(0 < len(chunk) <= 3800 for chunk in chunks)
    assert "".join(chunks) == "a" * 9000


def test_simplify_telegram_text_removes_markdown_formatting():
    text = simplify_telegram_text(
        """
        ## Summary

        **Status:** Done
        - See [report](C:/tmp/report.md)
        > _Note_: ready

        ```python
        print("ok")
        ```
        """
    )

    assert text == "\n".join(
        [
            "Summary",
            "",
            "Status: Done",
            "- See report",
            "Note: ready",
            "",
            "print(\"ok\")",
        ]
    )
    assert "**" not in text
    assert "```" not in text
    assert "](" not in text


def test_telegram_agent_bridge_returns_simplified_reply_but_keeps_attachment_detection(monkeypatch):
    monkeypatch.setattr(attachments_module, "_is_read_allowed_by_policy", lambda _path: True)
    tmp_dir = _workspace_tmp_dir()
    try:
        output_path = tmp_dir / "report.md"
        output_path.write_text("result", encoding="utf-8")

        async def fake_runner(**_kwargs):
            yield {
                "event": "token",
                "data": {"content": f"## Done\n\nSaved **report** at `{output_path}`"},
            }
            yield {"event": "done", "data": {"summary": "Done", "status": "complete"}}

        bridge = TelegramAgentBridge(
            session_store=TelegramSessionStore(tmp_dir / "sessions.json"),
            settings_factory=lambda: object(),
            runner=fake_runner,
            initialize_conversation=lambda _conv_id, _title: None,
        )

        result = asyncio.run(bridge.run_chat_message(chat_id=12345, text="Create report"))

        assert result.reply == f"Done\n\nSaved report at {output_path}"
        assert result.attachments[0]["name"] == "report.md"
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_telegram_agent_bridge_reuses_chat_session(monkeypatch):
    monkeypatch.setattr(attachments_module, "_is_read_allowed_by_policy", lambda _path: True)
    tmp_dir = _workspace_tmp_dir()
    try:
        calls = []
        output_path = tmp_dir / "output.txt"
        output_path.write_text("result", encoding="utf-8")

        async def fake_runner(**kwargs):
            calls.append(kwargs)
            yield {"event": "token", "data": {"content": "Reply"}}
            yield {
                "event": "done",
                "data": {
                    "summary": "Reply",
                    "status": "complete",
                    "attachments": collect_response_attachments(content=f"File: {output_path}"),
                },
            }

        bridge = TelegramAgentBridge(
            session_store=TelegramSessionStore(tmp_dir / "sessions.json"),
            settings_factory=lambda: object(),
            runner=fake_runner,
            initialize_conversation=lambda _conv_id, _title: None,
        )

        first = asyncio.run(bridge.run_chat_message(chat_id=12345, text="Hello"))
        second = asyncio.run(bridge.run_chat_message(chat_id=12345, text="Continue"))

        assert first.reply == "Reply"
        assert first.attachments[0]["name"] == "output.txt"
        assert second.reply == "Reply"
        assert first.conversation_id == second.conversation_id
        assert [call["conversation_id"] for call in calls] == [first.conversation_id, first.conversation_id]
        assert [call["message"] for call in calls] == ["Hello", "Continue"]
        assert calls[0]["execution_source"] == "telegram"
        assert calls[0]["control_session_id"] == "telegram"
        assert calls[0]["principal_id"] == "telegram:12345:unknown"
        assert calls[0]["permission_profile_id"] == "telegram:12345:restricted"
        assert calls[0]["interactive"] is False
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_telegram_agent_bridge_passes_input_attachments_to_runner():
    tmp_dir = _workspace_tmp_dir()
    try:
        calls = []
        attachment = {
            "id": "upload-1",
            "name": "photo.jpg",
            "path": str(tmp_dir / "photo.jpg"),
            "mime_type": "image/jpeg",
            "size": 12,
        }

        async def fake_runner(**kwargs):
            calls.append(kwargs)
            yield {"event": "token", "data": {"content": "Reply"}}
            yield {"event": "done", "data": {"summary": "Reply", "status": "complete"}}

        bridge = TelegramAgentBridge(
            session_store=TelegramSessionStore(tmp_dir / "sessions.json"),
            settings_factory=lambda: object(),
            runner=fake_runner,
            initialize_conversation=lambda _conv_id, _title: None,
        )

        result = asyncio.run(
            bridge.run_chat_message(
                chat_id=12345,
                text="Please inspect this image",
                attachments=[attachment],
            )
        )

        assert result.reply == "Reply"
        assert calls[0]["attachments"] == [attachment]
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_telegram_bridge_sets_model_for_chat_runtime():
    tmp_dir = _workspace_tmp_dir()
    try:
        calls = []

        async def fake_runner(**kwargs):
            calls.append(kwargs)
            yield {"event": "token", "data": {"content": "Reply"}}
            yield {"event": "done", "data": {"summary": "Reply", "status": "complete"}}

        store = TelegramSessionStore(tmp_dir / "sessions.json")
        base_settings = SimpleNamespace(
            model_provider="openai",
            model_name="gpt-5.6-luna",
            reasoning_effort="medium",
            llm=SimpleNamespace(
                provider="openai",
                model_name="gpt-5.6-luna",
                reasoning_effort="medium",
            ),
            browser=SimpleNamespace(allowed_domains=["localhost"]),
        )
        bridge = TelegramAgentBridge(
            session_store=store,
            settings_factory=lambda: base_settings,
            runner=fake_runner,
            initialize_conversation=lambda _conv_id, _title: None,
        )

        model, error = bridge.set_model_selection(12345, "gemini-pro-latest")
        result = asyncio.run(bridge.run_chat_message(chat_id=12345, text="Hello"))

        assert error == ""
        assert model is not None
        assert model.provider == "gemini"
        assert model.model_name == "gemini-pro-latest"
        assert result.reply == "Reply"
        runtime_settings = calls[0]["settings"]
        assert runtime_settings.model_provider == "gemini"
        assert runtime_settings.model_name == "gemini-pro-latest"
        assert runtime_settings.llm.provider == "gemini"
        assert runtime_settings.llm.model_name == "gemini-pro-latest"
        assert runtime_settings.browser is not base_settings.browser
        assert base_settings.model_name == "gpt-5.6-luna"
        assert base_settings.llm.model_name == "gpt-5.6-luna"
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_telegram_bridge_lists_models_and_selects_by_number_or_name():
    tmp_dir = _workspace_tmp_dir()
    try:
        store = TelegramSessionStore(tmp_dir / "sessions.json")
        bridge = TelegramAgentBridge(
            session_store=store,
            settings_factory=lambda: SimpleNamespace(
                model_provider="openai",
                model_name=OPENAI_CHAT_MODELS[0],
                reasoning_effort="medium",
            ),
            runner=lambda **_kwargs: None,
            initialize_conversation=lambda _conv_id, _title: None,
        )

        options = bridge.list_model_options(12345)
        first_three = [
            (option.index, option.provider, option.model_name, option.is_current)
            for option in options[:3]
        ]
        assert first_three == [
            (1, "openai", OPENAI_CHAT_MODELS[0], True),
            (2, "openai", OPENAI_CHAT_MODELS[1], False),
            (3, "openai", OPENAI_CHAT_MODELS[2], False),
        ]

        gemini_option = next(option for option in options if option.provider == "gemini")
        selected, error = bridge.set_model_selection(12345, str(gemini_option.index))
        assert error == ""
        assert selected is not None
        assert selected.model_name == GEMINI_CHAT_MODELS[0]

        selected, error = bridge.set_model_selection(12345, f"gemini:{GEMINI_CHAT_MODELS[1]}")
        assert error == ""
        assert selected is not None
        assert selected.provider == "gemini"
        assert selected.model_name == GEMINI_CHAT_MODELS[1]

        current = bridge.current_model_summary(12345)
        assert current.is_override is True
        assert current.model_name == GEMINI_CHAT_MODELS[1]

        default = bridge.clear_model_selection(12345)
        assert default.is_override is False
        assert default.provider == "openai"
        assert default.model_name == OPENAI_CHAT_MODELS[0]
        assert store.get_model_selection(store.get_current(12345)) is None
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_telegram_bridge_sets_and_clears_reasoning_effort():
    tmp_dir = _workspace_tmp_dir()
    try:
        calls = []
        base_settings = SimpleNamespace(
            model_provider="openai",
            model_name=OPENAI_CHAT_MODELS[0],
            reasoning_effort="medium",
            llm=SimpleNamespace(
                provider="openai",
                model_name=OPENAI_CHAT_MODELS[0],
                reasoning_effort="medium",
            ),
        )

        async def fake_runner(**kwargs):
            calls.append(kwargs)
            yield {"event": "token", "data": {"content": "Reply"}}
            yield {"event": "done", "data": {"summary": "Reply", "status": "complete"}}

        store = TelegramSessionStore(tmp_dir / "sessions.json")
        bridge = TelegramAgentBridge(
            session_store=store,
            settings_factory=lambda: base_settings,
            runner=fake_runner,
            initialize_conversation=lambda _conv_id, _title: None,
        )

        options = bridge.list_effort_options(12345)
        assert [(option.index, option.effort, option.is_current) for option in options[:4]] == [
            (1, "none", False),
            (2, "low", False),
            (3, "medium", True),
            (4, "high", False),
        ]

        selected, error = bridge.set_effort_selection(12345, "high")
        assert error == ""
        assert selected is not None
        assert selected.effort == "high"
        assert selected.is_override is True

        result = asyncio.run(bridge.run_chat_message(chat_id=12345, text="Hello"))
        assert result.reply == "Reply"
        runtime_settings = calls[0]["settings"]
        assert runtime_settings.reasoning_effort == "high"
        assert runtime_settings.llm.reasoning_effort == "high"
        assert base_settings.reasoning_effort == "medium"

        cleared = bridge.clear_effort_selection(12345)
        assert cleared.effort == "medium"
        assert cleared.is_override is False
        assert store.get_effort_selection(store.get_current(12345)) == ""
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_telegram_bridge_lists_and_resumes_by_chat_name():
    tmp_dir = _workspace_tmp_dir()
    try:
        conversations = [
            {"id": "conv-beta", "title": "Beta project"},
            {"id": "conv-alpha", "title": "Alpha planning"},
        ]
        by_id = {conversation["id"]: conversation for conversation in conversations}
        store = TelegramSessionStore(tmp_dir / "sessions.json")
        store.set_current(12345, "conv-alpha")
        bridge = TelegramAgentBridge(
            session_store=store,
            settings_factory=lambda: object(),
            runner=lambda **_kwargs: None,
            initialize_conversation=lambda _conv_id, _title: None,
            get_conversation=lambda conv_id: by_id.get(conv_id),
            list_conversations=lambda: conversations,
        )

        options = bridge.list_resume_options(12345)
        assert [(option.index, option.title, option.is_current) for option in options] == [
            (1, "Beta project", False),
            (2, "Alpha planning", True),
        ]

        resumed, error = bridge.resume_session(12345, "Beta project")
        assert error == ""
        assert resumed is not None
        assert resumed.title == "Beta project"
        assert store.get_current(12345) == "conv-beta"

        resumed, error = bridge.resume_session(12345, "2")
        assert error == ""
        assert resumed is not None
        assert resumed.title == "Alpha planning"
        assert store.get_current(12345) == "conv-alpha"
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_telegram_bridge_renames_current_session():
    tmp_dir = _workspace_tmp_dir()
    try:
        conversations = {}
        store = TelegramSessionStore(tmp_dir / "sessions.json")

        def initialize(conversation_id, title):
            conversations.setdefault(conversation_id, {"id": conversation_id, "title": title})

        bridge = TelegramAgentBridge(
            session_store=store,
            settings_factory=lambda: object(),
            runner=lambda **_kwargs: None,
            initialize_conversation=initialize,
            get_conversation=lambda conv_id: conversations.get(conv_id),
        )

        calls = []
        original_get_db = telegram_agent_bridge.get_db
        telegram_agent_bridge.get_db = lambda: SimpleNamespace(
            update_conversation=lambda conv_id, **fields: calls.append((conv_id, fields))
        )
        try:
            renamed, error = bridge.rename_current_session(12345, "  Project Alpha  ")
        finally:
            telegram_agent_bridge.get_db = original_get_db

        assert error == ""
        assert renamed is not None
        assert renamed.title == "Project Alpha"
        assert calls == [(store.get_current(12345), {"title": "Project Alpha"})]
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_format_resume_options_uses_chat_names_only():
    class Option:
        def __init__(self, index, title, is_current=False):
            self.index = index
            self.title = title
            self.is_current = is_current

    text = _format_resume_options(
        [
            Option(1, "Beta project"),
            Option(2, "Alpha planning", is_current=True),
        ]
    )

    assert "Beta project" in text
    assert "Alpha planning (current)" in text
    assert "conv-" not in text


def test_format_model_options_uses_model_names_only():
    current = TelegramModelSummary(
        provider="openai",
        model_name="gpt-5.6-luna",
        is_current=True,
        is_override=True,
    )
    text = _format_model_options(
        [
            TelegramModelSummary(
                index=1,
                provider="openai",
                model_name="gpt-5.6-luna",
                is_current=True,
            ),
            TelegramModelSummary(index=2, provider="gemini", model_name="gemini-3.1-pro-preview"),
        ],
        current,
    )

    assert "Current model: OpenAI - gpt-5.6-luna" in text
    assert "1. OpenAI - gpt-5.6-luna (current)" in text
    assert "2. Google - gemini-3.1-pro-preview" in text
    assert "conv-" not in text
    assert "session" not in text.casefold()


def test_format_effort_options_uses_effort_names_only():
    current = TelegramEffortSummary(
        effort="high",
        is_current=True,
        is_override=True,
    )
    text = _format_effort_options(
        [
            TelegramEffortSummary(index=1, effort="medium"),
            TelegramEffortSummary(index=2, effort="high", is_current=True),
        ],
        current,
    )

    assert "Current effort: High" in text
    assert "2. High (current)" in text
    assert "desktop app default" not in text.casefold()


def test_register_bot_commands_sets_expected_shortcuts():
    calls = []

    async def fake_set_my_commands(commands):
        calls.append(commands)

    bot = SimpleNamespace(set_my_commands=fake_set_my_commands)
    asyncio.run(register_bot_commands(bot))

    assert calls == [COMMANDS]


def test_help_message_lists_all_registered_commands():
    text = _help_message()

    for command in COMMANDS:
        assert f"/{command.command}" in text


def test_telegram_permission_notice_says_the_action_was_not_run():
    text = _permission_notice({
        "event": "approval_required",
        "data": {
            "ticket_id": "ticket-1",
            "action": "Delete file",
            "reason": "High-risk action",
        },
    })

    assert text.startswith("Not run: this action needs approval.")
    assert "Action: Delete file\nReason: High-risk action" in text
    assert "desktop app" in text

    grant = _permission_notice({
        "event": "access_grant_required",
        "data": {"ticket_id": "grant-1", "target_type": "path", "target_identifier": "C:/Work"},
    })
    assert grant.startswith("Not run:") and "Target: path C:/Work" in grant and "desktop app" in grant


def test_telegram_permission_callback_resumes_approval(monkeypatch):
    calls = []

    class Query:
        data = f"{TELEGRAM_PERMISSION_CALLBACK_PREFIX}:approve:ticket-1"

        async def answer(self, text):
            calls.append(("answer", text))

        async def edit_message_text(self, text):
            calls.append(("edit", text))

    monkeypatch.setattr(telegram_bridge, "_telegram_ticket_error", lambda *_args, **_kwargs: "")
    monkeypatch.setattr(
        telegram_bridge,
        "approve_ticket",
        lambda ticket_id, resolved_by: SimpleNamespace(id=ticket_id, resolved_by=resolved_by),
    )
    monkeypatch.setattr(
        telegram_bridge,
        "signal_approval_resume",
        lambda ticket_id, decision: calls.append(("signal", ticket_id, decision)),
    )

    update = SimpleNamespace(
        callback_query=Query(),
        effective_chat=SimpleNamespace(id=222),
        effective_user=SimpleNamespace(id=111),
    )
    context = SimpleNamespace(
        application=SimpleNamespace(
            bot_data={
                TELEGRAM_AUTH_CONFIG_KEY: TelegramAuthorization(
                    allowed_user_ids=frozenset({111}),
                    allowed_chat_ids=frozenset(),
                )
            }
        ),
        bot=SimpleNamespace(send_message=lambda **_kwargs: None),
    )

    asyncio.run(permission_callback(update, context))

    assert ("signal", "ticket-1", "approved") in calls
    assert ("answer", "Approved.") in calls
    assert any(call[0] == "edit" and "Approved ticket ticket-1" in call[1] for call in calls)


def test_telegram_permission_callback_resumes_access_grant(monkeypatch):
    calls = []

    class Query:
        data = f"{TELEGRAM_PERMISSION_CALLBACK_PREFIX}:grant_session:grant-1"

        async def answer(self, text):
            calls.append(("answer", text))

        async def edit_message_text(self, text):
            calls.append(("edit", text))

    monkeypatch.setattr(telegram_bridge, "_telegram_ticket_error", lambda *_args, **_kwargs: "")
    monkeypatch.setattr(
        telegram_bridge,
        "resolve_grant",
        lambda ticket_id, decision: SimpleNamespace(id=ticket_id, decision=decision),
    )
    monkeypatch.setattr(
        telegram_bridge,
        "signal_grant_resume",
        lambda ticket_id, decision: calls.append(("signal", ticket_id, decision)),
    )

    update = SimpleNamespace(
        callback_query=Query(),
        effective_chat=SimpleNamespace(id=222),
        effective_user=SimpleNamespace(id=111),
    )
    context = SimpleNamespace(
        application=SimpleNamespace(
            bot_data={
                TELEGRAM_AUTH_CONFIG_KEY: TelegramAuthorization(
                    allowed_user_ids=frozenset({111}),
                    allowed_chat_ids=frozenset(),
                )
            }
        ),
        bot=SimpleNamespace(send_message=lambda **_kwargs: None),
    )

    asyncio.run(permission_callback(update, context))

    assert ("signal", "grant-1", "session") in calls
    assert ("answer", "Granted session") in calls
    assert any(call[0] == "edit" and "Granted session for ticket grant-1" in call[1] for call in calls)



def test_telegram_permission_callback_refuses_desktop_ticket(monkeypatch):
    from app.agent.approval_broker import create_ticket, get_ticket, TicketStatus

    ticket = create_ticket(
        tool_name="fs_write",
        action_type="mutate",
        execution_source="desktop",
        control_session_id="desktop-session",
        payload={"args": {"path": "x"}},
    )
    calls = []

    class Query:
        data = f"{TELEGRAM_PERMISSION_CALLBACK_PREFIX}:approve:{ticket.id}"

        async def answer(self, text):
            calls.append(("answer", text))

        async def edit_message_text(self, text):
            calls.append(("edit", text))

    update = SimpleNamespace(
        callback_query=Query(),
        effective_chat=SimpleNamespace(id=222),
        effective_user=SimpleNamespace(id=111),
    )
    context = SimpleNamespace(
        application=SimpleNamespace(
            bot_data={
                TELEGRAM_AUTH_CONFIG_KEY: TelegramAuthorization(
                    allowed_user_ids=frozenset({111}),
                    allowed_chat_ids=frozenset(),
                )
            }
        ),
        bot=SimpleNamespace(send_message=lambda **_kwargs: None),
    )

    asyncio.run(permission_callback(update, context))

    assert ("answer", "Not allowed.") in calls
    assert get_ticket(ticket.id).status == TicketStatus.PENDING


def test_collect_response_attachments_from_tool_output(monkeypatch):
    monkeypatch.setattr(attachments_module, "_is_read_allowed_by_policy", lambda _path: True)
    tmp_dir = _workspace_tmp_dir()
    try:
        image_path = tmp_dir / "result image.png"
        doc_path = tmp_dir / "report.pdf"
        exe_path = tmp_dir / "cmd.exe"
        image_path.write_bytes(b"png")
        doc_path.write_bytes(b"pdf")
        exe_path.write_bytes(b"exe")

        attachments = collect_response_attachments(
            content=f"Saved report at {doc_path}",
            tool_calls=[
                {
                    "output": json.dumps(
                        {
                            "status": "ok",
                            "screenshot_path": str(image_path),
                            "path": str(doc_path),
                            "process": {"exe": str(exe_path), "name": "cmd.exe"},
                        }
                    )
                }
            ],
        )

        assert [attachment["name"] for attachment in attachments] == ["report.pdf", "result image.png"]
        assert attachments[0]["mime_type"] == "application/pdf"
        assert attachments[1]["mime_type"] == "image/png"
        assert resolve_attachment_path(attachments[0]["id"]) == doc_path.resolve(strict=False)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_send_response_attachments_falls_back_to_document_for_invalid_photo_dimensions():
    tmp_dir = _workspace_tmp_dir()
    try:
        image_path = tmp_dir / "wide.png"
        image_path.write_bytes(b"png")

        class Bot:
            def __init__(self):
                self.calls = []

            async def send_photo(self, **kwargs):
                self.calls.append(("photo", kwargs["chat_id"], kwargs["caption"]))
                raise BadRequest("Photo_invalid_dimensions")

            async def send_document(self, **kwargs):
                self.calls.append(("document", kwargs["chat_id"], kwargs["filename"], kwargs["caption"]))

            async def send_message(self, **kwargs):
                self.calls.append(("message", kwargs["chat_id"], kwargs["text"]))

        bot = Bot()
        asyncio.run(send_response_attachments(
            bot,
            12345,
            [{"path": str(image_path), "mime_type": "image/png", "size": image_path.stat().st_size}],
        ))

        assert bot.calls == [
            ("photo", 12345, "wide.png"),
            ("document", 12345, "wide.png", "wide.png"),
        ]
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_prepare_telegram_message_input_downloads_photo_and_document(monkeypatch):
    tmp_dir = _workspace_tmp_dir()
    try:
        class TelegramFile:
            def __init__(self, data: bytes):
                self.data = data

            async def download_to_drive(self, custom_path: str):
                Path(custom_path).write_bytes(self.data)

        class Bot:
            async def get_file(self, file_id: str):
                return TelegramFile({"photo-large": b"jpg", "doc-1": b"pdf"}[file_id])

        monkeypatch.setattr(telegram_bridge, "runtime_path", lambda *parts: tmp_dir.joinpath(*parts))
        def fake_register(attachment_id, path, **kwargs):
            return SimpleNamespace(
                id=attachment_id,
                path=str(path),
                name=Path(path).name,
                mime_type=kwargs.get("mime_type") or "application/octet-stream",
                size=Path(path).stat().st_size,
                width=kwargs.get("width"),
                height=kwargs.get("height"),
                control_session_id=kwargs.get("control_session_id", ""),
                principal_id=kwargs.get("principal_id", ""),
                conversation_id=kwargs.get("conversation_id", ""),
                kind="",
                created_at=0.0,
                expires_at=9999999999.0,
            )

        monkeypatch.setattr(telegram_bridge, "register_attachment_path", fake_register)

        message = SimpleNamespace(
            text="",
            caption="Please inspect these",
            photo=[
                SimpleNamespace(file_id="photo-small", file_unique_id="small", file_size=1, width=10, height=10),
                SimpleNamespace(file_id="photo-large", file_unique_id="large", file_size=3, width=100, height=100),
            ],
            document=SimpleNamespace(
                file_id="doc-1",
                file_name="report.pdf",
                mime_type="application/pdf",
                file_size=3,
            ),
            voice=None,
            audio=None,
        )
        context = SimpleNamespace(bot=Bot())
        update = SimpleNamespace(effective_message=message)

        prepared = asyncio.run(
            prepare_telegram_message_input(update, context, conversation_id="telegram_test")
        )

        assert prepared.text.startswith("Please inspect these")
        assert "Uploaded file(s):" in prepared.text
        assert "attachment://" in prepared.text
        assert str(tmp_dir) not in prepared.text
        assert [attachment["mime_type"] for attachment in prepared.attachments] == [
            "image/jpeg",
            "application/pdf",
        ]
        assert all(Path(attachment["path"]).is_file() for attachment in prepared.attachments)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_telegram_file_download_timeout_returns_clear_error(monkeypatch):
    tmp_dir = _workspace_tmp_dir()
    try:
        class Bot:
            async def get_file(self, _file_id: str):
                await asyncio.sleep(0.05)

        monkeypatch.setattr(telegram_bridge, "TELEGRAM_FILE_DOWNLOAD_TIMEOUT_SECONDS", 0.01)

        with pytest.raises(TimeoutError, match="download timed out"):
            asyncio.run(_download_telegram_file(Bot(), "file-1", tmp_dir / "file.txt"))
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_prepare_telegram_message_input_transcribes_voice(monkeypatch):
    tmp_dir = _workspace_tmp_dir()
    try:
        class TelegramFile:
            async def download_to_drive(self, custom_path: str):
                Path(custom_path).write_bytes(b"voice")

        class Bot:
            async def get_file(self, _file_id: str):
                return TelegramFile()

        async def fake_transcribe(path):
            assert Path(path).read_bytes() == b"voice"
            return "hello from voice"

        monkeypatch.setattr(telegram_bridge, "runtime_path", lambda *parts: tmp_dir.joinpath(*parts))
        monkeypatch.setattr(telegram_bridge, "transcribe_audio_file", fake_transcribe)

        message = SimpleNamespace(
            text="",
            caption="",
            photo=[],
            document=None,
            voice=SimpleNamespace(
                file_id="voice-1",
                file_unique_id="voice-unique",
                mime_type="audio/ogg",
                file_size=5,
            ),
            audio=None,
        )
        context = SimpleNamespace(bot=Bot())
        update = SimpleNamespace(effective_message=message)

        prepared = asyncio.run(
            prepare_telegram_message_input(update, context, conversation_id="telegram_test")
        )

        assert prepared.text == "Voice transcript:\nhello from voice"
        assert prepared.attachments == ()
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_telegram_voice_without_api_key_returns_clear_message(monkeypatch):
    tmp_dir = _workspace_tmp_dir()
    try:
        calls = []

        class Bot:
            async def send_chat_action(self, **kwargs):
                calls.append(("action", kwargs))

            async def send_message(self, **kwargs):
                calls.append(("message", kwargs))

        async def fake_prepare(*_args, **_kwargs):
            raise SpeechToTextNotConfigured(VOICE_INPUT_NOT_CONFIGURED_MESSAGE)

        bridge = TelegramAgentBridge(
            session_store=TelegramSessionStore(tmp_dir / "sessions.json"),
            runner=lambda **_kwargs: None,
            initialize_conversation=lambda _conv_id, _title: None,
        )
        context = SimpleNamespace(
            bot=Bot(),
            application=SimpleNamespace(bot_data={"agent_bridge": bridge}),
        )
        update = SimpleNamespace(
            effective_chat=SimpleNamespace(id=12345),
            effective_message=SimpleNamespace(message_thread_id=None),
            effective_user=SimpleNamespace(full_name="Kai", username="kai", id=99),
        )

        monkeypatch.setattr(telegram_bridge, "prepare_telegram_message_input", fake_prepare)

        asyncio.run(_handle_authorized_message(update, context))

        assert ("message", {"chat_id": 12345, "text": VOICE_INPUT_NOT_CONFIGURED_MESSAGE}) in calls
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_telegram_handler_sends_failure_when_agent_run_raises(monkeypatch):
    tmp_dir = _workspace_tmp_dir()
    try:
        calls = []

        class Bot:
            async def send_chat_action(self, **kwargs):
                calls.append(("action", kwargs))

            async def send_message(self, **kwargs):
                calls.append(("message", kwargs))

        class FailingBridge(TelegramAgentBridge):
            async def run_chat_message(self, **_kwargs):
                raise RuntimeError("runner exploded")

        async def fake_prepare(*_args, **_kwargs):
            return telegram_bridge.TelegramPreparedInput(text="hello")

        bridge = FailingBridge(
            session_store=TelegramSessionStore(tmp_dir / "sessions.json"),
            runner=lambda **_kwargs: None,
            initialize_conversation=lambda _conv_id, _title: None,
        )
        context = SimpleNamespace(
            bot=Bot(),
            application=SimpleNamespace(bot_data={"agent_bridge": bridge}),
        )
        update = SimpleNamespace(
            effective_chat=SimpleNamespace(id=12345),
            effective_message=SimpleNamespace(message_thread_id=None),
            effective_user=SimpleNamespace(full_name="Kai", username="kai", id=99),
        )

        monkeypatch.setattr(telegram_bridge, "prepare_telegram_message_input", fake_prepare)

        asyncio.run(_handle_authorized_message(update, context))

        assert (
            "message",
            {
                "chat_id": 12345,
                "text": "Telegram request failed before I could produce a response: runner exploded",
            },
        ) in calls
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_telegram_handler_reports_delivery_failure(monkeypatch):
    tmp_dir = _workspace_tmp_dir()
    try:
        calls = []

        class Bot:
            def __init__(self):
                self.response_messages = 0

            async def send_chat_action(self, **kwargs):
                calls.append(("action", kwargs))

            async def send_message(self, **kwargs):
                calls.append(("message", kwargs))
                if kwargs["text"] == "Reply":
                    self.response_messages += 1
                    raise RuntimeError("telegram send failed")

        class SuccessfulBridge(TelegramAgentBridge):
            async def run_chat_message(self, **_kwargs):
                return TelegramTurnResult(conversation_id="telegram_test", reply="Reply")

        async def fake_prepare(*_args, **_kwargs):
            return telegram_bridge.TelegramPreparedInput(text="hello")

        bridge = SuccessfulBridge(
            session_store=TelegramSessionStore(tmp_dir / "sessions.json"),
            runner=lambda **_kwargs: None,
            initialize_conversation=lambda _conv_id, _title: None,
        )
        context = SimpleNamespace(
            bot=Bot(),
            application=SimpleNamespace(bot_data={"agent_bridge": bridge}),
        )
        update = SimpleNamespace(
            effective_chat=SimpleNamespace(id=12345),
            effective_message=SimpleNamespace(message_thread_id=None),
            effective_user=SimpleNamespace(full_name="Kai", username="kai", id=99),
        )

        monkeypatch.setattr(telegram_bridge, "prepare_telegram_message_input", fake_prepare)

        asyncio.run(_handle_authorized_message(update, context))

        assert (
            "message",
            {
                "chat_id": 12345,
                "text": "The agent finished, but Telegram delivery failed: telegram send failed",
            },
        ) in calls
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)



def test_telegram_agent_bridge_rate_limits_per_user():
    tmp_dir = _workspace_tmp_dir()
    try:
        calls = []

        async def fake_runner(**kwargs):
            calls.append(kwargs)
            yield {"event": "done", "data": {"summary": "Reply", "status": "complete"}}

        bridge = TelegramAgentBridge(
            session_store=TelegramSessionStore(tmp_dir / "sessions.json"),
            settings_factory=lambda: object(),
            runner=fake_runner,
            initialize_conversation=lambda _conv_id, _title: None,
        )
        bridge._user_rate_limit = 1
        bridge._chat_rate_limit = 10
        bridge._rate_limit_window_seconds = 60

        first = asyncio.run(bridge.run_chat_message(chat_id=12345, sender_name="kai", text="one"))
        second = asyncio.run(bridge.run_chat_message(chat_id=12345, sender_name="kai", text="two"))

        assert first.status == "complete"
        assert second.status == "blocked"
        assert second.reason_code == "telegram_user_rate_limited"
        assert len(calls) == 1
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def _offline_application(tmp_dir, monkeypatch, runner):
    """The real application with a fake Telegram server; returns it and what the bot sent."""
    import time

    from telegram import Update
    from telegram.ext import ApplicationBuilder
    from telegram.request import BaseRequest

    sent = []

    class Offline(BaseRequest):
        read_timeout = 1

        async def initialize(self):
            pass

        async def shutdown(self):
            pass

        async def do_request(self, url, method, request_data=None, **_kwargs):
            name = url.rsplit("/", 1)[1]
            parameters = request_data.parameters if request_data else {}
            result = True
            if name == "getMe":
                result = {"id": 1, "is_bot": True, "first_name": "b", "username": "b"}
            elif name.startswith("send"):
                sent.append((name, parameters))
                if name != "sendChatAction":
                    result = {"message_id": 1, "date": 1, "chat": {"id": 1, "type": "private"}}
            return 200, json.dumps({"ok": True, "result": result}).encode()

    monkeypatch.setattr(
        telegram_bridge, "ApplicationBuilder",
        lambda: ApplicationBuilder().request(Offline()).get_updates_request(Offline()),
    )
    monkeypatch.setattr(
        telegram_bridge, "telegram_authorization_from_settings",
        lambda: TelegramAuthorization(frozenset({111, 222}), frozenset()),
    )
    application = telegram_bridge.build_application("123:abc")
    application.bot_data["agent_bridge"] = TelegramAgentBridge(
        session_store=TelegramSessionStore(tmp_dir / "sessions.json"),
        settings_factory=lambda: SimpleNamespace(
            model_provider="openai", model_name=OPENAI_CHAT_MODELS[0], reasoning_effort="medium",
        ),
        runner=runner,
        initialize_conversation=lambda _conv_id, _title: None,
    )

    async def receive(user_id, text, **extra):
        message = {
            "message_id": 1, "date": int(time.time()), "text": text,
            "chat": {"id": user_id, "type": "private", "first_name": "u"},
            "from": {"id": user_id, "is_bot": False, "first_name": "u"},
            **extra,
        }
        if text.startswith("/"):
            message["entities"] = [{"type": "bot_command", "offset": 0, "length": len(text.split()[0])}]
        await application.update_queue.put(Update.de_json({"update_id": 1, "message": message}, application.bot))

    def texts(chat_id):
        return [item["text"] for name, item in sent if name == "sendMessage" and item["chat_id"] == chat_id]

    return application, receive, sent, texts


async def _until(condition):
    async with asyncio.timeout(10):
        while not condition():
            await asyncio.sleep(0.01)


def test_a_long_request_holds_up_only_its_own_chat(monkeypatch):
    tmp_dir = _workspace_tmp_dir()
    turns = []

    async def scenario():
        release = asyncio.Event()

        async def runner(**kwargs):
            turns.append((kwargs["message"], kwargs["conversation_id"]))
            if kwargs["message"] == "long job":
                await release.wait()
            yield {"event": "done", "data": {"summary": f"done {kwargs['message']}"}}

        application, receive, _sent, texts = _offline_application(tmp_dir, monkeypatch, runner)
        async with application:
            await application.start()
            try:
                await receive(111, "long job")
                await receive(111, "second message")
                await receive(111, "/compact")
                await receive(111, "/status")
                await receive(222, "quick job")
                busy = telegram_bridge.CHAT_BUSY_MESSAGE
                await _until(lambda: texts(111).count(busy) == 2 and len(texts(111)) == 3 and texts(222))
                assert texts(222) == ["done quick job"]
                assert "done long job" not in texts(111)

                # Photos of one album take turns instead of being refused.
                await receive(111, "album photo", media_group_id="album")
                # /new must not move the running request, and applies to what is sent next.
                await receive(111, "/new")
                release.set()
                await _until(lambda: "done album photo" in texts(111))
                await receive(111, "/new")
                await receive(111, "after new")
                await _until(lambda: "done after new" in texts(111))
            finally:
                release.set()
                await application.stop()
        return application.bot_data["agent_bridge"].current_session(111)

    try:
        current = asyncio.run(scenario())
        by_message = dict(turns)
        assert [message for message, _ in turns if message != "quick job"] == ["long job", "album photo", "after new"]
        assert by_message["long job"] == default_conversation_id(111)
        assert by_message["after new"] == current != by_message["long job"]
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_replies_stay_in_the_forum_topic(monkeypatch):
    tmp_dir = _workspace_tmp_dir()
    monkeypatch.setattr(attachments_module, "_is_read_allowed_by_policy", lambda _path: True)
    report = tmp_dir / "report.txt"
    report.write_text("x", encoding="utf-8")

    async def runner(**_kwargs):
        yield {"event": "approval_required", "data": {"ticket_id": "t", "action": "Delete file"}}
        yield {"event": "done", "data": {"summary": "answer", "attachments": [{"path": str(report)}]}}

    async def scenario():
        application, receive, sent, _texts = _offline_application(tmp_dir, monkeypatch, runner)
        chat = {"id": -100123, "type": "supergroup", "title": "g", "is_forum": True}
        async with application:
            await application.start()
            try:
                await receive(111, "hello", chat=chat, message_thread_id=77, is_topic_message=True)
                await _until(lambda: any(name == "sendDocument" for name, _ in sent))
                await receive(111, "/whoami", chat=chat, message_thread_id=77, is_topic_message=True)
                await _until(lambda: len(sent) == 5)
                in_topic = list(sent)
                # A reply thread in an ordinary group is not a topic; Telegram refuses its id.
                sent.clear()
                await receive(111, "/whoami", chat={**chat, "is_forum": False}, message_thread_id=88)
                await _until(lambda: sent)
            finally:
                await application.stop()
        return in_topic, sent

    try:
        in_topic, in_group = asyncio.run(scenario())
        assert [name for name, _ in in_topic] == [
            "sendChatAction", "sendMessage", "sendMessage", "sendDocument", "sendMessage",
        ]
        assert {item.get("message_thread_id") for _, item in in_topic} == {77}
        notice = in_topic[1][1]
        assert notice["text"].startswith("Not run:") and "reply_markup" not in notice
        assert "message_thread_id" not in in_group[0][1]
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
