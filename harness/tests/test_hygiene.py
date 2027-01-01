"""Public-repo hygiene: no private names, personal paths, or credentials in tracked files.

This repository is public. Examples, fixtures, and docs must use fictional names (acme,
fairway, northstar, sundial) and neutral paths (~/src/dais).

The private names are stored as fingerprints, because a readable denylist would publish the
names it protects. To add a name, lowercase it and put its fingerprint in PRIVATE_NAMES:

    python3 -c 'import hashlib,sys; print(hashlib.sha256(sys.argv[1].encode()).hexdigest()[:16])' NAME

A two-word name needs one entry for each spelling: "two words", "two-words", "twowords".
"""
import functools
import hashlib
import os
import re
import subprocess
import unittest

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))

PRIVATE_NAMES = frozenset({
    "04c9e7708fedbc49",
    "0724ddee37ee7713",
    "08e6949e4661b351",
    "0fcfacc9f4b5174a",
    "2a7ac2980f5c25c3",
    "2dbc934a9813d25e",
    "3850f746312f134e",
    "3e4cc35a6e13e7d8",
    "551f2674192d8b71",
    "6bdb9e48c2db5da0",
    "972012ad4ac81bc4",
    "ad958d0a31b85cee",
    "b064bbfa28ec0440",
    "b1b1c1fdc99e69fb",
    "bb82ed2a1a1ee88e",
    "bc0849b83cd9df30",
    "bf4ecb088a1359be",
    "bff8e4c7bcd84de1",
    "d5688fc4d4577521",
    "ddd9b3c4e55775c4",
})

# Usernames that are clearly placeholders in an example path.
PLACEHOLDER_USERS = frozenset({"alice", "bob", "example", "me", "name", "runner", "user", "username", "you"})

HOME_PATH = re.compile(r"(?:/Users/|/home/|[A-Za-z]:\\+Users\\+)([A-Za-z0-9][\w.-]*)")
LEAK_PATTERNS = (
    ("personal folder", re.compile(r"(?:~|\$HOME)/(?:Desktop|Documents|Downloads)\b")),
    ("personal email", re.compile(r"[\w.+-]+@(?:gmail|googlemail|icloud|me|hotmail|outlook|yahoo|proton|protonmail)\.(?:com|me)\b", re.I)),
    ("private key", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("API key", re.compile(r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}")),
    ("GitHub token", re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,})")),
    ("AWS key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("Slack token", re.compile(r"\bxox[abeprs]-[A-Za-z0-9-]{10,}")),
)

WORD = re.compile(r"[A-Za-z0-9]+")
CAMEL_PART = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+")


@functools.lru_cache(maxsize=None)          # the same words repeat on most lines
def fingerprint(name):
    return hashlib.sha256(name.encode()).hexdigest()[:16]


def name_candidates(line):
    """Every spelling in `line` that could be a name: each word, each camelCase part, and each
    pair of neighbours joined by one space or by one of `-`, `_`, `.` (all read as `-`).
    Whole words only, so an identifier that merely contains a name's letters does not match."""
    words = list(WORD.finditer(line))
    for i, word in enumerate(words):
        yield word.group().lower()
        for part in CAMEL_PART.findall(word.group()):
            yield part.lower()
        if i + 1 < len(words):
            gap = line[word.end():words[i + 1].start()]
            if gap in (" ", "-", "_", "."):
                joiner = " " if gap == " " else "-"
                yield (word.group() + joiner + words[i + 1].group()).lower()


def find_leaks(text, private_names=PRIVATE_NAMES):
    """[(line number, kind, matched text)] for everything in `text` that must not be public."""
    leaks = []
    for number, line in enumerate(text.splitlines(), 1):
        for name in set(name_candidates(line)):
            if fingerprint(name) in private_names:
                leaks.append((number, "private name", name))
        for match in HOME_PATH.finditer(line):
            if match.group(1).lower() not in PLACEHOLDER_USERS:
                leaks.append((number, "personal path", match.group()))
        for kind, pattern in LEAK_PATTERNS:
            leaks += [(number, kind, match.group()) for match in pattern.finditer(line)]
    return leaks


def tracked_files():
    """Repo-relative paths of all tracked files; None outside a git checkout (an installed copy)."""
    if not os.path.exists(os.path.join(REPO, ".git")):
        return None
    out = subprocess.run(["git", "ls-files", "-z"], cwd=REPO, capture_output=True, check=True).stdout
    return [os.fsdecode(path) for path in out.split(b"\0") if path]


class TestRepoHygiene(unittest.TestCase):
    def test_tracked_files_are_clean(self):
        paths = tracked_files()
        if paths is None:
            self.skipTest("not a git checkout")
        self.assertIn("harness/tests/conftest.py", paths)  # an empty scan must not pass
        report = []
        for path in paths:
            report += [f"{path}: {kind} in the file name: {hit}" for _, kind, hit in find_leaks(path)]
            full = os.path.join(REPO, path)
            if os.path.islink(full):
                data = os.fsencode(os.readlink(full))
            elif os.path.isfile(full):
                with open(full, "rb") as fh:
                    data = fh.read()
            else:
                continue                                   # deleted in the working tree
            if b"\0" in data:
                continue                                   # binary (fonts)
            report += [f"{path}:{number}: {kind}: {hit}"
                       for number, kind, hit in find_leaks(data.decode("utf-8", "replace"))]
        self.assertEqual(report, [], "Private data in a public repo. Use a fictional name "
                                     "(acme, fairway) or a neutral path:\n" + "\n".join(report))


class TestLeakDetector(unittest.TestCase):
    """The detector must catch each spelling. The samples are fictional and are assembled at run
    time, so this file passes its own scan."""
    NAMES = frozenset(map(fingerprint, ("zebrafloat", "zebra-float", "zebra float")))

    def kinds(self, text):
        return [kind for _, kind, _ in find_leaks(text, self.NAMES)]

    def test_private_name_spellings(self):
        for text in ("zebrafloat", "ZebraFloat", "ZEBRAFLOAT", "zebrafloat-web", "zebrafloatWeb", "useZebrafloat()",
                     "ZEBRAFLOAT_TOKEN", "~/src/zebrafloat/app", "zebra-float", "zebra_float", "Zebra Float's"):
            with self.subTest(text=text):
                self.assertEqual(self.kinds(text), ["private name"])

    def test_similar_words_are_allowed(self):
        for text in ("zebrafloating", "zebra, float", "zebra", "float", "zebra/float"):
            with self.subTest(text=text):
                self.assertEqual(self.kinds(text), [])

    def test_public_identity_is_allowed(self):
        for text in ("https://github.com/eigensoftware/dais", "eigensoftware/dais-site",
                     "Copyright (c) 2026 Eigen Software LLC"):
            with self.subTest(text=text):
                self.assertEqual(find_leaks(text), [])

    def test_personal_paths(self):
        for root in ("/Users/", "/home/", "C:\\Users\\"):
            with self.subTest(root=root):
                self.assertEqual(self.kinds(root + "zoe/code"), ["personal path"])
                self.assertEqual(self.kinds(root + "you/code"), [])
                self.assertEqual(self.kinds(root + "<name>/code"), [])
        self.assertEqual(self.kinds("~/" + "Desktop/app"), ["personal folder"])
        self.assertEqual(self.kinds("~/src/app ~/.dais/env"), [])

    def test_contact_details_and_credentials(self):
        for kind, text in (("personal email", "zoe@" + "gmail.com"),
                           ("private key", "-----BEGIN " + "RSA PRIVATE KEY-----"),
                           ("API key", "sk-" + "ant-" + "a1" * 20),
                           ("GitHub token", "ghp_" + "a1" * 18),
                           ("AWS key", "AKIA" + "A1" * 8),
                           ("Slack token", "xoxb-" + "1" * 12)):
            with self.subTest(kind=kind):
                self.assertEqual(self.kinds(text), [kind])
        self.assertEqual(self.kinds("noreply@example.com"), [])

    def test_reports_the_line(self):
        self.assertEqual(find_leaks("ok\nsee zebrafloat", self.NAMES), [(2, "private name", "zebrafloat")])


if __name__ == "__main__":
    unittest.main()
