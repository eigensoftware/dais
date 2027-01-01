"""Tests for the T3-native Dais bridge: MCP server (`mcp_server.py`) and
pure-Python 0-token scheduler + signed T3 webhook dispatcher (`scheduler.py`)."""
import hashlib
import hmac
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest import mock

HARNESS = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
REPO = os.path.dirname(HARNESS)
sys.path.insert(0, HARNESS)

import mcp_server as MCP
import scheduler as SC
import t3_usage as T3U


def _iso_env(root):
    iso = os.path.join(root, "_iso")
    return {
        "DAIS_DISPATCH_DIR": os.path.join(iso, "dispatch"),
        "DAIS_T3_CONFIG": os.path.join(iso, "t3.json"),
        "DAIS_WEB_TOKEN_FILE": os.path.join(iso, "web-token"),
        "DAIS_CLAUDE_QUOTA_FILE": os.path.join(iso, "claude-quota.json"),
        "DAIS_T3_USERDATA": os.path.join(iso, "t3-userdata"),
        "DAIS_AGY_DISABLE": "1",
        "DAIS_CLAUDE_PROBE_DISABLE": "1",
    }


def _sandbox():
    root = tempfile.mkdtemp(prefix="dais-t3-")
    env = dict(os.environ, **_iso_env(root), DAIS_HOME=root, NO_COLOR="1")
    subprocess.run([os.path.join(REPO, "dais"), "init", root], env=env, check=True, capture_output=True)
    subprocess.run([os.path.join(REPO, "dais"), "scaffold", "app"], env=env, check=True, capture_output=True)
    subprocess.run([os.path.join(REPO, "dais"), "scaffold", "desk", "--template", "support"],
                   env=env, check=True, capture_output=True)
    return root


class TestMcpServer(unittest.TestCase):
    def setUp(self):
        self.root = _sandbox()
        iso = _iso_env(self.root)
        for p in (
            mock.patch.dict(os.environ, iso),
            mock.patch.object(SC, "DISPATCH_DIR", iso["DAIS_DISPATCH_DIR"]),
            mock.patch.object(SC, "T3_CONFIG_PATH", iso["DAIS_T3_CONFIG"]),
        ):
            p.start()
            self.addCleanup(p.stop)
        T3U.clear_cache()
        self.addCleanup(T3U.clear_cache)

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def test_jsonrpc_handshake_and_tools_list(self):
        r1 = MCP.handle_message({"jsonrpc": "2.0", "id": 1, "method": "initialize"}, root=self.root)
        self.assertEqual(r1["result"]["serverInfo"]["name"], "dais")
        r2 = MCP.handle_message({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, root=self.root)
        names = {t["name"] for t in r2["result"]["tools"]}
        for expected in ("dais_inbox", "dais_brief", "dais_fire", "dais_dispatch_plan",
                         "dais_run_start", "dais_activity", "dais_run_end", "dais_task_add"):
            self.assertIn(expected, names)

    def test_full_t3_agent_lifecycle_via_mcp(self):
        # 1. File a task in `app`
        added = MCP.call_tool("dais_task_add", {"project": "app", "title": "Ship billing webhook", "status": "ready"},
                              root=self.root)
        tid = added["id"]
        self.assertEqual(added["status"], "ready")

        # 2. Compute dispatch plan -> picks engineer with T3 modelSelection & prompt
        plan = MCP.call_tool("dais_dispatch_plan", {"project": "app"}, root=self.root)
        self.assertEqual(len(plan["assignments"]), 1)
        asgn = plan["assignments"][0]
        self.assertEqual(asgn["role"], "engineer")
        self.assertEqual(asgn["task_id"], tid)
        self.assertEqual(asgn["modelSelection"]["instanceId"], "claudeAgent")
        self.assertIn("Ship billing webhook", asgn["prompt"])

        # 3. Register live T3 run + update activity -> visible in dais_inbox running list
        started = MCP.call_tool("dais_run_start", {
            "project": "app", "role": "engineer", "task_id": tid,
            "thread_id": "thr_99", "thread_link": "t3-thread://v2/thr_99",
            "activity": "Reading Stripe docs",
        }, root=self.root)
        rid = started["run_id"]
        MCP.call_tool("dais_activity", {"run_id": rid, "activity": "Writing webhook handler"}, root=self.root)
        inbox = MCP.call_tool("dais_inbox", {}, root=self.root)
        self.assertEqual(len(inbox["running"]), 1)
        self.assertEqual(inbox["running"][0]["activity"], "Writing webhook handler")
        self.assertEqual(inbox["running"][0]["thread_link"], "t3-thread://v2/thr_99")

        # 4. Advance task through edges via dais_fire
        MCP.call_tool("dais_fire", {"task_id": tid, "verb": "claim", "actor": "engineer", "run_id": rid}, root=self.root)
        MCP.call_tool("dais_fire", {"task_id": tid, "verb": "complete", "actor": "engineer", "run_id": rid,
                                    "notes": "PR opened"}, root=self.root)

        # 5. Complete run with usage telemetry
        MCP.call_tool("dais_run_end", {
            "run_id": rid, "status": "succeeded", "summary": f"{tid}->qa_review",
            "input_tokens": 25000, "output_tokens": 4000, "cost_usd": 0.42, "turns": 8,
        }, root=self.root)
        # 6. Record business metrics via MCP
        mres = MCP.call_tool("dais_metrics_set", {
            "project": "app",
            "metrics": [{"key": "mrr", "label": "MRR", "value": "$1,250", "delta": "+9%", "trend": "up", "headline": True}],
        }, root=self.root)
        self.assertTrue(mres["ok"])
        self.assertEqual(mres["count"], 1)

        inbox2 = MCP.call_tool("dais_inbox", {}, root=self.root)
        self.assertEqual(inbox2["running"], [])
        cost_txt = MCP.call_tool("dais_cost", {"by": "role"}, root=self.root)
        self.assertIn("engineer", cost_txt)

    def test_mcp_fire_enforces_founder_guards(self):
        added = MCP.call_tool("dais_task_add", {"project": "app", "title": "New initiative", "status": "proposal_review"},
                              root=self.root)
        tid = added["id"]
        # Omitting actor must fail (no implicit founder default)
        no_actor = MCP.handle_message({
            "jsonrpc": "2.0", "id": 6, "method": "tools/call",
            "params": {"name": "dais_fire", "arguments": {"task_id": tid, "verb": "approve", "confirm": True}},
        }, root=self.root)
        self.assertTrue(no_actor["result"]["isError"])
        self.assertIn("actor", no_actor["result"]["content"][0]["text"])

        # Missing --confirm must fail
        resp = MCP.handle_message({
            "jsonrpc": "2.0", "id": 7, "method": "tools/call",
            "params": {"name": "dais_fire", "arguments": {"task_id": tid, "verb": "approve", "actor": "founder"}},
        }, root=self.root)
        self.assertTrue(resp["result"]["isError"])
        self.assertIn("confirm", resp["result"]["content"][0]["text"])

        # With confirm=True succeeds and spawns implementation task
        res = MCP.call_tool("dais_fire", {"task_id": tid, "verb": "approve", "actor": "founder", "confirm": True}, root=self.root)
        self.assertTrue(res["ok"])
        self.assertTrue(res["result"]["spawned"])

        # Release greenlight with typed_confirm + attest:migration_reviewed via MCP
        rel = MCP.call_tool("dais_task_add", {"project": "app", "title": "Release 1.0", "status": "release_review"},
                            root=self.root)
        r_id = rel["id"]
        res = MCP.call_tool("dais_fire", {
            "task_id": r_id, "verb": "greenlight", "actor": "founder",
            "typed": r_id, "attest": ["migration_reviewed"],
        }, root=self.root)
        self.assertTrue(res["ok"])
        self.assertEqual(res["result"]["to"], "releasing")

        # QA pass with verify:tests_pass via MCP
        qa = MCP.call_tool("dais_task_add", {"project": "app", "title": "Verify build", "status": "qa_review"},
                           root=self.root)
        res = MCP.call_tool("dais_fire", {
            "task_id": qa["id"], "verb": "pass", "actor": "qa", "verify": ["tests_pass"],
        }, root=self.root)
        self.assertTrue(res["ok"])
        self.assertEqual(res["result"]["to"], "approved")

        # QA bounce limit escalates on 3rd fail via MCP even without run_id
        flaky = MCP.call_tool("dais_task_add", {"project": "app", "title": "Flaky test", "status": "qa_review"},
                              root=self.root)
        fid = flaky["id"]
        for _ in (1, 2):
            f_res = MCP.call_tool("dais_fire", {"task_id": fid, "verb": "fail", "actor": "qa"}, root=self.root)
            self.assertEqual(f_res["result"]["to"], "blocked")
            fix_id = f_res["result"]["spawned"][0]["id"]
            MCP.call_tool("dais_fire", {"task_id": fix_id, "verb": "cancel", "actor": "founder", "confirm": True}, root=self.root)
            MCP.call_tool("dais_dispatch_plan", {"project": "app", "include_prompts": False}, root=self.root)
        esc = MCP.call_tool("dais_fire", {"task_id": fid, "verb": "fail", "actor": "qa"}, root=self.root)
        self.assertEqual(esc["result"]["to"], "escalated")
        self.assertEqual(esc["result"]["spawned"], [])


class TestSchedulerWebhook(unittest.TestCase):
    def setUp(self):
        self.root = _sandbox()
        iso = _iso_env(self.root)
        self.dispatch_dir = os.path.join(self.root, "_dispatch")
        iso["DAIS_DISPATCH_DIR"] = self.dispatch_dir
        for p in (
            mock.patch.dict(os.environ, iso),
            mock.patch.object(SC, "DISPATCH_DIR", self.dispatch_dir),
            mock.patch.object(SC, "T3_CONFIG_PATH", iso["DAIS_T3_CONFIG"]),
        ):
            p.start()
            self.addCleanup(p.stop)
        T3U.clear_cache()
        self.addCleanup(T3U.clear_cache)
        self.received = []

        parent = self

        class HookHandler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                n = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(n)
                parent.received.append({
                    "sig": self.headers.get("X-Dais-Signature", ""),
                    "raw": raw,
                    "json": json.loads(raw.decode()),
                })
                self.send_response(202)
                self.end_headers()
                self.wfile.write(b'{"accepted":true}')

        self.srv = HTTPServer(("127.0.0.1", 0), HookHandler)
        self.port = self.srv.server_address[1]
        self.thr = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.thr.start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        shutil.rmtree(self.root, ignore_errors=True)

    def test_signed_webhook_push_and_non_repo_scratch_strategy(self):
        secret = "super-secret-hmac"
        with open(os.path.join(self.root, "dais.yaml"), "a", encoding="utf-8") as fh:
            fh.write(f"t3_webhook_url: http://127.0.0.1:{self.port}/hook\n")
            fh.write(f"t3_webhook_secret: {secret}\n")

        # File a support ticket in `desk` (non-repo department -> scratch: True!)
        MCP.call_tool("dais_task_add", {"project": "desk", "title": "Customer asks about refund"}, root=self.root)
        res = SC.dispatch_tick(self.root, project="desk")
        self.assertEqual(res["status"], "dispatched")
        self.assertEqual(len(self.received), 1)
        got = self.received[0]
        expected_sig = "sha256=" + hmac.new(secret.encode(), got["raw"], hashlib.sha256).hexdigest()
        self.assertEqual(got["sig"], expected_sig)
        asgn = got["json"]["assignment"]
        self.assertEqual(asgn["project"], "desk")
        self.assertEqual(asgn["role"], "support")
        self.assertTrue(asgn["scratch"])
        self.assertEqual(asgn["modelSelection"]["instanceId"], "claudeAgent")
        # Packet was written strictly inside the isolated dispatch directory
        pending = os.path.join(self.dispatch_dir, "pending")
        self.assertTrue(os.path.isdir(pending))
        pkts = [f for f in os.listdir(pending) if f.endswith(".json")]
        self.assertEqual(len(pkts), 1)
        claimed = SC.claim_dispatch_packet()
        self.assertIsNotNone(claimed)
        self.assertEqual(claimed["assignment"]["project"], "desk")

    def test_env_overrides_isolate_dispatch_dir_and_t3_config_in_subprocesses(self):
        env_ddir = os.path.join(self.root, "env-dispatch")
        env_t3cfg = os.path.join(self.root, "env-t3.json")
        env = {
            **os.environ,
            **_iso_env(self.root),
            "DAIS_HOME": self.root,
            "DAIS_DISPATCH_DIR": env_ddir,
            "DAIS_T3_CONFIG": env_t3cfg,
            "NO_COLOR": "1",
        }

        # dais t3 connect / status / disconnect operate strictly on DAIS_T3_CONFIG
        r = subprocess.run([os.path.join(REPO, "dais"), "t3", "connect", f"http://127.0.0.1:{self.port}/hook",
                            "--secret", "s3cr3t"], env=env, check=True, capture_output=True, text=True)
        self.assertTrue(os.path.isfile(env_t3cfg))
        st = subprocess.run([os.path.join(REPO, "dais"), "t3", "status"], env=env, check=True, capture_output=True, text=True)
        self.assertIn(f"http://127.0.0.1:{self.port}/hook", st.stdout)

        # Write a packet via subprocess and claim it strictly from DAIS_DISPATCH_DIR
        os.makedirs(os.path.join(env_ddir, "pending"), exist_ok=True)
        pkt_path = os.path.join(env_ddir, "pending", "run-00000001.json")
        with open(pkt_path, "w", encoding="utf-8") as fh:
            json.dump({"id": "run-1", "test": True}, fh)
        cl = subprocess.run([sys.executable, os.path.join(HARNESS, "scheduler.py"), "claim"],
                            env=env, check=True, capture_output=True, text=True)
        self.assertEqual(json.loads(cl.stdout), {"id": "run-1", "test": True})
        self.assertTrue(os.path.isfile(os.path.join(env_ddir, "claimed", "run-00000001.json")))

        subprocess.run([os.path.join(REPO, "dais"), "t3", "disconnect"], env=env, check=True, capture_output=True, text=True)
        self.assertFalse(os.path.exists(env_t3cfg))

    def test_company_context_auto_injected_for_company_wings(self):
        # Set company: Acme on `app` and create companies/acme/CONTEXT.md
        py = os.path.join(self.root, "projects", "app", "project.yaml")
        with open(py, "a", encoding="utf-8") as fh:
            fh.write("company: Acme Labs\n")
        cdir = os.path.join(self.root, "companies", "acme-labs")
        os.makedirs(cdir, exist_ok=True)
        with open(os.path.join(cdir, "CONTEXT.md"), "w", encoding="utf-8") as fh:
            fh.write("LIVE VERSION: v2.9.9\n")
        prompt = SC.build_prompt(self.root, "app", "engineer")
        self.assertIn("## Company Context (Acme Labs)", prompt)
        self.assertIn("LIVE VERSION: v2.9.9", prompt)
        # Sibling project without company: Acme Labs does NOT get it
        desk_prompt = SC.build_prompt(self.root, "desk", "support")
        self.assertNotIn("LIVE VERSION: v2.9.9", desk_prompt)

    def test_stale_run_is_reaped_and_task_rewound(self):
        added = MCP.call_tool("dais_task_add", {"project": "app", "title": "Stuck build", "status": "doing"},
                              root=self.root)
        tid = added["id"]
        conn = sqlite3.connect(os.path.join(self.root, "dais.db"))
        conn.execute(
            "INSERT INTO runs(project,agent,task_id,status,started_at,heartbeat_at) "
            "VALUES('app','engineer',?,'running',datetime('now','-90 minutes'),datetime('now','-90 minutes'))",
            (tid,),
        )
        conn.commit()
        conn.close()

        maint = SC.maintain(self.root, project="app")
        self.assertEqual(len(maint["reaped"]), 1)
        conn = sqlite3.connect(os.path.join(self.root, "dais.db"))
        st = conn.execute("SELECT status FROM tasks WHERE id=?", (tid,)).fetchone()[0]
        rst = conn.execute("SELECT status FROM runs WHERE task_id=?", (tid,)).fetchone()[0]
        conn.close()
        self.assertEqual(st, "ready")
        self.assertEqual(rst, "interrupted")


if __name__ == "__main__":
    unittest.main()
