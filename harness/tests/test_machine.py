"""Engine + lint tests for the authored task state machine (harness/machine.py)."""
import os
import sqlite3
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import machine as M  # noqa: E402

ROOT = os.path.join(os.path.dirname(__file__), "..", "..")
CODING = os.path.join(ROOT, "harness", "machines", "coding.machine.json")


def _db():
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.executescript(
        "CREATE TABLE tasks(id TEXT PRIMARY KEY, project TEXT, title TEXT, status TEXT,"
        "  assignee TEXT, priority TEXT DEFAULT 'medium', updated_at TEXT DEFAULT (datetime('now')));"
        "CREATE TABLE task_links(id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id TEXT,"
        "  child_id TEXT, rel TEXT, at TEXT DEFAULT (datetime('now')));")
    return conn


def _status(conn, tid):
    return conn.execute("SELECT status FROM tasks WHERE id=?", (tid,)).fetchone()[0]


def _runs_table(conn):
    """Add the `runs` table to a test db. Deliberately NOT part of _db(): the default fixture has no
    runs table, so every other test also proves the pin scan degrades to 'no pins' on an old schema."""
    conn.execute("CREATE TABLE runs(id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT, agent TEXT,"
                 "  task_id TEXT, status TEXT DEFAULT 'running')")
    conn.commit()


def _run(conn, project, agent, task_id, status="running"):
    conn.execute("INSERT INTO runs(project,agent,task_id,status) VALUES(?,?,?,?)",
                 (project, agent, task_id, status))
    conn.commit()


class TestLint(unittest.TestCase):
    def test_coding_default_is_coherent(self):
        errors, _ = M.lint(M.load(CODING))
        self.assertEqual(errors, [], f"coding default should be coherent, got: {errors}")

    def test_catches_incoherence(self):
        m = M.load(CODING)
        m["edges"].append({"from": "backlog", "to": "nowhere", "by": "founder", "verb": "typo"})
        m["edges"].append({"from": "qa_review", "to": "doing", "by": "lead", "verb": "meddle"})
        m["edges"] = [e for e in m["edges"] if e["from"] != "blocked"]  # dead-end
        errors, _ = M.lint(m)
        codes = " ".join(errors)
        self.assertIn("E1", codes)   # dangling `to`
        self.assertIn("E2", codes)   # dead-end blocked
        self.assertIn("E3", codes)   # qa_review dispatches qa AND lead

    def test_unguarded_outward_effect_warns_only(self):
        m = M.load(CODING)
        for e in m["edges"]:
            if e["from"] == "release_review" and e["to"] == "releasing":
                e["guards"] = ["confirm"]      # strip the strong human gate
        errors, warns = M.lint(m)
        self.assertEqual(errors, [])                       # never blocks
        self.assertTrue(any("W3" in w for w in warns))     # but warns


class TestDispatch(unittest.TestCase):
    def test_dispatch_roles(self):
        m = M.load(CODING)
        self.assertEqual(M.dispatch_role(m, "proposed"), "lead")
        self.assertEqual(M.dispatch_role(m, "ready"), "engineer")
        self.assertEqual(M.dispatch_role(m, "qa_review"), "qa")
        self.assertEqual(M.dispatch_role(m, "design"), "designer")  # the design lane
        self.assertIsNone(M.dispatch_role(m, "proposal_review"))  # awaits founder (human)
        self.assertIsNone(M.dispatch_role(m, "done"))             # terminal


class TestNextRole(unittest.TestCase):
    def setUp(self):
        self.conn = _db()
        self.m = M.load(CODING)

    def test_dispatches_by_state_and_priority(self):
        self.assertEqual(M.next_role(self.conn, self.m, "proj"), "")    # nothing pending
        M.create_task(self.conn, self.m, "proj", "idea")               # proposed -> lead
        self.assertEqual(M.next_role(self.conn, self.m, "proj"), "lead")
        # a HIGH-priority ready task outranks the medium proposal -> engineer dispatches first
        self.conn.execute("INSERT INTO tasks(id,project,title,status,assignee,priority) VALUES"
                          "('proj-9','proj','urgent','ready','engineer','high')")
        self.conn.commit()
        self.assertEqual(M.next_role(self.conn, self.m, "proj"), "engineer")

    def test_parked_and_gate_states_do_not_dispatch(self):
        for st in ("blocked", "approved", "proposal_review", "deferred", "done"):
            c = _db()
            c.execute("INSERT INTO tasks(id,project,title,status) VALUES('t','proj','x',?)", (st,))
            self.assertEqual(M.next_role(c, self.m, "proj"), "",
                             f"{st!r} should not auto-dispatch a role")


class TestNextDispatch(unittest.TestCase):
    """next_dispatch — next_role plus the specific task that triggered the role, so the run can be
    pinned to it (DAIS_TASK_ID) instead of reconstructing attribution after the fact."""
    def setUp(self):
        self.conn = _db()
        self.m = M.load(CODING)

    def test_returns_role_and_triggering_task(self):
        self.assertEqual(M.next_dispatch(self.conn, self.m, "proj"), ("", ""))  # nothing pending
        M.create_task(self.conn, self.m, "proj", "idea")                        # proposed -> lead
        rid = self.conn.execute("SELECT id FROM tasks WHERE project='proj'").fetchone()[0]
        self.assertEqual(M.next_dispatch(self.conn, self.m, "proj"), ("lead", rid))

    def test_task_is_the_top_priority_one(self):
        # a HIGH-priority ready task outranks the medium proposal: the dispatch names THAT task
        M.create_task(self.conn, self.m, "proj", "idea")                        # proposed, medium
        self.conn.execute("INSERT INTO tasks(id,project,title,status,assignee,priority) VALUES"
                          "('proj-9','proj','urgent','ready','engineer','high')")
        self.conn.commit()
        self.assertEqual(M.next_dispatch(self.conn, self.m, "proj"), ("engineer", "proj-9"))

    def test_next_role_agrees_with_next_dispatch(self):
        # next_role is next_dispatch without the task — they must never disagree on the role
        self.conn.execute("INSERT INTO tasks(id,project,title,status) VALUES('a','proj','x','ready')")
        self.conn.commit()
        self.assertEqual(M.next_role(self.conn, self.m, "proj"),
                         M.next_dispatch(self.conn, self.m, "proj")[0])


class TestNextDispatchLivePins(unittest.TestCase):
    """skip_live_pins — the selection a STACKED run makes (role concurrency > 1). Runs pin their task
    to runs.task_id at startup; the second run of a role must pick the next task, not re-pick the top
    one the live run is already on (that duplicate is pure wasted spend)."""
    def setUp(self):
        self.conn = _db()
        self.m = M.load(CODING)
        _runs_table(self.conn)
        # two tasks of the SAME state/priority: 'a' is the top pick by id, 'b' is the one behind it
        self.conn.executescript(
            "INSERT INTO tasks(id,project,title,status) VALUES('a','proj','x','ready');"
            "INSERT INTO tasks(id,project,title,status) VALUES('b','proj','y','ready');")
        self.conn.commit()

    def test_pinned_task_is_skipped(self):
        _run(self.conn, "proj", "engineer", "a")
        self.assertEqual(M.next_dispatch(self.conn, self.m, "proj"), ("engineer", "a"))
        self.assertEqual(M.next_dispatch(self.conn, self.m, "proj", skip_live_pins=True),
                         ("engineer", "b"))

    def test_all_pinned_falls_through_to_another_role(self):
        _run(self.conn, "proj", "engineer", "a")
        _run(self.conn, "proj", "engineer", "b")
        self.conn.execute("INSERT INTO tasks(id,project,title,status) VALUES('c','proj','z','proposed')")
        self.conn.commit()
        self.assertEqual(M.next_dispatch(self.conn, self.m, "proj", skip_live_pins=True), ("lead", "c"))

    def test_all_pinned_and_nothing_else_dispatches_nothing(self):
        _run(self.conn, "proj", "engineer", "a")
        _run(self.conn, "proj", "engineer", "b")
        self.assertEqual(M.next_dispatch(self.conn, self.m, "proj", skip_live_pins=True), ("", ""))

    def test_ended_run_releases_its_pin(self):
        for st in ("interrupted", "succeeded", "failed", "capped"):
            c = _db(); _runs_table(c)
            c.execute("INSERT INTO tasks(id,project,title,status) VALUES('a','proj','x','ready')")
            c.commit()
            _run(c, "proj", "engineer", "a", status=st)
            self.assertEqual(M.next_dispatch(c, self.m, "proj", skip_live_pins=True), ("engineer", "a"),
                             f"a {st!r} run must not hold a pin")

    def test_pin_is_scoped_to_the_project(self):
        _run(self.conn, "other", "engineer", "a")   # same task id, different project's run
        self.assertEqual(M.next_dispatch(self.conn, self.m, "proj", skip_live_pins=True),
                         ("engineer", "a"))

    def test_unpinned_live_run_holds_nothing(self):
        _run(self.conn, "proj", "engineer", None)   # cadence role / pre-pin window
        self.assertEqual(M.next_dispatch(self.conn, self.m, "proj", skip_live_pins=True),
                         ("engineer", "a"))

    def test_old_schema_without_runs_table_still_dispatches(self):
        c = _db()   # no runs table at all
        c.execute("INSERT INTO tasks(id,project,title,status) VALUES('a','proj','x','ready')")
        c.commit()
        self.assertEqual(M.next_dispatch(c, self.m, "proj", skip_live_pins=True), ("engineer", "a"))

    def test_next_role_ignores_pins(self):
        # next_role is only consulted for an IDLE project (no live locks) — any 'running' row it could
        # see there is an orphan, and honoring it would strand the task instead of re-dispatching it.
        _run(self.conn, "proj", "engineer", "a")
        _run(self.conn, "proj", "engineer", "b")
        self.assertEqual(M.next_role(self.conn, self.m, "proj"), "engineer")


class TestBandsAndActions(unittest.TestCase):
    def setUp(self):
        self.m = M.load(CODING)

    def test_band_derivation(self):
        self.assertEqual(M.band_of(self.m, "proposed"), "QUEUED")          # lead dispatches
        self.assertEqual(M.band_of(self.m, "ready"), "QUEUED")             # engineer dispatches
        self.assertEqual(M.band_of(self.m, "qa_review"), "QUEUED")         # qa dispatches
        self.assertEqual(M.band_of(self.m, "proposal_review"), "NEEDS YOU")  # founder, no dispatch
        self.assertEqual(M.band_of(self.m, "release_review"), "NEEDS YOU")
        self.assertEqual(M.band_of(self.m, "blocked"), "WAITING")          # system-only
        self.assertEqual(M.band_of(self.m, "approved"), "WAITING")
        self.assertEqual(M.band_of(self.m, "deferred"), "WAITING")         # explicit override
        self.assertEqual(M.band_of(self.m, "done"), "ARCHIVE")
        self.assertEqual(M.band_of(self.m, "cancelled"), "ARCHIVE")

    def test_bands_are_ordered_and_cover_all_states(self):
        b = M.bands(self.m)
        self.assertEqual(list(b)[:4], M.BAND_ORDER)
        covered = {s for ss in b.values() for s in ss}
        self.assertEqual(covered, set(self.m["states"]))

    def test_edge_actions_from_a_founder_gate(self):
        acts = {a["verb"]: a for a in M.edge_actions(self.m, "proposal_review")}
        self.assertIn("approve", acts)
        self.assertTrue(acts["approve"]["human"])
        self.assertTrue(acts["approve"]["confirm"])          # has confirm/verify guards
        self.assertIn("request_changes", acts)

    def test_edge_actions_include_dispatch_start(self):
        acts = {a["verb"]: a for a in M.edge_actions(self.m, "ready")}
        self.assertIn("__start", acts)
        self.assertTrue(acts["__start"]["dispatch"])
        self.assertEqual(acts["__start"]["by"], "engineer")


class TestPendingFor(unittest.TestCase):
    """pending_for — next_role's scan as a count; the role-concurrency gate reads it."""
    def setUp(self):
        self.conn = _db()
        self.m = M.load(CODING)

    def test_counts_dispatchable_tasks_for_role(self):
        self.conn.execute("INSERT INTO tasks(id,project,title,status) VALUES('a','proj','x','ready')")
        self.conn.execute("INSERT INTO tasks(id,project,title,status) VALUES('b','proj','y','ready')")
        self.conn.execute("INSERT INTO tasks(id,project,title,status) VALUES('c','proj','z','qa_review')")
        self.conn.execute("INSERT INTO tasks(id,project,title,status) VALUES('d','proj','w','approved')")
        self.assertEqual(M.pending_for(self.conn, self.m, "proj", "engineer"), 2)
        self.assertEqual(M.pending_for(self.conn, self.m, "proj", "qa"), 1)
        self.assertEqual(M.pending_for(self.conn, self.m, "proj", "lead"), 0)

    def test_dep_blocked_tasks_do_not_count(self):
        self.conn.execute("ALTER TABLE tasks ADD COLUMN blocked_on TEXT")  # migration 0001
        self.conn.execute("INSERT INTO tasks(id,project,title,status) VALUES('open','proj','x','doing')")
        self.conn.execute("INSERT INTO tasks(id,project,title,status,blocked_on) "
                          "VALUES('kid','proj','y','ready','open')")
        self.assertEqual(M.pending_for(self.conn, self.m, "proj", "engineer"), 1)  # 'doing' only


class TestRoleAwaitsVerify(unittest.TestCase):
    """role_awaits_verify — the dispatcher's signal (dispatch.sh, fa459de stall-escalation) that a
    role dispatching into some state may legitimately need several polling runs to resolve it
    (a verify:-guarded exit edge), so it must never be PERMANENTLY stall-escalated there."""

    def test_false_when_no_edge_carries_a_verify_guard(self):
        m = M.load(CODING)   # the stock template's shipped edge has no verify guard by default
        self.assertFalse(M.role_awaits_verify(m, "engineer"))

    def test_true_when_the_role_s_own_exit_edge_is_verify_guarded(self):
        m = M.load(CODING)
        for e in m["edges"]:
            if e["from"] == "releasing" and e["verb"] == "shipped":
                e["guards"] = e.get("guards", []) + ["verify:migrations_live"]
        self.assertTrue(M.role_awaits_verify(m, "engineer"))

    def test_a_different_role_s_verify_guard_does_not_leak(self):
        # the guard belongs to a DIFFERENT actor than the one dispatching that state — must not
        # exempt an unrelated role just because SOME edge somewhere has a verify guard.
        m = {"states": {"a": {}, "b": {}},
             "edges": [{"from": "a", "to": "b", "by": "engineer", "verb": "go"},
                      {"from": "b", "to": "a", "by": "qa", "verb": "back",
                       "guards": ["verify:checked"]}]}
        self.assertFalse(M.role_awaits_verify(m, "engineer"))

    def test_verify_guard_on_a_state_the_role_does_not_dispatch_does_not_count(self):
        # 'b' has two agents (engineer, qa) so dispatch_role(b) is None (E3-ambiguous, no pool) —
        # a verify guard sitting there must not exempt 'engineer' when it never dispatches 'b'.
        m = {"states": {"a": {}, "b": {}},
             "edges": [{"from": "a", "to": "b", "by": "engineer", "verb": "go"},
                      {"from": "b", "to": "a", "by": "engineer", "verb": "back1"},
                      {"from": "b", "to": "a", "by": "qa", "verb": "back2",
                       "guards": ["verify:checked"]}]}
        self.assertFalse(M.role_awaits_verify(m, "engineer"))


class TestAssigneeStamp(unittest.TestCase):
    """`assignee` tracks WHO CARRIES THE TASK NOW: a handoff into a state a different role dispatches
    re-stamps to that role. Auto-stamps (assignee == the from-state's dispatch role, or empty) update
    on handoff; a deliberate cross-assignment is left alone. Destinations with no dispatch role (a
    gate/terminal) fall back to recording the agent that worked it, so archives still show a worker."""
    def setUp(self):
        self.conn = _db()
        self.m = M.load(CODING)

    def _row(self, tid):
        return self.conn.execute("SELECT assignee FROM tasks WHERE id=?", (tid,)).fetchone()

    def test_every_fire_appends_a_task_event(self):
        # plan 4.2: the founder's own fires were recorded nowhere (run_tasks needs a run)
        c = _db()
        c.executescript("CREATE TABLE task_events(id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, project TEXT,"
                        " verb TEXT, from_state TEXT, to_state TEXT, actor TEXT, at TEXT DEFAULT (datetime('now')));")
        t = M.create_task(c, self.m, "proj", "x", "proposal_review")
        M.fire(c, self.m, t, "request_changes", "founder")
        ev = c.execute("SELECT task_id, project, verb, from_state, to_state, actor FROM task_events").fetchall()
        self.assertEqual([tuple(r) for r in ev], [(t, "proj", "request_changes", "proposal_review", "proposed", "founder")])
        c2 = _db(); t2 = M.create_task(c2, self.m, "proj", "y", "ready")     # no table (pre-0014): still fires
        M.fire(c2, self.m, t2, "claim", "engineer")
        self.assertEqual(_status(c2, t2), "doing")

    def test_similar_open_tasks_flags_near_duplicate_titles(self):
        # plan 2.8: leads and engineers re-file work because "don't re-file" is a prompt rule
        c = _db(); c.execute("ALTER TABLE tasks ADD COLUMN notes TEXT")
        a = M.create_task(c, self.m, "proj", "Fix the login redirect loop on Safari", "ready")
        M.create_task(c, self.m, "proj", "Add dark mode to settings", "ready")
        d = M.create_task(c, self.m, "proj", "closed thing", "done")
        c.execute("UPDATE tasks SET title='Fix login redirect loop (Safari)' WHERE id=?", (d,)); c.commit()
        hits = M.similar_open_tasks(c, "proj", "fix login redirect loop safari")
        self.assertEqual([h["id"] for h in hits], [a])       # the done twin is not a duplicate
        self.assertEqual(M.similar_open_tasks(c, "proj", "Write the release notes"), [])
        self.assertEqual(M.similar_open_tasks(c, "proj", "Fix the login redirect loop on Safari",
                                              exclude=a), [])

    def test_create_task_notes_a_suspected_duplicate(self):
        c = _db(); c.execute("ALTER TABLE tasks ADD COLUMN notes TEXT")
        a = M.create_task(c, self.m, "proj", "Fix the login redirect loop on Safari", "ready")
        b = M.create_task(c, self.m, "proj", "fix login redirect loop safari", "ready")
        notes = c.execute("SELECT notes FROM tasks WHERE id=?", (b,)).fetchone()[0]
        self.assertIn("possible duplicate", notes); self.assertIn(a, notes)

    def _verify_machine(self, cmd=None):
        m = {"name": "v", "entry": "qa_review",
             "roles": {"founder": {"human": True}, "qa": {"access": "review"}},
             "states": {"qa_review": {"initial": True}, "approved": {"terminal": True}},
             "edges": [{"from": "qa_review", "to": "approved", "by": "qa", "verb": "pass",
                        "guards": ["verify:tests_pass"]}]}
        if cmd is not None:
            m["checks"] = {"tests_pass": cmd}
        c = _db()
        c.executescript("ALTER TABLE tasks ADD COLUMN pr_url TEXT; ALTER TABLE tasks ADD COLUMN check_results TEXT;")
        t = M.create_task(c, m, "proj", "x", "qa_review")
        c.execute("UPDATE tasks SET pr_url='https://x/pull/7' WHERE id=?", (t,)); c.commit()
        return m, c, t

    def test_recorded_check_result_satisfies_verify(self):
        # plan 2.7: `dais check` ran the suite for this PR and recorded it — the guard honors
        # that without a --verify self-assertion and without re-running anything
        m, c, t = self._verify_machine()                     # no checks command declared
        M.record_check(c, t, "tests_pass", True, "https://x/pull/7")
        self.assertEqual(M.check_result(M.task_row(c, t), "tests_pass")["ok"], 1)
        self.assertEqual(M.fire(c, m, t, "pass", "qa")["to"], "approved")

    def test_recorded_failure_or_other_pr_does_not_satisfy_verify(self):
        m, c, t = self._verify_machine()
        M.record_check(c, t, "tests_pass", False, "https://x/pull/7")
        with self.assertRaises(M.GuardFailure):
            M.fire(c, m, t, "pass", "qa")
        M.record_check(c, t, "tests_pass", True, "https://x/pull/6")   # a different PR
        with self.assertRaises(M.GuardFailure):
            M.fire(c, m, t, "pass", "qa")
        c.execute("UPDATE tasks SET check_results=? WHERE id=?",          # stale (2 days old)
                  ('{"tests_pass": {"ok": 1, "at": "2026-01-01 00:00:00", "pr": "https://x/pull/7"}}', t))
        c.commit()
        with self.assertRaises(M.GuardFailure):
            M.fire(c, m, t, "pass", "qa")
        self.assertEqual(M.fire(c, m, t, "pass", "qa", {"verifiers": {"tests_pass": True}})["to"],
                         "approved")                             # the self-assertion still works

    def test_recorded_result_wins_over_rerunning_the_command(self):
        m, c, t = self._verify_machine("false")              # the command would fail
        M.record_check(c, t, "tests_pass", True, "https://x/pull/7")
        self.assertEqual(M.fire(c, m, t, "pass", "qa")["to"], "approved")

    def _gated(self, cmd):
        # a two-state machine whose qa_review dispatch waits on checks.ci (plan 2.6)
        m = {"name": "g", "entry": "qa_review",
             "roles": {"founder": {"human": True}, "qa": {"access": "review"}},
             "states": {"qa_review": {"initial": True, "dispatch_when": "verify:ci"},
                        "done": {"terminal": True}},
             "edges": [{"from": "qa_review", "to": "done", "by": "qa", "verb": "pass"}],
             "checks": {"ci": cmd}}
        c = _db(); c.execute("ALTER TABLE tasks ADD COLUMN pr_url TEXT")
        t = M.create_task(c, m, "proj", "review me", "qa_review")
        c.execute("UPDATE tasks SET pr_url='https://x/pull/7' WHERE id=?", (t,)); c.commit()
        return m, c, t

    def test_dispatch_when_withholds_a_task_whose_check_fails(self):
        m, c, t = self._gated("false")
        withheld = []
        self.assertEqual(M.next_dispatch(c, m, "proj", withheld=withheld), ("", ""))
        self.assertEqual(withheld, [(t, "ci")])
        m, c, t = self._gated("true")
        self.assertEqual(M.next_dispatch(c, m, "proj"), ("qa", t))

    def test_dispatch_when_check_sees_the_task_and_its_pr(self):
        m, c, t = self._gated('[ "$DAIS_PR" = "https://x/pull/7" ] && [ "$DAIS_TASK" = "%s" ]')
        m["checks"]["ci"] = m["checks"]["ci"] % t
        self.assertEqual(M.next_dispatch(c, m, "proj"), ("qa", t))

    def test_dispatch_when_without_a_declared_check_fails_closed_and_lints(self):
        m, c, t = self._gated("true")
        del m["checks"]["ci"]
        self.assertEqual(M.next_dispatch(c, m, "proj"), ("", ""))
        errs, _ = M.lint(m)
        self.assertTrue(any("E9" in e and "ci" in e for e in errs), errs)
        m["states"]["qa_review"]["dispatch_when"] = "confirm"      # only verify:<check> makes sense here
        errs, _ = M.lint(m)
        self.assertTrue(any("E9" in e for e in errs), errs)

    def test_stock_coding_machine_gates_qa_on_ci(self):
        m = M.load(CODING)
        self.assertEqual(m["states"]["qa_review"].get("dispatch_when"), "verify:ci_green")
        self.assertIn("ci_green", m.get("checks", {}))
        self.assertEqual(M.lint(m)[0], [])

    def test_bounce_limit_escalates_the_third_fail_without_a_spawn(self):
        # plan 2.5: "a task bounced QA<->engineer twice goes to the founder" lived in a prompt.
        # As an edge attribute the machine enforces it: the (after+1)th fire of this verb on
        # one task lands in bounce.to, skips the edge's effects, and leaves a system note.
        m = M.load(CODING)                                   # stock coding: fail has bounce after 2
        c = _db()
        c.executescript("ALTER TABLE tasks ADD COLUMN notes TEXT;"
                        "CREATE TABLE run_tasks(id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER,"
                        " task_id TEXT, verb TEXT, at TEXT DEFAULT (datetime('now')));")
        old = os.environ.get("DAIS_RUN_ID"); os.environ["DAIS_RUN_ID"] = "7"
        self.addCleanup(lambda: os.environ.__setitem__("DAIS_RUN_ID", old) if old else os.environ.pop("DAIS_RUN_ID", None))
        t = M.create_task(c, m, "proj", "flaky", "qa_review")
        for n in (1, 2):
            r = M.fire(c, m, t, "fail", "qa")
            self.assertEqual((r["to"], len(r["spawned"])), ("blocked", 1))
            fix = r["spawned"][0]["id"]
            c.execute("UPDATE tasks SET status='done' WHERE id=?", (fix,)); c.commit()
            M.advance_unblocked(c, m, "proj")                # blocked -> qa_review
            self.assertEqual(_status(c, t), "qa_review")
        r = M.fire(c, m, t, "fail", "qa")                    # the third: escalate, no fix spawned
        self.assertEqual((r["to"], r["spawned"]), ("escalated", []))
        self.assertEqual(_status(c, t), "escalated")
        notes = c.execute("SELECT notes FROM tasks WHERE id=?", (t,)).fetchone()[0]
        self.assertIn("bounce limit", notes)
        self.assertEqual(M.band_of(m, "escalated"), "NEEDS YOU")
        self.assertEqual(M.fire(c, m, t, "resume", "founder", {"notes": "try X"})["to"], "ready")

    def test_bounce_limit_escalates_without_run_id_via_task_events(self):
        # CLI and MCP fires without DAIS_RUN_ID still log to task_events (migration 0014) and
        # must trip the bounce limit identically to dispatched runs.
        m = M.load(CODING)
        c = _db()
        c.executescript(
            "ALTER TABLE tasks ADD COLUMN notes TEXT;"
            "CREATE TABLE task_events(id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, project TEXT,"
            " verb TEXT, from_state TEXT, to_state TEXT, actor TEXT, at TEXT DEFAULT (datetime('now')));"
        )
        old = os.environ.pop("DAIS_RUN_ID", None)
        self.addCleanup(lambda: os.environ.__setitem__("DAIS_RUN_ID", old) if old else None)
        t = M.create_task(c, m, "proj", "flaky cli", "qa_review")
        for _ in (1, 2):
            r = M.fire(c, m, t, "fail", "qa")
            self.assertEqual((r["to"], len(r["spawned"])), ("blocked", 1))
            fix = r["spawned"][0]["id"]
            c.execute("UPDATE tasks SET status='done' WHERE id=?", (fix,)); c.commit()
            M.advance_unblocked(c, m, "proj")
        r = M.fire(c, m, t, "fail", "qa")
        self.assertEqual((r["to"], r["spawned"]), ("escalated", []))
        self.assertEqual(_status(c, t), "escalated")

    def test_recursive_fix_chain_dedupes_prefix_and_shares_bounce_budget(self):
        # Failing a spawned [fix] task must NOT stack `[fix] [fix] ...` prefixes and must
        # share the parent's bounce budget across `blocks_parent` links so recursive fixes
        # escalate on the (after+1)th total failure instead of spawning unbounded chains.
        m = M.load(CODING)                                   # coding: fail has bounce after 2
        c = _db()
        c.executescript(
            "ALTER TABLE tasks ADD COLUMN notes TEXT;"
            "CREATE TABLE task_events(id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, project TEXT,"
            " verb TEXT, from_state TEXT, to_state TEXT, actor TEXT, at TEXT DEFAULT (datetime('now')));"
        )
        t0 = M.create_task(c, m, "proj", "K3: Runtime contract", "qa_review")
        # Fail #1 on root task -> spawns t1 = "[fix] K3: Runtime contract"
        r1 = M.fire(c, m, t0, "fail", "qa")
        self.assertEqual((r1["to"], len(r1["spawned"])), ("blocked", 1))
        t1 = r1["spawned"][0]["id"]
        t1_title = c.execute("SELECT title FROM tasks WHERE id=?", (t1,)).fetchone()[0]
        self.assertEqual(t1_title, "[fix] K3: Runtime contract")

        # Engineer moves t1 to qa_review; QA fails t1 (fail #2 across lineage) -> spawns t2
        # Title must stay "[fix] K3: Runtime contract" (no "[fix] [fix]")
        M.fire(c, m, t1, "claim", "engineer")
        M.fire(c, m, t1, "complete", "engineer")
        r2 = M.fire(c, m, t1, "fail", "qa")
        self.assertEqual((r2["to"], len(r2["spawned"])), ("blocked", 1))
        t2 = r2["spawned"][0]["id"]
        t2_title = c.execute("SELECT title FROM tasks WHERE id=?", (t2,)).fetchone()[0]
        self.assertEqual(t2_title, "[fix] K3: Runtime contract")

        # Engineer moves t2 to qa_review; QA fails t2 (fail #3 across lineage) -> MUST escalate, no t3!
        M.fire(c, m, t2, "claim", "engineer")
        M.fire(c, m, t2, "complete", "engineer")
        r3 = M.fire(c, m, t2, "fail", "qa")
        self.assertEqual((r3["to"], r3["spawned"]), ("escalated", []))
        self.assertEqual(_status(c, t2), "escalated")

    def test_bounce_lint(self):
        m = M.load(CODING)
        self.assertEqual(M.lint(m)[0], [])
        fail = next(e for e in m["edges"] if e["verb"] == "fail")
        fail["bounce"] = {"after": 2, "to": "nowhere"}
        errs, _ = M.lint(m)
        self.assertTrue(any("E8" in e and "nowhere" in e for e in errs), errs)
        fail["bounce"] = {"after": 0, "to": "escalated"}
        errs, _ = M.lint(m)
        self.assertTrue(any("E8" in e for e in errs), errs)

    def test_then_effect_prefers_the_system_edge_and_lint_demands_one(self):
        # bug 9 (plan 2.4): `then: encompassed:approved->done` matched the FIRST edge with that
        # from/to regardless of owner; with a founder edge listed first the nested fire ran as
        # 'system', failed the actor check, and rolled the whole release back.
        m = {"name": "t", "entry": "approved",
             "roles": {"founder": {"human": True}, "engineer": {"access": "edit"}},
             "states": {"approved": {"initial": True}, "release_open": {"initial": True},
                        "release_review": {}, "done": {"terminal": True}},
             "edges": [
                 {"from": "approved", "to": "done", "by": "founder", "verb": "close"},       # listed first
                 {"from": "approved", "to": "done", "by": "system", "verb": "released"},
                 {"from": "release_open", "to": "release_review", "by": "engineer", "verb": "assemble",
                  "effect": {"aggregate": {"select": "state=approved"}}},
                 {"from": "release_review", "to": "done", "by": "engineer", "verb": "shipped",
                  "effect": {"then": "encompassed:approved->done"}}]}
        c = _db()
        a = M.create_task(c, m, "proj", "a", "approved")
        rel = M.create_task(c, m, "proj", "rel", "release_open")
        M.fire(c, m, rel, "assemble", "engineer")
        M.fire(c, m, rel, "shipped", "engineer")           # must not roll back
        self.assertEqual(_status(c, a), "done")
        self.assertEqual(M.lint(m)[0], [])
        m["edges"].pop(1)                                   # drop the system edge -> lint error
        errs, _ = M.lint(m)
        self.assertTrue(any("E7" in e and "approved->done" in e for e in errs), errs)

    def test_priority_order_has_one_owner(self):
        import board
        self.assertEqual(M.PRIORITY_ORDER, ("critical", "high", "medium", "low"))
        for p in M.PRIORITY_ORDER[:-1]:
            self.assertIn("'%s'" % p, board._PRIO)

    def test_fire_and_create_stamp_state_entered_at(self):
        # plan 2.3: gate age reads WHEN the task entered its state, not updated_at (which any
        # note bumps). fire() stamps it on every transition; create_task at birth.
        c = _db(); c.execute("ALTER TABLE tasks ADD COLUMN state_entered_at TEXT")
        tid = M.create_task(c, self.m, "proj", "x", "ready")
        born = c.execute("SELECT state_entered_at FROM tasks WHERE id=?", (tid,)).fetchone()[0]
        self.assertIsNotNone(born)
        c.execute("UPDATE tasks SET state_entered_at='2026-01-01 00:00:00' WHERE id=?", (tid,))
        M.fire(c, self.m, tid, "claim", "engineer")
        moved = c.execute("SELECT state_entered_at FROM tasks WHERE id=?", (tid,)).fetchone()[0]
        self.assertNotEqual(moved, "2026-01-01 00:00:00")
        # a db without the column (pre-0011) still fires
        c2 = _db(); t2 = M.create_task(c2, self.m, "proj", "y", "ready")
        M.fire(c2, self.m, t2, "claim", "engineer")
        self.assertEqual(_status(c2, t2), "doing")

    def test_agent_fire_stamps_empty_assignee(self):
        self.conn.execute("INSERT INTO tasks(id,project,title,status) "
                          "VALUES('t1','proj','x','ready')")
        M.fire(self.conn, self.m, "t1", "claim", "engineer")
        self.assertEqual(self._row("t1")["assignee"], "engineer")

    def test_explicit_assignee_is_not_overwritten(self):
        self.conn.execute("INSERT INTO tasks(id,project,title,status,assignee) "
                          "VALUES('t2','proj','x','ready','designer')")
        M.fire(self.conn, self.m, "t2", "claim", "engineer")
        self.assertEqual(self._row("t2")["assignee"], "designer")

    def test_founder_fire_does_not_stamp(self):
        self.conn.execute("INSERT INTO tasks(id,project,title,status) "
                          "VALUES('t3','proj','x','ready')")
        M.fire(self.conn, self.m, "t3", "defer", "founder")
        self.assertFalse((self._row("t3")["assignee"] or "").strip())

    def test_handoff_restamps_to_the_destination_role(self):
        # lead promotes a proposed task (auto-assigned lead) into ready -> engineer carries it now
        self.conn.execute("INSERT INTO tasks(id,project,title,status,assignee) "
                          "VALUES('h1','proj','x','proposed','lead')")
        M.fire(self.conn, self.m, "h1", "promote", "lead")
        self.assertEqual(self._row("h1")["assignee"], "engineer")

    def test_restamp_follows_the_lane_on_completion(self):
        # engineer completes -> qa_review dispatches qa -> qa carries it now
        self.conn.execute("INSERT INTO tasks(id,project,title,status,assignee) "
                          "VALUES('h2','proj','x','doing','engineer')")
        M.fire(self.conn, self.m, "h2", "complete", "engineer")
        self.assertEqual(self._row("h2")["assignee"], "qa")

    def test_founder_handoff_into_a_lane_restamps(self):
        # a founder edge that moves a task into a role's lane stamps that role (who carries it now) —
        # authorship isn't claimed, but ownership follows the destination
        self.conn.execute("INSERT INTO tasks(id,project,title,status,assignee) "
                          "VALUES('h3','proj','x','design','designer')")
        M.fire(self.conn, self.m, "h3", "skip_design", "founder")
        self.assertEqual(self._row("h3")["assignee"], "engineer")

    def test_manual_cross_assignment_survives_a_handoff(self):
        # assignee set to a role that ISN'T the from-state's dispatch role is a deliberate override;
        # a handoff must not clobber it
        self.conn.execute("INSERT INTO tasks(id,project,title,status,assignee) "
                          "VALUES('h4','proj','x','ready','lead')")   # lead != dispatch_role(ready)
        M.fire(self.conn, self.m, "h4", "claim", "engineer")
        self.assertEqual(self._row("h4")["assignee"], "lead")

    def test_no_dispatch_destination_records_the_worker(self):
        # qa fails a never-assigned review -> blocked has no dispatch role: fall back to the worker
        self.conn.execute("INSERT INTO tasks(id,project,title,status) "
                          "VALUES('h5','proj','x','qa_review')")
        M.fire(self.conn, self.m, "h5", "fail", "qa")
        self.assertEqual(self._row("h5")["assignee"], "qa")


class TestHistoryPark(unittest.TestCase):
    """deferred is a HISTORY state: undefer returns a task to wherever it was parked from —
    a proposal back to proposed (never skipping the front gate), a build task back to ready."""
    def setUp(self):
        self.conn = _db()
        self.conn.execute("ALTER TABLE tasks ADD COLUMN parked_from TEXT")  # migration 0004
        self.m = M.load(CODING)

    def test_deferred_proposal_returns_to_proposed(self):
        p = M.create_task(self.conn, self.m, "proj", "someday idea")
        M.fire(self.conn, self.m, p, "defer", "founder")
        self.assertEqual(_status(self.conn, p), "deferred")
        r = M.fire(self.conn, self.m, p, "undefer", "founder")
        self.assertEqual(r["to"], "proposed")
        self.assertEqual(_status(self.conn, p), "proposed")     # scoping still ahead of it

    def test_deferred_ready_task_returns_to_ready(self):
        p = M.create_task(self.conn, self.m, "proj", "scoped work")
        self.conn.execute("UPDATE tasks SET status='ready' WHERE id=?", (p,))
        M.fire(self.conn, self.m, p, "defer", "founder")
        M.fire(self.conn, self.m, p, "undefer", "founder")
        self.assertEqual(_status(self.conn, p), "ready")

    def test_legacy_park_falls_back_to_ready(self):
        # rows deferred BEFORE history existed have no parked_from — undefer keeps old behavior
        p = M.create_task(self.conn, self.m, "proj", "old parked task")
        self.conn.execute("UPDATE tasks SET status='deferred', parked_from=NULL WHERE id=?", (p,))
        M.fire(self.conn, self.m, p, "undefer", "founder")
        self.assertEqual(_status(self.conn, p), "ready")

    def test_unmigrated_db_degrades_to_fallback(self):
        conn = _db()                                            # no parked_from column at all
        p = M.create_task(conn, self.m, "proj", "idea")
        M.fire(conn, self.m, p, "defer", "founder")             # stash is a no-op, no crash
        M.fire(conn, self.m, p, "undefer", "founder")
        self.assertEqual(_status(conn, p), "ready")

    def test_lint_rejects_history_target_without_history_state(self):
        m = M.load(CODING)
        m["states"]["deferred"].pop("history")
        errors, _ = M.lint(m)
        self.assertTrue(any("@history" in e for e in errors), errors)


class TestFlow(unittest.TestCase):
    def setUp(self):
        self.conn = _db()
        self.m = M.load(CODING)

    def test_proposal_approval_spawns_impl_task(self):
        p = M.create_task(self.conn, self.m, "proj", "add feature X")
        self.assertEqual(_status(self.conn, p), "proposed")
        M.fire(self.conn, self.m, p, "submit", "lead")
        r = M.fire(self.conn, self.m, p, "approve", "founder",
                   {"confirm": True, "verifiers": {"def_of_ready": True}})
        self.assertEqual(_status(self.conn, p), "done")            # proposal is a planning artifact
        self.assertEqual(len(r["spawned"]), 1)
        impl = r["spawned"][0]["id"]
        self.assertEqual(_status(self.conn, impl), "ready")        # impl work goes to the engineer
        self.assertEqual(r["spawned"][0]["rel"], "spawned_from")

    def test_verify_guard_fails_closed_without_assertion_or_checker(self):
        # qa `pass` carries verify:tests_pass; with no --verify and no declared checker
        # the guard fails closed and the task doesn't move.
        t = M.create_task(self.conn, self.m, "proj", "impl", state="qa_review", assignee="qa")
        with self.assertRaises(M.GuardFailure):
            M.fire(self.conn, self.m, t, "pass", "qa")
        self.assertEqual(_status(self.conn, t), "qa_review")  # unchanged

    def test_verify_guard_runs_the_machines_declared_checker(self):
        # a machine `checks` entry turns verify:<name> into a REAL command the engine runs.
        t = M.create_task(self.conn, self.m, "proj", "impl", state="qa_review", assignee="qa")
        self.m["checks"] = {"tests_pass": "false"}          # checker fails -> guard fails
        with self.assertRaises(M.GuardFailure):
            M.fire(self.conn, self.m, t, "pass", "qa")
        self.m["checks"] = {"tests_pass": "true"}           # checker passes -> edge fires
        M.fire(self.conn, self.m, t, "pass", "qa")
        self.assertEqual(_status(self.conn, t), "approved")
        del self.m["checks"]

    def test_wrong_actor_rejected(self):
        p = M.create_task(self.conn, self.m, "proj", "x")
        M.fire(self.conn, self.m, p, "submit", "lead")
        with self.assertRaises(M.GuardFailure):
            M.fire(self.conn, self.m, p, "approve", "engineer",   # only founder may approve
                   {"confirm": True, "verifiers": {"def_of_ready": True}})

    def test_qa_fail_spawns_fix_blocks_parent_then_unblocks(self):
        # get an impl task to qa_review
        impl = M.create_task(self.conn, self.m, "proj", "impl", state="ready", assignee="engineer")
        M.fire(self.conn, self.m, impl, "claim", "engineer")
        M.fire(self.conn, self.m, impl, "complete", "engineer")
        self.assertEqual(_status(self.conn, impl), "qa_review")
        # QA fails -> spawns a fix task, parent parks in blocked
        r = M.fire(self.conn, self.m, impl, "fail", "qa")
        self.assertEqual(_status(self.conn, impl), "blocked")
        fix = r["spawned"][0]["id"]
        self.assertEqual(r["spawned"][0]["rel"], "blocks_parent")
        # parent can't unblock while the fix is open
        self.assertEqual(M.advance_unblocked(self.conn, self.m), [])
        # drive the fix to done, then the parent auto-unblocks back to qa_review
        M.fire(self.conn, self.m, fix, "claim", "engineer")
        M.fire(self.conn, self.m, fix, "complete", "engineer")
        M.fire(self.conn, self.m, fix, "pass", "qa", {"verifiers": {"tests_pass": True}})
        # fix now in approved (a terminal-enough state? no — must be done/cancelled to clear)
        # so it isn't cleared yet:
        self.assertEqual(M.advance_unblocked(self.conn, self.m), [])
        # release the fix to done via a release task, then parent clears
        rel = M.create_task(self.conn, self.m, "proj", "release", state="release_open", assignee="engineer")
        M.fire(self.conn, self.m, rel, "assemble", "engineer")
        M.fire(self.conn, self.m, rel, "greenlight", "founder",
               {"typed": rel, "attest": {"migration_reviewed": True}})
        M.fire(self.conn, self.m, rel, "shipped", "engineer")
        self.assertEqual(_status(self.conn, fix), "done")
        self.assertEqual(M.advance_unblocked(self.conn, self.m), [impl])
        self.assertEqual(_status(self.conn, impl), "qa_review")

    def test_release_batches_and_closes_encompassed(self):
        # two impl tasks reach approved
        impls = []
        for i in range(2):
            t = M.create_task(self.conn, self.m, "proj", f"feat{i}", state="ready", assignee="engineer")
            M.fire(self.conn, self.m, t, "claim", "engineer")
            M.fire(self.conn, self.m, t, "complete", "engineer")
            M.fire(self.conn, self.m, t, "pass", "qa", {"verifiers": {"tests_pass": True}})
            self.assertEqual(_status(self.conn, t), "approved")
            impls.append(t)
        rel = M.create_task(self.conn, self.m, "proj", "release", state="release_open", assignee="engineer")
        agg = M.fire(self.conn, self.m, rel, "assemble", "engineer")
        self.assertCountEqual(agg["encompassed"], impls)             # batched both
        # deploy needs the strong human guards
        with self.assertRaises(M.GuardFailure):
            M.fire(self.conn, self.m, rel, "greenlight", "founder")  # missing typed_confirm/attest
        M.fire(self.conn, self.m, rel, "greenlight", "founder",
               {"typed": rel, "attest": {"migration_reviewed": True}})
        M.fire(self.conn, self.m, rel, "shipped", "engineer")        # effect fires each child's edge
        self.assertEqual(_status(self.conn, rel), "done")
        for t in impls:
            self.assertEqual(_status(self.conn, t), "done")

    def test_release_failure_spawns_rollback(self):
        rel = M.create_task(self.conn, self.m, "proj", "release", state="release_open", assignee="engineer")
        M.fire(self.conn, self.m, rel, "assemble", "engineer")
        M.fire(self.conn, self.m, rel, "greenlight", "founder",
               {"typed": rel, "attest": {"migration_reviewed": True}})
        r = M.fire(self.conn, self.m, rel, "release_error", "system")
        self.assertEqual(_status(self.conn, rel), "release_failed")
        self.assertEqual(r["spawned"][0]["rel"], "blocks_parent")    # a rollback task


class TestConditionalMigrationsAttest(unittest.TestCase):
    """`attest:migration_reviewed when task:touches_migrations` — the release greenlight demands the
    migrations attestation only when `assemble` recorded that the release touches migration files. An
    explicit false LIFTS it; true, NULL (unknown), and an unmigrated db all still REQUIRE it — the
    gate is never skipped by omission (fail-safe)."""
    def setUp(self):
        self.conn = _db()
        self.conn.execute("ALTER TABLE tasks ADD COLUMN parked_from TEXT")            # migration 0004
        self.conn.execute("ALTER TABLE tasks ADD COLUMN touches_migrations INTEGER")  # migration 0005
        self.m = M.load(CODING)

    def _assembled_release(self, conn=None):
        conn = conn or self.conn
        rel = M.create_task(conn, self.m, "proj", "release", state="release_open", assignee="engineer")
        M.fire(conn, self.m, rel, "assemble", "engineer")
        return rel

    def test_false_flag_lifts_the_attest(self):
        rel = self._assembled_release()
        self.conn.execute("UPDATE tasks SET touches_migrations=0 WHERE id=?", (rel,))
        M.fire(self.conn, self.m, rel, "greenlight", "founder", {"typed": rel})  # no --attest needed
        self.assertEqual(_status(self.conn, rel), "releasing")

    def test_true_flag_requires_the_attest(self):
        rel = self._assembled_release()
        self.conn.execute("UPDATE tasks SET touches_migrations=1 WHERE id=?", (rel,))
        with self.assertRaises(M.GuardFailure):
            M.fire(self.conn, self.m, rel, "greenlight", "founder", {"typed": rel})
        M.fire(self.conn, self.m, rel, "greenlight", "founder",
               {"typed": rel, "attest": {"migration_reviewed": True}})
        self.assertEqual(_status(self.conn, rel), "releasing")

    def test_null_flag_requires_the_attest(self):        # unknown -> still gated
        rel = self._assembled_release()                  # touches_migrations left NULL
        with self.assertRaises(M.GuardFailure):
            M.fire(self.conn, self.m, rel, "greenlight", "founder", {"typed": rel})

    def test_unmigrated_db_requires_the_attest(self):    # column absent -> fail-safe require
        conn = _db()                                     # no touches_migrations column at all
        rel = self._assembled_release(conn)
        with self.assertRaises(M.GuardFailure):
            M.fire(conn, self.m, rel, "greenlight", "founder", {"typed": rel})


class TestAttestFact(unittest.TestCase):
    """attest_fact(guard, task) is the ONE shared reading of an `attest:` guard — the engine
    enforces with it and the panel decides whether to PROMPT with it, so the two layers can
    never disagree on whether a conditional attest is live for a task."""
    def setUp(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.execute("CREATE TABLE tasks(id TEXT, touches_migrations INTEGER)")
        conn.execute("INSERT INTO tasks VALUES('t-0', 0), ('t-1', 1), ('t-n', NULL)")
        self.row = lambda tid: conn.execute(
            "SELECT * FROM tasks WHERE id=?", (tid,)).fetchone()

    def test_unconditional_attest_always_required(self):
        self.assertEqual(M.attest_fact("attest:migration_reviewed", self.row("t-0")),
                         "migration_reviewed")

    def test_false_flag_lifts(self):
        self.assertIsNone(M.attest_fact(
            "attest:migration_reviewed when task:touches_migrations", self.row("t-0")))

    def test_true_flag_requires(self):
        self.assertEqual(M.attest_fact(
            "attest:migration_reviewed when task:touches_migrations", self.row("t-1")),
            "migration_reviewed")

    def test_null_flag_requires(self):
        self.assertEqual(M.attest_fact(
            "attest:migration_reviewed when task:touches_migrations", self.row("t-n")),
            "migration_reviewed")

    def test_missing_column_requires(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.execute("CREATE TABLE tasks(id TEXT)")
        conn.execute("INSERT INTO tasks VALUES('t-x')")
        bare = conn.execute("SELECT * FROM tasks").fetchone()
        self.assertEqual(M.attest_fact(
            "attest:migration_reviewed when task:touches_migrations", bare),
            "migration_reviewed")

    def test_no_task_row_requires(self):
        self.assertEqual(M.attest_fact(
            "attest:migration_reviewed when task:touches_migrations", None),
            "migration_reviewed")

    def test_non_attest_guard_is_none(self):
        self.assertIsNone(M.attest_fact("typed_confirm", self.row("t-1")))


class TestPromptsFor(unittest.TestCase):
    """prompts_for(m, edge, task) is the ONE reading of an edge's guard list for elicitation —
    a UI asks it what a human must supply, so the panel can never prompt for something fire()
    won't demand (or skip something it will). Conditional attests resolve against the task row
    with the same rule as enforcement."""
    def setUp(self):
        self.conn = _db()
        self.conn.execute("ALTER TABLE tasks ADD COLUMN parked_from TEXT")
        self.conn.execute("ALTER TABLE tasks ADD COLUMN touches_migrations INTEGER")
        self.m = M.load(CODING)

    def _edge(self, frm, verb):
        return next(e for e in M.edges_from(self.m, frm) if e["verb"] == verb)

    def _release(self, flag):
        rel = M.create_task(self.conn, self.m, "proj", "rel", state="release_open", assignee="engineer")
        M.fire(self.conn, self.m, rel, "assemble", "engineer")
        self.conn.execute("UPDATE tasks SET touches_migrations=? WHERE id=?", (flag, rel))
        return M.task_row(self.conn, rel)

    def test_lifted_attest_is_absent(self):
        ps = M.prompts_for(self.m, self._edge("release_review", "greenlight"), self._release(0))
        self.assertEqual([p["kind"] for p in ps], ["typed"])

    def test_unknown_flag_keeps_the_attest(self):
        ps = M.prompts_for(self.m, self._edge("release_review", "greenlight"), self._release(None))
        self.assertEqual([p["kind"] for p in ps], ["typed", "attest"])
        self.assertEqual(ps[1]["fact"], "migration_reviewed")

    def test_confirm_edge(self):
        ps = M.prompts_for(self.m, self._edge("proposal_review", "approve"), None)
        self.assertIn({"kind": "confirm"}, ps)

    def test_undeclared_verify_fails_closed(self):
        ps = M.prompts_for(self.m, self._edge("qa_review", "pass"), None)
        self.assertEqual(ps, [{"kind": "verify", "check": "tests_pass", "declared": False}])

    def test_declared_verify_is_marked_runnable(self):
        m = dict(self.m, checks={"tests_pass": "true"})
        ps = M.prompts_for(m, self._edge("qa_review", "pass"), None)
        self.assertEqual(ps, [{"kind": "verify", "check": "tests_pass", "declared": True}])


class TestSpawnInheritsNotes(unittest.TestCase):
    """A spawn effect copies the parent's notes into the child: the spec the founder approved
    travels to the [impl] build task, and QA-fail findings travel to the spawned fix task —
    the engineer never pulls a bare title (the lead-miner's empty-ready-notes finding)."""
    def setUp(self):
        self.conn = _db()
        self.conn.execute("ALTER TABLE tasks ADD COLUMN notes TEXT")
        self.m = M.load(CODING)

    def test_approve_spawn_carries_the_spec(self):
        p = M.create_task(self.conn, self.m, "proj", "big idea", notes="WHAT: x\nACCEPTANCE: y")
        M.fire(self.conn, self.m, p, "submit", "lead")
        r = M.fire(self.conn, self.m, p, "approve", "founder", {"confirm": True})
        child = r["spawned"][0]["id"]
        notes = self.conn.execute("SELECT notes FROM tasks WHERE id=?", (child,)).fetchone()[0]
        self.assertIn("ACCEPTANCE: y", notes)
        self.assertIn(p, notes)                    # provenance: names the parent

    def test_noteless_parent_spawns_clean(self):
        p = M.create_task(self.conn, self.m, "proj", "bare")
        M.fire(self.conn, self.m, p, "submit", "lead")
        r = M.fire(self.conn, self.m, p, "approve", "founder", {"confirm": True})
        child = r["spawned"][0]["id"]
        notes = self.conn.execute("SELECT notes FROM tasks WHERE id=?", (child,)).fetchone()[0]
        self.assertIn(p, notes or "")              # provenance survives even without a spec

    def test_unmigrated_db_spawns_without_notes(self):
        conn = _db()                               # no notes column at all
        p = M.create_task(conn, self.m, "proj", "idea")
        M.fire(conn, self.m, p, "submit", "lead")
        r = M.fire(conn, self.m, p, "approve", "founder", {"confirm": True})
        self.assertTrue(r["spawned"])              # degrade gracefully, never crash


class TestNoteGuard(unittest.TestCase):
    """The `note` guard marks an edge that CARRIES founder input (an answer, a change request):
    fire demands --notes, and the note is appended to the task's log atomically with the
    transition — before effects, so a spawn's notes-inheritance carries it. --notes also rides
    any UNguarded edge as an optional content channel."""
    def setUp(self):
        self.conn = _db()
        self.conn.execute("ALTER TABLE tasks ADD COLUMN notes TEXT")
        self.m = M.load(CODING)
        for e in self.m["edges"]:
            if e["verb"] == "request_changes":
                e["guards"] = ["note"]

    def _notes(self, tid):
        return self.conn.execute("SELECT notes FROM tasks WHERE id=?", (tid,)).fetchone()[0]

    def _in_review(self, notes=None):
        p = M.create_task(self.conn, self.m, "proj", "idea", notes=notes)
        M.fire(self.conn, self.m, p, "submit", "lead")
        return p

    def test_lint_accepts_the_note_guard(self):
        errors, _ = M.lint(self.m)
        self.assertEqual(errors, [])

    def test_noteless_fire_is_blocked(self):
        p = self._in_review()
        with self.assertRaises(M.GuardFailure):
            M.fire(self.conn, self.m, p, "request_changes", "founder")
        self.assertEqual(_status(self.conn, p), "proposal_review")   # unmoved

    def test_whitespace_note_does_not_satisfy(self):
        p = self._in_review()
        with self.assertRaises(M.GuardFailure):
            M.fire(self.conn, self.m, p, "request_changes", "founder", {"notes": "   "})

    def test_note_rides_the_fire_attributed_and_appended(self):
        p = self._in_review(notes="WHAT: x")
        M.fire(self.conn, self.m, p, "request_changes", "founder", {"notes": "tighten §8"})
        self.assertEqual(_status(self.conn, p), "proposed")
        notes = self._notes(p)
        self.assertIn("WHAT: x", notes)            # append, never clobber the spec
        self.assertRegex(notes, r"\[founder \d{4}-\d{2}-\d{2} \d{2}:\d{2}\] tighten §8")

    def test_notes_ride_an_unguarded_edge_too(self):
        p = M.create_task(self.conn, self.m, "proj", "idea")
        M.fire(self.conn, self.m, p, "submit", "lead", {"notes": "flagging: needs the API key"})
        self.assertRegex(self._notes(p), r"\[lead .*\] flagging: needs the API key")

    def test_note_lands_before_spawn_inheritance(self):
        # a note riding `approve` must travel INTO the spawned [impl] child, so the input the
        # transition delivers reaches whoever the effect hands the work to
        p = self._in_review()
        r = M.fire(self.conn, self.m, p, "approve", "founder",
                   {"confirm": True, "notes": "ship with the header fix"})
        child = r["spawned"][0]["id"]
        self.assertIn("ship with the header fix", self._notes(child))

    def test_vs16_stripped_from_the_note(self):
        p = self._in_review()
        M.fire(self.conn, self.m, p, "request_changes", "founder", {"notes": "⚠️ risky"})
        self.assertIn("⚠ risky", self._notes(p))
        self.assertNotIn("\ufe0f", self._notes(p))

    def test_unmigrated_db_fails_loud_not_silent(self):
        # losing founder input silently is worse than blocking: no notes column -> the whole
        # fire rolls back with a pointer to `dais migrate` (unlike spawn's best-effort inherit)
        conn = _db()                               # no notes column at all
        p = M.create_task(conn, self.m, "proj", "idea")
        M.fire(conn, self.m, p, "submit", "lead")
        with self.assertRaises(M.GuardFailure):
            M.fire(conn, self.m, p, "approve", "founder", {"confirm": True, "notes": "x"})
        self.assertEqual(_status(conn, p), "proposal_review")        # transition rolled back too

    def test_prompts_for_includes_note(self):
        edge = next(e for e in M.edges_from(self.m, "proposal_review")
                    if e["verb"] == "request_changes")
        self.assertEqual(M.prompts_for(self.m, edge, None), [{"kind": "note"}])


class TestIdPrefixes(unittest.TestCase):
    """Auto-id prefixes are unique per project: a project KEEPS the prefix it owns (has the
    oldest task using it — ids are identity, history never re-labels), a collision loser
    re-derives, and fresh derivation is 4 chars with word-aware variation (puttflow-web
    prefers put+w over putt, which would read like a puttflow id)."""
    def setUp(self):
        self.conn = _db()
        self.m = M.load(CODING)

    def _seed(self, project, *ids):
        for tid in ids:
            self.conn.execute("INSERT INTO tasks(id,project,title,status) VALUES(?,?,?,'ready')",
                              (tid, project, tid))

    def test_new_project_gets_four_chars(self):
        tid = M.create_task(self.conn, self.m, "winterbraid", "t")
        self.assertEqual(tid, "wint-1")

    def test_established_prefix_is_kept(self):
        self._seed("winterbraid", "win-1", "win-2")
        self.assertEqual(M.create_task(self.conn, self.m, "winterbraid", "t"), "win-3")

    def test_hyphenated_name_borrows_next_word_initial(self):
        # uniqueness is EXACT-match (founder decision 2026-07-04: dai- vs dais- is fine) —
        # putw is unique against put, so the readable word-initial variant wins.
        self._seed("puttflow", "put-1", "put-2")
        self.assertEqual(M.create_task(self.conn, self.m, "puttflow-web", "t"), "putw-1")

    def test_collision_loser_rederives_but_history_stays(self):
        # puttflow owns put- (oldest); puttflow-web got bumped ids under the old scheme
        self._seed("puttflow", "put-1", "put-2")
        self._seed("puttflow-web", "put-7", "put-8")
        self.assertEqual(M.create_task(self.conn, self.m, "puttflow", "t"), "put-3")
        # numbering continues from the project's task COUNT (2 tasks -> -3), prefix re-derives
        self.assertEqual(M.create_task(self.conn, self.m, "puttflow-web", "t"), "putw-3")

    def test_derived_prefix_avoids_other_projects(self):
        self._seed("dais-site", "dais-1")               # dais-site owns "dais"
        tid = M.create_task(self.conn, self.m, "daisy", "t")
        self.assertFalse(tid.startswith("dais-"))       # daisy must vary, not collide
        self.assertNotEqual(tid.split("-")[0], "dais")

    def test_short_name_uses_whole_name(self):
        self.assertEqual(M.create_task(self.conn, self.m, "app", "t"), "app-1")

    def test_uniqueness_is_exact_match_not_prefix_free(self):
        # founder decision 2026-07-04: dai- vs dais- is acceptable — only EXACT prefix
        # collisions force a variation.
        self._seed("dais-site", "dai-1", "dai-2")
        self.assertEqual(M.create_task(self.conn, self.m, "dais", "t"), "dais-1")


class TestCreateTaskAttributes(unittest.TestCase):
    """create_task speaks the full board vocabulary (explicit id, priority, notes, blocked_on)
    so the CLI's `task add` can delegate to the engine instead of re-implementing entry
    resolution + id allocation + collision retry in bash."""
    def setUp(self):
        self.conn = _db()
        self.m = M.load(CODING)

    def test_explicit_id_is_used_verbatim(self):
        self.assertEqual(M.create_task(self.conn, self.m, "proj", "t", tid="custom-7"),
                         "custom-7")

    def test_explicit_id_collision_is_an_error_not_a_retry(self):
        M.create_task(self.conn, self.m, "proj", "t", tid="dup-1")
        with self.assertRaisesRegex(ValueError, "dup-1"):
            M.create_task(self.conn, self.m, "proj", "t2", tid="dup-1")

    def test_state_defaults_to_the_machine_entry(self):
        tid = M.create_task(self.conn, self.m, "proj", "t")
        self.assertEqual(_status(self.conn, tid), self.m["entry"])

    def test_invalid_state_is_an_error(self):
        with self.assertRaisesRegex(ValueError, "invalid status"):
            M.create_task(self.conn, self.m, "proj", "t", state="nonsense")

    def test_priority_and_notes_written(self):
        self.conn.execute("ALTER TABLE tasks ADD COLUMN notes TEXT")
        tid = M.create_task(self.conn, self.m, "proj", "t", priority="high", notes="why")
        row = self.conn.execute("SELECT priority, notes FROM tasks WHERE id=?", (tid,)).fetchone()
        self.assertEqual((row["priority"], row["notes"]), ("high", "why"))

    def test_blocked_on_written_and_predecessor_validated(self):
        self.conn.execute("ALTER TABLE tasks ADD COLUMN blocked_on TEXT")
        pred = M.create_task(self.conn, self.m, "proj", "pred")
        tid = M.create_task(self.conn, self.m, "proj", "t", blocked_on=pred)
        self.assertEqual(self.conn.execute(
            "SELECT blocked_on FROM tasks WHERE id=?", (tid,)).fetchone()[0], pred)
        with self.assertRaisesRegex(ValueError, "no such predecessor"):
            M.create_task(self.conn, self.m, "proj", "t2", blocked_on="ghost-9")

    def test_blocked_on_without_column_asks_for_migrate(self):
        with self.assertRaisesRegex(ValueError, "dais migrate"):   # column arrives by migration 0001
            M.create_task(self.conn, self.m, "proj", "t", blocked_on="x-1")

    def test_empty_assignee_means_unassigned_not_dispatch_default(self):
        # the CLI's `task add` passes assignee through explicitly; '' = leave it NULL
        # (omitting the arg keeps the dispatch-role default for python callers/spawns)
        tid = M.create_task(self.conn, self.m, "proj", "t", assignee="")
        self.assertIsNone(self.conn.execute(
            "SELECT assignee FROM tasks WHERE id=?", (tid,)).fetchone()[0])


class TestAtomicityAndConcurrency(unittest.TestCase):
    """fire() is one transaction: the transition + ALL effects commit together or roll back
    together, and the state change is a compare-and-swap so racing fires can't double-apply."""

    def setUp(self):
        self.conn = _db()
        self.m = M.load(CODING)

    def _release_with_kids(self, n=2):
        kids = [M.create_task(self.conn, self.m, "proj", f"k{i}", state="approved") for i in range(n)]
        rel = M.create_task(self.conn, self.m, "proj", "rel", state="release_open", assignee="engineer")
        M.fire(self.conn, self.m, rel, "assemble", "engineer")
        M.fire(self.conn, self.m, rel, "greenlight", "founder",
               {"typed": rel, "attest": {"migration_reviewed": True}})
        return rel, kids

    def test_failing_nested_effect_rolls_back_the_whole_fire(self):
        # guard the child edge (approved --released--> done) so the SECOND kid's nested fire
        # fails mid-effect: the parent transition and the first kid must roll back too.
        rel, kids = self._release_with_kids(2)
        for e in self.m["edges"]:
            if e["from"] == "approved" and e["verb"] == "released":
                e["guards"] = ["unblocked"]
        self.conn.execute("INSERT INTO tasks(id,project,title,status) VALUES('blk','proj','b','ready')")
        self.conn.execute("INSERT INTO task_links(parent_id,child_id,rel) VALUES(?,?,?)",
                          (kids[1], "blk", "blocks_parent"))     # kid2's guard will fail
        with self.assertRaises(M.GuardFailure):
            M.fire(self.conn, self.m, rel, "shipped", "engineer")
        self.assertEqual(_status(self.conn, rel), "releasing")   # parent NOT half-shipped
        self.assertEqual(_status(self.conn, kids[0]), "approved")  # kid1 rolled back too

    def test_stale_state_is_a_cas_failure_not_a_double_apply(self):
        # simulate a concurrent writer: the task moves between fire()'s read and its UPDATE.
        t = M.create_task(self.conn, self.m, "proj", "t", state="ready", assignee="engineer")
        real_task = M.task_row
        def stale(conn, tid):
            row = real_task(conn, tid)
            if tid == t:
                conn.execute("UPDATE tasks SET status='deferred' WHERE id=?", (t,))  # racer wins
                M.task_row = real_task                              # only interpose once
            return row
        M.task_row = stale
        try:
            with self.assertRaises(M.GuardFailure):
                M.fire(self.conn, self.m, t, "claim", "engineer")
        finally:
            M.task_row = real_task
        # the loser must NOT have applied its transition (in this same-connection simulation
        # the rollback also undoes the simulated racer's write; the point is no double-apply).
        self.assertNotEqual(_status(self.conn, t), "doing")

    def test_reaggregate_after_aborted_release(self):
        # a task swept into a release that gets aborted must be re-aggregatable by the next
        # release — otherwise it strands in `approved` with no path to done.
        rel, kids = self._release_with_kids(1)
        M.fire(self.conn, self.m, rel, "release_error", "system")   # releasing -> release_failed
        M.fire(self.conn, self.m, rel, "give_up", "founder", {"confirm": True})  # -> cancelled
        rel2 = M.create_task(self.conn, self.m, "proj", "rel2", state="release_open", assignee="engineer")
        r = M.fire(self.conn, self.m, rel2, "assemble", "engineer")
        self.assertIn(kids[0], r["encompassed"])


class TestLintGaps(unittest.TestCase):
    def setUp(self):
        self.m = M.load(CODING)

    def test_edge_missing_by_is_reported_not_a_crash(self):
        self.m["edges"].append({"from": "ready", "to": "doing", "verb": "oops"})
        errors, _ = M.lint(self.m)                                # must not raise
        self.assertTrue(any("unknown actor" in e for e in errors))

    def test_bad_entry_is_an_error(self):
        self.m["entry"] = "typo"
        errors, _ = M.lint(self.m)
        self.assertTrue(any("E4" in e and "typo" in e for e in errors))

    def test_duplicate_from_verb_is_an_error(self):
        self.m["edges"].append({"from": "ready", "to": "cancelled", "by": "founder", "verb": "claim"})
        errors, _ = M.lint(self.m)
        self.assertTrue(any("E5" in e for e in errors))

    def test_pool_state_actually_dispatches(self):
        # pool: true = any-of-N dispatch; deterministic pick is roles-declaration order.
        self.m["states"]["ready"]["pool"] = True
        self.m["edges"].append({"from": "ready", "to": "doing", "by": "qa", "verb": "grab"})
        errors, _ = M.lint(self.m)
        self.assertEqual(errors, [])                              # E3 suppressed by pool
        self.assertEqual(M.dispatch_role(self.m, "ready"), "engineer")  # declared before qa


class TestReleaseLane(unittest.TestCase):
    """release_lane(m) -> (open_state, pool_state, lane_states): where a release starts, which
    state its assemble aggregates, and every non-terminal state of the lane — so a UI can offer
    'cut a release' and refuse a second one while one is in flight."""

    def test_coding_machine_lane(self):
        m = M.load(M.default_machine_path())
        open_state, pool, lane = M.release_lane(m)
        self.assertEqual(open_state, "release_open")
        self.assertEqual(pool, "approved")
        self.assertEqual(lane, {"release_open", "release_review", "releasing", "release_failed"})

    def test_machine_without_release_lane(self):
        m = {"states": {"a": {}, "done": {"terminal": True}},
             "edges": [{"from": "a", "verb": "finish", "by": "x", "to": "done"}]}
        self.assertEqual(M.release_lane(m), (None, None, set()))


class TestSystemSweeps(unittest.TestCase):
    """The dispatcher's machine hooks: `advance` (system `unblocked` edges, each tick) and
    `recover` (system `interrupt` edges, orphan-reconcile) — both scoped to ONE project so a
    machine never sweeps another project's same-named states."""

    def setUp(self):
        self.conn = _db()
        self.m = M.load(CODING)

    def test_advance_is_project_scoped(self):
        # two blocked tasks with no open blockers, in different projects — only the
        # scoped project's task advances.
        a = M.create_task(self.conn, self.m, "alpha", "a", state="blocked")
        b = M.create_task(self.conn, self.m, "beta", "b", state="blocked")
        self.assertEqual(M.advance_unblocked(self.conn, self.m, "alpha"), [a])
        self.assertEqual(_status(self.conn, a), "qa_review")
        self.assertEqual(_status(self.conn, b), "blocked")   # other project untouched

    def test_recover_fires_the_machines_interrupt_edge(self):
        # an orphaned mid-flight task (doing) rewinds via the machine's own system
        # `interrupt` edge — to wherever the machine says work resumes (ready).
        t = M.create_task(self.conn, self.m, "alpha", "t", state="doing")
        self.assertEqual(M.recover_interrupted(self.conn, self.m, "alpha"), [t])
        self.assertEqual(_status(self.conn, t), "ready")

    def test_recover_is_project_scoped_and_skips_settled_states(self):
        other = M.create_task(self.conn, self.m, "beta", "o", state="doing")
        parked = M.create_task(self.conn, self.m, "alpha", "p", state="ready")
        self.assertEqual(M.recover_interrupted(self.conn, self.m, "alpha"), [])
        self.assertEqual(_status(self.conn, other), "doing")   # other project untouched
        self.assertEqual(_status(self.conn, parked), "ready")  # not mid-flight — untouched

    def test_task_id_collision_retries_instead_of_dying(self):
        # simulate the creator race: _new_id hands out an id that gets taken before the
        # INSERT lands — _insert_task must re-derive, not die on the UNIQUE constraint.
        conn = _db(); m = M.load(CODING)
        conn.execute("INSERT INTO tasks(id,project,title,status) VALUES('alp-1','alpha','x','ready')")
        real = M._new_id
        calls = {"n": 0}
        def racy(c, project):
            calls["n"] += 1
            return "alp-1" if calls["n"] == 1 else real(c, project)   # first pick collides
        M._new_id = racy
        try:
            tid = M.create_task(conn, m, "alpha", "y")
        finally:
            M._new_id = real
        self.assertNotEqual(tid, "alp-1")
        self.assertEqual(_status(conn, tid), "proposed")

    def test_advance_skips_tasks_with_open_blockers(self):
        parent = M.create_task(self.conn, self.m, "alpha", "p", state="blocked")
        child = M.create_task(self.conn, self.m, "alpha", "fix", state="ready")
        self.conn.execute("INSERT INTO task_links(parent_id,child_id,rel) VALUES(?,?,?)",
                          (parent, child, "blocks_parent"))
        self.assertEqual(M.advance_unblocked(self.conn, self.m, "alpha"), [])
        self.assertEqual(_status(self.conn, parent), "blocked")  # guard held it back, no error


if __name__ == "__main__":
    unittest.main()


class TestYolo(unittest.TestCase):
    """Yolo mode (design/yolo-mode.md): auto-fire tagged human gates, honestly."""

    def _seed(self, conn, tid="t-1", status="proposal_review", age_min=0):
        # the real schema.sql has `notes` as a BASE column; the shared _db() fixture omits it
        # (it models a pre-notes db for the degrade tests). yolo_sweep appends a [yolo] audit
        # note on every fire, so without the column that write rolls the whole auto-approve
        # back — add it here so these tests run the real path. Idempotent: the veto test seeds twice.
        if not any(r[1] == "notes" for r in conn.execute("PRAGMA table_info(tasks)")):
            conn.execute("ALTER TABLE tasks ADD COLUMN notes TEXT")
        conn.execute("INSERT INTO tasks(id,project,title,status,updated_at) VALUES(?,?,?,?,"
                     "datetime('now', ?))", (tid, "acme", "x", status, "-%d minutes" % age_min))
        conn.commit()

    def test_fires_tagged_confirm_edge_and_audits(self):
        m, conn = M.load(CODING), _db()
        self._seed(conn)                       # coding tags approve (confirm) yolo:true
        fired = M.yolo_sweep(conn, m, "acme")
        self.assertEqual(fired, [("t-1", "approve")])
        self.assertEqual(_status(conn, "t-1"), "done")
        # approve's spawn effect ran (the build task exists) — full fire() semantics held.
        # the engine stores the machine's rel:"from_proposal" as the link rel 'spawned_from'
        # (see _effect_spawn's rel map / TestSpawnInheritsNotes), so query that value.
        self.assertEqual(conn.execute(
            "SELECT COUNT(*) FROM task_links WHERE parent_id='t-1' AND rel='spawned_from'"
        ).fetchone()[0], 1)

    def test_never_satisfies_strong_guards_even_when_tagged(self):
        m, conn = M.load(CODING), _db()
        for e in m["edges"]:                   # adversarial machine: tag the greenlight
            if e.get("verb") == "greenlight":
                e["yolo"] = True
        self._seed(conn, status="release_review")
        self.assertEqual(M.yolo_sweep(conn, m, "acme"), [])
        self.assertEqual(_status(conn, "t-1"), "release_review")   # still parked

    def test_untagged_founder_edges_do_not_fire(self):
        m, conn = M.load(CODING), _db()
        self._seed(conn, status="proposed")    # proposed has founder reject/defer, untagged
        self.assertEqual(M.yolo_sweep(conn, m, "acme"), [])
        self.assertEqual(_status(conn, "t-1"), "proposed")

    def test_veto_window_skips_recently_touched_tasks(self):
        m, conn = M.load(CODING), _db()
        self._seed(conn, tid="fresh", age_min=0)
        self._seed(conn, tid="aged", age_min=45)
        fired = M.yolo_sweep(conn, m, "acme", veto_min=30)
        self.assertEqual(fired, [("aged", "approve")])
        self.assertEqual(_status(conn, "fresh"), "proposal_review")

    def test_scoped_to_project(self):
        m, conn = M.load(CODING), _db()
        conn.execute("INSERT INTO tasks(id,project,title,status) VALUES"
                     "('other-1','other','x','proposal_review')")
        conn.commit()
        self.assertEqual(M.yolo_sweep(conn, m, "acme"), [])
        self.assertEqual(_status(conn, "other-1"), "proposal_review")

    def test_lint_e6_yolo_on_strong_guard_errors(self):
        m = M.load(CODING)
        for e in m["edges"]:
            if e.get("verb") == "greenlight":
                e["yolo"] = True
        errors, _ = M.lint(m)
        self.assertTrue(any("E6" in e for e in errors), errors)

    def test_lint_w4_yolo_outward_warns(self):
        m = M.load(CODING)
        for e in m["edges"]:                   # `shipped` carries script.outward
            if e.get("verb") == "shipped":
                e["yolo"] = True
                e["guards"] = []               # keep E6 out of the way; W4 is the point
        _, warns = M.lint(m)
        self.assertTrue(any("W4" in w for w in warns), warns)

    def test_stock_coding_tag_is_lint_clean(self):
        errors, warns = M.lint(M.load(CODING))
        self.assertEqual(errors, [])
        self.assertFalse(any("W4" in w for w in warns), warns)


class TestMultiSpawn(unittest.TestCase):
    """Plan 6.1: a spawn effect may be a LIST — one approval fans out an initiative — and an entry's
    `after: <template>` chains it behind the sibling spawned earlier in the same fan-out
    (blocked_on), so the scheduler runs them in order."""

    M = {"name": "fan", "entry": "proposed",
         "roles": {"lead": {"access": "draft"}, "engineer": {"access": "edit"}, "writer": {"access": "edit"},
                   "founder": {"human": True}},
         "states": {"proposed": {"initial": True}, "ready": {}, "done": {"terminal": True}},
         "edges": [{"from": "proposed", "to": "done", "by": "founder", "verb": "approve",
                    "effect": {"spawn": [{"template": "design", "initial": "ready", "by": "engineer"},
                                         {"template": "build", "initial": "ready", "by": "engineer", "after": "design"},
                                         {"template": "docs", "initial": "ready", "by": "writer", "after": "build"}]}},
                   {"from": "ready", "to": "done", "by": "engineer", "verb": "finish"}]}

    def setUp(self):
        self.conn = _db()
        self.conn.execute("ALTER TABLE tasks ADD COLUMN blocked_on TEXT")
        self.m = M.load_dict(self.M) if hasattr(M, "load_dict") else self.M

    def test_list_spawn_fans_out_and_chains_by_after(self):
        p = M.create_task(self.conn, self.m, "proj", "ship the thing")
        r = M.fire(self.conn, self.m, p, "approve", "founder")
        self.assertEqual([s["template"] for s in r["spawned"]], ["design", "build", "docs"])
        ids = {s["template"]: s["id"] for s in r["spawned"]}
        rows = {row[0]: row[1] for row in self.conn.execute("SELECT id, blocked_on FROM tasks")}
        self.assertIsNone(rows[ids["design"]])
        self.assertEqual(rows[ids["build"]], ids["design"])
        self.assertEqual(rows[ids["docs"]], ids["build"])
        titles = {row[0]: row[1] for row in self.conn.execute("SELECT id, title FROM tasks")}
        self.assertEqual(titles[ids["docs"]], "[docs] ship the thing")
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM task_links WHERE parent_id=? AND rel='spawned_from'",
                                           (p,)).fetchone()[0], 3)

    def test_chain_degrades_without_the_blocked_on_column(self):
        conn = _db()                                          # no blocked_on column (unmigrated)
        p = M.create_task(conn, self.m, "proj", "ship")
        r = M.fire(conn, self.m, p, "approve", "founder")
        self.assertEqual(len(r["spawned"]), 3)                # the fan-out still happens, unchained

    def test_lint_rejects_an_after_that_names_no_earlier_sibling(self):
        bad = dict(self.M); bad["edges"] = [dict(self.M["edges"][0]), self.M["edges"][1]]
        bad["edges"][0]["effect"] = {"spawn": [{"template": "build", "initial": "ready", "by": "engineer", "after": "design"},
                                               {"template": "design", "initial": "ready", "by": "engineer"}]}
        errors, _ = M.lint(bad)
        self.assertTrue(any("after" in e and "design" in e for e in errors), errors)
        ok = dict(self.M)
        errors, _ = M.lint(ok)
        self.assertEqual([e for e in errors if "spawn" in e], [])
        bad2 = dict(self.M); bad2["edges"] = [dict(self.M["edges"][0]), self.M["edges"][1]]
        bad2["edges"][0]["effect"] = {"spawn": [{"template": "x", "initial": "nowhere", "by": "engineer"}]}
        errors, _ = M.lint(bad2)
        self.assertTrue(any("spawn.initial" in e for e in errors), errors)
