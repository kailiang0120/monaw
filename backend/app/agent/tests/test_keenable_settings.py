import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.main import app


@pytest.mark.parametrize("value", ["kn-fixture", ""])
def test_keenable_settings_update_resets_search_runtime_without_exposing_key(monkeypatch, value):
    resets = []
    monkeypatch.setattr(settings, "keenable_api_key", "kn-old")
    monkeypatch.setattr("app.api.routes.settings.reset_runtime_cache", lambda **kwargs: resets.append(kwargs))
    monkeypatch.setattr("app.api.routes.settings.publish_ui_event", lambda *_args: None)

    response = TestClient(app).put("/api/settings", json={"keenable_api_key": value})

    assert response.status_code == 200
    assert settings.keenable_api_key == value
    assert response.json()["api_keys"]["has_keenable_key"] is bool(value)
    assert "kn-fixture" not in response.text
    assert resets == [{"reset_mcp": False}]
