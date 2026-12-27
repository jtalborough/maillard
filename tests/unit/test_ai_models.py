"""Model routing and authentication tests; all model requests are mocked."""

import json
import logging
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import anthropic
import pytest
from fastapi import FastAPI, Request

from maillard.ai.agent import LIVE_TIMEOUT, LiveFailure, RoastAIAgent
from maillard.ai.generate import compute_heuristic_profile, generate_profile
from maillard.core.config import MaillardConfig
from maillard.web.app import _create_ai_client, create_app
from maillard.web.routes import create_router


def test_model_defaults(monkeypatch):
    monkeypatch.delenv("MAILLARD_AI_LIVE_MODEL", raising=False)
    monkeypatch.delenv("MAILLARD_AI_PLAN_MODEL", raising=False)
    config = MaillardConfig(_env_file=None)
    assert config.ai_live_model == "claude-haiku-4-5-20251001"
    assert config.ai_plan_model == "claude-opus-5-6"
    assert config.ai_auto_control_enabled is False


def test_model_env_overrides(monkeypatch):
    monkeypatch.setenv("MAILLARD_AI_LIVE_MODEL", "custom-live")
    monkeypatch.setenv("MAILLARD_AI_PLAN_MODEL", "custom-plan")
    config = MaillardConfig(_env_file=None)
    assert config.ai_live_model == "custom-live"
    assert config.ai_plan_model == "custom-plan"


@pytest.mark.parametrize("oauth", [False, True])
def test_client_authentication(monkeypatch, oauth):
    factory = MagicMock()
    monkeypatch.setattr("anthropic.AsyncAnthropic", factory)
    credential = "sk-ant-oat01-test" if oauth else "sk-ant-api03-test"
    assert _create_ai_client(credential) is factory.return_value
    if oauth:
        factory.assert_called_once_with(
            api_key="", auth_token=credential,
            default_headers={
                "anthropic-beta": "oauth-2025-04-20", "X-Api-Key": anthropic.omit,
            },
        )
    else:
        factory.assert_called_once_with(api_key=credential)


def _state():
    return SimpleNamespace(config=MaillardConfig(
        _env_file=None, ai_live_model="custom-live", ai_plan_model="custom-plan",
    ))


def _request(app):
    return Request({"type": "http", "app": app})


def _response(text):
    content = [SimpleNamespace(type="thinking", thinking="internal")]
    if text is not None:
        content.append(SimpleNamespace(type="text", text=text))
    return SimpleNamespace(content=content, stop_reason="end_turn")


def _check_request(create, model):
    create.assert_awaited_once()
    kwargs = create.await_args.kwargs
    assert kwargs["model"] == model
    assert set(kwargs) == {"model", "max_tokens", "system", "messages"}
    assert kwargs["messages"][-1]["role"] == "user"


@pytest.fixture(params=[False, True])
def model_config(monkeypatch, request):
    if request.param:
        config = _state().config
    else:
        monkeypatch.delenv("MAILLARD_AI_LIVE_MODEL", raising=False)
        monkeypatch.delenv("MAILLARD_AI_PLAN_MODEL", raising=False)
        config = MaillardConfig(_env_file=None)
    monkeypatch.setattr("maillard.ai.generate.get_config", lambda: config)
    return config


@pytest.mark.asyncio
@pytest.mark.parametrize("has_text", [True, False])
async def test_live_agent_uses_configured_model(model_config, has_text):
    decision = {"reasoning": "Hold.", "heat": 45, "fan": 50, "drum": 60, "event": None, "ask": None, "drop": False}
    create = AsyncMock(return_value=_response(json.dumps(decision) if has_text else None))
    client = MagicMock()
    client.with_options.return_value.messages.create = create
    agent = RoastAIAgent(SimpleNamespace(config=model_config), client)
    result = await agent._call_llm([{"role": "user", "content": "test"}])
    _check_request(create, model_config.ai_live_model)
    client.with_options.assert_called_once_with(max_retries=0, timeout=LIVE_TIMEOUT)
    assert create.await_args.kwargs["max_tokens"] == 512
    assert result == (decision if has_text else LiveFailure.PARSE)
    assert agent.get_status()["plan_model"] == model_config.ai_plan_model


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [None, "exception", "invalid_json", "invalid_phases", "no_text"])
async def test_planner_model_and_fallback(monkeypatch, caplog, model_config, failure):
    monkeypatch.setattr("maillard.ai.generate.load_roast_history", AsyncMock(return_value=None))
    heuristic = compute_heuristic_profile(None)
    text = json.dumps({"phases": heuristic.phases, "charge_temp": heuristic.charge_temp,
                       "target_dtr": heuristic.target_dtr})
    if failure == "invalid_json":
        text = "not JSON"
    elif failure == "invalid_phases":
        text = '{"phases": []}'
    elif failure == "no_text":
        text = None
    create = AsyncMock(return_value=_response(text))
    if failure == "exception":
        create.side_effect = RuntimeError("mock model unavailable")
    client = SimpleNamespace(messages=SimpleNamespace(create=create))
    with caplog.at_level(logging.WARNING):
        result = await generate_profile("test-coffee", client=client)
    _check_request(create, model_config.ai_plan_model)
    if failure:
        assert result.source == "heuristic"
        assert result.ai_model is None
        assert any(record.levelno == logging.WARNING and "heuristic" in record.message
                   for record in caplog.records)
    else:
        assert result.source == "ai"
        assert result.ai_model == model_config.ai_plan_model


@pytest.mark.asyncio
@pytest.mark.parametrize("available", [False, True])
async def test_status_exposes_models_without_network(available):
    state = _state()
    app = FastAPI()
    app.state.maillard = state
    app.state.ai_agent = RoastAIAgent(state, MagicMock()) if available else None
    router = create_router()
    endpoint = next(route.endpoint for route in router.routes if route.path == "/api/ai/status")
    status = await endpoint(_request(app))
    assert status["available"] is available
    assert status["live_model"] == "custom-live"
    assert status["plan_model"] == "custom-plan"


def test_app_initialization_uses_live_model(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-oat01-test")
    factory = MagicMock()
    monkeypatch.setattr("anthropic.AsyncAnthropic", factory)
    app = create_app(_state())
    assert app.state.ai_agent._client is factory.return_value
    assert app.state.ai_agent.get_status()["live_model"] == "custom-live"


@pytest.mark.asyncio
async def test_profile_route_uses_plan_model(monkeypatch):
    generator = AsyncMock(return_value=compute_heuristic_profile(None))
    monkeypatch.setattr("maillard.ai.generate.generate_profile", generator)
    state = _state()
    app = FastAPI()
    app.state.maillard = state
    agent = RoastAIAgent(state, MagicMock())
    app.state.ai_agent = agent
    request = _request(app)
    request.json = AsyncMock(return_value={"coffee_id": "test-coffee"})
    router = create_router()
    endpoint = next(route.endpoint for route in router.routes
                    if route.path == "/api/ai/generate-profile")
    result = await endpoint(request)
    assert result["status"] == "ok"
    assert result["profile"]["source"] == "heuristic"
    assert generator.call_args.kwargs["model"] == "custom-plan"
    assert generator.call_args.kwargs["client"] is agent._client


@pytest.mark.asyncio
async def test_pre_roast_plan_uses_plan_model():
    from maillard.ai.history import RoastHistory
    from maillard.core.events import EventBus

    state = _state()
    state.event_bus = EventBus()
    state.roast_session = state.driver = None
    state.is_roast_active = True
    create = AsyncMock(return_value=_response("Observe roast"))
    client = MagicMock()
    client.with_options.return_value.messages.create = create
    agent = RoastAIAgent(state, client)
    agent._roast_history = RoastHistory(
        coffee_name="Test", coffee_origin="Ethiopia", coffee_processing=None,
        coffee_altitude=None, coffee_density=None, past_roasts=[], best_roast=None,
    )
    await agent._generate_pre_roast_plan()
    _check_request(create, "custom-plan")
    assert "Observe roast" in agent._transcript[-1]["content"]
