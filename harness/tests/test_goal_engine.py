"""End-to-end tests for the native Dais Goal Engine (PR 1 + PR 2 + PR 3):
  - metric_samples time-series & dais_metrics_set explicit numeric handling
  - tasks.meta freeze rule, cost_usd/has_spend derivation, conditional meta attests
  - atomic cross-project spawn_from_meta, initial-state & release-lane validation, overlap lock
  - advance_verified system sweeps, agent --verify hardening, _dep_open lineage fix
  - goal.json linter/bootstrap/diagnosis across 3 distinct company shapes
  - full GM bet lifecycle (proposed -> done), equal-window scoring, wake_key anti-loop,
    prompt banner, and web snapshot integration.
"""
import datetime as _dt
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HARNESS = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
REPO = os.path.dirname(HARNESS)
sys.path.insert(0, HARNESS)

import goal as GL
import machine as MC
import mcp_server as MCP
import router
import scheduler as SC
import t3_usage as T3U
import web as W


def _iso_env(root):
    iso = os.path.join(root, "_iso")
    return {
        "DAIS_DISPATCH_DIR": os.path.join(iso, "dispatch"),
        "DAIS_T3_CONFIG": os.path.join(iso, "t3.json"),
        "DAIS_WEB_TOKEN_FILE": os.path.join(iso, "web-token"),
        "DAIS_CLAUDE_QUOTA_FILE": os.path.join(iso, "claude-quota.json"),
        "DAIS_T3_USERDATA": os.path.join(iso, "t3-userdata"),
        "DAIS_AGY_DISABLE": "1",
        "DAIS_CLAUDE_PROBE_DISABLE": "1",
    }


def _run_dais(root, *args, check=True):
    env = dict(os.environ, **_iso_env(root), DAIS_HOME=root, NO_COLOR="1")
    return subprocess.run(
        [os.path.join(REPO, "dais"), *args],
        env=env,
        capture_output=True,
        text=True,
        check=check,
    )


def _sandbox():
    root = tempfile.mkdtemp(prefix="dais-goal-")
    _run_dais(root, "init", root)
    _run_dais(root, "scaffold", "acme-app", "--template", "coding", "--company", "Acme")
    _run_dais(root, "scaffold", "acme-growth", "--template", "marketing", "--company", "Acme")
    _run_dais(root, "scaffold", "acme-ops", "--template", "ops", "--company", "Acme")
    _run_dais(root, "scaffold", "acme-gm", "--template", "gm", "--company", "Acme")
    return root


class TestMetricSamples(unittest.TestCase):
    def setUp(self):
        self.root = _sandbox()
        self.conn = MC.open_db(os.path.join(self.root, "dais.db"))

    def tearDown(self):
        self.conn.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def test_explicit_numeric_records_samples_and_preserves_untouched_on_merge(self):
        r1 = MCP.call_tool("dais_metrics_set", {
            "project": "acme-ops",
            "metrics": [
                {"key": "signups_7d", "label": "Signups 7d", "value": "12", "numeric": 12, "n": 100, "unit": "count",
                 "observed_at": "2026-12-01T12:00:00Z", "headline": True},
                {"key": "target_cac", "label": "Target CAC", "value": "<= $25"},
            ],
        }, root=self.root)
        self.assertEqual(r1["samples_recorded"], 1)

        # Merge a second key; untouched signups_7d keeps numeric/n/unit/observed_at and is NOT re-sampled
        r2 = MCP.call_tool("dais_metrics_set", {
            "project": "acme-ops",
            "metrics": [
                {"key": "paid_subs", "label": "Paid Subs", "value": "Not connected"},
            ],
        }, root=self.root)
        self.assertEqual(r2["samples_recorded"], 0)
        by_key = {it["key"]: it for it in r2["metrics"]["items"]}
        self.assertEqual(by_key["signups_7d"]["numeric"], 12.0)
        self.assertEqual(by_key["signups_7d"]["n"], 100)
        self.assertEqual(by_key["signups_7d"]["unit"], "count")
        self.assertEqual(by_key["signups_7d"]["observed_at"], "2026-12-01 12:00:00")

        # Same numeric value at a NEW timestamp MUST still record a distinct sample
        r3 = MCP.call_tool("dais_metrics_set", {
            "project": "acme-ops",
            "metrics": [
                {"key": "signups_7d", "label": "Signups 7d", "value": "12", "numeric": 12,
                 "observed_at": "2026-12-02T12:00:00+00:00"},
            ],
        }, root=self.root)
        self.assertEqual(r3["samples_recorded"], 1)
        rows = self.conn.execute(
            "SELECT metric_key, num_value, n, unit, observed_at FROM metric_samples ORDER BY observed_at"
        ).fetchall()
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["unit"], "count")
        self.assertEqual(rows[1]["unit"], "count")  # preserved unit from prior item
        self.assertEqual(rows[1]["observed_at"], "2026-12-02 12:00:00")

        # Reject invalid numeric types (strings/bools)
        with self.assertRaises(ValueError):
            MCP.call_tool("dais_metrics_set", {
                "project": "acme-ops",
                "metrics": [{"key": "bad", "label": "Bad", "value": "5", "numeric": "5"}],
            }, root=self.root)
        with self.assertRaises(ValueError):
            MCP.call_tool("dais_metrics_set", {
                "project": "acme-ops",
                "metrics": [{"key": "bad", "label": "Bad", "value": "1", "numeric": True}],
            }, root=self.root)


class TestCoreMachinePrimitives(unittest.TestCase):
    def setUp(self):
        self.root = _sandbox()
        self.conn = MC.open_db(os.path.join(self.root, "dais.db"))
        self.gm_m = MC.load(MC.machine_for(self.root, "acme-gm"))

    def tearDown(self):
        self.conn.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def _valid_meta(self, cost_usd=0, target_metric="acme-ops/signups_7d", planned=None):
        return {
            "kind": "bet",
            "target_stage": "signups",
            "target_metric": target_metric,
            "semantics": "window",
            "hypothesis": "Improve onboarding flow to lift weekly signups",
            "scale_if": {"op": ">=", "value": 20},
            "kill_if": {"op": "<=", "value": 5},
            "min_sample": 10,
            "window_days": 14,
            "cost_usd": cost_usd,
            "planned_tasks": planned if planned is not None else [
                {"project": "acme-app", "title": "Build onboarding tweak", "priority": "high", "ready_when": ["done"]},
                {"project": "acme-growth", "title": "Publish onboarding post", "priority": "medium",
                 "depends_on_idx": 0, "ready_when": ["done"]},
            ],
        }

    def test_gm_machine_lints_cleanly_and_catches_e10_e11(self):
        errs, warns = MC.lint(self.gm_m)
        self.assertEqual(errs, [])
        self.assertEqual(warns, [])

        # E10: spawn_from_meta on yolo or non-human edge fails lint
        bad_yolo = json.loads(json.dumps(self.gm_m))
        for e in bad_yolo["edges"]:
            if "spawn_from_meta" in (e.get("effect") or {}):
                e["yolo"] = True
        errs, _ = MC.lint(bad_yolo)
        self.assertTrue(any("E10" in e for e in errs))

        # E11: system verify edge with undeclared check fails lint
        bad_sys = json.loads(json.dumps(self.gm_m))
        bad_sys["checks"].pop("plan_launched")
        errs, _ = MC.lint(bad_sys)
        self.assertTrue(any("E11" in e for e in errs))

    def test_meta_freeze_rule_and_spend_attest(self):
        tid = MC.create_task(self.conn, self.gm_m, "acme-gm", "Bet 1", meta=self._valid_meta(cost_usd=0))
        # Patchable while in initial state `proposed`
        MC.set_meta(self.conn, self.gm_m, tid, {"cost_usd": 25})
        task = MC.task_row(self.conn, tid)
        self.assertTrue(MC.parse_meta(task["meta"])["has_spend"])

        # Mismatched has_spend vs cost_usd rejected
        with self.assertRaises(ValueError):
            MC.set_meta(self.conn, self.gm_m, tid, {"cost_usd": 25, "has_spend": False})

        # Submit -> proposal_review freezes meta
        MC.fire(self.conn, self.gm_m, tid, "submit", "gm", home=self.root)
        with self.assertRaises(MC.GuardFailure):
            MC.set_meta(self.conn, self.gm_m, tid, {"hypothesis": "moved goalposts"})

        # Because cost_usd=25 (has_spend=True), approve demands attest:budget_ok
        with self.assertRaises(MC.GuardFailure):
            MC.fire(self.conn, self.gm_m, tid, "approve", "founder", ctx={"confirm": True}, home=self.root)

        # Founder reopens via request_changes -> proposed, sets cost_usd=0 -> attest lifted!
        MC.fire(self.conn, self.gm_m, tid, "request_changes", "founder",
                ctx={"notes": "make it organic $0"}, home=self.root)
        MC.set_meta(self.conn, self.gm_m, tid, {"cost_usd": 0})
        MC.fire(self.conn, self.gm_m, tid, "submit", "gm", home=self.root)
        res = MC.fire(self.conn, self.gm_m, tid, "approve", "founder", ctx={"confirm": True}, home=self.root)
        self.assertEqual(res["to"], "active")
        self.assertEqual(len(res["spawned"]), 2)

    def test_spawn_validation_blocks_release_lane_non_initial_and_cross_company(self):
        # 1. Non-initial state (`doing`) rejected on submit (arrival validation)
        bad_state = self._valid_meta(planned=[
            {"project": "acme-app", "title": "Skip gate", "initial": "doing"}
        ])
        t1 = MC.create_task(self.conn, self.gm_m, "acme-gm", "Bad state bet", meta=bad_state)
        with self.assertRaises(MC.GuardFailure):
            MC.fire(self.conn, self.gm_m, t1, "submit", "gm", home=self.root)

        # 2. Release-lane initial state (`release_open`) rejected
        bad_rel = self._valid_meta(planned=[
            {"project": "acme-app", "title": "Sneak release", "initial": "release_open"}
        ])
        t2 = MC.create_task(self.conn, self.gm_m, "acme-gm", "Bad rel bet", meta=bad_rel)
        with self.assertRaises(MC.GuardFailure):
            MC.fire(self.conn, self.gm_m, t2, "submit", "gm", home=self.root)

        # 3. Cross-company target rejected
        _run_dais(self.root, "scaffold", "other-app", "--template", "coding", "--company", "OtherCo")
        bad_co = self._valid_meta(planned=[
            {"project": "other-app", "title": "Wrong company"}
        ])
        t3 = MC.create_task(self.conn, self.gm_m, "acme-gm", "Wrong co bet", meta=bad_co)
        with self.assertRaises(MC.GuardFailure):
            MC.fire(self.conn, self.gm_m, t3, "submit", "gm", home=self.root)

    def test_atomic_rollback_on_second_child_failure(self):
        tid = MC.create_task(self.conn, self.gm_m, "acme-gm", "Atomic bet", meta=self._valid_meta())
        MC.fire(self.conn, self.gm_m, tid, "submit", "gm", home=self.root)

        orig_create = MC.create_task
        calls = {"n": 0}

        def _flaky_create(*args, **kwargs):
            calls["n"] += 1
            if calls["n"] == 2:
                raise RuntimeError("simulated disk error on child #2")
            return orig_create(*args, **kwargs)

        MC.create_task = _flaky_create
        try:
            with self.assertRaises(RuntimeError):
                MC.fire(self.conn, self.gm_m, tid, "approve", "founder", ctx={"confirm": True}, home=self.root)
        finally:
            MC.create_task = orig_create

        # Rollback must leave 0 tasks in acme-app/acme-growth and bet still in proposal_review
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM tasks WHERE project IN ('acme-app','acme-growth')").fetchone()[0], 0)
        self.assertEqual(self.conn.execute("SELECT status FROM tasks WHERE id=?", (tid,)).fetchone()[0], "proposal_review")
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM task_links WHERE parent_id=?", (tid,)).fetchone()[0], 0)

    def test_overlap_lock_and_no_double_spawn(self):
        t1 = MC.create_task(self.conn, self.gm_m, "acme-gm", "Bet A", meta=self._valid_meta())
        MC.fire(self.conn, self.gm_m, t1, "submit", "gm", home=self.root)
        MC.fire(self.conn, self.gm_m, t1, "approve", "founder", ctx={"confirm": True}, home=self.root)

        # Second bet on same target_metric blocked at approve unless force_overlap=True
        t2 = MC.create_task(self.conn, self.gm_m, "acme-gm", "Bet B", meta=self._valid_meta())
        MC.fire(self.conn, self.gm_m, t2, "submit", "gm", home=self.root)
        with self.assertRaises(MC.GuardFailure):
            MC.fire(self.conn, self.gm_m, t2, "approve", "founder", ctx={"confirm": True}, home=self.root)

        # Founder override succeeds
        res = MC.fire(self.conn, self.gm_m, t2, "approve", "founder",
                      ctx={"confirm": True, "force_overlap": True}, home=self.root)
        self.assertEqual(res["to"], "active")

        # Re-entering proposal_review on an already-spawned bet cannot double-spawn
        self.conn.execute("UPDATE tasks SET status='proposal_review' WHERE id=?", (t1,))
        self.conn.commit()
        with self.assertRaises(MC.GuardFailure):
            MC.fire(self.conn, self.gm_m, t1, "approve", "founder", ctx={"confirm": True}, home=self.root)

    def test_agent_cannot_override_declared_check_and_mcp_refuses_system(self):
        m = {
            "name": "strict",
            "entry": "open",
            "roles": {"founder": {"human": True}, "worker": {"access": "edit"}},
            "states": {"open": {"initial": True}, "done": {"terminal": True}},
            "checks": {"always_false": "exit 1"},
            "edges": [
                {"from": "open", "to": "done", "by": "worker", "verb": "finish", "guards": ["verify:always_false"]},
                {"from": "open", "to": "done", "by": "founder", "verb": "force_done", "guards": ["verify:always_false"]},
            ],
        }
        tid = MC.create_task(self.conn, m, "acme-app", "Strict check")
        # Agent passing --verify MUST fail when check command is declared
        with self.assertRaises(MC.GuardFailure):
            MC.fire(self.conn, m, tid, "finish", "worker", ctx={"verifiers": {"always_false": True}}, home=self.root)
        # Founder keeps explicit override
        res = MC.fire(self.conn, m, tid, "force_done", "founder", ctx={"verifiers": {"always_false": True}}, home=self.root)
        self.assertEqual(res["to"], "done")

        # MCP dais_fire refuses actor="system"
        with self.assertRaises(ValueError):
            MCP.call_tool("dais_fire", {"task_id": tid, "verb": "finish", "actor": "system"}, root=self.root)

    def test_dep_open_follows_spawned_from_lineage(self):
        app_m = MC.load(MC.machine_for(self.root, "acme-app"))
        mkt_m = MC.load(MC.machine_for(self.root, "acme-growth"))
        p1 = MC.create_task(self.conn, app_m, "acme-app", "Feature proposal")
        p2 = MC.create_task(self.conn, mkt_m, "acme-growth", "Launch post", blocked_on=p1)
        # Submit and approve p1 -> p1 becomes 'done' and spawns [impl] in 'ready'
        MC.fire(self.conn, app_m, p1, "submit", "lead", home=self.root)
        res = MC.fire(self.conn, app_m, p1, "approve", "founder", ctx={"confirm": True}, home=self.root)
        impl_id = res["spawned"][0]["id"]
        # p2 MUST stay blocked because [impl] is still 'ready'
        self.assertTrue(MC._dep_open(self.conn, p2))
        # Once [impl] reaches 'done', p2 unblocks
        self.conn.execute("UPDATE tasks SET status='done' WHERE id=?", (impl_id,))
        self.conn.commit()
        self.assertFalse(MC._dep_open(self.conn, p2))

    def test_cli_mcp_and_web_spawn_identically(self):
        # 1. MCP approve
        t_mcp = MCP.call_tool("dais_task_add", {
            "project": "acme-gm", "title": "MCP bet",
            "meta": self._valid_meta(target_metric="acme-ops/m1"),
        }, root=self.root)["id"]
        MCP.call_tool("dais_fire", {"task_id": t_mcp, "verb": "submit", "actor": "gm"}, root=self.root)
        r_mcp = MCP.call_tool("dais_fire", {"task_id": t_mcp, "verb": "approve", "actor": "founder", "confirm": True}, root=self.root)
        self.assertEqual(len(r_mcp["result"]["spawned"]), 2)

        # 2. Web approve
        t_web = MC.create_task(self.conn, self.gm_m, "acme-gm", "Web bet",
                               meta=self._valid_meta(target_metric="acme-ops/m2"))
        MC.fire(self.conn, self.gm_m, t_web, "submit", "gm", home=self.root)
        code, r_web = W.fire(self.root, {"task": t_web, "verb": "approve", "actor": "founder", "confirm": True})
        self.assertEqual(code, 200)
        self.assertEqual(len(r_web["result"]["spawned"]), 2)

        # 3. CLI approve
        t_cli = MC.create_task(self.conn, self.gm_m, "acme-gm", "CLI bet",
                               meta=self._valid_meta(target_metric="acme-ops/m3"))
        MC.fire(self.conn, self.gm_m, t_cli, "submit", "gm", home=self.root)
        proc = _run_dais(self.root, "fire", t_cli, "approve", "--confirm")
        self.assertIn("active", proc.stdout)
        kids = self.conn.execute("SELECT child_id FROM task_links WHERE parent_id=? AND rel='part_of'", (t_cli,)).fetchall()
        self.assertEqual(len(kids), 2)

    def test_maintain_isolates_broken_project(self):
        # Corrupt acme-ops machine.json; acme-gm should still run without raising
        with open(os.path.join(self.root, "projects", "acme-ops", "machine.json"), "w") as fh:
            fh.write("{not valid json")
        rep = SC.maintain(self.root, conn=self.conn)
        self.assertTrue(any("acme-ops" in e for e in rep["errors"]))


class TestGoalEngineEndToEnd(unittest.TestCase):
    def setUp(self):
        self.root = _sandbox()
        iso = _iso_env(self.root)
        for p in (
            mock.patch.dict(os.environ, iso),
            mock.patch.object(SC, "DISPATCH_DIR", iso["DAIS_DISPATCH_DIR"]),
            mock.patch.object(SC, "T3_CONFIG_PATH", iso["DAIS_T3_CONFIG"]),
        ):
            p.start()
            self.addCleanup(p.stop)
        T3U.clear_cache()
        self.addCleanup(T3U.clear_cache)
        self.conn = MC.open_db(os.path.join(self.root, "dais.db"))

    def tearDown(self):
        self.conn.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def _write_goal(self, slug, obj):
        gp = GL.goal_path(self.root, slug)
        os.makedirs(os.path.dirname(gp), exist_ok=True)
        with open(gp, "w", encoding="utf-8") as fh:
            json.dump(obj, fh, indent=2)
        return gp

    def test_three_company_shapes_and_diagnosis_states(self):
        # Shape 1: Consumer funnel (Acme) — test unmeasured, waiting_on_founder, bottleneck, constraint_breach
        funnel = {
            "version": 1,
            "company": "Acme",
            "status": "active",
            "objective": {"name": "Paid Subscribers", "stage": "paid_subs", "horizon": "2027-06-30"},
            "stages": [
                {"id": "visits", "label": "Web Visits 7d", "kind": "metric", "source": "acme-ops/visits_7d",
                 "target": 500, "direction": "up", "semantics": "window", "wings": ["acme-growth"]},
                {"id": "ratings", "label": "Store Ratings", "kind": "milestone", "source": "acme-ops/ratings",
                 "target": 10, "requires": ["visits"], "wings": ["acme-growth"]},
                {"id": "paid_subs", "label": "Paid Subs", "kind": "metric", "source": "acme-ops/paid_subs",
                 "target": 50, "requires": ["ratings"], "wings": ["acme-app", "acme-growth"]},
            ],
            "constraints": [
                {"id": "spend_cap", "label": "Ad Spend", "source": "acme-ops/ad_spend", "max": 100, "unit": "usd", "hard": True},
            ],
        }
        self._write_goal("acme", funnel)
        errs, warns = GL.lint_goal(self.root, "acme")
        self.assertEqual(errs, [])
        self.assertEqual(warns, [])

        # Unmeasured first
        d1 = GL.diagnose(self.conn, self.root, "acme")
        self.assertEqual(d1["kind"], "unmeasured")
        self.assertEqual(d1["bottleneck_stage"], "visits")

        # Waiting on founder gate in bottleneck wing suppresses proposals
        mkt_m = MC.load(MC.machine_for(self.root, "acme-growth"))
        gt = MC.create_task(self.conn, mkt_m, "acme-growth", "Launch pack")
        MC.fire(self.conn, mkt_m, gt, "submit", "strategist", home=self.root)
        d2 = GL.diagnose(self.conn, self.root, "acme")
        self.assertEqual(d2["kind"], "waiting_on_founder")
        self.assertEqual(d2["waiting_on_founder"][0]["id"], gt)
        self.assertEqual(GL.wake_key(self.conn, self.root, "acme-gm"), "")

        # Close gate + wire numeric visits=600 (met), ratings=2 -> bottleneck advances to ratings
        MC.fire(self.conn, mkt_m, gt, "approve", "founder", ctx={"confirm": True}, home=self.root)
        MCP.call_tool("dais_metrics_set", {
            "project": "acme-ops",
            "metrics": [
                {"key": "visits_7d", "label": "Visits", "value": "600", "numeric": 600},
                {"key": "ratings", "label": "Ratings", "value": "2", "numeric": 2},
                {"key": "ad_spend", "label": "Ad Spend", "value": "$25", "numeric": 25},
            ],
        }, root=self.root)
        d3 = GL.diagnose(self.conn, self.root, "acme")
        self.assertEqual(d3["kind"], "bottleneck")
        self.assertEqual(d3["bottleneck_stage"], "ratings")
        self.assertTrue(d3["constraints_ok"])

        # Hard constraint breach takes precedence
        MCP.call_tool("dais_metrics_set", {
            "project": "acme-ops",
            "metrics": [{"key": "ad_spend", "label": "Ad Spend", "value": "$120", "numeric": 120}],
        }, root=self.root)
        d4 = GL.diagnose(self.conn, self.root, "acme")
        self.assertEqual(d4["kind"], "constraint_breach")
        self.assertFalse(d4["constraints_ok"])

        # Shape 2: Pre-launch milestone -> pilots (Beta) + init_draft conflict check
        _run_dais(self.root, "scaffold", "beta-core", "--template", "coding", "--company", "Beta")
        _run_dais(self.root, "scaffold", "beta-growth", "--template", "marketing", "--company", "Beta")
        os.makedirs(os.path.join(self.root, "companies", "beta"), exist_ok=True)
        with open(os.path.join(self.root, "companies", "beta", "CONTEXT.md"), "w") as fh:
            fh.write("# Beta\nDo NOT offer consulting services on the site.\n")
        MCP.call_tool("dais_metrics_set", {
            "project": "beta-growth",
            "metrics": [{"key": "door2", "label": "Consulting Services Leads", "value": "0", "headline": True}],
        }, root=self.root)
        draft = GL.init_draft(self.root, "Beta")
        self.assertEqual(draft["goal"]["status"], "draft")
        self.assertTrue(any("conflict" in w.lower() for w in draft["warnings"]))
        self.assertTrue(any("unmeasured" in w.lower() for w in draft["warnings"]))

        core_m = MC.load(MC.machine_for(self.root, "beta-core"))
        kt = MC.create_task(self.conn, core_m, "beta-core", "Ship v2 kernel")
        self._write_goal("beta", {
            "version": 1, "company": "Beta", "status": "active",
            "objective": {"name": "Team Pilots", "stage": "pilots"},
            "stages": [
                {"id": "kernel", "label": "Kernel Ready", "kind": "milestone",
                 "source_tasks": {"project": "beta-core", "ids": [kt]}, "wings": ["beta-core"]},
                {"id": "pilots", "label": "Pilots", "kind": "metric", "source": "beta-growth/pilots",
                 "target": 5, "requires": ["kernel"], "wings": ["beta-growth"]},
            ],
        })
        dbeta = GL.diagnose(self.conn, self.root, "beta")
        self.assertEqual(dbeta["bottleneck_stage"], "kernel")
        self.conn.execute("UPDATE tasks SET status='done' WHERE id=?", (kt,))
        self.conn.commit()
        dbeta2 = GL.diagnose(self.conn, self.root, "beta")
        self.assertEqual(dbeta2["bottleneck_stage"], "pilots")
        self.assertEqual(dbeta2["kind"], "unmeasured")

        # Shape 3: Open-source adoption (Gamma) + founder focus override
        _run_dais(self.root, "scaffold", "gamma-oss", "--template", "coding", "--company", "Gamma")
        MCP.call_tool("dais_metrics_set", {
            "project": "gamma-oss",
            "metrics": [
                {"key": "stars", "label": "GitHub Stars", "value": "50", "numeric": 50},
                {"key": "workspaces", "label": "Active Workspaces", "value": "3", "numeric": 3},
            ],
        }, root=self.root)
        self._write_goal("gamma", {
            "version": 1, "company": "Gamma", "status": "active",
            "focus": "workspaces",
            "objective": {"name": "Active Workspaces", "stage": "workspaces"},
            "stages": [
                {"id": "stars", "label": "GitHub Stars", "kind": "metric", "source": "gamma-oss/stars",
                 "target": 250, "wings": ["gamma-oss"]},
                {"id": "workspaces", "label": "Workspaces", "kind": "metric", "source": "gamma-oss/workspaces",
                 "target": 25, "requires": ["stars"], "wings": ["gamma-oss"]},
            ],
        })
        dgamma = GL.diagnose(self.conn, self.root, "gamma")
        self.assertEqual(dgamma["bottleneck_stage"], "workspaces")

    def test_full_bet_lifecycle_system_sweeps_scoring_and_plan_broken(self):
        self._write_goal("acme", {
            "version": 1, "company": "Acme", "status": "active",
            "objective": {"name": "Weekly Signups", "stage": "signups"},
            "stages": [
                {"id": "signups", "label": "Signups 7d", "kind": "metric", "source": "acme-ops/signups_7d",
                 "target": 50, "direction": "up", "semantics": "window", "wings": ["acme-app", "acme-growth"]},
            ],
        })
        gm_m = MC.load(MC.machine_for(self.root, "acme-gm"))
        meta = {
            "kind": "bet",
            "target_stage": "signups",
            "target_metric": "acme-ops/signups_7d",
            "semantics": "window",
            "hypothesis": "Better onboarding + launch post lifts signups to >= 25",
            "scale_if": {"op": ">=", "value": 25},
            "kill_if": {"op": "<=", "value": 8},
            "min_sample": 30,
            "window_days": 7,
            "cost_usd": 0,
            "planned_tasks": [
                {"project": "acme-app", "title": "Onboarding flow", "priority": "high", "ready_when": ["done"]},
                {"project": "acme-growth", "title": "Announcement post", "priority": "high",
                 "depends_on_idx": 0, "ready_when": ["publishing", "done"]},
            ],
        }
        bet_id = MC.create_task(self.conn, gm_m, "acme-gm", "Onboarding + launch bet", meta=meta)
        MC.fire(self.conn, gm_m, bet_id, "submit", "gm", home=self.root)
        # Brief shows validated plan note
        brief_text = MCP.call_tool("dais_brief", {"task_id": bet_id}, root=self.root)
        self.assertIn("validated planned_tasks", brief_text)
        res = MC.fire(self.conn, gm_m, bet_id, "approve", "founder", ctx={"confirm": True}, home=self.root)
        c_app, c_mkt = res["spawned"][0]["id"], res["spawned"][1]["id"]

        # While children are open, maintain() keeps bet in `active` and GM does NOT dispatch on `active`
        SC.maintain(self.root, project="acme-gm", conn=self.conn)
        self.assertEqual(self.conn.execute("SELECT status FROM tasks WHERE id=?", (bet_id,)).fetchone()[0], "active")
        self.assertIsNone(MC.dispatch_role(gm_m, "active"))
        self.assertIsNone(MC.dispatch_role(gm_m, "measuring"))

        # Complete app proposal -> spawns [impl] -> bet must STILL wait until [impl] finishes!
        app_m = MC.load(MC.machine_for(self.root, "acme-app"))
        MC.fire(self.conn, app_m, c_app, "submit", "lead", home=self.root)
        impl_id = MC.fire(self.conn, app_m, c_app, "approve", "founder", ctx={"confirm": True}, home=self.root)["spawned"][0]["id"]
        self.assertFalse(GL.check_launched(self.conn, bet_id))

        # Finish [impl], and move marketing task through `publishing` (its ready_when state) then cancel it later
        self.conn.execute("UPDATE tasks SET status='done' WHERE id=?", (impl_id,))
        self.conn.execute(
            "INSERT INTO task_events(task_id, project, verb, from_state, to_state, actor) VALUES(?,?,?,?,?,?)",
            (c_mkt, "acme-growth", "schedule", "awaiting_publish", "publishing", "founder"),
        )
        self.conn.execute("UPDATE tasks SET status='cancelled' WHERE id=?", (c_mkt,))
        self.conn.commit()
        self.assertTrue(GL.check_launched(self.conn, bet_id))
        self.assertFalse(GL.check_broken(self.conn, bet_id))

        # maintain() auto-advances active -> measuring at 0 tokens
        rep = SC.maintain(self.root, project="acme-gm", conn=self.conn)
        self.assertIn(f"acme-gm/{bet_id}", rep["verified"])
        self.assertEqual(self.conn.execute("SELECT status FROM tasks WHERE id=?", (bet_id,)).fetchone()[0], "measuring")

        # Backdate measuring entry by 8 days so window (7d) has elapsed, record baseline + post-window sample
        start_ts = (_dt.datetime.now(_dt.timezone.utc).replace(tzinfo=None) - _dt.timedelta(days=8)).strftime("%Y-%m-%d %H:%M:%S")
        base_ts = (_dt.datetime.now(_dt.timezone.utc).replace(tzinfo=None) - _dt.timedelta(days=10)).strftime("%Y-%m-%d %H:%M:%S")
        post_ts = (_dt.datetime.now(_dt.timezone.utc).replace(tzinfo=None) - _dt.timedelta(hours=1)).strftime("%Y-%m-%d %H:%M:%S")
        self.conn.execute("UPDATE task_events SET at=? WHERE task_id=? AND to_state='measuring'", (start_ts, bet_id))
        self.conn.commit()

        # Before post-window sample (and within 3d grace), window check waits
        self.assertFalse(GL.check_window(self.conn, bet_id))

        # Record baseline (10) and post-window sample (32, n=120)
        MCP.call_tool("dais_metrics_set", {
            "project": "acme-ops",
            "metrics": [
                {"key": "signups_7d", "label": "Signups", "value": "10", "numeric": 10, "n": 80, "observed_at": base_ts},
            ],
        }, root=self.root)
        MCP.call_tool("dais_metrics_set", {
            "project": "acme-ops",
            "metrics": [
                {"key": "signups_7d", "label": "Signups", "value": "32", "numeric": 32, "n": 120, "observed_at": post_ts},
            ],
        }, root=self.root)
        self.assertTrue(GL.check_window(self.conn, bet_id))

        # maintain() auto-advances measuring -> scoring
        rep2 = SC.maintain(self.root, project="acme-gm", conn=self.conn)
        self.assertIn(f"acme-gm/{bet_id}", rep2["verified"])
        self.assertEqual(self.conn.execute("SELECT status FROM tasks WHERE id=?", (bet_id,)).fetchone()[0], "scoring")

        # Score via MCP
        score = MCP.call_tool("dais_goal_score", {"task_id": bet_id}, root=self.root)
        self.assertEqual(score["suggested_verdict"], "worked")
        self.assertEqual(score["baseline"], 10.0)
        self.assertEqual(score["actual"], 32.0)
        self.assertEqual(score["sample_n"], 120)
        self.assertFalse(score["confounded"])

        # GM submits verdict, founder scales -> done
        MC.fire(self.conn, gm_m, bet_id, "submit_verdict", "gm",
                ctx={"notes": "Signups jumped 10 -> 32", "verdict": {"verdict": "worked", "summary": "+220%"}},
                home=self.root)
        MC.fire(self.conn, gm_m, bet_id, "scale", "founder", ctx={"confirm": True}, home=self.root)
        self.assertEqual(self.conn.execute("SELECT status FROM tasks WHERE id=?", (bet_id,)).fetchone()[0], "done")

        # Test plan_broken path: child cancelled BEFORE launch -> auto-escalates to verdict_review
        broken_id = MC.create_task(self.conn, gm_m, "acme-gm", "Broken bet", meta={
            **meta,
            "target_metric": "acme-ops/other_metric",
            "planned_tasks": [{"project": "acme-app", "title": "Will cancel", "ready_when": ["done"]}],
        })
        MC.fire(self.conn, gm_m, broken_id, "submit", "gm", home=self.root)
        bchild = MC.fire(self.conn, gm_m, broken_id, "approve", "founder", ctx={"confirm": True}, home=self.root)["spawned"][0]["id"]
        self.conn.execute("UPDATE tasks SET status='cancelled' WHERE id=?", (bchild,))
        self.conn.commit()
        SC.maintain(self.root, project="acme-gm", conn=self.conn)
        self.assertEqual(self.conn.execute("SELECT status FROM tasks WHERE id=?", (broken_id,)).fetchone()[0], "verdict_review")

    def test_wake_key_anti_loop_and_prompt_banner_and_web_snapshot(self):
        self._write_goal("acme", {
            "version": 1, "company": "Acme", "status": "active",
            "objective": {"name": "Weekly Signups", "stage": "signups"},
            "stages": [
                {"id": "signups", "label": "Signups 7d", "kind": "metric", "source": "acme-ops/signups_7d",
                 "target": 50, "direction": "up", "semantics": "window", "wings": ["acme-growth"]},
            ],
        })
        MCP.call_tool("dais_metrics_set", {
            "project": "acme-ops",
            "metrics": [{"key": "signups_7d", "label": "Signups", "value": "5", "numeric": 5}],
        }, root=self.root)

        # First tick wakes gm
        self.assertEqual(router.decide(self.root, "acme-gm", conn=self.conn), "gm")
        rs = MCP.call_tool("dais_run_start", {"project": "acme-gm", "role": "gm", "activity": "Diagnosing"}, root=self.root)
        # Even if dais_activity later attaches a task_id, wake_key stamp MUST still be written on end!
        MCP.call_tool("dais_activity", {"run_id": rs["run_id"], "activity": "Reviewing", "task_id": "dummy-1"}, root=self.root)
        MCP.call_tool("dais_run_end", {"run_id": rs["run_id"], "status": "succeeded", "summary": "No bet yet"}, root=self.root)
        # Backdate run by 25h (past 4h cadence and past 24h normal heartbeat, but inside 168h wake_key heartbeat)
        self.conn.execute("UPDATE runs SET started_at=datetime('now', '-25 hours') WHERE id=?", (rs["run_id"],))
        self.conn.commit()

        # Raw metric tweak (5 -> 6, still in_progress) MUST NOT change wake_key -> 0 wakes!
        MCP.call_tool("dais_metrics_set", {
            "project": "acme-ops",
            "metrics": [{"key": "signups_7d", "label": "Signups", "value": "6", "numeric": 6}],
        }, root=self.root)
        self.assertIsNone(router.decide(self.root, "acme-gm", conn=self.conn))

        # Prompt banner appears in wing prompts
        prompt = SC.build_prompt(self.root, "acme-app", "engineer", conn=self.conn)
        self.assertIn("Company Goal & Bottleneck (Acme)", prompt)
        self.assertIn("NOT the bottleneck", prompt)
        prompt_bn = SC.build_prompt(self.root, "acme-growth", "strategist", conn=self.conn)
        self.assertIn("YOUR wing is on the bottleneck", prompt_bn)

        # Web snapshot exposes goals & kind="gm"
        snap = W.snapshot_json(self.root)
        self.assertIn("acme", snap["goals"])
        self.assertEqual(snap["goals"]["acme"]["bottleneck_stage"], "signups")
        gm_proj = next(p for p in snap["projects"] if p["name"] == "acme-gm")
        self.assertEqual(gm_proj["kind"], "gm")

        # CLI `dais goal show` & `dais lint` succeed
        show_proc = _run_dais(self.root, "goal", "show", "acme")
        self.assertIn("Goal Scorecard", show_proc.stdout)
        lint_proc = _run_dais(self.root, "lint")
        self.assertIn("goal[acme]: OK", lint_proc.stdout)

    def test_cumulative_equal_window_min_sample_and_confound_detection(self):
        gm_m = MC.load(MC.machine_for(self.root, "acme-gm"))
        # Cumulative counter: grew +10 in prior 7d (40 -> 50) and +10 in measurement 7d (50 -> 60).
        # Equal-window comparison MUST grade this `flat` (delta = 0), NOT falsely `worked`!
        meta = {
            "kind": "bet",
            "target_stage": "users",
            "target_metric": "acme-ops/total_users",
            "semantics": "cumulative",
            "hypothesis": "Referral prompt increases weekly user growth",
            "min_sample": 50,
            "window_days": 7,
            "cost_usd": 0,
            "planned_tasks": [{"project": "acme-app", "title": "Referral prompt"}],
        }
        b1 = MC.create_task(self.conn, gm_m, "acme-gm", "Cumulative bet 1", meta=meta)
        b2 = MC.create_task(self.conn, gm_m, "acme-gm", "Overlapping bet 2", meta=meta)
        now_dt = _dt.datetime.now(_dt.timezone.utc).replace(tzinfo=None)
        t_b0 = (now_dt - _dt.timedelta(days=15)).strftime("%Y-%m-%d %H:%M:%S")
        t_start = (now_dt - _dt.timedelta(days=8)).strftime("%Y-%m-%d %H:%M:%S")
        t_end = (now_dt - _dt.timedelta(days=1)).strftime("%Y-%m-%d %H:%M:%S")
        # Put both into measuring with overlapping windows
        for bid in (b1, b2):
            self.conn.execute(
                "INSERT INTO task_events(task_id, project, verb, from_state, to_state, actor, at) VALUES(?,?,?,?,?,?,?)",
                (bid, "acme-gm", "launched", "active", "measuring", "system", t_start),
            )
        self.conn.commit()
        for ts, val, n in ((t_b0, 40, 10), (t_start, 50, 20), (t_end, 60, 40)):
            MCP.call_tool("dais_metrics_set", {
                "project": "acme-ops",
                "metrics": [{"key": "total_users", "label": "Total Users", "value": str(val),
                             "numeric": val, "n": n, "observed_at": ts}],
            }, root=self.root)

        # With delta n=20 (40-20) < min_sample=50 -> inconclusive, and confounded by b2!
        s1 = GL.score_bet(self.conn, self.root, b1)
        self.assertEqual(s1["baseline"], 10.0)
        self.assertEqual(s1["actual"], 10.0)
        self.assertEqual(s1["delta_abs"], 0.0)
        self.assertTrue(s1["confounded"])
        self.assertIn(b2, s1["confounded_by"])
        self.assertEqual(s1["suggested_verdict"], "inconclusive")

        # Raise n above min_sample on a clean end reading -> flat (not falsely `worked` on cumulative counter!)
        self.conn.execute("DELETE FROM metric_samples WHERE project='acme-ops' AND metric_key='total_users' AND observed_at=?", (t_end,))
        self.conn.execute("DELETE FROM task_events WHERE task_id=?", (b2,))
        self.conn.commit()
        MCP.call_tool("dais_metrics_set", {
            "project": "acme-ops",
            "metrics": [{"key": "total_users", "label": "Total Users", "value": "60",
                         "numeric": 60, "n": 100, "observed_at": t_end}],
        }, root=self.root)
        s2 = GL.score_bet(self.conn, self.root, b1)
        self.assertEqual(s2["suggested_verdict"], "flat")

    def test_scorer_table_driven_b1_b2_b3_b4_and_confound_cap(self):
        """Table-driven verification of B1 (equal-window cumulative + extend + score_now + stale b0),
        B2 (direction='down' CAC), B3 (no scalar kill_if), B4 (float min_sample, scored sample n,
        12h-only sample -> inconclusive), and M7 (confounded bet cannot auto-grade worked)."""
        gm_m = MC.load(MC.machine_for(self.root, "acme-gm"))
        self._write_goal("acme", {
            "version": 1, "company": "Acme", "status": "active",
            "objective": {"name": "CAC", "stage": "cac"},
            "stages": [
                {"id": "cac", "label": "CAC", "kind": "metric", "source": "acme-ops/cac",
                 "target": 20, "direction": "down", "semantics": "window", "wings": ["acme-growth"]},
                {"id": "users", "label": "Users", "kind": "metric", "source": "acme-ops/cum_users",
                 "target": 1000, "direction": "up", "semantics": "cumulative", "wings": ["acme-growth"]},
            ],
        })
        now = _dt.datetime(2026, 12, 31, 12, 0, 0)

        def _ins_sample(key, val, dt_obj, n=None):
            self.conn.execute(
                "INSERT OR IGNORE INTO metric_samples(project,metric_key,raw_value,num_value,n,observed_at) "
                "VALUES('acme-ops',?,?,?,?,?)",
                (key, str(val), float(val), n, dt_obj.strftime("%Y-%m-%d %H:%M:%S")),
            )

        # B1: Constant 10/day cumulative counter across prompt, +2d late, +3d grace, extended, score_now early
        for day_off in range(-40, 5):
            dt_d = now + _dt.timedelta(days=day_off)
            _ins_sample("cum_users", 500 + day_off * 10, dt_d, n=500 + day_off * 10)
        self.conn.commit()

        cases = [
            # (name, start_days_ago, extra_extend_days_ago, window_days, expected_verdict)
            ("prompt_14d", 14, None, 14, "flat"),
            ("late_2d_14d", 16, None, 14, "flat"),
            ("full_grace_3d", 17, None, 14, "flat"),
            ("extended_7d_on_day8", 15, 7, 7, "flat"),
            ("partial_score_now_day3", 3, None, 14, "inconclusive"),
        ]
        for label, s_ago, ext_ago, wd, want in cases:
            tid = MC.create_task(self.conn, gm_m, "acme-gm", f"Cum {label}", meta={
                "kind": "bet", "target_stage": "users", "target_metric": "acme-ops/cum_users",
                "semantics": "cumulative", "hypothesis": "h", "window_days": wd, "cost_usd": 0,
                "planned_tasks": [{"project": "acme-app", "title": "x"}],
            })
            self.conn.execute(
                "INSERT INTO task_events(task_id,project,verb,from_state,to_state,actor,at) VALUES(?,?,?,?,?,?,?)",
                (tid, "acme-gm", "launched", "active", "measuring", "system",
                 (now - _dt.timedelta(days=s_ago)).strftime("%Y-%m-%d %H:%M:%S")),
            )
            if ext_ago is not None:
                self.conn.execute(
                    "INSERT INTO task_events(task_id,project,verb,from_state,to_state,actor,at) VALUES(?,?,?,?,?,?,?)",
                    (tid, "acme-gm", "extend", "verdict_review", "measuring", "founder",
                     (now - _dt.timedelta(days=ext_ago)).strftime("%Y-%m-%d %H:%M:%S")),
                )
            self.conn.commit()
            res = GL.score_bet(self.conn, self.root, tid, now=now.strftime("%Y-%m-%d %H:%M:%S"))
            self.assertEqual(res["suggested_verdict"], want, f"case={label} got={res}")
            # Remove measuring events so subsequent cases don't confound each other
            self.conn.execute("DELETE FROM task_events WHERE task_id=?", (tid,))
            self.conn.commit()

        # B1: 200-day-old baseline sample must be ignored (baseline=None -> inconclusive)
        _ins_sample("stale_cum", 10, now - _dt.timedelta(days=200))
        _ins_sample("stale_cum", 100, now - _dt.timedelta(days=14))
        _ins_sample("stale_cum", 150, now)
        self.conn.commit()
        t_stale = MC.create_task(self.conn, gm_m, "acme-gm", "Stale b0", meta={
            "kind": "bet", "target_metric": "acme-ops/stale_cum", "semantics": "cumulative",
            "hypothesis": "h", "window_days": 14, "cost_usd": 0,
            "planned_tasks": [{"project": "acme-app", "title": "x"}],
        })
        self.conn.execute(
            "INSERT INTO task_events(task_id,project,verb,from_state,to_state,actor,at) VALUES(?,?,?,?,?,?,?)",
            (t_stale, "acme-gm", "launched", "active", "measuring", "system",
             (now - _dt.timedelta(days=14)).strftime("%Y-%m-%d %H:%M:%S")),
        )
        self.conn.commit()
        s_stale = GL.score_bet(self.conn, self.root, t_stale, now=now.strftime("%Y-%m-%d %H:%M:%S"))
        self.assertIsNone(s_stale["baseline"])
        self.assertEqual(s_stale["suggested_verdict"], "inconclusive")

        # B2: direction='down' (CAC rose 100 -> 150 MUST be `hurt`, not `worked`)
        _ins_sample("cac", 100, now - _dt.timedelta(days=16), n=50)
        _ins_sample("cac", 150, now, n=50)
        self.conn.commit()
        t_cac = MC.create_task(self.conn, gm_m, "acme-gm", "CAC rise", meta={
            "kind": "bet", "target_stage": "cac", "target_metric": "acme-ops/cac",
            "semantics": "window", "hypothesis": "lower cac", "window_days": 14, "cost_usd": 0,
            "min_sample": 20.0,  # B4: float min_sample honored
            "planned_tasks": [{"project": "acme-growth", "title": "ad"}],
        })
        self.conn.execute(
            "INSERT INTO task_events(task_id,project,verb,from_state,to_state,actor,at) VALUES(?,?,?,?,?,?,?)",
            (t_cac, "acme-gm", "launched", "active", "measuring", "system",
             (now - _dt.timedelta(days=14)).strftime("%Y-%m-%d %H:%M:%S")),
        )
        self.conn.commit()
        s_cac = GL.score_bet(self.conn, self.root, t_cac, now=now.strftime("%Y-%m-%d %H:%M:%S"))
        self.assertEqual(s_cac["direction"], "down")
        self.assertEqual(s_cac["suggested_verdict"], "hurt")

        # B4: Scored sample has n=3 while an earlier sample had n=100 -> MUST fail min_sample=20.0
        _ins_sample("conv", 10, now - _dt.timedelta(days=16), n=100)
        _ins_sample("conv", 25, now - _dt.timedelta(days=13), n=100)  # early sample with big n
        _ins_sample("conv", 30, now, n=3)                            # scored end sample with tiny n
        self.conn.commit()
        t_n = MC.create_task(self.conn, gm_m, "acme-gm", "Small end n", meta={
            "kind": "bet", "target_metric": "acme-ops/conv", "semantics": "window",
            "hypothesis": "lift conv", "window_days": 14, "cost_usd": 0, "min_sample": 20.0,
            "planned_tasks": [{"project": "acme-app", "title": "x"}],
        })
        self.conn.execute(
            "INSERT INTO task_events(task_id,project,verb,from_state,to_state,actor,at) VALUES(?,?,?,?,?,?,?)",
            (t_n, "acme-gm", "launched", "active", "measuring", "system",
             (now - _dt.timedelta(days=14)).strftime("%Y-%m-%d %H:%M:%S")),
        )
        self.conn.commit()
        s_n = GL.score_bet(self.conn, self.root, t_n, now=now.strftime("%Y-%m-%d %H:%M:%S"))
        self.assertEqual(s_n["sample_n"], 3)
        self.assertEqual(s_n["suggested_verdict"], "inconclusive")

        # B4: Only sample 12h after launch on a 14d bet -> missing end-of-window telemetry -> inconclusive
        _ins_sample("early_only", 10, now - _dt.timedelta(days=16), n=100)
        _ins_sample("early_only", 50, now - _dt.timedelta(days=13, hours=12), n=100)
        self.conn.commit()
        t_early = MC.create_task(self.conn, gm_m, "acme-gm", "Early only", meta={
            "kind": "bet", "target_metric": "acme-ops/early_only", "semantics": "window",
            "hypothesis": "h", "window_days": 14, "cost_usd": 0,
            "planned_tasks": [{"project": "acme-app", "title": "x"}],
        })
        self.conn.execute(
            "INSERT INTO task_events(task_id,project,verb,from_state,to_state,actor,at) VALUES(?,?,?,?,?,?,?)",
            (t_early, "acme-gm", "launched", "active", "measuring", "system",
             (now - _dt.timedelta(days=14)).strftime("%Y-%m-%d %H:%M:%S")),
        )
        self.conn.commit()
        s_early = GL.score_bet(self.conn, self.root, t_early, now=now.strftime("%Y-%m-%d %H:%M:%S"))
        self.assertIsNone(s_early["actual"])
        self.assertEqual(s_early["suggested_verdict"], "inconclusive")

        # M7: Confounded bet with huge lift caps suggested_verdict to `inconclusive`
        _ins_sample("shared_m", 10, now - _dt.timedelta(days=16), n=100)
        _ins_sample("shared_m", 50, now, n=100)
        self.conn.commit()
        t_c1 = MC.create_task(self.conn, gm_m, "acme-gm", "Conf 1", meta={
            "kind": "bet", "target_metric": "acme-ops/shared_m", "semantics": "window",
            "hypothesis": "h1", "window_days": 14, "cost_usd": 0,
            "planned_tasks": [{"project": "acme-app", "title": "x"}],
        })
        t_c2 = MC.create_task(self.conn, gm_m, "acme-gm", "Conf 2", meta={
            "kind": "bet", "target_metric": "acme-ops.shared_m", "semantics": "window",
            "hypothesis": "h2", "window_days": 14, "cost_usd": 0,
            "planned_tasks": [{"project": "acme-app", "title": "y"}],
        })
        for tid_c in (t_c1, t_c2):
            self.conn.execute(
                "INSERT INTO task_events(task_id,project,verb,from_state,to_state,actor,at) VALUES(?,?,?,?,?,?,?)",
                (tid_c, "acme-gm", "launched", "active", "measuring", "system",
                 (now - _dt.timedelta(days=14)).strftime("%Y-%m-%d %H:%M:%S")),
            )
        self.conn.commit()
        s_c1 = GL.score_bet(self.conn, self.root, t_c1, now=now.strftime("%Y-%m-%d %H:%M:%S"))
        self.assertTrue(s_c1["confounded"])
        self.assertIn(t_c2, s_c1["confounded_by"])
        self.assertEqual(s_c1["suggested_verdict"], "inconclusive")

    def test_contract_guards_b5_b6_b7_b8_m1_m2_m4_m5_m6(self):
        """Regression tests for B5 (metric lock on undefer/extend/alias/no allow_overlap),
        B7 (spend attest fail-safe), B8 (company isolation), M1/M2 (contract & ready_when validation),
        M4 (append-only samples & backfill guard), M5 (stale stage / unmeasured hard constraint)."""
        gm_m = MC.load(MC.machine_for(self.root, "acme-gm"))

        # B3 + M1: scalar kill_if, missing hypothesis, invalid window_days, initial/cancelled ready_when rejected
        bad_metas = [
            {"planned_tasks": [{"project": "acme-app", "title": "no contract"}]},  # ok only if not bet; add target_metric -> fails
        ]
        t_scalar = MC.create_task(self.conn, gm_m, "acme-gm", "Scalar kill", meta={
            "kind": "bet", "hypothesis": "h", "target_metric": "acme-ops/m1",
            "window_days": 14, "cost_usd": 0, "kill_if": 1,
            "planned_tasks": [{"project": "acme-app", "title": "x"}],
        })
        with self.assertRaises(MC.GuardFailure):
            MC.fire(self.conn, gm_m, t_scalar, "submit", "gm", home=self.root)

        t_bad_rw = MC.create_task(self.conn, gm_m, "acme-gm", "Bad ready_when", meta={
            "kind": "bet", "hypothesis": "h", "target_metric": "acme-ops/m1",
            "window_days": 14, "cost_usd": 0,
            "planned_tasks": [{"project": "acme-app", "title": "x", "ready_when": ["proposed"]}],
        })
        with self.assertRaises(MC.GuardFailure):
            MC.fire(self.conn, gm_m, t_bad_rw, "submit", "gm", home=self.root)

        t_slash = MC.create_task(self.conn, gm_m, "acme-gm", "Slash proj", meta={
            "kind": "bet", "hypothesis": "h", "target_metric": "acme-ops/m1",
            "window_days": 14, "cost_usd": 0,
            "planned_tasks": [{"project": "acme-app/", "title": "x"}],
        })
        with self.assertRaises(MC.GuardFailure):
            MC.fire(self.conn, gm_m, t_slash, "submit", "gm", home=self.root)

        # B7: NaN cost_usd, null cost_usd, bare has_spend=false rejected; attest never lifts without finite cost_usd<=0
        with self.assertRaises(ValueError):
            MC.create_task(self.conn, gm_m, "acme-gm", "NaN spend", meta={"cost_usd": float("nan")})
        with self.assertRaises(ValueError):
            MC.create_task(self.conn, gm_m, "acme-gm", "No cost false", meta={"has_spend": False})
        t_zero = MC.create_task(self.conn, gm_m, "acme-gm", "Zero spend", meta={"cost_usd": 0})
        with self.assertRaises(ValueError):
            MC.set_meta(self.conn, gm_m, t_zero, {"cost_usd": None})

        # B5: alias `proj.key` vs `proj/key`, `allow_overlap` ignored, lock enforced on undefer & extend
        base_meta = {
            "kind": "bet", "hypothesis": "h", "target_metric": "acme-ops/lock_m",
            "window_days": 14, "cost_usd": 0, "allow_overlap": True,
            "planned_tasks": [{"project": "acme-app", "title": "x"}],
        }
        ba = MC.create_task(self.conn, gm_m, "acme-gm", "Lock A", meta=base_meta)
        MC.fire(self.conn, gm_m, ba, "submit", "gm", home=self.root)
        MC.fire(self.conn, gm_m, ba, "approve", "founder", ctx={"confirm": True}, home=self.root)
        # Alias `acme-ops.lock_m` with allow_overlap=True MUST still be blocked!
        bb = MC.create_task(self.conn, gm_m, "acme-gm", "Lock B", meta={**base_meta, "target_metric": "acme-ops.lock_m"})
        MC.fire(self.conn, gm_m, bb, "submit", "gm", home=self.root)
        with self.assertRaises(MC.GuardFailure):
            MC.fire(self.conn, gm_m, bb, "approve", "founder", ctx={"confirm": True}, home=self.root)
        # Defer A -> B approves -> Undefer A MUST fail lock!
        MC.fire(self.conn, gm_m, ba, "defer", "founder", home=self.root)
        MC.fire(self.conn, gm_m, bb, "approve", "founder", ctx={"confirm": True}, home=self.root)
        with self.assertRaises(MC.GuardFailure):
            MC.fire(self.conn, gm_m, ba, "undefer", "founder", home=self.root)

        # B8: Workspace-level GM (no company:) cannot spawn into Acme wing
        _run_dais(self.root, "scaffold", "ws-gm", "--template", "gm")
        ws_m = MC.load(MC.machine_for(self.root, "ws-gm"))
        tws = MC.create_task(self.conn, ws_m, "ws-gm", "Cross co", meta=base_meta)
        with self.assertRaises(MC.GuardFailure):
            MC.fire(self.conn, ws_m, tws, "submit", "gm", home=self.root)

        # M4: Backfill with older observed_at appends sample without regressing metrics.json
        MCP.call_tool("dais_metrics_set", {
            "project": "acme-ops",
            "metrics": [{"key": "rev", "label": "Rev", "value": "100", "numeric": 100, "observed_at": "2026-12-30T12:00:00Z"}],
        }, root=self.root)
        r_bf = MCP.call_tool("dais_metrics_set", {
            "project": "acme-ops",
            "metrics": [{"key": "rev", "label": "Rev", "value": "50", "numeric": 50, "observed_at": "2026-12-20T12:00:00Z"}],
        }, root=self.root)
        self.assertEqual(r_bf["samples_recorded"], 1)
        by_k = {it["key"]: it for it in r_bf["metrics"]["items"]}
        self.assertEqual(by_k["rev"]["numeric"], 100.0)  # current metrics.json NOT regressed!

        # M5: Year-old sample is stale (NOT goal_met) and unmeasured hard constraint sets constraints_ok=False
        self._write_goal("acme", {
            "version": 1, "company": "Acme", "status": "active",
            "objective": {"name": "Rev", "stage": "rev"},
            "stages": [{"id": "rev", "label": "Rev", "kind": "metric", "source": "acme-ops/old_rev",
                        "target": 10, "direction": "up", "wings": ["acme-ops"]}],
            "constraints": [{"id": "cap", "label": "Cap", "source": "acme-ops/missing_cap", "max": 100, "hard": True}],
        })
        MCP.call_tool("dais_metrics_set", {
            "project": "acme-ops",
            "metrics": [{"key": "old_rev", "label": "Old Rev", "value": "999", "numeric": 999,
                         "observed_at": "2025-01-01T00:00:00Z"}],
        }, root=self.root)
        d_stale = GL.diagnose(self.conn, self.root, "acme", now="2026-12-31 12:00:00")
        self.assertNotEqual(d_stale["kind"], "goal_met")
        self.assertEqual(d_stale["stages"][0]["status"], "stale")
        self.assertFalse(d_stale["constraints_ok"])

        # M9: scoring has founder exit (`skip_scoring`) and `submit_verdict` requires structured verdict JSON
        self.conn.execute("UPDATE tasks SET status='scoring' WHERE id=?", (bb,))
        self.conn.commit()
        with self.assertRaises(MC.GuardFailure):
            MC.fire(self.conn, gm_m, bb, "submit_verdict", "gm", ctx={"notes": "no json"}, home=self.root)
        MC.fire(self.conn, gm_m, bb, "skip_scoring", "founder", ctx={"notes": "gm stuck"}, home=self.root)
        self.assertEqual(self.conn.execute("SELECT status FROM tasks WHERE id=?", (bb,)).fetchone()[0], "verdict_review")


if __name__ == "__main__":
    unittest.main()
