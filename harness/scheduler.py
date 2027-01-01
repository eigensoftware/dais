#!/usr/bin/env python3
"""scheduler.py — Pure-Python, zero-token, T3-native Dais scheduler & webhook dispatcher.

Replaces the legacy bash `dispatch.sh` + `run-agent.sh` completely:
  1. Maintenance pass: reconcile stale T3 runs (no heartbeat past timeout), advance unblocked
     dependencies, sweep expired/eligible yolo gates, send founder notifications.
  2. Dispatch planning: compute actionable assignments from the authored state machines
     (respecting pause, daily/task budgets, quiet hours, concurrency, idle fingerprints,
     dispatch_when checks) with full T3 `modelSelection`, `workspaceStrategy`, and prompt.
  3. T3 webhook push: when work is ready and a T3 webhook trigger URL is configured
     (via `~/.dais/t3.json` or `dais.yaml`), POST the signed JSON dispatch payload to T3 so
     T3 launches the agent on ANY configured T3 provider/model. Zero LLM tokens spent when idle.
"""
import contextlib
import fcntl
import hashlib
import hmac
import json
import os
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.request

HARNESS = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HARNESS)
if HARNESS not in sys.path:
    sys.path.insert(0, HARNESS)

import board as B
import machine as MC
import notify as NF
import router

CTX_CAP = 24000
DEFAULT_STALE_MINUTES = 45
T3_CONFIG_PATH = (
    os.path.expanduser(os.environ.get("DAIS_T3_CONFIG", "").strip())
    or os.path.join(os.path.expanduser("~"), ".dais", "t3.json")
)
DISPATCH_DIR = (
    os.path.expanduser(os.environ.get("DAIS_DISPATCH_DIR", "").strip())
    or os.path.join(os.path.expanduser("~"), ".dais", "dispatch")
)
_INIT_T3_CONFIG_PATH = T3_CONFIG_PATH
_INIT_DISPATCH_DIR = DISPATCH_DIR


def _t3_config_path():
    """Resolve T3 webhook config path (module override > DAIS_T3_CONFIG > ~/.dais/t3.json)."""
    if T3_CONFIG_PATH != _INIT_T3_CONFIG_PATH:
        return T3_CONFIG_PATH
    env = os.environ.get("DAIS_T3_CONFIG", "").strip()
    if env:
        return os.path.expanduser(env)
    return T3_CONFIG_PATH


def _dispatch_dir():
    """Resolve dispatch packet dir (module override > DAIS_DISPATCH_DIR > ~/.dais/dispatch)."""
    if DISPATCH_DIR != _INIT_DISPATCH_DIR:
        return DISPATCH_DIR
    env = os.environ.get("DAIS_DISPATCH_DIR", "").strip()
    if env:
        return os.path.expanduser(env)
    return DISPATCH_DIR


def workspace_hash(root):
    """Short stable id of a workspace path. Every workspace of this user shares one dispatch dir
    and numbers its runs from 1, so packet names carry it to stay apart."""
    return hashlib.sha256(os.path.realpath(root).encode("utf-8")).hexdigest()[:10]


def _write_dispatch_packet(name, payload):
    """Write a dispatch packet atomically to <DISPATCH_DIR>/pending/<name>.json."""
    pending = os.path.join(_dispatch_dir(), "pending")
    os.makedirs(pending, exist_ok=True)
    final_path = os.path.join(pending, f"{name}.json")
    tmp_path = final_path + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=2)
    os.replace(tmp_path, final_path)
    return final_path


def _mtime(path):
    try:
        return os.path.getmtime(path)
    except OSError:
        return 0.0


def claim_dispatch_packet(target_path=None):
    """Atomically claim one pending dispatch packet (POSIX rename: safe across concurrent threads).
    With `target_path`, claim exactly that packet or return None: a launcher told to start one run
    must never walk off with another's. Without it, claim the oldest pending packet."""
    ddir = _dispatch_dir()
    pending = os.path.join(ddir, "pending")
    claimed = os.path.join(ddir, "claimed")
    os.makedirs(claimed, exist_ok=True)
    if target_path:
        dst = os.path.join(claimed, os.path.basename(target_path))
        try:
            os.replace(target_path, dst)
            with open(dst, encoding="utf-8") as fh:
                return json.load(fh)
        except OSError:
            return None
    if not os.path.isdir(pending):
        return None
    for name in sorted(os.listdir(pending), key=lambda n: (_mtime(os.path.join(pending, n)), n)):
        if not name.endswith(".json"):
            continue
        src = os.path.join(pending, name)
        dst = os.path.join(claimed, name)
        try:
            os.rename(src, dst)
            return json.load(open(dst, encoding="utf-8"))
        except (FileNotFoundError, OSError):
            continue
    return None


# --------------------------------------------------------------------------- #
# T3 bridge configuration (webhook URL + optional HMAC secret)
# --------------------------------------------------------------------------- #
def load_t3_config(root=None):
    """Read T3 webhook config from workspace dais.yaml (override) or DAIS_T3_CONFIG / ~/.dais/t3.json."""
    cfg = {"webhook_url": "", "webhook_secret": "", "environment_id": ""}
    cfg_path = _t3_config_path()
    if os.path.exists(cfg_path):
        try:
            data = json.load(open(cfg_path, encoding="utf-8"))
            if isinstance(data, dict):
                cfg.update({k: str(v or "") for k, v in data.items() if k in cfg})
        except (OSError, ValueError):
            pass
    if root:
        dy = os.path.join(root, "dais.yaml")
        if os.path.exists(dy):
            try:
                ytext = open(dy, encoding="utf-8").read()
                u = router._yaml_line(ytext, "t3_webhook_url")
                s = router._yaml_line(ytext, "t3_webhook_secret")
                e = router._yaml_line(ytext, "t3_environment_id")
                if u:
                    cfg["webhook_url"] = u
                if s:
                    cfg["webhook_secret"] = s
                if e:
                    cfg["environment_id"] = e
            except OSError:
                pass
    return cfg


def save_t3_config(webhook_url, webhook_secret="", environment_id=""):
    cfg_path = _t3_config_path()
    os.makedirs(os.path.dirname(cfg_path), exist_ok=True)
    data = {
        "webhook_url": webhook_url.strip(),
        "webhook_secret": webhook_secret.strip(),
        "environment_id": environment_id.strip(),
    }
    with open(cfg_path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2)
    try:
        os.chmod(cfg_path, 0o600)
    except OSError:
        pass
    return data


def clear_t3_config():
    try:
        os.remove(_t3_config_path())
    except FileNotFoundError:
        pass


# --------------------------------------------------------------------------- #
# tick journal
# --------------------------------------------------------------------------- #
def tlog(root, msg):
    path = os.path.join(root, "projects", ".watch.log")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    ts = time.strftime("%Y-%m-%d %H:%M:%S")
    try:
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(f"[{ts}] {msg}\n")
        with open(path, encoding="utf-8") as fh:
            lines = fh.readlines()
        if len(lines) > 800:
            with open(path, "w", encoding="utf-8") as fh:
                fh.writelines(lines[-400:])
    except OSError:
        pass


# --------------------------------------------------------------------------- #
# prompt & T3 launch-spec builder
# --------------------------------------------------------------------------- #
def _read_capped(path, cap=CTX_CAP):
    if not os.path.isfile(path):
        return ""
    try:
        raw = open(path, encoding="utf-8", errors="replace").read()
    except OSError:
        return ""
    if len(raw) <= cap:
        return raw
    return raw[:cap] + f"\n[…truncated: {path} is {len(raw) // 1000}KB; keep under 24KB]\n"


def format_task_record(conn, task_id):
    row = conn.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
    if not row:
        return ""
    keys = [k for k in ("id", "project", "title", "status", "priority", "assignee",
                        "pr_url", "blocked_on", "touches_migrations", "meta", "verdict", "check_results",
                        "created_at", "updated_at") if k in row.keys() and row[k] not in (None, "")]
    lines = [f"{k}: {row[k]}" for k in keys]
    try:
        links = conn.execute(
            "SELECT rel || ' -> ' || child_id FROM task_links WHERE parent_id=? "
            "UNION ALL SELECT rel || ' <- ' || parent_id FROM task_links WHERE child_id=?",
            (task_id, task_id),
        ).fetchall()
        if links:
            lines.append("\nlinks:")
            for (lk,) in links:
                lines.append("  " + lk)
    except sqlite3.Error:
        pass
    notes = row["notes"] if "notes" in row.keys() and row["notes"] else "(none)"
    lines.append("\nnotes:\n" + notes)
    return "\n".join(lines)


def company_context_path(root, project):
    """Return `<root>/companies/<slug>/CONTEXT.md` for a project's company (or None if unset)."""
    company = (B.project_company(root, project) or "").strip()
    if not company:
        return None
    slug = re.sub(r"[^a-z0-9]+", "-", company.lower()).strip("-")
    if not slug:
        return None
    return os.path.join(root, "companies", slug, "CONTEXT.md")


def build_prompt(root, project, role, task_id=None, run_id=None, conn=None, failover=None):
    """Assemble the complete T3-native prompt for a role run (persona + context + playbook +
    machine edges + pinned task + MCP telemetry protocol)."""
    # A failed-over run that registers itself must report the provider it really runs on, or its
    # success would be credited to the capped primary and end that provider's cooldown early.
    fo_args = (
        f"provider=\"{failover['to']['provider']}\", model=\"{failover['to']['model'] or 'default'}\", "
        if failover else ""
    )
    pdir = os.path.join(root, "projects", project)
    setup = router.agent_setup(root, project, role)
    db = conn or MC.open_db(os.path.join(root, "dais.db"))

    stage_goal = B.stage_goal(root, project)
    company_name = (B.project_company(root, project) or "").strip()
    ws_ctx = _read_capped(os.path.join(root, "CONTEXT.md"))
    comp_path = company_context_path(root, project)
    comp_ctx = _read_capped(comp_path, cap=8000) if comp_path else ""
    goal_banner = ""
    try:
        import goal as GL
        goal_banner = GL.prompt_banner(db, root, project)
    except Exception:
        goal_banner = ""
    proj_ctx = _read_capped(os.path.join(pdir, "CONTEXT.md"))
    pb_body = _read_capped(setup["playbook_file"]) if setup["playbook_file"] else ""
    persona = router.persona_body(os.path.join(pdir, "agents", role + ".md"))

    mp = router._machine_for(root, project)
    m = MC.load(mp)
    states_csv = ", ".join(m.get("states", {}).keys())
    my_edges = []
    for e in m.get("edges", []):
        if e.get("by") == role:
            g = ("  (guards: " + ", ".join(e["guards"]) + ")") if e.get("guards") else ""
            my_edges.append(f"  - from `{e['from']}`: fire `{e['verb']}` -> `{e['to']}`{g}")
    edges_block = "\n".join(my_edges) or "  (none — work the board and propose tasks at the entry state)"

    task_block = ""
    if task_id:
        task_block = (
            f"\n## Pinned Task: `{task_id}`\n"
            f"Start on this task. Its full record as of launch:\n```\n"
            f"{format_task_record(db, task_id)}\n```\n"
        )

    run_hint = (
        f"Your Dais run_id is `{run_id}`. Call `dais_activity(run_id={run_id}, activity=\"...\")` "
        f"at each major step so the 3D HQ displays your live progress, and call "
        f"`dais_run_end(run_id={run_id}, status=\"succeeded\", summary=\"...\")` before finishing."
        if run_id
        else (
            f"At startup call `dais_run_start(project=\"{project}\", role=\"{role}\", "
            f"task_id=\"{task_id or ''}\", {fo_args}activity=\"Starting...\")` to register your run in Dais HQ, "
            f"update progress with `dais_activity`, and finish with `dais_run_end`."
        )
    )

    parts = [
        f"You are operating as the **{role}** role for Dais project **`{project}`**.",
        f"**Stage goal:** {stage_goal}" if stage_goal else "",
        f"## Workspace Context\n{ws_ctx}" if ws_ctx else "",
        f"## Company Context ({company_name})\n{comp_ctx}" if comp_ctx else "",
        goal_banner,
        f"## Project Context\n{proj_ctx}" if proj_ctx else "",
        (
            "## Dais Coordination Protocol (via Dais MCP tools)\n"
            f"- State machine states: `{states_csv}`\n"
            f"- Your role's (`{role}`) fireable edges:\n{edges_block}\n"
            "- NEVER invent or poke raw statuses. Advance tasks ONLY via `dais_fire(task_id, verb, actor=\""
            + role + "\", run_id=<your run_id>, ...)`.\n"
            "- Use `dais_task_set` for metadata/PR URLs/notes (notes append; be concrete, list what was verified).\n"
            "- Use `dais_learn` for durable discoveries (queued for founder review).\n"
            f"- Live telemetry: {run_hint}\n"
            "- Do ONE focused unit of work, fire your handoff edge, leave actionable notes, then stop."
        ),
        task_block,
        f"## Playbook ({setup['playbook']})\n{pb_body}" if pb_body else "",
        f"## Role Persona\n{persona}" if persona else "",
    ]
    return "\n\n".join(p for p in parts if p)


def workspace_strategy_for(root, project, setup):
    repo = B.project_repo_path(root, project)
    iso = setup.get("isolation") or "worktree"
    if not repo or iso == "scratch":
        return {"scratch": True}
    if iso in ("none", "root"):
        return {"workspaceStrategy": {"type": "root"}, "repoPath": repo}
    return {
        "workspaceStrategy": {"type": "worktree", "startFromOrigin": True},
        "repoPath": repo,
    }


def runtime_mode_for(setup):
    if setup.get("runtime_mode"):
        return setup["runtime_mode"]
    # Autonomous Dais roles need full-access so MCP telemetry calls (`dais_activity`, `dais_fire`)
    # never stall waiting on interactive tool approval prompts; state-machine guards enforce safety.
    return "full-access"


# --------------------------------------------------------------------------- #
# maintenance + dispatch planning
# --------------------------------------------------------------------------- #
def active_projects(root, project=None):
    if project:
        try:
            MC.require_project(root, project)
        except ValueError:
            return []
        return [] if B.project_archived(root, project) else [project]
    pdir = os.path.join(root, "projects")
    if not os.path.isdir(pdir):
        return []
    return [
        d for d in sorted(os.listdir(pdir))
        if os.path.exists(os.path.join(pdir, d, "project.yaml")) and not B.project_archived(root, d)
    ]


def reconcile_stale_runs(conn, root, stale_minutes=DEFAULT_STALE_MINUTES):
    """Mark T3 runs that stopped heartbeating past `stale_minutes` as interrupted, and rewind
    THEIR tasks via the machine's `interrupt` edge. Only those tasks: the rest of the project may
    have live agents at work, and a rewind under a live agent hands its task to a second one."""
    r_cols = {r["name"] for r in conn.execute("PRAGMA table_info(runs)")}
    ts_expr = "COALESCE(heartbeat_at, started_at)" if "heartbeat_at" in r_cols else "started_at"
    is_stale = f"status='running' AND {ts_expr} < datetime('now', ?)"
    cutoff = f"-{int(stale_minutes)} minutes"
    reaped = []
    for r in conn.execute(f"SELECT id, project, agent, task_id FROM runs WHERE {is_stale}", (cutoff,)).fetchall():
        # Re-test staleness in the UPDATE: a heartbeat or another tick may have got here first.
        cur = conn.execute(
            "UPDATE runs SET status='interrupted', ended_at=datetime('now'), "
            f"summary=COALESCE(summary, 'stale heartbeat — reaped by scheduler') WHERE id=? AND {is_stale}",
            (r["id"], cutoff),
        )
        if cur.rowcount == 1:
            reaped.append(dict(r))
    conn.commit()
    for r in reaped:
        tlog(root, f"reaped stale run #{r['id']} ({r['project']}/{r['agent']}, task {r['task_id'] or '-'})")
    for tid in sorted({r["task_id"] for r in reaped if r["task_id"]}):
        task = MC.task_row(conn, tid)
        if not task:
            continue
        try:
            if MC.interrupt_task(conn, MC.load(router._machine_for(root, task["project"])), tid):
                tlog(root, f"rewound {task['project']}/{tid}")
        except Exception as ex:
            tlog(root, f"rewind failed for {task['project']}/{tid}: {ex}")
    return reaped


def maintain(root, project=None, conn=None):
    """Run deterministic board maintenance: stale run reap, unblock deps, verified system sweeps,
    yolo sweep, notify. Per-project isolated so one broken machine never halts other projects."""
    db = conn or MC.open_db(os.path.join(root, "dais.db"))
    report = {"reaped": [], "unblocked": [], "verified": [], "yolo": [], "notified": [], "errors": []}

    report["reaped"] = reconcile_stale_runs(db, root)

    for pj in active_projects(root, project):
        try:
            mp = router._machine_for(root, pj)
            if not os.path.exists(mp):
                continue
            m = MC.load(mp)
            for tid in MC.advance_unblocked(db, m, pj, home=root):
                report["unblocked"].append(f"{pj}/{tid}")
                tlog(root, f"tick[{pj}]: unblocked {tid}")

            for tid in MC.advance_verified(db, m, pj, home=root):
                report["verified"].append(f"{pj}/{tid}")
                tlog(root, f"tick[{pj}]: verified-advance {tid}")

            ym = os.path.join(root, "projects", pj, ".yolo")
            if os.path.exists(ym):
                try:
                    parts = open(ym, encoding="utf-8").read().strip().split()
                    exp = int(parts[0]) if parts and parts[0].isdigit() else 0
                    veto = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
                except OSError:
                    exp, veto = 0, 0
                if exp and time.time() > exp:
                    try:
                        os.remove(ym)
                    except OSError:
                        pass
                    tlog(root, f"yolo[{pj}]: expired — gates restored")
                else:
                    for tid in MC.yolo_sweep(db, m, pj, veto_min=veto):
                        report["yolo"].append(f"{pj}/{tid}")
                        tlog(root, f"yolo[{pj}]: auto-fired {tid}")
        except Exception as ex:
            report["errors"].append(f"{pj}: {ex}")
            tlog(root, f"maintain[{pj}] error: {ex}")

    try:
        sent = NF.sweep(root)
        if sent:
            report["notified"] = sent
    except Exception:
        pass
    return report


def max_parallel(root):
    env = os.environ.get("DAIS_MAX_PARALLEL", "")
    if env.isdigit():
        return max(1, min(8, int(env)))
    dy = os.path.join(root, "dais.yaml")
    if os.path.exists(dy):
        v = router._yaml_line(open(dy, encoding="utf-8").read(), "parallel")
        if v.isdigit():
            return max(1, min(8, int(v)))
    return 3


def plan_dispatch(root, project=None, include_prompts=True, conn=None):
    """Compute ready work assignments right now (pure Python, zero LLM calls).
    Returns {'paused': bool, 'budget_over': bool, 'free_slots': int, 'assignments': [...], 'notes': [...]}."""
    db = conn or MC.open_db(os.path.join(root, "dais.db"))
    notes = []

    if os.path.exists(os.path.join(root, "projects", ".paused")):
        return {"paused": True, "budget_over": False, "free_slots": 0, "assignments": [], "notes": ["paused"]}

    bstate = router.daily_budget_state(root, conn=db)
    if bstate and bstate["over"]:
        msg = f"daily budget spent ({bstate['spent']}/{bstate['limit']} {bstate['unit']})"
        return {"paused": False, "budget_over": True, "free_slots": 0, "assignments": [], "notes": [msg]}

    pool = max_parallel(root)
    live_rows = db.execute("SELECT project, agent FROM runs WHERE status='running'").fetchall()
    free = max(0, pool - len(live_rows))
    if free == 0:
        return {"paused": False, "budget_over": False, "free_slots": 0, "assignments": [],
                "notes": [f"all {pool} parallel slots busy"]}

    live_by_proj = {}
    for r in live_rows:
        live_by_proj.setdefault(r["project"], {})
        live_by_proj[r["project"]][r["agent"]] = live_by_proj[r["project"]].get(r["agent"], 0) + 1

    # Provider cooldowns from recent capped runs + live T3 quota / 5h / daily limits
    health = router.provider_health(root, db)

    candidates = []
    for pj in active_projects(root, project):
        pb = router.daily_budget_state(root, project=pj, conn=db)
        if pb and pb["over"]:
            notes.append(f"{pj}: project daily budget spent")
            continue

        proj_live = live_by_proj.get(pj) or None
        excluded = set()
        # Exclude roles whose provider is cooling or over its T3 usage limit, unless they can fail over
        for r in router.cast(root, pj):
            s = router.agent_setup(root, pj, r["name"])
            state = health.get(s["provider"])
            if not state or state["status"] != "capped" or router.resolve_failover(s, health)[1]:
                continue
            excluded.add(r["name"])
            why = state["reason"]
            fb = s["fallback_provider"]
            if fb and fb != s["provider"]:
                why += f"; fallback {fb} capped too: {health[fb]['reason']}"
            notes.append(f"{state['cause']} — {pj}/{r['name']} ({why})")

        reasons = []
        role = router.decide(root, pj, excluded=excluded, live=proj_live, conn=db, reasons=reasons)
        notes.extend(reasons)
        if not role:
            continue

        dn_role, task_id = router.dispatch_next(root, pj, excluded=excluded, conn=db)
        pinned_task = task_id if dn_role == role else ""
        task_title, task_status, task_prio = "", "", "medium"
        if pinned_task:
            tr = db.execute("SELECT title, status, priority FROM tasks WHERE id=?", (pinned_task,)).fetchone()
            if tr:
                task_title, task_status, task_prio = tr["title"], tr["status"], tr["priority"]

        setup, failover = router.resolve_failover(
            router.resolve_for_priority(router.agent_setup(root, pj, role), task_prio), health)
        prio_rank = MC.PRIORITY_ORDER.index(task_prio) if task_prio in MC.PRIORITY_ORDER else 2
        ws = workspace_strategy_for(root, pj, setup)

        item = {
            "project": pj,
            "role": role,
            "task_id": pinned_task or None,
            "task_title": task_title,
            "task_status": task_status,
            "priority": task_prio,
            "access": setup["access"],
            "runtimeMode": runtime_mode_for(setup),
            "t3_project_id": setup.get("t3_project_id") or None,
            "modelSelection": {
                "instanceId": setup["provider"],
                "model": setup["model"],
                "options": setup["options"],
            },
            **ws,
            "_rank": (prio_rank, pj),
        }
        if failover:
            item["failover"] = failover
        if include_prompts:
            item["prompt"] = build_prompt(
                root, pj, role, task_id=pinned_task or None, conn=db, failover=failover)
        candidates.append(item)

    candidates.sort(key=lambda x: x["_rank"])
    chosen = []
    for c in candidates[:free]:
        c.pop("_rank", None)
        if c.get("failover"):
            notes.append(f"{c['project']}/{c['role']} {c['failover']['summary']} ({c['failover']['reason']})")
        chosen.append(c)

    return {
        "paused": False,
        "budget_over": False,
        "free_slots": free,
        "assignments": chosen,
        "notes": notes,
    }


def _post_webhook(url, payload, secret=""):
    body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    headers = {"Content-Type": "application/json", "User-Agent": "dais-scheduler/2.0"}
    if secret:
        sig = hmac.new(secret.encode("utf-8"), body, hashlib.sha256).hexdigest()
        headers["X-Dais-Signature"] = "sha256=" + sig
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=15) as resp:
        return resp.status, resp.read().decode("utf-8", errors="replace")


@contextlib.contextmanager
def _tick_lock(root):
    """One planner per workspace at a time, across threads and processes (`dais web --dispatch`,
    `dais watch`, `dais tick`, the HQ button and MCP all tick). A second tick waits, then plans
    against the runs the first one claimed. The kernel drops the lock if its holder dies."""
    pdir = os.path.join(root, "projects")
    os.makedirs(pdir, exist_ok=True)
    with open(os.path.join(pdir, ".watch.lock"), "a") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        yield


def _claim_conflict(conn, root, a):
    """Why this planned assignment may no longer launch ('' = it may)."""
    pj, role, tid = a["project"], a["role"], a["task_id"]
    if tid:
        if conn.execute("SELECT 1 FROM runs WHERE task_id=? AND status='running'", (tid,)).fetchone():
            return "already has a live run"
        row = conn.execute("SELECT status FROM tasks WHERE id=?", (tid,)).fetchone()
        if not row or row["status"] != a["task_status"]:
            return f"left state {a['task_status']!r}"
    live = conn.execute(
        "SELECT COUNT(*) FROM runs WHERE project=? AND agent=? AND status='running'", (pj, role)
    ).fetchone()[0]
    if live >= int(router.agent_setup(root, pj, role)["concurrency"]):
        return "role is at its concurrency limit"
    return ""


def _fo_note(a):
    return f" · {a['failover']['summary']}" if a.get("failover") else ""


def _claim_run(conn, root, a):
    """Re-check the assignment and insert its run row in ONE write transaction, so no other writer
    (an agent's `dais_run_start` takes no tick lock) can claim the work in between.
    Returns the run id, or None when the work is taken."""
    pj, role, tid = a["project"], a["role"], a["task_id"]
    ms = a["modelSelection"]
    fo_note = _fo_note(a)
    dfp = "\n".join(router.dispatch_set(root, pj, role, conn=conn))
    if not tid:
        try:
            has_wk, wk = router.role_wake_key(root, pj, MC.load(MC.machine_for(root, pj)), role)
            if has_wk and wk:
                dfp = "wake:" + wk
        except Exception:
            pass
    r_cols = {r["name"] for r in conn.execute("PRAGMA table_info(runs)")}
    with MC.immediate(conn):
        why = _claim_conflict(conn, root, a)
        if why:
            tlog(root, f"skipped {pj}/{role} (task {tid or '-'}): {why}")
            return None
        if "activity" in r_cols:
            cur = conn.execute(
                "INSERT INTO runs(project, agent, task_id, status, model, provider, dispatch_fp, activity, heartbeat_at) "
                "VALUES(?,?,?,'running',?,?,?,?,datetime('now'))",
                (pj, role, tid, ms["model"], ms["instanceId"], dfp, f"Dispatched to T3 ({ms['instanceId']}){fo_note}"),
            )
        else:
            cur = conn.execute(
                "INSERT INTO runs(project, agent, task_id, status, model, provider) VALUES(?,?,?,'running',?,?)",
                (pj, role, tid, ms["model"], ms["instanceId"]),
            )
        run_id = cur.lastrowid
        try:
            conn.execute(
                "INSERT INTO run_events(run_id, kind, message) VALUES(?,?,?)",
                (run_id, "start", f"Dispatched to T3 ({ms['instanceId']}/{ms['model'] or 'default'}){fo_note}"),
            )
        except sqlite3.Error:
            pass
    return run_id


def _launch_run(conn, root, a, t3):
    """Write the packet for a claimed run and push it to T3. Any failure marks the run failed, so
    a claim never outlives its launch."""
    pj, role, tid, run_id = a["project"], a["role"], a["task_id"], a["run_id"]
    fo_note = _fo_note(a)
    pkt_path = ""
    try:
        a["prompt"] = build_prompt(root, pj, role, task_id=tid, run_id=run_id, conn=conn)
        payload = {
            "event": "dais.dispatch",
            "id": f"run-{run_id}",
            "workspace": B.workspace_name(root) or os.path.basename(root),
            "assignment": a,
        }
        try:
            pkt_path = _write_dispatch_packet(f"run-{workspace_hash(root)}-{run_id:08d}", payload)
            payload["dispatch_file"] = pkt_path
        except OSError:
            pass
        code, _ = _post_webhook(t3["webhook_url"], payload, secret=t3.get("webhook_secret", ""))
    except Exception as ex:
        if pkt_path:
            try:
                os.remove(pkt_path)
            except OSError:
                pass
        conn.execute(
            "UPDATE runs SET status='failed', ended_at=datetime('now'), summary=? WHERE id=?",
            (f"T3 webhook error: {ex}", run_id),
        )
        conn.commit()
        tlog(root, f"dispatch failed for {pj}/{role}: {ex}{fo_note}")
        return {"run_id": run_id, "project": pj, "role": role, "error": str(ex)}
    tlog(root, f"dispatched {pj}/{role} (run #{run_id}, task {tid or '-'}) -> T3 [{code}]{fo_note}")
    return {"run_id": run_id, "project": pj, "role": role, "task_id": tid, "http": code}


def dispatch_tick(root, project=None, dry_run=False):
    """Run one full T3-native scheduling tick: plan and claim under the workspace lock, then push
    the claimed runs to T3 with the lock released (a slow webhook never blocks another tick)."""
    db = MC.open_db(os.path.join(root, "dais.db"))
    maint = {} if dry_run else maintain(root, project=project, conn=db)
    t3 = load_t3_config(root)
    claimed = []
    with contextlib.nullcontext() if dry_run else _tick_lock(root):
        plan = plan_dispatch(root, project=project, include_prompts=not dry_run, conn=db)
        status = ("paused" if plan["paused"] else "budget_over" if plan["budget_over"]
                  else "idle" if not plan["assignments"] else "dry_run" if dry_run
                  else "no_webhook" if not t3.get("webhook_url") else "dispatched")
        if status == "dispatched":
            for a in plan["assignments"]:
                try:
                    run_id = _claim_run(db, root, a)
                except Exception as ex:          # keep the claims we have; the next tick retries this one
                    tlog(root, f"claim failed for {a['project']}/{a['role']}: {ex}")
                    continue
                if run_id is not None:
                    a["run_id"] = run_id
                    claimed.append(a)
            if not claimed:
                status = "idle"

    if not dry_run:
        if status == "paused":
            tlog(root, "paused — idling")
        elif status == "budget_over":
            tlog(root, "; ".join(plan["notes"]))
        elif status == "idle":
            for n in plan["notes"]:
                tlog(root, n)
        elif status == "no_webhook":
            tlog(root, f"ready ({len(plan['assignments'])} task(s)) — waiting for T3 webhook or MCP pickup")
    dispatched = [_launch_run(db, root, a, t3) for a in claimed]
    return {"status": status, "plan": plan, "dispatched": dispatched, "maintenance": maint}


def launch_task_chat(root, task_id):
    """Spin up an interactive T3 Code chat pre-loaded with full context for `task_id`."""
    db = MC.open_db(os.path.join(root, "dais.db"))
    row = MC.task_row(db, task_id)
    if not row:
        raise ValueError(f"no task: {task_id}")
    pj = row["project"]
    t3 = load_t3_config(root)
    url = t3.get("webhook_url", "")
    if not url:
        raise ValueError("T3 webhook not connected (run `dais t3 connect <url>`)")

    pdir = os.path.join(root, "projects", pj)
    py_path = os.path.join(pdir, "project.yaml")
    ytext = open(py_path, encoding="utf-8").read() if os.path.isfile(py_path) else ""
    t3_pid = router._yaml_line(ytext, "t3_project_id") or ""
    ws_path = os.path.join(root, "dais.yaml")
    wstext = open(ws_path, encoding="utf-8").read() if os.path.isfile(ws_path) else ""
    founder = router._yaml_line(wstext, "founder") or "The founder"
    repo = B.project_repo_path(root, pj) or ""
    proj_ctx = _read_capped(os.path.join(pdir, "CONTEXT.md"), cap=6000)
    record = format_task_record(db, task_id)

    prompt = "\n\n".join(p for p in [
        f"{founder} opened this T3 chat directly from Dais HQ to discuss and work on task **`{task_id}`** in project **`{pj}`**.",
        f"**Task:** {row['title']}\n**Status:** `{row['status']}` · **Priority:** `{row['priority']}`" + (f"\n**Repo:** `{repo}`" if repo else ""),
        f"## Task Record & Latest Notes\n```\n{record}\n```",
        f"## Project Context\n{proj_ctx}" if proj_ctx else "",
        (
            f"## How to help {founder} right now\n"
            f"- Summarize where this task stands in 3–5 concise bullets (including any open decisions or PRs) and ask how {founder} wants to proceed.\n"
            f"- You have Dais MCP tools (`dais_task_show`, `dais_task_set`, `dais_fire`, `dais_brief`) if {founder} asks you to update notes, approve/revise/merge, or take action on the task."
        ),
    ] if p)

    ts = int(time.time())
    cid = f"chat-{task_id}-{ts}"
    payload = {
        "event": "dais.chat",
        "kind": "chat",
        "id": cid,
        "workspace": B.workspace_name(root) or os.path.basename(root),
        "chat": {
            "task_id": task_id,
            "project": pj,
            "title": f"[{task_id}] {row['title']}"[:90],
            "t3_project_id": t3_pid or None,
            "repoPath": repo or None,
            "modelSelection": {
                "instanceId": "claudeAgent",
                "model": "claude-opus-5-6",
                "options": {"effort": "high"},
            },
            "prompt": prompt,
        },
    }
    pkt_path = _write_dispatch_packet(f"chat-{workspace_hash(root)}-{task_id}-{ts}", payload)
    payload["dispatch_file"] = pkt_path
    try:
        code, _ = _post_webhook(url, payload, secret=t3.get("webhook_secret", ""))
    except (urllib.error.URLError, OSError) as ex:
        try:
            os.remove(pkt_path)
        except OSError:
            pass
        raise ValueError(f"T3 webhook error: {ex}")
    tlog(root, f"opened T3 chat for {pj}/{task_id} -> T3 [{code}]")
    return {"ok": True, "id": cid, "task_id": task_id, "project": pj, "http": code}


def main(argv):
    import argparse
    ap = argparse.ArgumentParser(prog="scheduler")
    ap.add_argument("cmd", nargs="?", default="tick", choices=("tick", "watch", "plan", "claim", "t3-status", "t3-connect", "t3-disconnect"))
    ap.add_argument("rest", nargs="*")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--secret", default="")
    ap.add_argument("--interval", type=int, default=30)
    args = ap.parse_args(argv)
    root = os.environ.get("DAIS_HOME") or ROOT

    if args.cmd == "claim":
        target = args.rest[0] if args.rest else None
        pkt = claim_dispatch_packet(target)
        print(json.dumps(pkt if pkt is not None else {"empty": True}))
        return 0
    if args.cmd == "t3-status":
        cfg = load_t3_config(root)
        if cfg["webhook_url"]:
            print(f"T3 webhook: connected ({cfg['webhook_url']})")
            print(f"  signature: {'HMAC-SHA256' if cfg['webhook_secret'] else 'URL token only'}")
        else:
            print("T3 webhook: not connected (run `dais t3 connect <webhook-url>`, or drive Dais directly via `dais mcp`)")
        return 0
    if args.cmd == "t3-connect":
        if not args.rest:
            print("usage: dais t3 connect <webhook-url> [--secret <secret>]", file=sys.stderr)
            return 2
        save_t3_config(args.rest[0], args.secret)
        print("connected Dais dispatcher to T3 webhook.")
        return 0
    if args.cmd == "t3-disconnect":
        clear_t3_config()
        print("disconnected T3 webhook.")
        return 0

    proj = args.rest[0] if args.rest and not args.rest[0].isdigit() else None
    if args.cmd == "plan":
        res = plan_dispatch(root, project=proj, include_prompts=False)
        print(json.dumps(res, indent=2))
        return 0
    if args.cmd == "tick":
        res = dispatch_tick(root, project=proj, dry_run=args.dry_run)
        if args.json:
            print(json.dumps(res, indent=2))
        else:
            st = res["status"]
            if st == "dry_run":
                for a in res["plan"]["assignments"]:
                    ms = a["modelSelection"]
                    print(f"tick[{a['project']}]: WOULD run {a['role']} on {a['task_id'] or '(cadence)'} via {ms['instanceId']}/{ms['model']}"
                          + (f" [{a['failover']['summary']}]" if a.get("failover") else ""))
            elif st == "dispatched":
                for d in res["dispatched"]:
                    print(f"▶ dispatched {d['project']}/{d['role']} (run #{d['run_id']}) -> T3")
            elif st == "no_webhook":
                for a in res["plan"]["assignments"]:
                    print(f"• ready: {a['project']}/{a['role']} ({a['task_id'] or 'cadence'}) — connect T3 webhook (`dais t3 connect <url>`) or pick up via T3 MCP")
            else:
                print(f"tick: {st}" + (f" ({'; '.join(res['plan']['notes'])})" if res["plan"]["notes"] else ""))
        return 0 if res["status"] in ("dispatched", "dry_run") else 10
    if args.cmd == "watch":
        iv = int(args.rest[0]) if args.rest and args.rest[0].isdigit() else args.interval
        pidf = os.path.join(root, "projects", ".watch.pid")
        os.makedirs(os.path.dirname(pidf), exist_ok=True)
        with open(pidf, "w", encoding="utf-8") as fh:
            fh.write(f"{os.getpid()} {iv} {max_parallel(root)}\n")
        print(f"dais watch (T3-native, 0-token idle loop) — polling every {iv}s. Ctrl-C to stop.", flush=True)
        try:
            while True:
                res = dispatch_tick(root)
                if res["status"] == "dispatched":
                    for d in res["dispatched"]:
                        print(f"[{time.strftime('%H:%M:%S')}] ▶ {d['project']}/{d['role']} -> T3 (run #{d['run_id']})", flush=True)
                time.sleep(iv)
        except KeyboardInterrupt:
            pass
        finally:
            try:
                os.remove(pidf)
            except OSError:
                pass
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
