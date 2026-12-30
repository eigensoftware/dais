"""Test session isolation for Dais."""
import os
import tempfile

_ISO = tempfile.mkdtemp(prefix="dais-test-iso-")
os.environ.setdefault("NO_COLOR", "1")
