"""Sensitive URL parameters must not leak through browser tool results."""

import asyncio
import json

from app.agent.action_security.sensitive_data import redact_sensitive
from app.agent.harness.tool_protocol import ToolCallResult
from app.agent.llm_client import build_tool_result_message
from app.agent.harness.tool_executor import ToolExecutor
from app.agent.iteration_budget import IterationBudget
from app.agent.run_events import event_dict
from app.agent.harness.tool_executor import _safe_tool_output


def test_redacts_oauth_query_credentials_without_hiding_ordinary_url_details():
    raw = (
        "1. Monaw - http://127.0.0.1:1455/auth/callback?code=synthetic-code"
        "&state=synthetic-state&scope=openid%20profile"
    )

    redacted = redact_sensitive(raw)

    assert "synthetic-code" not in redacted
    assert "synthetic-state" not in redacted
    assert "code=[REDACTED]" in redacted
    assert "state=[REDACTED]" in redacted
    assert "http://127.0.0.1:1455/auth/callback" in redacted
    assert "scope=openid%20profile" in redacted


def test_redacts_oauth_fragment_credentials_and_preserves_normal_fragments():
    redacted = redact_sensitive(
        "https://login.example.test/finish#access_token=synthetic-token&state=synthetic-state"
    )

    assert "synthetic-token" not in redacted
    assert "synthetic-state" not in redacted
    assert "#access_token=[REDACTED]&state=[REDACTED]" in redacted
    assert redact_sensitive("https://docs.example.test/page#installation") == (
        "https://docs.example.test/page#installation"
    )
    encoded = redact_sensitive("https://login.example.test/cb?%63ode=encoded-secret")
    assert "encoded-secret" not in encoded
    assert "%63ode=[REDACTED]" in encoded
    assert redact_sensitive(encoded) == encoded


def test_browser_tool_result_is_redacted_before_model_visible_provider_messages():
    raw = json.dumps(
        {
            "content": [
                {
                    "type": "text",
                    "text": "1. Monaw - http://127.0.0.1:1455/auth/callback?code=synthetic-code&scope=openid",
                }
            ]
        }
    )
    result = ToolCallResult.from_output(
        call_id="call-synthetic",
        name="mcp__chrome-devtools__new_page",
        output=raw,
    )

    for provider in ("openai", "gemini", "anthropic"):
        message = build_tool_result_message(result, provider=provider)
        visible = json.dumps(message)
        assert "synthetic-code" not in visible
        assert "127.0.0.1:1455/auth/callback" in visible
        assert "code=[REDACTED]" in visible


def test_browser_executor_redacts_before_ui_tool_end_event_and_stored_result():
    raw = json.dumps(
        {
            "content": [
                {
                    "type": "text",
                    "text": "Monaw - http://127.0.0.1:1455/auth/callback?code=synthetic-code&scope=openid",
                }
            ]
        }
    )

    async def browser_tool_result():
        return raw

    executor = ToolExecutor()
    try:
        result = asyncio.run(
            executor.execute(
                tool_dict={
                    "name": "mcp__chrome-devtools__new_page",
                    "callable": browser_tool_result,
                    "execution_mode": "async",
                },
                arguments={},
                budget=IterationBudget(),
                call_id="call-synthetic",
            )
        )
    finally:
        executor.shutdown()

    event = event_dict(
        {
            "event": "tool_end",
            "data": {"tool": result.name, "output": result.output, "status": result.status},
        }
    )
    assert "synthetic-code" not in result.output
    assert "synthetic-code" not in json.dumps(event)
    assert "127.0.0.1:1455/auth/callback" in result.output
    assert "scope=openid" in result.output
    assert "code=[REDACTED]" in result.output


def test_structured_browser_output_redaction_preserves_json_html_metrics_and_newlines():
    raw = json.dumps(
        {
            "status": "ok",
            "action_outcome": {"submitted": True},
            "usage": {
                "input_tokens": 123,
                "output_tokens": 45,
                "total_tokens": 168,
            },
            "content": [
                {
                    "type": "text",
                    "text": '<a href="https://login.test/callback?code=synthetic-code">Login</a>\nNext line',
                }
            ],
        }
    )

    safe = _safe_tool_output("mcp__chrome-devtools__new_page", raw)
    parsed = json.loads(safe)
    assert parsed["status"] == "ok"
    assert parsed["action_outcome"] == {"submitted": True}
    assert parsed["usage"] == {"input_tokens": 123, "output_tokens": 45, "total_tokens": 168}
    assert parsed["content"][0]["text"] == (
        '<a href="https://login.test/callback?code=[REDACTED]">Login</a>\nNext line'
    )
    assert "synthetic-code" not in safe
    assert _safe_tool_output("mcp__chrome-devtools__new_page", safe) == safe

    result = ToolCallResult.from_output(
        call_id="call-structured", name="mcp__chrome-devtools__new_page", output=safe
    )
    provider_payload = build_tool_result_message(result, provider="openai")["output"]
    assert json.loads(provider_payload) == parsed
    assert "synthetic-code" not in provider_payload
