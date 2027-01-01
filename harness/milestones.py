"""Dais milestones — what the company has crossed, and what it has already celebrated.

`evaluate_milestones` merges three sources into one list of the same shape:
  custom   founder-defined numeric targets (the `milestones` table, migration 0020)
  goal     the stages of each company's goal.json, as `goal.diagnose` reports them
  shipped  tiers of shipped tasks per company (10, 25, 50, ...)

Evaluation is read-only and degrades on a pre-0020 db (no custom items, no celebrations).
Only add / delete / ack write. Stdlib only.
"""
import math
import re
import sqlite3

import board as B
import machine as MC

VALID_OPS = (">=", "<=", ">", "<", "==")
SHIPPED_TIERS = (10, 25, 50, 100, 250, 500)
RECENT_CELEBRATIONS = 20

_DISPLAY_NUM = re.compile(r"([+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)([kKmM]?)")
_SUFFIX = {"": 1.0, "k": 1e3, "m": 1e6}


# --------------------------------------------------------------------------- #
# numbers
# --------------------------------------------------------------------------- #
def _finite(val):
    """A finite float from an int/float (never a bool or a string), or None."""
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return None
    try:
        f = float(val)
    except OverflowError:
        return None
    return f if math.isfinite(f) else None


def parse_display_number(value):
    """'$12.5k' -> 12500.0, '98%' -> 98.0, '1,204' -> 1204.0; None when it is not one plain number."""
    m = _DISPLAY_NUM.fullmatch(re.sub(r"[$,%\s]", "", str(value)))
    return _finite(float(m.group(1)) * _SUFFIX[m.group(2).lower()]) if m else None


def current_value(conn, root, project, metric_key):
    """The latest metric_samples reading, else the display value in metrics.json, else None."""
    if not project:
        return None
    try:
        row = conn.execute(
            "SELECT num_value FROM metric_samples WHERE project=? AND metric_key=? "
            "ORDER BY observed_at DESC, id DESC LIMIT 1",
            (project, metric_key),
        ).fetchone()
    except sqlite3.OperationalError:          # pre-0018 db
        row = None
    if row is not None:
        return _finite(row["num_value"])
    for it in (B.read_project_metrics(root, project) or {}).get("items") or []:
        if isinstance(it, dict) and str(it.get("key") or "") == metric_key:
            return parse_display_number(it.get("value"))
    return None


def _reached(current, op, target):
    return {
        ">=": current >= target,
        "<=": current <= target,
        ">": current > target,
        "<": current < target,
        "==": current == target,
    }[op]


def _progress(current, op, target):
    """(reached, progress 0..1). Unmet progress is a ratio, so it is 0 unless both sides are positive."""
    if current is None:
        return False, 0.0
    if _reached(current, op, target):
        return True, 1.0
    if current <= 0 or target <= 0:
        return False, 0.0
    if op in (">=", ">"):
        ratio = current / target
    elif op in ("<=", "<"):
        ratio = target / current
    else:
        ratio = min(current, target) / max(current, target)
    return False, min(1.0, ratio)


# --------------------------------------------------------------------------- #
# evaluation
# --------------------------------------------------------------------------- #
def _custom_item(conn, root, row, celebrations):
    key = f"custom:{row['id']}"
    current = current_value(conn, root, row["project"], row["metric_key"])
    reached, progress = _progress(current, row["op"], row["target"])
    return {
        "key": key,
        "id": row["id"],
        "source": "custom",
        "company": row["company"],
        "project": row["project"],
        "metric_key": row["metric_key"],
        "label": row["label"],
        "op": row["op"],
        "current": current,
        "target": row["target"],
        "unit": row["unit"],
        "progress": progress,
        "reached": reached,
        "celebrated_at": row["celebrated_at"] or celebrations.get(key),
    }


def _custom_items(conn, root, celebrations):
    try:
        rows = conn.execute("SELECT * FROM milestones ORDER BY id").fetchall()
    except sqlite3.OperationalError:          # pre-0020 db
        return []
    return [_custom_item(conn, root, r, celebrations) for r in rows]


def _diagnose_goals(conn, root):
    import goal as GL
    out = {}
    for c in GL.discover_companies(root):
        if c["has_goal"]:
            try:
                out[c["slug"]] = GL.diagnose(conn, root, c["slug"])
            except Exception as ex:           # one malformed goal.json must not hide the others
                out[c["slug"]] = {"company": c["name"], "slug": c["slug"], "error": str(ex)}
    return out


def _goal_items(goals, celebrations):
    items = []
    for slug, g in goals.items():
        if g.get("error") or g.get("status") == "paused":
            continue
        for st in g.get("stages") or []:
            key = f"goal:{g.get('slug') or slug}:stage:{st['id']}"
            project, _, metric_key = MC.normalize_metric_key(st.get("source")).partition("/")
            items.append({
                "key": key,
                "id": None,
                "source": "goal",
                "company": g["company"],
                "project": project or None,
                "metric_key": metric_key or None,
                "label": st["label"],
                "op": "<=" if st["direction"] == "down" else ">=",
                "current": st["current"],
                "target": st["target"] if st["target"] is not None else 1.0,
                "unit": None,
                "progress": float(st["progress"]),
                "reached": st["status"] == "met",
                "celebrated_at": celebrations.get(key),
            })
    return items


def _shipped_items(shipped_by_company, celebrations):
    """Per company: the highest tier already reached (so its celebration can still fire) + the next one."""
    by_slug = {}                              # names that differ only in case/punctuation are one company
    for name, total in shipped_by_company.items():
        ent = by_slug.setdefault(MC.company_slug(name) or name, {"name": name, "total": 0})
        ent["total"] += total
    items = []
    for slug, ent in by_slug.items():
        total = ent["total"]
        tiers = [t for t in SHIPPED_TIERS if t <= total][-1:] + [t for t in SHIPPED_TIERS if t > total][:1]
        for tier in tiers:
            key = f"shipped:{slug}:{tier}"
            items.append({
                "key": key,
                "id": None,
                "source": "shipped",
                "company": ent["name"],
                "project": None,
                "metric_key": "shipped",
                "label": f"{tier} tasks shipped",
                "op": ">=",
                "current": float(total),
                "target": float(tier),
                "unit": "tasks",
                "progress": min(1.0, total / tier),
                "reached": total >= tier,
                "celebrated_at": celebrations.get(key),
            })
    return items


def evaluate_milestones(conn, root, goals=None, shipped_by_company=None):
    """{"items": [...], "recent_celebrations": [...]}. Pass `goals` ({slug: diagnosis}) and
    `shipped_by_company` ({name: total}) when the caller already has them (the web snapshot does)."""
    if goals is None:
        goals = _diagnose_goals(conn, root)
    if shipped_by_company is None:
        shipped_by_company = B.shipped_by_company(conn, root)
    try:
        rows = conn.execute(
            "SELECT key, company, label, celebrated_at FROM milestone_celebrations "
            "ORDER BY celebrated_at DESC, rowid DESC"
        ).fetchall()
    except sqlite3.OperationalError:          # pre-0020 db
        rows = []
    celebrations = {r["key"]: r["celebrated_at"] for r in rows}
    return {
        "items": (
            _custom_items(conn, root, celebrations)
            + _goal_items(goals, celebrations)
            + _shipped_items(shipped_by_company, celebrations)
        ),
        "recent_celebrations": [dict(r) for r in rows[:RECENT_CELEBRATIONS]],
    }


# --------------------------------------------------------------------------- #
# writes — each returns (http_status, body)
# --------------------------------------------------------------------------- #
def _text(body, key, required=False):
    """The stripped string at `key` ('' when absent). ValueError when it has the wrong type."""
    val = body.get(key)
    if val is not None and not isinstance(val, str):
        raise ValueError(f"{key} must be a string")
    val = (val or "").strip()
    if required and not val:
        raise ValueError(f"{key} is required")
    return val


def _row_id(val):
    """A positive SQLite row id from an int or a digit string, or None."""
    if isinstance(val, str) and re.fullmatch(r"[0-9]{1,19}", val):
        val = int(val)
    if isinstance(val, bool) or not isinstance(val, int):
        return None
    return val if 0 < val < 2 ** 63 else None


def add_milestone(conn, root, body):
    try:
        company = _text(body, "company", required=True)
        metric_key = _text(body, "metric_key", required=True)
        project = _text(body, "project")
        if project in (".", "..") or re.search(r"[/\\\0]", project):   # it names a directory on disk
            raise ValueError("project must be a project name")
        op = _text(body, "op") or ">="
        if op not in VALID_OPS:
            raise ValueError("op must be one of " + ", ".join(VALID_OPS))
        target = _finite(body.get("target"))
        if target is None:
            raise ValueError("target must be a finite number")
        label = _text(body, "label") or f"{metric_key} {op} {body['target']}"
        unit = _text(body, "unit")
    except ValueError as ex:
        return 400, {"error": str(ex)}
    with conn:
        mid = conn.execute(
            "INSERT INTO milestones (company, project, metric_key, label, op, target, unit) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (company, project or None, metric_key, label, op, target, unit or None),
        ).lastrowid
    row = conn.execute("SELECT * FROM milestones WHERE id=?", (mid,)).fetchone()
    return 200, {"ok": True, "milestone": _custom_item(conn, root, row, {})}


def delete_milestone(conn, mid):
    rid = _row_id(mid)
    if rid is None:
        return 400, {"error": "id must be a positive integer"}
    with conn:
        gone = conn.execute("DELETE FROM milestones WHERE id=?", (rid,)).rowcount
        if gone:
            conn.execute("DELETE FROM milestone_celebrations WHERE key=?", (f"custom:{rid}",))
    return (200, {"ok": True}) if gone else (404, {"error": "milestone not found"})


def ack_milestone(conn, body):
    """Record a celebration once. A repeat ack keeps, and returns, the first timestamp."""
    try:
        key = _text(body, "key", required=True)
        company = _text(body, "company", required=True)
        label = _text(body, "label", required=True)
    except ValueError as ex:
        return 400, {"error": str(ex)}
    with conn:
        conn.execute(
            "INSERT OR IGNORE INTO milestone_celebrations (key, company, label, celebrated_at) "
            "VALUES (?, ?, ?, ?)",
            (key, company, label, B.utc_now()),
        )
        at = conn.execute(
            "SELECT celebrated_at FROM milestone_celebrations WHERE key=?", (key,)
        ).fetchone()["celebrated_at"]
        rid = _row_id(key[len("custom:"):]) if key.startswith("custom:") else None
        if rid is not None:
            conn.execute(
                "UPDATE milestones SET celebrated_at=COALESCE(celebrated_at, ?) WHERE id=?", (at, rid)
            )
    return 200, {"ok": True, "celebrated_at": at}
