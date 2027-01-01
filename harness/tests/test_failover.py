"""Tests for automatic provider failover (router.resolve_failover + scheduler dispatch)."""
import json
import os
import subprocess

import pytest

import machine as MC
import router
import scheduler as SC
import t3_usage as T3U
import web as W

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))

PRIMARY = "provider: antigravity\nmodel: gemini-4-neon\neffort: high\n"
FALLBACK = "fallback_provider: claudeAgent\nfallback_model: claude-opus-5-6\nfallback_effort: max\n"


class Workspace:
    def __init__(self, root):
        self.root = str(root)
        env = dict(os.environ, DAIS_HOME=self.root)
        for args in (["init", self.root], ["scaffold", "app", "--template", "coding"]):
            subprocess.run([os.path.join(REPO, "dais"), *args], env=env, check=True, capture_output=True)
        self.conn = MC.open_db(os.path.join(self.root, "dais.db"))
        machine = MC.load(router._machine_for(self.root, "app"))
        self.task = MC.create_task(self.conn, machine, "app", "Build it", state="ready", priority="high")

    def path(self, *parts):
        return os.path.join(self.root, *parts)

    def persona(self, role="engineer"):
        return self.path("projects", "app", "agents", role + ".md")

    def role(self, frontmatter, role="engineer"):
        with open(self.persona(role), "w", encoding="utf-8") as fh:
            fh.write(f"---\n{frontmatter}---\n# {role}\n")

    def append(self, text, *parts):
        with open(self.path(*parts), "a", encoding="utf-8") as fh:
            fh.write("\n" + text)

    def run(self, provider, status="capped", ago=5):
        self.conn.execute(
            "INSERT INTO runs(project, agent, status, provider, started_at, ended_at) "
            "VALUES('other', 'x', ?, ?, datetime('now', ?), datetime('now'))",
            (status, provider, f"-{ago} minutes"))
        self.conn.commit()

    def setup(self, role="engineer"):
        return router.agent_setup(self.root, "app", role)

    def plan(self, **kw):
        kw.setdefault("include_prompts", False)
        return SC.plan_dispatch(self.root, conn=self.conn, **kw)


@pytest.fixture
def ws(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIS_HOME", str(tmp_path / "ws"))
    return Workspace(tmp_path / "ws")


@pytest.fixture
def usage(monkeypatch):
    """usage(antigravity=12, claudeAgent=3): fake live quota at those remaining percentages."""
    def set_usage(**remaining):
        providers = []
        for pid, pct in remaining.items():
            status = T3U._quota_status(pct, 10.0)
            providers.append({
                "id": pid, "label": T3U.PROVIDER_LABELS[pid], "status": status,
                "w5h": {"budget": None}, "today": {"budget": None},
                "quota": {"status": status, "floor_pct": 10.0, "buckets": [{
                    "label": "5h", "remaining_pct": float(pct), "status": status,
                    "expired": False, "reset_in_s": 3600}]},
            })
        monkeypatch.setattr(T3U, "read_usage", lambda *a, **k: {
            "available": True, "providers": providers, "totals": {}})
    return set_usage


def selection(plan):
    assert len(plan["assignments"]) == 1, plan["notes"]
    ms = plan["assignments"][0]["modelSelection"]
    return ms["instanceId"], ms["model"], ms["options"]


ON_PRIMARY = ("antigravity", "gemini-4-neon", {"thought_level": "high"})
ON_FALLBACK = ("claudeAgent", "claude-opus-5-6", {"effort": "max"})


# --- dispatch ---------------------------------------------------------------

def test_healthy_primary_dispatches_normally(ws, usage):
    ws.role(PRIMARY + FALLBACK + "failover_at: near\n")
    usage(antigravity=80, claudeAgent=80)
    plan = ws.plan()
    assert selection(plan) == ON_PRIMARY
    assert "failover" not in plan["assignments"][0]
    assert not any("failover" in n for n in plan["notes"])


def test_fails_over_when_primary_quota_is_below_the_floor(ws, usage):
    ws.role(PRIMARY + FALLBACK)
    usage(antigravity=4, claudeAgent=80)
    before = open(ws.persona()).read()
    plan = ws.plan()
    assert selection(plan) == ON_FALLBACK
    fo = plan["assignments"][0]["failover"]
    assert fo["summary"] == "failover: antigravity(capped) -> claudeAgent/claude-opus-5-6"
    assert fo["from"] == {"provider": "antigravity", "model": "gemini-4-neon", "status": "capped"}
    assert "4% remaining" in fo["reason"]
    assert any(fo["summary"] in n for n in plan["notes"])
    assert open(ws.persona()).read() == before


def test_fails_over_on_a_recent_capped_run_and_returns_after_a_success(ws):
    ws.role(PRIMARY + FALLBACK)
    ws.run("antigravity", ago=10)
    assert selection(ws.plan()) == ON_FALLBACK
    ws.run("antigravity", status="succeeded", ago=2)
    assert selection(ws.plan()) == ON_PRIMARY


@pytest.mark.parametrize("failover_at,expected", [
    ("failover_at: near\n", ON_FALLBACK),
    ("failover_at: capped\n", ON_PRIMARY),
    ("", ON_PRIMARY),
])
def test_near_only_fails_over_when_configured(ws, usage, failover_at, expected):
    ws.role(PRIMARY + FALLBACK + failover_at)
    usage(antigravity=12, claudeAgent=80)
    plan = ws.plan()
    assert selection(plan) == expected
    if expected is ON_FALLBACK:
        assert plan["assignments"][0]["failover"]["summary"] == (
            "failover: antigravity(near) -> claudeAgent/claude-opus-5-6")


def test_near_primary_keeps_running_when_the_fallback_is_capped(ws, usage):
    ws.role(PRIMARY + FALLBACK + "failover_at: near\n")
    usage(antigravity=12, claudeAgent=2)
    assert selection(ws.plan()) == ON_PRIMARY


def test_both_capped_cools_down(ws, usage):
    ws.role(PRIMARY + FALLBACK)
    usage(antigravity=80, claudeAgent=2)
    ws.run("antigravity")
    plan = ws.plan()
    assert plan["assignments"] == []
    note = next(n for n in plan["notes"] if "app/engineer" in n)
    assert note.startswith("cooling — app/engineer (antigravity hit cap <90m")
    assert "fallback claudeAgent capped too" in note


def test_capped_primary_without_a_fallback_cools_down_as_before(ws):
    ws.role(PRIMARY)
    ws.run("antigravity")
    plan = ws.plan()
    assert "engineer" not in [a["role"] for a in plan["assignments"]]
    assert "cooling — app/engineer (antigravity hit cap <90m)" in plan["notes"]


def test_provider_budget_near_and_over(ws, monkeypatch):
    ws.role(PRIMARY + FALLBACK + "failover_at: near\n")
    for spent, status in ((95, "near"), (100, "capped")):
        budget = {"unit": "tokens", "limit": 100, "spent": spent, "pct": float(spent),
                  "over": spent >= 100, "status": "over" if spent >= 100 else "near"}
        monkeypatch.setattr(T3U, "read_usage", lambda *a, **k: {"available": True, "totals": {}, "providers": [{
            "id": "antigravity", "label": "Antigravity", "status": budget["status"],
            "w5h": {"budget": budget}, "today": {"budget": None}, "quota": None}]})
        fo = ws.plan()["assignments"][0]["failover"]
        assert fo["from"]["status"] == status
        assert "5h" in fo["reason"]


# --- config resolution ------------------------------------------------------

def test_workspace_and_project_defaults_and_opt_out(ws):
    ws.role(PRIMARY)
    assert ws.setup()["fallback_provider"] == ""
    assert ws.setup()["failover_at"] == "capped"

    ws.append("fallback_provider: claude\nfailover_at: near\n", "dais.yaml")
    s = ws.setup()
    assert (s["fallback_provider"], s["fallback_model"], s["failover_at"]) == (
        "claudeAgent", "claude-opus-5-6", "near")

    ws.append("fallback_provider: codex\nfallback_model: some-codex-model\n", "projects", "app", "project.yaml")
    assert (ws.setup()["fallback_provider"], ws.setup()["fallback_model"]) == ("codex", "some-codex-model")

    # A role that picks another provider must not inherit the codex model id.
    ws.role(PRIMARY + "fallback_provider: opencode\n")
    assert (ws.setup()["fallback_provider"], ws.setup()["fallback_model"]) == ("opencode", "")

    ws.role(PRIMARY + "fallback_provider: none\n")
    assert ws.setup()["fallback_provider"] == ""


def test_primary_options_do_not_leak_and_effort_carries_over(ws):
    ws.role(PRIMARY + "options: contextWindow=1m\neffort_by_priority: high=low\n"
            "fallback_provider: claudeAgent\n")
    ws.run("antigravity")
    assert selection(ws.plan()) == ("claudeAgent", "claude-opus-5-6", {"effort": "low"})


def test_same_provider_fallback_never_applies(ws, usage):
    ws.role(PRIMARY + "fallback_provider: antigravity\nfallback_model: other\nfailover_at: near\n")
    usage(antigravity=12)
    assert selection(ws.plan()) == ON_PRIMARY


# --- visibility -------------------------------------------------------------

def test_dispatch_records_failover_in_payload_run_log_and_journal(ws, monkeypatch):
    ws.role(PRIMARY + FALLBACK)
    ws.run("antigravity")
    SC.save_t3_config("http://t3.invalid/hook")
    posted = []
    monkeypatch.setattr(SC, "_post_webhook", lambda url, payload, secret="": (posted.append(payload), (200, ""))[1])
    res = SC.dispatch_tick(ws.root)
    summary = "failover: antigravity(capped) -> claudeAgent/claude-opus-5-6"

    assert res["status"] == "dispatched"
    assert posted[0]["assignment"]["failover"]["summary"] == summary
    assert posted[0]["assignment"]["modelSelection"]["instanceId"] == "claudeAgent"
    packet = json.load(open(posted[0]["dispatch_file"], encoding="utf-8"))
    assert packet["assignment"]["failover"]["summary"] == summary

    rid = res["dispatched"][0]["run_id"]
    run = ws.conn.execute("SELECT provider, model, activity FROM runs WHERE id=?", (rid,)).fetchone()
    assert (run["provider"], run["model"]) == ("claudeAgent", "claude-opus-5-6")
    assert summary in run["activity"]
    event = ws.conn.execute("SELECT message FROM run_events WHERE run_id=?", (rid,)).fetchone()
    assert summary in event["message"]
    assert summary in open(ws.path("projects", ".watch.log"), encoding="utf-8").read()

    # The fallback run caps too: the role waits instead of bouncing between providers.
    ws.conn.execute("UPDATE runs SET status='capped', ended_at=datetime('now') WHERE id=?", (rid,))
    ws.conn.commit()
    assert SC.dispatch_tick(ws.root)["status"] == "idle"
    assert len(posted) == 1


def test_unregistered_run_prompt_reports_the_fallback_provider(ws):
    """Otherwise dais_run_start would credit the run to the capped primary and end its cooldown."""
    ws.role(PRIMARY + FALLBACK)
    assert 'provider="' not in ws.plan(include_prompts=True)["assignments"][0]["prompt"]
    ws.run("antigravity")
    prompt = ws.plan(include_prompts=True)["assignments"][0]["prompt"]
    assert 'provider="claudeAgent", model="claude-opus-5-6"' in prompt


def test_plan_and_dry_run_output_show_failover(ws, capsys):
    ws.role(PRIMARY + FALLBACK)
    ws.run("antigravity")
    summary = "failover: antigravity(capped) -> claudeAgent/claude-opus-5-6"
    assert SC.main(["tick", "--dry-run"]) == 0
    assert f"[{summary}]" in capsys.readouterr().out
    assert SC.main(["plan"]) == 0
    assert json.loads(capsys.readouterr().out)["assignments"][0]["failover"]["summary"] == summary


def test_snapshot_exposes_failover_only_while_active(ws):
    ws.role(PRIMARY + FALLBACK)
    role = W.snapshot_json(ws.root)["projects"][0]["roles"]["engineer"]
    assert "failover" not in role
    ws.run("antigravity")
    snap = W.snapshot_json(ws.root)
    role = snap["projects"][0]["roles"]["engineer"]
    assert role["provider"] == "antigravity"
    assert role["failover"]["to"]["provider"] == "claudeAgent"
    assert snap["cooling"] == ["antigravity"]


# --- lint -------------------------------------------------------------------

def test_lint_accepts_valid_fallback(ws):
    ws.role(PRIMARY + FALLBACK + "failover_at: near\n")
    errors, warnings = router.lint_project(ws.root, "app")
    assert errors == []
    assert not any("fallback" in w or "failover" in w for w in warnings)


@pytest.mark.parametrize("config,message", [
    ("fallback_provider: not a provider\n", "invalid fallback_provider"),
    (FALLBACK.replace("max", "huge"), "invalid fallback_effort 'huge'"),
    (FALLBACK + "failover_at: soon\n", "invalid failover_at 'soon'"),
])
def test_lint_rejects_invalid_fallback_values(ws, capsys, config, message):
    ws.role(PRIMARY + config)
    assert any(message in e for e in router.lint_project(ws.root, "app")[0])
    assert router.lint(ws.root, "app") == 1


def test_lint_checks_project_and_workspace_defaults(ws, capsys):
    ws.append("failover_at: soon\n", "projects", "app", "project.yaml")
    assert any("project.yaml: invalid failover_at" in e for e in router.lint_project(ws.root, "app")[0])
    ws.append("fallback_effort: huge\n", "dais.yaml")
    assert router.lint(ws.root) == 1
    assert "dais.yaml: invalid fallback_effort 'huge'" in capsys.readouterr().out


@pytest.mark.parametrize("config,message", [
    ("fallback_provider: my-custom-instance\n", "not a built-in T3 provider"),
    ("fallback_provider: antigravity\n", "can never fail over"),
    ("fallback_model: claude-opus-5-6\n", "no effect without a fallback_provider"),
])
def test_lint_warns_on_suspicious_fallback(ws, config, message):
    ws.role(PRIMARY + config)
    errors, warnings = router.lint_project(ws.root, "app")
    assert errors == []
    assert any(message in w for w in warnings)


@pytest.mark.parametrize("fallback_provider,expected_norm", [
    ("antigravity", "antigravity"),
    ("google", "antigravity"),
    ("codex", "codex"),
    ("openai", "codex"),
])
def test_lint_warns_on_non_claude_fallback_without_model(ws, fallback_provider, expected_norm):
    ws.role(f"provider: claudeAgent\nmodel: claude-opus-5-6\nfallback_provider: {fallback_provider}\n")
    errors, warnings = router.lint_project(ws.root, "app")
    assert errors == []
    assert any(
        f"role 'engineer': fallback_provider '{expected_norm}' has no fallback_model" in w
        for w in warnings
    )


def test_lint_non_claude_fallback_with_explicit_or_inherited_model_has_no_warning(ws):
    ws.role("provider: claudeAgent\nmodel: claude-opus-5-6\n"
            "fallback_provider: antigravity\nfallback_model: gemini-4-neon\n")
    errors, warnings = router.lint_project(ws.root, "app")
    assert errors == []
    assert not any("has no fallback_model" in w for w in warnings)

    # Claude fallback defaults to claude-opus-5-6, so omitting fallback_model is clean.
    ws.role(PRIMARY + "fallback_provider: claudeAgent\n")
    errors, warnings = router.lint_project(ws.root, "app")
    assert errors == []
    assert not any("has no fallback_model" in w for w in warnings)

    # Inheriting fallback_model from a matching-provider project.yaml is clean;
    # switching to a different non-Claude provider drops that model and warns.
    ws.append("fallback_provider: antigravity\nfallback_model: gemini-4-neon\n", "projects", "app", "project.yaml")
    ws.role("provider: claudeAgent\nmodel: claude-opus-5-6\nfallback_provider: antigravity\n")
    errors, warnings = router.lint_project(ws.root, "app")
    assert errors == []
    assert not any("has no fallback_model" in w for w in warnings)

    ws.role("provider: claudeAgent\nmodel: claude-opus-5-6\nfallback_provider: codex\n")
    errors, warnings = router.lint_project(ws.root, "app")
    assert errors == []
    assert any("role 'engineer': fallback_provider 'codex' has no fallback_model" in w for w in warnings)


def test_lint_warns_on_project_and_workspace_non_claude_fallback_without_model(ws, capsys):
    ws.append("fallback_provider: codex\n", "projects", "app", "project.yaml")
    errors, warnings = router.lint_project(ws.root, "app")
    assert errors == []
    assert any("project.yaml: fallback_provider 'codex' has no fallback_model" in w for w in warnings)

    ws.append("fallback_provider: antigravity\n", "dais.yaml")
    assert router.lint(ws.root) == 0
    assert "dais.yaml: fallback_provider 'antigravity' has no fallback_model" in capsys.readouterr().out
