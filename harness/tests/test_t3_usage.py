import json
import os
import sqlite3
import sys
from datetime import datetime, timedelta, timezone

import pytest

HARNESS = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if HARNESS not in sys.path:
    sys.path.insert(0, HARNESS)

import machine as MC
import mcp_server as MCP
import router
import scheduler as SC
import t3_usage as T3U
import web


def _make_fake_t3(tmp_path):
    udir = tmp_path / "t3_userdata"
    udir.mkdir()
    db = sqlite3.connect(str(udir / "statev2.sqlite"))
    db.executescript("""
        CREATE TABLE orchestration_v2_projection_provider_turns (
            provider_turn_id TEXT PRIMARY KEY,
            thread_id TEXT,
            provider_thread_id TEXT,
            node_id TEXT,
            run_attempt_id TEXT,
            ordinal INTEGER,
            status TEXT,
            started_at TEXT,
            completed_at TEXT,
            payload_json TEXT
        );
        CREATE TABLE orchestration_v2_projection_run_attempts (
            attempt_id TEXT PRIMARY KEY,
            thread_id TEXT,
            run_id TEXT,
            provider_instance_id TEXT,
            provider_turn_id TEXT
        );
        CREATE TABLE orchestration_v2_projection_runs (
            run_id TEXT PRIMARY KEY,
            thread_id TEXT,
            provider_instance_id TEXT
        );
        CREATE TABLE orchestration_v2_projection_provider_threads (
            provider_thread_id TEXT PRIMARY KEY,
            thread_id TEXT,
            provider_instance_id TEXT
        );
    """)
    now = datetime.now(timezone.utc)
    # Recent and also today: in the first minutes after 00:00 UTC, 20 minutes ago was yesterday.
    utc_midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    t_recent = max(now - timedelta(minutes=20), utc_midnight).strftime("%Y-%m-%dT%H:%M:%SZ")
    t_earlier_today = now.replace(hour=0, minute=5, second=0, microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")
    t_two_days = (now - timedelta(days=2)).strftime("%Y-%m-%dT%H:%M:%SZ")
    t_running = (now - timedelta(minutes=2)).strftime("%Y-%m-%dT%H:%M:%SZ")

    # 1. Recent completed Claude turn (within 5h)
    db.execute(
        "INSERT INTO orchestration_v2_projection_provider_threads VALUES('pth-1','th-claude','claudeAgent')"
    )
    db.execute(
        "INSERT INTO orchestration_v2_projection_provider_turns VALUES(?,?,?,?,?,?,?,?,?,?)",
        (
            "pt-1", "th-claude", "pth-1", "n1", "att-1", 1, "completed", t_recent, t_recent,
            json.dumps({
                "model": "claude-opus-5-6",
                "turnTokenUsage": {
                    "inputTokens": 2_000_000,
                    "cachedInputTokens": 1_800_000,
                    "cacheCreationTokens": 100_000,
                    "outputTokens": 20_000,
                    "reasoningTokens": 5_000,
                },
            }),
        ),
    )
    # 2. Recent completed Antigravity turn + 1 running turn
    db.execute(
        "INSERT INTO orchestration_v2_projection_provider_threads VALUES('pth-2','th-agy','antigravity')"
    )
    db.execute(
        "INSERT INTO orchestration_v2_projection_provider_turns VALUES(?,?,?,?,?,?,?,?,?,?)",
        (
            "pt-2", "th-agy", "pth-2", "n2", "att-2", 1, "completed", t_recent, t_recent,
            json.dumps({
                "model": "gemini-4-neon-high",
                "turnTokenUsage": {
                    "inputTokens": 500_000,
                    "cachedInputTokens": 450_000,
                    "cacheCreationTokens": 0,
                    "outputTokens": 10_000,
                    "reasoningTokens": 2_000,
                },
            }),
        ),
    )
    db.execute(
        "INSERT INTO orchestration_v2_projection_provider_turns VALUES(?,?,?,?,?,?,?,?,?,?)",
        ("pt-3", "th-agy", "pth-2", "n3", "att-3", 2, "running", t_running, None, "{}"),
    )
    # 3. Turn from 2 days ago (counts in 7d, not today/5h)
    db.execute(
        "INSERT INTO orchestration_v2_projection_provider_turns VALUES(?,?,?,?,?,?,?,?,?,?)",
        (
            "pt-4", "th-claude", "pth-1", "n4", "att-4", 2, "completed", t_two_days, t_two_days,
            json.dumps({
                "model": "claude-opus-5-6",
                "turnTokenUsage": {
                    "inputTokens": 1_000_000,
                    "cachedInputTokens": 900_000,
                    "cacheCreationTokens": 0,
                    "outputTokens": 10_000,
                    "reasoningTokens": 0,
                },
            }),
        ),
    )
    db.commit()
    db.close()

    rates = {
        "document": {
            "vertex_ai/claude-opus-5-6": {
                "input_cost_per_token": 4e-6,
                "output_cost_per_token": 2e-5,
                "cache_read_input_token_cost": 2e-7,
                "cache_creation_input_token_cost": 5e-6,
            },
            "perplexity/google/gemini-4-neon": {
                "input_cost_per_token": 4e-6,
                "output_cost_per_token": 2e-5,
                "cache_read_input_token_cost": 2e-7,
            },
        }
    }
    (udir / "usage-model-rates.json").write_text(json.dumps(rates), encoding="utf-8")
    T3U.clear_cache()
    return udir


def _make_ws(tmp_path, extra_yaml=""):
    ws = tmp_path / "ws"
    (ws / "projects" / "demo" / "agents").mkdir(parents=True)
    (ws / "dais.yaml").write_text(
        "workspace: test-ws\nfounder: Jack\nparallel: 4\n" + extra_yaml,
        encoding="utf-8",
    )
    (ws / "projects" / "demo" / "project.yaml").write_text(
        "company: DemoCo\nmachine: coding\n",
        encoding="utf-8",
    )
    (ws / "projects" / "demo" / "agents" / "engineer.md").write_text(
        "---\nprovider: claudeAgent\nmodel: claude-opus-5-6\ntrigger: reactive\nprec: 10\nisolation: scratch\n---\nBuild.\n",
        encoding="utf-8",
    )
    (ws / "projects" / "demo" / "agents" / "lead.md").write_text(
        "---\nprovider: antigravity\nmodel: gemini-4-neon\ntrigger: every:1h\nprec: 20\nisolation: scratch\n---\nLead.\n",
        encoding="utf-8",
    )
    conn = MC.open_db(str(ws / "dais.db"))
    schema = os.path.join(HARNESS, "schema.sql")
    if os.path.exists(schema):
        conn.executescript(open(schema, encoding="utf-8").read())
    # Apply migrations up to latest
    mig_dir = os.path.join(HARNESS, "migrations")
    for f in sorted(os.listdir(mig_dir)):
        if f.endswith(".sql"):
            try:
                conn.executescript(open(os.path.join(mig_dir, f), encoding="utf-8").read())
            except sqlite3.OperationalError:
                pass
    conn.close()
    return ws


def test_read_usage_windows_and_pricing(tmp_path, monkeypatch):
    udir = _make_fake_t3(tmp_path)
    ws = _make_ws(tmp_path, "provider_5h_budget: claudeAgent=1.5M, antigravity=5M\n")
    monkeypatch.setenv("DAIS_T3_USERDATA", str(udir))
    monkeypatch.setattr(T3U, "read_antigravity_quota", lambda **kw: None)
    monkeypatch.setattr(T3U, "read_claude_quota", lambda **kw: None)
    T3U.clear_cache()

    snap = T3U.read_usage(root=str(ws), days=7, use_cache=False)
    assert snap["available"] is True
    assert snap["active_turns"] == 1
    provs = {p["id"]: p for p in snap["providers"]}
    assert "claudeAgent" in provs and "antigravity" in provs

    cl = provs["claudeAgent"]
    assert cl["w5h"]["total_tokens"] == 2_020_000
    assert cl["w5h"]["cache_hit_pct"] == 90
    # Cost: 100k uncached * 4e-6 (0.40) + 1.8M cached * 2e-7 (0.36) + 100k create * 5e-6 (0.50) + 20k out * 2e-5 (0.40) = 1.66
    assert abs(cl["w5h"]["cost_usd"] - 1.66) < 0.01
    assert cl["w5h"]["budget"]["over"] is True
    assert cl["status"] == "over"
    assert cl["w7d"]["total_tokens"] == 3_030_000

    agy = provs["antigravity"]
    assert agy["active_turns"] == 1
    assert agy["w5h"]["total_tokens"] == 510_000
    assert agy["w5h"]["budget"]["over"] is False
    assert agy["status"] == "ok"


def test_scheduler_blocks_only_over_budget_provider(tmp_path, monkeypatch):
    udir = _make_fake_t3(tmp_path)
    ws = _make_ws(tmp_path, "provider_5h_budget: claudeAgent=1.5M, antigravity=5M\n")
    monkeypatch.setenv("DAIS_T3_USERDATA", str(udir))
    monkeypatch.setattr(T3U, "read_antigravity_quota", lambda **kw: None)
    monkeypatch.setattr(T3U, "read_claude_quota", lambda **kw: None)
    T3U.clear_cache()

    MCP.call_tool("dais_task_add", {"project": "demo", "title": "Build feature", "priority": "high"}, root=str(ws))
    plan = SC.plan_dispatch(str(ws), include_prompts=False)
    # claudeAgent (engineer) is over its 1.5M 5h cap, so scheduler excludes it and picks antigravity (lead) instead!
    assert any("Claude 5h limit reached" in n for n in plan["notes"])
    assert len(plan["assignments"]) == 1
    assert plan["assignments"][0]["role"] == "lead"
    assert plan["assignments"][0]["modelSelection"]["instanceId"] == "antigravity"


def test_run_end_hydrates_tokens_from_t3_thread(tmp_path, monkeypatch):
    udir = _make_fake_t3(tmp_path)
    ws = _make_ws(tmp_path)
    monkeypatch.setenv("DAIS_T3_USERDATA", str(udir))
    T3U.clear_cache()

    started = MCP.call_tool(
        "dais_run_start",
        {"project": "demo", "role": "engineer", "thread_id": "th-claude", "activity": "Working"},
        root=str(ws),
    )
    MCP.call_tool(
        "dais_run_end",
        {"run_id": started["run_id"], "status": "succeeded", "summary": "Done"},
        root=str(ws),
    )
    conn = MC.open_db(str(ws / "dais.db"))
    row = conn.execute(
        "SELECT input_tokens, cache_read_tokens, output_tokens, cost_usd, turns FROM runs WHERE id=?",
        (started["run_id"],),
    ).fetchone()
    conn.close()
    assert row["input_tokens"] == 3_000_000
    assert row["cache_read_tokens"] == 2_700_000
    assert row["output_tokens"] == 30_000
    assert row["turns"] == 2
    assert row["cost_usd"] is not None and row["cost_usd"] > 2.0


def test_web_snapshot_and_series_include_t3_usage(tmp_path, monkeypatch):
    udir = _make_fake_t3(tmp_path)
    ws = _make_ws(tmp_path, "daily_budget: 10M\n")
    monkeypatch.setenv("DAIS_T3_USERDATA", str(udir))
    T3U.clear_cache()

    snap = web.snapshot_json(str(ws))
    assert snap["t3_usage"]["available"] is True
    assert snap["t3_usage"]["totals"]["today"]["total_tokens"] == 2_530_000
    assert snap["budget"]["spent"] == 2_530_000
    assert snap["budget"]["over"] is False

    ser = web.series_json(str(ws), days=7)
    assert ser["usage_source"] == "t3"
    assert ser["tiles"]["tokens_today"] == 2_530_000
    assert "Claude" in ser["spend_by_role"]
    assert "Antigravity" in ser["spend_by_role"]


def test_live_provider_quotas_and_safety_floor(tmp_path, monkeypatch):
    import subprocess

    udir = _make_fake_t3(tmp_path)
    ws = _make_ws(tmp_path, "min_remaining_pct: 10\n")
    monkeypatch.setenv("DAIS_T3_USERDATA", str(udir))

    # 1. Mock Antigravity `agy usage --json` with Gemini 5h at 8% remaining (below 10% floor)
    future_iso = (datetime.now(timezone.utc) + timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%SZ")
    agy_file = tmp_path / "agy-usage.json"
    agy_file.write_text(json.dumps({
        "status": "SUCCESS",
        "command": {
            "name": "usage",
            "data": {
                "groups": [
                    {
                        "name": "Gemini Models",
                        "buckets": [
                            {"id": "gemini-weekly", "window": "weekly", "remaining_fraction": 0.85, "reset_time": future_iso},
                            {"id": "gemini-5h", "window": "5h", "remaining_fraction": 0.08, "reset_time": future_iso},
                        ],
                    }
                ]
            },
        },
    }), encoding="utf-8")
    monkeypatch.setenv("DAIS_AGY_QUOTA_FILE", str(agy_file))

    # 2. Run the real claude-quota-hook.py script with a live statusLine payload (72% left -> healthy!)
    claude_q = tmp_path / "claude-quota.json"
    monkeypatch.setenv("DAIS_CLAUDE_QUOTA_FILE", str(claude_q))
    future_epoch = int((datetime.now(timezone.utc) + timedelta(hours=3)).timestamp())
    hook_in = json.dumps({
        "model": {"display_name": "Opus 5.6"},
        "rate_limits": {
            "five_hour": {"used_percentage": 28.0, "resets_at": future_epoch},
            "seven_day": {"used_percentage": 15.0, "resets_at": future_epoch + 86400},
        },
    })
    p = subprocess.run(
        [sys.executable, os.path.join(HARNESS, "claude-quota-hook.py")],
        input=hook_in,
        text=True,
        capture_output=True,
        env={**os.environ, "DAIS_CLAUDE_QUOTA_FILE": str(claude_q)},
    )
    assert p.returncode == 0
    assert "5h 72% left" in p.stdout
    assert claude_q.is_file()

    T3U.clear_cache()
    snap = T3U.read_usage(root=str(ws), days=7, use_cache=False)
    provs = {pr["id"]: pr for pr in snap["providers"]}

    agy = provs["antigravity"]
    assert agy["quota"]["source"] == "agy_cli"
    assert agy["quota"]["min_remaining_pct"] == 8.0
    assert agy["quota"]["status"] == "over"
    assert agy["status"] == "over"

    cl = provs["claudeAgent"]
    assert cl["quota"]["source"] == "claude_statusline"
    assert cl["quota"]["min_remaining_pct"] == 72.0
    assert cl["quota"]["status"] == "ok"

    # Scheduler blocks antigravity (8% <= 10% floor) and still dispatches claudeAgent (72% left)!
    created = MCP.call_tool("dais_task_add", {"project": "demo", "title": "Ship fix", "priority": "high"}, root=str(ws))
    conn = MC.open_db(str(ws / "dais.db"))
    conn.execute("UPDATE tasks SET status='ready' WHERE id=?", (created["id"],))
    conn.commit()
    conn.close()
    plan = SC.plan_dispatch(str(ws), include_prompts=False)
    assert any("Antigravity 5h quota at 8% remaining" in n for n in plan["notes"])
    assert len(plan["assignments"]) == 1
    assert plan["assignments"][0]["role"] == "engineer"
    assert plan["assignments"][0]["modelSelection"]["instanceId"] == "claudeAgent"

    # 3. An expired Claude reset window does NOT falsely block
    past_epoch = int((datetime.now(timezone.utc) - timedelta(minutes=10)).timestamp())
    claude_q.write_text(json.dumps({
        "source": "claude_statusline",
        "updated_at": "2026-12-29T00:00:00Z",
        "rate_limits": {"five_hour": {"used_percentage": 99.0, "resets_at": past_epoch}},
    }), encoding="utf-8")
    T3U.clear_cache()
    q_exp = T3U.read_claude_quota(floor_pct=10.0)
    assert q_exp["buckets"][0]["expired"] is True
    assert q_exp["status"] == "ok"


def test_parse_claude_stream_rate_limit():
    stream = (
        '{"type":"system","subtype":"init"}\n'
        '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","unifiedWindows":'
        '{"five_hour":{"utilization":0.18,"resetsAt":1798579200},"seven_day":{"utilization":0.32,"resetsAt":1798822800}}}}\n'
        '{"type":"result","subtype":"success"}\n'
    )
    rl = T3U.parse_claude_stream_rate_limit(stream)
    assert rl == {
        "five_hour": {"used_percentage": 18.0, "resets_at": 1798579200},
        "seven_day": {"used_percentage": 32.0, "resets_at": 1798822800},
    }


def test_pending_approvals(tmp_path):
    dbp = tmp_path / "statev2.sqlite"
    conn = sqlite3.connect(str(dbp))
    conn.execute(
        "CREATE TABLE orchestration_v2_projection_runtime_requests ("
        "runtime_request_id TEXT, thread_id TEXT, kind TEXT, status TEXT, created_at TEXT)"
    )
    conn.execute(
        "INSERT INTO orchestration_v2_projection_runtime_requests VALUES "
        "('req-1', 'thr-live', 'command', 'pending', '2026-12-29T22:40:00Z'),"
        "('req-2', 'thr-done', 'command', 'resolved', '2026-12-29T22:30:00Z')"
    )
    conn.commit()
    conn.close()

    got = T3U.pending_approvals(db_path=str(dbp))
    assert list(got.keys()) == ["thr-live"]
    assert got["thr-live"]["kind"] == "command"
    assert got["thr-live"]["count"] == 1
    assert got["thr-live"]["request_id"] == "req-1"


