#!/usr/bin/env python3
"""dais dashboard — plain CLI renderers (`dais status`, `dais project`) and shared board helpers.

The old curses TUI (`dais top`) is retired; live visual control lives in the 3D HQ (`dais web`)
and T3 Code (`dais mcp`).
"""
import datetime as _dt
import os
import sys
import time

import machine as MC
import router
from cost import _k as fmt_tokens
from board import (  # noqa: F401
    ROOT, HOME, DB, sqlite3,
    _parse, minutes_between, seconds_between, utc_now,
    Task, Run, Project, Snapshot,
    connect, _has_column,
    project_field, project_repo_path, agent_model, agent_provider, stage_goal, _load_machine,
    tick_journal, tick_reason_line, entered_at, workspace_name,
    _PRIO, load_snapshot, load_runs, attach_run_tasks, runs_touching,
)


def fmt_budget(b):
    if b["unit"] == "usd":
        return "$%.2f/$%.2f" % (b["spent"], b["limit"])
    return "%s/%s tokens" % (fmt_tokens(b["spent"]), fmt_tokens(b["limit"]))


def over_budget_tasks_in(snap):
    out = []
    for p in (snap.projects if snap else []):
        for _st, ts in p.tasks_by_status.items():
            for t in ts:
                if getattr(t, "over_budget", None):
                    out.append((p.name, t))
    return out


def truncate_words(s, width):
    s = (s or "").strip()
    if len(s) <= width:
        return s
    if width <= 1:
        return "…"
    cut = s[:width - 1]
    sp = cut.rfind(" ")
    if sp > 0:
        cut = cut[:sp]
    return cut.rstrip() + "…"


def fmt_model(model):
    return (model or "").removeprefix("claude-")


def _age_str(secs):
    if secs is None or secs < 60:
        return ""
    if secs < 3600:
        return f"{secs // 60}m"
    if secs < 172800:
        return f"{secs // 3600}h"
    return f"{secs // 86400}d"


def fmt_age(utc_ts, now):
    return _age_str(seconds_between(utc_ts, now))


def to_local_hhmm(utc_ts, with_secs=False):
    pa = _parse(utc_ts)
    if pa is None:
        return "--:--:--" if with_secs else "--:--"
    local = pa.replace(tzinfo=_dt.timezone.utc).astimezone()
    return local.strftime("%H:%M:%S" if with_secs else "%H:%M")


def short_summary(summary, limit=1):
    if not summary:
        return ""
    parts = [p.strip() for p in summary.split(",") if p.strip()]
    out = summary if len(parts) <= limit else ", ".join(parts[:limit]) + f" (+{len(parts) - limit} more)"
    return out.replace("→", " → ")


def gate_count(snap, running_ids=frozenset()):
    n = 0
    for p in snap.projects:
        for st, tasks in p.tasks_by_status.items():
            if p.machine and MC.band_of(p.machine, st) == "NEEDS YOU":
                n += sum(1 for t in tasks if (p.name, t.id) not in running_ids)
    return n


def _known_task(rr):
    if not rr:
        return ""
    return rr.claim or (rr.task_ids[0] if rr.task_ids else "") or (rr.task_id or "")


def running_threads(snap, now=None, root=HOME):
    now = now or utc_now()
    out = []
    for p in snap.projects:
        for lr in (p.live_runs or []):
            out.append(dict(
                project=p.name,
                agent=lr["agent"],
                since=lr["since"],
                run_id=lr["run_id"],
                secs=seconds_between(lr["since"], now),
                task=lr.get("task_id") or "",
                model=lr.get("model"),
                provider=lr.get("provider"),
                thread_id=lr.get("thread_id"),
                thread_link=lr.get("thread_link"),
                activity=lr.get("activity"),
            ))
    return out


def watch_state(root):
    """Return (state, interval, parallel): 'paused' | 'running' | 'stopped'."""
    if os.path.exists(os.path.join(root, "projects", ".paused")):
        return ("paused", None, None)
    pidf = os.path.join(root, "projects", ".watch.pid")
    if os.path.exists(pidf):
        try:
            parts = open(pidf, encoding="utf-8").read().split()
            pid = int(parts[0])
            os.kill(pid, 0)
            iv = int(parts[1]) if len(parts) > 1 else 30
            par = int(parts[2]) if len(parts) > 2 else 3
            return ("running", iv, par)
        except (OSError, ValueError, IndexError):
            pass
    return ("stopped", None, None)


def color_enabled():
    return sys.stdout.isatty() and not os.environ.get("NO_COLOR")


def colors(enabled):
    keys = ("C0", "CB", "CD", "CR", "CG", "CY", "CM", "CC", "CW")
    if not enabled:
        return {k: "" for k in keys}
    return dict(
        C0="\033[0m", CB="\033[1m", CD="\033[2m", CR="\033[31m",
        CG="\033[32m", CY="\033[33m", CM="\033[35m", CC="\033[36m", CW="\033[97m",
    )


def render_plain(snap, color=None):
    if color is None:
        color = color_enabled()
    c = colors(color)
    out = []
    P = out.append

    label = f"DAIS · {snap.workspace}" if snap.workspace else "DAIS · STATUS"
    P("")
    P(f"{c['CB']}{c['CW']}══════════ {label} ══════════{c['C0']}")
    flags = []
    live_n = sum(len(p.live_runs) for p in snap.projects)
    gates = gate_count(snap)
    if live_n:
        flags.append(f"{c['CG']}● {live_n} running{c['C0']}")
    if gates:
        flags.append(f"{c['CY']}◆ {gates} need you{c['C0']}")
    if snap.cooling:
        flags.append(f"{c['CR']}❄ cooling: {', '.join(snap.cooling)}{c['C0']}")
    if snap.budget:
        bcol = c["CR"] if snap.budget["over"] else c["CD"]
        flags.append(f"{bcol}budget {fmt_budget(snap.budget)}{c['C0']}")
    if flags:
        P("  " + "  ·  ".join(flags))

    for p in snap.projects:
        P("")
        ytag = f"  {c['CY']}⚡ YOLO{c['C0']}" if p.yolo else ""
        P(f"{c['CB']}{c['CW']}▌ {p.name}{c['C0']}{ytag}")
        if p.stage_goal:
            P(f"  {c['CD']}{truncate_words(p.stage_goal, 96)}{c['C0']}")
        for lr in p.live_runs:
            act = f" — {lr['activity']}" if lr.get("activity") else ""
            tid = f" [{lr['task_id']}]" if lr.get("task_id") else ""
            mdl = f" ({lr.get('provider') or ''}/{fmt_model(lr.get('model'))})" if lr.get("model") else ""
            P(f"  {c['CG']}▶ {lr['agent']}{tid}{mdl}{act}{c['C0']}")
        bands = MC.bands(p.machine) if p.machine else {}
        for band, bcol in (("NEEDS YOU", c["CY"]), ("QUEUED", c["CC"]), ("WAITING", c["CD"])):
            items = []
            for st in bands.get(band, []):
                for t in p.tasks_by_status.get(st, []):
                    items.append(t)
            if not items:
                continue
            P(f"  {bcol}{band}{c['C0']}")
            for t in items:
                age = fmt_age(entered_at(t), snap.ts)
                badge = "⛔ " if t.over_budget else ("⛓ " if t.blocked else "")
                st_lbl = t.status.replace("_", " ")
                P(f"    {t.id:<10} {c['CD']}{st_lbl:<16}{c['C0']} {badge}{truncate_words(t.title, 62)}"
                  + (f"  {c['CD']}{age}{c['C0']}" if age else ""))
        if p.last_tick and not p.live_runs:
            P(f"  {c['CD']}⏱ {tick_reason_line(p.last_tick)}{c['C0']}")

    if snap.recent_runs:
        P("")
        P(f"{c['CB']}Recent runs{c['C0']}")
        for r in snap.recent_runs[:6]:
            sc = c["CG"] if r.status == "succeeded" else (c["CR"] if r.status in ("failed", "capped") else c["CY"])
            tok = f" · {fmt_tokens(r.input_tokens)} tok" if r.input_tokens else ""
            usd = f" · ${r.cost_usd:.2f}" if r.cost_usd is not None else ""
            P(f"  {c['CD']}{to_local_hhmm(r.started_at)}{c['C0']}  {sc}{r.status:<11}{c['C0']} {r.agent:<20}"
              f" {c['CD']}{fmt_model(r.model)}{tok}{usd}{c['C0']}  {short_summary(r.summary)}")
    P("")
    return "\n".join(out)


def render_project(root, name, color=None):
    if color is None:
        color = color_enabled()
    c = colors(color)
    out = []
    P = out.append

    pdir = os.path.join(root, "projects", name)
    if not os.path.isdir(pdir):
        return f"no such project: {name}"

    P("")
    P(f"{c['CB']}{c['CW']}▌ {name}{c['C0']}")
    for key in ("repo", "github", "t3_project_id", "priority"):
        v = project_field(root, name, key)
        if v:
            P(f"  {c['CD']}{key}:{c['C0']} {v}")
    goal = stage_goal(root, name)
    if goal:
        P(f"  {c['CD']}stage goal:{c['C0']} {truncate_words(goal, 90)}")

    P("")
    P(f"  {c['CB']}cast{c['C0']} {c['CD']}(role · access · trigger · T3 provider · model @ effort){c['C0']}")
    for r in router.cast(root, name):
        if r["name"] == "founder":
            continue
        s = router.agent_setup(root, name, r["name"])
        pb = f"  {c['CD']}[{s['playbook']}]{c['C0']}" if s["playbook"] != "code" else ""
        shown_model = s["model"] or "(provider default)"
        P(f"    {r['name']:<10} {s['access']:<7} {s['trigger']:<10} "
          f"{s['provider']} · {shown_model}{' @ ' + s['effort'] if s['effort'] else ''}{pb}")
    P(f"    {'founder':<10} {c['CD']}(human — gates ◆){c['C0']}")

    m = _load_machine(root, name)
    if m:
        P("")
        P(f"  {c['CB']}machine{c['C0']} {c['CD']}({m.get('name', '?')} — state → who acts){c['C0']}")
        for st, meta in m.get("states", {}).items():
            if meta.get("terminal"):
                continue
            role = MC.dispatch_role(m, st)
            band = MC.band_of(m, st)
            if role:
                who = role
            elif band == "NEEDS YOU":
                who = c["CY"] + "◆ founder" + c["C0"]
            else:
                who = c["CD"] + "(parks/awaits)" + c["C0"]
            P(f"    {st.replace('_', ' '):<18} → {who}")
    P("")
    return "\n".join(out)


def main(argv):
    import argparse
    ap = argparse.ArgumentParser(prog="dashboard")
    ap.add_argument("--project", default=None)
    args = ap.parse_args(argv)
    if args.project:
        print(render_project(HOME, args.project))
        return 0
    with connect() as conn:
        print(render_plain(load_snapshot(conn)))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
