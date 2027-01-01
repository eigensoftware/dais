"""Phase 3 backend: shipped history, quiet hours on the snapshot, and the milestones engine.
Every test runs in its own temporary workspace."""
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

import board as B
import machine as MC
import mcp_server as MCP
import milestones as MS
import router
import t3_usage
import web as W

MIGRATION = os.path.join(HARNESS, "migrations", "0020_milestones.sql")


def _dais(root, *args):
    env = dict(os.environ, DAIS_HOME=root, NO_COLOR="1")
    return subprocess.run([os.path.join(REPO, "dais"), *args], env=env, check=True, capture_output=True, text=True)


class Sandbox(unittest.TestCase):
    """Two companies: Acme (acme-app, acme-ops) and Globex (globex-app)."""

    @classmethod
    def setUpClass(cls):
        cls.template = tempfile.mkdtemp(prefix="dais-phase3-tpl-")
        cls.addClassCleanup(shutil.rmtree, cls.template, ignore_errors=True)
        _dais(cls.template, "init", cls.template)
        _dais(cls.template, "scaffold", "acme-app", "--template", "lean", "--company", "Acme")
        _dais(cls.template, "scaffold", "acme-ops", "--template", "ops", "--company", "Acme")
        _dais(cls.template, "scaffold", "globex-app", "--template", "lean", "--company", "Globex")

    def setUp(self):
        base = tempfile.mkdtemp(prefix="dais-phase3-")
        self.addCleanup(shutil.rmtree, base, ignore_errors=True)
        self.root = os.path.join(base, "ws")
        shutil.copytree(self.template, self.root)
        # Never read or write the host machine's ~/.dais/ or ~/.t3/ state.
        iso = os.path.join(base, "_iso")
        env = mock.patch.dict(os.environ, {
            "DAIS_DISPATCH_DIR": os.path.join(iso, "dispatch"),
            "DAIS_T3_CONFIG": os.path.join(iso, "t3.json"),
            "DAIS_WEB_TOKEN_FILE": os.path.join(iso, "web-token"),
            "DAIS_CLAUDE_QUOTA_FILE": os.path.join(iso, "claude-quota.json"),
            "DAIS_T3_USERDATA": os.path.join(base, "no-t3"),
            "DAIS_AGY_DISABLE": "1",
            "DAIS_CLAUDE_PROBE_DISABLE": "1",
        })
        env.start()
        self.addCleanup(env.stop)
        t3_usage.clear_cache()
        self.addCleanup(t3_usage.clear_cache)
        self.conn = self.connect()

    def connect(self):
        conn = MC.open_db(os.path.join(self.root, "dais.db"))
        self.addCleanup(conn.close)
        return conn

    def task(self, tid, project="acme-app", status="done", updated_at="2026-01-01 00:00:00", event_at=None):
        self.conn.execute(
            "INSERT INTO tasks(id, project, title, status, updated_at) VALUES(?,?,?,?,?)",
            (tid, project, f"Title {tid}", status, updated_at))
        for at in ([event_at] if isinstance(event_at, str) else event_at or []):
            self.conn.execute(
                "INSERT INTO task_events(task_id, project, verb, from_state, to_state, actor, at) "
                "VALUES(?,?,'ship','doing',?,'founder',?)", (tid, project, status, at))
        self.conn.commit()

    def ship(self, n, project="acme-app", prefix="bulk"):
        for i in range(n):
            self.task(f"{prefix}-{i:03d}", project)

    def metrics_file(self, project, items):
        with open(os.path.join(self.root, "projects", project, "metrics.json"), "w", encoding="utf-8") as fh:
            json.dump({"updated_at": "2026-01-01 00:00:00", "items": items}, fh)

    def sample(self, project, key, value, at):
        self.conn.execute(
            "INSERT INTO metric_samples(project, metric_key, raw_value, num_value, observed_at) VALUES(?,?,?,?,?)",
            (project, key, str(value), value, at))
        self.conn.commit()

    def add(self, **over):
        body = {"company": "Acme", "project": "acme-app", "metric_key": "mrr", "target": 1000, **over}
        return MS.add_milestone(self.conn, self.root, {k: v for k, v in body.items() if v is not None})

    def items(self, source=None, conn=None, **kw):
        out = MS.evaluate_milestones(conn or self.conn, self.root, **kw)["items"]
        return {it["key"]: it for it in out if source in (None, it["source"])}


class MigrationTest(Sandbox):
    def test_the_runner_applies_it_and_a_second_pass_changes_nothing(self):
        applied = self.conn.execute(
            "SELECT COUNT(*) FROM schema_version WHERE filename='0020_milestones.sql'").fetchone()[0]
        self.assertEqual(applied, 1)
        self.add()
        MS.ack_milestone(self.conn, {"key": "custom:1", "company": "Acme", "label": "L"})
        schema = [tuple(r) for r in self.conn.execute("SELECT name, sql FROM sqlite_master ORDER BY name")]
        self.conn.executescript(open(MIGRATION, encoding="utf-8").read())
        _dais(self.root, "migrate")
        self.assertEqual(
            [tuple(r) for r in self.conn.execute("SELECT name, sql FROM sqlite_master ORDER BY name")], schema)
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM milestones").fetchone()[0], 1)
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM milestone_celebrations").fetchone()[0], 1)

    def test_an_existing_workspace_gets_the_tables_from_dais_migrate(self):
        self.conn.executescript(
            "DROP TABLE milestones; DROP TABLE milestone_celebrations;"
            "DELETE FROM schema_version WHERE filename='0020_milestones.sql';")
        self.ship(10)

        # Before the upgrade: reads degrade to the derived milestones, writes say what to do.
        snap = W.snapshot_json(self.root)
        self.assertIn("shipped:acme:10", [it["key"] for it in snap["milestones"]["items"]])
        self.assertEqual(snap["milestones"]["recent_celebrations"], [])
        for code, out in (
            W.milestone_add(self.root, {"company": "Acme", "metric_key": "mrr", "target": 1}),
            W.milestone_delete(self.root, {"id": 1}),
            W.milestone_ack(self.root, {"key": "k", "company": "Acme", "label": "L"}),
        ):
            self.assertEqual(code, 409)
            self.assertIn("dais migrate", out["error"])

        _dais(self.root, "migrate")
        self.assertEqual(self.add()[0], 200)


class ShippedTest(Sandbox):
    def test_shipped_states(self):
        self.assertEqual(B._shipped_states(None), {"done"})
        self.assertEqual(B._shipped_states({"states": {
            "todo": {}, "published": {"terminal": True}, "filed": {"band": "ARCHIVE"},
            "hidden": {"terminal": True, "band": "WAITING"},
            "cancelled": {"terminal": True}, "canceled": {"terminal": True}, "rejected": {"terminal": True},
            "abandoned": {"terminal": True}, "wont_do": {"terminal": True},
        }}), {"published", "filed", "hidden"})

    def test_counts_exclude_cancelled_open_and_archived_work(self):
        self.task("a-1")
        self.task("a-2")
        self.task("a-3", status="cancelled")
        self.task("a-4", status="doing")
        self.task("g-1", "globex-app")
        self.assertEqual(B.shipped_counts(self.conn, self.root), {"acme-app": 2, "acme-ops": 0, "globex-app": 1})
        self.assertEqual(B.shipped_by_company(self.conn, self.root), {"Acme": 2, "Globex": 1})
        snap = {p["name"]: p["shipped_total"] for p in W.snapshot_json(self.root)["projects"]}
        self.assertEqual(snap, {"acme-app": 2, "acme-ops": 0, "globex-app": 1})

        _dais(self.root, "archive", "globex-app")
        self.assertNotIn("globex-app", B.shipped_counts(self.conn, self.root))
        self.assertEqual(B.shipped_history(self.conn, self.root)["totals"], {"Acme": 2})

    def test_history_uses_the_last_ship_event_and_orders_oldest_first(self):
        # updated_at would give the opposite order: a later edit moved a-1.
        self.task("a-1", updated_at="2026-09-09 00:00:00", event_at=["2026-02-01 00:00:00", "2026-03-01 00:00:00"])
        self.task("a-2", "acme-ops", updated_at="2026-04-01 00:00:00")          # no event: falls back
        self.task("g-2", "globex-app", updated_at="2026-01-01 00:00:00", event_at="2026-05-01 00:00:00")
        self.task("g-1", "globex-app", updated_at="2026-01-01 00:00:00", event_at="2026-05-01 00:00:00")
        self.task("a-9", status="cancelled", event_at="2026-01-15 00:00:00")
        hist = B.shipped_history(self.conn, self.root)
        self.assertEqual([(i["id"], i["shipped_at"]) for i in hist["items"]], [
            ("a-1", "2026-03-01 00:00:00"),
            ("a-2", "2026-04-01 00:00:00"),
            ("g-1", "2026-05-01 00:00:00"),          # same instant: id breaks the tie
            ("g-2", "2026-05-01 00:00:00"),
        ])
        self.assertEqual(hist["items"][0], {
            "id": "a-1", "project": "acme-app", "company": "Acme", "title": "Title a-1",
            "status": "done", "shipped_at": "2026-03-01 00:00:00"})
        self.assertEqual(hist["totals"], {"Acme": 2, "Globex": 2})

    def test_limit_keeps_the_newest_items_and_the_true_totals(self):
        for i in range(1, 6):
            self.task(f"a-{i}", updated_at=f"2026-01-0{i} 00:00:00")

        def ids(limit):
            hist = B.shipped_history(self.conn, self.root, limit=limit)
            self.assertEqual(hist["totals"], {"Acme": 5})
            return [i["id"] for i in hist["items"]]

        self.assertEqual(ids(2), ["a-4", "a-5"])
        self.assertEqual(ids(0), ["a-5"])
        self.assertEqual(ids("-3"), ["a-5"])
        self.assertEqual(len(ids("junk")), 5)

    def test_limit_has_a_ceiling_of_1000(self):
        self.conn.executemany(
            "INSERT INTO tasks(id, project, title, status) VALUES(?, 'acme-app', 't', 'done')",
            [(f"x-{i}",) for i in range(1005)])
        self.conn.commit()
        hist = B.shipped_history(self.conn, self.root, limit=99999)
        self.assertEqual(len(hist["items"]), 1000)
        self.assertEqual(hist["totals"], {"Acme": 1005})

    def test_history_without_a_transition_log(self):
        self.task("a-1", updated_at="2026-04-01 00:00:00")
        self.conn.execute("DROP TABLE task_events")
        self.assertEqual(B.shipped_history(self.conn, self.root)["items"][0]["shipped_at"], "2026-04-01 00:00:00")


class QuietHoursTest(Sandbox):
    def _projects(self, hour):
        with mock.patch.object(router, "_now_hour", lambda: hour):
            return {p["name"]: (p["quiet_hours"], p["in_quiet_hours"])
                    for p in W.snapshot_json(self.root)["projects"]}

    def test_snapshot_reports_the_window_and_whether_it_is_open(self):
        with open(os.path.join(self.root, "projects", "acme-app", "project.yaml"), "a", encoding="utf-8") as fh:
            fh.write("\nquiet_hours: 22-7\n")
        self.assertEqual(self._projects(23)["acme-app"], ("22-7", True))
        self.assertEqual(self._projects(12)["acme-app"], ("22-7", False))
        self.assertEqual(self._projects(23)["globex-app"], (None, False))


class CustomMilestoneTest(Sandbox):
    def test_add_returns_the_evaluated_milestone(self):
        self.sample("acme-app", "mrr", 900, "2026-01-01 00:00:00")
        self.sample("acme-app", "mrr", 250, "2026-01-02 00:00:00")       # the latest reading wins
        self.metrics_file("acme-app", [{"key": "mrr", "label": "MRR", "value": "$9k"}])
        code, out = self.add(unit="usd")
        self.assertEqual((code, out["ok"]), (200, True))
        self.assertEqual(out["milestone"], {
            "key": "custom:1", "id": 1, "source": "custom", "company": "Acme", "project": "acme-app",
            "metric_key": "mrr", "label": "mrr >= 1000", "op": ">=", "current": 250.0, "target": 1000.0,
            "unit": "usd", "progress": 0.25, "reached": False, "celebrated_at": None})
        self.assertEqual(self.items("custom"), {"custom:1": out["milestone"]})

        self.sample("acme-app", "mrr", 1000, "2026-01-03 00:00:00")
        item = self.items("custom")["custom:1"]
        self.assertEqual((item["current"], item["reached"], item["progress"]), (1000.0, True, 1.0))

    def test_display_values_are_the_fallback(self):
        self.metrics_file("acme-app", [
            "not an object",
            {"key": "mrr", "label": "MRR", "value": "$12.5k"},
            {"key": "uptime", "label": "Uptime", "value": "98%"},
            {"key": "stripe", "label": "Stripe", "value": "Not connected"},
        ])
        self.assertEqual(self.add(target=10000)[1]["milestone"]["current"], 12500.0)
        self.assertEqual(self.add(metric_key="uptime", target=99)[1]["milestone"]["current"], 98.0)
        for over in ({"metric_key": "stripe"}, {"metric_key": "absent"}, {"project": None}, {"project": "gone"}):
            item = self.add(**over)[1]["milestone"]
            self.assertEqual((item["current"], item["reached"], item["progress"]), (None, False, 0.0), over)

    def test_parse_display_number(self):
        for raw, want in {
            "$12.5k": 12500.0, "98%": 98.0, "1,204": 1204.0, " 3 M ": 3e6, "-$5K": -5000.0, ".5": 0.5, 12: 12.0,
            "": None, None: None, True: None, "NaN": None, "inf": None, "1e999": None, "<= $25": None,
            "3/10": None, "12 users": None, "1.2.3": None, "k": None,
        }.items():
            self.assertEqual(MS.parse_display_number(raw), want, raw)

    def test_operators(self):
        for op, target, current, reached, progress in (
            (">=", 10, 10, True, 1.0), (">", 10, 10, False, 1.0), (">", 10, 11, True, 1.0),
            (">=", 10, 5, False, 0.5), (">=", 10, -5, False, 0.0), (">=", 0, -5, False, 0.0),
            ("<=", 10, 10, True, 1.0), ("<", 10, 10, False, 1.0), ("<", 10, 9, True, 1.0),
            ("<=", 10, 40, False, 0.25), ("<=", 0, 3, False, 0.0),
            ("==", 10, 10, True, 1.0), ("==", 10, 5, False, 0.5), ("==", 10, 20, False, 0.5),
        ):
            self.assertEqual(MS._progress(current, op, target), (reached, progress), (current, op, target))

    def test_invalid_input_is_refused_and_stores_nothing(self):
        for over in (
            {"company": None}, {"company": "  "}, {"company": 7}, {"metric_key": None}, {"metric_key": ""},
            {"target": None}, {"target": float("nan")}, {"target": float("inf")}, {"target": 10 ** 400},
            {"target": "1000"}, {"target": True}, {"op": "!="}, {"op": "=>"}, {"label": ["x"]},
            {"project": "../acme-app"}, {"project": ".."},
        ):
            code, out = self.add(**over)
            self.assertEqual(code, 400, over)
            self.assertTrue(out["error"], over)
        self.assertEqual(self.items("custom"), {})

    def test_delete_removes_the_milestone_and_its_celebration(self):
        self.add()
        self.add(label="Keep me")
        for key in ("custom:1", "custom:2"):
            MS.ack_milestone(self.conn, {"key": key, "company": "Acme", "label": key})
        self.assertEqual(MS.delete_milestone(self.conn, 1), (200, {"ok": True}))
        self.assertEqual(MS.delete_milestone(self.conn, 1), (404, {"error": "milestone not found"}))
        out = MS.evaluate_milestones(self.conn, self.root)
        self.assertEqual([i["key"] for i in out["items"] if i["source"] == "custom"], ["custom:2"])
        self.assertEqual([c["key"] for c in out["recent_celebrations"]], ["custom:2"])
        for bad in (None, "x", True, 1.5, 0, -1, 2 ** 70):
            self.assertEqual(MS.delete_milestone(self.conn, bad)[0], 400, bad)


class GoalMilestoneTest(Sandbox):
    def _goal(self, **over):
        goal = {
            "version": 1, "company": "Acme", "status": "active",
            "objective": {"name": "Paid", "stage": "paid"},
            "stages": [
                {"id": "beta", "label": "Beta live", "kind": "milestone", "done": True, "wings": ["acme-app"]},
                {"id": "signups", "label": "Signups", "source": "acme-app/signups", "target": 10,
                 "direction": "up", "wings": ["acme-app"]},
                {"id": "cac", "label": "CAC", "source": "acme-ops/cac", "target": 25,
                 "direction": "down", "wings": ["acme-ops"]},
                {"id": "paid", "label": "Paid", "source": "acme-app/paid", "target": 5, "wings": ["acme-app"]},
            ],
            **over,
        }
        gdir = os.path.join(self.root, "companies", "acme")
        os.makedirs(gdir, exist_ok=True)
        with open(os.path.join(gdir, "goal.json"), "w", encoding="utf-8") as fh:
            json.dump(goal, fh)

    def test_stages_are_milestones(self):
        self._goal()
        MCP.call_tool("dais_metrics_set", {"project": "acme-app", "metrics": [
            {"key": "signups", "label": "Signups", "value": "12", "numeric": 12}]}, root=self.root)
        MCP.call_tool("dais_metrics_set", {"project": "acme-ops", "metrics": [
            {"key": "cac", "label": "CAC", "value": "$50", "numeric": 50}]}, root=self.root)
        MS.ack_milestone(self.conn, {"key": "goal:acme:stage:signups", "company": "Acme", "label": "Signups"})
        items = self.items("goal")
        self.assertEqual(list(items), [f"goal:acme:stage:{s}" for s in ("beta", "signups", "cac", "paid")])

        signups = items["goal:acme:stage:signups"]
        self.assertTrue(signups.pop("celebrated_at"))
        self.assertEqual(signups, {
            "key": "goal:acme:stage:signups", "id": None, "source": "goal", "company": "Acme",
            "project": "acme-app", "metric_key": "signups", "label": "Signups", "op": ">=",
            "current": 12.0, "target": 10, "unit": None, "progress": 1.0, "reached": True})
        beta, cac, paid = (items[f"goal:acme:stage:{s}"] for s in ("beta", "cac", "paid"))
        self.assertEqual((beta["reached"], beta["target"], beta["project"], beta["metric_key"]), (True, 1.0, None, None))
        self.assertEqual((cac["op"], cac["reached"], cac["progress"]), ("<=", False, 0.5))
        self.assertEqual((paid["current"], paid["reached"], paid["progress"]), (None, False, 0.0))

        # The snapshot hands over the goals it already diagnosed: same answer.
        snap = W.snapshot_json(self.root)["milestones"]["items"]
        self.assertEqual({i["key"]: i["reached"] for i in snap if i["source"] == "goal"},
                         {k: i["reached"] for k, i in items.items()})

    def test_paused_and_broken_goals_are_skipped(self):
        self._goal(status="paused")
        self.assertEqual(self.items("goal"), {})
        with open(os.path.join(self.root, "companies", "acme", "goal.json"), "w", encoding="utf-8") as fh:
            fh.write("{broken")
        self.assertEqual(self.items("goal"), {})
        self.assertIn("shipped:acme:10", self.items())


class ShippedTierTest(Sandbox):
    def test_the_last_reached_tier_and_the_next_one(self):
        self.ship(8)
        self.ship(4, "acme-ops", "ops")                # a company adds up its projects
        items = self.items("shipped")
        self.assertEqual(list(items), ["shipped:acme:10", "shipped:acme:25", "shipped:globex:10"])
        self.assertEqual(items["shipped:acme:10"], {
            "key": "shipped:acme:10", "id": None, "source": "shipped", "company": "Acme", "project": None,
            "metric_key": "shipped", "label": "10 tasks shipped", "op": ">=", "current": 12.0, "target": 10.0,
            "unit": "tasks", "progress": 1.0, "reached": True, "celebrated_at": None})
        self.assertEqual((items["shipped:acme:25"]["reached"], items["shipped:acme:25"]["progress"]), (False, 12 / 25))
        self.assertEqual(items["shipped:globex:10"]["progress"], 0.0)

    def test_the_edges_of_the_ladder(self):
        def tiers(total):
            return list(self.items("shipped", goals={}, shipped_by_company={"Acme": total}))
        self.assertEqual(tiers(9), ["shipped:acme:10"])
        self.assertEqual(tiers(10), ["shipped:acme:10", "shipped:acme:25"])
        self.assertEqual(tiers(499), ["shipped:acme:250", "shipped:acme:500"])
        self.assertEqual(tiers(900), ["shipped:acme:500"])

    def test_two_spellings_of_one_company_share_one_key(self):
        items = MS._shipped_items({"Acme Co": 6, "acme-co": 5}, {})
        self.assertEqual([(i["key"], i["current"]) for i in items], [("shipped:acme-co:10", 11.0), ("shipped:acme-co:25", 11.0)])


class AckTest(Sandbox):
    def _ack(self, key, at, conn=None):
        with mock.patch.object(B, "utc_now", lambda: at):
            return MS.ack_milestone(conn or self.conn, {"key": key, "company": "Acme", "label": "L"})

    def test_the_first_ack_wins_and_survives_a_new_connection(self):
        self.add()
        first, later = "2026-01-01 00:00:00", "2026-02-02 00:00:00"
        for key in ("custom:1", "shipped:acme:10", "goal:acme:objective"):
            self.assertEqual(self._ack(key, first), (200, {"ok": True, "celebrated_at": first}))
            self.assertEqual(self._ack(key, later, self.connect()), (200, {"ok": True, "celebrated_at": first}))
        fresh = self.connect()
        items = self.items(conn=fresh)
        self.assertEqual(items["custom:1"]["celebrated_at"], first)
        self.assertEqual(items["shipped:acme:10"]["celebrated_at"], first)
        self.assertEqual(fresh.execute("SELECT celebrated_at FROM milestones").fetchone()[0], first)
        self.assertEqual(fresh.execute("SELECT COUNT(*) FROM milestone_celebrations").fetchone()[0], 3)

    def test_missing_fields_are_refused(self):
        full = {"key": "shipped:acme:10", "company": "Acme", "label": "L"}
        for field in full:
            self.assertEqual(MS.ack_milestone(self.conn, {**full, field: " "})[0], 400, field)
        self.assertEqual(MS.ack_milestone(self.conn, {**full, "key": "custom:" + "9" * 30})[0], 200)

    def test_recent_celebrations_are_the_newest_twenty(self):
        for i in range(25):
            self._ack(f"k:{i}", f"2026-01-{1 + i // 2:02d} 00:00:00")
        recent = MS.evaluate_milestones(self.conn, self.root)["recent_celebrations"]
        self.assertEqual([c["key"] for c in recent], [f"k:{i}" for i in range(24, 4, -1)])
        self.assertEqual(recent[0], {"key": "k:24", "company": "Acme", "label": "L", "celebrated_at": "2026-01-13 00:00:00"})


class RoutesTest(Sandbox):
    def setUp(self):
        super().setUp()
        srv = W.make_server(self.root, "127.0.0.1", 0, "t0ken")
        self.base = f"http://127.0.0.1:{srv.server_address[1]}/t0ken"
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)

    def _call(self, path, payload=None):
        data = None if payload is None else json.dumps(payload).encode()
        req = urllib.request.Request(self.base + path, data=data, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as ex:
            with ex:
                return ex.code, json.loads(ex.read())

    def test_shipped_route(self):
        for i in range(1, 4):
            self.task(f"a-{i}", updated_at=f"2026-01-0{i} 00:00:00")
        code, out = self._call("/api/shipped")
        self.assertEqual((code, [i["id"] for i in out["items"]]), (200, ["a-1", "a-2", "a-3"]))
        code, out = self._call("/api/shipped?limit=1")
        self.assertEqual((code, [i["id"] for i in out["items"]], out["totals"]), (200, ["a-3"], {"Acme": 3}))

    def test_milestone_routes(self):
        body = {"company": "Acme", "project": "acme-app", "metric_key": "mrr", "target": 5, "op": "<="}
        code, out = self._call("/api/milestones", body)
        self.assertEqual((code, out["milestone"]["key"]), (200, "custom:1"))
        self.assertEqual(self._call("/api/milestones", {**body, "target": float("nan")})[0], 400)
        self.assertEqual(self._call("/api/milestones", {**body, "label": "\ud800"})[0], 400)

        ack = {"key": "custom:1", "company": "Acme", "label": "L"}
        code, first = self._call("/api/milestones/ack", ack)
        self.assertEqual(code, 200)
        self.assertEqual(self._call("/api/milestones/ack", ack), (200, first))
        code, got = self._call("/api/milestones")
        self.assertEqual(code, 200)
        self.assertEqual(got["items"][0]["celebrated_at"], first["celebrated_at"])
        self.assertEqual(self._call("/api/snapshot")[1]["milestones"], got)

        self.assertEqual(self._call("/api/milestones/delete", {"id": 1}), (200, {"ok": True}))
        self.assertEqual(self._call("/api/milestones/delete", {"id": 1})[0], 404)
        self.assertEqual(self._call("/api/milestones/delete", {})[0], 400)

    def test_an_evaluation_error_does_not_break_the_snapshot(self):
        with mock.patch.object(MS, "evaluate_milestones", side_effect=sqlite3.OperationalError("boom")):
            code, snap = self._call("/api/snapshot")
        self.assertEqual(code, 200)
        self.assertEqual(snap["milestones"], {"items": [], "recent_celebrations": []})


if __name__ == "__main__":
    unittest.main()
