"""Tests for `dais web` (3D HQ static serving + T3-native REST/SSE API)."""
import importlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from unittest import mock

HARNESS = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
REPO = os.path.dirname(HARNESS)
sys.path.insert(0, HARNESS)


def _iso_env(root):
    iso = os.path.join(root, "_iso")
    return {
        "DAIS_DISPATCH_DIR": os.path.join(iso, "dispatch"),
        "DAIS_T3_CONFIG": os.path.join(iso, "t3.json"),
        "DAIS_WEB_TOKEN_FILE": os.path.join(iso, "web-token"),
        "DAIS_CLAUDE_QUOTA_FILE": os.path.join(iso, "claude-quota.json"),
        "DAIS_T3_USERDATA": os.path.join(root, "no-t3-userdata"),
        "DAIS_AGY_DISABLE": "1",
        "DAIS_CLAUDE_PROBE_DISABLE": "1",
    }


def _init_sandbox():
    root = tempfile.mkdtemp(prefix="dais-web-")
    env = {**os.environ, **_iso_env(root), "DAIS_HOME": root, "NO_COLOR": "1"}
    subprocess.run([os.path.join(REPO, "dais"), "init", root], env=env, check=True, capture_output=True)
    subprocess.run([os.path.join(REPO, "dais"), "scaffold", "demo"], env=env, check=True, capture_output=True)
    return root


def _dais(root, *args):
    env = {**os.environ, **_iso_env(root), "DAIS_HOME": root, "NO_COLOR": "1"}
    return subprocess.run([os.path.join(REPO, "dais"), *args], env=env, capture_output=True, text=True)


def _q(root, sql):
    c = sqlite3.connect(os.path.join(root, "dais.db"))
    try:
        return [r[0] for r in c.execute(sql).fetchall()]
    finally:
        c.close()


class WebTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = _init_sandbox()
        # Never read or write the host machine's ~/.dais/ or ~/.t3/ state
        # (even when run standalone via unittest without conftest.py).
        iso_env = _iso_env(cls.root)
        t3_env = mock.patch.dict(os.environ, iso_env)
        t3_env.start()
        cls.addClassCleanup(t3_env.stop)
        import scheduler as SC
        import t3_usage
        for attr, val in (("DISPATCH_DIR", iso_env["DAIS_DISPATCH_DIR"]),
                          ("T3_CONFIG_PATH", iso_env["DAIS_T3_CONFIG"])):
            p = mock.patch.object(SC, attr, val)
            p.start()
            cls.addClassCleanup(p.stop)
        t3_usage.clear_cache()
        cls.addClassCleanup(t3_usage.clear_cache)
        _dais(cls.root, "task", "add", "demo", "Approve me", "--id", "d-1", "--status", "proposal_review",
              "--notes", "WHAT: a thing. WHY NOW: because.")
        _dais(cls.root, "task", "add", "demo", "Build it", "--id", "d-2", "--status", "ready")
        cls.web = importlib.import_module("web")
        cls.token = "t0ken"
        cls.server = cls.web.make_server(cls.root, "127.0.0.1", 0, cls.token)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.web.stop_loop_thread(cls.root, wait=True)
        cls.server.shutdown()
        cls.server.server_close()
        shutil.rmtree(cls.root, ignore_errors=True)

    def _url(self, path, token=None):
        return f"http://127.0.0.1:{self.port}/{token or self.token}{path}"

    def _get(self, path, token=None, raw=False):
        with urllib.request.urlopen(self._url(path, token), timeout=10) as r:
            body = r.read().decode()
            return body if raw else json.loads(body)

    def _post(self, path, payload):
        req = urllib.request.Request(
            self._url(path),
            data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return r.status, json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode() or "{}")

    def test_wrong_token_is_404_everywhere(self):
        for path in ("/", "/api/snapshot", "/api/brief/d-1"):
            with self.assertRaises(urllib.error.HTTPError) as cm:
                self._get(path, token="nope")
            self.assertEqual(cm.exception.code, 404)

    def test_snapshot_json_carries_board_roles_and_t3_metadata(self):
        s = self._get("/api/snapshot")
        self.assertEqual(s["mode"], "t3-native")
        p = {x["name"]: x for x in s["projects"]}["demo"]
        ids = {t["id"] for ts in p["tasks_by_status"].values() for t in ts}
        self.assertIn("d-1", ids)
        self.assertIn("d-2", ids)
        self.assertIn("proposal_review", p["bands"]["NEEDS YOU"])
        self.assertIn("ready", p["bands"]["QUEUED"])
        self.assertIn("engineer", p["roles"])
        self.assertEqual(p["roles"]["engineer"]["provider"], "claudeAgent")
        self.assertIn("links", s)

    def test_edges_mirror_engine_prompts(self):
        e = self._get("/api/edges/d-1")
        approve = next(x for x in e["edges"] if x["verb"] == "approve")
        self.assertEqual(approve["by"], "founder")
        self.assertEqual([p["kind"] for p in approve["prompts"]], ["confirm"])

    def test_fire_guard_enforced_and_spawns(self):
        code, r = self._post("/api/fire", {"task": "d-1", "verb": "approve"})
        self.assertEqual(code, 409, r)
        self.assertIn("confirm", r["error"])
        self.assertEqual(_q(self.root, "SELECT status FROM tasks WHERE id='d-1'")[0], "proposal_review")

        _dais(self.root, "task", "add", "demo", "Approve me too", "--id", "d-3", "--status", "proposal_review")
        code, r = self._post("/api/fire", {"task": "d-3", "verb": "approve", "confirm": True})
        self.assertEqual(code, 200, r)
        self.assertTrue(r["result"]["spawned"])
        self.assertEqual(_q(self.root, "SELECT status FROM tasks WHERE id='d-3'")[0], "done")

    def test_fire_enforces_typed_confirm_attest_and_verify(self):
        # Release greenlight requires typed_confirm + attest:migration_reviewed (when touches_migrations != false)
        _dais(self.root, "task", "add", "demo", "Release v1", "--id", "rel-1", "--status", "release_review")
        code, r = self._post("/api/fire", {"task": "rel-1", "verb": "greenlight", "typed": "rel-1"})
        self.assertEqual(code, 409, r)
        self.assertIn("attest:migration_reviewed", r["error"])

        code, r = self._post("/api/fire", {
            "task": "rel-1", "verb": "greenlight",
            "typed": "rel-1", "attest": ["migration_reviewed"],
        })
        self.assertEqual(code, 200, r)
        self.assertEqual(_q(self.root, "SELECT status FROM tasks WHERE id='rel-1'")[0], "releasing")

        # QA pass requires verify:tests_pass
        _dais(self.root, "task", "add", "demo", "Check PR", "--id", "qa-1", "--status", "qa_review")
        code, r = self._post("/api/fire", {"task": "qa-1", "verb": "pass", "actor": "qa"})
        self.assertEqual(code, 409, r)
        self.assertIn("verify:tests_pass", r["error"])

        code, r = self._post("/api/fire", {"task": "qa-1", "verb": "pass", "actor": "qa", "verify": ["tests_pass"]})
        self.assertEqual(code, 200, r)
        self.assertEqual(_q(self.root, "SELECT status FROM tasks WHERE id='qa-1'")[0], "approved")

    def test_root_serves_built_3d_hq_bundle(self):
        html = self._get("/", raw=True)
        self.assertIn("<html", html)
        self.assertNotIn("frontend not built yet", html)

    def test_company_grouping_founder_run_detail_and_feed(self):
        _dais(self.root, "scaffold", "nimbus-mkt", "--template", "marketing", "--company", "Nimbus")
        with open(os.path.join(self.root, "dais.yaml"), "a", encoding="utf-8") as fh:
            fh.write("founder: Jack\n")

        import mcp_server as MCP
        started = MCP.call_tool("dais_run_start", {
            "project": "nimbus-mkt", "role": "writer",
            "activity": "Drafting launch thread",
        }, root=self.root)
        rid = started["run_id"]
        MCP.call_tool("dais_activity", {"run_id": rid, "activity": "Fact-checking product claims"}, root=self.root)

        snap = self._get("/api/snapshot")
        self.assertEqual(snap["founder"]["name"], "Jack")
        nm = {p["name"]: p for p in snap["projects"]}["nimbus-mkt"]
        self.assertEqual(nm["company"], "Nimbus")
        self.assertEqual(len(nm["running"][0]["events"]), 2)
        self.assertTrue(any(e["message"] == "Fact-checking product claims" for e in snap["recent_feed"]))

        detail = self._get(f"/api/run/{rid}")
        self.assertEqual(detail["run"]["id"], rid)
        self.assertEqual([e["kind"] for e in detail["events"]], ["start", "activity"])

        feed = self._get("/api/feed?company=Nimbus&limit=10")
        self.assertGreaterEqual(len(feed["events"]), 2)
        self.assertTrue(all(e["company"] == "Nimbus" for e in feed["events"]))

    def _assert_transition(self, event, tid, verb, from_state, to_state, actor):
        """One feed entry for one fired edge. `ts` must be a real stamp: the column is `at`, not `ts`."""
        self.assertRegex(event["ts"] or "", r"^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$")
        self.assertEqual(
            {k: event[k] for k in ("kind", "project", "task_id", "verb", "from_state", "to_state", "actor", "agent")},
            {"kind": "transition", "project": "demo", "task_id": tid, "verb": verb,
             "from_state": from_state, "to_state": to_state, "actor": actor, "agent": actor},
        )

    def test_feed_has_founder_transitions_from_migrated_db(self):
        import board as B
        _dais(self.root, "task", "add", "demo", "Feed gate", "--id", "feed-1", "--status", "proposal_review")
        code, r = self._post("/api/fire", {"task": "feed-1", "verb": "request_changes"})
        self.assertEqual(code, 200, r)
        want = ("feed-1", "request_changes", "proposal_review", "proposed", "founder")

        # The unit, the endpoint and the snapshot all read the same query.
        conn = self.web._conn(self.root)
        try:
            direct = B.recent_feed(conn, root=self.root, limit=200)
        finally:
            conn.close()
        for events in (direct, self._get("/api/feed?limit=200")["events"], self._get("/api/snapshot")["recent_feed"]):
            hits = [e for e in events if e["kind"] == "transition" and e["task_id"] == "feed-1"]
            self.assertEqual(len(hits), 1)
            self._assert_transition(hits[0], *want)
        self.assertEqual(direct, sorted(direct, key=lambda e: (e["ts"], e["id"]), reverse=True))

    def test_feed_limit_keeps_the_newest_transitions(self):
        import board as B
        _dais(self.root, "task", "add", "demo", "Feed order", "--id", "feed-2", "--status", "proposal_review")
        conn = self.web._conn(self.root)
        try:
            # Uncommitted rows: the shared sandbox stays clean. The newest stamp has the lowest id.
            for verb, at in (("newest", "2999-01-03 00:00:00"), ("middle", "2999-01-02 00:00:00"), ("oldest", "2999-01-01 00:00:00")):
                conn.execute("INSERT INTO task_events(task_id,project,verb,from_state,to_state,actor,at) "
                             "VALUES('feed-2','demo',?,'a','b','founder',?)", (verb, at))
            self.assertEqual([e["verb"] for e in B.recent_feed(conn, root=self.root, limit=1)], ["newest"])
            self.assertEqual([e["verb"] for e in B.recent_feed(conn, root=self.root, limit=3)], ["newest", "middle", "oldest"])
        finally:
            conn.rollback()
            conn.close()

    def test_run_detail_has_the_transitions_of_that_run_only(self):
        import mcp_server as MCP
        for tid in ("run-t1", "run-t2"):
            _dais(self.root, "task", "add", "demo", f"Work {tid}", "--id", tid, "--status", "ready")
        rid = MCP.call_tool("dais_run_start", {"project": "demo", "role": "engineer", "task_id": "run-t1"}, root=self.root)["run_id"]
        MCP.call_tool("dais_fire", {"task_id": "run-t1", "verb": "claim", "actor": "engineer", "run_id": rid}, root=self.root)
        MCP.call_tool("dais_run_end", {"run_id": rid, "status": "succeeded", "summary": "Claimed it."}, root=self.root)

        conn = sqlite3.connect(os.path.join(self.root, "dais.db"))
        # Out of range on each side, and one by another actor inside the range.
        for actor, shift in (("engineer", "-1 hour"), ("engineer", "+1 hour"), ("qa", "+0 seconds")):
            conn.execute("INSERT INTO task_events(task_id,project,verb,from_state,to_state,actor,at) "
                         "VALUES('run-t2','demo','claim','ready','doing',?,datetime('now',?))", (actor, shift))
        conn.commit()
        conn.close()

        detail = self._get(f"/api/run/{rid}")
        self.assertEqual(len(detail["transitions"]), 1, detail["transitions"])
        t = detail["transitions"][0]
        self.assertTrue(detail["run"]["started_at"] <= t["ts"] <= detail["run"]["ended_at"])
        self.assertEqual((t["task_id"], t["verb"], t["from_state"], t["to_state"], t["actor"]),
                         ("run-t1", "claim", "ready", "doing", "engineer"))
        self._assert_transition(
            next(e for e in self._get("/api/feed?limit=200")["events"] if e["kind"] == "transition" and e["task_id"] == "run-t1"),
            "run-t1", "claim", "ready", "doing", "engineer")

    def test_metrics_and_stats_today_on_snapshot(self):
        code, r = self._post("/api/metrics", {
            "project": "demo",
            "metrics": [
                {"key": "mrr", "label": "MRR", "value": "$2,400", "delta": "+15%", "trend": "up", "headline": True},
                {"key": "users", "label": "Users", "value": "312", "trend": "up"},
            ],
        })
        self.assertEqual(code, 200, r)
        # Merge update preserves existing keys and updates one
        code, r = self._post("/api/metrics", {
            "project": "demo",
            "metrics": [{"key": "users", "label": "Users", "value": "340", "delta": "+28", "trend": "up", "headline": True}],
            "merge": True,
        })
        self.assertEqual(code, 200, r)
        snap = self._get("/api/snapshot")
        demo = {p["name"]: p for p in snap["projects"]}["demo"]
        self.assertEqual(len(demo["metrics"]["items"]), 2)
        by_k = {it["key"]: it for it in demo["metrics"]["items"]}
        self.assertEqual(by_k["mrr"]["value"], "$2,400")
        self.assertEqual(by_k["users"]["value"], "340")
        self.assertIn("runs", demo["stats_today"])
        self.assertIn("tokens", demo["stats_today"])

    def test_task_add_and_set_via_api(self):
        code, r = self._post("/api/task/add", {"project": "demo", "title": "Quick task from HQ", "priority": "high"})
        self.assertEqual(code, 200, r)
        tid = r["id"]
        code, r = self._post("/api/task", {"task": tid, "notes": "from the 3D HQ", "priority": "critical"})
        self.assertEqual(code, 200, r)
        self.assertIn("from the 3D HQ", _q(self.root, f"SELECT notes FROM tasks WHERE id='{tid}'")[0])
        self.assertEqual(_q(self.root, f"SELECT priority FROM tasks WHERE id='{tid}'")[0], "critical")

    def test_brief_machine_cost_retro_settings_series_and_sse(self):
        self.assertIn("WHY NOW", self._get("/api/brief/d-1", raw=True))
        self.assertIn("dais cost", self._get("/api/cost", raw=True))
        self.assertIn("dais retro", self._get("/api/retro", raw=True))
        m = self._get("/api/machine/demo")
        self.assertIn("proposal_review", m["states"])

        st = self._get("/api/settings")
        self.assertIn("t3", st)
        demo = {p["name"]: p for p in st["projects"]}["demo"]
        self.assertEqual(demo["roles"]["engineer"]["provider"], "claudeAgent")

        conn = sqlite3.connect(os.path.join(self.root, "dais.db"))
        conn.execute(
            "INSERT INTO runs(project,agent,status,started_at,ended_at,input_tokens,cost_usd,provider,model,activity,thread_id,thread_link) "
            "VALUES('demo','engineer','running',datetime('now','-5 minutes'),NULL,45000,0.45,'claudeAgent','claude-opus-5-6','Writing tests','thr_1','t3-thread://v2/env-1/test')"
        )
        conn.commit()
        conn.close()

        snap = self._get("/api/snapshot")
        demo_p = {x["name"]: x for x in snap["projects"]}["demo"]
        self.assertEqual(len(demo_p["running"]), 1)
        self.assertEqual(demo_p["running"][0]["activity"], "Writing tests")
        self.assertEqual(demo_p["running"][0]["thread_link"], "t3code://threads/env-1/test")

        # Verify _normalize_t3_url preserves encoded %3A inside delegated thread IDs for TanStack Router
        delegated = "thread:delegated-task:command%3Amcp%3Aabc%3Adelegate-task%3Adef"
        md_link = f"[\\[Dais\\] web-eng putw-4](t3-thread://v2/env-123/{delegated})"
        norm = self.web._normalize_t3_url(md_link, delegated, "env-123")
        self.assertEqual(
            norm,
            "t3code://threads/env-123/thread%3Adelegated-task%3Acommand%253Amcp%253Aabc%253Adelegate-task%253Adef",
        )
        self.assertEqual(
            self.web._normalize_t3_url(None, delegated, "env-123"),
            norm,
        )
        self.assertEqual(
            self.web._normalize_t3_url("t3code://threads/env-123/thr_1"),
            "t3code://threads/env-123/thr_1",
        )

        ser = self._get("/api/series?days=7")
        self.assertEqual(len(ser["days"]), 7)
        self.assertEqual(ser["tiles"]["tokens_today"], 45000)

        with urllib.request.urlopen(urllib.request.Request(self._url("/api/events")), timeout=10) as r:
            self.assertIn("text/event-stream", r.headers.get("Content-Type", ""))
            line = r.readline().decode()
            while not line.strip():
                line = r.readline().decode()
            self.assertTrue(line.startswith("data: "))
            self.assertIn("projects", json.loads(line[6:]))

    def test_loop_pause_resume_and_tick(self):
        self.addCleanup(self.web.stop_loop_thread, self.root, wait=True)
        import scheduler as SC
        real_dotdir = os.path.realpath(os.path.join(os.path.expanduser("~"), ".dais"))
        self.assertFalse(os.path.realpath(SC._dispatch_dir()).startswith(real_dotdir))
        self.assertFalse(os.path.realpath(SC._t3_config_path()).startswith(real_dotdir))

        code, r = self._post("/api/loop", {"action": "pause"})
        self.assertEqual(code, 200, r)
        self.assertTrue(os.path.exists(os.path.join(self.root, "projects", ".paused")))
        code, r = self._post("/api/loop", {"action": "resume"})
        self.assertEqual(code, 200, r)
        self.assertFalse(os.path.exists(os.path.join(self.root, "projects", ".paused")))
        # Tick must stay isolated (no host ~/.dais/t3.json webhook read, no host dispatch packet).
        code, r = self._post("/api/loop", {"action": "tick"})
        self.assertEqual(code, 200, r)
        self.assertEqual(r["result"].get("dispatched"), [])
        self.web.stop_loop_thread(self.root, wait=True)

    def _bounces(self):
        """{task id: bounces} as the HQ gets it."""
        demo = {p["name"]: p for p in self._get("/api/snapshot")["projects"]}["demo"]
        return {t["id"]: t["bounces"] for ts in demo["tasks_by_status"].values() for t in ts}

    def _move(self, tid, status):
        conn = sqlite3.connect(os.path.join(self.root, "dais.db"))
        conn.execute("UPDATE tasks SET status=? WHERE id=?", (status, tid))
        conn.commit()
        conn.close()

    def test_bounces_follow_the_fix_lineage_up_to_the_escalation(self):
        _dais(self.root, "task", "add", "demo", "Shaky work", "--id", "b-1", "--status", "qa_review")
        _dais(self.root, "task", "add", "demo", "Calm work", "--id", "b-2", "--status", "qa_review")
        self.assertEqual(self._bounces()["b-1"], 0)

        chain = ["b-1"]
        for n in (1, 2):
            code, r = self._post("/api/fire", {"task": chain[-1], "verb": "fail", "actor": "qa"})
            self.assertEqual((code, r["result"]["to"]), (200, "blocked"), r)
            chain.append(r["result"]["spawned"][0]["id"])
            # The task and each of its fixes share one count.
            got = self._bounces()
            self.assertEqual({t: got[t] for t in chain}, dict.fromkeys(chain, n))
            self._move(chain[-1], "qa_review")

        code, r = self._post("/api/fire", {"task": chain[-1], "verb": "fail", "actor": "qa"})
        self.assertEqual((code, r["result"]["to"], r["result"]["spawned"]), (200, "escalated", []), r)
        got = self._bounces()
        self.assertEqual({t: got[t] for t in chain}, dict.fromkeys(chain, 3))
        self.assertEqual(got["b-2"], 0)

        # The number on the folder is the number that the engine holds against its limit.
        conn = self.web._conn(self.root)
        try:
            self.assertEqual({self.web.MC._fires_of(conn, t, "fail") for t in chain}, {3})
        finally:
            conn.close()

        # Closed work carries no tags.
        self._move("b-1", "cancelled")
        self.assertEqual(self._bounces()["b-1"], 0)

    def test_bounces_count_agents_and_not_the_founder(self):
        _dais(self.root, "task", "add", "demo", "Think again", "--id", "b-3", "--status", "proposal_review")
        code, r = self._post("/api/fire", {"task": "b-3", "verb": "request_changes"})
        self.assertEqual(code, 200, r)
        self.assertEqual(self._bounces()["b-3"], 0)

        # `request_changes` belongs to the founder on one edge of this machine and to the editor on another one.
        _dais(self.root, "scaffold", "copy", "--template", "marketing")
        _dais(self.root, "task", "add", "copy", "Draft", "--id", "c-1", "--status", "brief_review")
        self.assertEqual(self._post("/api/fire", {"task": "c-1", "verb": "request_changes"})[0], 200)
        self._move("c-1", "brand_review")
        code, r = self._post("/api/fire", {"task": "c-1", "verb": "request_changes", "actor": "editor"})
        self.assertEqual(code, 200, r)
        copy = {p["name"]: p for p in self._get("/api/snapshot")["projects"]}["copy"]
        self.assertEqual(copy["tasks_by_status"]["writing"][0]["bounces"], 1)


class BounceCountTest(unittest.TestCase):
    """`machine.bounce_counts` on its own: old databases, and the price of a big board."""

    M = {"edges": [{"from": "qa", "to": "blocked", "by": "qa", "verb": "fail", "bounce": {"after": 2, "to": "up"}}]}

    def _db(self, *ddl):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        for sql in ddl:
            conn.execute(sql)
        self.addCleanup(conn.close)
        return conn

    EVENTS = "CREATE TABLE task_events(id INTEGER PRIMARY KEY, task_id TEXT, verb TEXT, actor TEXT)"
    LINKS = "CREATE TABLE task_links(id INTEGER PRIMARY KEY, parent_id TEXT, child_id TEXT, rel TEXT)"
    RUNS = "CREATE TABLE run_tasks(id INTEGER PRIMARY KEY, run_id INTEGER, task_id TEXT, verb TEXT)"

    def test_older_databases(self):
        import machine as MC
        self.assertEqual(MC.bounce_counts(self._db(), [("t", self.M)]), {})
        runs_only = self._db(self.RUNS)
        runs_only.execute("INSERT INTO run_tasks(run_id,task_id,verb) VALUES(1,'t','fail')")
        self.assertEqual(MC.bounce_counts(runs_only, [("t", self.M), ("u", None)]), {"t": 1})

    def test_a_verb_with_a_custom_name_counts_when_it_has_a_limit(self):
        import machine as MC
        conn = self._db(self.EVENTS)
        conn.execute("INSERT INTO task_events(task_id,verb,actor) VALUES('t','reopen','checker')")
        edge = {"from": "a", "to": "b", "by": "checker", "verb": "reopen"}
        self.assertEqual(MC.bounce_counts(conn, [("t", {"edges": [edge]})]), {})
        self.assertEqual(MC.bounce_counts(conn, [("t", {"edges": [dict(edge, bounce={"after": 1, "to": "c"})]})]), {"t": 1})

    def test_the_number_of_queries_does_not_grow_with_the_board(self):
        import machine as MC
        conn = self._db(self.EVENTS, self.LINKS, self.RUNS)
        for i in range(300):
            conn.execute("INSERT INTO task_events(task_id,verb,actor) VALUES(?,'fail','qa')", (f"t{i}",))
            conn.execute("INSERT INTO task_links(parent_id,child_id,rel) VALUES(?,?,'blocks_parent')", (f"t{i}", f"fix{i}"))
        seen = []
        conn.set_trace_callback(seen.append)
        got = MC.bounce_counts(conn, [(f"{k}{i}", self.M) for i in range(300) for k in ("t", "fix")])
        conn.set_trace_callback(None)
        self.assertEqual(set(got.values()), {1})
        self.assertEqual(len(got), 600)
        self.assertLessEqual(len(seen), 3, seen)


if __name__ == "__main__":
    unittest.main()
