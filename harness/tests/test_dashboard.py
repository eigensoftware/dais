"""Tests for `board.py` + plain CLI renderers in `dashboard.py`."""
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

import board as B
import dashboard as D
import machine as MC


class TestDashboardAndBoard(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="dais-dash-")
        env = dict(os.environ, DAIS_HOME=self.root, NO_COLOR="1")
        subprocess.run([os.path.join(REPO, "dais"), "init", self.root], env=env, check=True, capture_output=True)
        subprocess.run([os.path.join(REPO, "dais"), "scaffold", "acme"], env=env, check=True, capture_output=True)

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def test_snapshot_and_plain_render_show_live_t3_runs_and_gates(self):
        conn = MC.open_db(os.path.join(self.root, "dais.db"))
        m = MC.load(os.path.join(self.root, "projects", "acme", "machine.json"))
        t1 = MC.create_task(conn, m, "acme", "Review Q1 roadmap", state="proposal_review", priority="high")
        t2 = MC.create_task(conn, m, "acme", "Build auth", state="doing", priority="critical")
        conn.execute(
            "INSERT INTO runs(project, agent, task_id, status, model, provider, thread_id, thread_link, activity, heartbeat_at) "
            "VALUES('acme', 'engineer', ?, 'running', 'claude-opus-5-6', 'claudeAgent', 'thr_1', 't3-thread://v2/1', 'Editing auth.ts', datetime('now'))",
            (t2,),
        )
        conn.commit()

        snap = B.load_snapshot(conn, root=self.root)
        self.assertEqual(D.gate_count(snap), 1)
        self.assertEqual(len(snap.projects[0].live_runs), 1)
        self.assertEqual(snap.projects[0].live_runs[0]["activity"], "Editing auth.ts")

        plain = D.render_plain(snap, color=False)
        self.assertIn("1 running", plain)
        self.assertIn("1 need you", plain)
        self.assertIn("Editing auth.ts", plain)
        self.assertIn(t1, plain)

        proj_txt = D.render_project(self.root, "acme", color=False)
        self.assertIn("claudeAgent", proj_txt)
        self.assertIn("claude-opus-5-6", proj_txt)


if __name__ == "__main__":
    unittest.main()
