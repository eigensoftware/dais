"""Regression tests for the security and concurrency fixes: path traversal, CSRF and DNS
rebinding, double dispatch, the stale-run reaper, dispatch packets, the check cache, the CI gate,
write locking, run telemetry, and CLI quoting."""
import http.client
import json
import os
import shutil
import sqlite3
import stat
import subprocess
import threading
import time

import pytest

import board as B
import machine as MC
import mcp_server as MCP
import scheduler as SC
import web as W

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CODING = os.path.join(REPO, "harness", "machines", "coding.machine.json")
SHA_A, SHA_B = "a" * 40, "b" * 40
PR = "https://example.com/acme/app/pull/7"


def dais(root, *args):
    return subprocess.run([os.path.join(REPO, "dais"), *args], env={**os.environ, "DAIS_HOME": str(root)},
                          capture_output=True, text=True, timeout=30)


@pytest.fixture(scope="session")
def template(tmp_path_factory):
    ws = tmp_path_factory.mktemp("template") / "ws"
    assert dais(ws, "init", str(ws)).returncode == 0
    assert dais(ws, "scaffold", "app").returncode == 0
    return str(ws)


@pytest.fixture
def root(template, tmp_path):
    return shutil.copytree(template, str(tmp_path / "ws"))


def add_task(root, status="ready", title="Build it"):
    return MCP.call_tool("dais_task_add", {"project": "app", "title": title, "status": status}, root=root)["id"]


def add_run(root, task_id, minutes_ago=0, role="engineer"):
    conn = MC.open_db(os.path.join(root, "dais.db"))
    with conn:
        rid = conn.execute(
            "INSERT INTO runs(project,agent,task_id,status,started_at,heartbeat_at) "
            "VALUES('app',?,?,'running',datetime('now',?),datetime('now',?))",
            (role, task_id, f"-{minutes_ago} minutes", f"-{minutes_ago} minutes")).lastrowid
    conn.close()
    return rid


def column(root, sql, *args):
    conn = sqlite3.connect(os.path.join(root, "dais.db"))
    try:
        return [r[0] for r in conn.execute(sql, args).fetchall()]
    finally:
        conn.close()


def fake_gh(tmp_path, monkeypatch, body):
    bindir = tmp_path / "bin"
    bindir.mkdir(exist_ok=True)
    gh = bindir / "gh"
    gh.write_text("#!/bin/sh\n" + body)
    gh.chmod(gh.stat().st_mode | stat.S_IXUSR)
    monkeypatch.setenv("PATH", f"{bindir}{os.pathsep}{os.environ['PATH']}")


# --- H1 / C1: project names ------------------------------------------------- #
@pytest.fixture
def outside(root):
    """A directory beside projects/ that looks just like a project."""
    d = os.path.join(root, "outside")
    os.makedirs(d)
    open(os.path.join(d, "project.yaml"), "w").close()
    return d


@pytest.mark.parametrize("name", ["..", ".", "", "../outside", "app/../../outside", "/etc", "a\\b",
                                  "app\n", "App", "ghost", None, 7])
def test_require_project_rejects(root, outside, name):
    with pytest.raises(ValueError):
        MC.require_project(root, name)


def test_require_project_accepts_real_projects_only(root, outside):
    assert MC.require_project(root, "app") == "app"
    os.symlink(outside, os.path.join(root, "projects", "link"))
    with pytest.raises(ValueError):
        MC.require_project(root, "link")
    os.makedirs(os.path.join(root, "projects", "bare"))          # no project.yaml
    with pytest.raises(ValueError):
        MC.require_project(root, "bare")


@pytest.mark.parametrize("tool,extra", [
    ("dais_tasks", {}),
    ("dais_task_add", {"title": "x"}),
    ("dais_dispatch_plan", {}),
    ("dais_run_start", {"role": "engineer"}),
    ("dais_learn", {"note": "x", "actor": "founder"}),
    ("dais_metrics_set", {"metrics": [{"key": "k", "label": "K", "value": "1"}]}),
    ("dais_loop", {"action": "tick"}),
])
def test_every_project_tool_refuses_traversal(root, outside, tool, extra):
    with pytest.raises(ValueError):
        MCP.call_tool(tool, {"project": "../outside", **extra}, root=root)
    assert os.listdir(outside) == ["project.yaml"]


def test_run_start_refuses_a_role_that_is_a_path(root):
    with pytest.raises(ValueError):
        MCP.call_tool("dais_run_start", {"project": "app", "role": "../../x"}, root=root)


# --- H1 / C1: HTTP ---------------------------------------------------------- #
@pytest.fixture
def server(root):
    srv = W.make_server(root, "127.0.0.1", 0, token=None)         # --no-token: headers are all we have
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield srv.server_address[1]
    srv.shutdown()
    srv.server_close()


def request(port, method, path, body=None, **headers):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    conn.request(method, path, body=body, headers={k.replace("_", "-"): v for k, v in headers.items()})
    r = conn.getresponse()
    out = r.status, r.read().decode()
    conn.close()
    return out


@pytest.mark.parametrize("host,ok", [
    ("127.0.0.1", True), ("localhost:{p}", True), ("LOCALHOST", True), ("[::1]:{p}", True),
    ("evil.example", False), ("evil.example:{p}", False), ("127.0.0.1.evil.example", False),
    ("localhost.evil.example:{p}", False), ("localhost:80@evil.example", False), ("", False),
])
def test_host_header_must_be_loopback(server, host, ok):
    status, _ = request(server, "GET", "/api/settings", Host=host.format(p=server))
    assert status == (200 if ok else 403)


@pytest.mark.parametrize("headers,status", [
    ({"Content_Type": "application/json"}, 200),
    ({"Content_Type": "application/json; charset=utf-8", "Origin": "http://127.0.0.1:{p}"}, 200),
    ({"Content_Type": "application/json", "Origin": "https://evil.example"}, 403),
    ({"Content_Type": "application/json", "Origin": "null"}, 403),
    ({"Content_Type": "application/json", "Origin": "http://127.0.0.1:1"}, 403),    # another local app
    ({"Content_Type": "application/json", "Host": "evil.example"}, 403),
    ({"Content_Type": "text/plain"}, 415),
    ({"Content_Type": "application/x-www-form-urlencoded"}, 415),
    ({}, 415),
])
def test_post_needs_json_from_our_own_origin(root, server, headers, status):
    body = json.dumps({"project": "app", "title": "From the web"})
    got, _ = request(server, "POST", "/api/task/add", body,
                     **{k: v.format(p=server) for k, v in headers.items()})
    assert got == status
    assert len(column(root, "SELECT id FROM tasks")) == (1 if status == 200 else 0)


def test_http_project_routes_refuse_traversal(server, outside):
    assert request(server, "GET", "/api/machine/app")[0] == 200
    assert request(server, "GET", "/api/machine/..%2Foutside")[0] == 404
    for path, extra in (("/api/task/add", {"title": "x"}), ("/api/metrics", {"metrics": []}),
                        ("/api/milestones", {"company": "ws", "metric_key": "k", "target": 1})):
        status, _ = request(server, "POST", path, json.dumps({"project": "../outside", **extra}),
                            Content_Type="application/json")
        assert status == 400, path
    assert os.listdir(outside) == ["project.yaml"]


# --- H3: concurrent ticks --------------------------------------------------- #
@pytest.fixture
def webhook(monkeypatch):
    sent = []
    monkeypatch.setattr(SC, "load_t3_config", lambda root=None: {"webhook_url": "http://t3.invalid/hook"})
    monkeypatch.setattr(SC, "_post_webhook", lambda url, payload, secret="": (sent.append(payload) or 202, ""))
    return sent


def test_concurrent_ticks_launch_a_task_once(root, webhook, monkeypatch):
    tid = add_task(root)
    real_plan, together = SC.plan_dispatch, threading.Barrier(4)

    def slow_plan(*a, **kw):                 # without the lock, every tick plans before any claims
        plan = real_plan(*a, **kw)
        try:
            together.wait(timeout=0.3)
        except threading.BrokenBarrierError:
            pass
        return plan

    monkeypatch.setattr(SC, "plan_dispatch", slow_plan)
    results = []
    ticks = [threading.Thread(target=lambda: results.append(SC.dispatch_tick(root))) for _ in range(4)]
    for t in ticks:
        t.start()
    for t in ticks:
        t.join()
    assert [r["status"] for r in results].count("dispatched") == 1
    assert column(root, "SELECT task_id FROM runs") == [tid]
    assert len(webhook) == 1


def test_claim_rechecks_for_a_run_that_started_after_planning(root, webhook, monkeypatch):
    tid = add_task(root)
    real_plan = SC.plan_dispatch

    def plan_then_lose(*a, **kw):            # an agent registers itself over MCP, which takes no tick lock
        plan = real_plan(*a, **kw)
        add_run(root, tid)
        return plan

    monkeypatch.setattr(SC, "plan_dispatch", plan_then_lose)
    assert SC.dispatch_tick(root)["status"] == "idle"
    assert len(column(root, "SELECT id FROM runs")) == 1 and webhook == []


def test_claim_rechecks_the_task_state(root, webhook, monkeypatch):
    tid = add_task(root)
    real_plan = SC.plan_dispatch

    def plan_then_cancel(*a, **kw):
        plan = real_plan(*a, **kw)
        MCP.call_tool("dais_fire", {"task_id": tid, "verb": "cancel", "actor": "founder", "confirm": True}, root=root)
        return plan

    monkeypatch.setattr(SC, "plan_dispatch", plan_then_cancel)
    assert SC.dispatch_tick(root)["dispatched"] == [] and webhook == []


def test_a_failed_launch_releases_its_claim(root, webhook, monkeypatch):
    add_task(root)

    def boom(*a, **kw):
        raise RuntimeError("bad response")

    monkeypatch.setattr(SC, "_post_webhook", boom)
    assert "error" in SC.dispatch_tick(root)["dispatched"][0]
    assert column(root, "SELECT status FROM runs") == ["failed"]
    assert os.listdir(os.path.join(SC._dispatch_dir(), "pending")) == []


# --- H4: the stale-run reaper ----------------------------------------------- #
def test_reaper_rewinds_only_the_dead_runs_task(root):
    dead, live, shared, unpinned = (add_task(root, "doing", f"{w} work") for w in
                                    ("Dead", "Live", "Shared", "Unpinned"))
    dead_run = add_run(root, dead, minutes_ago=90)
    add_run(root, live)
    add_run(root, shared, minutes_ago=90)
    add_run(root, shared)                                          # a second agent is still on it
    reaped = SC.maintain(root)["reaped"]
    assert len(reaped) == 2 and dead_run in {r["id"] for r in reaped}
    states = {t: column(root, "SELECT status FROM tasks WHERE id=?", t)[0] for t in (dead, live, shared, unpinned)}
    assert states == {dead: "ready", live: "doing", shared: "doing", unpinned: "doing"}


# --- H5: dispatch packets --------------------------------------------------- #
def test_packets_of_two_workspaces_do_not_collide(template, tmp_path):
    a, b = str(tmp_path / "a"), str(tmp_path / "b")
    os.makedirs(a)
    os.symlink(a, str(tmp_path / "alias"))
    assert SC.workspace_hash(a) != SC.workspace_hash(b)
    assert SC.workspace_hash(a) == SC.workspace_hash(str(tmp_path / "alias"))
    t3 = {"webhook_url": "http://t3.invalid/hook"}
    paths = []
    for name in ("one", "two"):
        ws = shutil.copytree(template, str(tmp_path / name))
        os.remove(os.path.join(ws, "dais.yaml"))                   # so the packet carries the dir name
        add_task(ws)
        conn = MC.open_db(os.path.join(ws, "dais.db"))
        item = SC.plan_dispatch(ws, conn=conn)["assignments"][0]
        item["run_id"] = SC._claim_run(conn, ws, item)
        assert item["run_id"] == 1                                 # both workspaces number from 1
        posted = []
        orig, SC._post_webhook = SC._post_webhook, lambda url, p, secret="": (posted.append(p) or 202, "")
        try:
            SC._launch_run(conn, ws, item, t3)
        finally:
            SC._post_webhook = orig
        paths.append(posted[0]["dispatch_file"])
    assert paths[0] != paths[1]
    assert [SC.claim_dispatch_packet(p)["workspace"] for p in paths] == ["one", "two"]


def test_a_targeted_claim_never_takes_another_packet():
    other = SC._write_dispatch_packet("run-aaaa-00000001", {"id": "other"})
    assert SC.claim_dispatch_packet(other.replace("aaaa", "bbbb")) is None
    assert os.path.isfile(other)
    assert SC.claim_dispatch_packet(other) == {"id": "other"}
    assert SC.claim_dispatch_packet(other) is None                 # claimed once


def test_an_untargeted_claim_takes_the_oldest_packet():
    new = SC._write_dispatch_packet("run-aaaa-00000009", {"id": "new"})
    old = SC._write_dispatch_packet("run-bbbb-00000001", {"id": "old"})
    os.utime(old, (1, 1))
    os.utime(new, (2, 2))
    assert [SC.claim_dispatch_packet()["id"] for _ in range(2)] == ["old", "new"]


# --- M1: the check cache ---------------------------------------------------- #
@pytest.fixture
def gated(root):
    """(conn, machine, task) where `pass` needs verify:tests_pass, whose command fails."""
    m = {"name": "v", "entry": "review", "roles": {"qa": {}},
         "states": {"review": {"initial": True}, "approved": {"terminal": True}},
         "checks": {"tests_pass": "false"},
         "edges": [{"from": "review", "to": "approved", "by": "qa", "verb": "pass", "guards": ["verify:tests_pass"]}]}
    conn = MC.open_db(os.path.join(root, "dais.db"))
    tid = MC.create_task(conn, m, "app", "Review it")
    with conn:
        conn.execute("UPDATE tasks SET pr_url=? WHERE id=?", (PR, tid))
    return conn, m, tid


@pytest.mark.parametrize("head,honored", [(SHA_A, True), (SHA_B, False), (None, False)])
def test_a_cached_pass_counts_only_for_the_commit_it_ran_on(gated, monkeypatch, head, honored):
    conn, m, tid = gated
    monkeypatch.setattr(MC, "pr_head_sha", lambda pr, timeout=15: head)
    MC.record_check(conn, tid, "tests_pass", True, PR, SHA_A)
    if honored:
        assert MC.fire(conn, m, tid, "pass", "qa")["to"] == "approved"
    else:
        with pytest.raises(MC.GuardFailure):
            MC.fire(conn, m, tid, "pass", "qa")


def test_a_failed_check_is_run_again_not_cached(gated, monkeypatch):
    conn, m, tid = gated
    monkeypatch.setattr(MC, "pr_head_sha", lambda pr, timeout=15: SHA_A)
    MC.record_check(conn, tid, "tests_pass", False, PR, SHA_A)
    m["checks"]["tests_pass"] = "true"
    assert MC.fire(conn, m, tid, "pass", "qa")["to"] == "approved"


@pytest.mark.parametrize("body,sha", [(f"echo {SHA_A}", SHA_A), ("echo nope", None), (f"echo {SHA_A}; exit 1", None)])
def test_pr_head_sha_reads_gh(tmp_path, monkeypatch, body, sha):
    fake_gh(tmp_path, monkeypatch, body)
    assert MC.pr_head_sha(PR) == sha


def test_dais_check_records_the_commit_it_ran_on(root, tmp_path):
    repo = tmp_path / "app-repo"

    def git(*a):
        return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-C", str(repo), *a],
                              check=True, capture_output=True, text=True).stdout.strip()

    repo.mkdir()
    git("init", "-q", "-b", "work")
    git("commit", "-q", "--allow-empty", "-m", "x")
    pyaml = os.path.join(root, "projects", "app", "project.yaml")
    with open(pyaml) as fh:
        lines = [ln for ln in fh if not ln.startswith("repo:")]
    with open(pyaml, "w") as fh:
        fh.writelines([*lines, f"repo: {repo}\n"])
    mpath = os.path.join(root, "projects", "app", "machine.json")
    m = MC.load(mpath)
    m["checks"]["tests_pass"] = "true"
    with open(mpath, "w") as fh:
        json.dump(m, fh)
    tid = add_task(root)
    r = dais(root, "check", tid, "tests_pass", "--branch", "work")
    assert r.returncode == 0, r.stdout + r.stderr
    rec = json.loads(column(root, "SELECT check_results FROM tasks WHERE id=?", tid)[0])["tests_pass"]
    assert rec["ok"] == 1 and rec["sha"] == git("rev-parse", "HEAD")


# --- M2: ci_green ----------------------------------------------------------- #
def row(bucket, name="build"):
    return f"printf '%s\\t%s\\t1m\\thttps://example.com\\n' '{name}' '{bucket}'\n"


@pytest.mark.parametrize("body,green", [
    (row("pass"), True),
    (row("pass") + row("skipping", "docs"), True),
    (row("pass", "no pending failures"), True),                    # the check NAME must not matter
    (row("pass") + row("fail") + "exit 1", False),
    (row("pass") + row("pending") + "exit 8", False),
    (row("pass") + row("cancel"), False),                          # gh exits 0 on a cancelled check
    (row("pass") + row("something-new"), False),
    (row("pass") + "exit 4", False),
    ("echo 'no checks reported' >&2; exit 1", False),
    ("exit 0", False),
])
def test_ci_green_fails_closed(tmp_path, monkeypatch, body, green):
    fake_gh(tmp_path, monkeypatch, body)
    task = MC._Row(id="a-1", project="app", pr_url=PR)
    assert MC._run_check(MC.load(CODING), "ci_green", task) is green


def test_ci_green_without_gh_or_without_a_pr(tmp_path, monkeypatch):
    (tmp_path / "empty").mkdir()
    monkeypatch.setenv("PATH", str(tmp_path / "empty"))            # sh itself runs by absolute path
    monkeypatch.delenv("DAIS_PR", raising=False)
    m = MC.load(CODING)
    assert MC._run_check(m, "ci_green", MC._Row(id="a-1", project="app", pr_url=PR)) is False
    assert MC._run_check(m, "ci_green", MC._Row(id="a-1", project="app", pr_url=None)) is True


# --- M3: fire() under concurrent writers ------------------------------------ #
def test_fire_holds_the_write_lock_from_its_first_read(root, monkeypatch):
    tid = add_task(root)
    db = os.path.join(root, "dais.db")
    sqlite3.connect(db).execute("PRAGMA journal_mode=WAL")
    real, blocked = MC._check_guards, []

    def guards_with_a_rival(*a, **kw):       # a write here used to fail the fire with 'database is locked'
        rival = sqlite3.connect(db, timeout=0)
        try:
            with rival:
                rival.execute("UPDATE tasks SET priority='low'")
        except sqlite3.OperationalError as ex:
            blocked.append(str(ex))
        finally:
            rival.close()
        return real(*a, **kw)

    monkeypatch.setattr(MC, "_check_guards", guards_with_a_rival)
    conn = MC.open_db(db)
    assert MC.fire(conn, MC.load(CODING), tid, "claim", "engineer")["to"] == "doing"
    assert len(blocked) == 1 and not conn.in_transaction


def test_fire_waits_for_a_busy_writer(root):
    tid = add_task(root)
    db = os.path.join(root, "dais.db")
    rival = sqlite3.connect(db, check_same_thread=False)
    rival.execute("BEGIN IMMEDIATE")
    release = threading.Timer(0.4, rival.rollback)
    release.start()
    t0 = time.monotonic()
    assert MC.fire(MC.open_db(db), MC.load(CODING), tid, "claim", "engineer")["to"] == "doing"
    assert time.monotonic() - t0 > 0.2
    release.join()


def test_a_refused_fire_keeps_the_callers_transaction_and_closes_its_own(root):
    tid = add_task(root)
    conn = MC.open_db(os.path.join(root, "dais.db"))
    with pytest.raises(MC.GuardFailure):
        MC.fire(conn, MC.load(CODING), tid, "claim", "qa")
    assert not conn.in_transaction
    conn.execute("UPDATE tasks SET title='renamed' WHERE id=?", (tid,))
    with pytest.raises(MC.GuardFailure):
        MC.fire(conn, MC.load(CODING), tid, "claim", "qa")
    conn.commit()
    assert column(root, "SELECT title FROM tasks") == ["renamed"]


# --- M4: run telemetry ------------------------------------------------------ #
@pytest.mark.parametrize("bad", [
    {"cost_usd": float("inf")}, {"cost_usd": float("nan")}, {"cost_usd": -0.01}, {"cost_usd": "1"},
    {"cost_usd": True}, {"input_tokens": float("inf")}, {"output_tokens": -1}, {"input_tokens": 1.5},
    {"turns": float("nan")}, {"status": "running"}, {"status": "done"},
])
def test_run_end_refuses_bad_telemetry(root, bad):
    rid = add_run(root, None)
    with pytest.raises(ValueError):
        MCP.call_tool("dais_run_end", {"run_id": rid, **bad}, root=root)
    assert column(root, "SELECT status FROM runs") == ["running"]


def test_run_end_accepts_good_telemetry(root):
    rid = add_run(root, None)
    MCP.call_tool("dais_run_end", {"run_id": rid, "cost_usd": 0, "input_tokens": 12.0, "output_tokens": 3}, root=root)
    assert column(root, "SELECT input_tokens FROM runs") == [12]


def no_constants(name):
    raise AssertionError(f"invalid JSON constant: {name}")


def test_snapshot_stays_valid_json_with_infinity_already_in_the_ledger(root, server):
    add_run(root, None)
    conn = sqlite3.connect(os.path.join(root, "dais.db"))
    with conn:
        conn.execute("UPDATE runs SET cost_usd=9e999, status='succeeded', ended_at=datetime('now')")
    conn.close()
    status, body = request(server, "GET", "/api/snapshot")
    assert status == 200
    json.loads(body, parse_constant=no_constants)
    http_conn = http.client.HTTPConnection("127.0.0.1", server, timeout=10)
    http_conn.request("GET", "/api/events")
    frame = http_conn.getresponse().readline().decode()
    http_conn.close()
    json.loads(frame[len("data: "):], parse_constant=no_constants)
    assert B.strict_json({"a": [float("nan"), 1.5]}) == '{"a": [null, 1.5]}'


# --- M10: CLI quoting ------------------------------------------------------- #
def test_cli_never_runs_task_ids_or_statuses_as_python(root, tmp_path):
    marker = tmp_path / "pwned"
    evil_id = f"x');open('{marker}','w')#"
    conn = sqlite3.connect(os.path.join(root, "dais.db"))
    with conn:
        conn.execute("INSERT INTO tasks(id,project,title,status) VALUES(?,'app','t','ready')", (evil_id,))
    for args in (("show", evil_id), ("set", evil_id, "--title", "x")):
        r = dais(root, "task", *args)
        assert r.returncode == 1 and "invalid task id" in r.stdout
    with conn:
        conn.execute("DELETE FROM tasks")
    conn.close()
    tid = add_task(root)
    r = dais(root, "task", "set", tid, "--status", f"' + str(open('{marker}','w')) + '")
    assert r.returncode == 1 and "invalid status" in r.stdout and "ready" in r.stdout
    assert not marker.exists()
    assert dais(root, "task", "set", tid, "--status", "doing").returncode == 0
    shown = dais(root, "task", "show", tid)
    assert shown.returncode == 0 and "status: doing" in shown.stdout


@pytest.mark.parametrize("args", [("fire", "../x", "claim"), ("edges", "a b"), ("brief", "-x"), ("check", "a/b"),
                                  ("task", "add", "app", "t", "--id", "a'b")])
def test_cli_validates_task_ids(root, args):
    r = dais(root, *args)
    assert r.returncode == 1 and "invalid task id" in r.stdout


def test_cli_works_from_an_install_path_with_a_quote(root, tmp_path):
    os.symlink(REPO, str(tmp_path / "it's here"))
    env = {**os.environ, "DAIS_HOME": root}
    lib = str(tmp_path / "it's here" / "harness" / "lib.sh")
    r = subprocess.run(["bash", "-c", 'DAIS_ROOT="$1"; . "$2"; machine_path nosuch', "_",
                        str(tmp_path / "it's here"), lib], env=env, capture_output=True, text=True)
    assert r.stdout.strip().endswith("coding.machine.json"), r.stderr
