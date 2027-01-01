#!/usr/bin/env python3
"""t3_usage.py — Real-time, read-only token & cost reader from T3 Code's local state.

Reads T3 Code's live `statev2.sqlite` (`orchestration_v2_projection_provider_turns`)
strictly in read-only mode (`mode=ro`) and prices turns with T3's own
`usage-model-rates.json`.

Provides:
  - Rolling 5-hour window (`w5h`), Today (`today`), and 7-day (`w7d`) usage per provider
    (and overall totals), including input/uncached/cached/cache_create/output/reasoning
    tokens, cache hit %, active running turns, API-equivalent USD cost, and per-model breakdown.
  - Per-provider budget headroom against optional `dais.yaml` limits:
      daily_budget: 150M  (or $50)
      provider_5h_budget: claudeAgent=30M, antigravity=150M
      provider_daily_budget: claudeAgent=80M, antigravity=300M
  - 14-day daily token series by provider for the Dais HQ Analytics chart.
  - Per-thread token/cost lookup for syncing Dais run records.

Zero external dependencies; degrades gracefully (`available: False`) if T3 userdata is absent.
"""
import json
import os
import re
import shutil
import sqlite3
import subprocess
import threading
import time
from datetime import datetime, timedelta, timezone

_CACHE_TTL = 3.0
_QUOTA_TTL = 60.0
_CLAUDE_PROBE_MIN_GAP = 120.0   # at most one tiny Haiku probe every 2 min when Claude has new turns
_CLAUDE_PROBE_MAX_AGE = 1800.0  # or refresh after 30 min if stale
_snapshot_cache = {}   # key -> (ts, payload)
_rates_cache = {"path": None, "mtime": None, "index": {}}
_agy_cache = {"ts": 0.0, "data": None, "refreshing": False}
_agy_lock = threading.Lock()
_claude_probe = {"ts": 0.0, "turns": -1, "refreshing": False}
_claude_lock = threading.Lock()

PROVIDER_LABELS = {
    "claudeAgent": "Claude",
    "antigravity": "Antigravity",
    "codex": "Codex",
    "cursor": "Grok Build",
    "githubCopilot": "Copilot",
    "opencode": "OpenCode",
}

_EFFORT_SUFFIX_RE = re.compile(r"-(low|medium|high|xhigh|max|minimal)$", re.IGNORECASE)


def userdata_dir():
    env = os.environ.get("DAIS_T3_USERDATA", "").strip()
    if env:
        return os.path.expanduser(env)
    return os.path.join(os.path.expanduser("~"), ".t3", "userdata")


def state_db_path(udir=None):
    return os.path.join(udir or userdata_dir(), "statev2.sqlite")


def rates_path(udir=None):
    return os.path.join(udir or userdata_dir(), "usage-model-rates.json")


def _open_ro(db_path):
    # Strictly read-only SQLite URI so we never block or write to T3's live WAL database.
    uri = "file:" + db_path + "?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=1.5)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA query_only = ON")
        conn.execute("PRAGMA busy_timeout = 1500")
    except sqlite3.Error:
        pass
    return conn


def _normalize_model(name):
    if not name:
        return ""
    s = str(name).strip().lower()
    if "/" in s:
        s = s.rsplit("/", 1)[-1]
    if "@" in s:
        s = s.split("@", 1)[0]
    s = _EFFORT_SUFFIX_RE.sub("", s)
    return s


def _load_rates(udir=None):
    rp = rates_path(udir)
    if not os.path.isfile(rp):
        return {}
    try:
        mt = os.path.getmtime(rp)
    except OSError:
        return {}
    if _rates_cache["path"] == rp and _rates_cache["mtime"] == mt:
        return _rates_cache["index"]
    idx = {}
    try:
        raw = json.loads(open(rp, encoding="utf-8").read())
        doc = raw.get("document") if isinstance(raw, dict) else None
        if not isinstance(doc, dict):
            doc = raw if isinstance(raw, dict) else {}
        for key, entry in doc.items():
            if not isinstance(entry, dict):
                continue
            inp = entry.get("input_cost_per_token")
            out = entry.get("output_cost_per_token")
            if inp is None and out is None:
                continue
            rate = (
                float(inp or 0.0),
                float(out or 0.0),
                float(entry.get("cache_read_input_token_cost") or 0.0),
                float(entry.get("cache_creation_input_token_cost") or 0.0),
            )
            lk = key.lower()
            idx[lk] = rate
            base = _normalize_model(lk)
            # Prefer non-prefixed canonical entries over vendor-prefixed ones when colliding.
            if base and (base not in idx or "/" not in lk):
                idx[base] = rate
    except Exception:
        idx = {}
    _rates_cache["path"] = rp
    _rates_cache["mtime"] = mt
    _rates_cache["index"] = idx
    return idx


def lookup_rate(model, rates):
    if not model or not rates:
        return None
    low = str(model).strip().lower()
    if low in rates:
        return rates[low]
    norm = _normalize_model(low)
    if norm in rates:
        return rates[norm]
    # Dotted/hyphen variant (e.g. claude-opus-4.6 vs claude-opus-4-6)
    alt = norm.replace(".", "-")
    if alt in rates:
        return rates[alt]
    return None


def estimate_cost(model, inp, cached, cache_create, out, rates):
    rate = lookup_rate(model, rates)
    if not rate:
        return None
    r_in, r_out, r_cache_read, r_cache_create = rate
    uncached = max(0, int(inp) - int(cached) - int(cache_create))
    # If provider didn't list cache_read rate, fall back to 10% of input rate only if cached > 0
    eff_cache_read = r_cache_read if r_cache_read > 0 else (r_in * 0.1 if cached > 0 else 0.0)
    eff_cache_create = r_cache_create if r_cache_create > 0 else (r_in * 1.25 if cache_create > 0 else 0.0)
    return (
        uncached * r_in
        + int(cached) * eff_cache_read
        + int(cache_create) * eff_cache_create
        + int(out) * r_out
    )


def parse_budget_spec(text):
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
    elif t[-1:].lower() == "b":
        mult, t = 1000000000, t[:-1]
    try:
        return ("tokens", int(float(t) * mult))
    except ValueError:
        return None


def _parse_provider_budgets(text):
    """Parse 'claudeAgent=30M, antigravity=150M' or 'claudeAgent: $25, antigravity: 120M'."""
    out = {}
    if not text:
        return out
    for part in str(text).split(","):
        part = part.strip()
        if not part:
            continue
        sep = "=" if "=" in part else (":" if ":" in part else None)
        if not sep:
            continue
        k, v = part.split(sep, 1)
        spec = parse_budget_spec(v.strip())
        if k.strip() and spec and spec[1] > 0:
            out[k.strip()] = spec
    return out


def _yaml_val(root, key):
    if not root:
        return ""
    p = os.path.join(root, "dais.yaml")
    if not os.path.isfile(p):
        return ""
    try:
        text = open(p, encoding="utf-8").read()
    except OSError:
        return ""
    m = re.search(rf"(?m)^{re.escape(key)}:\s*(.+?)\s*$", text)
    if not m:
        return ""
    val = m.group(1).strip()
    if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
        val = val[1:-1]
    return val


def load_limits(root=None):
    raw_floor = os.environ.get("DAIS_MIN_REMAINING_PCT") or _yaml_val(root, "min_remaining_pct")
    try:
        floor = float(raw_floor) if str(raw_floor).strip() != "" else 10.0
    except ValueError:
        floor = 10.0
    floor = max(0.0, min(95.0, floor))
    return {
        "daily": parse_budget_spec(os.environ.get("DAIS_DAILY_BUDGET") or _yaml_val(root, "daily_budget")),
        "provider_5h": _parse_provider_budgets(
            os.environ.get("DAIS_PROVIDER_5H_BUDGET") or _yaml_val(root, "provider_5h_budget")
        ),
        "provider_daily": _parse_provider_budgets(
            os.environ.get("DAIS_PROVIDER_DAILY_BUDGET") or _yaml_val(root, "provider_daily_budget")
        ),
        "min_remaining_pct": floor,
    }


# --------------------------------------------------------------------------- #
# Live provider quota remainders (Antigravity `agy usage --json` + Claude statusLine)
# --------------------------------------------------------------------------- #
def _quota_status(remaining_pct, floor_pct):
    if floor_pct > 0 and remaining_pct <= floor_pct:
        return "over"
    if remaining_pct <= max(floor_pct + 5.0, 15.0):
        return "near"
    if remaining_pct <= 25.0:
        return "warn"
    return "ok"


def _find_agy_bin():
    for cand in (
        os.environ.get("DAIS_AGY_BIN", "").strip(),
        shutil.which("agy") or "",
        os.path.join(os.path.expanduser("~"), ".local", "bin", "agy"),
        "/opt/homebrew/bin/agy",
    ):
        if cand and os.path.isfile(cand) and os.access(cand, os.X_OK):
            return cand
    return None


def _fetch_agy_raw():
    qf = os.environ.get("DAIS_AGY_QUOTA_FILE", "").strip()
    if qf:
        try:
            return json.loads(open(qf, encoding="utf-8").read())
        except Exception:
            return None
    if os.environ.get("DAIS_AGY_DISABLE", "").strip() in ("1", "true", "yes"):
        return None
    agy = _find_agy_bin()
    if not agy:
        return None
    try:
        p = subprocess.run([agy, "usage", "--json"], capture_output=True, text=True, timeout=8)
        if p.returncode != 0 or not p.stdout.strip():
            return None
        return json.loads(p.stdout)
    except Exception:
        return None


def _get_agy_raw(use_cache=True):
    # Explicit fixture override never uses background thread cache
    if os.environ.get("DAIS_AGY_QUOTA_FILE", "").strip():
        return _fetch_agy_raw()
    if not use_cache:
        data = _fetch_agy_raw()
        with _agy_lock:
            _agy_cache["ts"] = time.monotonic()
            _agy_cache["data"] = data
        return data
    now_m = time.monotonic()
    with _agy_lock:
        age = now_m - _agy_cache["ts"]
        if _agy_cache["ts"] > 0 and age < _QUOTA_TTL:
            return _agy_cache["data"]
        if _agy_cache["ts"] == 0:
            # First call: fetch synchronously once (fast ~300ms) so initial UI has live numbers
            pass
        elif not _agy_cache["refreshing"]:
            _agy_cache["refreshing"] = True
            prev = _agy_cache["data"]

            def _bg():
                data = _fetch_agy_raw()
                with _agy_lock:
                    _agy_cache["ts"] = time.monotonic()
                    if data is not None:
                        _agy_cache["data"] = data
                    _agy_cache["refreshing"] = False

            threading.Thread(target=_bg, daemon=True).start()
            return prev
        else:
            return _agy_cache["data"]

    data = _fetch_agy_raw()
    with _agy_lock:
        _agy_cache["ts"] = time.monotonic()
        _agy_cache["data"] = data
    return data


def _format_reset_in(reset_dt, now_dt):
    if not reset_dt:
        return None
    sec = int((reset_dt - now_dt).total_seconds())
    return max(0, sec)


def read_antigravity_quota(floor_pct=10.0, now_dt=None, use_cache=True):
    """Parse live `agy usage --json` output into structured remaining % & reset countdowns."""
    raw = _get_agy_raw(use_cache=use_cache)
    if not isinstance(raw, dict):
        return None
    groups = ((raw.get("command") or {}).get("data") or {}).get("groups")
    if not isinstance(groups, list) or not groups:
        return None
    now_dt = now_dt or datetime.now(timezone.utc)

    parsed_groups = []
    primary_buckets = []
    for g in groups:
        if not isinstance(g, dict):
            continue
        gname = str(g.get("name") or "")
        gbuckets = []
        for b in g.get("buckets") or []:
            if not isinstance(b, dict) or b.get("remaining_fraction") is None:
                continue
            rem_f = max(0.0, min(1.0, float(b["remaining_fraction"])))
            rem_pct = round(rem_f * 100.0, 1)
            used_pct = round((1.0 - rem_f) * 100.0, 1)
            rt = b.get("reset_time") or None
            rdt = _parse_iso(rt) if rt else None
            win = str(b.get("window") or "")
            item = {
                "id": str(b.get("id") or win),
                "label": "5h" if win == "5h" else ("Weekly" if win == "weekly" else str(b.get("name") or win)),
                "window": win,
                "remaining_pct": rem_pct,
                "used_pct": used_pct,
                "reset_at": rt,
                "reset_in_s": _format_reset_in(rdt, now_dt),
                "expired": False,
                "status": _quota_status(rem_pct, floor_pct),
            }
            gbuckets.append(item)
        if gbuckets:
            # Sort 5h before weekly
            gbuckets.sort(key=lambda x: (0 if x["window"] == "5h" else 1, x["id"]))
            parsed_groups.append({"name": gname, "buckets": gbuckets})
            if not primary_buckets and "gemini" in gname.lower():
                primary_buckets = gbuckets

    if not primary_buckets and parsed_groups:
        primary_buckets = parsed_groups[0]["buckets"]
    if not primary_buckets:
        return None

    min_rem = min(b["remaining_pct"] for b in primary_buckets)
    rank = {"over": 3, "near": 2, "warn": 1, "ok": 0}
    status = max((b["status"] for b in primary_buckets), key=lambda s: rank.get(s, 0))
    return {
        "source": "agy_cli",
        "updated_at": now_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "floor_pct": floor_pct,
        "min_remaining_pct": min_rem,
        "status": status,
        "buckets": primary_buckets,
        "groups": parsed_groups,
    }


def claude_quota_path():
    return os.environ.get(
        "DAIS_CLAUDE_QUOTA_FILE",
        os.path.join(os.path.expanduser("~"), ".dais", "claude-quota.json"),
    )


def _find_claude_bin():
    for cand in (
        os.environ.get("DAIS_CLAUDE_BIN", "").strip(),
        shutil.which("claude") or "",
        os.path.join(os.path.expanduser("~"), ".local", "bin", "claude"),
        "/opt/homebrew/bin/claude",
    ):
        if cand and os.path.isfile(cand) and os.access(cand, os.X_OK):
            return cand
    return None


def parse_claude_stream_rate_limit(stdout_text):
    """Extract `five_hour` and `seven_day` from `claude -p --output-format stream-json --verbose`."""
    for line in (stdout_text or "").splitlines():
        line = line.strip()
        if not line or "rate_limit_event" not in line:
            continue
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        if ev.get("type") != "rate_limit_event":
            continue
        info = ev.get("rate_limit_info") or {}
        uw = info.get("unifiedWindows") or {}
        rl = {}
        for key in ("five_hour", "seven_day"):
            w = uw.get(key)
            if isinstance(w, dict) and w.get("utilization") is not None:
                util = float(w["utilization"])
                # Claude emits utilization as 0..1 fraction (e.g. 0.02 -> 2%)
                used_pct = round(util * 100.0, 2) if util <= 1.0 else round(util, 2)
                rl[key] = {
                    "used_percentage": used_pct,
                    "resets_at": w.get("resetsAt") or w.get("resets_at"),
                }
        if rl:
            return rl
    return None


def _probe_claude_quota_once():
    """Run a minimal `claude -p` Haiku call with no tools/session to capture official `rate_limit_event`."""
    if os.environ.get("DAIS_CLAUDE_PROBE_DISABLE", "").strip() in ("1", "true", "yes"):
        return None
    if os.environ.get("DAIS_CLAUDE_QUOTA_FILE", "").strip():
        # Respect explicit test fixture overrides without mutating them
        return None
    cli = _find_claude_bin()
    if not cli:
        return None
    try:
        p = subprocess.run(
            [
                cli, "-p",
                "--model", "claude-haiku-5-5",
                "--no-session-persistence",
                "--tools", "",
                "--max-turns", "1",
                "--output-format", "stream-json",
                "--verbose",
                "ok",
            ],
            capture_output=True,
            text=True,
            timeout=25,
        )
        rl = parse_claude_stream_rate_limit(p.stdout)
        if not rl:
            return None
        now_dt = datetime.now(timezone.utc)
        payload = {
            "source": "claude_cli_probe",
            "updated_at": now_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "updated_epoch": int(now_dt.timestamp()),
            "rate_limits": rl,
        }
        qp = claude_quota_path()
        os.makedirs(os.path.dirname(qp), exist_ok=True)
        tmp = qp + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2)
        os.replace(tmp, qp)
        return payload
    except Exception:
        return None


def _maybe_refresh_claude_quota(claude_turns, current_quota, now_dt):
    """Kick off a non-blocking background Claude quota refresh only when Claude has new T3 turns,
    a reset window just expired, or the cached file is missing/stale."""
    if os.environ.get("DAIS_CLAUDE_PROBE_DISABLE", "").strip() in ("1", "true", "yes"):
        return
    if os.environ.get("DAIS_CLAUDE_QUOTA_FILE", "").strip():
        return
    now_m = time.monotonic()
    file_age = None
    qp = claude_quota_path()
    if os.path.isfile(qp):
        try:
            file_age = time.time() - os.path.getmtime(qp)
        except OSError:
            file_age = None
    expired = bool(current_quota and any(b.get("expired") for b in (current_quota.get("buckets") or [])))

    with _claude_lock:
        if _claude_probe["refreshing"]:
            return
        since_last = now_m - _claude_probe["ts"] if _claude_probe["ts"] > 0 else 1e9
        turns_grew = _claude_probe["turns"] >= 0 and claude_turns > _claude_probe["turns"]
        # First call after startup: record baseline turns; refresh if file is missing, expired, or >10m old with recent turns
        first_stale = _claude_probe["turns"] < 0 and (
            current_quota is None
            or expired
            or (file_age is not None and file_age > 600 and claude_turns > 0)
        )
        should_probe = (
            first_stale
            or (expired and since_last >= _CLAUDE_PROBE_MIN_GAP)
            or (turns_grew and since_last >= _CLAUDE_PROBE_MIN_GAP)
            or (claude_turns > 0 and file_age is not None and file_age >= _CLAUDE_PROBE_MAX_AGE and since_last >= _CLAUDE_PROBE_MIN_GAP)
        )
        if not should_probe:
            if _claude_probe["turns"] < 0:
                _claude_probe["turns"] = claude_turns
            return
        _claude_probe["refreshing"] = True
        _claude_probe["ts"] = now_m
        _claude_probe["turns"] = claude_turns

    def _bg():
        try:
            _probe_claude_quota_once()
            _snapshot_cache.clear()
        finally:
            with _claude_lock:
                _claude_probe["refreshing"] = False

    threading.Thread(target=_bg, daemon=True).start()


def read_claude_quota(floor_pct=10.0, now_dt=None):
    """Read passive Claude Code `statusLine` rate-limit snapshot from `~/.dais/claude-quota.json`."""
    qp = claude_quota_path()
    if not os.path.isfile(qp):
        return None
    try:
        raw = json.loads(open(qp, encoding="utf-8").read())
    except Exception:
        return None
    rl = raw.get("rate_limits") if isinstance(raw, dict) else None
    if not isinstance(rl, dict):
        return None

    now_dt = now_dt or datetime.now(timezone.utc)
    now_epoch = now_dt.timestamp()
    buckets = []
    for key, win, label in (
        ("five_hour", "5h", "5h"),
        ("seven_day", "weekly", "Weekly"),
        ("seven_day_sonnet", "weekly_sonnet", "Weekly Sonnet"),
    ):
        entry = rl.get(key)
        if not isinstance(entry, dict) or entry.get("used_percentage") is None:
            continue
        used_pct = max(0.0, min(100.0, float(entry["used_percentage"])))
        rem_pct = round(100.0 - used_pct, 1)
        ra = entry.get("resets_at")
        reset_at = None
        reset_in_s = None
        expired = False
        if ra is not None:
            try:
                if isinstance(ra, (int, float)) or str(ra).replace(".", "", 1).isdigit():
                    repoch = float(ra)
                    rdt = datetime.fromtimestamp(repoch, tz=timezone.utc)
                else:
                    rdt = _parse_iso(ra)
                    repoch = rdt.timestamp() if rdt else None
                if rdt and repoch is not None:
                    reset_at = rdt.strftime("%Y-%m-%dT%H:%M:%SZ")
                    diff = int(repoch - now_epoch)
                    if diff <= 0:
                        expired = True
                        reset_in_s = 0
                    else:
                        reset_in_s = diff
            except Exception:
                pass
        st = "ok" if expired else _quota_status(rem_pct, floor_pct)
        buckets.append({
            "id": key,
            "label": label,
            "window": win,
            "remaining_pct": 100.0 if expired else rem_pct,
            "used_pct": 0.0 if expired else round(used_pct, 1),
            "reset_at": reset_at,
            "reset_in_s": reset_in_s,
            "expired": expired,
            "status": st,
        })

    if not buckets:
        return None
    active_buckets = [b for b in buckets if not b["expired"]] or buckets
    min_rem = min(b["remaining_pct"] for b in active_buckets)
    rank = {"over": 3, "near": 2, "warn": 1, "ok": 0}
    status = max((b["status"] for b in active_buckets), key=lambda s: rank.get(s, 0))
    return {
        "source": raw.get("source") or "claude_statusline",
        "updated_at": raw.get("updated_at") or now_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "floor_pct": floor_pct,
        "min_remaining_pct": min_rem,
        "status": status,
        "buckets": buckets,
    }


def _empty_bucket():
    return {
        "turns": 0,
        "active_turns": 0,
        "input_tokens": 0,
        "uncached_input_tokens": 0,
        "cached_input_tokens": 0,
        "cache_creation_tokens": 0,
        "output_tokens": 0,
        "reasoning_tokens": 0,
        "total_tokens": 0,
        "cost_usd": 0.0,
        "_priced_turns": 0,
        "_models": {},
    }


def _add_turn(bucket, model, inp, cached, cache_create, out, reasoning, cost):
    uncached = max(0, inp - cached - cache_create)
    bucket["turns"] += 1
    bucket["input_tokens"] += inp
    bucket["uncached_input_tokens"] += uncached
    bucket["cached_input_tokens"] += cached
    bucket["cache_creation_tokens"] += cache_create
    bucket["output_tokens"] += out
    bucket["reasoning_tokens"] += reasoning
    bucket["total_tokens"] += inp + out
    if cost is not None:
        bucket["cost_usd"] += cost
        bucket["_priced_turns"] += 1
    if model:
        m = bucket["_models"].setdefault(model, {"model": model, "turns": 0, "tokens": 0, "cost_usd": 0.0})
        m["turns"] += 1
        m["tokens"] += inp + out
        if cost is not None:
            m["cost_usd"] += cost


def _finalize_bucket(b, budget_spec=None):
    inp = b["input_tokens"]
    cached = b["cached_input_tokens"]
    cache_pct = round(100.0 * cached / inp) if inp > 0 else 0
    cost = round(b["cost_usd"], 4) if b["_priced_turns"] > 0 else None
    models = sorted(b["_models"].values(), key=lambda x: (-x["tokens"], x["model"]))[:6]
    for m in models:
        m["cost_usd"] = round(m["cost_usd"], 4)
    out = {
        "turns": b["turns"],
        "active_turns": b["active_turns"],
        "input_tokens": inp,
        "uncached_input_tokens": b["uncached_input_tokens"],
        "cached_input_tokens": cached,
        "cache_creation_tokens": b["cache_creation_tokens"],
        "output_tokens": b["output_tokens"],
        "reasoning_tokens": b["reasoning_tokens"],
        "total_tokens": b["total_tokens"],
        "cache_hit_pct": cache_pct,
        "cost_usd": cost,
        "models": models,
    }
    if budget_spec:
        unit, limit = budget_spec
        spent = (cost or 0.0) if unit == "usd" else b["total_tokens"]
        pct = round(100.0 * spent / max(1e-9, limit), 1)
        status = "over" if spent >= limit else ("near" if pct >= 90 else ("warn" if pct >= 75 else "ok"))
        out["budget"] = {
            "unit": unit,
            "limit": limit,
            "spent": round(spent, 4) if unit == "usd" else int(spent),
            "pct": pct,
            "over": spent >= limit,
            "status": status,
        }
    else:
        out["budget"] = None
    return out


def _parse_iso(ts):
    if not ts:
        return None
    s = str(ts).strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except ValueError:
        return None


def read_usage(root=None, days=14, udir=None, now=None, use_cache=True):
    """Return a real-time structured T3 usage snapshot across all providers."""
    ud = udir or userdata_dir()
    dbp = state_db_path(ud)
    days = max(1, min(int(days or 14), 90))
    ckey = (root or "", ud, days)
    if use_cache and now is None:
        cached = _snapshot_cache.get(ckey)
        if cached and (time.monotonic() - cached[0]) < _CACHE_TTL:
            return cached[1]

    if not os.path.isfile(dbp):
        return {
            "available": False,
            "source": "t3",
            "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "providers": [],
            "totals": {},
            "daily": {"days": [], "by_provider": {}},
        }

    now_dt = now if isinstance(now, datetime) else datetime.now(timezone.utc)
    if now_dt.tzinfo is None:
        now_dt = now_dt.replace(tzinfo=timezone.utc)
    w5h_cut = now_dt - timedelta(hours=5)
    today_str = now_dt.strftime("%Y-%m-%d")
    w7d_cut = now_dt - timedelta(days=7)
    series_cut = (now_dt - timedelta(days=days - 1)).strftime("%Y-%m-%d")
    day_list = [(now_dt - timedelta(days=i)).strftime("%Y-%m-%d") for i in range(days - 1, -1, -1)]

    rates = _load_rates(ud)
    limits = load_limits(root)

    prov_w5h = {}
    prov_today = {}
    prov_w7d = {}
    tot_w5h = _empty_bucket()
    tot_today = _empty_bucket()
    tot_w7d = _empty_bucket()
    daily_by_prov = {}
    active_by_prov = {}
    active_total = 0

    try:
        conn = _open_ro(dbp)
    except sqlite3.Error:
        return {
            "available": False,
            "source": "t3",
            "updated_at": now_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "providers": [],
            "totals": {},
            "daily": {"days": day_list, "by_provider": {}},
        }

    try:
        # Query turns since the earliest cutoff we need (max of series_cut and 7d ago)
        earliest = min(series_cut, w7d_cut.strftime("%Y-%m-%d"))
        rows = conn.execute(
            """
            SELECT pt.status,
                   pt.started_at,
                   pt.completed_at,
                   pt.payload_json,
                   COALESCE(ra.provider_instance_id, r.provider_instance_id, pth.provider_instance_id, 'unknown') AS prov
            FROM orchestration_v2_projection_provider_turns pt
            LEFT JOIN orchestration_v2_projection_run_attempts ra ON ra.attempt_id = pt.run_attempt_id
            LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = ra.run_id
            LEFT JOIN orchestration_v2_projection_provider_threads pth ON pth.provider_thread_id = pt.provider_thread_id
            WHERE pt.started_at >= ?
            """,
            (earliest,),
        ).fetchall()
    except sqlite3.Error:
        conn.close()
        return {
            "available": False,
            "source": "t3",
            "updated_at": now_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "providers": [],
            "totals": {},
            "daily": {"days": day_list, "by_provider": {}},
        }
    finally:
        try:
            conn.close()
        except Exception:
            pass

    for row in rows:
        prov = row["prov"] or "unknown"
        st = row["status"] or ""
        started_dt = _parse_iso(row["started_at"])
        if st == "running":
            # Guard against stale orphaned running turns (> 2 hours old)
            if started_dt and started_dt >= (now_dt - timedelta(hours=2)):
                active_total += 1
                active_by_prov[prov] = active_by_prov.get(prov, 0) + 1
            continue

        raw_payload = row["payload_json"]
        if not raw_payload or "turnTokenUsage" not in raw_payload:
            continue
        try:
            payload = json.loads(raw_payload)
        except ValueError:
            continue
        u = payload.get("turnTokenUsage")
        if not isinstance(u, dict):
            continue

        inp = int(u.get("inputTokens") or 0)
        cached = int(u.get("cachedInputTokens") or 0)
        cache_create = int(u.get("cacheCreationTokens") or 0)
        out = int(u.get("outputTokens") or 0)
        reasoning = int(u.get("reasoningTokens") or 0)
        if inp == 0 and out == 0:
            continue

        model = payload.get("model") or (u.get("models")[0] if isinstance(u.get("models"), list) and u.get("models") else "")
        cost = estimate_cost(model, inp, cached, cache_create, out, rates)

        ts_dt = _parse_iso(row["completed_at"]) or started_dt
        if not ts_dt:
            continue
        day_str = ts_dt.strftime("%Y-%m-%d")

        if day_str >= series_cut:
            dmap = daily_by_prov.setdefault(prov, {})
            dmap[day_str] = dmap.get(day_str, 0) + inp + out

        if ts_dt >= w7d_cut:
            b7 = prov_w7d.setdefault(prov, _empty_bucket())
            _add_turn(b7, model, inp, cached, cache_create, out, reasoning, cost)
            _add_turn(tot_w7d, model, inp, cached, cache_create, out, reasoning, cost)

        if day_str == today_str:
            bt = prov_today.setdefault(prov, _empty_bucket())
            _add_turn(bt, model, inp, cached, cache_create, out, reasoning, cost)
            _add_turn(tot_today, model, inp, cached, cache_create, out, reasoning, cost)

        if ts_dt >= w5h_cut:
            b5 = prov_w5h.setdefault(prov, _empty_bucket())
            _add_turn(b5, model, inp, cached, cache_create, out, reasoning, cost)
            _add_turn(tot_w5h, model, inp, cached, cache_create, out, reasoning, cost)

    floor_pct = limits["min_remaining_pct"]
    quotas = {}
    agy_q = read_antigravity_quota(floor_pct=floor_pct, now_dt=now_dt, use_cache=use_cache)
    if agy_q:
        quotas["antigravity"] = agy_q
    cl_q = read_claude_quota(floor_pct=floor_pct, now_dt=now_dt)
    if cl_q:
        quotas["claudeAgent"] = cl_q
    if use_cache:
        cl_turns = (prov_today.get("claudeAgent") or {}).get("turns", 0)
        _maybe_refresh_claude_quota(cl_turns, cl_q, now_dt)

    all_provs = sorted(
        set(prov_w5h) | set(prov_today) | set(prov_w7d) | set(active_by_prov)
        | set(limits["provider_5h"]) | set(limits["provider_daily"]) | set(quotas),
        key=lambda p: (-(prov_w5h.get(p, {}).get("total_tokens", 0)), -(prov_today.get(p, {}).get("total_tokens", 0)), p),
    )

    providers = []
    for prov in all_provs:
        b5 = prov_w5h.get(prov) or _empty_bucket()
        bt = prov_today.get(prov) or _empty_bucket()
        b7 = prov_w7d.get(prov) or _empty_bucket()
        act = active_by_prov.get(prov, 0)
        b5["active_turns"] = act
        bt["active_turns"] = act
        b7["active_turns"] = act
        f5 = _finalize_bucket(b5, limits["provider_5h"].get(prov))
        ft = _finalize_bucket(bt, limits["provider_daily"].get(prov))
        f7 = _finalize_bucket(b7)
        q = quotas.get(prov)
        # Overall provider health status from tightest active budget or live quota remainder
        statuses = [x["budget"]["status"] for x in (f5, ft) if x.get("budget")]
        if q:
            statuses.append(q["status"])
        rank = {"over": 3, "near": 2, "warn": 1, "ok": 0}
        pstatus = max(statuses, key=lambda s: rank.get(s, 0)) if statuses else "ok"
        providers.append({
            "id": prov,
            "label": PROVIDER_LABELS.get(prov, prov),
            "active_turns": act,
            "status": pstatus,
            "w5h": f5,
            "today": ft,
            "w7d": f7,
            "quota": q,
        })

    tot_w5h["active_turns"] = active_total
    tot_today["active_turns"] = active_total
    tot_w7d["active_turns"] = active_total

    daily_series = {
        PROVIDER_LABELS.get(p, p): [daily_by_prov[p].get(d, 0) for d in day_list]
        for p in sorted(daily_by_prov, key=lambda k: -sum(daily_by_prov[k].values()))
    }

    res = {
        "available": True,
        "source": "t3",
        "updated_at": now_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "active_turns": active_total,
        "min_remaining_pct": floor_pct,
        "providers": providers,
        "totals": {
            "w5h": _finalize_bucket(tot_w5h),
            "today": _finalize_bucket(tot_today, limits["daily"]),
            "w7d": _finalize_bucket(tot_w7d),
        },
        "daily": {
            "days": day_list,
            "by_provider": daily_series,
        },
    }
    if use_cache and now is None:
        _snapshot_cache[ckey] = (time.monotonic(), res)
    return res


def _fmt_eta(sec):
    if sec is None or sec <= 0:
        return ""
    d, r = divmod(int(sec), 86400)
    h, r = divmod(r, 3600)
    m = r // 60
    if d > 0:
        return f"{d}d {h}h"
    if h > 0:
        return f"{h}h {m}m"
    return f"{max(1, m)}m"


def over_budget_providers(root=None, udir=None):
    """Return {provider_id: reason} for any provider currently over its 5h/daily budget
    OR below the configured `min_remaining_pct` live quota safety floor."""
    snap = read_usage(root=root, days=1, udir=udir, use_cache=True)
    if not snap.get("available"):
        return {}
    over = {}
    for p in snap.get("providers", []):
        # 1. Live provider quota floor (e.g. Antigravity `agy usage --json` or Claude statusLine)
        q = p.get("quota")
        if isinstance(q, dict) and q.get("status") == "over":
            floor = q.get("floor_pct", 10)
            hit = next((b for b in (q.get("buckets") or []) if b.get("status") == "over" and not b.get("expired")), None)
            if hit:
                eta = _fmt_eta(hit.get("reset_in_s"))
                over[p["id"]] = (
                    f"{p['label']} {hit['label']} quota at {hit['remaining_pct']:.0f}% remaining "
                    f"(floor {floor:.0f}%" + (f", resets in {eta}" if eta else "") + ")"
                )
                continue
        # 2. Explicit token/$ budgets in dais.yaml
        for label, key in (("5h", "w5h"), ("daily", "today")):
            b = (p.get(key) or {}).get("budget")
            if b and b.get("over"):
                over[p["id"]] = f"{p['label']} {label} limit reached ({b['spent']}/{b['limit']} {b['unit']})"
                break
    return over


def near_limit_providers(root=None, udir=None):
    """Return {provider_id: reason} for providers approaching (but not over) a live quota floor
    or a 5h/daily budget."""
    snap = read_usage(root=root, days=1, udir=udir, use_cache=True)
    if not snap.get("available"):
        return {}
    near = {}
    for p in snap.get("providers", []):
        if p.get("status") != "near":
            continue
        label = p.get("label") or p["id"]
        q = p.get("quota") or {}
        hit = next((b for b in (q.get("buckets") or []) if b.get("status") == "near" and not b.get("expired")), None)
        if hit:
            near[p["id"]] = f"{label} {hit['label']} quota at {hit['remaining_pct']:.0f}% remaining"
            continue
        for blabel, key in (("5h", "w5h"), ("daily", "today")):
            b = (p.get(key) or {}).get("budget")
            if b and b.get("status") == "near":
                near[p["id"]] = f"{label} {blabel} budget {b['pct']:.0f}% used"
                break
        else:
            near[p["id"]] = f"{label} near its usage limit"
    return near


def thread_usage(thread_id, udir=None):
    """Aggregate exact token usage & API-equivalent USD cost for a single T3 thread_id."""
    if not thread_id:
        return None
    ud = udir or userdata_dir()
    dbp = state_db_path(ud)
    if not os.path.isfile(dbp):
        return None
    rates = _load_rates(ud)
    b = _empty_bucket()
    try:
        conn = _open_ro(dbp)
        rows = conn.execute(
            "SELECT payload_json FROM orchestration_v2_projection_provider_turns WHERE thread_id=? AND status='completed'",
            (str(thread_id),),
        ).fetchall()
        conn.close()
    except sqlite3.Error:
        return None
    for row in rows:
        raw = row["payload_json"]
        if not raw or "turnTokenUsage" not in raw:
            continue
        try:
            p = json.loads(raw)
        except ValueError:
            continue
        u = p.get("turnTokenUsage")
        if not isinstance(u, dict):
            continue
        inp = int(u.get("inputTokens") or 0)
        cached = int(u.get("cachedInputTokens") or 0)
        cache_create = int(u.get("cacheCreationTokens") or 0)
        out = int(u.get("outputTokens") or 0)
        reasoning = int(u.get("reasoningTokens") or 0)
        model = p.get("model") or ""
        cost = estimate_cost(model, inp, cached, cache_create, out, rates)
        _add_turn(b, model, inp, cached, cache_create, out, reasoning, cost)
    if b["turns"] == 0:
        return None
    return _finalize_bucket(b)


def pending_approvals(db_path=None):
    """Read-only lookup of currently pending T3 runtime permission prompts keyed by thread_id.

    Returns {thread_id: {'request_id': str, 'kind': str, 'since': str, 'count': int}}.
    """
    dbp = db_path or state_db_path()
    if not os.path.exists(dbp):
        return {}
    out = {}
    try:
        conn = _open_ro(dbp)
        rows = conn.execute(
            "SELECT runtime_request_id, thread_id, kind, created_at "
            "FROM orchestration_v2_projection_runtime_requests "
            "WHERE status='pending' ORDER BY created_at ASC"
        ).fetchall()
        conn.close()
    except sqlite3.Error:
        return {}
    for row in rows:
        tid = row["thread_id"]
        if not tid:
            continue
        cur = out.get(tid)
        if cur is None:
            out[tid] = {
                "request_id": row["runtime_request_id"],
                "kind": row["kind"] or "command",
                "since": row["created_at"],
                "count": 1,
            }
        else:
            cur["count"] += 1
    return out


def clear_cache():
    _snapshot_cache.clear()
    with _agy_lock:
        _agy_cache["ts"] = 0.0
        _agy_cache["data"] = None
        _agy_cache["refreshing"] = False
    with _claude_lock:
        _claude_probe["ts"] = 0.0
        _claude_probe["turns"] = -1
        _claude_probe["refreshing"] = False
