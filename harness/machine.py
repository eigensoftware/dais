"""Dais task state-machine engine — the authored-workflow core (design/machine-model.md).

One atom (task), two graphs (lifecycle = this machine; composition = task_links),
one bridge (transition EFFECTS: spawn / aggregate / then). The load-bearing
invariant: every state change is a transition — effects FIRE EDGES, they never
poke state. So spawned/batched work stays inside the machine and stays lint-able.

Stdlib only (matches the harness). Machines load from JSON today (a strict YAML
subset); a production loader would read the founder-facing .yaml.

Shelled by the `dais` CLI via __main__ (like actions.py); importable by tests and
the scheduler.
"""
import contextlib
import json
import math
import os
import re
import sqlite3
import subprocess
import sys
import time

IMPLICIT_ACTORS = {"founder", "system"}          # never scheduled as agents
GUARD_ATOMS = {"confirm", "typed_confirm", "unblocked", "note", "verdict"}
GUARD_PREFIXES = ("verify:", "attest:", "role:")
EFFECT_KINDS = {"spawn", "spawn_from_meta", "aggregate", "script", "then"}
DAIS_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_SLUG_RE = re.compile(r"^(?!\.{1,2}\Z)[a-z0-9._-]+\Z")   # one path segment; never "." or ".."
_SHA_RE = re.compile(r"^[0-9a-f]{40,64}\Z")
_LOCKED_METRIC_STATES = frozenset({"active", "measuring", "scoring"})
_THRESHOLD_OPS = frozenset({">=", "<=", ">", "<", "=="})


# --------------------------------------------------------------------------- #
# load
# --------------------------------------------------------------------------- #
def load(path):
    with open(path) as f:
        return json.load(f)


def default_machine_path(root=None, project_machine=None):
    """Resolve a machine file: explicit path -> <builtin>/<name>.machine.json -> coding. Built-in
    machines ship with the TOOL, so resolve them relative to THIS module (DAIS_ROOT/harness/machines)
    — not the passed `root`, which callers variously pass as DAIS_ROOT or DAIS_HOME (the workspace)."""
    builtin = os.path.join(os.path.dirname(os.path.abspath(__file__)), "machines")
    if project_machine:
        for cand in (project_machine,
                     os.path.join(builtin, f"{project_machine}.machine.json")):
            if os.path.exists(cand):
                return cand
    return os.path.join(builtin, "coding.machine.json")


def project_machine_path(home, project, ref=None):
    """The machine a project runs: its OWN projects/<project>/machine.json (seeded from a workflow
    template at scaffold, editable per project), else a named/default built-in. This is why a
    scaffolded project is machine-driven with no `machine:` gate — it just has its machine file."""
    local = os.path.join(home, "projects", project, "machine.json")
    if os.path.exists(local):
        return local
    return default_machine_path(None, ref)


def _project_yaml_line(home, project, key):
    """Read a flat `key: value` line from projects/<project>/project.yaml ('' if absent)."""
    if not home or not project:
        return ""
    path = os.path.join(home, "projects", project, "project.yaml")
    try:
        text = open(path, encoding="utf-8").read()
    except OSError:
        return ""
    m = re.search(r"(?m)^%s:[ \t]*(.*)$" % re.escape(key), text)
    return m.group(1).split(" #", 1)[0].strip() if m else ""


def machine_for(home, project):
    """Resolve the machine path for `project`, honoring `machine:` in project.yaml."""
    ref = _project_yaml_line(home, project, "machine") or None
    return project_machine_path(home, project, ref)


def require_project(root, name):
    """Return `name` if it is a real project of this workspace, else raise ValueError. Every MCP
    tool and HTTP route that takes a project name from a caller goes through here BEFORE the name
    touches a path: a slug only (no separators, `.` or `..`), resolving inside <root>/projects/
    (so a symlink can't lead out of the workspace), with a project.yaml."""
    if not isinstance(name, str) or not _SLUG_RE.match(name):
        raise ValueError(f"invalid project name: {name!r}")
    base = os.path.realpath(os.path.join(root, "projects"))
    pdir = os.path.realpath(os.path.join(base, name))
    if os.path.dirname(pdir) != base or not os.path.isfile(os.path.join(pdir, "project.yaml")):
        raise ValueError(f"no project: {name}")
    return name


def company_slug(name):
    """Canonical company slug shared across machine.py, goal.py, and scheduler.py."""
    return re.sub(r"[^a-z0-9]+", "-", str(name or "").strip().lower()).strip("-")


def workspace_slug(home):
    """Canonical workspace company slug (`workspace:` in dais.yaml, else directory basename)."""
    if not home:
        return ""
    dy = os.path.join(home, "dais.yaml")
    if os.path.isfile(dy):
        try:
            text = open(dy, encoding="utf-8").read()
            m = re.search(r"(?m)^workspace:[ \t]*(.*)$", text)
            if m:
                val = m.group(1).split(" #", 1)[0].strip()
                if val:
                    return company_slug(val)
        except OSError:
            pass
    return company_slug(os.path.basename(os.path.abspath(home)))


def project_company_slug(home, project):
    """Canonical company slug for `project` (`company:`/`product:` in project.yaml, else workspace)."""
    raw = _project_yaml_line(home, project, "company") or _project_yaml_line(home, project, "product")
    return company_slug(raw) if raw else workspace_slug(home)


def normalize_metric_key(raw):
    """Canonicalize 'project/key' or 'project.key' -> 'project/key' ('' if malformed)."""
    s = str(raw or "").strip()
    if "/" in s:
        p, k = s.split("/", 1)
    elif "." in s:
        p, k = s.split(".", 1)
    else:
        return ""
    p, k = p.strip(), k.strip()
    return f"{p}/{k}" if (p and k) else ""


def _home_of(conn):
    """Resolve workspace home directory from a SQLite connection's main DB path (or None)."""
    try:
        rows = conn.execute("PRAGMA database_list").fetchall()
        for r in rows:
            if r[1] == "main" and r[2]:
                return os.path.dirname(os.path.abspath(r[2]))
    except sqlite3.Error:
        pass
    return None


# --------------------------------------------------------------------------- #
# lint — coherence only (errors block); policy/safety is advisory (warns)
# --------------------------------------------------------------------------- #
def _guard_ok(g):
    return g in GUARD_ATOMS or any(g.startswith(p) for p in GUARD_PREFIXES)


def _is_strong_human(g):
    return g == "typed_confirm" or g.startswith("attest:")


def lint(m):
    """Return (errors, warnings). Errors mean the machine is malformed / non-deterministic.
    One function per rule below — adding a rule is adding a pass, not growing a body."""
    errors, warns = [], []
    states = m.get("states", {})
    edges = m.get("edges", [])
    out = {s: [] for s in states}
    for e in edges:
        if e.get("from") in states:
            out[e["from"]].append(e)
    _lint_e1_references(m, states, edges, errors)
    _lint_e2_dead_ends(states, out, errors)
    _lint_e3_dispatch(states, out, errors)
    _lint_e4_entry_exits(m, states, errors)
    _lint_e5_duplicate_edges(edges, errors)
    _lint_e6_yolo_strong_guard(edges, errors)
    _lint_e7_then_needs_system_edge(edges, errors)
    _lint_e8_bounce(states, edges, errors, warns)
    _lint_e9_dispatch_when(m, states, errors)
    _lint_e10_spawn_from_meta(m, edges, errors)
    _lint_e11_system_verify_declared(m, edges, errors)
    _lint_w1_reachability(states, edges, out, warns)
    _lint_w2_terminal_reach(states, edges, warns)
    _lint_w3_unguarded_outward(states, edges, warns)
    _lint_w4_yolo_outward(edges, warns)
    return errors, warns


def _lint_e1_references(m, states, edges, errors):
    """E1 referential integrity: every from/to/by/guard/effect names something that exists."""
    roles = set(m.get("roles", {})) | IMPLICIT_ACTORS
    for i, e in enumerate(edges):
        tag = f"edge[{i}] {e.get('from','?')}--{e.get('verb','?')}-->{e.get('to','?')}"
        if e.get("from") not in states:
            errors.append(f"E1 {tag}: unknown `from` state {e.get('from')!r}")
        if e.get("to") == "@history":
            # history return: valid only out of a state that DECLARES history (else there is
            # nothing recorded to return to), and its fallback must be a real state.
            if not states.get(e.get("from"), {}).get("history"):
                errors.append(f"E1 {tag}: '@history' target from a state without \"history\": true")
            if e.get("default", "ready") not in states:
                errors.append(f"E1 {tag}: '@history' fallback {e.get('default')!r} is not a state")
        elif e.get("to") not in states:
            errors.append(f"E1 {tag}: unknown `to` state {e.get('to')!r}")
        if e.get("by") not in roles:
            errors.append(f"E1 {tag}: unknown actor `by` {e.get('by')!r}")
        for g in e.get("guards", []):
            if not _guard_ok(g):
                errors.append(f"E1 {tag}: unknown guard {g!r}")
        eff = e.get("effect", {})
        for k in eff:
            if k not in EFFECT_KINDS:
                errors.append(f"E1 {tag}: unknown effect kind {k!r}")
        if "spawn_from_meta" in eff:
            sfm = eff["spawn_from_meta"]
            if not isinstance(sfm, str) or not sfm.strip():
                errors.append(f"E1 {tag}: spawn_from_meta must be a non-empty meta key string")
        earlier = []
        for sp in spawn_specs(eff):
            if not isinstance(sp, dict):
                errors.append(f"E1 {tag}: spawn entry {sp!r} is not an object"); continue
            if sp.get("initial") not in states:
                errors.append(f"E1 {tag}: spawn.initial {sp.get('initial')!r} is not a state")
            if sp.get("by") not in roles:
                errors.append(f"E1 {tag}: spawn.by {sp.get('by')!r} is not a role")
            if sp.get("after") and sp["after"] not in earlier:
                errors.append(f"E1 {tag}: spawn.after {sp['after']!r} names no EARLIER spawn template "
                              f"in the same fan-out (earlier: {', '.join(earlier) or 'none'})")
            earlier.append(sp.get("template", "task"))


def spawn_specs(eff):
    """The spawn entries of an effect as a list (plan 6.1): `spawn` is one spec (the historical
    shape) or a list of specs — one approval fans out an initiative. An entry's `after: <template>`
    chains it behind the sibling spawned earlier in the same fan-out (blocked_on)."""
    sp = (eff or {}).get("spawn")
    if not sp:
        return []
    return list(sp) if isinstance(sp, list) else [sp]


def _lint_e2_dead_ends(states, out, errors):
    """E2: every non-terminal state must have a way out."""
    for s in states:
        if not states[s].get("terminal") and not out.get(s):
            errors.append(f"E2 dead-end: non-terminal state {s!r} has no outgoing edge")


def _lint_e3_dispatch(states, out, errors):
    """E3: at most one agent role dispatches a state (unless it opts into pool: any-of-N)."""
    for s in states:
        if states[s].get("pool"):
            continue
        agents = {e.get("by") for e in out.get(s, [])
                  if e.get("by") and e.get("by") not in IMPLICIT_ACTORS}
        if len(agents) > 1:
            errors.append(f"E3 ambiguous dispatch: state {s!r} auto-dispatches multiple roles "
                          f"{sorted(agents)} (add \"pool\": true to allow any-of)")


def _lint_e4_entry_exits(m, states, errors):
    """E4: the machine has somewhere to start (initial + valid entry) and somewhere to end."""
    if not any(meta.get("initial") for meta in states.values()):
        errors.append("E4: no `initial` state declared")
    if not any(meta.get("terminal") for meta in states.values()):
        errors.append("E4: no `terminal` state declared")
    if m.get("entry") and m["entry"] not in states:
        errors.append(f"E4: `entry` {m['entry']!r} is not a state (new tasks would enter an "
                      f"unknown state with no edges)")


def _lint_e5_duplicate_edges(edges, errors):
    """E5: a duplicate (from, verb) pair is non-deterministic — fire() takes the first match,
    silently shadowing the other edge (and whatever guards/effects it carries)."""
    seen_fv = {}
    for e in edges:
        fv = (e.get("from"), e.get("verb"))
        if all(fv) and fv in seen_fv:
            errors.append(f"E5 duplicate edge: {fv[0]!r} --{fv[1]}--> appears more than once "
                          f"(-> {seen_fv[fv]!r} and -> {e.get('to')!r}); the second is unreachable")
        elif all(fv):
            seen_fv[fv] = e.get("to")


def _lint_w1_reachability(states, edges, out, warns):
    """W1: entry points are declared initials PLUS any state a spawn effect drops a task into."""
    initials = {s for s, meta in states.items() if meta.get("initial")}
    spawn_targets = {sp.get("initial") for e in edges for sp in spawn_specs(e.get("effect"))
                     if isinstance(sp, dict) and sp.get("initial") in states}
    seen = initials | spawn_targets
    stack = list(seen)
    while stack:
        for e in out.get(stack.pop(), []):
            # an edge reaches its `to` — and, on its bounce limit, its bounce.to (plan 2.5)
            targets = [e.get("to")]
            if isinstance(e.get("bounce"), dict):
                targets.append(e["bounce"].get("to"))
            for t in targets:
                if t in states and t not in seen:
                    seen.add(t); stack.append(t)
    for s in states:
        if s not in seen:
            warns.append(f"W1 unreachable: {s!r} not reachable from an initial state or a spawn")


def _lint_w2_terminal_reach(states, edges, warns):
    """W2: every state should have a path to some terminal (else work strands there)."""
    preds = {s: [] for s in states}
    for e in edges:
        if e.get("from") in states and e.get("to") in states:
            preds[e["to"]].append(e["from"])
    can_end = {s for s, meta in states.items() if meta.get("terminal")}
    stack = list(can_end)
    while stack:
        for p in preds.get(stack.pop(), []):
            if p not in can_end:
                can_end.add(p); stack.append(p)
    for s in states:
        if s not in can_end:
            warns.append(f"W2 no exit: {s!r} cannot reach any terminal state")


def _lint_e6_yolo_strong_guard(edges, errors):
    """E6: a `"yolo": true` edge carrying a strong-human guard is a config contradiction —
    yolo auto-satisfies `confirm` only (the honesty rule, design/yolo-mode.md); it can never
    auto-satisfy testimony guards. The author must downgrade the guard consciously or untag."""
    for e in edges:
        if not e.get("yolo"):
            continue
        strong = [g for g in e.get("guards", []) if _is_strong_human(g) or g.startswith("verify:")]
        if strong:
            errors.append(f"E6 yolo contradiction: {e.get('from')}--{e.get('verb')}-->"
                          f"{e.get('to')} is tagged yolo but guarded by {strong} — yolo cannot "
                          f"auto-satisfy a strong-human/verify guard; downgrade the guard "
                          f"consciously or untag the edge")


def _lint_e7_then_needs_system_edge(edges, errors):
    """E7: a `then: encompassed:<from>-><to>` effect fires that edge as 'system' on each child;
    without a system-owned <from>-><to> edge the nested fire fails the actor check and the
    whole outer fire (a release's `shipped`) rolls back at the worst moment."""
    for e in edges:
        spec = (e.get("effect") or {}).get("then")
        if not spec:
            continue
        scope, _, transition = str(spec).partition(":")
        frm, _, to = transition.partition("->")
        if scope != "encompassed" or not (frm and to):
            errors.append(f"E7 {e.get('from')}--{e.get('verb')}-->{e.get('to')}: malformed then "
                          f"effect {spec!r} (want encompassed:<from>-><to>)")
            continue
        if not any(x.get("from") == frm and x.get("to") == to and x.get("by") == "system" for x in edges):
            errors.append(f"E7 {e.get('from')}--{e.get('verb')}-->{e.get('to')}: then effect "
                          f"{frm}->{to} needs a system-owned edge {frm}--…-->{to} (the nested fire "
                          f"runs as 'system'; without it the whole fire rolls back)")


def _lint_e8_bounce(states, edges, errors, warns):
    """E8: a `bounce` attribute needs a positive `after` and a real `to` state; W5 warns when
    that state parks nowhere a human acts (the point of a bounce is to reach the founder)."""
    for e in edges:
        b = e.get("bounce")
        if b is None:
            continue
        tag = f"{e.get('from')}--{e.get('verb')}-->{e.get('to')}"
        if not isinstance(b, dict) or b.get("to") not in states:
            errors.append(f"E8 {tag}: bounce.to {(b or {}).get('to') if isinstance(b, dict) else b!r} is not a state")
            continue
        try:
            ok = int(b.get("after")) > 0
        except (TypeError, ValueError):
            ok = False
        if not ok:
            errors.append(f"E8 {tag}: bounce.after must be a positive integer (got {b.get('after')!r})")
        if not any(x.get("from") == b["to"] and x.get("by") == "founder" for x in edges):
            warns.append(f"W5 {tag}: bounce.to {b['to']!r} has no founder edge — the escalation parks "
                         f"where nobody acts")


def _lint_e9_dispatch_when(m, states, errors):
    """E9: a state's `dispatch_when` must be `verify:<check>` with `<check>` declared in the
    machine's `checks` — the gate fails closed, so an undeclared check would withhold the
    state's tasks forever with no diagnostics."""
    checks = (m or {}).get("checks", {}) or {}
    for s, meta in states.items():
        tag = meta.get("dispatch_when")
        if tag is None:
            continue
        if not str(tag).startswith("verify:") or not str(tag)[len("verify:"):]:
            errors.append(f"E9 state {s!r}: dispatch_when {tag!r} must be verify:<check>")
        elif str(tag)[len("verify:"):] not in checks:
            errors.append(f"E9 state {s!r}: dispatch_when {tag!r} names no declared checks.{tag[len('verify:'):]} "
                          f"command — the gate fails closed, so nothing in {s!r} would ever dispatch")


def _lint_e10_spawn_from_meta(m, edges, errors):
    """E10: `spawn_from_meta` fans out cross-project work from task metadata, so its edge must be
    owned by a human role and must never be tagged `yolo`."""
    humans = {r for r, meta in (m.get("roles") or {}).items()
              if isinstance(meta, dict) and meta.get("human")} | {"founder"}
    for e in edges:
        if "spawn_from_meta" not in (e.get("effect") or {}):
            continue
        tag = f"{e.get('from')}--{e.get('verb')}-->{e.get('to')}"
        if e.get("by") not in humans:
            errors.append(f"E10 {tag}: spawn_from_meta must be owned by a human role (got {e.get('by')!r})")
        if e.get("yolo"):
            errors.append(f"E10 {tag}: spawn_from_meta edge may not be tagged yolo")


def _lint_e11_system_verify_declared(m, edges, errors):
    """E11: a `by: system` edge carrying a `verify:<check>` guard must declare `checks.<check>`
    (system sweeps cannot self-assert `--verify`, so an undeclared check would never fire)."""
    checks = (m or {}).get("checks", {}) or {}
    for e in edges:
        if e.get("by") != "system":
            continue
        tag = f"{e.get('from')}--{e.get('verb')}-->{e.get('to')}"
        for g in e.get("guards", []):
            if g.startswith("verify:"):
                name = g[len("verify:"):]
                if not name or name not in checks:
                    errors.append(f"E11 {tag}: system guard {g!r} names no declared checks.{name}")


def _lint_w4_yolo_outward(edges, warns):
    """W4: a yolo-tagged edge with an outward script effect publishes/deploys with no human in
    the loop while yolo is on. Legitimate (that is the point of the mode) but must be conscious."""
    for e in edges:
        sc = e.get("effect", {}).get("script")
        if e.get("yolo") and isinstance(sc, dict) and sc.get("outward"):
            warns.append(f"W4 yolo'd outward edge: {e.get('from')}--{e.get('verb')}-->"
                         f"{e.get('to')} will publish/deploy with no human in the loop while "
                         f"yolo mode is on")


def _lint_w3_unguarded_outward(states, edges, warns):
    """W3: an outward script effect wants a strong-human guard on its edge or its approach."""
    inbound = {s: [] for s in states}
    for e in edges:
        if e.get("to") in states:
            inbound[e["to"]].append(e)
    for e in edges:
        sc = e.get("effect", {}).get("script")
        if not (isinstance(sc, dict) and sc.get("outward")):
            continue
        here = any(_is_strong_human(g) for g in e.get("guards", []))
        approach = any(_is_strong_human(g) for ie in inbound.get(e.get("from"), [])
                       for g in ie.get("guards", []))
        if not (here or approach):
            warns.append(f"W3 unguarded outward effect: {e.get('from')}--{e.get('verb')}-->"
                         f"{e.get('to')} runs an outward script with no human gate on it or its "
                         f"approach (may auto-fire to prod)")


# --------------------------------------------------------------------------- #
# engine — introspection
# --------------------------------------------------------------------------- #
def edges_from(m, state):
    return [e for e in (m or {}).get("edges", []) if e.get("from") == state]



def release_lane(m):
    """(open_state, pool_state, lane_states) for the machine's release lane — the from-state of
    the first edge carrying an `aggregate` effect, the state its select clause pools (what
    assemble sweeps), and every non-terminal state reachable from open_state (the lane itself,
    for is-a-release-in-flight checks). (None, None, set()) when the machine has no lane."""
    for e in (m or {}).get("edges", []):
        eff = e.get("effect") or {}
        for x in (eff if isinstance(eff, list) else [eff]):
            if isinstance(x, dict) and "aggregate" in x:
                sel = (x["aggregate"] or {}).get("select", "")
                pool = sel.split("=", 1)[1].strip() if "=" in sel else "approved"
                start = e["from"]
                lane, todo = set(), [start]
                while todo:
                    st = todo.pop()
                    if st in lane:
                        continue
                    lane.add(st)
                    for e2 in edges_from(m, st):
                        to = e2.get("to")
                        if to and not m.get("states", {}).get(to, {}).get("terminal"):
                            todo.append(to)
                return start, pool, lane
    return None, None, set()


def dispatch_role(m, state):
    """The agent role the scheduler launches for a task in `state`, or None (parks for a human /
    awaits a system edge). One agent actor → that role. Multiple actors is an E3 lint error UNLESS
    the state is tagged `pool: true` (any-of-N dispatch): then the pick is deterministic — the
    first pool member in the machine's `roles` declaration order (declaration order = precedence)."""
    states = (m or {}).get("states", {})
    if state not in states:
        return None
    agents = {e.get("by") for e in edges_from(m, state)
              if e.get("by") and e.get("by") not in IMPLICIT_ACTORS}
    if len(agents) == 1:
        return next(iter(agents))
    if len(agents) > 1 and states[state].get("pool"):
        for r in (m or {}).get("roles", {}):
            if r in agents:
                return r
        return sorted(agents)[0]
    return None


def _find_edge(m, state, verb):
    for e in edges_from(m, state):
        if e.get("verb") == verb:
            return e
    return None


# THE priority vocabulary, rank order first. Every other reader derives from this (board's SQL
# CASE, the panel's sort, the action engine's cycle) — bug 10: four hardcoded copies.
PRIORITY_ORDER = ("critical", "high", "medium", "low")
PRIORITY_RANK = {p: i for i, p in enumerate(PRIORITY_ORDER)}
_PRIORITY_RANK = PRIORITY_RANK


def _dep_open(conn, tid):
    """True if the task waits on a tasks.blocked_on predecessor that hasn't reached 'done' — OR
    if that 'done' predecessor spawned follow-up work (`spawned_from` lineage, e.g. an approved
    proposal whose `[impl]` child is still open) that hasn't reached 'done' yet.
    A cancelled predecessor keeps the downstream task blocked (rejected prerequisite ≠ satisfied),
    while a dangling ref (deleted predecessor) or a pre-migration DB with no blocked_on column
    counts as unblocked, so work is never stranded. Excludes `tid` itself to prevent self-deadlock."""
    try:
        row = conn.execute("SELECT blocked_on FROM tasks WHERE id=?", (tid,)).fetchone()
    except sqlite3.Error:
        return False
    dep = row[0] if row else None
    if not dep:
        return False
    pred = conn.execute("SELECT status FROM tasks WHERE id=?", (dep,)).fetchone()
    if not pred:
        return False
    if pred[0] != "done":
        return True
    try:
        seen = {dep, tid}
        queue = [dep]
        while queue:
            cur = queue.pop(0)
            kids = conn.execute(
                "SELECT child_id FROM task_links WHERE parent_id=? AND rel='spawned_from'",
                (cur,),
            ).fetchall()
            for (cid,) in kids:
                if cid in seen:
                    continue
                seen.add(cid)
                crow = conn.execute("SELECT status FROM tasks WHERE id=?", (cid,)).fetchone()
                if crow and crow[0] != "done":
                    return True
                queue.append(cid)
    except sqlite3.Error:
        pass
    return False


def _live_pins(conn, project):
    """Task ids currently pinned to a live run of this project (run-agent.sh writes runs.task_id at
    startup, before the agent does any work). A db with no runs table / no task_id column yields no
    pins, so selection degrades to exactly its pre-pin behavior instead of stranding work."""
    try:
        rows = conn.execute("SELECT DISTINCT task_id FROM runs WHERE project=? AND status='running' "
                            "AND task_id IS NOT NULL", (project,)).fetchall()
    except sqlite3.Error:
        return frozenset()
    return frozenset(r[0] for r in rows)


def _dispatch_gate(m, state):
    """The check a state's `dispatch_when: verify:<check>` tag names ('' = no gate)."""
    tag = (m or {}).get("states", {}).get(state, {}).get("dispatch_when") or ""
    return tag[len("verify:"):] if tag.startswith("verify:") else ("?" if tag else "")


def _gate_passes(conn, m, rid, project, check, cache):
    """Run the state's dispatch check for this task once per scan (plan 2.6): the machine's
    checks.<check> command with DAIS_TASK / DAIS_PROJECT / DAIS_PR in the environment. No
    declared command, or a failing one, withholds the task — fail closed, like verify:."""
    key = (rid, check)
    if key not in cache:
        try:
            row = conn.execute("SELECT id, project, pr_url FROM tasks WHERE id=?", (rid,)).fetchone()
        except sqlite3.OperationalError:
            row = None
        task = row if row is not None else {"id": rid, "project": project}
        if not hasattr(task, "keys"):
            task = _Row(task)
        cache[key] = _run_check(m, check, task, home=_home_of(conn)) is True
    return cache[key]


class _Row(dict):
    """dict with sqlite3.Row's .keys() shape, for _run_check's env building."""


def next_dispatch(conn, m, project, excluded=frozenset(), skip_live_pins=False,
                  excluded_tasks=frozenset(), withheld=None):
    """Reactive dispatch as (role, task_id): the role to launch next for this project AND the
    specific highest-priority pending task whose state named that role. ('', '') when nothing is
    dispatchable (the caller then considers cadence roles). Blocked/parked/gate states have no
    dispatch role, so they're naturally skipped; a task waiting on an open dependency
    (tasks.blocked_on) is skipped too. `excluded` roles are skipped WHILE SCANNING (the next
    dispatchable task of a different role still surfaces) — how the dispatcher's no-progress
    throttle avoids starving a whole project on one cooled role.

    The task id is the dispatch trigger: the dispatcher pins it to the run (DAIS_TASK_ID) so
    run->task attribution is exact instead of reconstructed from run_tasks after a claim.

    `skip_live_pins` also skips tasks already pinned to a LIVE run — what a stacked run (role
    `concurrency: 2..5`) needs so the second run picks the next task instead of re-picking the top
    one its sibling is on. Off by default, and deliberately so: this is the SELECTING caller's
    switch (router.dispatch_next), not the scan's default. next_role/decide() only reach this scan
    for a project holding no live locks, where every 'running' row is an orphan of a crashed run —
    honoring those pins would strand the task instead of re-dispatching it, the opposite of what
    dispatch.sh's interrupt reconciliation is for.

    `excluded_tasks`: ids the caller withholds — the router's spend ceiling (plan 1.6: a task
    past its project's task_max_runs / task_max_tokens waits for the founder's --budget-lift),
    skipped exactly like a dep-blocked task: the scan moves on to the next dispatchable one."""
    live_pins = _live_pins(conn, project) if skip_live_pins else frozenset()
    rows = conn.execute("SELECT id, status, COALESCE(priority,'medium') FROM tasks "
                        "WHERE project=? AND status NOT IN ('done','cancelled')", (project,)).fetchall()
    best = None
    gate_cache = {}
    for r in rows:
        rid = r["id"] if hasattr(r, "keys") else r[0]
        status = r["status"] if hasattr(r, "keys") else r[1]
        role = dispatch_role(m, status)
        if not role or role in excluded or rid in live_pins or rid in excluded_tasks \
                or _dep_open(conn, rid):
            continue
        # external-condition dispatch gate (plan 2.6): `dispatch_when: verify:<check>` on the
        # state — e.g. QA only on a green PR. Withheld tasks are reported to the caller.
        check = _dispatch_gate(m, status)
        if check and not _gate_passes(conn, m, rid, project, check, gate_cache):
            if withheld is not None:
                withheld.append((rid, check))
            continue
        prio = (r["COALESCE(priority,'medium')"] if hasattr(r, "keys") else r[2])
        key = (_PRIORITY_RANK.get(prio, 2), rid)
        if best is None or key < best[0]:
            best = (key, role, rid)
    return (best[1], best[2]) if best else ("", "")


def next_role(conn, m, project, excluded=frozenset(), excluded_tasks=frozenset()):
    """The role next_dispatch would launch, without the task. '' when nothing is dispatchable.
    See next_dispatch for the full scan semantics."""
    return next_dispatch(conn, m, project, excluded, excluded_tasks=excluded_tasks)[0]


def pending_for(conn, m, project, role, excluded_tasks=frozenset()):
    """How many tasks are dispatchable to `role` right now — next_role's scan as a count
    (same skips: no dispatch role, open dependency, withheld ids). The role-concurrency gate
    reads this: a second run of a live role only launches when pending > live, so stacking
    never duplicates a lone task."""
    rows = conn.execute("SELECT id, status FROM tasks "
                        "WHERE project=? AND status NOT IN ('done','cancelled')", (project,)).fetchall()
    n = 0
    for r in rows:
        rid = r["id"] if hasattr(r, "keys") else r[0]
        status = r["status"] if hasattr(r, "keys") else r[1]
        if dispatch_role(m, status) == role and rid not in excluded_tasks and not _dep_open(conn, rid):
            n += 1
    return n


def role_awaits_verify(m, role):
    """True if `role` dispatches for a state whose outbound edge (owned by `role`) carries a
    `verify:` guard — the machine's OWN signal that resolving this state may legitimately take
    several polling runs (e.g. acme's `releasing -> shipped` gated on
    `verify:migrations_live`, or a `releasing` task that stays put across runs while an async
    EAS/CI build finishes: each poll can only report progress via a task-set note, verb='touch',
    since no edge fires until the external process is actually done).

    dispatch.sh's stall-escalation (fa459de) treats 2 consecutive touch-only runs as "stuck" and
    permanently parks the role (`.stalled-<role>`) until the dispatch-set's id|status fingerprint
    changes — which it never does while a task is *correctly* waiting in the same state across
    polls, so a legitimately multi-run release got wedged exactly like a truly orphaned task,
    recoverable only by `dais start` or the 6h TTL heartbeat. This function lets the dispatcher
    exempt ONLY states with this structural signal from the PERMANENT stall (the short 45-minute
    throttle still applies — it just paces the polling, and self-clears) — states without a
    verify guard keep the original protection (an agent can't self-unstall by writing notes)."""
    for state in (m or {}).get("states", {}):
        if dispatch_role(m, state) != role:
            continue
        for e in edges_from(m, state):
            if e.get("by") == role and any(g.startswith("verify:") for g in e.get("guards", [])):
                return True
    return False


# --------------------------------------------------------------------------- #
# display derivation — so `top` configures itself from the machine (no per-model wiring)
# --------------------------------------------------------------------------- #
BAND_ORDER = ["NEEDS YOU", "QUEUED", "WAITING", "ARCHIVE"]


def band_of(m, state):
    """Which board band a state belongs to, DERIVED from its role in the machine. An optional
    per-state `band` overrides the derivation for edge cases (e.g. deferred -> WAITING)."""
    meta = (m or {}).get("states", {}).get(state, {})
    if meta.get("band"):
        return meta["band"]
    if meta.get("terminal"):
        return "ARCHIVE"
    if dispatch_role(m, state):
        return "QUEUED"
    if any(e.get("by") == "founder" for e in edges_from(m, state)):
        return "NEEDS YOU"
    return "WAITING"


def bands(m):
    """Ordered {band: [states]} for the whole machine. RUNNING is a live-run overlay the TUI adds
    separately (it's about locks, not state). Founder-defined custom bands are appended after the
    canonical order."""
    out = {}
    for s in m.get("states", {}):
        out.setdefault(band_of(m, s), []).append(s)
    ordered = {b: out[b] for b in BAND_ORDER if b in out}
    for b, ss in out.items():
        ordered.setdefault(b, ss)
    return ordered


def edge_actions(m, state):
    """Actions available on a task in `state`, derived from its outgoing edges — replaces the
    hardcoded actions.py catalog. `__start` is the synthetic 'launch the dispatch agent' action;
    every other action fires an edge. `confirm` flags whether the UI must prompt (any guard needing
    a human input)."""
    acts = []
    d = dispatch_role(m, state)
    if d:
        acts.append({"verb": "__start", "label": f"start ({d})", "by": d, "dispatch": True})
    for e in edges_from(m, state):
        if e.get("by") == "system":
            continue
        guards = e.get("guards", [])
        acts.append({
            "verb": e["verb"], "to": e["to"], "by": e["by"], "guards": guards,
            "human": e["by"] == "founder",
            "confirm": any(g in ("confirm", "typed_confirm") or g.startswith("attest:") for g in guards),
            "label": e["verb"].replace("_", " ") + f" → {e['to']}",
        })
    return acts


# --------------------------------------------------------------------------- #
# engine — firing (all state change goes through here)
# --------------------------------------------------------------------------- #
class GuardFailure(Exception):
    pass


def task_row(conn, tid):
    """The engine's view of a task (public: UIs fetch through this too, so guard predicates
    like attest_fact/prompts_for see the same columns enforcement sees).
    touches_migrations (0005), parked_from (0004), and meta (0019) arrive by migration — degrade
    gracefully on an unmigrated db by selecting only columns present in PRAGMA table_info."""
    wanted = ("id", "project", "status", "title", "assignee", "parked_from", "touches_migrations",
              "pr_url", "check_results", "meta")
    try:
        have = {r[1] for r in conn.execute("PRAGMA table_info(tasks)")}
    except sqlite3.OperationalError:
        return None
    cols = [c for c in wanted if c in have]          # whatever this db's migrations provide
    return conn.execute(f"SELECT {','.join(cols)} FROM tasks WHERE id=?", (tid,)).fetchone()


def parse_meta(raw):
    """Parse tasks.meta (dict or JSON string) into a dict, or {} when absent/malformed."""
    if raw is None or raw == "":
        return {}
    if isinstance(raw, dict):
        return dict(raw)
    try:
        obj = json.loads(raw)
        return obj if isinstance(obj, dict) else {}
    except (ValueError, TypeError):
        return {}


def _is_finite_num(v):
    return not isinstance(v, bool) and isinstance(v, (int, float)) and math.isfinite(float(v))


def _validate_meta_spend(meta):
    """Derive/validate meta.has_spend against finite meta.cost_usd. Fails closed on null/NaN
    or bare has_spend=false with no cost_usd. Returns a normalized copy."""
    out = dict(meta)
    if "cost_usd" in out:
        c = out["cost_usd"]
        if c is None:
            raise ValueError("meta.cost_usd cannot be null (use 0 for zero spend)")
        if not _is_finite_num(c) or float(c) < 0.0:
            raise ValueError(f"meta.cost_usd must be a finite non-negative number (got {c!r})")
        expected = float(c) > 0.0
        if "has_spend" in out and out["has_spend"] is not None:
            if bool(out["has_spend"]) != expected:
                raise ValueError(
                    f"meta.has_spend ({out['has_spend']!r}) conflicts with meta.cost_usd ({c!r})"
                )
        out["has_spend"] = expected
    elif "has_spend" in out and out["has_spend"] is not None and not out["has_spend"]:
        raise ValueError("meta.has_spend=false requires an explicit finite meta.cost_usd=0")
    return out


def set_meta(conn, m, tid, patch, commit=True):
    """Atomically patch tasks.meta via SQLite json_patch() with CAS status guard.
    Freeze rule: meta is mutable ONLY while the task is in an `initial` state of its machine
    (prevents moving goalposts after submission; founder uses `request_changes` to reopen)."""
    if isinstance(patch, str):
        try:
            patch = json.loads(patch)
        except ValueError as ex:
            raise ValueError(f"meta must be valid JSON: {ex}")
    if not isinstance(patch, dict):
        raise ValueError("meta must be a JSON object")
    have = {r[1] for r in conn.execute("PRAGMA table_info(tasks)")}
    if "meta" not in have:
        raise ValueError("tasks.meta requires a schema upgrade — run `dais migrate` first")
    task = task_row(conn, tid)
    if not task:
        raise ValueError(f"no such task: {tid}")
    st = task["status"]
    if not (m.get("states", {}).get(st) or {}).get("initial"):
        raise GuardFailure(
            f"meta on {tid} is frozen in state {st!r} (only editable in an initial state)"
        )
    merged = parse_meta(task["meta"] if "meta" in task.keys() else None)
    merged.update(patch)
    # If caller updates cost_usd without explicitly supplying has_spend, re-derive has_spend
    # from the new cost_usd instead of colliding with the previously derived boolean.
    if "cost_usd" in patch and "has_spend" not in patch:
        merged.pop("has_spend", None)
    normalized = _validate_meta_spend(merged)
    patch_out = dict(patch)
    if "has_spend" in normalized and ("cost_usd" in patch or "has_spend" in patch):
        patch_out["has_spend"] = normalized["has_spend"]
    cur = conn.execute(
        "UPDATE tasks SET meta=json_patch(COALESCE(meta,'{}'), ?), updated_at=datetime('now') "
        "WHERE id=? AND status=?",
        (json.dumps(patch_out, separators=(",", ":")), tid, st),
    )
    if cur.rowcount != 1:
        raise GuardFailure(f"task {tid} left state {st!r} concurrently — meta update refused")
    if commit:
        conn.commit()
    return normalized


def _prefix_candidates(name):
    """Deterministic prefix candidates for a project name, most distinctive first: for a
    multi-word name, first-word[:3] + the next word's initial (fairway-web -> faiw, so it
    can't be misread as a fairway id); then name[:4]; then letter-substitution variants;
    then a numbered fallback. Always lowercase alphanumeric."""
    import re as _re
    words = [w for w in _re.split(r"[^a-z0-9]+", name.lower()) if w]
    base = words[0] if words else "task"
    out = []
    if len(words) > 1 and len(base) >= 3:
        out.append(base[:3] + words[1][0])
    out.append(base[:4])
    for c in base[4:] + "".join(words[1:]):
        out.append(base[:3] + c)
    if len(words) > 1:                       # stem taken entirely? initial + next word reads
        out.append((base[0] + words[1][:3]))  # far better than a char-drop: fairway-web -> fweb
    head = base[:4]
    for i in range(len(head) - 1, -1, -1):   # char-dropped variants: escape a taken stem
        out.append(head[:i] + head[i + 1:])  # entirely (dais with dai- taken -> das)
    out += [base[:3] + str(i) for i in range(2, 100)]
    seen, uniq = set(), []
    for p in out:
        if len(p) >= 2 and p not in seen:
            seen.add(p); uniq.append(p)
    return uniq


def _id_prefix(conn, project):
    """The auto-id prefix this project's tasks use — unique per project. A project KEEPS the
    prefix it owns (its oldest task's token, when the overall-oldest task with that token is
    also this project's — ids are identity, history never re-labels). A collision loser, or a
    fresh project, derives from _prefix_candidates, skipping tokens other projects' ids use."""
    row = conn.execute("SELECT id FROM tasks WHERE project=? AND id LIKE '%-%' "
                       "ORDER BY rowid LIMIT 1", (project,)).fetchone()
    if row:
        token = row[0].split("-")[0]
        owner = conn.execute("SELECT project FROM tasks WHERE id LIKE ? ORDER BY rowid LIMIT 1",
                             (token + "-%",)).fetchone()
        if owner and owner[0] == project:
            return token
    taken = {r[0].split("-")[0] for r in
             conn.execute("SELECT DISTINCT id FROM tasks WHERE project<>? AND id LIKE '%-%'",
                          (project,))}
    for cand in _prefix_candidates(project):
        # uniqueness is EXACT-match (founder decision 2026-07-04: dai- beside dais- is
        # fine) — only a literal prefix collision forces a variation.
        if cand not in taken:
            return cand
    return project[:3]                                   # unreachable in practice; backstop


def _new_id(conn, project):
    abbr = _id_prefix(conn, project)
    n = conn.execute("SELECT COUNT(*)+1 FROM tasks WHERE project=?", (project,)).fetchone()[0]
    tid = f"{abbr}-{n}"
    while conn.execute("SELECT 1 FROM tasks WHERE id=?", (tid,)).fetchone():
        n += 1; tid = f"{abbr}-{n}"
    return tid


def _insert_task(conn, project, title, status, assignee, tid=None, extra=None):
    """INSERT a task and return its id. With no `tid` a fresh auto-id is allocated, retrying on
    a collision — two concurrent creators (parallel agents adding tasks, racing spawn effects)
    compute the same next id; the loser re-derives instead of dying on the UNIQUE constraint.
    An EXPLICIT `tid` collision is a real error (ValueError), never a retry. `extra` adds
    columns (priority/notes/blocked_on) — keys are code-controlled, values are bound."""
    extra = extra or {}
    cols = ["id", "project", "title", "status", "assignee"] + list(extra)
    sql = f"INSERT INTO tasks({','.join(cols)}) VALUES({','.join('?' * len(cols))})"
    if tid is not None:
        try:
            conn.execute(sql, [tid, project, title, status, assignee] + list(extra.values()))
            return tid
        except sqlite3.IntegrityError:
            raise ValueError(f"could not insert {tid} (id already exists)")
    for _ in range(20):
        tid = _new_id(conn, project)
        try:
            conn.execute(sql, [tid, project, title, status, assignee] + list(extra.values()))
            return tid
        except sqlite3.IntegrityError:
            continue
    raise RuntimeError(f"could not allocate a task id for project {project!r}")


def _blockers_open(conn, tid):
    rows = conn.execute("SELECT child_id FROM task_links WHERE parent_id=? AND rel='blocks_parent'",
                        (tid,)).fetchall()
    for (child,) in rows:
        r = conn.execute("SELECT status FROM tasks WHERE id=?", (child,)).fetchone()
        if r and r[0] not in ("done", "cancelled"):
            return True
    return False


def _run_check(m, check, task, home=None, timeout=600):
    """Run the machine's declared checker command for `verify:<check>` (the machine's `checks`
    map: {name: shell command}). True = passed (exit 0). None = no checker declared, so the
    guard can only be satisfied by an explicit --verify self-assertion from the firing role.
    Checks MUST be read-only (fire() runs them inside an open SAVEPOINT)."""
    cmd = (m or {}).get("checks", {}).get(check)
    if not cmd:
        return None
    env = dict(
        os.environ,
        DAIS_ROOT=DAIS_ROOT,
        DAIS_TASK=task["id"],
        DAIS_PROJECT=task["project"] or "",
    )
    if home:
        env["DAIS_HOME"] = home
    if "pr_url" in task.keys() and task["pr_url"]:
        env["DAIS_PR"] = task["pr_url"]
    try:
        return subprocess.run(cmd, shell=True, env=env,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              timeout=timeout).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


# --- recorded check results (plan 2.7; migration 0012). `dais check` runs the machine's
# declared checks.<name> in a worktree of the task's PR branch and records the outcome here;
# a verify:<name> guard honors a FRESH PASS for the SAME COMMIT before re-running anything. ---
CHECK_FRESH_HOURS = 24


def pr_head_sha(pr_url, timeout=15):
    """The commit at the head of the PR right now, or None when `gh` can't say."""
    if not pr_url or str(pr_url).startswith("-"):
        return None
    try:
        r = subprocess.run(["gh", "pr", "view", str(pr_url), "--json", "headRefOid", "-q", ".headRefOid"],
                           capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.SubprocessError):
        return None
    sha = r.stdout.strip().lower()
    return sha if r.returncode == 0 and _SHA_RE.match(sha) else None


def record_check(conn, tid, name, ok, pr_url=None, sha=None):
    """Record one check outcome. `sha` is the commit the check ran on."""
    row = conn.execute("SELECT check_results FROM tasks WHERE id=?", (tid,)).fetchone()
    try:
        rec = json.loads(row[0]) if row and row[0] else {}
    except (ValueError, TypeError):
        rec = {}
    rec[name] = {"ok": 1 if ok else 0, "at": time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime()),
                 "pr": pr_url or None, "sha": (sha or "").lower() or None, "by": "dais check"}
    conn.execute("UPDATE tasks SET check_results=? WHERE id=?", (json.dumps(rec), tid))
    conn.commit()
    return rec[name]


def check_result(task, name, now=None):
    """The recorded PASS for `name` on this task row if it is FRESH (< CHECK_FRESH_HOURS), for the
    task's CURRENT pr_url, and for the commit that PR points at now; else None. Anything else is
    not evidence about the branch as it is: a failure may be fixed already (so it is re-checked,
    never cached), and a push after the check makes the pass say nothing about the new commit.
    A PR head that can't be read counts as moved. Records without a sha match on the PR alone."""
    if task is None or "check_results" not in task.keys() or not task["check_results"]:
        return None
    try:
        rec = (json.loads(task["check_results"]) or {}).get(name)
    except (ValueError, TypeError):
        return None
    if not rec or not rec.get("ok"):
        return None
    pr_now = task["pr_url"] if "pr_url" in task.keys() else None
    if (rec.get("pr") or None) != (pr_now or None):
        return None
    try:
        at = time.mktime(time.strptime(rec.get("at", ""), "%Y-%m-%d %H:%M:%S"))
        now_t = now if now is not None else time.mktime(time.gmtime())
    except (ValueError, TypeError):
        return None
    if now_t - at > CHECK_FRESH_HOURS * 3600:
        return None
    if pr_now and rec.get("sha") and pr_head_sha(pr_now) != rec["sha"]:   # last: the only slow test
        return None
    return rec


def default_check_for(m, state):
    """The check a task in `state` would be verified against: the first verify:<check> guard on
    that state's outgoing edges ('' if none) — what `dais check <task>` runs by default."""
    for e in edges_from(m, state):
        for g in e.get("guards", []):
            if g.startswith("verify:"):
                return g[len("verify:"):]
    return ""


def attest_fact(guard, task):
    """The ONE reading of an `attest:<fact>[ when task:<flag>]` guard, shared by the engine
    (which enforces it) and the panel (which decides whether to PROMPT for it) — a second
    hand-rolled parse is how the two layers drift apart. Returns the fact that must be
    attested for this task row, or None when the guard isn't an attest or its conditional
    lifts it. The conditional lifts ONLY on a flag that is present AND explicitly falsy —
    truthy, NULL, a missing column, or no row at all still require the attest (fail-safe:
    the gate can never be skipped by omission). The release greenlight uses this: `assemble`
    records `touches_migrations`, so a migration-free release doesn't demand a vacuous
    migrations attestation."""
    if not guard.startswith("attest:"):
        return None
    fact, _, cond = guard[len("attest:"):].partition(" ")
    cond = cond.strip()
    if cond.startswith("when task:") and task is not None:
        key = cond[len("when task:"):].strip()
        if key.startswith("meta."):
            mkey = key[len("meta."):].strip()
            raw_meta = task["meta"] if "meta" in task.keys() else None
            if raw_meta:
                try:
                    mobj = json.loads(raw_meta) if isinstance(raw_meta, str) else raw_meta
                except (ValueError, TypeError):
                    mobj = None
                if isinstance(mobj, dict):
                    if mkey == "has_spend":
                        # Fail-safe: lift spend attest ONLY when a finite cost_usd <= 0 is
                        # explicitly recorded AND has_spend is not truthy.
                        c = mobj.get("cost_usd")
                        if _is_finite_num(c) and float(c) <= 0.0 and not mobj.get("has_spend"):
                            return None
                        return fact
                    if mkey in mobj and mobj[mkey] is not None and not mobj[mkey]:
                        return None
            return fact
        val = task[key] if key in task.keys() else None
        if val is not None and not val:              # column present AND falsy → requirement lifts
            return None
    return fact


def prompts_for(m, edge, task):
    """What a HUMAN must supply to fire this edge on this task — the one reading of the guard
    list for elicitation, next to _check_guards' reading for enforcement, so a UI can never
    prompt for something fire() won't demand (or skip something it will). Ordered entries:
      {"kind": "typed"}                             — type the task id (typed_confirm)
      {"kind": "attest", "fact": f}                 — assert the fact; conditional attests are
                                                      resolved against the task row (lifted ones
                                                      are ABSENT, same rule as enforcement)
      {"kind": "confirm"}                           — a click
      {"kind": "verify", "check": c, "declared": b} — b: the machine declares a checker command
                                                      (fire runs it); False = only an explicit
                                                      --verify self-assertion passes (fails closed)
      {"kind": "note"}                              — the edge CARRIES founder input (an answer,
                                                      a change request): supply the note text
                                                      (--notes), appended to the task's log
    """
    out, checks = [], (m or {}).get("checks", {})
    for g in edge.get("guards", []):
        if g == "typed_confirm":
            out.append({"kind": "typed"})
        elif g == "confirm":
            out.append({"kind": "confirm"})
        elif g == "note":
            out.append({"kind": "note"})
        elif g.startswith("attest:"):
            fact = attest_fact(g, task)
            if fact:
                out.append({"kind": "attest", "fact": fact})
        elif g.startswith("verify:"):
            check = g[len("verify:"):]
            out.append({"kind": "verify", "check": check, "declared": check in checks})
    return out


def _precheck_verifiers(m, edge, task, ctx, actor=None, home=None, check_timeout=600):
    """Run read-only `verify:<check>` subprocesses BEFORE opening the SQLite write SAVEPOINT
    so slow checks never hold a write lock against concurrent writers."""
    results = {}
    for g in edge.get("guards", []):
        if not g.startswith("verify:"):
            continue
        check = g[len("verify:"):]
        has_cmd = bool((m or {}).get("checks", {}).get(check))
        allow_self = (not has_cmd) or (actor == "founder")
        v = (ctx.get("verifiers") or {}).get(check) if allow_self else None
        if v is None:
            v = True if check_result(task, check) else None
        if v is None:
            v = _run_check(m, check, task, home=home, timeout=check_timeout)
        results[check] = bool(v)
    return results


def _check_guards(conn, m, edge, task, ctx, actor=None, home=None, check_timeout=600, pre_verified=None):
    for g in edge.get("guards", []):
        if g == "confirm":
            if not ctx.get("confirm"):
                raise GuardFailure(f"guard `confirm` unmet (needs --confirm)")
        elif g == "typed_confirm":
            if ctx.get("typed") != task["id"]:
                raise GuardFailure(f"guard `typed_confirm` unmet (must type the task id {task['id']!r})")
        elif g == "unblocked":
            if _blockers_open(conn, task["id"]):
                raise GuardFailure("guard `unblocked` unmet (open blocks_parent children remain)")
        elif g.startswith("attest:"):
            fact = attest_fact(g, task)
            if fact and not (ctx.get("attest") or {}).get(fact):
                raise GuardFailure(f"guard `attest:{fact}` unmet (needs --attest {fact})")
        elif g.startswith("verify:"):
            check = g[len("verify:"):]
            if pre_verified is not None and check in pre_verified:
                v = pre_verified[check]
            else:
                has_cmd = bool((m or {}).get("checks", {}).get(check))
                allow_self = (not has_cmd) or (actor == "founder")
                v = (ctx.get("verifiers") or {}).get(check) if allow_self else None
                if v is None:                            # a fresh `dais check` pass for this commit (2.7)
                    v = True if check_result(task, check) else None
                if v is None:
                    v = _run_check(m, check, task, home=home, timeout=check_timeout)
            if not v:
                raise GuardFailure(f"guard `verify:{check}` unmet (no fresh `dais check` pass for this commit, "
                                   f"checker returned false/absent, no --verify)")
        elif g.startswith("role:"):
            if task["assignee"] != g[len("role:"):]:
                raise GuardFailure(f"guard `role:` unmet")
        elif g == "note":
            # this edge CARRIES information (an answer, a change request) — moving the state
            # without the message would hand the next actor a transition with no payload.
            if not (ctx.get("notes") or "").strip():
                raise GuardFailure('guard `note` unmet (this edge carries founder input — '
                                   'add --notes "the answer / change request")')
        elif g == "verdict":
            v = _parse_verdict(ctx.get("verdict"))
            if not v:
                raise GuardFailure("guard `verdict` unmet (supply structured --verdict JSON object)")


def _validate_threshold_spec(name, spec):
    if spec is None:
        return
    if not isinstance(spec, dict) or spec.get("op") not in _THRESHOLD_OPS or not _is_finite_num(spec.get("value")):
        raise GuardFailure(
            f"meta.{name} must be an object {{op: one of {sorted(_THRESHOLD_OPS)}, value: finite number}} "
            f"(bare scalars are rejected to prevent inverted thresholds)"
        )


def _validate_bet_contract(meta):
    """Validate structured bet fields when a task carries a bet contract."""
    is_bet = meta.get("kind") == "bet" or any(
        k in meta for k in ("target_metric", "window_days", "scale_if", "kill_if", "min_sample")
    )
    if not is_bet:
        return
    if not str(meta.get("hypothesis") or "").strip():
        raise GuardFailure("bet meta requires a non-empty 'hypothesis'")
    norm_metric = normalize_metric_key(meta.get("target_metric"))
    if not norm_metric:
        raise GuardFailure("bet meta requires 'target_metric' in 'project/metric_key' format")
    mproj = norm_metric.split("/", 1)[0]
    if not _SLUG_RE.match(mproj):
        raise GuardFailure(f"bet meta.target_metric has invalid project slug {mproj!r}")
    if "cost_usd" not in meta or not _is_finite_num(meta.get("cost_usd")) or float(meta["cost_usd"]) < 0.0:
        raise GuardFailure("bet meta requires explicit finite 'cost_usd' >= 0")
    wd = meta.get("window_days")
    if not _is_finite_num(wd) or not (1.0 <= float(wd) <= 90.0):
        raise GuardFailure(f"bet meta requires finite 'window_days' in 1..90 (got {wd!r})")
    if "grace_days" in meta and meta["grace_days"] is not None:
        gd = meta["grace_days"]
        if not _is_finite_num(gd) or float(gd) < 0.0:
            raise GuardFailure(f"bet meta.grace_days must be a finite number >= 0 (got {gd!r})")
    if "min_sample" in meta and meta["min_sample"] is not None:
        ms = meta["min_sample"]
        if not _is_finite_num(ms) or float(ms) <= 0.0:
            raise GuardFailure(f"bet meta.min_sample must be a finite number > 0 (got {ms!r})")
    if "semantics" in meta and meta["semantics"] is not None:
        if meta["semantics"] not in ("window", "cumulative", "gauge"):
            raise GuardFailure(f"bet meta.semantics must be window|cumulative|gauge (got {meta['semantics']!r})")
    if "direction" in meta and meta["direction"] is not None:
        if meta["direction"] not in ("up", "down"):
            raise GuardFailure(f"bet meta.direction must be up|down (got {meta['direction']!r})")
    _validate_threshold_spec("scale_if", meta.get("scale_if"))
    _validate_threshold_spec("kill_if", meta.get("kill_if"))


def _check_metric_lock(conn, task, ctx, actor):
    """Enforce max 1 bet per normalized target_metric across active|measuring|scoring.
    Only founder with explicit ctx.force_overlap may override."""
    meta = parse_meta(task["meta"] if "meta" in task.keys() else None)
    norm_metric = normalize_metric_key(meta.get("target_metric"))
    if not norm_metric:
        return
    if actor == "founder" and bool((ctx or {}).get("force_overlap")):
        return
    try:
        rows = conn.execute(
            "SELECT id, status, meta FROM tasks WHERE project=? AND id<>? "
            "AND status IN ('active','measuring','scoring') AND meta IS NOT NULL",
            (task["project"], task["id"]),
        ).fetchall()
    except sqlite3.Error:
        return
    for r in rows:
        other = parse_meta(r["meta"])
        if normalize_metric_key(other.get("target_metric")) == norm_metric:
            raise GuardFailure(
                f"target_metric {norm_metric!r} is already locked by {r['id']} ({r['status']}); "
                f"finish it first or pass force_overlap as founder"
            )


def validate_spawn_plan(conn, m, task, key, home=None, ctx=None, check_overlap=False, actor=None):
    """Validate `task.meta[key]` for `effect.spawn_from_meta`.
    Returns normalized list of validated child specs, or raises GuardFailure."""
    eff_home = home or _home_of(conn)
    if not eff_home:
        raise GuardFailure("spawn_from_meta requires a file-backed dais.db or explicit home")
    try:
        existing = conn.execute(
            "SELECT child_id FROM task_links WHERE parent_id=? AND rel='part_of' LIMIT 1",
            (task["id"],),
        ).fetchone()
    except sqlite3.Error:
        existing = None
    if existing:
        raise GuardFailure(f"{task['id']} already spawned part_of children (refusing duplicate spawn)")

    raw_meta = task["meta"] if "meta" in task.keys() else None
    meta = parse_meta(raw_meta)
    try:
        _validate_meta_spend(meta)
    except ValueError as ex:
        raise GuardFailure(str(ex))
    _validate_bet_contract(meta)

    plan = meta.get(key)
    if not isinstance(plan, list) or not (1 <= len(plan) <= 8):
        raise GuardFailure(f"meta.{key} must be a list of 1..8 planned child tasks")

    if check_overlap:
        _check_metric_lock(conn, task, ctx, actor)

    parent_comp = project_company_slug(eff_home, task["project"])

    validated = []
    for i, entry in enumerate(plan):
        if not isinstance(entry, dict):
            raise GuardFailure(f"meta.{key}[{i}] must be an object")
        proj = str(entry.get("project") or "").strip()
        title = str(entry.get("title") or "").strip()
        if not proj or not _SLUG_RE.match(proj):
            raise GuardFailure(f"meta.{key}[{i}]: invalid project slug {proj!r}")
        if not title:
            raise GuardFailure(f"meta.{key}[{i}]: missing title")
        py = os.path.join(eff_home, "projects", proj, "project.yaml")
        if not os.path.isfile(py):
            raise GuardFailure(f"meta.{key}[{i}]: unknown project {proj!r}")
        if _project_yaml_line(eff_home, proj, "archived").lower() in ("true", "yes", "1"):
            raise GuardFailure(f"meta.{key}[{i}]: target project {proj!r} is archived")
        child_comp = project_company_slug(eff_home, proj)
        if child_comp != parent_comp:
            raise GuardFailure(
                f"meta.{key}[{i}]: project {proj!r} belongs to company {child_comp or '(none)'!r}, "
                f"expected {parent_comp!r}"
            )
        prio = str(entry.get("priority") or "medium").strip().lower()
        if prio not in PRIORITY_ORDER:
            raise GuardFailure(f"meta.{key}[{i}]: invalid priority {prio!r}")
        mp = machine_for(eff_home, proj)
        try:
            tm = load(mp)
        except Exception as ex:
            raise GuardFailure(f"meta.{key}[{i}]: cannot load machine for {proj!r}: {ex}")
        tstates = tm.get("states", {})
        initials = [s for s, sm in tstates.items() if isinstance(sm, dict) and sm.get("initial")]
        init_st = str(entry.get("initial") or "").strip() or tm.get("entry") or (initials[0] if initials else "")
        if init_st not in tstates or not (tstates.get(init_st) or {}).get("initial"):
            raise GuardFailure(
                f"meta.{key}[{i}]: state {init_st!r} is not an initial state of {proj!r} "
                f"(allowed: {', '.join(initials) or 'none'})"
            )
        _, _, rlane = release_lane(tm)
        if init_st in rlane:
            raise GuardFailure(
                f"meta.{key}[{i}]: initial state {init_st!r} is inside {proj!r}'s release lane"
            )
        dep_idx = entry.get("depends_on_idx")
        if dep_idx is not None:
            if isinstance(dep_idx, bool) or not isinstance(dep_idx, int) or not (0 <= dep_idx < i):
                raise GuardFailure(
                    f"meta.{key}[{i}]: depends_on_idx must be an integer in 0..{i - 1} (got {dep_idx!r})"
                )
        rw = entry.get("ready_when")
        if rw is None:
            ready_when = ["done"]
        elif isinstance(rw, list) and rw and all(isinstance(s, str) and s in tstates for s in rw):
            bad_rw = [s for s in rw if s == "cancelled" or (tstates.get(s) or {}).get("initial")]
            if bad_rw:
                raise GuardFailure(
                    f"meta.{key}[{i}]: ready_when cannot include initial or cancelled states ({bad_rw})"
                )
            ready_when = list(rw)
        else:
            raise GuardFailure(
                f"meta.{key}[{i}]: ready_when must be a non-empty list of valid states in {proj!r}"
            )
        validated.append({
            "project": proj,
            "title": title,
            "priority": prio,
            "initial": init_st,
            "depends_on_idx": dep_idx,
            "ready_when": ready_when,
            "notes": str(entry.get("notes") or "").strip(),
            "machine": tm,
        })
    return validated


def _format_spawn_plan_note(key, specs):
    lines = [f"validated {key} ({len(specs)} child task{'s' if len(specs) != 1 else ''}):"]
    for i, sp in enumerate(specs):
        dep = f", after #{sp['depends_on_idx'] + 1}" if sp["depends_on_idx"] is not None else ""
        rw = ",".join(sp["ready_when"])
        lines.append(f"  {i + 1}. [{sp['project']}] {sp['title']} (state={sp['initial']}, prio={sp['priority']}, ready_when={rw}{dep})")
    return "\n".join(lines)


@contextlib.contextmanager
def immediate(conn):
    """Hold SQLite's write lock for the block: commit on success, roll back on error. Joins a
    transaction that is already open. BEGIN IMMEDIATE takes the lock up front, where SQLite waits
    for busy_timeout. A transaction that reads first and then upgrades to a write gets 'database
    is locked' at once if another writer committed in between, however long the timeout is."""
    if conn.in_transaction:
        yield
        return
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield
    except BaseException:
        conn.rollback()
        raise
    conn.commit()


def fire(conn, m, tid, verb, actor, ctx=None, _nested=False, home=None, check_timeout=600):
    """Fire the (state,verb) edge as `actor`. Validates actor + guards, applies the state change,
    then runs effects — which themselves fire edges. Returns a result dict. Raises GuardFailure.

    ATOMIC: the transition and ALL its effects (spawns, links, nested `then` fires) commit
    together or not at all — a failing effect rolls the whole fire back, so the DB never shows
    a half-applied release. Concurrency-safe: the state change is a compare-and-swap
    (`WHERE status=<from>`), so two racing fires can't both apply (and double-run effects) —
    the loser sees the task moved and fails cleanly. A standalone fire takes the write lock with
    BEGIN IMMEDIATE, so a busy database makes it wait instead of fail (see `immediate`)."""
    ctx = ctx or {}
    eff_home = home or _home_of(conn)
    top = not _nested

    # Run read-only `verify:` subprocess checks BEFORE opening the SQLite write SAVEPOINT
    # so external checks never hold a DB write lock against concurrent writers.
    # Skip the pre-read entirely when no edge for `verb` carries a `verify:` guard.
    pre_verified = None
    if top:
        has_verify = any(
            e.get("verb") == verb and any(g.startswith("verify:") for g in e.get("guards", []))
            for e in (m or {}).get("edges", [])
        )
        if has_verify:
            pre_task = task_row(conn, tid)
            if pre_task:
                pre_edge = _find_edge(m, pre_task["status"], verb)
                if pre_edge and actor == pre_edge.get("by"):
                    if any(g.startswith("verify:") for g in pre_edge.get("guards", [])):
                        pre_verified = _precheck_verifiers(
                            m, pre_edge, pre_task, ctx, actor=actor, home=eff_home, check_timeout=check_timeout
                        )
        # A caller's open transaction is joined, not clobbered; standalone we open our own.
        # Rollback-to-savepoint undoes only this fire's work.
        owns_txn = not conn.in_transaction
        if owns_txn:
            conn.execute("BEGIN IMMEDIATE")
        conn.execute("SAVEPOINT dais_fire")
    try:
        task = task_row(conn, tid)
        if not task:
            raise ValueError(f"no such task: {tid}")
        # The dependency chain binds AGENTS, not just the dispatcher: an agent may not fire any
        # edge on a task whose blocked_on predecessor is still open (that hole let chained work
        # get built early). The founder and system edges still act (defer/cancel/unblock = surgery).
        if actor not in ("founder", "system") and _dep_open(conn, tid):
            raise GuardFailure(f"{tid} is blocked on an open dependency — agents can't fire it "
                               f"until the predecessor is done (founder: dais task set {tid} "
                               f"--depends-on '' to unchain)")
        edge = _find_edge(m, task["status"], verb)
        if not edge:
            raise ValueError(f"no edge {verb!r} from state {task['status']!r} for task {tid}")
        if actor != edge.get("by"):
            raise GuardFailure(f"actor {actor!r} may not fire this edge (owner is {edge.get('by')!r})")
        _check_guards(
            conn, m, edge, task, ctx,
            actor=actor, home=eff_home, check_timeout=check_timeout, pre_verified=pre_verified,
        )
        verdict = _parse_verdict(ctx.get("verdict"))   # plan 3.4: refuse malformed JSON up front

        # "@history" returns the task to wherever it was PARKED FROM (statechart history): a
        # deferred proposal goes back to proposed — never skipping the front gate — a deferred
        # build task back to ready, a design task back to design. Falls back to the edge's
        # `default` (or 'ready') for legacy rows parked before history existed.
        to = edge["to"]
        if to == "@history":
            parked = task["parked_from"] if "parked_from" in task.keys() else None
            to = parked if parked in (m or {}).get("states", {}) else edge.get("default", "ready")
        # bounce limit (plan 2.5): `"bounce": {"after": N, "to": <state>}` on an edge — the
        # (N+1)th fire of this verb on ONE task lands in bounce.to instead, with no effects
        # (no phantom fix spawned) and a system note. "A task bounced QA<->engineer twice goes
        # to the founder" used to be a prompt rule; now the machine keeps it.
        bounced = False
        b = edge.get("bounce")
        if isinstance(b, dict) and b.get("to") in (m or {}).get("states", {}):
            prior = _fires_of(conn, tid, verb)
            if prior >= int(b.get("after") or 0) > 0:
                to, bounced = b["to"], True

        # Metric lock on ANY entry into active|measuring|scoring (covers approve, undefer, extend)
        if not bounced and to in _LOCKED_METRIC_STATES and task["status"] not in _LOCKED_METRIC_STATES:
            _check_metric_lock(conn, task, ctx, actor)

        # Validate dynamic spawn plans on ARRIVAL into a gate state (before founder sees it)
        arrival_plans = []
        if not bounced:
            for oe in edges_from(m, to):
                sfm_key = (oe.get("effect") or {}).get("spawn_from_meta")
                if sfm_key:
                    specs = validate_spawn_plan(
                        conn, m, task, sfm_key, home=eff_home, ctx=ctx, check_overlap=False, actor=actor
                    )
                    arrival_plans.append((sfm_key, specs))

        cas = conn.execute("UPDATE tasks SET status=?, updated_at=datetime('now') "
                           "WHERE id=? AND status=?", (to, tid, task["status"]))
        if cas.rowcount != 1:                       # someone else moved it between read and write
            raise GuardFailure(f"task {tid} left state {task['status']!r} concurrently — "
                               f"re-check with: dais edges {tid}")
        _stamp_entered(conn, tid)                   # when it entered `to` (plan 2.3; 0011)
        _log_event(conn, tid, task["project"], verb, task["status"], to, actor)   # 0014
        # Keep `assignee` meaning WHO CARRIES THIS TASK NOW. On a handoff into a state a DIFFERENT
        # role dispatches, re-stamp to that role — so a task the lead promotes into `ready` reads as
        # the engineer's, not frozen on whoever last touched it. Only AUTO-stamps move: an assignee
        # equal to the FROM-state's dispatch role (or empty) is auto; anything else is a deliberate
        # cross-assignment and is left alone. If the destination has NO dispatch role (a gate/
        # terminal), fall back to recording the AGENT that worked it, so archived tasks still show a
        # worker (founder/system edges are surgery, not authorship — they don't claim it).
        cur = (task["assignee"] or "").strip()
        to_role = dispatch_role(m, to)
        from_role = dispatch_role(m, task["status"])
        if to_role and to_role != cur and (not cur or cur == from_role):
            conn.execute("UPDATE tasks SET assignee=? WHERE id=?", (to_role, tid))
        elif not cur and actor not in ("founder", "system"):
            conn.execute("UPDATE tasks SET assignee=? WHERE id=?", (actor, tid))
        if (m or {}).get("states", {}).get(to, {}).get("history"):
            try:  # entering a history state — remember where from, so @history can return there
                conn.execute("UPDATE tasks SET parked_from=? WHERE id=?", (task["status"], tid))
            except sqlite3.OperationalError:
                pass                                # unmigrated db: @history just falls back
        # record the ACTUAL verb: run<->task attribution ('claim' marks pickup) AND the
        # dispatcher's no-progress throttle both read this — a fire IS progress, 'touch' is not.
        _link_run(conn, tid, verb)
        # a note riding the fire (--notes; mandatory under the `note` guard) is appended BEFORE
        # effects run, so a spawn's notes-inheritance carries the input this transition delivers
        # (the change request travels with the bounced proposal, the answer with the resumed work).
        if (ctx.get("notes") or "").strip():
            _append_note(conn, tid, actor, ctx["notes"].strip())
        for sfm_key, specs in arrival_plans:
            _append_note(conn, tid, "system", _format_spawn_plan_note(sfm_key, specs))
        if verdict is not None:
            _store_verdict(conn, tid, actor, verb, verdict)
        result = {"task": tid, "from": task["status"], "to": to, "verb": verb, "spawned": [], "encompassed": []}
        if bounced:
            _append_note(conn, tid, "system",
                         "bounce limit: '%s' fired %d times on this task — escalated to %s instead of %s "
                         "(the edge's effects were skipped)" % (verb, prior + 1, to, edge["to"]))
        else:
            _apply_effect(conn, m, task, edge, result, ctx, home=eff_home, actor=actor)
    except BaseException:
        if top:
            conn.execute("ROLLBACK TO SAVEPOINT dais_fire")
            conn.execute("RELEASE SAVEPOINT dais_fire")
            if owns_txn:
                conn.rollback()
        raise
    if top:
        conn.execute("RELEASE SAVEPOINT dais_fire")
        conn.commit()
    return result


def _log_event(conn, tid, project, verb, from_state, to_state, actor):
    """task_events (migration 0014): every transition, whoever fired it — the founder's own
    approve / request_changes / greenlight were recorded nowhere (run_tasks needs a run), so
    the yolo-calibration question "how often do I approve this gate unchanged?" had no data.
    `dais retro` reads it. Pre-0014 db: no-op."""
    try:
        conn.execute("INSERT INTO task_events(task_id,project,verb,from_state,to_state,actor) VALUES(?,?,?,?,?,?)",
                     (tid, project, verb, from_state, to_state, actor))
    except sqlite3.OperationalError:
        pass


def _stamp_entered(conn, tid):
    """tasks.state_entered_at = now (migration 0011): the ONE reading of "how long has this sat
    in its state" — updated_at moves on any metadata edit, which made an annotated 3-day-old
    gate read as fresh. Only transitions (here) and creation stamp it. Pre-0011 db: no-op."""
    try:
        conn.execute("UPDATE tasks SET state_entered_at=datetime('now') WHERE id=?", (tid,))
    except sqlite3.OperationalError:
        pass


def _parse_verdict(raw):
    """--verdict '{…}' -> dict, or None when absent. Accepts a dict or JSON string. Malformed
    JSON is a GuardFailure: the transition is refused rather than recorded unreadable."""
    if raw is None or (isinstance(raw, str) and raw.strip() == ""):
        return None
    if isinstance(raw, dict):
        return dict(raw)
    try:
        v = json.loads(raw)
    except ValueError as ex:
        raise GuardFailure(f"--verdict must be valid JSON ({ex})")
    if not isinstance(v, dict):
        raise GuardFailure("--verdict must be a JSON object")
    return v


def _store_verdict(conn, tid, actor, verb, v):
    """tasks.verdict (0013) = the JSON plus by/verb/at; a rendered line rides the notes log so
    the next reader (or the founder at a gate) sees it without parsing anything."""
    import json
    rec = dict(v, by=actor, verb=verb, at=time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime()))
    try:
        conn.execute("UPDATE tasks SET verdict=? WHERE id=?", (json.dumps(rec), tid))
    except sqlite3.OperationalError:
        raise GuardFailure("this db has no verdict column — run `dais migrate`, then re-fire")
    head = "verdict: %s" % (v.get("verdict") or verb)
    parts = [head]
    if v.get("summary"):
        parts.append(str(v["summary"]))
    for key in ("checks", "risks", "blocking"):
        if v.get(key):
            val = v[key]
            parts.append("%s: %s" % (key, ", ".join(map(str, val)) if isinstance(val, list) else val))
    _append_note(conn, tid, actor, " — ".join(parts))


def _append_note(conn, tid, actor, text):
    """Append an attributed, timestamped entry to the task's notes log — the engine's twin of
    the CLI's `task set --notes` append (same entry format, same append-never-clobber CASE), so
    a note that rides a fire reads identically to one added standalone. VS16 is stripped for the
    same reason as the CLI seam: it makes terminals overdraw TUI panes."""
    text = text.replace("\ufe0f", "")
    entry = f"[{actor} {time.strftime('%Y-%m-%d %H:%M', time.gmtime())}] {text}"
    try:
        conn.execute("UPDATE tasks SET notes=CASE WHEN notes IS NULL OR notes='' THEN ? "
                     "ELSE notes || char(10) || char(10) || ? END WHERE id=?", (entry, entry, tid))
    except sqlite3.OperationalError:
        # unlike spawn's inheritance (best-effort), a note given with a fire is founder input —
        # losing it silently is worse than blocking, so fail LOUD (rolls the whole fire back).
        raise GuardFailure("this db has no notes column — run `dais migrate`, then re-fire")


def _walk_lineage(tid, parents_of, kids_of):
    """Every task ID in the `blocks_parent` chain of `tid`: up to the root ancestors, then down
    through all of their descendants. The two callables give the neighbours of one task."""
    roots = set()
    seen_up = {tid}
    stack = [tid]
    while stack:
        cur = stack.pop()
        parents = parents_of(cur)
        if not parents:
            roots.add(cur)
        for p in parents:
            if p not in seen_up:
                seen_up.add(p)
                stack.append(p)
    lineage = roots | {tid}
    queue = list(lineage)
    while queue:
        for k in kids_of(queue.pop()):
            if k not in lineage:
                lineage.add(k)
                queue.append(k)
    return lineage


def _blocks_lineage(conn, tid):
    """Collect every task ID in the connected `blocks_parent` fix/rollback chain containing `tid`.
    Recursive fix-of-fix tasks share the parent task's bounce budget instead of resetting to 0 per
    spawn. Degrades gracefully to [tid] if `task_links` is absent."""
    def neighbours(want, have):
        sql = f"SELECT {want} FROM task_links WHERE {have}=? AND rel='blocks_parent'"
        return lambda t: [r[0] for r in conn.execute(sql, (t,)).fetchall()]
    try:
        return sorted(_walk_lineage(tid, neighbours("parent_id", "child_id"), neighbours("child_id", "parent_id")))
    except sqlite3.Error:
        return [tid]


def _fires_of(conn, tid, verb):
    """How many times `verb` has already been fired across `tid`'s `blocks_parent` lineage.
    Counts task_events (every transition, whether CLI, MCP, or dispatched run) and falls back
    to run_tasks on pre-0014 databases that only have run_tasks."""
    ids = _blocks_lineage(conn, tid)
    ph = ",".join("?" * len(ids))
    counts = [0]
    for tbl in ("task_events", "run_tasks"):
        try:
            counts.append(
                conn.execute(
                    f"SELECT COUNT(*) FROM {tbl} WHERE verb=? AND task_id IN ({ph})",
                    [verb, *ids],
                ).fetchone()[0]
            )
        except sqlite3.Error:
            pass
    return max(counts)


# Agent verbs that send work back by convention, also without a `bounce` limit on their edge.
BOUNCE_VERBS = frozenset({"fail", "request_changes"})


def _bounce_verbs(m):
    """(limited, plain) verbs of a machine that send work back. A `limited` verb has a `bounce` on
    its edge and counts for every actor, as `_fires_of` does. A `plain` one counts only when an
    agent fires it: the founder's own request_changes is a decision, not a bounce."""
    edges = (m or {}).get("edges") or []
    limited = {e.get("verb") for e in edges if isinstance(e.get("bounce"), dict)}
    agents = {e.get("verb") for e in edges if e.get("by") not in ("founder", "system")}
    plain = BOUNCE_VERBS & agents if edges else BOUNCE_VERBS
    return limited, plain - limited


def bounce_counts(conn, tasks):
    """{task id: bounces} for `tasks` = [(task id, machine), …]. A task without bounces is left out.

    The same count as `_fires_of`, summed over the bounce verbs of the machine, for a whole board at
    once: three queries, however many tasks there are (`dais web` reads this every 2 seconds).
    A table that an older database does not have counts as empty."""
    tasks = [(tid, _bounce_verbs(m)) for tid, m in tasks]
    verbs = sorted(set().union(*(limited | plain for _, (limited, plain) in tasks)))
    if not verbs:
        return {}

    def rows(sql, args=()):
        try:
            return conn.execute(sql, args).fetchall()
        except sqlite3.Error:
            return []

    ph = ",".join("?" * len(verbs))
    fires = {}                                  # task id -> {(verb, source): n}
    for tid, verb, human, n in rows(
            f"SELECT task_id, verb, COALESCE(actor,'') IN ('founder','system'), COUNT(*) FROM task_events "
            f"WHERE verb IN ({ph}) GROUP BY 1, 2, 3", verbs):
        fires.setdefault(tid, {})[(verb, "human" if human else "agent")] = n
    for tid, verb, n in rows(f"SELECT task_id, verb, COUNT(*) FROM run_tasks WHERE verb IN ({ph}) GROUP BY 1, 2", verbs):
        fires.setdefault(tid, {})[(verb, "run")] = n
    if not fires:
        return {}
    up, down = {}, {}
    for parent, child in rows("SELECT parent_id, child_id FROM task_links WHERE rel='blocks_parent'"):
        up.setdefault(child, []).append(parent)
        down.setdefault(parent, []).append(child)

    out = {}
    for tid, (limited, plain) in tasks:
        fired = [fires[t] for t in _walk_lineage(tid, lambda t: up.get(t, ()), lambda t: down.get(t, ())) if t in fires]
        total = 0
        for verb in limited | plain:
            count = lambda source: sum(f.get((verb, source), 0) for f in fired)
            events = count("agent") + (count("human") if verb in limited else 0)
            # As in `_fires_of`: run_tasks has the fires from before task_events existed.
            total += max(events, count("run"))
        if total:
            out[tid] = total
    return out


def _link_run(conn, tid, verb):
    """Record run<->task in run_tasks when a run is active (DAIS_RUN_ID), mirroring the CLI. Best-
    effort: swallows a missing table (pre-`dais migrate`) so a transition never fails on the link."""
    rid = os.environ.get("DAIS_RUN_ID", "")
    if not rid.isdigit():
        return
    try:
        conn.execute("INSERT INTO run_tasks(run_id,task_id,verb) VALUES(?,?,?)", (int(rid), tid, verb))
    except sqlite3.Error:
        pass


def _apply_effect(conn, m, task, edge, result, ctx, home=None, actor=None):
    eff = edge.get("effect", {})
    if "spawn" in eff:
        spawned_by_template = {}                  # 6.1: a fan-out's earlier siblings, for `after`
        for sp in spawn_specs(eff):
            _effect_spawn(conn, task, sp, result, spawned_by_template)
    if "spawn_from_meta" in eff:
        _effect_spawn_from_meta(conn, m, task, eff["spawn_from_meta"], result, ctx, home=home, actor=actor)
    if "aggregate" in eff:
        _effect_aggregate(conn, m, task, eff["aggregate"], result)
    if "then" in eff:
        _effect_then(conn, m, task, eff["then"], ctx)
    # eff["script"] is DELIBERATELY not executed: it's declarative metadata — "this edge's actor
    # performs an external action (merge/deploy/publish)" — whose `outward` flag lint W3 reads to
    # demand a human gate. The named actor does the action per the repo's own docs, then fires the
    # edge; the engine executing side-effect scripts itself would bypass exactly those gates.


def _effect_spawn_from_meta(conn, m, task, key, result, ctx, home=None, actor=None):
    """Cross-project atomic fan-out from task.meta[key]. Runs inside fire()'s SAVEPOINT with
    create_task(..., commit=False) so any failure rolls back every spawned child."""
    specs = validate_spawn_plan(conn, m, task, key, home=home, ctx=ctx, check_overlap=True, actor=actor)
    meta = parse_meta(task["meta"] if "meta" in task.keys() else None)
    hyp = str(meta.get("hypothesis") or "").strip()
    tmetric = str(meta.get("target_metric") or "").strip()
    header_parts = [f"[part of {task['id']}: {task['title']}]"]
    if hyp:
        header_parts.append(f"Hypothesis: {hyp}")
    if tmetric:
        header_parts.append(f"Target metric: {tmetric}")
    parent_header = "\n".join(header_parts)

    created_ids = []
    for sp in specs:
        dep_id = created_ids[sp["depends_on_idx"]] if sp["depends_on_idx"] is not None else None
        child_notes = parent_header + (f"\n\n{sp['notes']}" if sp["notes"] else "")
        cid = create_task(
            conn,
            sp["machine"],
            sp["project"],
            sp["title"],
            state=sp["initial"],
            priority=sp["priority"],
            notes=child_notes,
            blocked_on=dep_id,
            commit=False,
        )
        conn.execute(
            "INSERT INTO task_links(parent_id,child_id,rel) VALUES(?,?,'part_of')",
            (task["id"], cid),
        )
        _link_run(conn, cid, "create")
        created_ids.append(cid)
        result["spawned"].append({
            "id": cid,
            "project": sp["project"],
            "rel": "part_of",
            "state": sp["initial"],
            "blocked_on": dep_id,
        })


def _effect_spawn(conn, task, sp, result, siblings=None):
    """spawn: create a linked child task (a fix, an impl from a proposal, a rollback).
    The child INHERITS the parent's notes — the spec the founder approved travels to the
    [impl] task, and QA-fail findings travel to the fix task — so nobody ever pulls a bare
    title from `ready` (notes column arrives by base schema; degrade gracefully without it).
    6.1: `after: <template>` sets blocked_on to the sibling spawned earlier in this fan-out
    (`siblings`: template -> id), so the scheduler runs the chain in order; a db without the
    blocked_on column (unmigrated) still fans out, unchained."""
    template = sp.get("template", "task")
    base_title = re.sub(rf"^(?:\[{re.escape(template)}\]\s*)+", "", task["title"]).strip()
    title = f"[{template}] {base_title}" if base_title else f"[{template}] {task['title']}"
    extra = {}
    after = sp.get("after")
    if after and siblings and siblings.get(after):
        have = {r[1] for r in conn.execute("PRAGMA table_info(tasks)")}
        if "blocked_on" in have:
            extra["blocked_on"] = siblings[after]
    try:
        row = conn.execute("SELECT notes FROM tasks WHERE id=?", (task["id"],)).fetchone()
        inherited = f"[inherited from {task['id']}]"
        if row and row[0]:
            inherited += "\n" + row[0]
        extra["notes"] = inherited
    except sqlite3.OperationalError:
        pass                                   # unmigrated db without a notes column
    cid = _insert_task(conn, task["project"], title, sp["initial"], sp.get("by"), extra=extra)
    rel = {"from_proposal": "spawned_from", "blocks_parent": "blocks_parent",
           "part_of": "part_of"}.get(sp.get("rel"), "spawned_from")
    conn.execute("INSERT INTO task_links(parent_id,child_id,rel) VALUES(?,?,?)",
                 (task["id"], cid, rel))
    _link_run(conn, cid, "create")
    if siblings is not None:
        siblings[template] = cid
    result["spawned"].append({"id": cid, "rel": rel, "state": sp["initial"], "template": template,
                              "blocked_on": extra.get("blocked_on")})


def _effect_aggregate(conn, m, task, agg, result):
    """aggregate: pull every task matching the select into this task's `encompasses` set."""
    sel = agg.get("select", "")
    want = dict(kv.split("=", 1) for kv in sel.split(",") if "=" in kv)
    rows = conn.execute("SELECT id FROM tasks WHERE project=? AND status=?",
                        (task["project"], want.get("state"))).fetchall()
    # "already encompassed" counts only links whose encompassing parent is still OPEN —
    # a task swept into a release that was later aborted/cancelled (terminal parent) is
    # re-aggregatable, else it would strand in the select state with no path out.
    terminals = sorted(s for s, meta in m.get("states", {}).items() if meta.get("terminal"))
    q = ("SELECT 1 FROM task_links l JOIN tasks p ON p.id = l.parent_id "
         "WHERE l.child_id=? AND l.rel='encompasses'")
    if terminals:
        q += " AND p.status NOT IN (%s)" % ",".join("?" * len(terminals))
    for (cid,) in rows:
        if conn.execute(q, [cid] + terminals).fetchone():
            continue
        conn.execute("INSERT INTO task_links(parent_id,child_id,rel) VALUES(?,?,'encompasses')",
                     (task["id"], cid))
        result["encompassed"].append(cid)


def _effect_then(conn, m, task, spec, ctx):
    """then: fire an edge on related tasks (effects fire edges — never poke state).
    spec: "encompassed:<from>-><to>" — e.g. shipping a release closes everything it encompasses."""
    scope, _, transition = spec.partition(":")
    from_state, _, to_state = transition.partition("->")
    if scope != "encompassed":
        return
    kids = conn.execute("SELECT child_id FROM task_links WHERE parent_id=? AND rel='encompasses'",
                        (task["id"],)).fetchall()
    child_edge = _then_edge(m, from_state, to_state)
    for (cid,) in kids:
        c = task_row(conn, cid)
        if c and c["status"] == from_state and child_edge:
            # nested: joins the outer fire's transaction — the release and every
            # child close together, or the whole fire rolls back.
            fire(conn, m, cid, child_edge["verb"], "system", ctx, _nested=True)


def _then_edge(m, from_state, to_state):
    """The edge a `then: encompassed:<from>-><to>` fires on each child — the nested fire runs as
    'system', so prefer the system-owned edge (bug 9: the first from/to match was taken, and a
    founder edge listed first failed the actor check and rolled the whole release back)."""
    cands = [e for e in m.get("edges", []) if e.get("from") == from_state and e.get("to") == to_state]
    return next((e for e in cands if e.get("by") == "system"), cands[0] if cands else None)


def _system_edge_sweep(conn, m, project, match, home=None, check_timeout=600):
    """Fire every system edge selected by `match(edge)` on the project's tasks sitting in that
    edge's from-state. A task whose guards don't hold (or that moved concurrently) is skipped so
    one held-back task never blocks the rest of the sweep. Returns the ids advanced."""
    moved = []
    for e in m.get("edges", []):
        if e.get("by") != "system" or not match(e):
            continue
        q, args = "SELECT id FROM tasks WHERE status=?", [e["from"]]
        if project:
            q += " AND project=?"; args.append(project)
        for (tid,) in conn.execute(q, args).fetchall():
            try:
                fire(conn, m, tid, e["verb"], "system", home=home, check_timeout=check_timeout)
                moved.append(tid)
            except (GuardFailure, ValueError, sqlite3.Error):
                continue
    return moved


def advance_unblocked(conn, m, project=None, home=None):
    """Scheduler helper, run each dispatch tick: any task in a state with a system `unblocked` edge
    whose blockers are all terminal gets that edge fired (e.g. blocked -> qa_review once the spawned
    fix lands). Scoped to `project` so one machine never sweeps another project's same-named states."""
    return _system_edge_sweep(conn, m, project,
                              lambda e: "unblocked" in e.get("guards", []),
                              home=home)


def advance_verified(conn, m, project=None, home=None, timeout=5):
    """Scheduler helper, run each dispatch tick: any task in a state with a `by: system` edge
    guarded by `verify:<check>` gets that edge fired once the declared read-only check passes
    (e.g. bet active -> measuring once all children launch, measuring -> scoring once window closes)."""
    return _system_edge_sweep(conn, m, project,
                              lambda e: any(g.startswith("verify:") for g in e.get("guards", [])),
                              home=home, check_timeout=timeout)


def recover_interrupted(conn, m, project):
    """Orphan-reconcile, run by the dispatcher only when NO agent is live: fire the machine's own
    system `interrupt` edge(s) so mid-flight tasks return to whatever state the machine says
    re-dispatches them — the machine decides where work resumes, never a hardcoded status.
    (`interrupt` is a harness event name, like the `unblocked` guard: authoring a
    `by: system, verb: interrupt` edge is how a machine opts into rewind-on-interruption.)"""
    return _system_edge_sweep(conn, m, project,
                              lambda e: e.get("verb") == "interrupt")


def interrupt_task(conn, m, tid):
    """Rewind ONE task whose run died: fire its machine's system `interrupt` edge, unless another
    run is still live on it. The live check and the rewind share one write transaction, so a run
    that starts in between can't lose its task. Returns True if the task was rewound."""
    with immediate(conn):
        if conn.execute("SELECT 1 FROM runs WHERE task_id=? AND status='running'", (tid,)).fetchone():
            return False
        task = task_row(conn, tid)
        edge = _find_edge(m, task["status"], "interrupt") if task else None
        if not edge or edge.get("by") != "system":
            return False
        fire(conn, m, tid, "interrupt", "system")
        return True


def yolo_sweep(conn, m, project, veto_min=0):
    """Yolo mode (design/yolo-mode.md): fire the human gates the machine explicitly tagged
    `"yolo": true`, as if the human clicked through. THE HONESTY RULE: only permission guards
    (none, or `confirm`) are auto-satisfiable — a tagged edge carrying typed_confirm / attest /
    verify is skipped even here (and lint E6 flags the contradiction), because auto-satisfying
    those would fabricate testimony ("a human verified this") that nobody gave. `veto_min` skips
    tasks touched within the last N minutes, so the founder keeps a standing window to catch a
    gate before it auto-fires (any task activity resets the clock — the safe direction).
    Returns [(tid, verb), ...]; each fire appends an attributed [yolo] audit note and runs the
    edge's effects atomically via the normal fire() path."""
    humans = {r for r, meta in (m.get("roles") or {}).items()
              if (meta or {}).get("human")} | {"founder"}
    fired = []
    for e in m.get("edges", []):
        if not e.get("yolo") or e.get("by") not in humans:
            continue
        if any(g != "confirm" for g in e.get("guards", [])):
            continue                    # fact/strong guard — never auto-satisfied (see docstring)
        rows = conn.execute(
            "SELECT id FROM tasks WHERE status=? AND project=? "
            "AND updated_at <= datetime('now', ?)",
            [e["from"], project, "-%d minutes" % max(0, int(veto_min or 0))]).fetchall()
        for (tid,) in rows:
            try:
                fire(conn, m, tid, e["verb"], e["by"],
                     ctx={"confirm": True,
                          "notes": "[yolo] auto-fired %s — this founder gate was auto-approved "
                                   "by yolo mode (dais yolo %s off to restore the gate)"
                                   % (e["verb"], project)})
                fired.append((tid, e["verb"]))
            except GuardFailure:
                continue
    return fired


# --------------------------------------------------------------------------- #
# task creation (enters at an initial state)
# --------------------------------------------------------------------------- #
_DUP_STOP = {"the", "a", "an", "on", "in", "of", "to", "for", "and", "with", "is", "it", "at", "by"}


def _title_tokens(title):
    import re as _re
    return {w for w in _re.findall(r"[a-z0-9]+", (title or "").lower()) if w not in _DUP_STOP}


def similar_open_tasks(conn, project, title, exclude=None, threshold=0.6):
    """Open tasks in the project whose title reads like `title` (plan 2.8): Jaccard overlap of
    the content words at or above `threshold`, or one word-set inside the other (3+ words).
    Leads and engineers re-file work because "don't re-file" was a prompt rule; this is the
    harness's warning. Never blocks — the founder or the lead decides."""
    want = _title_tokens(title)
    if not want:
        return []
    out = []
    for r in conn.execute("SELECT id, title, status FROM tasks WHERE project=? "
                          "AND status NOT IN ('done','cancelled')", (project,)).fetchall():
        rid, rtitle, rstatus = (r["id"], r["title"], r["status"]) if hasattr(r, "keys") else r
        if rid == exclude:
            continue
        have = _title_tokens(rtitle)
        if not have:
            continue
        inter = len(want & have)
        score = inter / float(len(want | have))
        contained = min(len(want), len(have)) >= 3 and inter == min(len(want), len(have))
        if score >= threshold or contained:
            out.append({"id": rid, "title": rtitle, "status": rstatus, "score": round(score, 2)})
    out.sort(key=lambda h: -h["score"])
    return out


def create_task(conn, m, project, title, state=None, assignee=None,
                tid=None, priority=None, notes=None, blocked_on=None,
                touches_migrations=None, meta=None, commit=True):
    """Create a task at `state` (default: the machine's entry). The one authority for what
    `dais task add` needs — state validation, id allocation (or an explicit tid), and the
    optional board attributes — so the CLI delegates here instead of re-deriving any of it.
    assignee: omitted -> the state's dispatch role (what spawns/python callers want);
    '' -> explicitly unassigned (what a founder's bare `task add` means).
    touches_migrations: the release fact (0/1) — same column `task set --touches-migrations`
    writes; settable at creation so a release task filed straight into release_open (or any
    other state) doesn't need a follow-up `task set` to record it.
    commit=False lets callers (such as spawn_from_meta inside fire()'s SAVEPOINT) keep multiple
    task inserts atomic."""
    initials = [s for s, meta_s in m["states"].items() if meta_s.get("initial")]
    st = state or m.get("entry") or (initials[0] if initials else "backlog")
    if st not in m.get("states", {}):
        raise ValueError(f"invalid status '{st}'. valid: {' '.join(m.get('states', {}))}")
    if blocked_on:
        have = {r[1] for r in conn.execute("PRAGMA table_info(tasks)")}
        if "blocked_on" not in have:                     # column arrives by migration 0001
            raise ValueError("dependencies need a schema upgrade — run 'dais migrate' first")
        if not conn.execute("SELECT 1 FROM tasks WHERE id=?", (blocked_on,)).fetchone():
            raise ValueError(f"no such predecessor task: {blocked_on}")
    if touches_migrations is not None:
        have = {r[1] for r in conn.execute("PRAGMA table_info(tasks)")}
        if "touches_migrations" not in have:              # column arrives by migration 0005
            raise ValueError("--touches-migrations needs a schema upgrade — run 'dais migrate' first")
    meta_json = None
    if meta is not None:
        have = {r[1] for r in conn.execute("PRAGMA table_info(tasks)")}
        if "meta" not in have:                            # column arrives by migration 0019
            raise ValueError("--meta needs a schema upgrade — run 'dais migrate' first")
        if isinstance(meta, str):
            try:
                meta = json.loads(meta)
            except ValueError as ex:
                raise ValueError(f"meta must be valid JSON: {ex}")
        if not isinstance(meta, dict):
            raise ValueError("meta must be a JSON object")
        meta = _validate_meta_spend(meta)
        meta_json = json.dumps(meta, separators=(",", ":"))
    asg = assignee if assignee is not None else dispatch_role(m, st)
    extra = {k: v for k, v in (("priority", priority), ("notes", notes),
                               ("blocked_on", blocked_on),
                               ("touches_migrations", touches_migrations),
                               ("meta", meta_json)) if v is not None}
    tid = _insert_task(conn, project, title, st, asg or None, tid=tid, extra=extra)
    _stamp_entered(conn, tid)                       # born into `st` now (plan 2.3)
    dups = similar_open_tasks(conn, project, title, exclude=tid)
    if dups:                                        # warn on the task itself (plan 2.8); never block
        d0 = dups[0]
        try:
            _append_note(conn, tid, "system", "possible duplicate of %s '%s' (%s) — merge, or cancel one"
                         % (d0["id"], d0["title"], d0["status"]))
        except GuardFailure:
            pass                                    # no notes column: nothing to write on
    if commit:
        conn.commit()
    return tid


def open_db(path):
    """The one sqlite opening for the harness (rows by name, 10s busy timeout so concurrent
    writers wait for the lock instead of dying on 'database is locked' — the python twin of
    lib.sh's `.timeout 10000`). dashboard.connect delegates here."""
    conn = sqlite3.connect(path, timeout=10)
    conn.row_factory = sqlite3.Row
    return conn


# --------------------------------------------------------------------------- #
# __main__ — the surface the bash `dais` CLI shells (like actions.py)
# --------------------------------------------------------------------------- #


def _main(argv):
    if not argv:
        print("usage: machine.py lint <machine> | edges <machine> <state> | "
              "create <db> <machine> <project> <title> [state] [--id X] [--priority P] "
              "[--assignee A] [--notes N] [--blocked-on ID] | "
              "fire <db> <machine> <task> <verb> <actor> [--confirm] [--typed X] "
              "[--attest fact] [--verify check] | "
              "advance <db> <machine> <project> | recover <db> <machine> <project> | "
              "yolo <db> <machine> <project> [--veto-min N]", file=sys.stderr)
        return 2
    cmd = argv[0]
    if cmd in ("advance", "advance-verified", "recover"):
        # dispatcher hooks: `advance` fires system `unblocked` edges each tick; `advance-verified`
        # fires system `verify:` edges; `recover` fires system `interrupt` edges on orphan-reconcile.
        conn = open_db(argv[1])
        f = (advance_unblocked if cmd == "advance"
             else advance_verified if cmd == "advance-verified"
             else recover_interrupted)
        for tid in f(conn, load(argv[2]), argv[3]):
            print(tid)
        return 0
    if cmd == "yolo":
        # dispatcher hook: yolo <db> <machine> <project> [--veto-min N] — fire the yolo-tagged
        # human gates (design/yolo-mode.md). Prints `id:verb`, one per line.
        conn = open_db(argv[1])
        veto = 0
        if "--veto-min" in argv:
            try:
                veto = int(argv[argv.index("--veto-min") + 1])
            except (IndexError, ValueError):
                print("yolo: --veto-min needs a number", file=sys.stderr); return 2
        for tid, verb in yolo_sweep(conn, load(argv[2]), argv[3], veto):
            print(f"{tid}:{verb}")
        return 0
    if cmd == "check-name":            # check-name <machine> <state> -> the state's default check
        print(default_check_for(load(argv[1]), argv[2])); return 0
    if cmd == "check-cmd":             # check-cmd <machine> <name> -> the declared command ('' = none)
        print((load(argv[1]).get("checks") or {}).get(argv[2], "")); return 0
    if cmd == "record-check":          # record-check <db> <task> <name> <0|1> [<pr>] [<sha>]
        conn = open_db(argv[1])
        try:
            r = record_check(conn, argv[2], argv[3], argv[4] == "1",
                             argv[5] if len(argv) > 5 else None, argv[6] if len(argv) > 6 else None)
        except sqlite3.OperationalError:
            print("record-check: this db has no check_results column — run `dais migrate`", file=sys.stderr)
            return 1
        print("%s %s at %s" % (argv[3], "passed" if r["ok"] else "FAILED", r["at"])); return 0
    if cmd == "set-meta":
        if len(argv) < 5:
            print("usage: machine.py set-meta <db> <machine> <task-id> <json>", file=sys.stderr)
            return 2
        conn = open_db(argv[1])
        try:
            set_meta(conn, load(argv[2]), argv[3], argv[4])
        except (GuardFailure, ValueError) as ex:
            print(f"  ✗ {ex}", file=sys.stderr)
            return 1
        print(f"updated meta on {argv[3]}")
        return 0
    if cmd == "lint":
        errors, warns = lint(load(argv[1]))
        for w in warns:
            print(f"  ⚠  {w}")
        for e in errors:
            print(f"  ✗  {e}")
        if not errors:
            print("  ✓ machine coherent" + (f" ({len(warns)} warning(s))" if warns else ""))
        return 1 if errors else 0
    if cmd == "edges":
        m = load(argv[1])
        for e in edges_from(m, argv[2]):
            g = (" {" + ",".join(e.get("guards", [])) + "}") if e.get("guards") else ""
            print(f"  {e['verb']:16} by {e['by']:9} -> {e['to']}{g}")
        d = dispatch_role(m, argv[2])
        print(f"  (dispatch: {d or '— parks/awaits'})")
        return 0
    if cmd == "create":
        # create <db> <machine> <project> <title> [state] [--id X] [--priority P]
        #        [--assignee A] [--notes N] [--blocked-on ID] [--touches-migrations 0|1]
        # prints "<id>|<state>" (the CLI's `task add` echoes both); errors go to stderr, exit 1.
        db, mp, project, title = argv[1], argv[2], argv[3], argv[4]
        st, kw, rest = None, {}, argv[5:]
        flags = {"--id": "tid", "--priority": "priority", "--assignee": "assignee",
                 "--notes": "notes", "--blocked-on": "blocked_on",
                 "--touches-migrations": "touches_migrations", "--meta": "meta"}
        i = 0
        while i < len(rest):
            if rest[i] in flags:
                key, val = flags[rest[i]], rest[i + 1]
                if key == "touches_migrations":
                    try:
                        val = int(val)
                    except ValueError:
                        print(f"machine.py create: --touches-migrations needs an int (0/1); "
                              f"got {val!r}", file=sys.stderr)
                        return 1
                kw[key] = val; i += 2
            elif st is None and not rest[i].startswith("--"):
                st = rest[i]; i += 1
            else:
                # An unrecognized token here (a typo'd flag, or a stray extra positional) used to
                # be silently SKIPPED — the deeper form of the `task add` silent-ignore bug: even
                # once the bash CLI started rejecting unknown flags, anything reaching this
                # authority directly (the one `task add` is supposed to delegate ALL validation
                # to) still dropped it on the floor with no signal at all.
                print(f"machine.py create: unknown argument: {rest[i]!r}", file=sys.stderr)
                return 1
        conn = open_db(db)
        try:
            tid = create_task(conn, load(mp), project, title, st, **kw)
        except ValueError as ex:
            print(ex, file=sys.stderr); return 1
        print(f"{tid}|{conn.execute('SELECT status FROM tasks WHERE id=?', (tid,)).fetchone()[0]}")
        return 0
    if cmd == "fire":
        db, mp, tid, verb, actor = argv[1:6]
        ctx, rest = {}, argv[6:]
        i = 0
        while i < len(rest):
            a = rest[i]
            if a == "--confirm":
                ctx["confirm"] = True; i += 1
            elif a == "--typed":
                ctx["typed"] = rest[i + 1]; i += 2
            elif a == "--attest":
                ctx.setdefault("attest", {})[rest[i + 1]] = True; i += 2
            elif a == "--verify":
                ctx.setdefault("verifiers", {})[rest[i + 1]] = True; i += 2
            elif a == "--notes":
                ctx["notes"] = rest[i + 1]; i += 2
            elif a == "--verdict":
                ctx["verdict"] = rest[i + 1]; i += 2
            elif a == "--force-overlap":
                ctx["force_overlap"] = True; i += 1
            else:
                i += 1
        conn = open_db(db)
        m = load(mp)
        # Actor-performed script effects, automated for the CLI. The engine deliberately never
        # executes effect.script (see _apply_effect): the ACTOR does the action, then fires the
        # edge. When the edge's owner is a human role and it carries a script effect, do exactly
        # that in that order — pre-validate actor + guards (never take an outward action a gate
        # would refuse), run projects/<p>/scripts/<name>, and fire only on exit 0, so a failed
        # action leaves the board unchanged. A missing script keeps the old declarative meaning
        # (the human did the action by hand). Guards are checked again inside fire(); the CAS in
        # fire() still owns the race where the task moves between script and transition.
        _t = task_row(conn, tid)
        _e = _find_edge(m, _t["status"], verb) if _t else None
        _sc = (_e.get("effect", {}) or {}).get("script") if _e else None
        if _sc and (m.get("roles", {}).get(_e.get("by"), {}) or {}).get("human"):
            try:
                if actor != _e.get("by"):
                    raise GuardFailure(f"actor {actor!r} may not fire this edge (owner is {_e.get('by')!r})")
                _check_guards(conn, m, _e, _t, ctx, actor=actor, home=_home_of(conn))
            except (GuardFailure, ValueError) as ex:
                print(f"  ✗ {ex}", file=sys.stderr); return 1
            _name = _sc.get("name") if isinstance(_sc, dict) else str(_sc)
            _spath = os.path.join(os.path.dirname(os.path.abspath(mp)), "scripts", _name)
            if os.path.isfile(_spath) and os.access(_spath, os.X_OK):
                try:  # task_row's narrow SELECT omits pr_url — fetch it directly
                    _row = conn.execute("SELECT pr_url FROM tasks WHERE id=?", (tid,)).fetchone()
                    _pr = (_row[0] or "") if _row else ""
                except sqlite3.OperationalError:
                    _pr = ""
                _env = dict(os.environ, DAIS_TASK=tid, DAIS_PROJECT=_t["project"], DAIS_PR=_pr)
                print(f"  ▶ {verb}: running scripts/{_name} …", flush=True)
                if subprocess.call([_spath], env=_env) != 0:
                    print(f"  ✗ scripts/{_name} failed — {verb} NOT fired; task unchanged",
                          file=sys.stderr)
                    return 1
        try:
            r = fire(conn, m, tid, verb, actor, ctx)
        except (GuardFailure, ValueError) as ex:
            print(f"  ✗ {ex}", file=sys.stderr); return 1
        extra = ""
        if r["spawned"]:
            extra += "  spawned " + ", ".join(f"{s['id']}({s['rel']}→{s['state']})" for s in r["spawned"])
        if r["encompassed"]:
            extra += "  encompassed " + ", ".join(r["encompassed"])
        print(f"  {r['task']}: {r['from']} --{r['verb']}--> {r['to']}{extra}")
        return 0
    print(f"machine.py: unknown command {cmd!r}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(_main(sys.argv[1:]))
