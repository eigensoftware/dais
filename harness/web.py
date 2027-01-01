#!/usr/bin/env python3
"""`dais web [port]` — Localhost token-gated API + SSE + AAA 3D HQ server.

Serves the built 3D HQ app from `web/dist/` under `/<token>/` (a wrong token is 404 everywhere)
and runs an optional zero-token background scheduler loop (`--dispatch`) that pushes ready work
to T3 via webhook whenever work arrives.

Routes (all under /<token>/):
  GET  /                      the 3D HQ app (web/dist/index.html)
  GET  /assets/...            built static JS/CSS assets
  GET  /api/snapshot          full board + cast + live T3 runs JSON
  GET  /api/events            SSE stream of snapshot JSON every 2s
  GET  /api/edges/<task>      fireable edges + guard prompts
  GET  /api/brief/<task>      founder decision packet (text)
  GET  /api/machine/<project> state machine graph + live counts
  GET  /api/series?days=14    chart series + stat tiles
  GET  /api/cost?by=&since=   ledger report (text)
  GET  /api/retro?since=      retro analytics (text)
  GET  /api/shipped?limit=500 shipped tasks oldest first + totals per company
  GET  /api/milestones        custom + goal + shipped-count milestones, recent celebrations
  GET  /api/settings          workspace knobs, T3 bridge status, resolved role configs
  POST /api/fire              guard-enforced machine transition (direct engine call)
  POST /api/task              update task metadata
  POST /api/task/add          create a new task
  POST /api/loop              pause | resume | tick
  POST /api/milestones        create a custom numeric milestone
  POST /api/milestones/delete delete a custom milestone by id
  POST /api/milestones/ack    record a celebration once (idempotent)

Browser defenses, because any web page can send requests to localhost: the Host header must be a
loopback name (DNS rebinding), and a POST must be application/json from this server's own origin
(CSRF). They matter most under --no-token, where no secret guards the URL.
"""
import dataclasses
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlsplit

HARNESS = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HARNESS)
if HARNESS not in sys.path:
    sys.path.insert(0, HARNESS)

import board as B
import brief
import cost as costmod
import dashboard as d
import machine as MC
import milestones as MS
import retro as retromod
import router
import scheduler as SC
import t3_usage as T3U

SSE_INTERVAL = 2.0
WEB_DIST = os.path.join(ROOT, "web", "dist")


# --------------------------------------------------------------------------- #
# data layer
# --------------------------------------------------------------------------- #
def _conn(root):
    return MC.open_db(os.path.join(root, "dais.db"))


def _project_roles(root, name, health=None):
    """Role config per cast member, plus `failover` when the role would spill over right now."""
    out = {}
    for r in router.cast(root, name):
        s = router.agent_setup(root, name, r["name"])
        out[r["name"]] = {
            "access": s["access"],
            "provider": s["provider"],
            "model": s["model"],
            "effort": s["effort"],
            "trigger": s["trigger"],
            "playbook": s["playbook"],
            "isolation": s["isolation"],
            "concurrency": s["concurrency"],
        }
        failover = router.resolve_failover(s, health or {})[1]
        if failover:
            out[r["name"]]["failover"] = failover
    return out


def _normalize_t3_url(raw_link, thread_id=None, env_id=None):
    """Convert any T3 thread reference into a desktop-openable `t3code://threads/<env>/<thread>` URL.

    `t3-thread://...` is an internal T3 chat Markdown link protocol (browsers do not register it).
    T3 Code Desktop registers `t3code://` and routes `t3code://threads/<encodeURIComponent(env)>/<encodeURIComponent(thread)>`
    directly into the thread view (where TanStack Router decodes each path segment once).
    """
    if raw_link:
        s = str(raw_link).strip()
        m_direct = re.search(r"(t3code(?:-[a-z]+)?://[^\s)>'\"]+)", s)
        if m_direct:
            return m_direct.group(1)
        m_v2 = re.search(r"t3-thread://v2/([^/\s)>'\"]+)/([^\s)>'\"]+)", s)
        if m_v2:
            return f"t3code://threads/{quote(m_v2.group(1), safe='')}/{quote(m_v2.group(2), safe='')}"
        m_single = re.search(r"t3-thread://v\d+/([^\s)>'\"]+)", s)
        if m_single:
            env = str(env_id or "primary")
            return f"t3code://threads/{quote(env, safe='')}/{quote(m_single.group(1), safe='')}"
        if s.startswith("http://") or s.startswith("https://"):
            return s
    if thread_id:
        env = str(env_id or "primary")
        return f"t3code://threads/{quote(env, safe='')}/{quote(str(thread_id), safe='')}"
    return None


def snapshot_json(root):
    conn = _conn(root)
    snap = B.load_snapshot(conn, root=root)
    t3 = SC.load_t3_config(root)
    env_id = t3.get("environment_id") or ""
    pending_map = T3U.pending_approvals()
    pending_approvals = []
    shipped = B.shipped_counts(conn, root)
    health = router.provider_health(root, conn)
    projects = []
    for p in snap.projects:
        m = p.machine or {}
        comp_name = p.company or snap.workspace or "HQ"
        title_by_id = {
            t.id: t.title
            for ts in p.tasks_by_status.values()
            for t in ts
        }
        live_runs = []
        for lr in p.live_runs:
            item = dict(lr)
            item["thread_link"] = _normalize_t3_url(item.get("thread_link"), item.get("thread_id"), env_id)
            pa = pending_map.get(item.get("thread_id")) if item.get("thread_id") else None
            if pa:
                item["pending_approval"] = dict(pa)
                pending_approvals.append({
                    **pa,
                    "project": p.name,
                    "company": comp_name,
                    "agent": item.get("agent"),
                    "task_id": item.get("task_id"),
                    "task_title": title_by_id.get(item.get("task_id")) if item.get("task_id") else None,
                    "run_id": item.get("run_id"),
                    "thread_link": item["thread_link"],
                })
            else:
                item["pending_approval"] = None
            live_runs.append(item)
        recent_runs = []
        for r in p.recent_runs:
            rd = dataclasses.asdict(r)
            rd["thread_link"] = _normalize_t3_url(rd.get("thread_link"), rd.get("thread_id"), env_id)
            recent_runs.append(rd)
        qh = router.quiet_hours_for(root, p.name)
        projects.append({
            "name": p.name,
            "company": comp_name,
            "kind": p.kind or "",
            "stage_goal": p.stage_goal,
            "machine_name": m.get("name") or "coding",
            "roles": _project_roles(root, p.name, health),
            "running": live_runs,
            "tasks_by_status": {st: [dataclasses.asdict(t) for t in ts] for st, ts in p.tasks_by_status.items()},
            "bands": MC.bands(m) if m else {},
            "machine": {
                "name": m.get("name"),
                "states": m.get("states", {}),
                "edges": m.get("edges", []),
                "checks": list((m.get("checks") or {}).keys()),
            },
            "recent_runs": recent_runs,
            "last_tick": p.last_tick,
            "pending_learnings": p.pending_learnings,
            "yolo": p.yolo,
            "metrics": p.metrics,
            "stats_today": p.stats_today,
            "shipped_total": shipped.get(p.name, 0),
            "quiet_hours": qh or None,
            "in_quiet_hours": bool(qh and router.in_quiet_hours(qh, router._now_hour())),
        })
    running_ids = {(r["project"], r["task"]) for r in d.running_threads(snap, root=root) if r.get("task")}
    state, interval, par = d.watch_state(root)
    goals = {}
    branding = {}
    try:
        import goal as GL
        branding = GL.company_branding(root)
    except Exception:
        branding = {}
    try:
        import goal as GL
        for c in GL.discover_companies(root):
            if not c["has_goal"]:
                continue
            try:
                goals[c["slug"]] = GL.diagnose(conn, root, c["slug"])
            except Exception as ex:
                goals[c["slug"]] = {"company": c["name"], "slug": c["slug"], "error": str(ex)}
    except Exception:
        goals = {}
    try:
        milestones = MS.evaluate_milestones(
            conn, root, goals=goals, shipped_by_company=B.shipped_by_company(conn, root, counts=shipped))
    except Exception:
        milestones = {"items": [], "recent_celebrations": []}
    return {
        "ts": snap.ts,
        "workspace": snap.workspace,
        "founder": {"name": B.founder_name(root)},
        "mode": "t3-native",
        "t3_connected": bool(t3.get("webhook_url")),
        "projects": projects,
        "goals": goals,
        "branding": branding,
        "milestones": milestones,
        "recent_runs": [
            {**dataclasses.asdict(r), "thread_link": _normalize_t3_url(r.thread_link, r.thread_id, env_id)}
            for r in snap.recent_runs
        ],
        "recent_feed": B.recent_feed(conn, root=root, limit=30),
        "links": [list(x) for x in snap.links],
        "gates": d.gate_count(snap, running_ids),
        "pending_approvals": pending_approvals,
        "cooling": snap.cooling,
        "budget": snap.budget,
        "t3_usage": T3U.read_usage(root=root, days=14),
        "last_tick": snap.last_tick,
        "watch": {"state": state, "interval": interval, "parallel": par},
        "over_budget": [
            {"project": pn, "task": t.id, **(t.over_budget or {})}
            for pn, t in d.over_budget_tasks_in(snap)
        ],
    }


def run_detail_json(root, run_id):
    """Detailed timeline for a single run: metadata, step-by-step run_events, touched tasks, transitions."""
    conn = _conn(root)
    r_cols = {r["name"] for r in conn.execute("PRAGMA table_info(runs)")}
    opt = [c for c in ("model", "provider", "account", "input_tokens", "output_tokens",
                       "cost_usd", "turns", "thread_id", "thread_link", "activity", "heartbeat_at") if c in r_cols]
    extra = ("," + ",".join(opt)) if opt else ""
    row = conn.execute(
        "SELECT id, project, agent, task_id, started_at, ended_at, status, summary, log_path" + extra
        + " FROM runs WHERE id=?",
        (int(run_id),),
    ).fetchone()
    if not row:
        return None
    run_obj = dict(row)
    env_id = SC.load_t3_config(root).get("environment_id") or ""
    run_obj["thread_link"] = _normalize_t3_url(run_obj.get("thread_link"), run_obj.get("thread_id"), env_id)
    run_obj["dur_min"] = B.minutes_between(row["started_at"], row["ended_at"])
    events = B.run_events_map(conn, [int(run_id)], per_run=200).get(int(run_id), [])
    try:
        tasks = [
            dict(r)
            for r in conn.execute(
                "SELECT task_id, verb FROM run_tasks WHERE run_id=? ORDER BY id ASC",
                (int(run_id),),
            ).fetchall()
        ]
    except Exception:
        tasks = []
    transitions = []
    try:
        end_bound = row["ended_at"] or B.utc_now()
        transitions = [
            dict(r)
            for r in conn.execute(
                "SELECT at AS ts, task_id, verb, from_state, to_state, actor FROM task_events "
                "WHERE project=? AND actor=? AND at >= ? AND at <= ? ORDER BY id ASC",
                (row["project"], row["agent"], row["started_at"], end_bound),
            ).fetchall()
        ]
    except Exception:
        pass
    return {"run": run_obj, "events": events, "tasks": tasks, "transitions": transitions}


def feed_json(root, limit=50, company=None, project=None):
    conn = _conn(root)
    lim = max(1, min(int(limit or 50), 200))
    return {"events": B.recent_feed(conn, root=root, limit=lim, company=company, project=project)}


def edges_json(root, tid):
    conn = _conn(root)
    task = MC.task_row(conn, tid)
    if task is None:
        return None
    m = MC.load(router._machine_for(root, task["project"]))
    out = []
    for e in MC.edges_from(m, task["status"]):
        if e.get("by") == "system":
            continue
        eff = e.get("effect") or {}
        out.append({
            "verb": e["verb"],
            "to": e["to"],
            "by": e.get("by"),
            "guards": e.get("guards", []),
            "human": e.get("by") == "founder",
            "prompts": MC.prompts_for(m, e, task),
            "effects": {k: v for k, v in eff.items()},
        })
    out.sort(key=lambda x: 0 if x["human"] else 1)
    env_id = SC.load_t3_config(root).get("environment_id") or ""
    last_t3_url = None
    try:
        rrow = conn.execute(
            "SELECT thread_id, thread_link FROM runs WHERE task_id=? AND (thread_link IS NOT NULL OR thread_id IS NOT NULL) ORDER BY id DESC LIMIT 1",
            (tid,),
        ).fetchone()
        if rrow:
            last_t3_url = _normalize_t3_url(rrow["thread_link"], rrow["thread_id"], env_id)
    except Exception:
        pass
    task_notes = task["notes"] if (hasattr(task, "keys") and "notes" in task.keys()) else (task.get("notes") if isinstance(task, dict) else None)
    if not last_t3_url and task_notes:
        found_urls = re.findall(r"((?:t3-thread|t3code(?:-[a-z]+)?)://[^\s)>'\"]+)", str(task_notes))
        if found_urls:
            last_t3_url = _normalize_t3_url(found_urls[-1], env_id=env_id)
    return {
        "task": tid,
        "state": task["status"],
        "project": task["project"],
        "dispatch": MC.dispatch_role(m, task["status"]),
        "t3_url": last_t3_url,
        "edges": out,
    }


def machine_json(root, project):
    try:
        MC.require_project(root, project)
    except ValueError:
        return None
    mp = router._machine_for(root, project)
    if not os.path.exists(mp):
        return None
    m = MC.load(mp)
    conn = _conn(root)
    counts = {
        r[0]: r[1]
        for r in conn.execute("SELECT status, COUNT(*) FROM tasks WHERE project=? GROUP BY status", (project,))
    }
    return {
        "name": m.get("name"),
        "states": m.get("states", {}),
        "edges": m.get("edges", []),
        "counts": counts,
        "bands": MC.bands(m),
        "roles": m.get("roles", {}),
    }


def settings_json(root):
    wsy = os.path.join(root, "dais.yaml")
    ytext = open(wsy, encoding="utf-8").read() if os.path.exists(wsy) else ""
    ws = {
        "name": B.workspace_name(root),
        "parallel": router._yaml_line(ytext, "parallel") or "3",
        "notify": bool(router._yaml_line(ytext, "notify")),
        "daily_budget": router._yaml_line(ytext, "daily_budget"),
        "min_remaining_pct": router._yaml_line(ytext, "min_remaining_pct") or "10",
        "provider_5h_budget": router._yaml_line(ytext, "provider_5h_budget"),
        "provider_daily_budget": router._yaml_line(ytext, "provider_daily_budget"),
        "quiet_hours": router._yaml_line(ytext, "quiet_hours"),
    }
    t3 = SC.load_t3_config(root)
    keys = (
        "provider", "model", "effort", "access", "trigger", "playbook",
        "concurrency", "isolation", "runtime_mode", "max_minutes",
        "model_by_priority", "effort_by_priority", "t3_project_id",
        "fallback_provider", "fallback_model", "fallback_effort", "failover_at",
    )
    projects = []
    pdir = os.path.join(root, "projects")
    for name in sorted(os.listdir(pdir)) if os.path.isdir(pdir) else []:
        if not os.path.exists(os.path.join(pdir, name, "project.yaml")) or B.project_archived(root, name):
            continue
        roles = {}
        for r in router.cast(root, name):
            st = router.agent_setup(root, name, r["name"])
            roles[r["name"]] = {k: st.get(k, "") for k in keys}
        projects.append({
            "name": name,
            "roles": roles,
            "machine": os.path.basename(router._machine_for(root, name)),
        })
    return {
        "workspace": ws,
        "t3": {
            "connected": bool(t3.get("webhook_url")),
            "webhook_configured": bool(t3.get("webhook_url")),
            "signed": bool(t3.get("webhook_secret")),
            "environment_id": t3.get("environment_id", ""),
        },
        "projects": projects,
    }


def series_json(root, days=14):
    conn = _conn(root)
    days = max(1, min(int(days or 14), 90))
    today = time.strftime("%Y-%m-%d", time.gmtime())
    dates = [time.strftime("%Y-%m-%d", time.gmtime(time.time() - i * 86400)) for i in range(days - 1, -1, -1)]
    by_role = {}
    try:
        rows = conn.execute(
            "SELECT agent, date(started_at) d, COALESCE(SUM(input_tokens),0) t FROM runs "
            "WHERE date(started_at) >= ? GROUP BY agent, d",
            (dates[0],),
        ).fetchall()
    except Exception:
        rows = []
    for agent, dday, t in rows:
        by_role.setdefault(agent, {})[dday] = t
    totals = sorted(by_role, key=lambda a: -sum(by_role[a].values()))
    top, other = totals[:3], totals[3:]
    spend = {a: [by_role[a].get(dd, 0) for dd in dates] for a in top}
    if other:
        spend["other"] = [sum(by_role[a].get(dd, 0) for a in other) for dd in dates]
    try:
        runs = [
            dict(r)
            for r in conn.execute(
                "SELECT id, project, agent, status, started_at, ended_at, input_tokens FROM runs "
                "WHERE started_at > datetime('now','-24 hours') ORDER BY started_at"
            ).fetchall()
        ]
    except Exception:
        runs = []
    gates = retromod.gate_stats(conn, since_days=30)
    try:
        tt = conn.execute(
            "SELECT COUNT(*), COALESCE(SUM(input_tokens),0), SUM(cost_usd) FROM runs "
            "WHERE date(started_at)=date('now')"
        ).fetchone()
    except Exception:
        tt = (0, 0, None)
    snap = B.load_snapshot(conn, root=root)
    waits = [g["wait_median_s"] for g in gates if g["wait_median_s"] is not None]
    t3u = T3U.read_usage(root=root, days=days)
    tokens_today = tt[1]
    cost_today = tt[2]
    runs_today = tt[0]
    usage_source = "dais"
    if t3u.get("available"):
        td = (t3u.get("totals") or {}).get("today") or {}
        t3_tok = int(td.get("total_tokens") or 0)
        t3_cost = td.get("cost_usd")
        t3_turns = int(td.get("turns") or 0)
        if not tokens_today and t3_tok > 0:
            tokens_today = t3_tok
            usage_source = "t3"
            if t3_cost is not None:
                cost_today = t3_cost
            if not runs_today and t3_turns > 0:
                runs_today = t3_turns
        if not any(sum(v) for v in spend.values()) and (t3u.get("daily") or {}).get("by_provider"):
            spend = t3u["daily"]["by_provider"]
            usage_source = "t3"
    return {
        "days": dates,
        "today": today,
        "usage_source": usage_source,
        "spend_by_role": spend,
        "runs": runs,
        "gates": gates,
        "t3_usage": t3u,
        "tiles": {
            "tokens_today": tokens_today,
            "cost_today": cost_today,
            "runs_today": runs_today,
            "gates_waiting": d.gate_count(snap),
            "median_wait_s": (sorted(waits)[len(waits) // 2] if waits else None),
        },
    }


# --------------------------------------------------------------------------- #
# actions (direct engine calls — same guard enforcement as CLI & MCP)
# --------------------------------------------------------------------------- #
def fire(root, body):
    tid, verb = body.get("task"), body.get("verb")
    if not tid or not verb:
        return 400, {"error": "task and verb are required"}
    conn = _conn(root)
    task = MC.task_row(conn, tid)
    if not task:
        return 404, {"error": f"no task: {tid}"}
    m = MC.load(router._machine_for(root, task["project"]))
    raw_attest = body.get("attest") or []
    raw_verify = body.get("verify") or body.get("verifiers") or []
    actor = body.get("actor") or "founder"
    if actor == "system":
        return 403, {"error": "actor='system' is reserved for the scheduler"}
    ctx = {
        "confirm": bool(body.get("confirm")),
        "typed": str(body.get("typed") or ""),
        "attest": ({str(k): bool(v) for k, v in raw_attest.items()} if isinstance(raw_attest, dict)
                   else {str(f): True for f in raw_attest}),
        "verifiers": ({str(k): bool(v) for k, v in raw_verify.items()} if isinstance(raw_verify, dict)
                      else {str(c): True for c in raw_verify}),
        "notes": str(body.get("notes") or ""),
        "force_overlap": bool(body.get("force_overlap")) and actor == "founder",
    }
    if body.get("verdict"):
        ctx["verdict"] = json.dumps(body["verdict"]) if isinstance(body["verdict"], dict) else str(body["verdict"])
    try:
        res = MC.fire(conn, m, tid, verb, actor, ctx=ctx, home=root)
        return 200, {"ok": True, "output": f"{tid}: {res['from']} --{verb}--> {res['to']}", "result": res}
    except Exception as ex:
        return 409, {"error": str(ex)}


def task_set(root, body):
    tid = body.get("task")
    if not tid:
        return 400, {"error": "task is required"}
    import mcp_server as MCP
    try:
        MCP.call_tool(
            "dais_task_set",
            {
                "task_id": tid,
                "notes": body.get("notes"),
                "priority": body.get("priority"),
                "title": body.get("title"),
                "pr_url": body.get("pr") or body.get("pr_url"),
                "budget_lift": bool(body.get("budget_lift")),
            },
            root=root,
        )
        return 200, {"ok": True, "output": f"updated {tid}"}
    except Exception as ex:
        return 400, {"error": str(ex)}


def task_add(root, body):
    proj, title = body.get("project"), body.get("title")
    if not proj or not title:
        return 400, {"error": "project and title are required"}
    import mcp_server as MCP
    try:
        res = MCP.call_tool(
            "dais_task_add",
            {
                "project": proj,
                "title": title,
                "priority": body.get("priority") or "medium",
                "notes": body.get("notes") or "",
                "depends_on": body.get("depends_on") or "",
            },
            root=root,
        )
        return 200, res
    except Exception as ex:
        return 400, {"error": str(ex)}


def metrics_set(root, body):
    proj, items = body.get("project"), body.get("metrics")
    if not proj or not isinstance(items, list):
        return 400, {"error": "project and metrics list are required"}
    import mcp_server as MCP
    try:
        res = MCP.call_tool(
            "dais_metrics_set",
            {"project": proj, "metrics": items, "merge": body.get("merge", True)},
            root=root,
        )
        return 200, res
    except Exception as ex:
        return 400, {"error": str(ex)}


def _milestone_write(write, *args):
    try:
        return write(*args)
    except Exception as ex:
        if isinstance(ex, sqlite3.OperationalError) and "no such table" in str(ex):
            return 409, {"error": "milestones need a schema upgrade — run 'dais migrate' first"}
        return 400, {"error": str(ex)}


def milestone_add(root, body):
    return _milestone_write(MS.add_milestone, _conn(root), root, body)


def milestone_delete(root, body):
    return _milestone_write(MS.delete_milestone, _conn(root), body.get("id"))


def milestone_ack(root, body):
    return _milestone_write(MS.ack_milestone, _conn(root), body)


_LOOP_LOCK = threading.Lock()
_LOOP_CTRL = {}  # root -> {"stop": Event, "thread": Thread, "interval": int}


def _pid_file(root):
    return os.path.join(root, "projects", ".watch.pid")


def start_loop_thread(root, interval=30):
    """Start (or keep running) the 0-token background auto-dispatcher thread for `root`."""
    with _LOOP_LOCK:
        cur = _LOOP_CTRL.get(root)
        if cur and cur["thread"].is_alive() and not cur["stop"].is_set():
            return cur["stop"]
        stop_ev = threading.Event()
        iv = max(5, int(interval or 30))

        def _run():
            pf = _pid_file(root)
            os.makedirs(os.path.dirname(pf), exist_ok=True)
            try:
                with open(pf, "w", encoding="utf-8") as fh:
                    fh.write(f"{os.getpid()} {iv} {SC.max_parallel(root)}\n")
            except OSError:
                pass
            try:
                while not stop_ev.is_set():
                    try:
                        SC.dispatch_tick(root)
                    except Exception:
                        pass
                    stop_ev.wait(iv)
            finally:
                try:
                    os.remove(pf)
                except OSError:
                    pass

        t = threading.Thread(target=_run, daemon=True)
        _LOOP_CTRL[root] = {"stop": stop_ev, "thread": t, "interval": iv}
        t.start()
        return stop_ev


def stop_loop_thread(root, wait=False):
    with _LOOP_LOCK:
        cur = _LOOP_CTRL.pop(root, None)
    if cur:
        cur["stop"].set()
        if wait and cur["thread"].is_alive() and cur["thread"] is not threading.current_thread():
            cur["thread"].join(timeout=5.0)
    try:
        os.remove(_pid_file(root))
    except OSError:
        pass


def task_chat(root, body):
    tid = body.get("task")
    if not tid:
        return 400, {"error": "task is required"}
    try:
        res = SC.launch_task_chat(root, tid)
        return 200, res
    except Exception as ex:
        return 400, {"error": str(ex)}


def loop(root, body):
    action = body.get("action")
    if action not in ("pause", "resume", "tick"):
        return 400, {"error": "action must be pause, resume, or tick"}
    import mcp_server as MCP
    try:
        if action == "pause":
            stop_loop_thread(root)
            res = MCP.call_tool("dais_loop", {"action": "pause", "project": body.get("project")}, root=root)
        elif action == "resume":
            res = MCP.call_tool("dais_loop", {"action": "resume", "project": body.get("project")}, root=root)
            start_loop_thread(root, interval=int(body.get("interval") or 30))
            if isinstance(res, dict):
                res["auto_loop"] = True
        else:
            res = MCP.call_tool("dais_loop", {"action": "tick", "project": body.get("project")}, root=root)
        return 200, {"ok": True, "output": json.dumps(res) if isinstance(res, dict) else str(res), "result": res}
    except Exception as ex:
        return 400, {"error": str(ex)}


# --------------------------------------------------------------------------- #
# HTTP server (static 3D HQ + REST + SSE)
# --------------------------------------------------------------------------- #
_FALLBACK_HTML = """<!doctype html>
<html><head><meta charset="utf-8"><title>Dais HQ</title></head>
<body style="font-family:system-ui;background:#0b0f17;color:#e5e7eb;padding:3rem">
<h1>Dais HQ frontend not built yet</h1>
<p>Run <code>cd web && npm install && npm run build</code> and reload.</p>
</body></html>
"""


def _read_static(rel_path):
    dist_real = os.path.realpath(WEB_DIST)
    if not os.path.isdir(dist_real):
        return None, None
    rel = rel_path.lstrip("/") or "index.html"
    cand = os.path.realpath(os.path.join(dist_real, rel))
    if not (cand == dist_real or cand.startswith(dist_real + os.sep)):
        return None, None
    if not os.path.isfile(cand):
        return None, None
    ctype, _ = mimetypes.guess_type(cand)
    if cand.endswith(".js") or cand.endswith(".mjs"):
        ctype = "application/javascript; charset=utf-8"
    elif cand.endswith(".css"):
        ctype = "text/css; charset=utf-8"
    elif cand.endswith(".html"):
        ctype = "text/html; charset=utf-8"
    elif cand.endswith(".svg"):
        ctype = "image/svg+xml"
    else:
        ctype = ctype or "application/octet-stream"
    with open(cand, "rb") as fh:
        return fh.read(), ctype


_LOOPBACK_HOST_RE = re.compile(r"(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?\Z", re.I)


def _request_refusal(method, headers):
    """(status, message) when a request's headers show it can't come from the HQ itself or from a
    local client, else None."""
    host = (headers.get("Host") or "").strip()
    if not _LOOPBACK_HOST_RE.match(host):
        return 403, "host not allowed: open Dais HQ on 127.0.0.1 or localhost"
    if method != "POST":
        return None
    origin = headers.get("Origin")            # browsers always send it on a POST; curl does not
    if origin is not None and origin.strip().lower() not in (f"http://{host.lower()}", f"https://{host.lower()}"):
        return 403, "cross-origin request refused"
    if (headers.get("Content-Type") or "").split(";", 1)[0].strip().lower() != "application/json":
        return 415, "Content-Type must be application/json"
    return None


def make_server(root, host, port, token=None):
    class Handler(BaseHTTPRequestHandler):
        server_version = "dais-hq"

        def log_message(self, fmt, *args):
            pass

        def _send(self, code, body, ctype="application/json; charset=utf-8", cache="no-store"):
            if isinstance(body, bytes):
                data = body
            elif ctype.startswith("application/json"):
                data = B.strict_json(body).encode("utf-8")
            else:
                data = str(body).encode("utf-8")
            try:
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", cache)
                self.end_headers()
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                return

        def _route(self):
            u = urlsplit(self.path)
            parts = [unquote(x) for x in u.path.split("/") if x]
            if token:
                if not parts or parts[0] != token:
                    return None, None, {}
                parts = parts[1:]
            return "/" + "/".join(parts), parts, parse_qs(u.query)

        def _refused(self, method):
            bad = _request_refusal(method, self.headers)
            if bad:
                self.close_connection = True         # the unread body must not become the next request
                self._send(bad[0], {"error": bad[1]})
            return bool(bad)

        def do_GET(self):
            if self._refused("GET"):
                return None
            path, parts, qs = self._route()
            if path is None:
                return self._send(404, {"error": "not found"})
            try:
                if path == "/api/snapshot":
                    return self._send(200, snapshot_json(root))
                if path == "/api/events":
                    return self._sse()
                if len(parts) == 3 and parts[0] == "api" and parts[1] == "edges":
                    e = edges_json(root, parts[2])
                    return self._send(200, e) if e else self._send(404, {"error": "no task"})
                if len(parts) == 3 and parts[0] == "api" and parts[1] == "brief":
                    return self._send(200, brief.render(_conn(root), root, parts[2]), "text/plain; charset=utf-8")
                if len(parts) == 3 and parts[0] == "api" and parts[1] == "machine":
                    m = machine_json(root, parts[2])
                    return self._send(200, m) if m else self._send(404, {"error": "no project"})
                if len(parts) == 3 and parts[0] == "api" and parts[1] == "run" and parts[2].isdigit():
                    rd = run_detail_json(root, int(parts[2]))
                    return self._send(200, rd) if rd else self._send(404, {"error": "no run"})
                if path == "/api/feed":
                    lim = qs.get("limit", ["50"])[0]
                    return self._send(200, feed_json(
                        root,
                        limit=int(lim) if lim.isdigit() else 50,
                        company=qs.get("company", [None])[0],
                        project=qs.get("project", [None])[0],
                    ))
                if path == "/api/settings":
                    return self._send(200, settings_json(root))
                if path == "/api/goals":
                    import goal as GL
                    conn = _conn(root)
                    out = {}
                    for c in GL.discover_companies(root):
                        if not c["has_goal"]:
                            continue
                        try:
                            out[c["slug"]] = GL.diagnose(conn, root, c["slug"])
                        except Exception as ex:
                            out[c["slug"]] = {"company": c["name"], "slug": c["slug"], "error": str(ex)}
                    return self._send(200, {"goals": out})
                if len(parts) == 3 and parts[0] == "api" and parts[1] == "goal":
                    import goal as GL
                    try:
                        return self._send(200, GL.diagnose(_conn(root), root, parts[2]))
                    except ValueError as ex:
                        return self._send(404, {"error": str(ex)})
                if path == "/api/shipped":
                    return self._send(200, B.shipped_history(_conn(root), root, limit=qs.get("limit", ["500"])[0]))
                if path == "/api/milestones":
                    return self._send(200, MS.evaluate_milestones(_conn(root), root))
                if path == "/api/series":
                    dd = qs.get("days", ["14"])[0]
                    return self._send(200, series_json(root, int(dd) if dd.isdigit() else 14))
                if path == "/api/usage":
                    dd = qs.get("days", ["14"])[0]
                    return self._send(200, T3U.read_usage(root=root, days=int(dd) if dd.isdigit() else 14))
                if path == "/api/cost":
                    since = qs.get("since", [""])[0].rstrip("d")
                    return self._send(
                        200,
                        costmod.report(
                            _conn(root),
                            by=qs.get("by", ["project"])[0],
                            since_days=int(since) if since.isdigit() else None,
                        ),
                        "text/plain; charset=utf-8",
                    )
                if path == "/api/retro":
                    since = qs.get("since", ["30"])[0].rstrip("d")
                    return self._send(
                        200,
                        retromod.report(_conn(root), since_days=int(since) if since.isdigit() else 30),
                        "text/plain; charset=utf-8",
                    )

                # Static 3D HQ assets from web/dist/
                data, ctype = _read_static(path)
                if data is not None:
                    cache = "public, max-age=31536000, immutable" if path.startswith("/assets/") else "no-store"
                    return self._send(200, data, ctype, cache=cache)
                if path == "/":
                    return self._send(200, _FALLBACK_HTML, "text/html; charset=utf-8")
            except Exception as ex:
                return self._send(500, {"error": str(ex)})
            return self._send(404, {"error": "not found"})

        def do_POST(self):
            if self._refused("POST"):
                return None
            path, _parts, _qs = self._route()
            if path is None:
                return self._send(404, {"error": "not found"})
            try:
                n = int(self.headers.get("Content-Length") or 0)
                if n < 0:
                    raise ValueError("bad Content-Length")
                body = json.loads(self.rfile.read(n).decode("utf-8") or "{}")
                if not isinstance(body, dict):
                    raise ValueError("expected a JSON object")
            except ValueError as ex:
                return self._send(400, {"error": f"bad JSON: {ex}"})
            routes = {
                "/api/fire": fire,
                "/api/task": task_set,
                "/api/task/add": task_add,
                "/api/task/chat": task_chat,
                "/api/metrics": metrics_set,
                "/api/loop": loop,
                "/api/milestones": milestone_add,
                "/api/milestones/delete": milestone_delete,
                "/api/milestones/ack": milestone_ack,
            }
            fn = routes.get(path)
            if not fn:
                return self._send(404, {"error": "not found"})
            code, out = fn(root, body)
            return self._send(code, out)

        def _sse(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            try:
                while True:
                    frame = "data: " + B.strict_json(snapshot_json(root)) + "\n\n"
                    self.wfile.write(frame.encode("utf-8"))
                    self.wfile.flush()
                    time.sleep(SSE_INTERVAL)
            except (BrokenPipeError, ConnectionResetError, OSError):
                return

    srv = ThreadingHTTPServer((host, port), Handler)
    srv.daemon_threads = True
    return srv


def _start_dispatcher_thread(root, interval=30):
    stop_ev = threading.Event()

    def _run():
        while not stop_ev.is_set():
            try:
                SC.dispatch_tick(root)
            except Exception:
                pass
            stop_ev.wait(interval)

    t = threading.Thread(target=_run, daemon=True)
    t.start()
    return stop_ev


def _load_or_create_token(rotate=False):
    """Return a persistent per-user URL token stored in ~/.dais/web-token (chmod 600)."""
    path = os.environ.get("DAIS_WEB_TOKEN_FILE") or os.path.join(os.path.expanduser("~"), ".dais", "web-token")
    if not rotate and os.path.isfile(path):
        try:
            tok = open(path, encoding="utf-8").read().strip()
            if tok and "/" not in tok and not any(c.isspace() for c in tok):
                return tok
        except OSError:
            pass
    tok = secrets.token_urlsafe(12)
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(tok + "\n")
        os.chmod(path, 0o600)
    except OSError:
        pass
    return tok


def main(argv):
    import argparse
    ap = argparse.ArgumentParser(prog="dais web")
    ap.add_argument("port", nargs="?", type=int, default=8791)
    ap.add_argument("--no-token", action="store_true", help="Serve at / without a URL token (localhost only)")
    ap.add_argument("--rotate-token", action="store_true", help="Generate and persist a fresh URL token")
    ap.add_argument("--dispatch", action="store_true", help="Also run the 0-token T3 webhook dispatcher loop")
    ap.add_argument("--interval", type=int, default=30, help="Dispatcher poll interval in seconds")
    args = ap.parse_args(argv)

    root = os.environ.get("DAIS_HOME") or ROOT
    token = None if args.no_token else _load_or_create_token(rotate=args.rotate_token)
    srv = make_server(root, "127.0.0.1", args.port, token)
    url = f"http://127.0.0.1:{srv.server_address[1]}/" + (f"{token}/" if token else "")
    stop_ev = start_loop_thread(root, args.interval) if args.dispatch else None

    print(f"dais hq — {root}", flush=True)
    print(f"  open:  {url}", flush=True)
    if args.dispatch:
        print(f"  loop:  0-token scheduler active every {args.interval}s", flush=True)
    print("  Ctrl-C to stop", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop_loop_thread(root)
        if stop_ev:
            stop_ev.set()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
