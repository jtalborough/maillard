import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import anthropic
import pytest

from maillard.ai import agent as live
from maillard.ai.agent import AIMode, LiveFailure, RoastAIAgent
from maillard.core.config import MaillardConfig
from maillard.core.events import EventBus, SafetyAlertEvent
from maillard.driver.simulator import SimulatorDriver
from maillard.roasting.session import RoastSession

DECISION = {
    "reasoning": "Hold.",
    "heat": 40,
    "fan": 45,
    "drum": 50,
    "event": None,
    "ask": None,
    "drop": False,
}
VALID = json.dumps(DECISION)


def response(text=VALID, stop="end_turn"):
    return SimpleNamespace(content=[SimpleNamespace(type="text", text=text)], stop_reason=stop)


@pytest.fixture
async def agent(monkeypatch):
    driver = SimulatorDriver()
    await driver.connect("simulator")
    bus = EventBus()
    state = SimpleNamespace(
        config=MaillardConfig(_env_file=None, ai_auto_control_enabled=True),
        event_bus=bus,
        roast_session=RoastSession.start(bus, 180.0),
        driver=driver,
        _heating_manager=AsyncMock(),
        _safety_monitor=MagicMock(),
        _monitor=SimpleNamespace(connection_lost=False),
        is_roast_active=True,
    )
    client = MagicMock()
    client.with_options.return_value = client
    client.messages.create = AsyncMock()
    agent = RoastAIAgent(state, client)
    agent._mode = AIMode.AUTO
    monkeypatch.setattr(live, "load_calibration", AsyncMock())
    monkeypatch.setattr(live, "ANALYSIS_INTERVAL", 0)
    try:
        yield agent
    finally:
        await driver.disconnect()


@pytest.mark.parametrize(
    "text",
    [
        "",
        "[]",
        "null",
        '{"heat":80}',
        VALID[:-1],
        VALID + VALID,
        "extra " + VALID,
        '{"heat":99,' + VALID[1:],
        *(
            json.dumps(DECISION | change)
            for change in [
                {"heat": True},
                {"fan": 101},
                {"drum": -1},
                {"heat": 20.5},
                {"drop": "false"},
                {"event": "fc_start"},
                {"ask": []},
                {"reasoning": " "},
                {"ask": "x" * 121},
                {"reasoning": "x" * 241},
                {"other": 1},
            ]
        ),
    ],
)
async def test_invalid_decision(agent, text):
    agent._client.messages.create.return_value = response(text)
    assert await agent._call_llm([]) is LiveFailure.PARSE


@pytest.mark.parametrize("suppress_cancel", [True, False])
async def test_timeout_even_if_late_response_is_complete(agent, monkeypatch, suppress_cancel):
    async def delayed(**_kwargs):
        try:
            await asyncio.sleep(5)
        except asyncio.CancelledError:
            if not suppress_cancel:
                raise
        return response()

    monkeypatch.setattr(live, "LIVE_TIMEOUT", 0.01)
    agent._client.messages.create.side_effect = delayed
    assert await asyncio.wait_for(agent._call_llm([]), 1) is LiveFailure.TIMEOUT
    agent._client.messages.create.assert_awaited_once()


async def run_cycles(agent, monkeypatch, count):
    sleep = AsyncMock(side_effect=[None] * (count - 1) + [asyncio.CancelledError()])
    monkeypatch.setattr(
        live,
        "asyncio",
        MagicMock(wraps=asyncio, sleep=sleep, CancelledError=asyncio.CancelledError),
    )
    with pytest.raises(asyncio.CancelledError):
        await agent._loop()


async def test_mixed_failures_fallback_and_success_reset(agent, monkeypatch, caplog):
    alerts = []
    agent._state.event_bus.on(SafetyAlertEvent, alerts.append)
    agent._client.messages.create.side_effect = [
        TimeoutError("private"),
        response("private"),
        response(),
        anthropic.APIConnectionError(message="private", request=MagicMock()),
        response(stop="max_tokens"),
        RuntimeError("private"),
    ]
    await run_cycles(agent, monkeypatch, 7)
    assert agent._client.messages.create.await_count == 6
    assert agent.mode == AIMode.OFF
    assert agent._resume_blocked
    status = agent.get_status()
    assert status["consecutive_auto_failures"] == 3
    assert status["last_suggestion"] is None
    assert "internal error" in status["fallback_reason"]
    assert len(alerts) == 1 and status["fallback_reason"] in alerts[0].message
    transcript = str(agent.get_transcript())
    for reason in ("timeout", "parsing", "API error", "token limit", "internal error"):
        assert reason in transcript
    assert "private" not in transcript + str(status) + caplog.text
    agent._state._safety_monitor.reset_watchdog.assert_called_once()
    agent._state._safety_monitor.set_watchdog_enforced.assert_called_once_with(False)
    agent._state._heating_manager.start.assert_awaited_once_with(40)
    assert agent._state.driver.state["HP"] == 40


@pytest.mark.parametrize("change", ["override", "stop", "session", "link", "gap", "reconnect", "mode"])
async def test_in_flight_change_discards_decision(agent, monkeypatch, change):
    async def changed(**_kwargs):
        state = agent._state
        if change == "override":
            await agent.notify_operator_override(heat=10)
        elif change == "stop":
            agent.block_auto_resume()
        elif change == "session":
            state.roast_session = RoastSession.start(state.event_bus, 180.0)
        elif change == "link":
            state._monitor.connection_lost = True
        elif change == "reconnect":
            state.driver.connection_generation += 1
        elif change == "gap":
            state.roast_session.connection_events.append({})
        else:
            await agent.set_mode(AIMode.SUGGEST)
        return response()

    agent._client.messages.create.side_effect = changed
    await run_cycles(agent, monkeypatch, 1)
    agent._client.messages.create.assert_awaited_once()
    agent._state._safety_monitor.reset_watchdog.assert_not_called()
    agent._state._heating_manager.start.assert_not_awaited()
    assert agent.last_suggestion is None
    assert agent._link_paused == (change == "link")


async def test_publication_failure_counts_toward_fallback(agent, monkeypatch, caplog):
    agent._client.messages.create.return_value = response()
    agent._publish_transcript_entry = AsyncMock(side_effect=RuntimeError("private"))
    await run_cycles(agent, monkeypatch, 3)
    assert agent.mode == AIMode.OFF
    assert "internal error" in agent.get_status()["fallback_reason"]
    agent._state._safety_monitor.reset_watchdog.assert_not_called()
    assert "private" not in caplog.text


async def test_stop_during_apply_prevents_remaining_writes(agent, monkeypatch):
    agent._client.messages.create.return_value = response()
    agent._state._heating_manager.start.side_effect = lambda _heat: agent.block_auto_resume()
    driver = agent._state.driver
    initial = driver.state
    await run_cycles(agent, monkeypatch, 1)
    assert all(driver.state[key] == initial[key] for key in ("HP", "FC", "RC"))
    agent._state._safety_monitor.reset_watchdog.assert_not_called()


async def test_token_limit_preserves_zero_heat_guard(agent, monkeypatch):
    agent._client.messages.create.return_value = response(stop="max_tokens")
    driver = agent._state.driver
    await driver.set_heat(50)
    driver._sim_state.bt = 240
    await run_cycles(agent, monkeypatch, 1)
    assert driver.state["HP"] == 0
    assert agent.get_status()["last_failure"] == LiveFailure.LIMIT.value
    agent._state._safety_monitor.reset_watchdog.assert_not_called()
