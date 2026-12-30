#!/usr/bin/env python3
"""claude-quota-hook.py — Official Claude Code `statusLine` passive quota sink for Dais.

Claude Code pipes session metadata JSON (including `rate_limits.five_hour` and
`rate_limits.seven_day` with `used_percentage` and `resets_at`) to stdin on every turn.
This script atomically saves the latest rate-limit snapshot to `~/.dais/claude-quota.json`
so Dais HQ and the scheduler can read real remaining quota & reset times with zero
extra API calls or credential access, and prints a clean compact status line.
"""
import json
import os
import sys
import tempfile
import time
from datetime import datetime, timezone

OUT_PATH = os.environ.get(
    "DAIS_CLAUDE_QUOTA_FILE",
    os.path.join(os.path.expanduser("~"), ".dais", "claude-quota.json"),
)


def _fmt_countdown(resets_at):
    if resets_at is None:
        return ""
    try:
        rem = int(float(resets_at) - time.time())
    except (TypeError, ValueError):
        return ""
    if rem <= 0:
        return "now"
    days, rem = divmod(rem, 86400)
    hrs, rem = divmod(rem, 3600)
    mins = rem // 60
    if days > 0:
        return f"{days}d {hrs}h"
    if hrs > 0:
        return f"{hrs}h {mins}m"
    return f"{mins}m"


def _atomic_write(path, payload):
    parent = os.path.dirname(path)
    os.makedirs(parent, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".claude-quota-", dir=parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2)
        os.replace(tmp, path)
    except OSError:
        try:
            os.remove(tmp)
        except OSError:
            pass


def main():
    raw = sys.stdin.read()
    try:
        data = json.loads(raw) if raw.strip() else {}
    except ValueError:
        data = {}

    rl = data.get("rate_limits") if isinstance(data, dict) else None
    parts = []
    model = ""
    if isinstance(data, dict):
        m = data.get("model")
        model = (m.get("display_name") or m.get("id") or "") if isinstance(m, dict) else str(m or "")

    if isinstance(rl, dict) and (rl.get("five_hour") or rl.get("seven_day")):
        snapshot = {
            "source": "claude_statusline",
            "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "updated_epoch": int(time.time()),
            "model": model,
            "rate_limits": {
                k: rl[k] for k in ("five_hour", "seven_day", "seven_day_sonnet", "seven_day_opus")
                if isinstance(rl.get(k), dict)
            },
        }
        _atomic_write(OUT_PATH, snapshot)

        for label, key in (("5h", "five_hour"), ("7d", "seven_day")):
            b = rl.get(key)
            if isinstance(b, dict) and b.get("used_percentage") is not None:
                try:
                    left = max(0, round(100.0 - float(b["used_percentage"])))
                    cd = _fmt_countdown(b.get("resets_at"))
                    parts.append(f"{label} {left}% left" + (f" ({cd})" if cd else ""))
                except (TypeError, ValueError):
                    pass

    if model and parts:
        print(f"{model} · " + " · ".join(parts))
    elif parts:
        print(" · ".join(parts))
    elif model:
        print(model)


if __name__ == "__main__":
    main()
