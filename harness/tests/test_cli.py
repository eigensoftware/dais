"""End-to-end CLI tests for the streamlined T3-native `dais` CLI."""
import json
import os
import shutil
import subprocess
import tempfile
import unittest

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DAIS = os.path.join(REPO, "dais")


class TestCli(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="dais-cli-")
        iso = os.path.join(self.root, "_iso")
        self.env = dict(
            os.environ,
            DAIS_HOME=self.root,
            DAIS_DISPATCH_DIR=os.path.join(iso, "dispatch"),
            DAIS_T3_CONFIG=os.path.join(iso, "t3.json"),
            DAIS_WEB_TOKEN_FILE=os.path.join(iso, "web-token"),
            DAIS_CLAUDE_QUOTA_FILE=os.path.join(iso, "claude-quota.json"),
            DAIS_T3_USERDATA=os.path.join(iso, "t3-userdata"),
            DAIS_AGY_DISABLE="1",
            DAIS_CLAUDE_PROBE_DISABLE="1",
            NO_COLOR="1",
        )

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def run_dais(self, *args):
        return subprocess.run([DAIS, *args], env=self.env, capture_output=True, text=True, timeout=20)

    def test_init_scaffold_lint_status_and_fire_flow(self):
        self.assertEqual(self.run_dais("init", self.root).returncode, 0)
        self.assertEqual(self.run_dais("scaffold", "acme").returncode, 0)
        self.assertEqual(self.run_dais("scaffold", "helpdesk", "--template", "support").returncode, 0)
        self.assertEqual(self.run_dais("scaffold", "infra", "--template", "ops").returncode, 0)
        r = self.run_dais("lint")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

        r = self.run_dais("task", "add", "acme", "Launch landing page", "--id", "a-1", "--status", "proposal_review")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

        # Unconfirmed fire fails; confirmed fire succeeds and spawns build task
        self.assertNotEqual(self.run_dais("fire", "a-1", "approve").returncode, 0)
        r = self.run_dais("fire", "a-1", "approve", "--confirm")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

        # Plan reports the spawned build task ready for T3
        r = self.run_dais("plan", "acme")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        data = json.loads(r.stdout)
        self.assertEqual(len(data["assignments"]), 1)
        self.assertEqual(data["assignments"][0]["role"], "engineer")

        # Status, brief, doctor, version, cost, retro all exit 0
        for cmd in (("status",), ("project", "acme"), ("brief", "a-1"), ("doctor",), ("version",), ("cost",), ("retro",)):
            res = self.run_dais(*cmd)
            self.assertEqual(res.returncode, 0, f"{cmd}: {res.stdout} {res.stderr}")

    def test_t3_connect_status_and_mcp_stdio(self):
        self.run_dais("init", self.root)
        # MCP initialize over real `dais mcp` subprocess
        proc = subprocess.run(
            [DAIS, "mcp"],
            input=json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize"}) + "\n",
            env=self.env, capture_output=True, text=True, timeout=10,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        resp = json.loads(proc.stdout.strip())
        self.assertEqual(resp["result"]["serverInfo"]["name"], "dais")


if __name__ == "__main__":
    unittest.main()
