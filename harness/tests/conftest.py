"""Test session isolation for Dais.

Prevents any test (in-process or subprocess) from reading or writing host
`~/.dais/` or `~/.t3/` state, dispatching packets into the live queue, or
probing external CLIs (`agy`, `claude`).
"""
import atexit
import os
import shutil
import sys
import tempfile

import pytest

HARNESS = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if HARNESS not in sys.path:
    sys.path.insert(0, HARNESS)

_REAL_DAIS_DOTDIR = os.path.realpath(os.path.join(os.path.expanduser("~"), ".dais"))
_ISO = tempfile.mkdtemp(prefix="dais-test-iso-")
atexit.register(shutil.rmtree, _ISO, ignore_errors=True)


def _iso_env(base_dir):
    return {
        "DAIS_DISPATCH_DIR": os.path.join(base_dir, "dispatch"),
        "DAIS_T3_CONFIG": os.path.join(base_dir, "t3.json"),
        "DAIS_WEB_TOKEN_FILE": os.path.join(base_dir, "web-token"),
        "DAIS_CLAUDE_QUOTA_FILE": os.path.join(base_dir, "claude-quota.json"),
        "DAIS_T3_USERDATA": os.path.join(base_dir, "t3-userdata"),
        "DAIS_AGY_DISABLE": "1",
        "DAIS_CLAUDE_PROBE_DISABLE": "1",
        "NO_COLOR": "1",
    }


# Isolate BEFORE any test or harness module is imported (covers import-time
# constants, unittest.TestCase.setUpClass, and child subprocesses).
os.environ.update(_iso_env(_ISO))
os.environ["DAIS_HOME"] = os.path.join(_ISO, "workspace")


def _is_under_real_dais_dotdir(path):
    if not path:
        return False
    rp = os.path.realpath(os.path.expanduser(str(path)))
    return rp == _REAL_DAIS_DOTDIR or rp.startswith(_REAL_DAIS_DOTDIR + os.sep)


@pytest.fixture(autouse=True)
def _isolate_dais_user_state(tmp_path, monkeypatch):
    """Per-test isolation guard: redirect all ~/.dais and ~/.t3 paths into tmp_path."""
    iso = str(tmp_path / "_dais_iso")
    env = _iso_env(iso)
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("DAIS_AGY_QUOTA_FILE", raising=False)

    import scheduler as SC
    import t3_usage as T3U

    monkeypatch.setattr(SC, "DISPATCH_DIR", env["DAIS_DISPATCH_DIR"])
    monkeypatch.setattr(SC, "T3_CONFIG_PATH", env["DAIS_T3_CONFIG"])
    T3U.clear_cache()

    yield

    # Stop any background dispatcher loop threads spawned during the test before
    # restoring env vars or cleaning up tmp_path.
    web_mod = sys.modules.get("web")
    if web_mod is not None and hasattr(web_mod, "_LOOP_CTRL"):
        for r in list(web_mod._LOOP_CTRL):
            web_mod.stop_loop_thread(r, wait=True)

    T3U.clear_cache()

    # Guardrail: no test may point Dais state back at the host's ~/.dais/
    for label, path in (
        ("scheduler._dispatch_dir()", SC._dispatch_dir()),
        ("scheduler.DISPATCH_DIR", SC.DISPATCH_DIR),
        ("scheduler._t3_config_path()", SC._t3_config_path()),
        ("scheduler.T3_CONFIG_PATH", SC.T3_CONFIG_PATH),
        ("t3_usage.claude_quota_path()", T3U.claude_quota_path()),
        ("DAIS_WEB_TOKEN_FILE", os.environ.get("DAIS_WEB_TOKEN_FILE")),
    ):
        assert not _is_under_real_dais_dotdir(path), (
            f"Test leaked {label} into host ~/.dais/: {path}"
        )
