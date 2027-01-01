#!/usr/bin/env python3
"""router.py — T3-native role configuration, scheduling decisions, budgets, and project linter.

  router.py <dais_home> <project>              -> prints the role to run next (nothing = idle)
  router.py --lint <dais_home> [project]       -> validates project configs; exit 1 on any error
  router.py --agent-config <home> <p> <role>   -> resolved per-role T3 config
  router.py --dispatch-next <home> <p>         -> reactive (role<TAB>task_id)
  router.py --dispatch-set <home> <p> <role>   -> visible task set fingerprint
"""
import hashlib
import os
import re
import sqlite3
import sys
import time

VALID_ACCESS = {"edit", "review", "draft", "none"}
VALID_EFFORT = ("minimal", "low", "medium", "high", "xhigh", "max")
VALID_FAILOVER_AT = ("near", "capped")
NO_FALLBACK = {"none", "off"}   # `fallback_provider: none` opts a role out of an inherited default

DEFAULT_PROVIDER = "claudeAgent"
DEFAULT_MODEL = "claude-opus-5-6"
DEFAULT_EFFORT = "high"

# Map legacy provider names to T3 providerInstanceIds for smooth migration of older projects.
PROVIDER_ALIASES = {
    "anthropic": "claudeAgent",
    "claude": "claudeAgent",
    "openai": "codex",
    "google": "antigravity",
    "gemini": "antigravity",
}

AGENT_CONFIG_KEYS = (
    "provider", "model", "effort", "options",
    "access", "trigger", "prec", "playbook", "playbook_file",
    "concurrency", "isolation", "runtime_mode",
    "model_by_priority", "effort_by_priority",
    "max_minutes", "t3_project_id",
    "fallback_provider", "fallback_model", "fallback_effort", "failover_at",
)


def frontmatter(path):
    """Flat `key: value` lines between leading --- markers of an agents/<role>.md persona."""
    fm = {}
    try:
        with open(path, encoding="utf-8") as fh:
            if fh.readline().strip() != "---":
                return {}
            for raw in fh:
                line = raw.strip()
                if line == "---":
                    return fm
                if not line or line.startswith("#") or ":" not in line:
                    continue
                k, v = line.split(":", 1)
                fm[k.strip()] = v.split(" #", 1)[0].strip()
    except OSError:
        return {}
    return {}


def persona_body(path):
    """Markdown body of agents/<role>.md (stripping leading --- frontmatter ---)."""
    try:
        with open(path, encoding="utf-8") as fh:
            lines = fh.readlines()
    except OSError:
        return ""
    if lines and lines[0].strip() == "---":
        for i in range(1, len(lines)):
            if lines[i].strip() == "---":
                return "".join(lines[i + 1:]).strip()
        return ""
    return "".join(lines).strip()


def _cap(v, integer=False):
    v = str(v or "").strip()
    try:
        n = float(v)
    except ValueError:
        return ""
    if n <= 0 or (integer and not v.isdigit()):
        return ""
    return v


def _csv(v):
    return ",".join(x.strip() for x in str(v or "").split(",") if x.strip())


def _yaml_line(text, key):
    """First-line value of `key:` from YAML text ('' if absent), comment-stripped."""
    m = re.search(r"(?m)^%s:[ \t]*(.*)$" % re.escape(key), text)
    return m.group(1).split(" #", 1)[0].strip() if m else ""


def _parse_kv_csv(text):
    """'critical=claude-opus-5-6, low=claude-haiku-5-5' -> {'critical': ..., 'low': ...}."""
    out = {}
    for part in _csv(text).split(","):
        if "=" in part:
            k, v = part.split("=", 1)
            k, v = k.strip(), v.strip()
            if k and v:
                out[k] = v
    return out


def normalize_provider(raw):
    raw = str(raw or "").strip()
    if not raw:
        return DEFAULT_PROVIDER
    return PROVIDER_ALIASES.get(raw.lower(), raw)


def effort_option_key(provider):
    """Name of the T3 modelSelection option that carries reasoning effort for a provider."""
    return "thought_level" if provider == "antigravity" else "effort"


def _read_text(path):
    try:
        with open(path, encoding="utf-8") as fh:
            return fh.read()
    except OSError:
        return ""


def _fallback_setup(fm, ytext, wstext):
    """Resolve fallback_* / failover_at: role frontmatter -> project.yaml -> dais.yaml.

    Model ids belong to one provider, so a layer's fallback_model is skipped when a more
    specific layer picked a different provider than the one that model was written for."""
    keys = ("fallback_provider", "fallback_model", "fallback_effort", "failover_at")
    layers = [{k: fm.get(k) or "" for k in keys}]
    layers += [{k: _yaml_line(text, k) for k in keys} for text in (ytext, wstext)]

    at = next((x["failover_at"] for x in layers if x["failover_at"]), "").lower()
    out = {
        "fallback_provider": "", "fallback_model": "", "fallback_effort": "",
        "failover_at": at if at in VALID_FAILOVER_AT else "capped",
    }
    src = next((i for i, x in enumerate(layers) if x["fallback_provider"]), None)
    if src is None or layers[src]["fallback_provider"].lower() in NO_FALLBACK:
        return out
    provider = normalize_provider(layers[src]["fallback_provider"])
    model = next((
        x["fallback_model"] for i, x in enumerate(layers)
        if x["fallback_model"] and (
            i <= src or (x["fallback_provider"] and normalize_provider(x["fallback_provider"]) == provider)
        )
    ), "")
    out["fallback_provider"] = provider
    out["fallback_model"] = model or (DEFAULT_MODEL if provider == "claudeAgent" else "")
    out["fallback_effort"] = next((x["fallback_effort"] for x in layers if x["fallback_effort"]), "").lower()
    return out


def _playbook_file(root, project, name):
    """Resolve a playbook name to a file ('' if none): explicit path -> project -> built-in."""
    if not name:
        return ""
    for cand in (
        name,
        os.path.join(root, "projects", project, "playbooks", name + ".md"),
        os.path.join(os.path.dirname(__file__), "playbooks", name + ".md"),
    ):
        if os.path.isfile(cand):
            return cand
    return ""


def _machine_for(root, project):
    import machine as MC
    return MC.machine_for(root, project)


def agent_setup(root, project, role):
    """Single authority for how one role runs in T3:
    agents/<role>.md frontmatter -> project.yaml -> defaults.
    `access` comes from machine.json's roles block (default 'review')."""
    pdir = os.path.join(root, "projects", project)
    fm = frontmatter(os.path.join(pdir, "agents", role + ".md"))
    ytext = ""
    projyaml = os.path.join(pdir, "project.yaml")
    if os.path.exists(projyaml):
        with open(projyaml, encoding="utf-8") as fh:
            ytext = fh.read()

    raw_prov = fm.get("provider") or _yaml_line(ytext, "provider") or DEFAULT_PROVIDER
    provider = normalize_provider(raw_prov)
    project_provider = normalize_provider(_yaml_line(ytext, "provider") or DEFAULT_PROVIDER)

    default_model = DEFAULT_MODEL if provider == "claudeAgent" else ""
    model = fm.get("model") or (
        (_yaml_line(ytext, "model_" + role) or _yaml_line(ytext, "model") or default_model)
        if provider == project_provider
        else default_model
    )
    effort = fm.get("effort") or _yaml_line(ytext, "effort_" + role) or _yaml_line(ytext, "effort") or ""

    # Provider-specific options passed straight to T3's modelSelection.options
    extra_opts = {}
    if effort:
        extra_opts[effort_option_key(provider)] = effort
    raw_opts = fm.get("options") or _yaml_line(ytext, "options") or ""
    for k, v in _parse_kv_csv(raw_opts).items():
        if v.lower() == "true":
            extra_opts[k] = True
        elif v.lower() == "false":
            extra_opts[k] = False
        else:
            extra_opts[k] = v

    access = ""
    try:
        import machine as MC
        m = MC.load(_machine_for(root, project))
        access = (m.get("roles", {}).get(role, {}) or {}).get("access", "")
    except Exception:
        pass
    access = access or "review"

    trigger = fm.get("trigger") or "reactive"
    prec = fm.get("prec") or "50"
    playbook = fm.get("playbook") or _yaml_line(ytext, "playbook") or "code"

    conc = str(fm.get("concurrency") or "").strip()
    if not (conc.isdigit() and 1 <= int(conc) <= 5):
        conc = "1"

    isolation = (fm.get("isolation") or _yaml_line(ytext, "isolation") or "worktree").strip()
    if isolation not in ("none", "root", "worktree", "scratch"):
        isolation = "worktree"

    runtime_mode = (fm.get("runtime_mode") or _yaml_line(ytext, "runtime_mode") or "").strip()
    if runtime_mode not in ("", "approval-required", "auto-accept-edits", "auto", "full-access"):
        runtime_mode = ""

    max_minutes = _cap(fm.get("max_minutes") or _yaml_line(ytext, "max_minutes"))
    mbp = _csv(fm.get("model_by_priority") or _yaml_line(ytext, "model_by_priority"))
    ebp = _csv(fm.get("effort_by_priority") or _yaml_line(ytext, "effort_by_priority"))
    t3_project_id = _yaml_line(ytext, "t3_project_id")

    return {
        "provider": provider,
        "model": model,
        "effort": effort,
        "options": extra_opts,
        "access": access,
        "trigger": trigger,
        "prec": str(prec),
        "playbook": playbook,
        "playbook_file": _playbook_file(root, project, playbook),
        "concurrency": conc,
        "isolation": isolation,
        "runtime_mode": runtime_mode,
        "model_by_priority": mbp,
        "effort_by_priority": ebp,
        "max_minutes": max_minutes,
        "t3_project_id": t3_project_id,
        **_fallback_setup(fm, ytext, _read_text(os.path.join(root, "dais.yaml"))),
    }


def resolve_for_priority(setup, priority):
    """Apply model_by_priority / effort_by_priority overrides for a specific task priority."""
    out = dict(setup)
    opts = dict(setup.get("options") or {})
    prio = (priority or "medium").strip().lower()
    tm = _parse_kv_csv(setup.get("model_by_priority", "")).get(prio)
    if tm:
        out["model"] = tm
    te = _parse_kv_csv(setup.get("effort_by_priority", "")).get(prio)
    if te:
        out["effort"] = te
        opts[effort_option_key(out["provider"])] = te
    out["options"] = opts
    return out


# --------------------------------------------------------------------------- #
# provider health + failover
# --------------------------------------------------------------------------- #
def cooling_providers(conn, now="now"):
    """Providers with a `capped` run in the last 90 minutes and no later success."""
    if "provider" not in {r[1] for r in conn.execute("PRAGMA table_info(runs)")}:
        return []
    return [r[0] for r in conn.execute(
        "SELECT DISTINCT COALESCE(r.provider,'claudeAgent') p FROM runs r "
        "WHERE r.status='capped' AND r.started_at > datetime(?, '-90 minutes') "
        "AND r.started_at > COALESCE((SELECT MAX(s.started_at) FROM runs s "
        "WHERE s.status='succeeded' AND COALESCE(s.provider,'claudeAgent')=COALESCE(r.provider,'claudeAgent')), '') "
        "ORDER BY p",
        (now,),
    )]


def provider_health(root, conn):
    """{provider: {status: 'capped'|'near', cause: 'cooling'|'budget'|'near', reason}}.
    Healthy providers are absent; unreadable T3 telemetry counts as healthy (as before)."""
    health = {}
    try:
        import t3_usage as T3U
        for p, why in T3U.over_budget_providers(root).items():
            health[p] = {"status": "capped", "cause": "budget", "reason": why}
        for p, why in T3U.near_limit_providers(root).items():
            health.setdefault(p, {"status": "near", "cause": "near", "reason": why})
    except Exception:
        pass
    for p in cooling_providers(conn):
        health[p] = {"status": "capped", "cause": "cooling", "reason": "%s hit cap <90m" % p}
    return health


def resolve_failover(setup, health):
    """Apply provider failover to a resolved role setup, in memory only.

    Returns (setup, failover). `failover` is None when the primary provider should be used
    (healthy, not past `failover_at`, no usable fallback, or the fallback is capped too)."""
    primary, fallback = setup["provider"], setup.get("fallback_provider")
    state = health.get(primary)
    if not state or not fallback or fallback == primary:
        return setup, None
    if state["status"] == "near" and setup.get("failover_at") != "near":
        return setup, None
    if (health.get(fallback) or {}).get("status") == "capped":
        return setup, None

    model = setup.get("fallback_model") or ""
    effort = setup.get("fallback_effort") or setup.get("effort") or ""
    # The primary's other `options` are provider-specific, so only effort carries over.
    out = dict(setup, provider=fallback, model=model, effort=effort,
               options={effort_option_key(fallback): effort} if effort else {})
    return out, {
        "from": {"provider": primary, "model": setup["model"], "status": state["status"]},
        "to": {"provider": fallback, "model": model, "effort": effort},
        "reason": state["reason"],
        "summary": "failover: %s(%s) -> %s/%s" % (primary, state["status"], fallback, model or "default"),
    }


def cast(root, project):
    """The project's schedulable cast from projects/<project>/agents/*.md."""
    adir = os.path.join(root, "projects", project, "agents")
    names = [f[:-3] for f in sorted(os.listdir(adir)) if f.endswith(".md")] if os.path.isdir(adir) else []
    out = []
    for n in names:
        s = agent_setup(root, project, n)
        out.append({
            "name": n,
            "trigger": s["trigger"],
            "prec": int(s["prec"]) if s["prec"].lstrip("-").isdigit() else 999,
        })
    return out


# --------------------------------------------------------------------------- #
# spend limits (read from the run ledger)
# --------------------------------------------------------------------------- #
def parse_budget(text):
    """'2M' / '350k' / '1500' -> ('tokens', n); '$20' / '$2.50' -> ('usd', x); else None."""
    t = str(text or "").strip().replace(",", "")
    if not t:
        return None
    if t.startswith("$"):
        try:
            return ("usd", float(t[1:]))
        except ValueError:
            return None
    mult = 1
    if t[-1:].lower() == "k":
        mult, t = 1000, t[:-1]
    elif t[-1:].lower() == "m":
        mult, t = 1000000, t[:-1]
    try:
        return ("tokens", int(float(t) * mult))
    except ValueError:
        return None


def daily_budget_state(root, project=None, now=None, conn=None):
    if project:
        p = os.path.join(root, "projects", project, "project.yaml")
        text = open(p, encoding="utf-8").read() if os.path.exists(p) else ""
        budget = parse_budget(_yaml_line(text, "daily_budget"))
    else:
        budget = parse_budget(os.environ.get("DAIS_DAILY_BUDGET", ""))
        if budget is None:
            p = os.path.join(root, "dais.yaml")
            text = open(p, encoding="utf-8").read() if os.path.exists(p) else ""
            budget = parse_budget(_yaml_line(text, "daily_budget"))
    if budget is None or budget[1] <= 0:
        return None
    unit, limit = budget
    import machine as MC
    try:
        db = conn or MC.open_db(os.path.join(root, "dais.db"))
        col = "cost_usd" if unit == "usd" else "input_tokens"
        q = "SELECT COALESCE(SUM(%s),0) FROM runs WHERE date(started_at)=date(?)" % col
        args = [now or "now"]
        if project:
            q += " AND project=?"
            args.append(project)
        spent = db.execute(q, args).fetchone()[0] or 0
    except sqlite3.OperationalError:
        return None
    if project is None and (now is None or str(now)[:10] == time.strftime("%Y-%m-%d", time.gmtime())):
        try:
            import t3_usage as T3U
            u = T3U.read_usage(root=root, days=1)
            if u.get("available"):
                td = (u.get("totals") or {}).get("today") or {}
                t3_spent = (td.get("cost_usd") or 0.0) if unit == "usd" else int(td.get("total_tokens") or 0)
                if t3_spent > spent:
                    spent = t3_spent
        except Exception:
            pass
    return {"limit": limit, "unit": unit, "spent": spent, "over": spent >= limit}


def over_budget_tasks(root, project, conn=None):
    ytext = ""
    projyaml = os.path.join(root, "projects", project, "project.yaml")
    if os.path.exists(projyaml):
        with open(projyaml, encoding="utf-8") as fh:
            ytext = fh.read()
    max_runs = _yaml_line(ytext, "task_max_runs")
    max_runs = int(max_runs) if max_runs.isdigit() and int(max_runs) > 0 else None
    mt = parse_budget(_yaml_line(ytext, "task_max_tokens"))
    max_tokens = mt[1] if mt and mt[0] == "tokens" and mt[1] > 0 else None
    if max_runs is None and max_tokens is None:
        return {}
    import machine as MC
    try:
        db = conn or MC.open_db(os.path.join(root, "dais.db"))
        rows = db.execute(
            "SELECT x.task_id tid, COUNT(*) runs, COALESCE(SUM(r.input_tokens),0) tokens "
            "FROM (SELECT DISTINCT rt.run_id, rt.task_id FROM run_tasks rt) x "
            "JOIN runs r ON r.id=x.run_id JOIN tasks t ON t.id=x.task_id "
            "WHERE t.project=? AND t.status NOT IN ('done','cancelled') "
            "AND (t.budget_lifted_at IS NULL OR r.started_at > t.budget_lifted_at) "
            "GROUP BY x.task_id",
            (project,),
        ).fetchall()
    except sqlite3.OperationalError:
        return {}
    out = {}
    for r in rows:
        if (max_runs is not None and r["runs"] >= max_runs) or (
            max_tokens is not None and r["tokens"] >= max_tokens
        ):
            out[r["tid"]] = {"runs": r["runs"], "tokens": r["tokens"]}
    return out


# --------------------------------------------------------------------------- #
# quiet hours + cadence idle check
# --------------------------------------------------------------------------- #
def in_quiet_hours(spec, hour):
    try:
        a, b = (int(x) for x in str(spec or "").strip().split("-"))
    except ValueError:
        return False
    if not (0 <= a <= 23 and 0 <= b <= 23) or a == b:
        return False
    return (a <= hour < b) if a < b else (hour >= a or hour < b)


def _now_hour():
    h = os.environ.get("DAIS_NOW_HOUR", "")
    return int(h) if h.isdigit() else time.localtime().tm_hour


def quiet_hours_for(root, project):
    for path in (
        os.path.join(root, "projects", project, "project.yaml"),
        os.path.join(root, "dais.yaml"),
    ):
        try:
            with open(path, encoding="utf-8") as fh:
                v = _yaml_line(fh.read(), "quiet_hours")
        except OSError:
            v = ""
        if v:
            return v
    return ""


IDLE_HEARTBEAT_HOURS = 24
WAKE_KEY_HEARTBEAT_HOURS = 168


def board_fingerprint(conn, project):
    rows = conn.execute(
        "SELECT id, status, COALESCE(priority,'medium') FROM tasks WHERE project=? ORDER BY id",
        (project,),
    ).fetchall()
    text = "\n".join("%s|%s|%s" % (r[0], r[1], r[2]) for r in rows)
    return hashlib.sha1(text.encode()).hexdigest()[:16]


def role_has_wake_key(m, role):
    meta = ((m or {}).get("roles") or {}).get(role)
    return bool(isinstance(meta, dict) and meta.get("wake_key"))


def role_wake_key_detail(root, project, m, role):
    """Run a machine role's declared `wake_key` command (if any).
    Returns (has_wake_key: bool, key: str, error: str). Empty key suppresses wake (fail-closed)."""
    meta = ((m or {}).get("roles") or {}).get(role)
    cmd = meta.get("wake_key") if isinstance(meta, dict) else ""
    if not cmd:
        return False, "", ""
    import subprocess
    dais_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    env = dict(os.environ, DAIS_ROOT=dais_root, DAIS_HOME=root, DAIS_PROJECT=project)
    try:
        res = subprocess.run(cmd, shell=True, env=env, capture_output=True, text=True, timeout=10)
        if res.returncode != 0:
            err = (res.stderr or "").strip().splitlines()
            return True, "", (err[-1] if err else f"exit {res.returncode}")
        return True, (res.stdout or "").strip(), ""
    except (OSError, subprocess.TimeoutExpired) as ex:
        return True, "", str(ex)


def role_wake_key(root, project, m, role):
    has_wk, wk, _ = role_wake_key_detail(root, project, m, role)
    return has_wk, wk


def cadence_idle_reason(root, project, role, fp, heartbeat_hours=IDLE_HEARTBEAT_HOURS, label="board"):
    p = os.path.join(root, "projects", project, ".cadence-" + role)
    try:
        with open(p, encoding="utf-8") as fh:
            stored = fh.read().strip()
        age_h = (time.time() - os.path.getmtime(p)) / 3600.0
    except OSError:
        return ""
    if stored != fp or age_h >= heartbeat_hours:
        return ""
    return "%s unchanged since its last run %.1fh ago (heartbeat %dh)" % (label, age_h, heartbeat_hours)


def reactive_idle_tasks(root, project, m=None, conn=None):
    """Return {task_id: reason} for tasks whose latest finished run by their current dispatch role
    succeeded within the last 6h without changing that task's state or receiving any subsequent edit.

    Scoping the anti-loop guard per task (instead of per whole role) ensures one unactionable or
    passive-monitoring task (e.g. a spend lock in live_measuring, or an unapproved draft) can never
    head-of-line block other ready tasks for the same role."""
    import machine as MC
    db = conn or MC.open_db(os.path.join(root, "dais.db"))
    m = m or MC.load(_machine_for(root, project))
    if not m:
        return {}
    try:
        r_cols = {r[1] for r in db.execute("PRAGMA table_info(runs)")}
        if "task_id" not in r_cols or "ended_at" not in r_cols:
            return {}
        cutoff = db.execute("SELECT datetime('now', '-6 hours')").fetchone()[0]
        rows = db.execute(
            "SELECT id, status, COALESCE(updated_at, '') FROM tasks "
            "WHERE project=? AND status NOT IN ('done','cancelled')",
            (project,),
        ).fetchall()
    except sqlite3.Error:
        return {}

    skipped = {}
    for tid, status, updated_at in rows:
        role = MC.dispatch_role(m, status)
        if not role:
            continue
        try:
            last = db.execute(
                "SELECT status, started_at, ended_at FROM runs "
                "WHERE project=? AND agent=? AND task_id=? "
                "AND status IN ('succeeded','failed','capped','interrupted') "
                "ORDER BY id DESC LIMIT 1",
                (project, role, tid),
            ).fetchone()
            if not last or last[0] != "succeeded" or not last[1] or not last[2]:
                continue
            started_at, ended_at = last[1], last[2]
            if ended_at < cutoff:
                continue
            if updated_at and updated_at > ended_at:
                continue
            ev = db.execute(
                "SELECT 1 FROM task_events WHERE task_id=? AND at >= ? LIMIT 1",
                (tid, started_at),
            ).fetchone()
            if ev:
                continue
            skipped[tid] = f"no state change on {tid} since last succeeded run ({ended_at} UTC)"
        except sqlite3.Error:
            continue
    return skipped


def reactive_idle_reason(root, project, role, conn=None):
    """Legacy role-level anti-loop fallback ONLY for task-less (task_id IS NULL) reactive runs."""
    import machine as MC
    db = conn or MC.open_db(os.path.join(root, "dais.db"))
    try:
        cols = {r[1] for r in db.execute("PRAGMA table_info(runs)")}
        if "dispatch_fp" not in cols:
            return ""
        last = db.execute(
            "SELECT status, dispatch_fp, ended_at, task_id FROM runs "
            "WHERE project=? AND agent=? AND status IN ('succeeded','failed','capped','interrupted') "
            "ORDER BY id DESC LIMIT 1",
            (project, role),
        ).fetchone()
    except sqlite3.Error:
        return ""
    if not last or last[0] != "succeeded" or not last[1] or not last[2] or last[3]:
        return ""
    cur_fp = "\n".join(dispatch_set(root, project, role, conn=db))
    if not cur_fp or last[1] != cur_fp:
        return ""
    try:
        recent = db.execute("SELECT datetime('now', '-6 hours')").fetchone()[0]
        if last[2] < recent:
            return ""
        ev = db.execute(
            "SELECT 1 FROM task_events WHERE project=? AND at > ? LIMIT 1",
            (project, last[2]),
        ).fetchone()
        if ev:
            return ""
    except sqlite3.Error:
        pass
    return f"dispatch set unchanged since last succeeded run ({last[2]} UTC)"


# --------------------------------------------------------------------------- #
# scheduling decision
# --------------------------------------------------------------------------- #
def decide(root, project, excluded=None, live=None, conn=None, reasons=None):
    """Which role should run next for this project (or None = idle)."""
    excluded = excluded or set()
    roles = cast(root, project)
    if not roles:
        return None
    import machine as MC
    db = conn or MC.open_db(os.path.join(root, "dais.db"))
    dormant = {r["name"] for r in roles if r["trigger"] == "none"}
    over_budget = frozenset(over_budget_tasks(root, project, conn=db))

    m_loaded = MC.load(_machine_for(root, project))
    idle_tasks = reactive_idle_tasks(root, project, m=m_loaded, conn=db)
    for tid, why in sorted(idle_tasks.items()):
        msg = "idle-check: skipping %s/%s — %s" % (project, tid, why)
        if reasons is not None:
            reasons.append(msg)
        else:
            print(msg, file=sys.stderr)
    excluded_tasks = over_budget | frozenset(idle_tasks)

    if live:
        if len(live) != 1:
            return None
        role, n = next(iter(live.items()))
        if role in excluded or role in dormant:
            return None
        try:
            conc = int(agent_setup(root, project, role)["concurrency"])
        except (ValueError, TypeError, KeyError):
            conc = 1
        if n >= conc:
            return None
        if MC.pending_for(db, m_loaded, project, role, excluded_tasks=excluded_tasks) <= n:
            return None
        return role

    withheld = []
    skip_roles = set(excluded) | dormant
    while True:
        role = MC.next_dispatch(
            db, m_loaded, project,
            excluded=skip_roles, excluded_tasks=excluded_tasks,
            withheld=withheld,
        )[0]
        if not role:
            break
        why = reactive_idle_reason(root, project, role, conn=db)
        if why:
            msg = "idle-check: skipping %s/%s — %s" % (project, role, why)
            if reasons is not None:
                reasons.append(msg)
            else:
                print(msg, file=sys.stderr)
            skip_roles.add(role)
            continue
        break
    for tid, check in withheld:
        msg = "dispatch-gate: %s/%s waits on verify:%s (the state's dispatch_when)" % (project, tid, check)
        if reasons is not None:
            reasons.append(msg)
        else:
            print(msg, file=sys.stderr)
    if role:
        return role

    qh = quiet_hours_for(root, project)
    if qh and in_quiet_hours(qh, _now_hour()):
        msg = "quiet-hours: %s cadence roles sleep (%s, local %02d:00)" % (project, qh, _now_hour())
        if reasons is not None:
            reasons.append(msg)
        else:
            print(msg, file=sys.stderr)
        return None

    r_cols = {c[1] for c in db.execute("PRAGMA table_info(runs)")}
    for r in sorted(
        [r for r in roles if r["trigger"].startswith("every:") and r["name"] not in excluded],
        key=lambda r: r["prec"],
    ):
        m = re.match(r"every:(\d+)h$", r["trigger"])
        if not m:
            continue
        hrs = int(m.group(1))
        has_wk = role_has_wake_key(m_loaded, r["name"])
        if has_wk and "dispatch_fp" in r_cols:
            last = db.execute(
                "SELECT MAX(started_at) FROM runs WHERE project=? AND agent=? "
                "AND (task_id IS NULL OR dispatch_fp LIKE 'wake:%')",
                [project, r["name"]],
            ).fetchone()[0]
        elif has_wk:
            last = db.execute(
                "SELECT MAX(started_at) FROM runs WHERE project=? AND agent=? AND task_id IS NULL",
                [project, r["name"]],
            ).fetchone()[0]
        else:
            last = db.execute(
                "SELECT MAX(started_at) FROM runs WHERE project=? AND agent=?",
                [project, r["name"]],
            ).fetchone()[0]
        if last is not None:
            cutoff = db.execute("SELECT datetime('now', ?)", ["-%d hours" % hrs]).fetchone()[0]
            if last >= cutoff:
                continue
        wk = ""
        if has_wk:
            _, wk, wk_err = role_wake_key_detail(root, project, m_loaded, r["name"])
            if not wk:
                why_wk = f"wake_key error: {wk_err}" if wk_err else "wake_key suppressed"
                msg = "idle-check: skipping %s/%s — %s" % (project, r["name"], why_wk)
                if reasons is not None:
                    reasons.append(msg)
                else:
                    print(msg, file=sys.stderr)
                continue
        if last is None:
            return r["name"]
        fp = wk if has_wk else board_fingerprint(db, project)
        hb = WAKE_KEY_HEARTBEAT_HOURS if has_wk else IDLE_HEARTBEAT_HOURS
        why = cadence_idle_reason(
            root, project, r["name"], fp, heartbeat_hours=hb,
            label="diagnosis" if has_wk else "board",
        )
        if why:
            msg = "idle-check: skipping %s/%s — %s" % (project, r["name"], why)
            if reasons is not None:
                reasons.append(msg)
            else:
                print(msg, file=sys.stderr)
            continue
        return r["name"]
    return None


def dispatch_next(root, project, excluded=None, conn=None):
    """Reactive dispatch as (role, task_id), skipping tasks pinned to live runs, over budget,
    or idle-skipped after a no-op succeeded run."""
    import machine as MC
    roles = cast(root, project)
    if not roles:
        return ("", "")
    db = conn or MC.open_db(os.path.join(root, "dais.db"))
    m = MC.load(_machine_for(root, project))
    dormant = {r["name"] for r in roles if r["trigger"] == "none"}
    skip_roles = set(excluded or ()) | dormant
    idle = frozenset(reactive_idle_tasks(root, project, m=m, conn=db))
    return MC.next_dispatch(
        db, m, project,
        excluded=skip_roles, skip_live_pins=True,
        excluded_tasks=frozenset(over_budget_tasks(root, project, conn=db)) | idle,
    )


def dispatch_set(root, project, role, conn=None):
    """Visible world for a role: sorted list of 'id|status' lines."""
    import machine as MC
    m = MC.load(_machine_for(root, project))
    states = sorted(st for st in (m or {}).get("states", {}) if MC.dispatch_role(m, st) == role)
    if not states:
        return []
    db = conn or MC.open_db(os.path.join(root, "dais.db"))
    q = "SELECT id||'|'||status FROM tasks WHERE project=? AND status IN (%s) ORDER BY id" % ",".join("?" * len(states))
    return [r[0] for r in db.execute(q, [project] + states)]


# --------------------------------------------------------------------------- #
# linter (T3-native, repo-optional for non-code departments)
# --------------------------------------------------------------------------- #
def _lint_fallback(get, where, resolved_model=None):
    """(errors, warnings) for the fallback_* / failover_at values of one config layer."""
    errors, warnings = [], []
    prov = get("fallback_provider")
    if prov and prov.lower() not in NO_FALLBACK:
        from t3_usage import PROVIDER_LABELS
        if not re.match(r"^[A-Za-z0-9][\w.:-]*$", prov):
            errors.append("%s: invalid fallback_provider '%s'" % (where, prov))
        else:
            norm = normalize_provider(prov)
            if norm not in PROVIDER_LABELS:
                # T3 allows custom provider instance ids, so an unknown one is not an error.
                warnings.append("%s: fallback_provider '%s' is not a built-in T3 provider (%s)"
                                % (where, prov, ", ".join(sorted(PROVIDER_LABELS))))
            model = get("fallback_model") if resolved_model is None else resolved_model
            if norm != DEFAULT_PROVIDER and not model:
                warnings.append(
                    "%s: fallback_provider '%s' has no fallback_model — set fallback_model explicitly "
                    "so failover does not dispatch an empty model" % (where, norm)
                )
    for key, valid in (("fallback_effort", VALID_EFFORT), ("failover_at", VALID_FAILOVER_AT)):
        v = get(key)
        if v and v.lower() not in valid:
            errors.append("%s: invalid %s '%s' (use %s)" % (where, key, v, " | ".join(valid)))
    return errors, warnings


def lint_project(root, project):
    errors, warnings = [], []
    projyaml = os.path.join(root, "projects", project, "project.yaml")
    if not os.path.exists(projyaml):
        errors.append("missing project.yaml")
    else:
        with open(projyaml, encoding="utf-8") as fh:
            text = fh.read()
        for key in ("project", "stage_goal"):
            if not re.search(r"(?m)^%s:" % re.escape(key), text):
                errors.append("project.yaml missing required key '%s:'" % key)
        m = re.search(r"(?m)^playbook:[ \t]*(\S+)", text)
        if m and not _playbook_file(root, project, m.group(1)):
            warnings.append("project.yaml playbook '%s' has no file" % m.group(1))
        wstext = _read_text(os.path.join(root, "dais.yaml"))
        proj_fb = _fallback_setup({}, text, wstext)
        fe, fw = _lint_fallback(
            lambda k: _yaml_line(text, k), "project.yaml", resolved_model=proj_fb["fallback_model"]
        )
        errors += fe
        warnings += fw
        if re.search(r"\bsk-(ant|proj)?-?[A-Za-z0-9_-]{16,}", text):
            warnings.append("possible secret in project.yaml — credentials belong in T3, never in config files")

    ctx = os.path.join(root, "projects", project, "CONTEXT.md")
    if not os.path.exists(ctx):
        warnings.append("no CONTEXT.md (agents read it first for project memory)")
    elif os.path.getsize(ctx) > 24000:
        warnings.append("CONTEXT.md is %dKB — keep it under 24KB (injected into every run)" % (os.path.getsize(ctx) // 1000))

    known_roles = set()
    try:
        import machine as MC
        m = MC.load(_machine_for(root, project))
        known_roles = set(m.get("roles", {})) | {"founder"}
    except Exception:
        m = None

    for r in cast(root, project):
        s = agent_setup(root, project, r["name"])
        persona = os.path.join(root, "projects", project, "agents", r["name"] + ".md")
        if s["access"] not in VALID_ACCESS:
            warnings.append("role '%s': unknown access '%s'" % (r["name"], s["access"]))
        if not (s["trigger"] in ("reactive", "none") or re.match(r"every:\d+h$", s["trigger"])):
            warnings.append("role '%s': unrecognized trigger '%s'" % (r["name"], s["trigger"]))
        if s["playbook"] and not s["playbook_file"]:
            warnings.append("role '%s': playbook '%s' has no file" % (r["name"], s["playbook"]))
        fm = frontmatter(persona)
        fe, fw = _lint_fallback(lambda k: fm.get(k) or "", "role '%s'" % r["name"], resolved_model=s["fallback_model"])
        errors += fe
        warnings += fw
        if fm.get("fallback_provider") and s["fallback_provider"] == s["provider"]:
            warnings.append("role '%s': fallback_provider is the same as its provider — it can never fail over" % r["name"])
        if not s["fallback_provider"] and (fm.get("fallback_model") or fm.get("fallback_effort") or fm.get("failover_at")):
            warnings.append("role '%s': fallback settings have no effect without a fallback_provider" % r["name"])
        raw_conc = str(fm.get("concurrency") or "").strip()
        if raw_conc and s["concurrency"] == "1" and raw_conc != "1":
            warnings.append("role '%s': concurrency '%s' is not 1..5 — treated as 1" % (r["name"], raw_conc))
        if int(s["concurrency"]) > 1 and s["trigger"].startswith("every:"):
            warnings.append("role '%s': concurrency %s on a cadence role — keep cadence roles at 1" % (r["name"], s["concurrency"]))
        if known_roles and r["name"] not in known_roles and os.path.exists(persona):
            warnings.append("agents/%s.md: role '%s' appears in no machine role" % (r["name"], r["name"]))
        if os.path.exists(persona):
            with open(persona, encoding="utf-8") as fh:
                if re.search(r"\bsk-(ant|proj)?-?[A-Za-z0-9_-]{16,}", fh.read(2000)):
                    warnings.append("possible secret in agents/%s.md — credentials belong in T3" % r["name"])

    try:
        import machine as MC
        m = MC.load(_machine_for(root, project))
        dispatchable = {MC.dispatch_role(m, st) for st in m.get("states", {})} - {None}
        for role in sorted(dispatchable):
            if not os.path.exists(os.path.join(root, "projects", project, "agents", role + ".md")):
                errors.append("machine dispatches role '%s' but projects/%s/agents/%s.md is missing" % (role, project, role))
    except Exception:
        pass
    return errors, warnings


WORKSPACE_CONTEXT_MAX_LINES = 120


def lint(root, project=""):
    if project:
        projects = [project]
    else:
        pdir = os.path.join(root, "projects")
        projects = sorted(
            d for d in os.listdir(pdir)
            if os.path.exists(os.path.join(pdir, d, "project.yaml"))
        ) if os.path.isdir(pdir) else []
    any_err = False
    ws_context = os.path.join(root, "CONTEXT.md")
    if os.path.exists(ws_context):
        with open(ws_context, encoding="utf-8") as fh:
            n = sum(1 for _ in fh)
        if n > WORKSPACE_CONTEXT_MAX_LINES:
            print("• workspace: warn   workspace CONTEXT.md is %d lines — keep it tight" % n)
    wstext = _read_text(os.path.join(root, "dais.yaml"))
    errors, warnings = _lint_fallback(lambda k: _yaml_line(wstext, k), "dais.yaml")
    for e in errors:
        print("✗ workspace: ERROR  %s" % e)
        any_err = True
    for w in warnings:
        print("• workspace: warn   %s" % w)
    for proj in projects:
        errors, warnings = lint_project(root, proj)
        if not errors and not warnings:
            print("✓ %s: roles OK" % proj)
        for e in errors:
            print("✗ %s: ERROR  %s" % (proj, e))
            any_err = True
        for w in warnings:
            print("• %s: warn   %s" % (proj, w))
    return 1 if any_err else 0


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--agent-config":
        import json
        s = agent_setup(sys.argv[2], sys.argv[3], sys.argv[4])
        for k in AGENT_CONFIG_KEYS:
            v = json.dumps(s[k]) if isinstance(s[k], dict) else s[k]
            print("%s=%s" % (k, v))
        sys.exit(0)
    if len(sys.argv) > 1 and sys.argv[1] == "--daily-budget":
        st = daily_budget_state(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None)
        if st:
            print("%s|%s|%s|%d" % (st["spent"], st["limit"], st["unit"], 1 if st["over"] else 0))
        sys.exit(0)
    if len(sys.argv) > 1 and sys.argv[1] == "--board-fingerprint":
        import machine as MC
        print(board_fingerprint(MC.open_db(os.path.join(sys.argv[2], "dais.db")), sys.argv[3]))
        sys.exit(0)
    if len(sys.argv) > 1 and sys.argv[1] == "--lint":
        sys.exit(lint(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else ""))
    if len(sys.argv) > 1 and sys.argv[1] == "--dispatch-next":
        role, task = dispatch_next(sys.argv[2], sys.argv[3])
        if role and task:
            print("%s\t%s" % (role, task))
        sys.exit(0)
    if len(sys.argv) > 1 and sys.argv[1] == "--dispatch-set":
        for line in dispatch_set(sys.argv[2], sys.argv[3], sys.argv[4]):
            print(line)
        sys.exit(0)
    if len(sys.argv) > 1 and sys.argv[1] == "--verify-gated":
        try:
            import machine as MC
            if MC.role_awaits_verify(MC.load(_machine_for(sys.argv[2], sys.argv[3])), sys.argv[4]):
                print("1")
        except Exception:
            pass
        sys.exit(0)
    try:
        excl = set(sys.argv[3].split(",")) - {""} if len(sys.argv) > 3 else set()
        live = {}
        if len(sys.argv) > 4 and sys.argv[4]:
            for part in sys.argv[4].split(","):
                k, _, v = part.partition("=")
                if k and v.isdigit():
                    live[k] = int(v)
        name = decide(sys.argv[1], sys.argv[2], excluded=excl, live=live or None)
        if name:
            print(name)
    except Exception:
        import traceback
        traceback.print_exc(file=sys.stderr)
