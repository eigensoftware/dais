"""Tests for T3-native `router.py` (role setup, priority tiers, scheduling, budgets, quiet hours, lint)."""
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest

HARNESS = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
REPO = os.path.dirname(HARNESS)
sys.path.insert(0, HARNESS)

import machine as MC
import router


def _make_workspace(template="coding", project="app"):
    root = tempfile.mkdtemp(prefix="dais-router-")
    env = dict(os.environ, DAIS_HOME=root, NO_COLOR="1")
    subprocess.run([os.path.join(REPO, "dais"), "init", root], env=env, check=True, capture_output=True)
    subprocess.run([os.path.join(REPO, "dais"), "scaffold", project, "--template", template],
                   env=env, check=True, capture_output=True)
    return root


class TestRouterT3Native(unittest.TestCase):
    def setUp(self):
        self.root = _make_workspace()

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def test_agent_setup_defaults_and_frontmatter_overrides(self):
        s = router.agent_setup(self.root, "app", "engineer")
        self.assertEqual(s["provider"], "claudeAgent")
        self.assertEqual(s["model"], "claude-opus-5-6")
        self.assertEqual(s["access"], "edit")
        self.assertEqual(s["options"].get("effort"), "high")

        # Override qa to antigravity / gemini-4-neon
        qa_md = os.path.join(self.root, "projects", "app", "agents", "qa.md")
        with open(qa_md, "w", encoding="utf-8") as fh:
            fh.write("---\nprovider: antigravity\nmodel: gemini-4-neon\neffort: xhigh\n---\n# QA\n")
        qs = router.agent_setup(self.root, "app", "qa")
        self.assertEqual(qs["provider"], "antigravity")
        self.assertEqual(qs["model"], "gemini-4-neon")
        self.assertEqual(qs["options"].get("thought_level"), "xhigh")
        self.assertEqual(qs["access"], "review")

    def test_priority_tiers_override_model_and_effort(self):
        eng_md = os.path.join(self.root, "projects", "app", "agents", "engineer.md")
        with open(eng_md, "w", encoding="utf-8") as fh:
            fh.write("---\nmodel_by_priority: critical=claude-opus-5-6, low=claude-haiku-5-5\n"
                     "effort_by_priority: critical=max, low=low\n---\n# Engineer\n")
        base = router.agent_setup(self.root, "app", "engineer")
        hi = router.resolve_for_priority(base, "critical")
        lo = router.resolve_for_priority(base, "low")
        self.assertEqual(hi["model"], "claude-opus-5-6")
        self.assertEqual(hi["options"]["effort"], "max")
        self.assertEqual(lo["model"], "claude-haiku-5-5")
        self.assertEqual(lo["options"]["effort"], "low")

    def test_reactive_dispatch_priority_and_dependencies(self):
        conn = MC.open_db(os.path.join(self.root, "dais.db"))
        m = MC.load(router._machine_for(self.root, "app"))
        t1 = MC.create_task(conn, m, "app", "Low task", state="ready", priority="low")
        t2 = MC.create_task(conn, m, "app", "Critical task", state="ready", priority="critical")
        role, tid = router.dispatch_next(self.root, "app", conn=conn)
        self.assertEqual((role, tid), ("engineer", t2))

        # Blocked task is skipped while predecessor is open OR cancelled (only 'done' unblocks)
        t3 = MC.create_task(conn, m, "app", "Blocked critical", state="ready", priority="critical", blocked_on=t1)
        conn.execute("UPDATE tasks SET status='done' WHERE id=?", (t2,))
        conn.commit()
        role, tid = router.dispatch_next(self.root, "app", conn=conn)
        self.assertEqual((role, tid), ("engineer", t1))
        self.assertNotEqual(tid, t3)

        # Cancelling predecessor MUST keep downstream blocked (not auto-released!)
        conn.execute("UPDATE tasks SET status='cancelled' WHERE id=?", (t1,))
        conn.commit()
        self.assertEqual(router.dispatch_next(self.root, "app", conn=conn), ("", ""))

        # Only 'done' releases downstream
        conn.execute("UPDATE tasks SET status='done' WHERE id=?", (t1,))
        conn.commit()
        self.assertEqual(router.dispatch_next(self.root, "app", conn=conn), ("engineer", t3))

    def test_per_task_reactive_idle_does_not_block_sibling_task(self):
        conn = MC.open_db(os.path.join(self.root, "dais.db"))
        m = MC.load(router._machine_for(self.root, "app"))
        t1 = MC.create_task(conn, m, "app", "Unactionable high task", state="ready", priority="high")
        t2 = MC.create_task(conn, m, "app", "Actionable sibling task", state="ready", priority="medium")
        # Simulate engineer succeeding on t1 without transitioning it
        conn.execute(
            "INSERT INTO runs(project, agent, task_id, status, started_at, ended_at) "
            "VALUES('app', 'engineer', ?, 'succeeded', datetime('now','-2 minutes'), datetime('now','-1 minute'))",
            (t1,),
        )
        conn.execute("UPDATE tasks SET updated_at=datetime('now','-5 minutes') WHERE id=?", (t1,))
        conn.execute("UPDATE task_events SET at=datetime('now','-5 minutes') WHERE task_id=?", (t1,))
        conn.commit()

        # t1 is idle-skipped, but engineer STILL dispatches onto t2!
        reasons = []
        self.assertEqual(router.decide(self.root, "app", conn=conn, reasons=reasons), "engineer")
        self.assertEqual(router.dispatch_next(self.root, "app", conn=conn), ("engineer", t2))
        self.assertTrue(any(t1 in r for r in reasons))

        # Editing t1 after ended_at immediately wakes t1 back up
        conn.execute("UPDATE tasks SET notes='Approved', updated_at=datetime('now') WHERE id=?", (t1,))
        conn.commit()
        self.assertEqual(router.dispatch_next(self.root, "app", conn=conn), ("engineer", t1))

    def test_budget_and_quiet_hours_and_idle_check(self):
        self.assertEqual(router.parse_budget("2M"), ("tokens", 2_000_000))
        self.assertEqual(router.parse_budget("500k"), ("tokens", 500_000))
        self.assertEqual(router.parse_budget("$12.50"), ("usd", 12.5))
        self.assertTrue(router.in_quiet_hours("23-7", 2))
        self.assertFalse(router.in_quiet_hours("23-7", 14))

        conn = MC.open_db(os.path.join(self.root, "dais.db"))
        fp = router.board_fingerprint(conn, "app")
        cpath = os.path.join(self.root, "projects", "app", ".cadence-lead")
        with open(cpath, "w", encoding="utf-8") as fh:
            fh.write(fp + "\n")
        self.assertIn("board unchanged", router.cadence_idle_reason(self.root, "app", "lead", fp))

    def test_lint_allows_repo_optional_departments(self):
        env = dict(os.environ, DAIS_HOME=self.root, NO_COLOR="1")
        for tmpl in ("marketing", "support", "ops", "advisory"):
            subprocess.run([os.path.join(REPO, "dais"), "scaffold", f"dept-{tmpl}", "--template", tmpl],
                           env=env, check=True, capture_output=True)
            errs, _warns = router.lint_project(self.root, f"dept-{tmpl}")
            self.assertEqual(errs, [], f"{tmpl}: {errs}")


if __name__ == "__main__":
    unittest.main()
