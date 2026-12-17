"""Focused non-root preparation checks for the full GUI isolation verifier."""
import importlib.util
import os
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[2] / "src/scripts/verify-java-gui-isolation.py"
SPEC = importlib.util.spec_from_file_location("verify_java_gui_isolation", SCRIPT)
verifier = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(verifier)


@unittest.skipIf(not hasattr(os, "getuid") or os.getuid() == 0, "requires a non-root Linux operator")
class GuiFixturePreparationTest(unittest.TestCase):
    def test_private_fixture_uses_operator_ownership_without_host_chown(self):
        with tempfile.TemporaryDirectory(prefix="origin-gui-fixture-test-") as temporary:
            root = Path(temporary)
            with patch.object(verifier.os, "chown", side_effect=AssertionError("host chown is forbidden")):
                dirs = verifier.prepare_fixture_workspace(root)
            for directory in (root, *dirs.values()):
                self.assertEqual(directory.stat().st_uid, os.getuid())
                self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o700)
            source = dirs["work"] / "GuiGateProbe.java"
            self.assertEqual(source.stat().st_uid, os.getuid())
            self.assertEqual(stat.S_IMODE(source.stat().st_mode), 0o600)
            self.assertEqual(source.read_bytes(), verifier.FIXTURE.read_bytes())
        self.assertFalse(root.exists())

    def test_student_and_display_container_flags_stay_confined(self):
        for image in ("sha256:" + "a" * 64, "sha256:" + "b" * 64):
            args = verifier.hardened("origin-gui-fixture-test", image)
            for required in ("--network=none", "--read-only", "--cap-drop=ALL",
                             "--security-opt=no-new-privileges", "--security-opt=apparmor=docker-default",
                             "--pids-limit=64", "--memory=256m", "--memory-swap=256m", "--cpus=1",
                             f"--user={os.getuid()}:{os.getuid()}"):
                self.assertIn(required, args)
            self.assertNotIn("--privileged", args)
            self.assertNotIn("--user=0:0", args)


if __name__ == "__main__":
    unittest.main()
