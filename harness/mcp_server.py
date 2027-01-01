#!/usr/bin/env python3
"""mcp_server.py — Dais MCP server (pure stdlib JSON-RPC 2.0 over stdio) for T3 Code.

Register in T3 Code via `t3_mcp_server_update` with:
  command: "<DAIS_ROOT>/dais", args: ["mcp"]

Gives every T3 thread and delegated subagent typed tools to inspect the company board,
review founder-gate briefs, fire guard-enforced machine transitions, pull dispatch plans,
stream live agent activity to the 3D HQ, and record run telemetry.
"""
import dataclasses
import datetime as _dt
import json
import math
import os
import re
import sqlite3
import sys
import urllib.parse

HARNESS = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HARNESS)
if HARNESS not in sys.path:
    sys.path.insert(0, HARNESS)

import board as B
import brief as BR
import cost as CM
import dashboard as D
import machine as MC
import retro as RM
import router
import scheduler as SC

PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {"name": "dais", "version": "0.5.0-t3"}


def _home():
    return os.environ.get("DAIS_HOME") or ROOT


def _conn(root=None):
    return MC.open_db(os.path.join(root or _home(), "dais.db"))


def _utc_now_ms():
    return _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]


def _normalize_utc(ts=None):
    """Normalize an optional ISO-8601 or SQLite timestamp string to UTC 'YYYY-MM-DD HH:MM:SS'
    (preserving milliseconds when omitted so rapid live updates never collide on UNIQUE)."""
    if ts is None or str(ts).strip() == "":
        return _utc_now_ms()
    s = str(ts).strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = _dt.datetime.fromisoformat(s)
        if dt.tzinfo is not None:
            dt = dt.astimezone(_dt.timezone.utc).replace(tzinfo=None)
        return dt.strftime("%Y-%m-%d %H:%M:%S")
    except ValueError:
        pass
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return _dt.datetime.strptime(s, fmt).strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            continue
    raise ValueError(f"invalid observed_at timestamp: {ts!r}")


def _parse_numeric(val):
    """Strict numeric parser for metric_samples: accepts int/float (never bool, never strings)."""
    if val is None:
        return None
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValueError(f"metric numeric must be a number or null (got {val!r})")
    f = float(val)
    if not math.isfinite(f):
        raise ValueError(f"metric numeric must be finite (got {val!r})")
    return f


def _parse_sample_n(val):
    if val is None:
        return None
    if isinstance(val, bool) or not isinstance(val, int) or val < 0:
        raise ValueError(f"metric n must be a non-negative integer or null (got {val!r})")
    return val


# Tools where an empty `project` means "all projects"; everywhere else it names one.
_PROJECT_OPTIONAL = ("dais_dispatch_plan", "dais_loop")
RUN_END_STATUSES = ("succeeded", "failed", "capped", "interrupted")


def _parse_usage(name, val, whole=True):
    """A finite number >= 0 for the run ledger, or None when omitted; `whole` makes it an int
    (1234.0 counts as 1234). Python's JSON parser accepts Infinity and NaN, and one of them in the
    ledger makes every later snapshot invalid JSON for the browser."""
    if val is None:
        return None
    if isinstance(val, bool) or not isinstance(val, (int, float)) or not math.isfinite(val) or val < 0:
        raise ValueError(f"{name} must be a finite number >= 0 (got {val!r})")
    if not whole:
        return float(val)
    if val != int(val):
        raise ValueError(f"{name} must be a whole number (got {val!r})")
    return int(val)


def _log_run_event(conn, run_id, kind, message):
    """Append a timestamped step to run_events (no-op on pre-0017 DBs)."""
    if not run_id or not message:
        return
    try:
        conn.execute(
            "INSERT INTO run_events(run_id, kind, message) VALUES(?,?,?)",
            (int(run_id), str(kind), str(message)),
        )
    except Exception:
        pass


# --------------------------------------------------------------------------- #
# tool definitions
# --------------------------------------------------------------------------- #
TOOLS = [
    {
        "name": "dais_inbox",
        "description": "Founder Inbox across all Dais projects: tasks waiting in NEEDS YOU (gates/escalations), over-budget holds, and currently running agents.",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "dais_status",
        "description": "Full workspace board snapshot (projects, tasks by band, live running agents, budget, cooling providers, recent runs).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "format": {"type": "string", "enum": ["json", "text"], "default": "json"},
            },
        },
    },
    {
        "name": "dais_tasks",
        "description": "List tasks in a Dais project, optionally filtered by status or assignee.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project": {"type": "string"},
                "status": {"type": "string"},
                "assignee": {"type": "string"},
            },
            "required": ["project"],
        },
    },
    {
        "name": "dais_task_show",
        "description": "Show a task's full record: fields, composition links, verdicts, check results, and full notes log.",
        "inputSchema": {
            "type": "object",
            "properties": {"task_id": {"type": "string"}},
            "required": ["task_id"],
        },
    },
    {
        "name": "dais_task_add",
        "description": "Add a new task to a Dais project (enters at the machine's entry state).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project": {"type": "string"},
                "title": {"type": "string"},
                "priority": {"type": "string", "enum": ["critical", "high", "medium", "low"], "default": "medium"},
                "status": {"type": "string"},
                "assignee": {"type": "string"},
                "notes": {"type": "string"},
                "depends_on": {"type": "string"},
                "touches_migrations": {"type": "boolean"},
                "meta": {"type": "object", "description": "Optional structured JSON metadata (frozen once the task leaves an initial state)."},
            },
            "required": ["project", "title"],
        },
    },
    {
        "name": "dais_task_set",
        "description": "Update task metadata (notes append with attribution, pr_url, priority, title, touches_migrations, budget_lift). State changes MUST use dais_fire.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task_id": {"type": "string"},
                "actor": {"type": "string", "default": "founder"},
                "notes": {"type": "string"},
                "priority": {"type": "string", "enum": ["critical", "high", "medium", "low"]},
                "pr_url": {"type": "string"},
                "title": {"type": "string"},
                "assignee": {"type": "string"},
                "touches_migrations": {"type": "boolean"},
                "budget_lift": {"type": "boolean"},
                "meta": {"type": "object", "description": "Structured JSON metadata patch (merged via json_patch; allowed only while the task is in an initial state)."},
            },
            "required": ["task_id"],
        },
    },
    {
        "name": "dais_edges",
        "description": "List fireable state-machine edges from a task's current state, including required guards and prompts.",
        "inputSchema": {
            "type": "object",
            "properties": {"task_id": {"type": "string"}},
            "required": ["task_id"],
        },
    },
    {
        "name": "dais_brief",
        "description": "Render the founder decision packet for a task or release gate (encompassed PRs, QA verdicts, checks, migration flag, spend, bounce history, fireable edges).",
        "inputSchema": {
            "type": "object",
            "properties": {"task_id": {"type": "string"}},
            "required": ["task_id"],
        },
    },
    {
        "name": "dais_fire",
        "description": "Fire a state-machine transition on a task. Enforces every machine guard identically to the CLI (confirm, typed_confirm, attest, verify, note). Always pass your explicit actor role; only supply typed_confirm / attest when the human explicitly confirmed or attested.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task_id": {"type": "string"},
                "verb": {"type": "string"},
                "actor": {"type": "string", "description": "Actor firing the edge (e.g. 'founder', 'engineer', 'qa', 'lead'). Required."},
                "confirm": {"type": "boolean"},
                "typed": {"type": "string", "description": "Must match task_id for typed_confirm guards (human confirmation only)."},
                "attest": {"type": "array", "items": {"type": "string"}, "description": "Attested fact names (human attestation only)."},
                "verify": {"type": "array", "items": {"type": "string"}},
                "notes": {"type": "string"},
                "verdict": {"type": "object", "description": "Structured review verdict JSON, e.g. {verdict, summary, checks, risks}."},
                "force_overlap": {"type": "boolean", "description": "Founder-only override to allow approving a bet targeting a metric already locked by another active/measuring bet."},
                "run_id": {"type": "integer"},
            },
            "required": ["task_id", "verb", "actor"],
        },
    },
    {
        "name": "dais_dispatch_plan",
        "description": "Run board maintenance and compute ready work assignments with full T3 modelSelection (providerInstanceId, model, options), workspaceStrategy, and assembled prompts so T3 can launch them on any configured provider.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project": {"type": "string"},
                "include_prompts": {"type": "boolean", "default": True},
                "maintain": {"type": "boolean", "default": True},
            },
        },
    },
    {
        "name": "dais_run_start",
        "description": "Register a live T3 agent run on the Dais board so the 3D HQ lights up the character at their desk and links directly to their T3 thread. Returns run_id.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project": {"type": "string"},
                "role": {"type": "string"},
                "task_id": {"type": "string"},
                "provider": {"type": "string"},
                "model": {"type": "string"},
                "thread_id": {"type": "string"},
                "thread_link": {"type": "string"},
                "activity": {"type": "string"},
            },
            "required": ["project", "role"],
        },
    },
    {
        "name": "dais_activity",
        "description": "Update an active run's live activity text + heartbeat (streamed live to the 3D HQ character pill).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "run_id": {"type": "integer"},
                "activity": {"type": "string"},
                "task_id": {"type": "string"},
                "thread_id": {"type": "string"},
                "thread_link": {"type": "string"},
            },
            "required": ["run_id", "activity"],
        },
    },
    {
        "name": "dais_run_end",
        "description": "Complete an active Dais run and record usage telemetry into the cost ledger.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "run_id": {"type": "integer"},
                "status": {"type": "string", "enum": list(RUN_END_STATUSES), "default": "succeeded"},
                "summary": {"type": "string"},
                "input_tokens": {"type": "integer"},
                "output_tokens": {"type": "integer"},
                "cost_usd": {"type": "number"},
                "turns": {"type": "integer"},
            },
            "required": ["run_id"],
        },
    },
    {
        "name": "dais_learn",
        "description": "Record a durable learning for a project (queued in LEARNINGS.pending when actor != founder, or written directly to CONTEXT.md when founder).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project": {"type": "string"},
                "note": {"type": "string"},
                "actor": {"type": "string", "default": "agent"},
            },
            "required": ["project", "note"],
        },
    },
    {
        "name": "dais_cost",
        "description": "Token and cost ledger report grouped by project, role, or task.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "by": {"type": "string", "enum": ["project", "role", "task"], "default": "project"},
                "since_days": {"type": "integer", "default": 7},
            },
        },
    },
    {
        "name": "dais_retro",
        "description": "Process analytics: gate decisions, median founder wait time, QA pass/fail rates, bounce counts, and yolo candidates.",
        "inputSchema": {
            "type": "object",
            "properties": {"since_days": {"type": "integer", "default": 30}},
        },
    },
    {
        "name": "dais_metrics_set",
        "description": "Record or update live business/product KPIs for a project (stored in projects/<project>/metrics.json, dual-written to metric_samples when explicit numeric is given, and surfaced on 3D Dais HQ).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project": {"type": "string"},
                "metrics": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "key": {"type": "string"},
                            "label": {"type": "string"},
                            "value": {"type": "string"},
                            "numeric": {"type": ["number", "null"], "description": "Explicit numeric value recorded in metric_samples (required for goal scoring; display strings are never parsed)."},
                            "n": {"type": ["integer", "null"], "description": "Optional sample size / denominator for ratio or conversion metrics."},
                            "unit": {"type": "string", "description": "Optional unit (e.g. count, usd, pct, rating)."},
                            "observed_at": {"type": "string", "description": "Optional UTC observation timestamp (ISO-8601 or 'YYYY-MM-DD HH:MM:SS'); defaults to now."},
                            "delta": {"type": "string"},
                            "trend": {"type": "string", "enum": ["up", "down", "flat"]},
                            "headline": {"type": "boolean"},
                        },
                        "required": ["key", "label", "value"],
                    },
                },
                "merge": {"type": "boolean", "default": True, "description": "Merge by key into existing metrics (default true) or replace all."},
                "source": {"type": "string", "default": "metrics_set", "description": "Optional telemetry source label recorded in metric_samples."},
            },
            "required": ["project", "metrics"],
        },
    },
    {
        "name": "dais_goal_status",
        "description": "Read-only company goal scorecard and deterministic bottleneck diagnosis (stage progress, unmeasured telemetry gaps, waiting founder gates, constraints, active bets).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "company": {"type": "string", "description": "Optional company name or slug; omits to return all companies with a goal.json."},
            },
        },
    },
    {
        "name": "dais_goal_score",
        "description": "Read-only equal-window scoring for a GM bet task (baseline vs measurement window delta from metric_samples, sample size check, confound overlap, scale_if/kill_if evaluation).",
        "inputSchema": {
            "type": "object",
            "properties": {"task_id": {"type": "string"}},
            "required": ["task_id"],
        },
    },
    {
        "name": "dais_loop",
        "description": "Control the Dais automation loop: pause, resume, tick (dispatch via T3 webhook), or check T3 webhook status.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["pause", "resume", "tick", "status"]},
                "project": {"type": "string"},
            },
            "required": ["action"],
        },
    },
]


# --------------------------------------------------------------------------- #
# tool execution
# --------------------------------------------------------------------------- #
def call_tool(name, args, root=None):
    root = root or _home()
    args = args or {}
    # The one gate for every project-taking tool, before the name reaches a path.
    if args.get("project") or ("project" in args and name not in _PROJECT_OPTIONAL):
        MC.require_project(root, args["project"])
    conn = _conn(root)

    if name == "dais_inbox":
        snap = B.load_snapshot(conn, root=root)
        needs_you = []
        for p in snap.projects:
            bands = MC.bands(p.machine) if p.machine else {}
            for st in bands.get("NEEDS YOU", []):
                for t in p.tasks_by_status.get(st, []):
                    needs_you.append({
                        "project": p.name,
                        "id": t.id,
                        "status": t.status,
                        "priority": t.priority,
                        "title": t.title,
                        "age": D.fmt_age(B.entered_at(t), snap.ts),
                        "pr_url": t.pr_url,
                    })
        running = [
            {"project": p.name, **lr}
            for p in snap.projects
            for lr in p.live_runs
        ]
        over = [{"project": pn, "task_id": t.id, "title": t.title, **(t.over_budget or {})}
                for pn, t in D.over_budget_tasks_in(snap)]
        return {
            "workspace": snap.workspace,
            "needs_you_count": len(needs_you),
            "needs_you": needs_you,
            "running": running,
            "over_budget": over,
            "budget": snap.budget,
            "cooling": snap.cooling,
            "t3_connected": bool(SC.load_t3_config(root).get("webhook_url")),
        }

    if name == "dais_status":
        snap = B.load_snapshot(conn, root=root)
        if args.get("format") == "text":
            return D.render_plain(snap, color=False)
        import web as W
        return W.snapshot_json(root)

    if name == "dais_tasks":
        proj = args["project"]
        q = "SELECT id, title, status, priority, assignee, pr_url, blocked_on, updated_at FROM tasks WHERE project=?"
        params = [proj]
        if args.get("status"):
            q += " AND status=?"
            params.append(args["status"])
        if args.get("assignee"):
            q += " AND assignee=?"
            params.append(args["assignee"])
        q += " ORDER BY updated_at DESC"
        return [dict(r) for r in conn.execute(q, params).fetchall()]

    if name == "dais_task_show":
        text = SC.format_task_record(conn, args["task_id"])
        if not text:
            raise ValueError(f"no task: {args['task_id']}")
        return text

    if name == "dais_task_add":
        proj = args["project"]
        mp = router._machine_for(root, proj)
        m = MC.load(mp)
        tm = args.get("touches_migrations")
        tm_val = None if tm is None else (1 if tm else 0)
        tid = MC.create_task(
            conn, m, proj, args["title"],
            state=args.get("status") or None,
            priority=args.get("priority", "medium"),
            assignee=args.get("assignee") or None,
            notes=args.get("notes") or None,
            blocked_on=args.get("depends_on") or None,
            touches_migrations=tm_val,
            meta=args.get("meta") if "meta" in args else None,
        )
        st = conn.execute("SELECT status FROM tasks WHERE id=?", (tid,)).fetchone()[0]
        return {"ok": True, "id": tid, "project": proj, "status": st}

    if name == "dais_task_set":
        tid = args["task_id"]
        row = conn.execute("SELECT id, project FROM tasks WHERE id=?", (tid,)).fetchone()
        if not row:
            raise ValueError(f"no task: {tid}")
        sets, params = [], []
        if "priority" in args and args["priority"]:
            if args["priority"] not in MC.PRIORITY_ORDER:
                raise ValueError(f"invalid priority: {args['priority']}")
            sets.append("priority=?"); params.append(args["priority"])
        if "pr_url" in args and args["pr_url"] is not None:
            sets.append("pr_url=?"); params.append(args["pr_url"])
        if "title" in args and args["title"]:
            sets.append("title=?"); params.append(args["title"])
        if "assignee" in args and args["assignee"] is not None:
            sets.append("assignee=?"); params.append(args["assignee"])
        if "touches_migrations" in args and args["touches_migrations"] is not None:
            sets.append("touches_migrations=?"); params.append(1 if args["touches_migrations"] else 0)
        if args.get("budget_lift"):
            sets.append("budget_lifted_at=datetime('now')")
        if args.get("notes"):
            actor = args.get("actor") or "founder"
            entry = f"[{actor} {B.utc_now()[:16]}] {args['notes']}"
            sets.append("notes=CASE WHEN notes IS NULL OR notes='' THEN ? ELSE notes || char(10) || char(10) || ? END")
            params.extend([entry, entry])
        has_meta = "meta" in args and args["meta"] is not None
        if not sets and not has_meta:
            raise ValueError("nothing to set")
        try:
            conn.execute("SAVEPOINT dais_task_set")
            if has_meta:
                m = MC.load(MC.machine_for(root, row["project"]))
                MC.set_meta(conn, m, tid, args["meta"], commit=False)
            if sets:
                sets.append("updated_at=datetime('now')")
                params.append(tid)
                conn.execute(f"UPDATE tasks SET {', '.join(sets)} WHERE id=?", params)
            conn.execute("RELEASE SAVEPOINT dais_task_set")
            conn.commit()
        except BaseException:
            conn.execute("ROLLBACK TO SAVEPOINT dais_task_set")
            conn.execute("RELEASE SAVEPOINT dais_task_set")
            raise
        return {"ok": True, "task_id": tid}

    if name == "dais_edges":
        import web as W
        res = W.edges_json(root, args["task_id"])
        if not res:
            raise ValueError(f"no task: {args['task_id']}")
        return res

    if name == "dais_brief":
        return BR.render(conn, root, args["task_id"])

    if name == "dais_fire":
        tid = args["task_id"]
        verb = args["verb"]
        actor = str(args.get("actor") or "").strip()
        if not actor:
            raise ValueError("dais_fire requires an explicit 'actor' (e.g. 'founder', 'engineer', 'qa')")
        if actor == "system":
            raise ValueError("dais_fire refuses actor='system' — system edges are fired only by the scheduler")
        task = MC.task_row(conn, tid)
        if not task:
            raise ValueError(f"no task: {tid}")
        mp = router._machine_for(root, task["project"])
        m = MC.load(mp)
        raw_attest = args.get("attest") or []
        raw_verify = args.get("verify") or args.get("verifiers") or []
        ctx = {
            "confirm": bool(args.get("confirm")),
            "typed": str(args.get("typed") or ""),
            "attest": ({str(k): bool(v) for k, v in raw_attest.items()} if isinstance(raw_attest, dict)
                       else {str(f): True for f in raw_attest}),
            "verifiers": ({str(k): bool(v) for k, v in raw_verify.items()} if isinstance(raw_verify, dict)
                          else {str(c): True for c in raw_verify}),
            "notes": str(args.get("notes") or ""),
            "force_overlap": bool(args.get("force_overlap")) and actor == "founder",
        }
        if args.get("verdict") is not None:
            ctx["verdict"] = json.dumps(args["verdict"]) if isinstance(args["verdict"], dict) else str(args["verdict"])
        eff_rid = args.get("run_id")
        if eff_rid is None and actor not in ("founder", "system"):
            try:
                row = conn.execute(
                    "SELECT id FROM runs WHERE status='running' AND agent=? AND (task_id=? OR project=?) "
                    "ORDER BY CASE WHEN task_id=? THEN 0 ELSE 1 END, id DESC LIMIT 1",
                    (actor, tid, task["project"], tid),
                ).fetchone()
                if row:
                    eff_rid = row["id"]
            except sqlite3.Error:
                pass
        prev_rid = os.environ.get("DAIS_RUN_ID")
        if eff_rid is not None:
            os.environ["DAIS_RUN_ID"] = str(eff_rid)
        try:
            res = MC.fire(conn, m, tid, verb, actor, ctx=ctx, home=root)
            if eff_rid is not None:
                _log_run_event(conn, eff_rid, "fire", f"{tid}: {res['from']} --{verb}--> {res['to']}")
                conn.commit()
        finally:
            if eff_rid is not None:
                if prev_rid is None:
                    os.environ.pop("DAIS_RUN_ID", None)
                else:
                    os.environ["DAIS_RUN_ID"] = prev_rid
        return {"ok": True, "result": res}

    if name == "dais_dispatch_plan":
        maint = SC.maintain(root, project=args.get("project"), conn=conn) if args.get("maintain", True) else {}
        plan = SC.plan_dispatch(
            root,
            project=args.get("project"),
            include_prompts=args.get("include_prompts", True),
            conn=conn,
        )
        return {"maintenance": maint, **plan}

    if name == "dais_run_start":
        pj, role = args["project"], args["role"]
        if not isinstance(role, str) or not role.strip() or re.search(r"[/\\\0]", role):
            raise ValueError(f"invalid role: {role!r}")      # it names files under the project dir
        setup = router.agent_setup(root, pj, role)
        tid = args.get("task_id") or None
        prov = args.get("provider") or setup["provider"]
        mdl = args.get("model") or setup["model"]
        act = args.get("activity") or (f"Working on {tid}" if tid else f"Running {role}")
        dfp = "\n".join(router.dispatch_set(root, pj, role, conn=conn))
        if not tid:
            try:
                has_wk, wk = router.role_wake_key(root, pj, MC.load(MC.machine_for(root, pj)), role)
                if has_wk and wk:
                    dfp = "wake:" + wk
            except Exception:
                pass
        r_cols = {r["name"] for r in conn.execute("PRAGMA table_info(runs)")}
        if "thread_id" in r_cols:
            cur = conn.execute(
                "INSERT INTO runs(project, agent, task_id, status, model, provider, dispatch_fp, thread_id, thread_link, activity, heartbeat_at) "
                "VALUES(?,?,?,'running',?,?,?,?,?,?,datetime('now'))",
                (pj, role, tid, mdl, prov, dfp, args.get("thread_id"), args.get("thread_link"), act),
            )
        else:
            cur = conn.execute(
                "INSERT INTO runs(project, agent, task_id, status, model, provider) VALUES(?,?,?,'running',?,?)",
                (pj, role, tid, mdl, prov),
            )
        _log_run_event(conn, cur.lastrowid, "start", act)
        conn.commit()
        return {"ok": True, "run_id": cur.lastrowid, "project": pj, "role": role, "task_id": tid}

    if name == "dais_activity":
        rid = int(args["run_id"])
        r_cols = {r["name"] for r in conn.execute("PRAGMA table_info(runs)")}
        sets, params = [], []
        if "activity" in r_cols:
            sets.append("activity=?"); params.append(args["activity"])
        if "heartbeat_at" in r_cols:
            sets.append("heartbeat_at=datetime('now')")
        if args.get("task_id"):
            sets.append("task_id=?"); params.append(args["task_id"])
        if "thread_id" in r_cols and args.get("thread_id"):
            sets.append("thread_id=?"); params.append(args["thread_id"])
        if "thread_link" in r_cols and args.get("thread_link"):
            sets.append("thread_link=?"); params.append(args["thread_link"])
        if sets:
            params.append(rid)
            conn.execute(f"UPDATE runs SET {', '.join(sets)} WHERE id=?", params)
        _log_run_event(conn, rid, "activity", args["activity"])
        conn.commit()
        return {"ok": True, "run_id": rid}

    if name == "dais_run_end":
        rid = int(args["run_id"])
        status = args.get("status") or "succeeded"
        if status not in RUN_END_STATUSES:
            raise ValueError(f"invalid status {status!r} (one of: {', '.join(RUN_END_STATUSES)})")
        cost = _parse_usage("cost_usd", args.get("cost_usd"), whole=False)
        counts = {k: _parse_usage(k, args.get(k)) for k in ("input_tokens", "output_tokens", "turns")}
        r_cols = {r["name"] for r in conn.execute("PRAGMA table_info(runs)")}
        sets = ["status=?", "ended_at=datetime('now')"]
        params = [status]
        if args.get("summary") is not None:
            sets.append("summary=?"); params.append(args["summary"])
        # Auto-hydrate exact token/cost counts from T3's live state when the run has a thread_id
        t3_u = None
        if counts["input_tokens"] is None and "thread_id" in r_cols:
            try:
                trow = conn.execute("SELECT thread_id FROM runs WHERE id=?", (rid,)).fetchone()
                if trow and trow["thread_id"]:
                    import t3_usage as T3U
                    t3_u = T3U.thread_usage(trow["thread_id"])
            except Exception:
                t3_u = None
        col_map = {
            "input_tokens": counts["input_tokens"] if counts["input_tokens"] is not None else (t3_u["input_tokens"] if t3_u else None),
            "cache_read_tokens": t3_u["cached_input_tokens"] if t3_u else None,
            "output_tokens": counts["output_tokens"] if counts["output_tokens"] is not None else (t3_u["output_tokens"] if t3_u else None),
            "cost_usd": cost if cost is not None else (t3_u["cost_usd"] if t3_u else None),
            "turns": counts["turns"] if counts["turns"] is not None else (t3_u["turns"] if t3_u else None),
        }
        for col, val in col_map.items():
            if col in r_cols and val is not None:
                sets.append(f"{col}=?"); params.append(val)
        if "heartbeat_at" in r_cols:
            sets.append("heartbeat_at=datetime('now')")
        params.append(rid)
        conn.execute(f"UPDATE runs SET {', '.join(sets)} WHERE id=?", params)
        _log_run_event(conn, rid, "end", args.get("summary") or f"Finished ({status})")
        conn.commit()

        # Update cadence fingerprint if a cadence run succeeded (preserving wake_key even if
        # dais_activity later attached a task_id during the run)
        if status == "succeeded":
            dfp_sel = ", dispatch_fp" if "dispatch_fp" in r_cols else ""
            row = conn.execute(f"SELECT project, agent, task_id{dfp_sel} FROM runs WHERE id=?", (rid,)).fetchone()
            if row:
                dfp_val = row["dispatch_fp"] if ("dispatch_fp" in row.keys() and row["dispatch_fp"]) else ""
                cpath = os.path.join(root, "projects", row["project"], ".cadence-" + row["agent"])
                if dfp_val.startswith("wake:"):
                    try:
                        with open(cpath, "w", encoding="utf-8") as fh:
                            fh.write(dfp_val[len("wake:"):] + "\n")
                    except OSError:
                        pass
                elif not row["task_id"]:
                    setup = router.agent_setup(root, row["project"], row["agent"])
                    if setup["trigger"].startswith("every:"):
                        fp = router.board_fingerprint(conn, row["project"])
                        try:
                            with open(cpath, "w", encoding="utf-8") as fh:
                                fh.write(fp + "\n")
                        except OSError:
                            pass
        return {"ok": True, "run_id": rid, "status": status}

    if name == "dais_learn":
        pj = args["project"]
        note = " ".join(str(args["note"]).splitlines()).strip()
        actor = args.get("actor") or "agent"
        pdir = os.path.join(root, "projects", pj)
        if actor == "founder":
            with open(os.path.join(pdir, "CONTEXT.md"), "a", encoding="utf-8") as fh:
                fh.write(f"- {note}\n")
            return {"ok": True, "destination": "CONTEXT.md"}
        with open(os.path.join(pdir, "LEARNINGS.pending"), "a", encoding="utf-8") as fh:
            fh.write(f"[{actor} {B.utc_now()[:16]}] {note}\n")
        return {"ok": True, "destination": "LEARNINGS.pending"}

    if name == "dais_cost":
        return CM.report(conn, by=args.get("by", "project"), since_days=args.get("since_days", 7))

    if name == "dais_retro":
        return RM.report(conn, since_days=args.get("since_days", 30))

    if name == "dais_metrics_set":
        pj = args["project"]
        pdir = os.path.join(root, "projects", pj)
        incoming = args.get("metrics") or []
        if not isinstance(incoming, list):
            raise ValueError("metrics must be a list of {key, label, value} objects")
        mpath = os.path.join(pdir, "metrics.json")
        existing = []
        if args.get("merge", True) and os.path.isfile(mpath):
            try:
                old = json.load(open(mpath, encoding="utf-8"))
                if isinstance(old, dict) and isinstance(old.get("items"), list):
                    existing = list(old["items"])
            except (OSError, ValueError):
                pass
        by_key = {str(it["key"]): dict(it) for it in existing if isinstance(it, dict) and it.get("key")}
        order = [str(it["key"]) for it in existing if isinstance(it, dict) and it.get("key")]
        now_utc = B.utc_now()
        source = str(args.get("source") or "metrics_set").strip() or "metrics_set"
        samples = []
        for raw in incoming:
            if not isinstance(raw, dict) or not raw.get("key"):
                continue
            k = str(raw["key"])
            prev = by_key.get(k) or {}
            obs = _normalize_utc(raw.get("observed_at")) if raw.get("observed_at") not in (None, "") else _utc_now_ms()
            num = _parse_numeric(raw["numeric"]) if "numeric" in raw else None
            n_val = _parse_sample_n(raw["n"]) if "n" in raw else None
            unit = (str(raw["unit"]).strip() if raw.get("unit") not in (None, "")
                    else (str(prev["unit"]).strip() if prev.get("unit") not in (None, "") else None))
            item = {
                "key": k,
                "label": str(raw.get("label") or k),
                "value": str(raw.get("value", "")),
                "delta": (str(raw["delta"]) if raw.get("delta") not in (None, "") else None),
                "trend": (raw["trend"] if raw.get("trend") in ("up", "down", "flat") else None),
                "headline": bool(raw.get("headline", False)),
                "observed_at": obs,
            }
            if num is not None:
                item["numeric"] = num
            if n_val is not None:
                item["n"] = n_val
            if unit:
                item["unit"] = unit
            if k not in by_key:
                order.append(k)
            prev_obs = str(prev.get("observed_at") or "").strip()
            # Historical backfill (older observed_at than current metrics.json item) appends
            # to metric_samples without regressing the newer current reading in metrics.json.
            if not (prev_obs and obs < prev_obs):
                by_key[k] = item
            if num is not None:
                samples.append((pj, k, item["value"], num, n_val, unit, obs, source))
        recorded = 0
        if samples:
            try:
                for srow in samples:
                    cur = conn.execute(
                        "INSERT OR IGNORE INTO metric_samples"
                        "(project, metric_key, raw_value, num_value, n, unit, observed_at, source) "
                        "VALUES(?,?,?,?,?,?,?,?)",
                        srow,
                    )
                    if cur.rowcount == 1:
                        recorded += 1
                conn.commit()
            except sqlite3.OperationalError as ex:
                if "no such table" in str(ex).lower():
                    recorded = 0
                else:
                    raise
        payload = {"updated_at": now_utc, "items": [by_key[k] for k in order]}
        tmp_path = mpath + ".tmp"
        with open(tmp_path, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2)
        os.replace(tmp_path, mpath)
        return {
            "ok": True,
            "project": pj,
            "count": len(payload["items"]),
            "samples_recorded": recorded,
            "metrics": payload,
        }

    if name == "dais_goal_status":
        import goal as GL
        comp = args.get("company")
        if comp:
            return GL.diagnose(conn, root, comp)
        out = {}
        for c in GL.discover_companies(root):
            if not c["has_goal"]:
                continue
            try:
                out[c["slug"]] = GL.diagnose(conn, root, c["slug"])
            except Exception as ex:
                out[c["slug"]] = {"company": c["name"], "slug": c["slug"], "error": str(ex)}
        return out

    if name == "dais_goal_score":
        import goal as GL
        return GL.score_bet(conn, root, args["task_id"])

    if name == "dais_loop":
        act = args["action"]
        pfile = os.path.join(root, "projects", ".paused")
        if act == "pause":
            os.makedirs(os.path.dirname(pfile), exist_ok=True)
            open(pfile, "a").close()
            return {"ok": True, "state": "paused"}
        if act == "resume":
            try:
                os.remove(pfile)
            except FileNotFoundError:
                pass
            return {"ok": True, "state": "resumed"}
        if act == "tick":
            return SC.dispatch_tick(root, project=args.get("project"))
        return {
            "paused": os.path.exists(pfile),
            "t3_connected": bool(SC.load_t3_config(root).get("webhook_url")),
            "watch": D.watch_state(root),
        }

    raise ValueError(f"unknown tool: {name}")


# --------------------------------------------------------------------------- #
# JSON-RPC 2.0 stdio transport
# --------------------------------------------------------------------------- #
def _write(obj):
    sys.stdout.write(json.dumps(obj, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def handle_message(msg, root=None):
    method = msg.get("method")
    mid = msg.get("id")

    if method == "notifications/initialized" or mid is None:
        return None
    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": mid,
            "result": {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {}},
                "serverInfo": SERVER_INFO,
            },
        }
    if method == "ping":
        return {"jsonrpc": "2.0", "id": mid, "result": {}}
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": mid, "result": {"tools": TOOLS}}
    if method == "tools/call":
        params = msg.get("params") or {}
        tname = params.get("name")
        targs = params.get("arguments") or {}
        try:
            res = call_tool(tname, targs, root=root)
            text = res if isinstance(res, str) else B.strict_json(res, indent=2)
            return {
                "jsonrpc": "2.0",
                "id": mid,
                "result": {"content": [{"type": "text", "text": text}], "isError": False},
            }
        except Exception as ex:
            return {
                "jsonrpc": "2.0",
                "id": mid,
                "result": {"content": [{"type": "text", "text": f"Error: {ex}"}], "isError": True},
            }
    return {
        "jsonrpc": "2.0",
        "id": mid,
        "error": {"code": -32601, "message": f"Method not found: {method}"},
    }


def serve_stdio(root=None):
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        resp = handle_message(msg, root=root)
        if resp is not None:
            _write(resp)


if __name__ == "__main__":
    serve_stdio()
