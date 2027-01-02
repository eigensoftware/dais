#!/usr/bin/env python3
"""goal.py — Native Dais Goal Engine (pure stdlib, read-only diagnosis & bet scoring).

Lives on top of Dais's extensible state machine (`gm.machine.json`, `tasks.meta`,
`task_events`, `task_links`, and `metric_samples`).

Company goal files live at `<DAIS_HOME>/companies/<slug>/goal.json`.
All check-* and wake-key subcommands are strictly READ-ONLY (safe to run inside
machine.py's open SAVEPOINT and scheduler sweeps).

CLI:
  goal.py init <company> [--force]
  goal.py activate <company>
  goal.py lint [company]
  goal.py show [company] [--json]
  goal.py diagnose [company] [--json]
  goal.py score <task-id> [--json]
  goal.py check-launched <task-id>
  goal.py check-broken <task-id>
  goal.py check-window <task-id>
  goal.py wake-key [project]
"""
import datetime as _dt
import hashlib
import json
import os
import re
import sqlite3
import sys

HARNESS = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HARNESS)
if HARNESS not in sys.path:
    sys.path.insert(0, HARNESS)

import board as B
import machine as MC

VALID_STATUSES = {"draft", "active", "paused"}
VALID_STAGE_KINDS = {"metric", "milestone"}
VALID_DIRECTIONS = {"up", "down"}
VALID_SEMANTICS = {"window", "cumulative", "gauge"}
VALID_OPS = {">=", "<=", ">", "<", "=="}
# Looks of a company deck in the 3D HQ. The same lists are in web/src/model/emblem.ts.
VALID_EMBLEMS = ("golf", "scales", "orrery", "film", "music", "chart", "voice", "arena", "beacon")
VALID_ATRIUMS = ("golf", "scales", "orrery", "music", "chart", "voice", "arena", "beacon")
BRANDING = {"emblem": VALID_EMBLEMS, "atrium": VALID_ATRIUMS}
DEFAULT_STALE_HOURS = 48
DEFAULT_WINDOW_DAYS = 14
DEFAULT_GRACE_DAYS = 3
DEFAULT_MAX_ACTIVE_BETS = 2


# --------------------------------------------------------------------------- #
# paths, discovery & time helpers
# --------------------------------------------------------------------------- #
def company_slug(name):
    return MC.company_slug(name)


def goal_path(root, company_or_slug):
    slug = company_slug(company_or_slug)
    return os.path.join(root, "companies", slug, "goal.json") if slug else ""


def _parse_utc(ts):
    if not ts:
        return None
    s = str(ts).strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = _dt.datetime.fromisoformat(s)
        if dt.tzinfo is not None:
            dt = dt.astimezone(_dt.timezone.utc).replace(tzinfo=None)
        return dt
    except ValueError:
        pass
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return _dt.datetime.strptime(s[:19], fmt)
        except ValueError:
            continue
    return None


def _fmt_utc(dt):
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def _active_projects(root):
    pdir = os.path.join(root, "projects")
    if not os.path.isdir(pdir):
        return []
    return [
        d for d in sorted(os.listdir(pdir))
        if os.path.isfile(os.path.join(pdir, d, "project.yaml")) and not B.project_archived(root, d)
    ]


def company_projects(root, company_or_slug, include_gm=True):
    """Return active project names belonging to `company_or_slug`."""
    want = company_slug(company_or_slug)
    out = []
    for pj in _active_projects(root):
        if not include_gm and B.project_field(root, pj, "kind").lower() == "gm":
            continue
        if MC.project_company_slug(root, pj) == want:
            out.append(pj)
    return out


def discover_companies(root):
    """Return sorted list of {'slug', 'name', 'goal_path', 'has_goal'} across workspace."""
    by_slug = {}
    ws_name = B.workspace_name(root) or os.path.basename(os.path.abspath(root))
    for pj in _active_projects(root):
        cname = B.project_company(root, pj) or ws_name
        slug = MC.project_company_slug(root, pj)
        if slug and slug not in by_slug:
            gp = goal_path(root, slug)
            by_slug[slug] = {"slug": slug, "name": cname, "goal_path": gp, "has_goal": os.path.isfile(gp)}
    cdir = os.path.join(root, "companies")
    if os.path.isdir(cdir):
        for d in sorted(os.listdir(cdir)):
            gp = os.path.join(cdir, d, "goal.json")
            if os.path.isfile(gp) and d not in by_slug:
                name = d
                try:
                    data = json.load(open(gp, encoding="utf-8"))
                    if isinstance(data, dict) and data.get("company"):
                        name = str(data["company"])
                except (OSError, ValueError):
                    pass
                by_slug[d] = {"slug": d, "name": name, "goal_path": gp, "has_goal": True}
    return [by_slug[k] for k in sorted(by_slug)]


def load_goal(root, company_or_slug):
    gp = goal_path(root, company_or_slug)
    if not gp or not os.path.isfile(gp):
        return None
    with open(gp, encoding="utf-8") as fh:
        return json.load(fh)


def _look(key, raw):
    """A valid `emblem` / `atrium` value in lower case, or '' for anything else."""
    v = raw.strip().strip("'\"").strip().lower() if isinstance(raw, str) else ""
    return v if v in BRANDING[key] else ""


def company_branding(root):
    """{slug: {emblem?, atrium?}} for companies that choose the look of their 3D HQ deck.

    goal.json (`"emblem"`, `"atrium"`) goes before project.yaml (`emblem:`, `atrium:`), where the first
    project of the company with a valid value wins. A company without a choice is not in the result: the
    front end then derives the look from the company name."""
    out = {}
    for c in discover_companies(root):
        try:
            goal = load_goal(root, c["slug"])
        except (OSError, ValueError):
            goal = None
        goal = goal if isinstance(goal, dict) else {}
        look = {}
        for key in BRANDING:
            v = _look(key, goal.get(key))
            if v:
                look[key] = v
        if len(look) < len(BRANDING):
            for pj in company_projects(root, c["slug"]):
                for key in BRANDING:
                    v = "" if key in look else _look(key, B.project_field(root, pj, key))
                    if v:
                        look[key] = v
        if look:
            out[c["slug"]] = look
    return out


def _split_source(src):
    """Parse 'project/metric_key' (or legacy 'project.metric_key') -> (project, key) or (None, None)."""
    s = str(src or "").strip()
    if "/" in s:
        p, k = s.split("/", 1)
        return (p.strip() or None, k.strip() or None)
    if "." in s:
        p, k = s.split(".", 1)
        return (p.strip() or None, k.strip() or None)
    return None, None


# --------------------------------------------------------------------------- #
# linter
# --------------------------------------------------------------------------- #
def lint_goal_data(root, data, slug_hint=None):
    """Validate parsed goal.json dict. Returns (errors, warnings)."""
    errors, warns = [], []
    if not isinstance(data, dict):
        return ["goal.json root must be a JSON object"], []
    if data.get("version") != 1:
        errors.append(f"version must be 1 (got {data.get('version')!r})")
    comp = str(data.get("company") or "").strip()
    if not comp:
        errors.append("missing non-empty 'company'")
    cslug = company_slug(comp) or company_slug(slug_hint or "")
    if slug_hint and comp and company_slug(comp) != company_slug(slug_hint):
        errors.append(
            f"company {comp!r} (slug {company_slug(comp)!r}) does not match directory {company_slug(slug_hint)!r}"
        )
    status = str(data.get("status") or "draft").strip()
    if status not in VALID_STATUSES:
        errors.append(f"invalid status {status!r} (want: {', '.join(sorted(VALID_STATUSES))})")

    valid_projs = set(company_projects(root, cslug, include_gm=True)) if cslug else set(_active_projects(root))

    stages = data.get("stages")
    if not isinstance(stages, list) or not stages:
        errors.append("stages must be a non-empty list")
        stages = []

    stage_ids = set()
    reqs_by_id = {}
    for i, st in enumerate(stages):
        tag = f"stages[{i}]"
        if not isinstance(st, dict):
            errors.append(f"{tag}: must be an object")
            continue
        sid = str(st.get("id") or "").strip()
        if not sid:
            errors.append(f"{tag}: missing 'id'")
            continue
        if sid in stage_ids:
            errors.append(f"{tag}: duplicate stage id {sid!r}")
        stage_ids.add(sid)
        kind = str(st.get("kind") or "metric").strip()
        if kind not in VALID_STAGE_KINDS:
            errors.append(f"{tag} ({sid}): invalid kind {kind!r}")
        direction = str(st.get("direction") or "up").strip()
        if direction not in VALID_DIRECTIONS:
            errors.append(f"{tag} ({sid}): invalid direction {direction!r}")
        sem = str(st.get("semantics") or "window").strip()
        if sem not in VALID_SEMANTICS:
            errors.append(f"{tag} ({sid}): invalid semantics {sem!r}")
        tgt = st.get("target")
        if not st.get("done") and not st.get("source_tasks"):
            if isinstance(tgt, bool) or not isinstance(tgt, (int, float)):
                errors.append(f"{tag} ({sid}): numeric 'target' is required")
        src = st.get("source")
        if src:
            sp, sk = _split_source(src)
            if not sp or not sk:
                errors.append(f"{tag} ({sid}): source {src!r} must be 'project/metric_key'")
            elif valid_projs and sp not in valid_projs:
                errors.append(f"{tag} ({sid}): source project {sp!r} is not an active project of {comp or cslug!r}")
        elif kind == "metric":
            errors.append(f"{tag} ({sid}): metric stage requires 'source' ('project/metric_key')")
        stasks = st.get("source_tasks")
        if stasks is not None:
            if not isinstance(stasks, dict) or not stasks.get("project") or not isinstance(stasks.get("ids"), list):
                errors.append(f"{tag} ({sid}): source_tasks must be {{project, ids: [...]}}")
            elif valid_projs and stasks["project"] not in valid_projs:
                errors.append(f"{tag} ({sid}): source_tasks.project {stasks['project']!r} not in company")
        wings = st.get("wings") or []
        if not isinstance(wings, list):
            errors.append(f"{tag} ({sid}): wings must be a list")
        else:
            for w in wings:
                if valid_projs and w not in valid_projs:
                    errors.append(f"{tag} ({sid}): wing {w!r} is not an active project of {comp or cslug!r}")
        reqs = st.get("requires") or []
        if not isinstance(reqs, list):
            errors.append(f"{tag} ({sid}): requires must be a list")
            reqs = []
        reqs_by_id[sid] = [str(r) for r in reqs]

    for sid, reqs in reqs_by_id.items():
        for r in reqs:
            if r not in stage_ids:
                errors.append(f"stage {sid!r}: requires unknown stage {r!r}")

    # Cycle check on requires
    visiting, visited = set(), set()

    def _dfs(node):
        if node in visiting:
            return True
        if node in visited:
            return False
        visiting.add(node)
        for nxt in reqs_by_id.get(node, ()):
            if nxt in stage_ids and _dfs(nxt):
                return True
        visiting.remove(node)
        visited.add(node)
        return False

    for sid in stage_ids:
        if _dfs(sid):
            errors.append(f"cycle detected in stage requires involving {sid!r}")
            break

    obj = data.get("objective")
    if not isinstance(obj, dict) or not obj.get("stage"):
        errors.append("objective must be an object with 'stage'")
    elif obj.get("stage") not in stage_ids:
        errors.append(f"objective.stage {obj.get('stage')!r} is not a declared stage id")

    focus = data.get("focus")
    if focus not in (None, "") and focus not in stage_ids:
        errors.append(f"focus {focus!r} is not a declared stage id")

    for i, c in enumerate(data.get("constraints") or []):
        tag = f"constraints[{i}]"
        if not isinstance(c, dict) or not c.get("id"):
            errors.append(f"{tag}: must be an object with 'id'")
            continue
        sp, sk = _split_source(c.get("source"))
        if not sp or not sk:
            errors.append(f"{tag} ({c['id']}): source must be 'project/metric_key'")
        elif valid_projs and sp not in valid_projs:
            errors.append(f"{tag} ({c['id']}): source project {sp!r} not in company")
        if "max" not in c and "min" not in c:
            errors.append(f"{tag} ({c['id']}): must declare 'max' or 'min'")

    # Only the look of the 3D HQ depends on these, so a typo must not block the Goal Engine.
    for key, valid in BRANDING.items():
        if data.get(key) not in (None, "") and not _look(key, data[key]):
            warns.append(f"unknown {key} {data[key]!r} — the 3D HQ ignores it (want: {', '.join(valid)})")

    if status == "draft":
        warns.append("goal is in 'draft' status — review targets and run `dais goal activate`")
    return errors, warns


def lint_goal(root, company_or_slug):
    gp = goal_path(root, company_or_slug)
    if not gp or not os.path.isfile(gp):
        return [f"no goal.json at {gp or company_or_slug}"], []
    try:
        data = json.load(open(gp, encoding="utf-8"))
    except (OSError, ValueError) as ex:
        return [f"invalid JSON in {gp}: {ex}"], []
    return lint_goal_data(root, data, slug_hint=company_slug(company_or_slug))


# --------------------------------------------------------------------------- #
# bootstrap draft goal.json from CONTEXT.md + project.yaml + metrics.json
# --------------------------------------------------------------------------- #
def init_draft(root, company, force=False):
    """Bootstrap a draft companies/<slug>/goal.json from existing wings & metrics.json.
    Never auto-activates. Flags potential conflicts against companies/<slug>/CONTEXT.md."""
    slug = company_slug(company)
    if not slug:
        raise ValueError("company name is required")
    gp = goal_path(root, slug)
    if os.path.isfile(gp) and not force:
        raise ValueError(f"{gp} already exists (pass --force to overwrite)")

    wings = company_projects(root, slug, include_gm=False)
    ctx_path = os.path.join(root, "companies", slug, "CONTEXT.md")
    ctx_text = ""
    if os.path.isfile(ctx_path):
        try:
            ctx_text = open(ctx_path, encoding="utf-8").read()
        except OSError:
            pass

    # Detect explicit "NO <phrase>" / "Do NOT offer <phrase>" prohibitions in CONTEXT.md
    # to warn on stale metric labels that contradict current company rules.
    prohibitions = []
    for m in re.finditer(r"(?i)\b(?:NO|Do NOT offer|never pitch)\s+([a-z][a-z0-9 /&'-]{3,45})", ctx_text):
        phrase = re.split(r"(?i)\b(?:on|in|for|via|to|with|from|at|or|and)\b|[.,;:()]", m.group(1))[0].strip(" -/")
        if len(phrase) >= 4:
            prohibitions.append(phrase.lower())

    stages = []
    warnings = []
    seen_ids = set()
    for pj in wings:
        pm = B.read_project_metrics(root, pj)
        if not pm:
            continue
        for it in pm.get("items") or []:
            k = str(it.get("key") or "").strip()
            if not k:
                continue
            has_num = isinstance(it.get("numeric"), (int, float)) and not isinstance(it.get("numeric"), bool)
            if not (it.get("headline") or has_num):
                continue
            sid = re.sub(r"[^a-z0-9_]+", "_", k.lower()).strip("_") or "metric"
            if sid in seen_ids:
                sid = f"{re.sub(r'[^a-z0-9]+', '_', pj.lower())}_{sid}"
            seen_ids.add(sid)
            label = str(it.get("label") or k)
            ll = label.lower()
            for ph in prohibitions:
                if ph in ll:
                    warnings.append(
                        f"possible conflict: metric {pj}/{k} ('{label}') may clash with CONTEXT.md rule ('NO {ph}')"
                    )
            if not has_num:
                warnings.append(f"unmeasured metric: {pj}/{k} has no explicit numeric value yet")
            stages.append({
                "id": sid,
                "label": label,
                "kind": "metric",
                "source": f"{pj}/{k}",
                "target": 10,
                "direction": "up",
                "semantics": "window",
                "wings": [pj],
            })

    if not stages:
        stages.append({
            "id": "primary_milestone",
            "label": "Primary Milestone (replace with real target)",
            "kind": "milestone",
            "target": 1,
            "done": False,
            "wings": wings[:2] if wings else [],
        })
        warnings.append("no metrics.json items found — seeded placeholder milestone stage")

    # Resolve canonical display name from project.yaml if present
    display_name = company
    for pj in wings:
        pc = B.project_company(root, pj)
        if pc and company_slug(pc) == slug:
            display_name = pc
            break

    draft = {
        "version": 1,
        "company": display_name,
        "status": "draft",
        "objective": {
            "name": stages[-1]["label"],
            "stage": stages[-1]["id"],
        },
        "stages": stages,
        "constraints": [],
        "gm": {
            "max_active_bets": DEFAULT_MAX_ACTIVE_BETS,
            "default_window_days": DEFAULT_WINDOW_DAYS,
            "grace_days": DEFAULT_GRACE_DAYS,
        },
    }
    os.makedirs(os.path.dirname(gp), exist_ok=True)
    with open(gp, "w", encoding="utf-8") as fh:
        json.dump(draft, fh, indent=2)
        fh.write("\n")
    return {"path": gp, "goal": draft, "warnings": warnings}


def activate_goal(root, company):
    errs, _ = lint_goal(root, company)
    if errs:
        raise ValueError("cannot activate invalid goal.json:\n  " + "\n  ".join(errs))
    gp = goal_path(root, company)
    data = json.load(open(gp, encoding="utf-8"))
    data["status"] = "active"
    with open(gp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2)
        fh.write("\n")
    return {"path": gp, "company": data.get("company"), "status": "active"}


# --------------------------------------------------------------------------- #
# read-only telemetry lookup (strictly explicit numeric, never regex-parsed)
# --------------------------------------------------------------------------- #
def latest_observation(conn, root, source):
    """Return {'num_value', 'raw_value', 'n', 'unit', 'observed_at', 'source'} or None.
    Reads metric_samples first; falls back to metrics.json ONLY when explicit numeric is present."""
    pj, key = _split_source(source)
    if not pj or not key:
        return None
    try:
        row = conn.execute(
            "SELECT raw_value, num_value, n, unit, observed_at, source FROM metric_samples "
            "WHERE project=? AND metric_key=? ORDER BY observed_at DESC, id DESC LIMIT 1",
            (pj, key),
        ).fetchone()
        if row is not None:
            return {
                "num_value": float(row["num_value"]),
                "raw_value": row["raw_value"],
                "n": row["n"],
                "unit": row["unit"],
                "observed_at": row["observed_at"],
                "source": row["source"],
            }
    except sqlite3.Error:
        pass
    pm = B.read_project_metrics(root, pj)
    if pm:
        for it in pm.get("items") or []:
            if str(it.get("key") or "") == key:
                num = it.get("numeric")
                if isinstance(num, (int, float)) and not isinstance(num, bool):
                    return {
                        "num_value": float(num),
                        "raw_value": str(it.get("value", "")),
                        "n": it.get("n") if isinstance(it.get("n"), int) and not isinstance(it.get("n"), bool) else None,
                        "unit": it.get("unit"),
                        "observed_at": it.get("observed_at") or pm.get("updated_at"),
                        "source": "metrics.json",
                    }
    return None


def _spawned_leaf_done(conn, tid):
    """True if tid is 'done' AND all its spawned_from descendants are 'done'."""
    row = conn.execute("SELECT status FROM tasks WHERE id=?", (tid,)).fetchone()
    if not row or row["status"] != "done":
        return False
    try:
        seen = {tid}
        queue = [tid]
        while queue:
            cur = queue.pop(0)
            for (cid,) in conn.execute(
                "SELECT child_id FROM task_links WHERE parent_id=? AND rel='spawned_from'", (cur,)
            ).fetchall():
                if cid in seen:
                    continue
                seen.add(cid)
                crow = conn.execute("SELECT status FROM tasks WHERE id=?", (cid,)).fetchone()
                if not crow or crow["status"] != "done":
                    return False
                queue.append(cid)
    except sqlite3.Error:
        pass
    return True


def _founder_gates_for_projects(conn, root, projects, now_dt):
    gates = []
    for pj in projects:
        try:
            mp = MC.machine_for(root, pj)
            if not os.path.isfile(mp):
                continue
            m = MC.load(mp)
        except Exception:
            continue
        rows = conn.execute(
            "SELECT id, title, status, priority, updated_at FROM tasks "
            "WHERE project=? AND status NOT IN ('done','cancelled') ORDER BY id",
            (pj,),
        ).fetchall()
        for r in rows:
            if MC.band_of(m, r["status"]) == "NEEDS YOU":
                ts = _parse_utc(r["updated_at"])
                age_h = round(max(0.0, (now_dt - ts).total_seconds() / 3600.0), 1) if ts else None
                gates.append({
                    "id": r["id"],
                    "project": pj,
                    "title": r["title"],
                    "status": r["status"],
                    "priority": r["priority"],
                    "age_hours": age_h,
                })
    return gates


# --------------------------------------------------------------------------- #
# deterministic diagnosis (0-token, read-only)
# --------------------------------------------------------------------------- #
def diagnose(conn, root, company_or_slug, now=None):
    """Evaluate a company's goal.json against live metric_samples and open founder gates.
    Always read-only; returns a structured diagnosis dict."""
    data = load_goal(root, company_or_slug)
    if data is None:
        raise ValueError(f"no goal.json for {company_or_slug!r}")
    now_dt = _parse_utc(now) or _parse_utc(B.utc_now())
    comp_name = str(data.get("company") or company_or_slug)
    slug = company_slug(comp_name)
    stale_hours = float((data.get("gm") or {}).get("stale_hours") or DEFAULT_STALE_HOURS)

    # 1. Constraints
    constraints_out = []
    hard_breaches = []
    unmeasured_hard = []
    for c in data.get("constraints") or []:
        obs = latest_observation(conn, root, c.get("source"))
        hard = bool(c.get("hard", False))
        val = obs["num_value"] if obs else None
        status = "unmeasured"
        if val is not None:
            ok = True
            if "max" in c and c["max"] is not None and val > float(c["max"]):
                ok = False
            if "min" in c and c["min"] is not None and val < float(c["min"]):
                ok = False
            status = "ok" if ok else "breached"
        entry = {
            "id": c.get("id"),
            "label": c.get("label") or c.get("id"),
            "source": c.get("source"),
            "value": val,
            "max": c.get("max"),
            "min": c.get("min"),
            "unit": c.get("unit"),
            "hard": hard,
            "status": status,
            "observed_at": obs["observed_at"] if obs else None,
        }
        constraints_out.append(entry)
        if hard and status == "breached":
            hard_breaches.append(entry)
        elif hard and status == "unmeasured":
            unmeasured_hard.append(entry)

    # 2. Stages
    stages_out = []
    by_id = {}
    for st in data.get("stages") or []:
        sid = st["id"]
        kind = st.get("kind") or "metric"
        direction = st.get("direction") or "up"
        target = st.get("target")
        wings = list(st.get("wings") or [])
        obs = None
        current = None
        status = "unmeasured"
        progress = 0.0
        stale = False

        if kind == "milestone" and st.get("done") is True:
            current = float(target) if isinstance(target, (int, float)) else 1.0
            progress = 1.0
            status = "met"
        elif kind == "milestone" and isinstance(st.get("source_tasks"), dict):
            ids = list(st["source_tasks"].get("ids") or [])
            done_n = sum(1 for tid in ids if _spawned_leaf_done(conn, tid))
            current = float(done_n)
            target = float(len(ids)) if ids else 1.0
            progress = min(1.0, current / target) if target > 0 else 1.0
            status = "met" if progress >= 1.0 else "in_progress"
        elif st.get("source"):
            obs = latest_observation(conn, root, st["source"])
            if obs is not None:
                current = obs["num_value"]
                obs_dt = _parse_utc(obs.get("observed_at"))
                if obs_dt and (now_dt - obs_dt).total_seconds() > stale_hours * 3600.0:
                    stale = True
                tgt_f = float(target) if isinstance(target, (int, float)) else 1.0
                if direction == "up":
                    progress = max(0.0, min(1.0, (current / tgt_f) if tgt_f > 0 else 0.0))
                    met = current >= tgt_f
                else:
                    met = current <= tgt_f
                    progress = 1.0 if met else (max(0.0, min(1.0, tgt_f / current)) if current > 0 else 0.0)
                # Stale data NEVER counts as met (prevents a year-old sample from silencing GM)
                status = "stale" if stale else ("met" if met else "in_progress")
            else:
                status = "unmeasured"
                progress = 0.0
        else:
            # Manual milestone with done=False
            current = 0.0
            target = float(target) if isinstance(target, (int, float)) else 1.0
            progress = 0.0
            status = "in_progress"

        rec = {
            "id": sid,
            "label": st.get("label") or sid,
            "kind": kind,
            "source": st.get("source"),
            "current": current,
            "target": target,
            "direction": direction,
            "semantics": st.get("semantics") or "window",
            "progress": round(progress, 4),
            "status": status,
            "stale": stale,
            "observed_at": obs["observed_at"] if obs else None,
            "requires": list(st.get("requires") or []),
            "wings": wings,
        }
        stages_out.append(rec)
        by_id[sid] = rec

    # 3. Pick target stage (founder focus override or first unmet stage whose requires are met)
    obj_id = (data.get("objective") or {}).get("stage")
    obj_stage = by_id.get(obj_id)
    focus_id = data.get("focus") or None
    target_stage = None
    if focus_id and focus_id in by_id:
        target_stage = by_id[focus_id]
    else:
        for st in stages_out:
            if st["status"] == "met":
                continue
            if all(by_id.get(r, {}).get("status") == "met" for r in st["requires"]):
                target_stage = st
                break
        if target_stage is None:
            for st in stages_out:
                if st["status"] != "met":
                    target_stage = st
                    break

    # 4. Check founder gates across the company's wings
    all_wings = company_projects(root, slug, include_gm=True)
    all_gates = _founder_gates_for_projects(conn, root, all_wings, now_dt)
    target_wings = set(target_stage["wings"]) if target_stage else set()
    gm_wings = {pj for pj in all_wings if B.project_field(root, pj, "kind").lower() == "gm"}
    blocking_gates = [g for g in all_gates if g["project"] in (target_wings | gm_wings)]

    # 5. Classify diagnosis kind
    if hard_breaches:
        diag_kind = "constraint_breach"
        reason = "hard constraint breached: " + ", ".join(b["label"] for b in hard_breaches)
    elif focus_id and target_stage and target_stage["status"] == "met":
        diag_kind = "goal_met"
        reason = f"focused stage '{target_stage['label']}' is already met ({target_stage['current']} / {target_stage['target']})"
    elif obj_stage and obj_stage["status"] == "met" and not (focus_id and target_stage and target_stage["status"] != "met"):
        if unmeasured_hard:
            diag_kind = "unmeasured"
            reason = "hard constraint(s) unmeasured: " + ", ".join(u["label"] for u in unmeasured_hard)
        else:
            diag_kind = "goal_met"
            reason = f"objective '{obj_stage['label']}' reached target ({obj_stage['current']} / {obj_stage['target']})"
    elif blocking_gates:
        diag_kind = "waiting_on_founder"
        top = blocking_gates[0]
        reason = f"founder gate waiting on bottleneck/GM wing: {top['project']}/{top['id']} [{top['status']}] {top['title']}"
    elif target_stage and target_stage["status"] == "unmeasured":
        diag_kind = "unmeasured"
        reason = f"stage '{target_stage['label']}' ({target_stage['source']}) has no explicit numeric samples yet — instrument telemetry first"
    elif target_stage and target_stage["status"] == "stale":
        diag_kind = "unmeasured"
        reason = f"stage '{target_stage['label']}' ({target_stage['source']}) telemetry is stale (last observed {target_stage['observed_at']}) — refresh metrics first"
    elif target_stage:
        diag_kind = "bottleneck"
        reason = f"earliest unmet stage '{target_stage['label']}' ({target_stage['current']} / {target_stage['target']})"
    else:
        diag_kind = "goal_met"
        reason = "all declared stages met"

    # Overall progress: objective progress if > 0, else average across stages
    if obj_stage and obj_stage["progress"] > 0:
        progress_pct = round(obj_stage["progress"] * 100.0, 1)
    elif stages_out:
        progress_pct = round((sum(s["progress"] for s in stages_out) / len(stages_out)) * 100.0, 1)
    else:
        progress_pct = 0.0

    # Active / recent bets in company's GM wing(s)
    bets_summary = _company_bets(conn, root, slug)

    return {
        "company": comp_name,
        "slug": slug,
        "status": data.get("status") or "draft",
        "ts": _fmt_utc(now_dt),
        "objective": {
            "name": (data.get("objective") or {}).get("name") or (obj_stage["label"] if obj_stage else ""),
            "stage": obj_id,
            "horizon": (data.get("objective") or {}).get("horizon"),
            "current": obj_stage["current"] if obj_stage else None,
            "target": obj_stage["target"] if obj_stage else None,
            "progress_pct": progress_pct,
        },
        "kind": diag_kind,
        "reason": reason,
        "bottleneck_stage": target_stage["id"] if target_stage else None,
        "bottleneck_label": target_stage["label"] if target_stage else None,
        "bottleneck_wings": target_stage["wings"] if target_stage else [],
        "focus_override": focus_id,
        "waiting_on_founder": blocking_gates,
        "all_founder_gates": all_gates,
        "constraints_ok": (not hard_breaches) and (not unmeasured_hard),
        "unmeasured_hard_constraints": [u["id"] for u in unmeasured_hard],
        "constraints": constraints_out,
        "stages": stages_out,
        "bets": bets_summary,
    }


def _company_bets(conn, root, slug):
    gm_wings = [pj for pj in company_projects(root, slug, include_gm=True)
                if B.project_field(root, pj, "kind").lower() == "gm"]
    if not gm_wings:
        return {"active": [], "waiting": [], "recent_closed": []}
    have = {r[1] for r in conn.execute("PRAGMA table_info(tasks)")}
    extra = ", meta, verdict" if ("meta" in have and "verdict" in have) else ""
    ph = ",".join("?" * len(gm_wings))
    rows = conn.execute(
        f"SELECT id, project, title, status, priority, updated_at{extra} "
        f"FROM tasks WHERE project IN ({ph}) ORDER BY updated_at DESC",
        gm_wings,
    ).fetchall()
    active, waiting, closed = [], [], []
    for r in rows:
        meta = MC.parse_meta(r["meta"]) if "meta" in r.keys() else {}
        verdict = None
        if "verdict" in r.keys() and r["verdict"]:
            try:
                verdict = json.loads(r["verdict"])
            except (ValueError, TypeError):
                verdict = None
        item = {
            "id": r["id"],
            "project": r["project"],
            "title": r["title"],
            "status": r["status"],
            "target_stage": meta.get("target_stage"),
            "target_metric": meta.get("target_metric"),
            "window_days": meta.get("window_days"),
            "verdict": verdict.get("verdict") if isinstance(verdict, dict) else None,
            "updated_at": r["updated_at"],
        }
        if r["status"] in ("active", "measuring", "scoring"):
            active.append(item)
        elif r["status"] in ("proposed", "proposal_review", "verdict_review", "deferred"):
            waiting.append(item)
        else:
            closed.append(item)
    return {"active": active, "waiting": waiting, "recent_closed": closed[:10]}


# --------------------------------------------------------------------------- #
# read-only bet checks for gm.machine.json (called via `verify:` system edges)
# --------------------------------------------------------------------------- #
def _spawned_descendants(conn, tid):
    """Return all spawned_from descendant task ids (excluding tid)."""
    seen = {tid}
    queue = [tid]
    out = []
    try:
        while queue:
            cur = queue.pop(0)
            for (cid,) in conn.execute(
                "SELECT child_id FROM task_links WHERE parent_id=? AND rel='spawned_from' ORDER BY id",
                (cur,),
            ).fetchall():
                if cid in seen:
                    continue
                seen.add(cid)
                out.append(cid)
                queue.append(cid)
    except sqlite3.Error:
        pass
    return out


def _leaf_tasks(conn, tid):
    """If tid spawned follow-up tasks (e.g. proposal -> [impl]), return the leaf descendants; else [tid]."""
    desc = _spawned_descendants(conn, tid)
    if not desc:
        return [tid]
    # Leaves are descendants that themselves have no spawned_from children
    leaves = []
    for d in desc:
        has_kid = conn.execute(
            "SELECT 1 FROM task_links WHERE parent_id=? AND rel='spawned_from' LIMIT 1", (d,)
        ).fetchone()
        if not has_kid:
            leaves.append(d)
    return leaves or desc


def _ever_entered(conn, tid, target_states):
    """True if `tid` is currently in any of `target_states` OR ever transitioned into one in task_events."""
    want = set(target_states)
    row = conn.execute("SELECT status FROM tasks WHERE id=?", (tid,)).fetchone()
    if row and row["status"] in want:
        return True
    try:
        ph = ",".join("?" * len(want))
        ev = conn.execute(
            f"SELECT 1 FROM task_events WHERE task_id=? AND to_state IN ({ph}) LIMIT 1",
            [tid, *sorted(want)],
        ).fetchone()
        return ev is not None
    except sqlite3.Error:
        return False


def _bet_children_with_specs(conn, tid):
    """Return [(child_id, ready_when_list), ...] for a bet's part_of children."""
    task = MC.task_row(conn, tid)
    if not task:
        return []
    meta = MC.parse_meta(task["meta"] if "meta" in task.keys() else None)
    plan = meta.get("planned_tasks") if isinstance(meta.get("planned_tasks"), list) else []
    kids = [
        r[0] for r in conn.execute(
            "SELECT child_id FROM task_links WHERE parent_id=? AND rel='part_of' ORDER BY id",
            (tid,),
        ).fetchall()
    ]
    out = []
    for i, cid in enumerate(kids):
        rw = ["done"]
        if i < len(plan) and isinstance(plan[i], dict) and isinstance(plan[i].get("ready_when"), list) and plan[i]["ready_when"]:
            rw = list(plan[i]["ready_when"])
        out.append((cid, rw))
    return out


def check_launched(conn, tid):
    """True iff the bet has >= 1 part_of child and every child (following spawned_from leaves)
    has entered one of its ready_when states (read-only)."""
    pairs = _bet_children_with_specs(conn, tid)
    if not pairs:
        return False
    for cid, rw in pairs:
        leaves = _leaf_tasks(conn, cid)
        if not all(_ever_entered(conn, leaf, rw) for leaf in leaves):
            return False
    return True


def check_broken(conn, tid):
    """True iff any part_of child (or its spawned_from leaf) reached 'cancelled' BEFORE ever
    entering any of its ready_when states (read-only)."""
    pairs = _bet_children_with_specs(conn, tid)
    for cid, rw in pairs:
        leaves = _leaf_tasks(conn, cid)
        for leaf in leaves:
            row = conn.execute("SELECT status FROM tasks WHERE id=?", (leaf,)).fetchone()
            if row and row["status"] == "cancelled" and not _ever_entered(conn, leaf, rw):
                return True
    return False


def _measuring_bounds(conn, tid):
    """Derive (first_start_dt, latest_start_dt, end_dt, window_days, grace_days) from task_events."""
    task = MC.task_row(conn, tid)
    if not task:
        return None
    meta = MC.parse_meta(task["meta"] if "meta" in task.keys() else None)
    w_days = float(meta.get("window_days") or DEFAULT_WINDOW_DAYS)
    g_days = float(meta.get("grace_days") if meta.get("grace_days") is not None else DEFAULT_GRACE_DAYS)
    try:
        rows = conn.execute(
            "SELECT at FROM task_events WHERE task_id=? AND to_state='measuring' ORDER BY id ASC",
            (tid,),
        ).fetchall()
    except sqlite3.Error:
        rows = []
    if not rows:
        return None
    first_dt = _parse_utc(rows[0]["at"])
    latest_dt = _parse_utc(rows[-1]["at"])
    if not first_dt or not latest_dt:
        return None
    end_dt = latest_dt + _dt.timedelta(days=w_days)
    return first_dt, latest_dt, end_dt, w_days, g_days


def check_window(conn, tid, now=None):
    """True iff now >= end AND (a metric sample exists at/after end OR grace_days elapsed)."""
    bounds = _measuring_bounds(conn, tid)
    if not bounds:
        return False
    _, _, end_dt, _, grace_days = bounds
    now_dt = _parse_utc(now) or _parse_utc(B.utc_now())
    if now_dt < end_dt:
        return False
    if now_dt >= end_dt + _dt.timedelta(days=grace_days):
        return True
    task = MC.task_row(conn, tid)
    meta = MC.parse_meta(task["meta"] if task and "meta" in task.keys() else None)
    pj, key = _split_source(meta.get("target_metric"))
    if not pj or not key:
        return True
    try:
        row = conn.execute(
            "SELECT 1 FROM metric_samples WHERE project=? AND metric_key=? AND observed_at >= ? LIMIT 1",
            (pj, key, _fmt_utc(end_dt)),
        ).fetchone()
        return row is not None
    except sqlite3.Error:
        return False


# --------------------------------------------------------------------------- #
# equal-window closed-loop bet scoring (read-only)
# --------------------------------------------------------------------------- #
def _eval_threshold(val, spec):
    """Evaluate a strict {op, value} threshold dict against `val`. Bare scalars are ignored
    (rejected at submit) so kill_if/scale_if can never silently invert."""
    if val is None or not isinstance(spec, dict):
        return None
    op, tgt = spec.get("op"), spec.get("value")
    if op not in VALID_OPS or not MC._is_finite_num(tgt):
        return None
    tgt = float(tgt)
    return {">=": val >= tgt, "<=": val <= tgt, ">": val > tgt, "<": val < tgt, "==": val == tgt}[op]


def _window_samples(conn, pj, key, start_dt, end_dt):
    try:
        rows = conn.execute(
            "SELECT num_value, n, observed_at FROM metric_samples "
            "WHERE project=? AND metric_key=? AND observed_at >= ? AND observed_at <= ? "
            "ORDER BY observed_at ASC, id ASC",
            (pj, key, _fmt_utc(start_dt), _fmt_utc(end_dt)),
        ).fetchall()
        return [dict(r) for r in rows]
    except sqlite3.Error:
        return []


def _latest_in_range(conn, pj, key, lo_dt, hi_dt):
    try:
        row = conn.execute(
            "SELECT num_value, n, observed_at FROM metric_samples "
            "WHERE project=? AND metric_key=? AND observed_at >= ? AND observed_at <= ? "
            "ORDER BY observed_at DESC, id DESC LIMIT 1",
            (pj, key, _fmt_utc(lo_dt), _fmt_utc(hi_dt)),
        ).fetchone()
        return dict(row) if row else None
    except sqlite3.Error:
        return None


def _earliest_in_range(conn, pj, key, lo_dt, hi_dt):
    try:
        row = conn.execute(
            "SELECT num_value, n, observed_at FROM metric_samples "
            "WHERE project=? AND metric_key=? AND observed_at >= ? AND observed_at <= ? "
            "ORDER BY observed_at ASC, id ASC LIMIT 1",
            (pj, key, _fmt_utc(lo_dt), _fmt_utc(hi_dt)),
        ).fetchone()
        return dict(row) if row else None
    except sqlite3.Error:
        return None


def _resolve_metric_direction(root, project, meta, norm_metric):
    """Determine 'up' | 'down' from bet meta, falling back to matching stage in goal.json."""
    if meta.get("direction") in VALID_DIRECTIONS:
        return meta["direction"]
    slug = MC.project_company_slug(root, project)
    data = load_goal(root, slug) if slug else None
    if isinstance(data, dict):
        tstage = meta.get("target_stage")
        for st in data.get("stages") or []:
            if not isinstance(st, dict):
                continue
            if (tstage and st.get("id") == tstage) or (
                norm_metric and MC.normalize_metric_key(st.get("source")) == norm_metric
            ):
                if st.get("direction") in VALID_DIRECTIONS:
                    return st["direction"]
    return "up"


def score_bet(conn, root, tid, now=None):
    """Compute equal-window baseline vs measurement delta, sample size check, confound overlap,
    and direction-aware suggested verdict (`worked|flat|hurt|inconclusive`). Strictly read-only."""
    task = MC.task_row(conn, tid)
    if not task:
        raise ValueError(f"no such task: {tid}")
    meta = MC.parse_meta(task["meta"] if "meta" in task.keys() else None)
    tmetric = MC.normalize_metric_key(meta.get("target_metric")) or str(meta.get("target_metric") or "").strip()
    pj, key = _split_source(tmetric)
    semantics = str(meta.get("semantics") or "window").strip()
    direction = _resolve_metric_direction(root, task["project"], meta, tmetric)
    min_sample = meta.get("min_sample")
    scale_if = meta.get("scale_if")
    kill_if = meta.get("kill_if")
    now_dt = _parse_utc(now) or _parse_utc(B.utc_now())
    bounds = _measuring_bounds(conn, tid)
    if not bounds:
        return {
            "task_id": tid,
            "target_metric": tmetric,
            "semantics": semantics,
            "direction": direction,
            "suggested_verdict": "inconclusive",
            "reason": "bet has not entered 'measuring' state yet",
        }
    first_start, latest_start, end_dt, window_days, grace_days = bounds
    span = end_dt - first_start
    span_secs = max(1.0, span.total_seconds())
    base_start = first_start - span
    base_end = first_start - _dt.timedelta(seconds=1)
    meas_cutoff = end_dt + _dt.timedelta(days=grace_days)
    close_lead = min(_dt.timedelta(hours=24), span * 0.2)
    boundary_skew = max(_dt.timedelta(days=2), span * 0.25)

    baseline = None
    actual = None
    sample_n = None
    base_samples = []
    meas_samples = []
    partial_window = now_dt < end_dt

    if pj and key and not partial_window:
        base_samples = _window_samples(conn, pj, key, base_start, base_end)
        meas_samples = _window_samples(conn, pj, key, first_start, meas_cutoff)
        if semantics == "cumulative":
            # Require bounded-age boundary samples & normalize both spans to exact duration `span`
            # so constant growth produces delta=0 whether scored promptly, late, or after extend.
            b0 = _latest_in_range(conn, pj, key, base_start - boundary_skew, base_start)
            b1 = _latest_in_range(conn, pj, key, first_start - boundary_skew, first_start)
            m1 = (
                _earliest_in_range(conn, pj, key, end_dt, meas_cutoff)
                or _latest_in_range(conn, pj, key, end_dt - close_lead, end_dt)
            )
            if b0 and b1:
                t0, t1 = _parse_utc(b0["observed_at"]), _parse_utc(b1["observed_at"])
                if t0 and t1 and t1 > t0:
                    baseline = (float(b1["num_value"]) - float(b0["num_value"])) * (
                        span_secs / (t1 - t0).total_seconds()
                    )
            if b1 and m1:
                t1, tm = _parse_utc(b1["observed_at"]), _parse_utc(m1["observed_at"])
                if t1 and tm and tm > t1:
                    actual = (float(m1["num_value"]) - float(b1["num_value"])) * (
                        span_secs / (tm - t1).total_seconds()
                    )
                    if isinstance(m1.get("n"), int) and isinstance(b1.get("n"), int) and m1["n"] >= b1["n"]:
                        sample_n = m1["n"] - b1["n"]
                    elif isinstance(m1.get("n"), int):
                        sample_n = m1["n"]
        elif semantics == "gauge":
            if base_samples:
                baseline = sum(float(s["num_value"]) for s in base_samples) / len(base_samples)
            # Require at least one sample near/after end_dt (prevents 12h-only sample from scoring)
            end_obs = [s for s in meas_samples if s["observed_at"] >= _fmt_utc(end_dt - close_lead)]
            if end_obs:
                actual = sum(float(s["num_value"]) for s in meas_samples) / len(meas_samples)
                pick_n = end_obs[-1].get("n")
                sample_n = pick_n if isinstance(pick_n, int) else None
        else:  # window — require close-of-window sample and read ONLY that scored sample's `n`
            if base_samples:
                baseline = float(base_samples[-1]["num_value"])
            post = [s for s in meas_samples if s["observed_at"] >= _fmt_utc(end_dt)]
            near = [s for s in meas_samples if s["observed_at"] >= _fmt_utc(end_dt - close_lead)]
            pick = post[0] if post else (near[-1] if near else None)
            if pick is not None:
                actual = float(pick["num_value"])
                sample_n = pick["n"] if isinstance(pick.get("n"), int) else None

    delta_abs = (actual - baseline) if (actual is not None and baseline is not None) else None
    delta_pct = (round((delta_abs / abs(baseline)) * 100.0, 2)
                 if (delta_abs is not None and baseline not in (None, 0)) else None)
    improved_delta = (delta_abs if direction == "up" else (-delta_abs if delta_abs is not None else None))
    improved_pct = (delta_pct if direction == "up" else (-delta_pct if delta_pct is not None else None))

    # Check confound: any other bet in same project with same normalized target_metric overlapping [first_start, end_dt]
    confounded_by = []
    if tmetric:
        try:
            others = conn.execute(
                "SELECT id, meta FROM tasks WHERE project=? AND id<>? AND meta IS NOT NULL",
                (task["project"], tid),
            ).fetchall()
            for r in others:
                om = MC.parse_meta(r["meta"])
                if MC.normalize_metric_key(om.get("target_metric")) != tmetric:
                    continue
                ob = _measuring_bounds(conn, r["id"])
                if not ob:
                    continue
                o_start, _, o_end, _, _ = ob
                if o_start <= end_dt and o_end >= first_start:
                    confounded_by.append(r["id"])
        except sqlite3.Error:
            pass

    # Verdict logic (direction-aware, fail-closed on partial window, missing end telemetry, low n, confounding)
    min_n_ok = True
    if MC._is_finite_num(min_sample) and float(min_sample) > 0:
        min_n_ok = (sample_n is not None and float(sample_n) >= float(min_sample))

    if partial_window:
        elapsed_d = max(0.0, (now_dt - first_start).total_seconds() / 86400.0)
        target_d = span_secs / 86400.0
        verdict = "inconclusive"
        reason = f"partial measurement window ({elapsed_d:.1f}d elapsed < {target_d:.1f}d target)"
    elif actual is None:
        verdict = "inconclusive"
        reason = "missing end-of-window numeric telemetry"
    elif not min_n_ok:
        verdict = "inconclusive"
        reason = f"sample size n={sample_n} below min_sample={min_sample}"
    else:
        eval_val = delta_abs if (baseline is not None and semantics == "cumulative") else actual
        hit_scale = _eval_threshold(eval_val, scale_if)
        hit_kill = _eval_threshold(eval_val, kill_if)
        if hit_kill is True:
            verdict = "hurt" if (improved_delta is not None and improved_delta < 0) else "flat"
            reason = f"met kill_if threshold ({kill_if}) with value={round(eval_val, 4)}"
        elif hit_scale is True:
            verdict = "worked"
            reason = f"met scale_if threshold ({scale_if}) with value={round(eval_val, 4)}"
        elif delta_abs is not None and baseline not in (None, 0):
            if improved_pct is not None and improved_pct <= -10.0:
                verdict = "hurt"
                reason = f"metric moved {delta_pct:+.2f}% vs baseline (direction={direction})"
            elif improved_pct is not None and improved_pct >= 10.0:
                verdict = "worked"
                reason = f"metric moved {delta_pct:+.2f}% vs baseline (direction={direction})"
            else:
                verdict = "flat"
                reason = f"metric delta {delta_pct:+.2f}% within noise band (direction={direction})"
        else:
            verdict = "inconclusive"
            reason = "missing pre-launch baseline and explicit scale_if/kill_if threshold"

    if confounded_by and verdict == "worked":
        verdict = "inconclusive"
        reason = f"confounded by overlapping bet(s) {', '.join(confounded_by)} (raw signal: {reason})"

    return {
        "task_id": tid,
        "title": task["title"],
        "status": task["status"],
        "target_metric": tmetric,
        "semantics": semantics,
        "direction": direction,
        "window_days": window_days,
        "effective_days": round(span_secs / 86400.0, 2),
        "baseline_window": [_fmt_utc(base_start), _fmt_utc(base_end)],
        "measure_window": [_fmt_utc(first_start), _fmt_utc(end_dt)],
        "baseline": round(baseline, 4) if baseline is not None else None,
        "actual": round(actual, 4) if actual is not None else None,
        "delta_abs": round(delta_abs, 4) if delta_abs is not None else None,
        "delta_pct": delta_pct,
        "sample_n": sample_n,
        "min_sample": min_sample,
        "baseline_samples": len(base_samples),
        "measure_samples": len(meas_samples),
        "scale_if": scale_if,
        "kill_if": kill_if,
        "confounded": bool(confounded_by),
        "confounded_by": confounded_by,
        "suggested_verdict": verdict,
        "reason": reason,
    }


# --------------------------------------------------------------------------- #
# GM wake_key (0-token cadence suppression) & wing prompt banner
# --------------------------------------------------------------------------- #
def wake_key(conn, root, project, now=None):
    """Return an opaque diagnosis hash when the GM wing should wake, or '' to stay asleep."""
    slug = MC.project_company_slug(root, project)
    if not slug:
        return ""
    data = load_goal(root, slug)
    if not data or data.get("status") != "active":
        return ""
    # Suppress if a bet is already waiting on founder or ready for reactive scoring
    waiting = conn.execute(
        "SELECT COUNT(*) FROM tasks WHERE project=? AND status IN ('proposal_review','verdict_review','scoring')",
        (project,),
    ).fetchone()[0]
    if waiting > 0:
        return ""
    max_active = int((data.get("gm") or {}).get("max_active_bets") or DEFAULT_MAX_ACTIVE_BETS)
    in_flight = conn.execute(
        "SELECT COUNT(*) FROM tasks WHERE project=? AND status IN ('active','measuring','scoring')",
        (project,),
    ).fetchone()[0]
    if in_flight >= max_active:
        return ""
    diag = diagnose(conn, root, slug, now=now)
    if diag["kind"] in ("waiting_on_founder", "goal_met"):
        return ""
    closed = conn.execute(
        "SELECT COUNT(*) FROM tasks WHERE project=? AND status IN ('done','cancelled')",
        (project,),
    ).fetchone()[0]
    sig = json.dumps({
        "kind": diag["kind"],
        "bottleneck": diag["bottleneck_stage"],
        "stages": [(s["id"], s["status"]) for s in diag["stages"]],
        "constraints": [(c["id"], c["status"]) for c in diag["constraints"]],
        "closed": closed,
    }, sort_keys=True, separators=(",", ":"))
    return hashlib.sha1(sig.encode("utf-8")).hexdigest()[:16]


def prompt_banner(conn, root, project, now=None):
    """Concise (~10 lines) Company Goal & Bottleneck banner injected into wing prompts."""
    slug = MC.project_company_slug(root, project)
    if not slug:
        return ""
    data = load_goal(root, slug)
    if not data or data.get("status") != "active":
        return ""
    diag = diagnose(conn, root, slug, now=now)
    obj = diag["objective"]
    lines = [
        f"## Company Goal & Bottleneck ({diag['company']})",
        f"- **Objective:** {obj['name']} — {obj['current'] if obj['current'] is not None else '?'} / {obj['target']} ({obj['progress_pct']}%)",
        f"- **Diagnosis (`{diag['kind']}`):** {diag['reason']}",
    ]
    if diag["bottleneck_wings"]:
        on_bn = project in diag["bottleneck_wings"]
        lines.append(
            f"- **Bottleneck wings:** {', '.join(diag['bottleneck_wings'])} "
            + ("(YOUR wing is on the bottleneck — prioritize moving it)"
               if on_bn else "(YOUR wing is NOT the bottleneck — prioritize bet-linked work & critical bugs; avoid speculative polish)")
        )
    active_bets = (diag.get("bets") or {}).get("active") or []
    if active_bets:
        lines.append("- **Active bets:** " + "; ".join(
            f"{b['id']} [{b['status']}] {b['title']}" for b in active_bets[:3]
        ))
    breached = [c for c in diag["constraints"] if c["status"] == "breached"]
    if breached:
        lines.append("- **Constraint alert:** " + "; ".join(
            f"{c['label']}={c['value']} (limit {c.get('max') or c.get('min')})" for c in breached
        ))
    return "\n".join(lines)


def render_scorecard(diag):
    obj = diag["objective"]
    lines = [
        f"▌ {diag['company']} — Goal Scorecard [{diag['status']}]",
        f"  Objective: {obj['name']}  ({obj['current'] if obj['current'] is not None else 'unmeasured'} / {obj['target']} · {obj['progress_pct']}%)",
        f"  Diagnosis: {diag['kind']} — {diag['reason']}",
    ]
    if diag["bottleneck_wings"]:
        lines.append(f"  Bottleneck wings: {', '.join(diag['bottleneck_wings'])}")
    lines.append("")
    lines.append("  Stages:")
    for s in diag["stages"]:
        mark = {"met": "✓", "in_progress": "◐", "stale": "⚠", "unmeasured": "○"}.get(s["status"], "·")
        cur = s["current"] if s["current"] is not None else "unmeasured"
        bn = "  ◄ BOTTLENECK" if s["id"] == diag["bottleneck_stage"] else ""
        lines.append(f"    {mark} {s['id']:<20} {s['label']:<28} {str(cur):>10} / {str(s['target']):<8} [{s['status']}]{bn}")
    if diag["constraints"]:
        lines.append("")
        lines.append("  Constraints:")
        for c in diag["constraints"]:
            lim = f"<= {c['max']}" if c.get("max") is not None else f">= {c.get('min')}"
            lines.append(f"    • {c['label']:<24} {str(c['value']):>8} ({lim}) [{c['status']}]"
                         + (" HARD" if c["hard"] else ""))
    if diag["waiting_on_founder"]:
        lines.append("")
        lines.append("  Waiting on Founder (blocking bottleneck/GM):")
        for g in diag["waiting_on_founder"]:
            lines.append(f"    ◆ {g['project']}/{g['id']} [{g['status']}] {g['title']} ({g['age_hours']}h)")
    bets = diag.get("bets") or {}
    if bets.get("active") or bets.get("waiting"):
        lines.append("")
        lines.append("  Bets:")
        for b in (bets.get("active") or []) + (bets.get("waiting") or []):
            lines.append(f"    • {b['id']} [{b['status']}] {b['title']} (target: {b.get('target_metric') or '-'})")
    return "\n".join(lines)


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #
def main(argv):
    import argparse
    ap = argparse.ArgumentParser(prog="goal")
    ap.add_argument("cmd", choices=(
        "init", "activate", "lint", "show", "diagnose", "score",
        "check-launched", "check-broken", "check-window", "wake-key",
    ))
    ap.add_argument("target", nargs="?")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args(argv)
    root = os.environ.get("DAIS_HOME") or ROOT
    db_path = os.path.join(root, "dais.db")

    if args.cmd == "init":
        if not args.target:
            print("usage: dais goal init <company> [--force]", file=sys.stderr)
            return 2
        try:
            res = init_draft(root, args.target, force=args.force)
        except ValueError as ex:
            print(f"goal init: {ex}", file=sys.stderr)
            return 1
        print(f"wrote draft goal: {res['path']}")
        for w in res["warnings"]:
            print(f"  ⚠  {w}")
        print(f"  next: edit targets in {res['path']}, then run: dais goal activate {company_slug(args.target)}")
        return 0

    if args.cmd == "activate":
        if not args.target:
            print("usage: dais goal activate <company>", file=sys.stderr)
            return 2
        try:
            res = activate_goal(root, args.target)
        except ValueError as ex:
            print(f"goal activate: {ex}", file=sys.stderr)
            return 1
        print(f"✓ activated goal for {res['company']}: {res['path']}")
        return 0

    if args.cmd == "lint":
        targets = [args.target] if args.target else [c["slug"] for c in discover_companies(root) if c["has_goal"]]
        if not targets:
            print("no companies/*/goal.json files found")
            return 0
        rc = 0
        for slug in targets:
            errs, warns = lint_goal(root, slug)
            if not errs and not warns:
                print(f"✓ goal[{slug}]: OK")
            for w in warns:
                print(f"• goal[{slug}]: warn   {w}")
            for e in errs:
                print(f"✗ goal[{slug}]: ERROR  {e}")
                rc = 1
        return rc

    conn = MC.open_db(db_path)

    if args.cmd in ("show", "diagnose"):
        targets = [args.target] if args.target else [c["slug"] for c in discover_companies(root) if c["has_goal"]]
        if not targets:
            print("no goal.json configured (run: dais goal init <company>)")
            return 0
        results = []
        for slug in targets:
            try:
                results.append(diagnose(conn, root, slug))
            except ValueError as ex:
                print(f"goal {args.cmd}: {ex}", file=sys.stderr)
                return 1
        if args.json:
            print(json.dumps(results[0] if args.target else results, indent=2))
        else:
            print("\n\n".join(render_scorecard(d) for d in results))
        return 0

    if args.cmd == "score":
        tid = args.target or os.environ.get("DAIS_TASK", "")
        if not tid:
            print("usage: dais goal score <task-id> [--json]", file=sys.stderr)
            return 2
        try:
            res = score_bet(conn, root, tid)
        except ValueError as ex:
            print(f"goal score: {ex}", file=sys.stderr)
            return 1
        print(json.dumps(res, indent=2))
        return 0

    if args.cmd == "check-launched":
        tid = args.target or os.environ.get("DAIS_TASK", "")
        return 0 if (tid and check_launched(conn, tid)) else 1

    if args.cmd == "check-broken":
        tid = args.target or os.environ.get("DAIS_TASK", "")
        return 0 if (tid and check_broken(conn, tid)) else 1

    if args.cmd == "check-window":
        tid = args.target or os.environ.get("DAIS_TASK", "")
        return 0 if (tid and check_window(conn, tid)) else 1

    if args.cmd == "wake-key":
        proj = args.target or os.environ.get("DAIS_PROJECT", "")
        if not proj:
            return 0
        wk = wake_key(conn, root, proj)
        if wk:
            print(wk)
        return 0

    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
