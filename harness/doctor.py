#!/usr/bin/env python3
"""`dais doctor` — T3-native workspace preflight.

One line per finding: ✓ fine · ⚠ worth knowing · ✗ blocker. Exit 1 on any ✗.
"""
import os
import shutil
import sqlite3
import subprocess
import sys

HARNESS = os.path.dirname(os.path.abspath(__file__))
if HARNESS not in sys.path:
    sys.path.insert(0, HARNESS)

import board as B
import router
import scheduler as SC


def _projects(home):
    pdir = os.path.join(home, "projects")
    if not os.path.isdir(pdir):
        return []
    return [
        d for d in sorted(os.listdir(pdir))
        if os.path.exists(os.path.join(pdir, d, "project.yaml")) and not B.project_archived(home, d)
    ]


def run(home, root):
    lines, bad = [], False

    def ok(msg):
        lines.append("✓ " + msg)

    def warn(msg):
        lines.append("⚠ " + msg)

    def fail(msg):
        nonlocal bad
        bad = True
        lines.append("✗ " + msg)

    for tool in ("sqlite3", "python3"):
        (ok if shutil.which(tool) else fail)(f"{tool} on PATH" + ("" if shutil.which(tool) else " — required"))

    if shutil.which("gh"):
        ok("gh on PATH (PRs, dais check)")
    else:
        warn("gh not on PATH — coding projects use it for PR checks")

    # T3 bridge status
    t3 = SC.load_t3_config(home)
    if t3.get("webhook_url"):
        ok("T3 webhook configured (%s)" % ("signed" if t3.get("webhook_secret") else "URL token"))
    else:
        warn("T3 webhook not connected — drive Dais via `dais mcp` in T3, or run `dais t3 connect <url>` for autonomous push dispatch")

    # 3D HQ frontend build
    dist_idx = os.path.join(root, "web", "dist", "index.html")
    if os.path.isfile(dist_idx):
        ok("Dais HQ 3D frontend built (web/dist/)")
    else:
        warn("Dais HQ 3D frontend not built — run `cd web && npm install && npm run build`")

    # DB + migrations
    db = os.path.join(home, "dais.db")
    if os.path.exists(db):
        try:
            conn = sqlite3.connect(db, timeout=10)
            applied = {r[0] for r in conn.execute("SELECT filename FROM schema_version")}
            mig = sorted(f for f in os.listdir(os.path.join(root, "harness", "migrations")) if f.endswith(".sql"))
            pending = [f for f in mig if f not in applied]
            if pending:
                warn(f"{len(pending)} pending migration(s): {', '.join(pending)} — run `dais migrate`")
            else:
                ok(f"schema up to date ({len(mig)} migrations)")
        except sqlite3.Error as ex:
            fail(f"dais.db unreadable: {ex}")
    else:
        warn("no dais.db yet (dais init creates it)")

    # Projects (repo is optional for non-code departments like marketing/support/ops)
    for p in _projects(home):
        repo = B.project_repo_path(home, p)
        if not repo:
            ok(f"{p}: non-repo department (runs in T3 scratch/workspace)")
        elif not os.path.isdir(repo):
            warn(f"{p}: repo not found at {repo}")
        elif not os.path.isdir(os.path.join(repo, ".git")):
            warn(f"{p}: {repo} is not a git repo")
        else:
            try:
                has_origin = subprocess.run(
                    ["git", "-C", repo, "remote", "get-url", "origin"],
                    capture_output=True, timeout=10,
                ).returncode == 0
            except (OSError, subprocess.TimeoutExpired):
                has_origin = False
            (ok if has_origin else warn)(f"{p}: repo {repo}" + ("" if has_origin else " (no origin remote)"))
        ctx = os.path.join(home, "projects", p, "CONTEXT.md")
        if os.path.exists(ctx) and os.path.getsize(ctx) > 24000:
            warn(f"{p}: CONTEXT.md is {os.path.getsize(ctx) // 1000}KB — keep under 24KB")

    if not os.path.exists(os.path.join(home, "CONTEXT.md")):
        warn("no workspace CONTEXT.md (dais init writes one)")

    if os.path.exists(os.path.join(home, "projects", ".paused")):
        warn("the loop is PAUSED (dais resume)")
    return lines, bad


def main(argv):
    home = argv[0] if argv else os.environ.get("DAIS_HOME", ".")
    root = argv[1] if len(argv) > 1 else os.path.dirname(HARNESS)
    lines, bad = run(home, root)
    print(f"dais doctor — {home}")
    for l in lines:
        print("  " + l)
    print("  " + ("FIX the ✗ lines before running" if bad else "no blockers"))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
