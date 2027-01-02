"""The look of a company deck in the 3D HQ: goal.json and project.yaml overrides, surfaced in /api/snapshot."""
import json
import os
import re
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import goal as GL
import web as W
from test_phase3 import REPO, Sandbox as _Sandbox


class BrandingTest(_Sandbox):
    def goal_file(self, slug, data):
        path = os.path.join(self.root, "companies", slug, "goal.json")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(data if isinstance(data, str) else json.dumps(data))

    def project_line(self, project, line):
        with open(os.path.join(self.root, "projects", project, "project.yaml"), "a", encoding="utf-8") as fh:
            fh.write(f"\n{line}\n")

    def branding(self):
        return W.snapshot_json(self.root)["branding"]

    def test_no_choice_means_no_entry(self):
        self.assertEqual(self.branding(), {})

    def test_project_yaml_sets_the_look_of_its_company(self):
        self.project_line("acme-ops", 'emblem: "Golf"  # the quotes and the comment go away')
        self.project_line("globex-app", "atrium: scales")
        self.assertEqual(self.branding(), {"acme": {"emblem": "golf"}, "globex": {"atrium": "scales"}})

    def test_goal_json_goes_before_project_yaml(self):
        self.project_line("acme-app", "emblem: scales")
        self.project_line("acme-app", "atrium: orrery")
        self.goal_file("acme", {"version": 1, "company": "Acme", "emblem": "golf"})
        self.assertEqual(self.branding(), {"acme": {"emblem": "golf", "atrium": "orrery"}})

    def test_bad_values_fall_through_and_never_break_the_snapshot(self):
        self.project_line("acme-app", "emblem: castle")
        self.project_line("acme-ops", "emblem: orrery")
        self.goal_file("acme", {"version": 1, "company": "Acme", "emblem": ["golf"], "atrium": "film"})
        self.goal_file("globex", "{not json")
        self.assertEqual(self.branding(), {"acme": {"emblem": "orrery"}})

    def test_lint_warns_about_a_typo_but_does_not_fail(self):
        base = {"version": 1, "company": "Acme", "objective": {"stage": "a"},
                "stages": [{"id": "a", "kind": "milestone", "target": 1}]}
        errors, warns = GL.lint_goal_data(self.root, {**base, "emblem": "gofl", "atrium": "golf"}, "acme")
        self.assertEqual(errors, [])
        self.assertEqual(len([w for w in warns if "emblem" in w]), 1)
        self.assertFalse([w for w in warns if "atrium" in w])

    def test_music_branding_is_valid_in_goal_and_project_yaml(self):
        self.assertIn("music", GL.VALID_EMBLEMS)
        self.assertIn("music", GL.VALID_ATRIUMS)
        self.goal_file("acme", {"version": 1, "company": "Acme", "emblem": "music", "atrium": "music"})
        self.project_line("globex-app", "atrium: music")
        self.assertEqual(self.branding(), {"acme": {"emblem": "music", "atrium": "music"}, "globex": {"atrium": "music"}})
        base = {"version": 1, "company": "Acme", "status": "active", "objective": {"stage": "a"},
                "stages": [{"id": "a", "kind": "milestone", "target": 1}], "emblem": "music", "atrium": "music"}
        errors, warns = GL.lint_goal_data(self.root, base, "acme")
        self.assertEqual(errors, [])
        self.assertEqual(warns, [])

    def test_chart_branding_is_valid_in_goal_and_project_yaml(self):
        self.assertIn("chart", GL.VALID_EMBLEMS)
        self.assertIn("chart", GL.VALID_ATRIUMS)
        self.goal_file("acme", {"version": 1, "company": "Acme", "emblem": "chart", "atrium": "chart"})
        self.project_line("globex-app", "atrium: chart")
        self.assertEqual(self.branding(), {"acme": {"emblem": "chart", "atrium": "chart"}, "globex": {"atrium": "chart"}})
        base = {"version": 1, "company": "Acme", "status": "active", "objective": {"stage": "a"},
                "stages": [{"id": "a", "kind": "milestone", "target": 1}], "emblem": "chart", "atrium": "chart"}
        errors, warns = GL.lint_goal_data(self.root, base, "acme")
        self.assertEqual(errors, [])
        self.assertEqual(warns, [])

    def test_voice_branding_is_valid_in_goal_and_project_yaml(self):
        self.assertIn("voice", GL.VALID_EMBLEMS)
        self.assertIn("voice", GL.VALID_ATRIUMS)
        self.goal_file("acme", {"version": 1, "company": "Acme", "emblem": "voice", "atrium": "voice"})
        self.project_line("globex-app", "emblem: voice")
        self.assertEqual(self.branding(), {"acme": {"emblem": "voice", "atrium": "voice"}, "globex": {"emblem": "voice"}})
        base = {"version": 1, "company": "Acme", "status": "active", "objective": {"stage": "a"},
                "stages": [{"id": "a", "kind": "milestone", "target": 1}], "emblem": "voice", "atrium": "voice"}
        errors, warns = GL.lint_goal_data(self.root, base, "acme")
        self.assertEqual(errors, [])
        self.assertEqual(warns, [])

    def test_arena_branding_is_valid_in_goal_and_project_yaml(self):
        self.assertIn("arena", GL.VALID_EMBLEMS)
        self.assertIn("arena", GL.VALID_ATRIUMS)
        self.goal_file("acme", {"version": 1, "company": "Acme", "emblem": "arena", "atrium": "arena"})
        self.project_line("globex-app", "emblem: arena")
        self.assertEqual(self.branding(), {"acme": {"emblem": "arena", "atrium": "arena"}, "globex": {"emblem": "arena"}})
        base = {"version": 1, "company": "Acme", "status": "active", "objective": {"stage": "a"},
                "stages": [{"id": "a", "kind": "milestone", "target": 1}], "emblem": "arena", "atrium": "arena"}
        errors, warns = GL.lint_goal_data(self.root, base, "acme")
        self.assertEqual(errors, [])
        self.assertEqual(warns, [])

    def test_the_front_end_knows_the_same_values(self):
        with open(os.path.join(REPO, "web", "src", "model", "emblem.ts"), encoding="utf-8") as fh:
            src = fh.read()
        for name, valid in (("EMBLEMS", GL.VALID_EMBLEMS), ("ATRIUMS", GL.VALID_ATRIUMS)):
            listed = re.search(rf"{name} = \[(.*?)\]", src).group(1)
            self.assertEqual(tuple(re.findall(r"'(\w+)'", listed)), valid)


if __name__ == "__main__":
    unittest.main()
