"""Tests for canonical runtime settings storage and migration."""

import json
import shutil
import uuid
from pathlib import Path
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app.agent.settings_store import (
    AgentSettings,
    AppRule,
    BrowserUseSettings,
    LLMSettings,
    MCPServerConfig,
    PathRule,
    _LEGACY_BROWSER_SCREENSHOTS_DIR,
    confirmation_settings_for_mode,
    api_settings_payload,
    build_runtime_namespace,
    load_agent_settings,
    merge_agent_settings,
    save_agent_settings,
    settings_version,
    telegram_allowlists,
)
from app.agent.skill_loader import default_skill_flags
from app.agent.runtime_paths import MONAW_HOME_DIR


def _workspace_tmp_dir(name: str) -> Path:
    path = Path.cwd() / f".tmp-{name}-{uuid.uuid4().hex}"
    path.mkdir(parents=True, exist_ok=False)
    return path


def _base_settings() -> SimpleNamespace:
    return SimpleNamespace(
        model_provider="openai",
        model_name="gpt-5.6-luna",
        openai_api_key="secret-openai-key",
        google_api_key="secret-google-key",
        tavily_api_key="tvly",
        telegram_allowed_user_ids="",
        telegram_allowed_chat_ids="",
        reasoning_effort="medium",
        allow_arbitrary_app_paths=False,
    )


def test_migrates_legacy_policy_into_settings_json(tmp_path):
    settings_path = tmp_path / "settings.json"
    legacy_path = tmp_path / "controller_policy.json"
    legacy_path.write_text(json.dumps({
        "mode": "user_config",
        "permitted_roots": [r"C:\Work"],
        "blocked_roots": [r"C:\Windows"],
        "dangerous_actions_require_confirm": True,
        "allowlisted_apps": [
            {"alias": "myapp", "display_name": "My App", "exe_paths": [r"C:\Apps\myapp.exe"]},
        ],
    }), encoding="utf-8")

    settings_data = load_agent_settings(
        _base_settings(),
        settings_path=settings_path,
        legacy_policy_path=legacy_path,
    )

    assert settings_path.exists()
    assert settings_data.permissions.mode == "custom"
    assert settings_data.permissions.path_rules[0].path == r"C:\Work"
    assert settings_data.permissions.app_rules[0].alias == "myapp"


def test_round_trip_preserves_folder_and_app_rules(tmp_path):
    settings_path = tmp_path / "settings.json"
    current = AgentSettings()
    current.permissions.path_rules = [
        PathRule(path=r"C:\Projects", read=True, write=True, delete=False, launch=False, enabled=True)
    ]
    current.permissions.app_rules = [
        AppRule(alias="custom-tool", display_name="Custom Tool", exe_paths=[r"C:\Apps\custom-tool.exe"])
    ]

    save_agent_settings(current, settings_path=settings_path)
    loaded = load_agent_settings(settings_path=settings_path)

    assert loaded.permissions.path_rules[0].path == r"C:\Projects"
    assert loaded.permissions.path_rules[0].delete is False
    assert loaded.permissions.app_rules[0].alias == "custom-tool"


def test_round_trip_preserves_mcp_servers(tmp_path):
    settings_path = tmp_path / "settings.json"
    current = AgentSettings()
    current.mcp.servers = [
        MCPServerConfig(
            name="filesystem",
            command="npx",
            args=["-y", "@modelcontextprotocol/server-filesystem", r"C:\Work"],
            env={"MCP_LOG_LEVEL": "debug"},
            cwd=r"C:\Work",
            startup_timeout_ms=9000,
            call_timeout_ms=45000,
            allow_list=["list_directory", "read_file"],
            trusted_tools=["list_directory"],
            tool_risk_overrides={"read_file": "low", "write_file": "high"},
            description="Filesystem access",
        )
    ]

    save_agent_settings(current, settings_path=settings_path)
    loaded = load_agent_settings(settings_path=settings_path)

    assert loaded.mcp.servers[0].name == "filesystem"
    assert loaded.mcp.servers[0].command == "npx"
    assert loaded.mcp.servers[0].allow_list == ["list_directory", "read_file"]
    assert loaded.mcp.servers[0].trusted_tools == ["list_directory"]
    assert loaded.mcp.servers[0].tool_risk_overrides == {"read_file": "low", "write_file": "high"}


def test_round_trip_preserves_streamable_http_mcp_servers(tmp_path):
    settings_path = tmp_path / "settings.json"
    current = AgentSettings()
    current.mcp.servers = [
        MCPServerConfig(
            name="remote",
            transport="streamable_http",
            url="http://127.0.0.1:3000/mcp",
            headers={"Authorization": "Bearer token"},
            reconnect_on_unhealthy=False,
            description="Remote MCP",
        )
    ]

    save_agent_settings(current, settings_path=settings_path)
    loaded = load_agent_settings(settings_path=settings_path)

    assert loaded.mcp.servers[0].transport == "streamable_http"
    assert loaded.mcp.servers[0].url == "http://127.0.0.1:3000/mcp"
    assert loaded.mcp.servers[0].headers == {"Authorization": "Bearer token"}
    assert loaded.mcp.servers[0].reconnect_on_unhealthy is False


def test_round_trip_preserves_identity_settings(tmp_path):
    settings_path = tmp_path / "settings.json"
    current = AgentSettings()
    current.identity.agent_name = "Hermes"
    current.identity.user_name = "Kai"
    current.identity.user_identity = "Builder working on Windows automation."
    current.identity.communication_style = "Be direct and concise."

    save_agent_settings(current, settings_path=settings_path)
    loaded = load_agent_settings(settings_path=settings_path)

    assert loaded.identity.agent_name == "Hermes"
    assert loaded.identity.user_name == "Kai"
    assert loaded.identity.user_identity == "Builder working on Windows automation."
    assert loaded.identity.communication_style == "Be direct and concise."


def test_identity_defaults_to_monaw_for_blank_or_legacy_agent_name():
    assert AgentSettings().identity.agent_name == "Monaw"
    assert AgentSettings.model_validate({"identity": {"agent_name": ""}}).identity.agent_name == "Monaw"
    assert AgentSettings.model_validate({"identity": {"agent_name": "Agent"}}).identity.agent_name == "Monaw"


def test_agent_settings_rejects_duplicate_mcp_server_names():
    with pytest.raises(ValidationError, match="MCP server names must be unique"):
        AgentSettings.model_validate(
            {
                "mcp": {
                    "servers": [
                        {"name": "duplicate"},
                        {"name": "duplicate"},
                    ]
                }
            }
        )


def test_merge_settings_update_applies_nested_patch():
    current = AgentSettings()
    updated = merge_agent_settings(current, {
        "permissions": {"mode": "custom", "allow_screen_fallback": True},
    })

    assert updated.permissions.mode == "custom"
    assert updated.permissions.allow_screen_fallback is True


def test_full_access_mode_change_enables_screen_fallback_for_clean_preset_patch():
    current = AgentSettings()

    updated = merge_agent_settings(current, {"permissions": {"mode": "full_access"}})

    assert updated.permissions.mode == "full_access"
    assert updated.permissions.allow_screen_fallback is True


def test_editing_full_access_preset_switches_to_custom():
    current = AgentSettings()
    current = merge_agent_settings(current, {"permissions": {"mode": "full_access"}})

    disabled_after_mode_change = merge_agent_settings(current, {
        "permissions": {"allow_screen_fallback": False},
    })

    assert disabled_after_mode_change.permissions.mode == "custom"
    assert disabled_after_mode_change.permissions.allow_screen_fallback is False


def test_switching_back_to_custom_restores_saved_custom_profile():
    current = merge_agent_settings(AgentSettings(), {
        "permissions": {
            "mode": "custom",
            "confirmations": {
                "mutate": False,
                "delete": False,
                "launch_app": False,
                "click": False,
                "type": True,
            },
            "allow_delete": True,
            "dangerous_actions_require_confirm": False,
            "allow_screen_fallback": False,
        },
    })

    full_access = merge_agent_settings(current, {"permissions": {"mode": "full_access"}})
    restored = merge_agent_settings(full_access, {"permissions": {"mode": "custom"}})

    assert full_access.permissions.mode == "full_access"
    assert full_access.permissions.allow_screen_fallback is True
    assert restored.permissions.mode == "custom"
    assert restored.permissions.allow_delete is True
    assert restored.permissions.allow_screen_fallback is False
    assert restored.permissions.confirmations.type is True
    assert restored.permissions.confirmations.delete is False


def test_merge_settings_update_applies_identity_patch():
    current = AgentSettings()
    updated = merge_agent_settings(current, {
        "identity": {
            "agent_name": "Hermes",
            "user_name": "Kai",
            "communication_style": "Use short answers.",
        },
    })

    assert updated.identity.agent_name == "Hermes"
    assert updated.identity.user_name == "Kai"
    assert updated.identity.communication_style == "Use short answers."


def test_merge_settings_update_applies_llm_runtime_limit_patch():
    current = AgentSettings()
    updated = merge_agent_settings(current, {
        "llm": {"max_iterations_per_turn": 180},
    })

    assert updated.llm.max_iterations_per_turn == 180


def test_retired_provider_in_stored_settings_migrates_to_openai_default(tmp_path):
    settings_path = tmp_path / "settings.json"
    settings_path.write_text(
        json.dumps(
            {
                "llm": {
                    "provider": "deepseek",
                    "model_name": "deepseek-v4-pro",
                    "reasoning_effort": "high",
                    "vision_fallback_enabled": True,
                    "vision_fallback_model": "gemini-3.1-flash-lite-preview",
                    "vision_fallback_max_output_tokens": 1200,
                }
            }
        ),
        encoding="utf-8",
    )

    loaded = load_agent_settings(settings_path=settings_path)

    assert loaded.llm.provider == "openai"
    assert loaded.llm.model_name == "gpt-luna-latest"
    assert loaded.llm.reasoning_effort == "high"
    assert not hasattr(loaded.llm, "vision_fallback_enabled")


def test_unlisted_openai_model_in_stored_settings_is_preserved(tmp_path):
    """A changing catalog cannot silently redirect a saved model selection."""
    settings_path = tmp_path / "settings.json"
    settings_path.write_text(
        json.dumps({"llm": {"provider": "openai", "model_name": "gpt-5.4-mini"}}),
        encoding="utf-8",
    )

    assert load_agent_settings(settings_path=settings_path).llm.model_name == "gpt-5.4-mini"


def test_gpt6_astra_normalizes_unsupported_reasoning_effort():
    """Legacy low and minimum choices retain their effective reasoning level."""
    assert LLMSettings(model_name="gpt-6-astra", reasoning_effort="none").reasoning_effort == "low"
    assert LLMSettings(model_name="gpt-6-sol", reasoning_effort="minimal").reasoning_effort == "low"
    assert LLMSettings(model_name="gpt-6-luna", reasoning_effort="none").reasoning_effort == "none"
    for provider in ("openai", "codex"):
        assert LLMSettings(provider=provider, model_name="gpt-6-luna", reasoning_effort="minimal").reasoning_effort == "low"
    for provider, model in (("openai", "gpt-6.1-sol"), ("codex", "gpt-6-sol")):
        migrated = LLMSettings(provider=provider, model_name="gpt-6-sol", reasoning_effort="none")
        assert migrated.model_name == model
        assert migrated.reasoning_effort == "low"


def test_stored_gemini_selection_survives_migration(tmp_path):
    settings_path = tmp_path / "settings.json"
    settings_path.write_text(
        json.dumps({"llm": {"provider": "gemini", "model_name": "gemini-3.1-flash-lite"}}),
        encoding="utf-8",
    )

    loaded = load_agent_settings(settings_path=settings_path)

    assert loaded.llm.provider == "gemini"
    assert loaded.llm.model_name == "gemini-flash-lite-latest"


def test_gemini_provider_migrates_to_matching_latest_family():
    settings_data = AgentSettings.model_validate(
        {
            "llm": {
                "provider": "gemini",
                "model_name": "gemini-2.5-flash",
                "reasoning_effort": "medium",
            }
        }
    )

    assert settings_data.llm.model_name == "gemini-flash-latest"


@pytest.mark.parametrize("old_model,new_model", [
    ("gemini-3.1-pro-preview", "gemini-pro-latest"),
    ("gemini-3.8-flash", "gemini-flash-latest"),
    ("gemini-3.1-flash-lite", "gemini-flash-lite-latest"),
])
def test_gemini_latest_aliases_preserve_family_and_supported_reasoning(old_model, new_model):
    migrated = LLMSettings(provider="gemini", model_name=old_model, reasoning_effort="minimal")
    assert migrated.model_name == new_model
    assert migrated.reasoning_effort == ("minimal" if new_model == "gemini-flash-lite-latest" else "low")
    assert LLMSettings(provider="gemini", model_name=new_model).model_name == new_model
    for effort in ("xhigh", "max", "ultra"):
        assert LLMSettings(provider="gemini", model_name=new_model, reasoning_effort=effort).reasoning_effort == "high"


def test_default_skills_use_recommended_profile():
    settings_data = AgentSettings()

    assert settings_data.llm.provider == "openai"
    assert settings_data.llm.model_name == "gpt-luna-latest"
    assert settings_data.tools.skills == default_skill_flags()
    assert settings_data.mcp.enabled is True


def test_default_browser_artifacts_live_under_monaw_home():
    browser = BrowserUseSettings()

    assert Path(browser.screenshots_dir).is_relative_to(MONAW_HOME_DIR / "browser")
    assert set(browser.model_dump()) == {
        "screenshots_dir",
        "extension_port",
        "allowed_domains",
        "upload_workspace_roots",
        "sensitive_paths",
        "max_upload_bytes",
    }


def test_load_settings_ignores_legacy_managed_browser_keys(tmp_path):
    settings_path = tmp_path / "settings.json"
    settings_path.write_text(json.dumps({
        "browser": {
            "mode": "managed",
            "managed_profile_dir": "x",
            "enable_system_fallback": True,
            "allowed_domains": ["example.com"],
        },
    }), encoding="utf-8")

    loaded = load_agent_settings(settings_path=settings_path)

    dumped = loaded.browser.model_dump()
    for key in ("mode", "managed_profile_dir", "enable_system_fallback"):
        assert key not in dumped
    assert loaded.browser.allowed_domains == ["example.com"]


def test_load_settings_drops_removed_browser_keys(tmp_path):
    settings_path = tmp_path / "settings.json"
    removed = {
        "headless": True,
        "keep_alive": False,
        "dom_inspection_engine": "legacy",
        "paint_order_filtering": False,
        "cross_origin_iframes": True,
        "max_iframes": 99,
        "max_iframe_depth": 9,
        "system_connection_strategy": "attach",
        "system_cdp_url": "http://127.0.0.1:9222",
        "downloads_dir": str(tmp_path / "downloads"),
        "traces_dir": str(tmp_path / "traces"),
        # Chrome remote debugging, replaced by the Monaw extension.
        "connection": "remote_debugging",
        "system_profile_directory": "Profile 2",
        "auto_approve_local_debugging": False,
    }
    settings_path.write_text(json.dumps({
        "browser": {
            **removed,
            "screenshots_dir": str(tmp_path / "shots"),
            "extension_port": 8500,
            "allowed_domains": ["example.com"],
        },
    }), encoding="utf-8")

    loaded = load_agent_settings(settings_path=settings_path)

    dumped = loaded.browser.model_dump()
    assert not set(removed) & set(dumped)
    assert loaded.browser.screenshots_dir == str(tmp_path / "shots")
    assert loaded.browser.extension_port == 8500
    assert loaded.browser.allowed_domains == ["example.com"]
    assert not (tmp_path / "downloads").exists()
    assert not (tmp_path / "traces").exists()

    save_agent_settings(loaded, settings_path=settings_path)
    saved = json.loads(settings_path.read_text(encoding="utf-8"))["browser"]
    assert not set(removed) & set(saved)


def test_load_settings_preserves_legacy_skill_defaults_when_keys_are_missing(tmp_path):
    settings_path = tmp_path / "settings.json"
    settings_path.write_text(json.dumps({
        "llm": {
            "provider": "openai",
            "model_name": "gpt-5.6-luna",
            "reasoning_effort": "medium",
        },
        "tools": {
            "skills": {
                "core": True,
                "exec": True,
                "computer-use": True,
                "filesystem": True,
            }
        },
        "permissions": {
            "mode": "default",
            "confirmations": {
                "mutate": True,
                "delete": True,
                "launch_app": True,
                "click": True,
                "type": True,
            },
            "blocked_roots": [],
            "path_rules": [],
            "app_rules": [],
            "allow_delete": False,
            "dangerous_actions_require_confirm": True,
            "allow_screen_fallback": False,
        },
    }), encoding="utf-8")

    loaded = load_agent_settings(settings_path=settings_path)

    assert loaded.tools.skills == default_skill_flags()
    assert loaded.mcp.enabled is True


def test_load_settings_migrates_legacy_desktop_control_skill_name(tmp_path):
    settings_path = tmp_path / "settings.json"
    settings_path.write_text(json.dumps({
        "tools": {
            "skills": {
                "core": True,
                "exec": True,
                "desktop-control-win": False,
                "filesystem": True,
            }
        }
    }), encoding="utf-8")

    loaded = load_agent_settings(settings_path=settings_path)

    assert "desktop-control-win" not in loaded.tools.skills
    assert loaded.tools.skills["computer-use"] is False


def test_load_settings_migrates_legacy_hidden_artifact_dirs(tmp_path):
    settings_path = tmp_path / "settings.json"
    settings_path.write_text(json.dumps({
        "browser": {
            "screenshots_dir": str(_LEGACY_BROWSER_SCREENSHOTS_DIR),
        },
    }), encoding="utf-8")

    loaded = load_agent_settings(settings_path=settings_path)
    defaults = BrowserUseSettings()

    assert loaded.browser.screenshots_dir == defaults.screenshots_dir


def test_load_settings_migrates_legacy_mcp_skill_flag_to_feature_enabled(tmp_path):
    settings_path = tmp_path / "settings.json"
    settings_path.write_text(json.dumps({
        "tools": {"skills": {"core": True, "mcp-bridge": False}},
        "mcp": {"servers": []},
    }), encoding="utf-8")

    loaded = load_agent_settings(settings_path=settings_path)

    assert loaded.tools.skills["mcp-bridge"] is False
    assert loaded.mcp.enabled is False


def test_load_settings_normalizes_preset_mode_confirmations(tmp_path):
    settings_path = tmp_path / "settings.json"
    settings_path.write_text(json.dumps({
        "llm": {
            "provider": "openai",
            "model_name": "gpt-5.6-luna",
            "reasoning_effort": "high",
        },
        "tools": {"skills": {"core": True}},
        "permissions": {
            "mode": "full_access",
            "confirmations": {
                "mutate": True,
                "delete": True,
                "launch_app": True,
                "click": True,
                "type": True,
            },
            "blocked_roots": [],
            "path_rules": [],
            "app_rules": [],
            "allow_delete": False,
            "dangerous_actions_require_confirm": False,
            "allow_screen_fallback": True,
        },
    }), encoding="utf-8")

    loaded = load_agent_settings(settings_path=settings_path)

    assert loaded.permissions.confirmations.model_dump() == confirmation_settings_for_mode("full_access").model_dump()


def test_load_settings_normalizes_preset_mode_risk_gates():
    tmp_dir = _workspace_tmp_dir("settings-preset-risk")
    try:
        settings_path = tmp_dir / "settings.json"
        settings_path.write_text(json.dumps({
            "permissions": {
                "mode": "default",
                "confirmations": {
                    "mutate": False,
                    "delete": False,
                    "launch_app": False,
                    "click": False,
                    "type": False,
                },
                "allow_delete": True,
                "dangerous_actions_require_confirm": False,
                "allow_screen_fallback": True,
            },
        }), encoding="utf-8")

        loaded = load_agent_settings(settings_path=settings_path)

        assert loaded.permissions.mode == "default"
        assert loaded.permissions.confirmations.model_dump() == confirmation_settings_for_mode("default").model_dump()
        assert loaded.permissions.allow_delete is True
        assert loaded.permissions.dangerous_actions_require_confirm is True
        assert loaded.permissions.allow_screen_fallback is True
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_api_payload_exposes_key_status_without_secret_values():
    base = _base_settings()
    base.keenable_api_key = "secret-keenable-key"
    base.telegram_allowed_user_ids = "123456789"
    payload = api_settings_payload(base, AgentSettings())

    assert payload["api_keys"]["has_google_key"] is True
    assert "has_deepseek_key" not in payload["api_keys"]
    assert payload["api_keys"]["has_tavily_key"] is True
    assert payload["api_keys"]["has_keenable_key"] is True
    assert payload["api_keys"]["has_telegram_allowlist"] is True
    assert payload["telegram_allowed_user_ids"] == "123456789"
    assert "secret-google-key" not in json.dumps(payload)
    assert "secret-keenable-key" not in json.dumps(payload)
    assert payload["settings_version"] == settings_version(AgentSettings())


def test_settings_version_changes_when_persisted_settings_change():
    current = AgentSettings()
    updated = merge_agent_settings(current, {"identity": {"user_name": "Kai"}})

    assert settings_version(current) != settings_version(updated)


def test_runtime_namespace_uses_settings_json_values():
    settings_data = AgentSettings()
    settings_data.llm.provider = "openai"
    settings_data.mcp.servers = [
        MCPServerConfig(
            name="filesystem",
            command="npx",
            args=["-y", "@modelcontextprotocol/server-filesystem", r"C:\Repo"],
        )
    ]

    runtime = build_runtime_namespace(_base_settings(), settings_data)

    assert runtime.model_provider == "openai"
    assert not hasattr(runtime, "execution_detail")
    assert runtime.mcp.servers[0]["name"] == "filesystem"
    assert runtime.mcp.servers[0]["command"] == "npx"


def test_runtime_namespace_includes_identity_settings():
    settings_data = AgentSettings()
    settings_data.identity.agent_name = "Hermes"
    settings_data.identity.user_name = "Kai"

    runtime = build_runtime_namespace(_base_settings(), settings_data)

    assert runtime.identity.agent_name == "Hermes"
    assert runtime.identity.user_name == "Kai"


def test_runtime_namespace_includes_speech_to_text_settings():
    settings_data = AgentSettings()
    settings_data.speech_to_text.provider = "gemini"

    runtime = build_runtime_namespace(_base_settings(), settings_data)

    assert runtime.speech_to_text.provider == "gemini"


def test_runtime_namespace_includes_llm_runtime_limits():
    settings_data = AgentSettings()
    settings_data.llm.max_iterations_per_turn = 180
    settings_data.llm.max_turn_seconds = 3600
    settings_data.llm.max_llm_call_seconds = 600

    runtime = build_runtime_namespace(_base_settings(), settings_data)

    assert runtime.llm.max_iterations_per_turn == 180
    assert runtime.llm.max_turn_seconds == 3600
    assert runtime.llm.max_llm_call_seconds == 600


def test_runtime_namespace_includes_memory_settings():
    settings_data = AgentSettings()
    settings_data.memory.retrieval_limit = 10
    settings_data.memory.max_injected_chars = 4000
    settings_data.memory.min_relevance_score = 0.25

    runtime = build_runtime_namespace(_base_settings(), settings_data)

    assert runtime.memory.retrieval_limit == 10
    assert runtime.memory.max_injected_chars == 4000
    assert runtime.memory.min_relevance_score == 0.25


ACCOUNT_CATALOG = {"models": [
    {"slug": "gpt-6-luna", "display_name": "GPT-6-Luna", "visibility": "list", "priority": 5,
     "supported_reasoning_levels": [{"effort": "low"}, {"effort": "medium"}, {"effort": "max"}]},
    {"slug": "gpt-6.1-terra", "display_name": "GPT-6.1 Terra", "visibility": "list", "priority": 3,
     "supported_reasoning_levels": [{"effort": "low"}, {"effort": "high"}, {"effort": "ultra"}]},
    {"slug": "codex-auto-review", "display_name": "Codex Auto Review", "visibility": "hide", "priority": 1},
]}


def test_account_models_follow_the_accounts_list_order_and_levels():
    from app.agent.model_catalog import parse_account_models

    models = parse_account_models(ACCOUNT_CATALOG)

    # Hidden models stay out; "ultra" is not a level Monaw sends.
    assert [(m.id, m.label, m.reasoning_efforts) for m in models] == [
        ("gpt-6.1-terra", "GPT-6.1 Terra", ["low", "high"]),
        ("gpt-6-luna", "GPT-6-Luna", ["low", "medium", "max"]),
    ]
    assert parse_account_models({"data": []}) == []


def test_model_options_use_the_account_list_and_custom_models(monkeypatch):
    import app.agent.model_catalog as model_catalog

    monkeypatch.setattr(model_catalog, "_account_identity", lambda: "account-one")
    monkeypatch.setattr(model_catalog, "_fetch_account_models", lambda: model_catalog.parse_account_models(ACCOUNT_CATALOG))
    payload = model_catalog.model_options_payload({"openai": ["gpt-6-mini"], "codex": ["gpt-6-luna", "my-model"]})
    providers = {item["id"]: item for item in payload["providers"]}

    assert providers["codex"]["source"] == "account"
    assert providers["codex"]["models"] == ["gpt-6.1-terra", "gpt-6-luna", "my-model"]
    assert providers["codex"]["labels"]["gpt-6.1-terra"] == "GPT-6.1 Terra"
    assert providers["codex"]["reasoning_efforts"]["gpt-6-luna"] == ["low", "medium", "max"]
    assert providers["openai"]["source"] == "built_in"
    assert providers["openai"]["models"][-1] == "gpt-6-mini"


def test_model_options_fall_back_and_keep_the_last_good_account_list(monkeypatch):
    import app.agent.model_catalog as model_catalog

    monkeypatch.setattr(model_catalog, "_account_identity", lambda: "account-one")
    monkeypatch.setattr(model_catalog, "_fetch_account_models", lambda: model_catalog.parse_account_models(ACCOUNT_CATALOG))
    assert model_catalog.account_models(refresh=True)

    def offline():
        raise OSError("offline")

    monkeypatch.setattr(model_catalog, "_fetch_account_models", offline)
    assert [m.id for m in model_catalog.account_models(refresh=True)] == ["gpt-6.1-terra", "gpt-6-luna"]
    # Signing out drops the cached list.
    monkeypatch.setattr(model_catalog, "_fetch_account_models", lambda: None)
    assert model_catalog.account_models(refresh=True) == []
    assert model_catalog.account_models() == []
    codex = next(item for item in model_catalog.model_options_payload()["providers"] if item["id"] == "codex")
    assert codex["source"] == "built_in"


def test_settings_keep_any_valid_model_name_and_clean_custom_models():
    # The account's list changes, so any name it offered is kept.
    assert LLMSettings(provider="codex", model_name="gpt-6.1-terra").model_name == "gpt-6.1-terra"
    # A model disappearing from the catalog cannot change a saved selection.
    assert LLMSettings(provider="openai", model_name="gpt-6-mini").model_name == "gpt-6-mini"
    added = LLMSettings(provider="openai", model_name="gpt-6-mini", custom_models={"openai": ["gpt-6-mini"]})
    assert added.model_name == "gpt-6-mini"
    # The API retired gpt-6-sol; the ChatGPT account still offers it.
    assert LLMSettings(provider="openai", model_name="gpt-6-sol").model_name == "gpt-6.1-sol"
    assert LLMSettings(provider="codex", model_name="gpt-6-sol").model_name == "gpt-6-sol"
    assert LLMSettings(provider="gemini", model_name="gemini-2.5-pro").model_name == "gemini-pro-latest"
    assert LLMSettings(provider="openai", model_name="bad name; rm").model_name == "gpt-luna-latest"

    cleaned = LLMSettings(custom_models={
        "openai": [" gpt-6-mini ", "gpt-6-mini", "bad name", ""], "gemini": ["models/gemini-exp"], "other": ["x"],
    }).custom_models
    assert cleaned == {"openai": ["gpt-6-mini"], "gemini": ["models/gemini-exp"]}


def test_model_registry_exposes_readiness_without_credentials_or_guessed_capabilities(monkeypatch):
    """The public catalog and runtime resolve the same credential-backed connection."""
    from app.agent.chatgpt_account import chatgpt_account
    from app.agent.model_catalog import model_options_payload
    from app.agent.model_registry import get_connection
    from app.agent.llm_provider_requests import gemini_thinking_config, openai_reasoning_effort
    from google.genai import types

    monkeypatch.setattr(chatgpt_account, "status", lambda: {"connected": True, "plan_usage": False})
    settings = _base_settings()
    settings.google_api_key = ""
    payload = model_options_payload({"openai": ["gpt-6-unlisted-custom"]}, settings=settings)
    providers = {item["id"]: item for item in payload["providers"]}
    assert providers["openai"]["available"] is True
    assert providers["openai"]["connection_id"] == "openai"
    assert providers["openai"]["protocol"] == "openai_responses"
    assert providers["openai"]["reasoning_efforts"]["gpt-6-unlisted-custom"] == []
    for model in ("gpt-6.2-sol", "gpt-6.2-astra"):
        assert providers["openai"]["reasoning_efforts"][model] == ["low", "medium", "high", "xhigh", "max"]
        assert openai_reasoning_effort("none", model) == "low"
    assert providers["openai"]["reasoning_efforts"]["gpt-6.1-terra"] == ["none", "low", "medium", "high", "xhigh", "max"]
    assert providers["openai"]["labels"]["gpt-6.2-sol"] == "GPT-6.2 Sol"
    for model in ("gemini-4-neon", "gemini-4-hydrogen", "gemini-4-carbon"):
        levels = ["low", "medium", "high"]
        if model in {"gemini-4-neon", "gemini-4-hydrogen"}:
            levels.append("xhigh")
        assert providers["gemini"]["reasoning_efforts"][model] == levels
        assert gemini_thinking_config(model, "xhigh", types).thinking_level.value == levels[-1].upper()
        assert gemini_thinking_config(model, "minimal", types).thinking_level.value == "LOW"
    assert providers["gemini"]["available"] is False
    assert providers["codex"]["available"] is False
    assert "secret-openai-key" not in json.dumps(payload)
    assert get_connection("openai").api_key(settings) == "secret-openai-key"
    with pytest.raises(ValueError, match="Unsupported model connection"):
        get_connection("missing-provider")


def test_fixed_openai_choices_always_send_the_newest_version_of_their_family():
    from app.agent.llm_client import LLMClient
    from app.agent.model_registry import OPENAI_LATEST, reasoning_efforts

    newest = {
        "gpt-sol-latest": "gpt-6.2-sol", "gpt-terra-latest": "gpt-6.1-terra",
        "gpt-luna-latest": "gpt-6-luna", "gpt-astra-latest": "gpt-6.3-astra",
    }
    assert OPENAI_LATEST == newest
    for choice, version in newest.items():
        client = LLMClient("openai", choice, "key")
        assert client.model_name == version and client.supports_vision
        assert reasoning_efforts("openai", choice) == reasoning_efforts("openai", version) != []
        # Saved as the family, so a later version is used without choosing again.
        assert LLMSettings(provider="openai", model_name=version).model_name == choice
        # Added by name means this version only.
        assert LLMSettings(provider="openai", model_name=version, custom_models={"openai": [version]}).model_name == version
    assert LLMSettings().model_name == "gpt-luna-latest"
    assert LLMSettings(provider="codex", model_name="").model_name == "gpt-6-luna"


def test_a_saved_model_that_is_no_longer_offered_keeps_working(monkeypatch):
    from app.agent.llm_client import LLMClient
    from app.agent.model_catalog import model_options_payload

    monkeypatch.setattr("app.agent.model_catalog.account_models", lambda: [])
    providers = {item["id"]: item for item in model_options_payload()["providers"]}
    for provider, model, label in (
        ("openai", "gpt-6.1-sol", "GPT-6.1 Sol"), ("openai", "gpt-6-astra", "GPT-6 Astra"),
        ("codex", "gpt-6.1-sol", "GPT-6.1 Sol"), ("gemini", "gemini-flash-latest", "Gemini Flash Latest"),
    ):
        assert LLMSettings(provider=provider, model_name=model).model_name == model
        assert LLMClient(provider, model, "").model_name == model
        assert model not in providers[provider]["models"]
        assert providers[provider]["labels"][model] == label
        assert providers[provider]["reasoning_efforts"][model]
    # Google ended Argon and names Carbon in its place. The choice stays, and says what it uses.
    assert LLMSettings(provider="gemini", model_name="gemini-4-argon").model_name == "gemini-4-argon"
    assert providers["gemini"]["labels"]["gemini-4-argon"] == "Gemini 4 Argon (now Carbon)"
    assert providers["gemini"]["reasoning_efforts"]["gemini-4-argon"] == providers["gemini"]["reasoning_efforts"]["gemini-4-carbon"]
    assert LLMClient("gemini", "gemini-4-argon", "").model_name == "gemini-4-carbon"


def test_an_account_offers_every_chat_model_it_lists(monkeypatch):
    from app.agent import model_catalog as catalog
    from app.agent.llm_provider_requests import openai_reasoning_effort

    listed = catalog.parse_account_models({"data": [{"id": model} for model in (
        "o3", "gpt-5.6-sol", "gpt-6-luna", "gpt-6.1-sol", "gpt-6.10-sol", "gpt-6.2-astra", "gpt-6-mini", "gpt-6.1-sol",
        "gpt-6.1-sol-2026-09-01", "gpt-5.5-2026-02-03",
        "gpt-image-1", "gpt-realtime-2", "gpt-4o-mini-tts", "gpt-transcribe", "gpt-4o-search-preview",
        "text-embedding-3-small", "omni-moderation-latest", "whisper-1", "sora-2",
    )]})
    monkeypatch.setattr(catalog, "account_models", lambda: listed)
    account = next(item for item in catalog.model_options_payload()["providers"] if item["id"] == "codex")

    # Newest version first; a dated copy is listed only when the model itself is not.
    assert account["models"] == [
        "gpt-6.10-sol", "gpt-6.2-astra", "gpt-6.1-sol", "gpt-6-luna", "gpt-6-mini", "gpt-5.6-sol", "gpt-5.5-2026-02-03", "o3",
    ]
    assert list(account["labels"]) == account["models"]
    assert account["labels"]["gpt-6.1-sol"] == "GPT-6.1 Sol"
    # "None" carried over from another model is sent as a level these accept.
    assert [openai_reasoning_effort("none", model) for model in ("gpt-5.6-sol", "o3", "gpt-5")] == ["low", "low", "minimal"]


def test_account_catalog_cache_is_scoped_to_identity_and_preserves_empty_capabilities(monkeypatch):
    """Account changes and logout cannot reuse another account's cached model list."""
    import app.agent.model_catalog as catalog

    identity = ["first"]
    monkeypatch.setattr(catalog, "_account_identity", lambda: identity[0])
    monkeypatch.setattr(catalog, "_fetch_account_models", lambda: catalog.parse_account_models({
        "data": [{"id": "gpt-6-luna"}, {"id": "text-embedding-3-small"}, {"id": "gpt-image-1"}],
    }))
    assert [(model.id, model.reasoning_efforts) for model in catalog.account_models()] == [("gpt-6-luna", [])]
    identity[0] = "second"
    monkeypatch.setattr(catalog, "_fetch_account_models", lambda: [])
    assert catalog.account_models() == []
    identity[0] = ""
    assert catalog.account_models() == []

    def fetch_during_account_switch():
        """Simulate signing out while a previous account's request is in flight."""
        identity[0] = ""
        return [catalog.AccountModel("old-model", "Old model")]

    identity[0] = "first"
    monkeypatch.setattr(catalog, "_fetch_account_models", fetch_during_account_switch)
    assert catalog.account_models() == []


def test_saved_telegram_allowlist_survives_restart_and_wins_over_the_environment(tmp_path, monkeypatch):
    """Saving in Settings outlives the process, and clearing a list does not bring the .env one back."""
    from fastapi.testclient import TestClient

    from app.agent import settings_store
    from app.config import settings
    from app.integrations.telegram import bridge, service
    from app.main import app

    path = tmp_path / "settings.json"
    path.write_text(json.dumps({"identity": {"agent_name": "Monaw"}}), encoding="utf-8")
    restarts = []

    async def restart(token):
        restarts.append(token)

    monkeypatch.setattr(settings_store, "_SETTINGS_FILE", path)
    monkeypatch.setattr(service, "restart_telegram_bot", restart)
    monkeypatch.setattr(settings, "telegram_allowed_user_ids", "111")
    monkeypatch.setattr(settings, "telegram_allowed_chat_ids", "-100")
    monkeypatch.setattr(settings, "telegram_allow_all", False)
    client = TestClient(app)

    # An unrelated save sends the lists back unchanged; they keep following the environment.
    body = {"execution_detail": "detailed", "telegram_allowed_user_ids": "111", "telegram_allowed_chat_ids": "-100"}
    assert client.put("/api/settings", json=body).status_code == 200
    assert load_agent_settings().telegram_allowed_user_ids is None
    assert restarts == []

    response = client.put("/api/settings", json={"telegram_allowed_user_ids": "222, 333", "telegram_allowed_chat_ids": ""})
    assert response.json()["telegram_allowed_user_ids"] == "222, 333"
    assert response.json()["telegram_allowed_chat_ids"] == ""
    assert len(restarts) == 1

    # The environment's own values are untouched, as they would be in a new process.
    assert settings.telegram_allowed_user_ids == "111"
    authorization = bridge.telegram_authorization_from_settings()
    assert authorization.allowed_user_ids == {222, 333}
    assert authorization.allowed_chat_ids == frozenset()

    response = client.put("/api/settings", json={"telegram_allowed_user_ids": ""})
    assert response.json()["api_keys"]["has_telegram_allowlist"] is False
    with pytest.raises(RuntimeError, match="TELEGRAM_ALLOWED_USER_IDS"):
        bridge.build_application("123:abc")

    refused = client.put("/api/settings", json={"telegram_allowed_user_ids": "222, kai"})
    assert refused.status_code == 400
    assert load_agent_settings().telegram_allowed_user_ids == ""


def test_telegram_allowlists_use_the_environment_until_saved():
    base = SimpleNamespace(telegram_allowed_user_ids="111", telegram_allowed_chat_ids="-100")

    assert telegram_allowlists(base, AgentSettings()) == ("111", "-100")
    assert telegram_allowlists(base, AgentSettings(telegram_allowed_user_ids="")) == ("", "-100")
