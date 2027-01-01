"""dais board — the read side of dais.db and the project config around it.

The data layer under the CLI, MCP server, scheduler, and 3D HQ web server:
Task / Run / Project / Snapshot shapes, `load_snapshot`, run history, and
per-project config readers. Read-only: this module never writes dais.db.
"""
import datetime as _dt
import json
import math
import os
import re
import sqlite3
from dataclasses import dataclass, field

import machine as MC

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # tool code dir
HOME = os.environ.get("DAIS_HOME") or ROOT                           # workspace (data) dir
DB = os.path.join(HOME, "dais.db")


# --------------------------------------------------------------------------- #
# time primitives (DB stamps are SQLite datetime('now') = UTC)
# --------------------------------------------------------------------------- #
def _parse(ts):
    try:
        return _dt.datetime.strptime(ts[:19], "%Y-%m-%d %H:%M:%S")
    except (TypeError, ValueError):
        return None


def minutes_between(a, b):
    pa, pb = _parse(a), _parse(b)
    if pa is None or pb is None:
        return None
    return max(0, int((pb - pa).total_seconds() // 60))


def seconds_between(a, b):
    pa, pb = _parse(a), _parse(b)
    if pa is None or pb is None:
        return None
    return max(0, int((pb - pa).total_seconds()))


def utc_now():
    return _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


# --------------------------------------------------------------------------- #
# JSON for browsers and MCP clients
# --------------------------------------------------------------------------- #
def _finite(v):
    if isinstance(v, float):
        return v if math.isfinite(v) else None
    if isinstance(v, dict):
        return {k: _finite(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_finite(x) for x in v]
    return v


def strict_json(obj, **kw):
    """json.dumps that always emits valid JSON. Python writes Infinity and NaN as bare words that
    JSON.parse rejects, so one bad ledger row would blank the whole HQ. They become null here."""
    try:
        return json.dumps(obj, allow_nan=False, **kw)
    except ValueError:
        return json.dumps(_finite(obj), allow_nan=False, **kw)


# --------------------------------------------------------------------------- #
# data shapes
# --------------------------------------------------------------------------- #
@dataclass
class Task:
    id: str
    title: str
    status: str
    priority: str
    assignee: str = None
    pr_url: str = None
    notes: str = None
    updated_at: str = None
    state_entered_at: str = None
    blocked_on: str = None
    blocked: bool = False
    blocked_status: str = None
    verdict: str = None
    check_results: str = None
    over_budget: dict = None
    # How often an agent sent this work back, over the task and all of its fixes. 0 when it is closed.
    bounces: int = 0


def entered_at(t):
    return getattr(t, "state_entered_at", None) or t.updated_at


@dataclass
class Run:
    started_at: str
    agent: str
    status: str
    summary: str = None
    log_path: str = None
    dur_min: int = None
    project: str = None
    model: str = None
    id: int = None
    task_ids: tuple = ()
    claim: str = None
    task_id: str = None
    provider: str = None
    account: str = None
    input_tokens: int = None
    output_tokens: int = None
    cost_usd: float = None
    thread_id: str = None
    thread_link: str = None
    activity: str = None
    heartbeat_at: str = None


@dataclass
class Project:
    name: str
    stage_goal: str
    company: str = ""
    kind: str = ""
    running: list = field(default_factory=list)   # list of live Run dicts or (agent, since, run_id)
    live_runs: list = field(default_factory=list) # rich dicts for 3D HQ & MCP
    tasks_by_status: dict = field(default_factory=dict)
    recent_runs: list = field(default_factory=list)
    machine: dict = None
    last_tick: dict = None
    pending_learnings: int = 0
    yolo: dict = None
    metrics: dict = None
    stats_today: dict = None


def tick_journal(root, project_names, now_local=None, limit=400):
    import time as _time
    path = os.path.join(root, "projects", ".watch.log")
    out = {"workspace": None, "projects": {}}
    try:
        with open(path, encoding="utf-8") as fh:
            lines = fh.readlines()[-limit:]
    except OSError:
        return out
    now_local = now_local or _time.strftime("%Y-%m-%d %H:%M:%S")
    try:
        now_t = _time.mktime(_time.strptime(now_local, "%Y-%m-%d %H:%M:%S"))
    except ValueError:
        now_t = _time.time()

    def entry(ts, text):
        try:
            age = max(0, int((now_t - _time.mktime(_time.strptime(ts, "%Y-%m-%d %H:%M:%S"))) // 60))
        except ValueError:
            age = 0
        return {"ts": ts, "text": text, "age_min": age}

    for raw in lines:
        raw = raw.rstrip("\n")
        if not raw.startswith("[") or "] " not in raw:
            continue
        ts, text = raw[1:].split("] ", 1)
        owner = next(
            (n for n in project_names
             if (" %s/" % n) in text or ("[%s]" % n) in text or ("for %s:" % n) in text),
            None,
        )
        if owner:
            out["projects"][owner] = entry(ts, text)
        elif "/" not in text.split(" — ")[0]:
            out["workspace"] = entry(ts, text)
    return out


def tick_reason_line(e):
    age = e.get("age_min", 0)
    ago = ("%dm" % age) if age < 60 else ("%dh%02dm" % (age // 60, age % 60))
    text = e["text"]
    head = text.lower()
    hint = ""
    for key, mins in (("throttle", 45), ("cooling —", 90), ("backing off", 30)):
        if head.startswith(key):
            left = mins - age
            hint = (", retry ≈%dm" % left) if left > 0 else ", retry due"
            break
    if head.startswith("idle-check"):
        hint = ", wakes on a board change"
    elif head.startswith("daily budget"):
        hint = ", resumes tomorrow"
    return "%s (%s ago%s)" % (text if len(text) <= 90 else text[:88] + "…", ago, hint)


@dataclass
class Snapshot:
    projects: list
    recent_runs: list
    cap_state: bool
    ts: str
    workspace: str = None
    cooling: list = field(default_factory=list)
    budget: dict = None
    last_tick: dict = None
    links: list = field(default_factory=list)
    archived: list = field(default_factory=list)


# --------------------------------------------------------------------------- #
# db + config readers
# --------------------------------------------------------------------------- #
def connect(db=DB):
    return MC.open_db(db)


def _has_column(conn, table, col):
    try:
        return any(r["name"] == col for r in conn.execute("PRAGMA table_info(%s)" % table))
    except sqlite3.Error:
        return False


def project_archived(root, name):
    return project_field(root, name, "archived").lower() in ("true", "yes", "1")


_BLOCK_SCALAR = re.compile(r"^[|>][+-]?[ \t]*$")


def project_field(root, name, key):
    path = os.path.join(root, "projects", name, "project.yaml")
    try:
        with open(path, encoding="utf-8") as fh:
            lines = fh.readlines()
    except OSError:
        return ""
    for i, line in enumerate(lines):
        if line.startswith(key + ":"):
            v = line.split(":", 1)[1].strip()
            if not _BLOCK_SCALAR.match(v):
                return v.split(" #", 1)[0].strip()
            out = []
            for cont in lines[i + 1:]:
                if re.match(r"^[ \t]+\S", cont):
                    out.append(cont.strip())
                else:
                    break
            return " ".join(out)
    return ""


def project_repo_path(root, name):
    """Absolute path to a project's repo, or '' if the project has no repo: (non-code dept)."""
    r = project_field(root, name, "repo")
    if not r:
        return ""
    if r.startswith("/"):
        return r
    if r.startswith("~"):
        return os.path.expanduser(r)
    base = os.environ.get("DAIS_AGENT_REPOS", "")
    if not base:
        dy = os.path.join(root, "dais.yaml")
        if os.path.exists(dy):
            with open(dy, encoding="utf-8") as fh:
                import router
                base = os.path.expanduser(router._yaml_line(fh.read(), "agent_repos"))
    return os.path.join(base or os.path.dirname(root), r)


def agent_model(root, project, agent):
    import router
    s = router.agent_setup(root, project, agent)
    return s["model"], s["effort"]


def agent_provider(root, project, agent):
    import router
    return router.agent_setup(root, project, agent)["provider"]


def stage_goal(root, name):
    return project_field(root, name, "stage_goal")


def _load_machine(root, name):
    ref = project_field(root, name, "machine")
    try:
        return MC.load(MC.project_machine_path(root, name, ref))
    except Exception:
        return None


def read_yolo(root, name):
    ym = os.path.join(root, "projects", name, ".yolo")
    if not os.path.exists(ym):
        return None
    try:
        parts = open(ym, encoding="utf-8").read().strip().split()
        exp = int(parts[0]) if parts and parts[0].isdigit() else 0
        veto = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else None
        return {"expires_at": exp or None, "veto_min": veto}
    except OSError:
        return None


def workspace_name(home=HOME):
    path = os.path.join(home, "dais.yaml")
    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("workspace:"):
                    return line.split(":", 1)[1].split(" #", 1)[0].strip() or None
    except OSError:
        pass
    return None


def founder_name(home=HOME):
    """Display name for the Founder presiding on the central Dais (`founder:` in dais.yaml)."""
    path = os.path.join(home, "dais.yaml")
    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("founder:"):
                    v = line.split(":", 1)[1].split(" #", 1)[0].strip()
                    if v:
                        return v
    except OSError:
        pass
    return "Founder"


def project_company(root, name):
    """Company/product group for a project (`company:` or `product:` in project.yaml, '' if default)."""
    return project_field(root, name, "company") or project_field(root, name, "product") or ""


def read_project_metrics(root, name):
    """Read optional business/product KPIs from projects/<name>/metrics.json, or None."""
    import json as _json
    path = os.path.join(root, "projects", name, "metrics.json")
    if not os.path.isfile(path):
        return None
    try:
        data = _json.load(open(path, encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("items"), list):
            return {"updated_at": data.get("updated_at"), "items": data["items"]}
    except (OSError, ValueError):
        pass
    return None


def project_stats_today(conn, project, now=None, r_cols=None):
    """Today's (UTC) agent ops stats for one project: runs, tokens, cost_usd, succeeded, failed."""
    r_cols = r_cols if r_cols is not None else {r["name"] for r in conn.execute("PRAGMA table_info(runs)")}
    tok_expr = "COALESCE(SUM(input_tokens), 0)" if "input_tokens" in r_cols else "0"
    cost_expr = "SUM(cost_usd)" if "cost_usd" in r_cols else "NULL"
    try:
        row = conn.execute(
            f"SELECT COUNT(*), {tok_expr}, {cost_expr}, "
            "SUM(CASE WHEN status='succeeded' THEN 1 ELSE 0 END), "
            "SUM(CASE WHEN status IN ('failed','capped') THEN 1 ELSE 0 END) "
            "FROM runs WHERE project=? AND date(started_at)=date(?)",
            (project, now or "now"),
        ).fetchone()
        if row:
            return {
                "runs": int(row[0] or 0),
                "tokens": int(row[1] or 0),
                "cost_usd": float(row[2]) if row[2] is not None else None,
                "succeeded": int(row[3] or 0),
                "failed": int(row[4] or 0),
            }
    except sqlite3.Error:
        pass
    return {"runs": 0, "tokens": 0, "cost_usd": None, "succeeded": 0, "failed": 0}


def run_events_map(conn, run_ids, per_run=8):
    """{run_id: [{id, ts, kind, message}, ...]} (chronological) for given run_ids."""
    if not run_ids:
        return {}
    try:
        rows = conn.execute(
            "SELECT id, run_id, ts, kind, message FROM run_events "
            "WHERE run_id IN (%s) ORDER BY id ASC" % ",".join("?" * len(run_ids)),
            list(run_ids),
        ).fetchall()
    except sqlite3.Error:
        return {}
    out = {}
    for r in rows:
        out.setdefault(r["run_id"], []).append({
            "id": r["id"], "ts": r["ts"], "kind": r["kind"], "message": r["message"],
        })
    if per_run:
        for k in out:
            out[k] = out[k][-per_run:]
    return out


def recent_feed(conn, root=HOME, limit=30, company=None, project=None):
    """Unified chronological feed (newest first) across run_events + task_events."""
    events = []
    comp_cache = {}

    def _comp(pj):
        if pj not in comp_cache:
            comp_cache[pj] = project_company(root, pj) or workspace_name(root) or "HQ"
        return comp_cache[pj]

    try:
        rows = conn.execute(
            "SELECT e.id, e.ts, e.kind, e.message, e.run_id, r.project, r.agent, r.task_id "
            "FROM run_events e JOIN runs r ON r.id=e.run_id "
            "ORDER BY e.ts DESC, e.id DESC LIMIT ?",
            (limit * 2,),
        ).fetchall()
        for r in rows:
            c = _comp(r["project"])
            if project and r["project"] != project:
                continue
            if company and c.lower() != company.lower():
                continue
            events.append({
                "id": r["id"],
                "ts": r["ts"],
                "kind": r["kind"],
                "project": r["project"],
                "company": c,
                "agent": r["agent"],
                "run_id": r["run_id"],
                "task_id": r["task_id"],
                "message": r["message"],
            })
    except sqlite3.Error:
        pass

    try:
        trows = conn.execute(
            "SELECT id, at AS ts, project, task_id, verb, from_state, to_state, actor "
            "FROM task_events ORDER BY at DESC, id DESC LIMIT ?",
            (limit * 2,),
        ).fetchall()
        for r in trows:
            c = _comp(r["project"])
            if project and r["project"] != project:
                continue
            if company and c.lower() != company.lower():
                continue
            events.append({
                "id": 10_000_000 + r["id"],
                "ts": r["ts"],
                "kind": "transition",
                "project": r["project"],
                "company": c,
                "agent": r["actor"] or "system",
                "run_id": None,
                "task_id": r["task_id"],
                "message": f"{r['task_id']}: {r['from_state']} --{r['verb']}--> {r['to_state']}",
                "verb": r["verb"],
                "from_state": r["from_state"],
                "to_state": r["to_state"],
                "actor": r["actor"] or "system",
            })
    except sqlite3.Error:
        pass

    events.sort(key=lambda e: (e["ts"] or "", e["id"] or 0), reverse=True)
    return events[:limit]


# --------------------------------------------------------------------------- #
# shipped work — what reached a positive end state
# --------------------------------------------------------------------------- #
_NEGATIVE_END_STATES = frozenset({"cancelled", "canceled", "rejected", "abandoned", "wont_do"})


def _board_projects(conn, root):
    """(active, archived) sorted project names: every project.yaml on disk + every project with tasks."""
    pdir = os.path.join(root, "projects")
    on_disk = (
        [d for d in os.listdir(pdir) if os.path.exists(os.path.join(pdir, d, "project.yaml"))]
        if os.path.isdir(pdir)
        else []
    )
    tasked = [r["project"] for r in conn.execute("SELECT DISTINCT project FROM tasks")]
    names = sorted(set(on_disk) | set(tasked))
    archived = [n for n in names if project_archived(root, n)]
    return [n for n in names if n not in archived], archived


def _shipped_states(machine):
    """The end states of `machine` that mean "delivered", not "dropped"."""
    if not machine:
        return {"done"}
    ends = set(MC.bands(machine).get("ARCHIVE", []))
    ends |= {s for s, meta in machine.get("states", {}).items() if meta.get("terminal")}
    return {s for s in ends if s.lower() not in _NEGATIVE_END_STATES}


def _company_label(root, project):
    return project_company(root, project) or workspace_name(root) or "HQ"


def shipped_counts(conn, root):
    """{project: number of shipped tasks} for every active project (0 included)."""
    by_project = {}
    for r in conn.execute("SELECT project, status, COUNT(*) AS n FROM tasks GROUP BY project, status"):
        by_project.setdefault(r["project"], {})[r["status"]] = r["n"]
    out = {}
    for name in _board_projects(conn, root)[0]:
        counts = by_project.get(name, {})
        out[name] = sum(counts.get(s, 0) for s in _shipped_states(_load_machine(root, name)))
    return out


def shipped_by_company(conn, root, counts=None):
    """{company name: number of shipped tasks} for every company with an active project (0 included)."""
    out = {}
    for name, n in (shipped_counts(conn, root) if counts is None else counts).items():
        company = _company_label(root, name)
        out[company] = out.get(company, 0) + n
    return out


def shipped_history(conn, root, limit=500):
    """The `limit` most recently shipped tasks, oldest first, + the untruncated totals per company.
    `shipped_at` is the last transition into the task's current state: updated_at moves on any later
    edit, so it is only the fallback for tasks with no event (pre-0014 db, or set by hand)."""
    try:
        limit = max(1, min(int(limit), 1000))
    except (TypeError, ValueError):
        limit = 500
    shipped_at = "t.updated_at"
    if _has_column(conn, "task_events", "at"):
        shipped_at = ("COALESCE((SELECT MAX(e.at) FROM task_events e "
                      "WHERE e.task_id=t.id AND e.to_state=t.status), t.updated_at)")
    items, totals = [], {}
    for name in _board_projects(conn, root)[0]:
        states = sorted(_shipped_states(_load_machine(root, name)))
        rows = conn.execute(
            f"SELECT t.id, t.project, t.title, t.status, {shipped_at} AS shipped_at FROM tasks t "
            "WHERE t.project=? AND t.status IN (%s)" % ",".join("?" * len(states)),
            (name, *states),
        ).fetchall()
        if not rows:
            continue
        company = _company_label(root, name)
        totals[company] = totals.get(company, 0) + len(rows)
        items += [{**dict(r), "company": company} for r in rows]
    items.sort(key=lambda it: (it["shipped_at"] or "", it["id"]))
    return {"items": items[-limit:], "totals": totals}


# --------------------------------------------------------------------------- #
# snapshot — one coherent read of the whole workspace
# --------------------------------------------------------------------------- #
_PRIO = (
    "CASE priority "
    + " ".join("WHEN '%s' THEN %d" % (p, i) for i, p in enumerate(MC.PRIORITY_ORDER[:-1]))
    + " ELSE %d END" % (len(MC.PRIORITY_ORDER) - 1)
)


def _run_from_row(r, project=None, cols=frozenset()):
    agent = r["agent"] if project is not None else f"{r['project']}/{r['agent']}"
    return Run(
        id=r["id"],
        started_at=r["started_at"],
        agent=agent,
        status=r["status"],
        summary=r["summary"],
        log_path=r["log_path"],
        project=project if project is not None else r["project"],
        task_id=r["task_id"],
        model=(r["model"] if "model" in cols else None),
        provider=(r["provider"] if "provider" in cols else None),
        account=(r["account"] if "account" in cols else None),
        input_tokens=(r["input_tokens"] if "input_tokens" in cols else None),
        output_tokens=(r["output_tokens"] if "output_tokens" in cols else None),
        cost_usd=(r["cost_usd"] if "cost_usd" in cols else None),
        thread_id=(r["thread_id"] if "thread_id" in cols else None),
        thread_link=(r["thread_link"] if "thread_link" in cols else None),
        activity=(r["activity"] if "activity" in cols else None),
        heartbeat_at=(r["heartbeat_at"] if "heartbeat_at" in cols else None),
        dur_min=minutes_between(r["started_at"], r["ended_at"]),
    )


def _closed(m, state):
    """Nobody works on a task in this state again."""
    states = (m or {}).get("states") or {}
    return bool((states.get(state) or {}).get("terminal")) if state in states else state in ("done", "cancelled")


def load_snapshot(conn, root=HOME, now=None, recent=8, now_local=None):
    now = now or utc_now()
    projects = []

    t_cols = {r["name"] for r in conn.execute("PRAGMA table_info(tasks)")}
    r_cols = {r["name"] for r in conn.execute("PRAGMA table_info(runs)")}

    opt_t = [c for c in ("blocked_on", "state_entered_at", "verdict", "check_results") if c in t_cols]
    t_select = "SELECT id,title,status,priority,assignee,pr_url,notes,updated_at" + (
        ("," + ",".join(opt_t)) if opt_t else ""
    )

    opt_r = [
        c for c in (
            "model", "provider", "account", "input_tokens", "output_tokens",
            "cost_usd", "thread_id", "thread_link", "activity", "heartbeat_at",
        )
        if c in r_cols
    ]
    r_extra = ("," + ",".join(opt_r)) if opt_r else ""

    names, archived = _board_projects(conn, root)

    for name in names:
        rows = conn.execute(
            t_select + " FROM tasks WHERE project=? ORDER BY " + _PRIO + ", id",
            (name,),
        ).fetchall()
        by_status = {}
        for r in rows:
            by_status.setdefault(r["status"], []).append(
                Task(
                    id=r["id"],
                    title=r["title"],
                    status=r["status"],
                    priority=r["priority"],
                    assignee=r["assignee"],
                    pr_url=r["pr_url"],
                    notes=r["notes"],
                    updated_at=r["updated_at"],
                    state_entered_at=(r["state_entered_at"] if "state_entered_at" in t_cols else None),
                    verdict=(r["verdict"] if "verdict" in t_cols else None),
                    check_results=(r["check_results"] if "check_results" in t_cols else None),
                    blocked_on=(r["blocked_on"] if "blocked_on" in t_cols else None),
                )
            )

        run_rows = conn.execute(
            "SELECT id,started_at,ended_at,agent,status,summary,log_path,task_id" + r_extra
            + " FROM runs WHERE project=? ORDER BY id DESC LIMIT ?",
            (name, recent),
        ).fetchall()
        proj_runs = [_run_from_row(r, project=name, cols=r_cols) for r in run_rows]
        attach_run_tasks(conn, proj_runs)

        # T3-native live runs: DB `runs WHERE status='running'` is the single source of truth
        live_rows = conn.execute(
            "SELECT id,started_at,ended_at,agent,status,summary,log_path,task_id" + r_extra
            + " FROM runs WHERE project=? AND status='running' ORDER BY id",
            (name,),
        ).fetchall()
        live_run_ids = [lr["id"] for lr in live_rows]
        live_ev_map = run_events_map(conn, live_run_ids, per_run=8)
        running_triples = []
        live_dicts = []
        for lr in live_rows:
            running_triples.append((lr["agent"], lr["started_at"], lr["id"]))
            live_dicts.append({
                "agent": lr["agent"],
                "since": lr["started_at"],
                "run_id": lr["id"],
                "task_id": lr["task_id"],
                "model": lr["model"] if "model" in r_cols else None,
                "provider": lr["provider"] if "provider" in r_cols else None,
                "thread_id": lr["thread_id"] if "thread_id" in r_cols else None,
                "thread_link": lr["thread_link"] if "thread_link" in r_cols else None,
                "activity": lr["activity"] if "activity" in r_cols else None,
                "heartbeat_at": lr["heartbeat_at"] if "heartbeat_at" in r_cols else None,
                "events": live_ev_map.get(lr["id"], []),
            })

        projects.append(
            Project(
                name=name,
                stage_goal=stage_goal(root, name),
                company=project_company(root, name),
                kind=project_field(root, name, "kind"),
                running=running_triples,
                live_runs=live_dicts,
                tasks_by_status=by_status,
                recent_runs=proj_runs,
                machine=_load_machine(root, name),
                yolo=read_yolo(root, name),
                metrics=read_project_metrics(root, name),
                stats_today=project_stats_today(conn, name, now=now, r_cols=r_cols),
            )
        )

    status_by_id = {
        t.id: t.status
        for p in projects
        for ts in p.tasks_by_status.values()
        for t in ts
    }
    bounces = MC.bounce_counts(conn, [
        (t.id, p.machine)
        for p in projects
        for st, ts in p.tasks_by_status.items() if not _closed(p.machine, st)
        for t in ts
    ])
    import router
    for p in projects:
        over = router.over_budget_tasks(root, p.name, conn=conn)
        for ts in p.tasks_by_status.values():
            for t in ts:
                t.blocked = bool(t.blocked_on) and status_by_id.get(t.blocked_on) not in (None, "done")
                t.blocked_status = status_by_id.get(t.blocked_on) if t.blocked else None
                t.over_budget = over.get(t.id)
                t.bounces = bounces.get(t.id, 0)

    budget = router.daily_budget_state(root, now=now, conn=conn)
    journal = tick_journal(root, [p.name for p in projects], now_local=now_local)
    newest = None
    for p in projects:
        p.last_tick = journal["projects"].get(p.name)
        try:
            with open(os.path.join(root, "projects", p.name, "LEARNINGS.pending"), encoding="utf-8") as fh:
                p.pending_learnings = sum(1 for l in fh if l.strip())
        except OSError:
            p.pending_learnings = 0
        if p.last_tick and (newest is None or p.last_tick["ts"] > newest["ts"]):
            newest = p.last_tick
    if journal["workspace"] and (newest is None or journal["workspace"]["ts"] > newest["ts"]):
        newest = journal["workspace"]

    grows = conn.execute(
        "SELECT id,started_at,ended_at,project,agent,status,summary,log_path,task_id" + r_extra
        + " FROM runs ORDER BY id DESC LIMIT ?",
        (recent,),
    ).fetchall()
    recent_runs = [_run_from_row(r, project=None, cols=r_cols) for r in grows]
    attach_run_tasks(conn, recent_runs)

    try:
        cooling = router.cooling_providers(conn, now=now)
    except sqlite3.OperationalError:
        cooling = []

    try:
        links = [
            (r["parent_id"], r["child_id"], r["rel"])
            for r in conn.execute("SELECT parent_id, child_id, rel FROM task_links ORDER BY id")
        ]
    except sqlite3.Error:
        links = []

    return Snapshot(
        projects=projects,
        recent_runs=recent_runs,
        cap_state=bool(cooling),
        cooling=cooling,
        budget=budget,
        last_tick=newest,
        ts=now,
        workspace=workspace_name(root),
        links=links,
        archived=archived,
    )


def load_runs(conn, limit=200):
    r_cols = {r["name"] for r in conn.execute("PRAGMA table_info(runs)")}
    opt_r = [c for c in ("model", "provider", "input_tokens", "cost_usd", "thread_id", "thread_link", "activity") if c in r_cols]
    r_extra = ("," + ",".join(opt_r)) if opt_r else ""
    rows = conn.execute(
        "SELECT id,started_at,ended_at,project,agent,status,summary,log_path,task_id" + r_extra
        + " FROM runs ORDER BY id DESC LIMIT ?",
        (limit,),
    ).fetchall()
    return [_run_from_row(r, project=None, cols=r_cols) for r in rows]


def attach_run_tasks(conn, runs):
    ids = [r.id for r in runs if getattr(r, "id", None) is not None]
    if not ids:
        return runs
    try:
        rows = conn.execute(
            "SELECT run_id, task_id, verb FROM run_tasks WHERE run_id IN (%s) ORDER BY id"
            % ",".join("?" * len(ids)),
            ids,
        ).fetchall()
    except Exception:
        return runs
    touched, claim = {}, {}
    for row in rows:
        rid, tid, verb = row["run_id"], row["task_id"], row["verb"]
        lst = touched.setdefault(rid, [])
        if tid not in lst:
            lst.append(tid)
        if verb == "claim" and rid not in claim:
            claim[rid] = tid
    for r in runs:
        if r.id in touched:
            r.task_ids = tuple(touched[r.id])
            r.claim = claim.get(r.id)
    return runs


def runs_touching(runs, task_id):
    return [
        r for r in runs
        if task_id in r.task_ids or (not r.task_ids and r.summary and task_id in r.summary)
    ]
