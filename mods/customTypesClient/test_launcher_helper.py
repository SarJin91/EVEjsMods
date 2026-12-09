"""Tests of the launcher helper (the client tool is replaced by a fake; nothing written outside a temp dir).

    tools\\.elysian-suite\\venv\\Scripts\\python.exe -B mods\\customTypesClient\\test_launcher_helper.py
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import launcher_helper as helper

BUILD = 3724492
IDENTITY = "identity-of-the-package"
REAL_TOOL_DIR = HERE.parent / "customTypes" / "client"
TOOL_WRAPPER = f"import sys\nsys.path.insert(0, {str(REAL_TOOL_DIR)!r})\nfrom apply_client_data import *\n"


def arg(argv: list[str], name: str) -> str | None:
    return argv[argv.index(name) + 1] if name in argv else None


class FakeTool:
    """apply / rollback / status --json of the client tool on in-memory states, one per state folder."""

    def __init__(self, profile_known: bool = True, packs_match: bool = True, format_matches: bool = True,
                 changes: dict[str, list[str]] | None = None, code: str | None = "ct-00000000") -> None:
        self.profile_known = profile_known
        self.build: int | None = BUILD if profile_known else 9999999
        self.calls: list[list[str]] = []
        self.states: dict[str, dict] = {}
        self.applied_overlay: bytes | None = None
        self.packs_match = packs_match
        self.format_matches = format_matches
        self.changes = changes or {"added": [], "removed": [], "changed": []}
        self.code = code

    def seed(self, state_dir: Path, status: str, build: int | None) -> None:
        self.states[str(state_dir)] = {"status": status, "build": build}

    def __call__(self, argv: list[str]) -> helper.ToolRun:
        command, rest = argv[1], argv[2:]
        self.calls.append([command, *rest])
        state_dir = arg(rest, "--state-dir")
        state = self.states.get(state_dir)
        if command == "status":
            overlay = Path(arg(rest, "--dogma-overlays"))
            current = overlay.read_bytes() if overlay.is_file() else None
            applied = bool(state) and state["status"] == "applied"
            report = {"applied": applied, "status": state and state["status"], "build": self.build,
                      "stateBuild": state and state["build"], "profileKnown": self.profile_known,
                      "problem": None if self.profile_known else f"no profile for client build {self.build}",
                      "indexMatches": applied, "indexOriginal": False, "packsMatch": applied and self.packs_match,
                      "overlayMatches": applied and current == self.applied_overlay, "stateDir": state_dir,
                      "formatMatches": applied and self.format_matches,
                      "packsAdded": self.changes["added"] if applied else [],
                      "packsRemoved": self.changes["removed"] if applied else [],
                      "packsChanged": self.changes["changed"] if applied else []}
            if self.code is not None:
                report["packsCode"] = self.code
            return helper.ToolRun(0, json.dumps(report) + "\n", "")
        if command == "apply":
            self.states[state_dir] = {"status": "applied", "build": self.build}
            self.packs_match, self.format_matches = True, True
            self.changes = {"added": [], "removed": [], "changed": []}
            self.applied_overlay = Path(arg(rest, "--dogma-overlays")).read_bytes()
            return helper.ToolRun(0, "Applied packs a.\n", "")
        if command == "rollback":
            if state:
                self.states[state_dir] = {"status": "rolled_back", "build": state["build"]}
            return helper.ToolRun(0, "Rolled back.\n", "")
        raise AssertionError(argv)


class Setup:
    def __init__(self, directory: Path) -> None:
        self.root = directory / "EveJS"
        customtypes = self.root / "mods" / "customTypes"
        (customtypes / "client").mkdir(parents=True)
        (customtypes / "data").mkdir()
        (customtypes / "evejs-launcher.mod.json").write_text(json.dumps({"id": "customTypes"}), "utf-8")
        (customtypes / "client" / "apply_client_data.py").write_text(TOOL_WRAPPER, "utf-8")
        (customtypes / "client" / "dogma-overlays.json").write_text(json.dumps(
            {"schema": 1, "smbForEveryShip": {"enabled": "auto", "markerCapacityM3": 1, "excludedGroupIds": [29]}}),
            "utf-8")
        (customtypes / "data" / "a.json").write_text("{}", "utf-8")
        self.smb = self.root / "mods" / "smbForEveryShip"
        self.smb.mkdir()
        (self.smb / "evejs-launcher.mod.json").write_text(json.dumps({"id": "smbForEveryShip"}), "utf-8")
        (self.smb / "loader.js").write_text("", "utf-8")
        self.smb_settings(enabled=True)
        self.client = directory / "EVE" / "tq"
        self.client.mkdir(parents=True)
        (self.client / "resfileindex.txt").write_text("", "utf-8")
        self.receipt = self.client / helper.RECEIPT_RELATIVE
        self.state_dir = self.client / helper.STATE_DIR_RELATIVE

    def smb_settings(self, **values: object) -> None:
        (self.smb / "settings.json").write_text(json.dumps(values), "utf-8")

    def request(self, action: str) -> dict:
        return {"protocol": helper.PROTOCOL, "requestId": f"id-{action}", "action": action,
                "mod": {"id": "customTypesClient", "version": "1.0.0", "identity": IDENTITY, "root": str(self.root),
                        "path": str(self.root / "mods" / "customTypesClient")},
                "runtime": {"backend": "native", "evejsRoot": str(self.root), "clientRoot": str(self.client)},
                "profile": None, "settings": {"global": {}, "profile": {}}}


FEATURES = {helper.FEATURES_ENV: "client-script-delivery-v1,client-preparation-v1"}


class LauncherHelper(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.setup = Setup(Path(self.temporary.name))
        self.tool = FakeTool()

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def install(self) -> dict:
        result = helper.handle(self.setup.request("install"), FEATURES, self.tool)
        self.assertEqual((result["state"], result["success"]), ("ready", True), result["message"])
        return result

    def test_lh1_install_applies_and_writes_an_active_receipt(self) -> None:
        result = self.install()
        self.assertEqual(result["receipt"], {"base": "client", "path": "_local/mod-receipts/customTypesClient.json",
                                             "state": "active", "schemaVersion": 1})
        self.assertEqual(result["clientPreparation"], {"mode": "verify-install", "legacyVersions": []})
        self.assertEqual(result["requestId"], "id-install")
        receipt = json.loads(self.setup.receipt.read_text("utf-8"))
        self.assertEqual({key: receipt[key] for key in ("schemaVersion", "modIdentity", "clientRoot", "state", "build")},
                         {"schemaVersion": 1, "modIdentity": IDENTITY, "clientRoot": str(self.setup.client),
                          "state": "active", "build": BUILD})
        self.assertEqual(len(receipt["packsSha"]), 64)
        self.assertIn("apply", [call[0] for call in self.tool.calls])
        overlay = json.loads((self.setup.state_dir / helper.OVERLAY_FILE).read_text("utf-8"))
        self.assertEqual(overlay, {"schema": 1, "smbForEveryShip": {"enabled": True, "markerCapacityM3": 1,
                                                                    "excludedGroupIds": [29]}})
        self.assertEqual(len(list(self.setup.state_dir.glob("helper-*.log"))), 1)
        again = helper.handle(self.setup.request("install"), {}, self.tool)
        self.assertNotIn("clientPreparation", again, "only with the client-preparation-v1 feature")

    def test_lh2_verify_of_a_changed_bay_size_is_pending_and_read_only(self) -> None:
        self.install()
        verified = helper.handle(self.setup.request("verify"), FEATURES, self.tool)
        self.assertEqual((verified["state"], verified["receipt"]["state"]), ("ready", "active"), verified["message"])
        self.assertIn(f"client build {BUILD}", verified["message"])
        self.setup.smb_settings(excludedGroupIds=[29, 31])
        before = {path: path.read_bytes() for path in self.setup.client.parent.rglob("*") if path.is_file()}
        calls = len(self.tool.calls)
        for action in ("verify", "prepare_profile"):
            result = helper.handle(self.setup.request(action), FEATURES, self.tool)
            self.assertEqual((result["state"], result["success"]), ("pending", True), action)
            self.assertNotIn("receipt", result)
        self.assertEqual([call[0] for call in self.tool.calls[calls:]], ["status", "status"])
        self.assertEqual({path: path.read_bytes() for path in self.setup.client.parent.rglob("*") if path.is_file()},
                         before, "verify writes nothing")

    def test_lh3_unsupported_build_fails_with_a_way_to_play(self) -> None:
        self.tool = FakeTool(profile_known=False)
        for action in ("verify", "install"):
            result = helper.handle(self.setup.request(action), FEATURES, self.tool)
            self.assertEqual((result["state"], result["success"]), ("failed", False), action)
            self.assertIn("build 9999999 is not supported yet", result["message"])
            self.assertIn("Disable 'Custom Types client data' in the launcher to play without custom items",
                          result["message"])
        self.assertNotIn("apply", [call[0] for call in self.tool.calls])
        self.assertFalse(self.setup.receipt.exists())

    def test_lh4_disable_rolls_back_and_writes_a_restored_receipt(self) -> None:
        self.install()
        for action in ("prepare_disable", "prepare_remove"):
            result = helper.handle(self.setup.request(action), FEATURES, self.tool)
            self.assertEqual((result["state"], result["receipt"]["state"]), ("ready", "restored"), result["message"])
            self.assertEqual(json.loads(self.setup.receipt.read_text("utf-8"))["state"], "restored")
        rollbacks = [call for call in self.tool.calls if call[0] == "rollback"]
        self.assertEqual(rollbacks, [["rollback", "--state-dir", str(self.setup.state_dir)]], "one rollback, then no-op")

    def test_lh5_state_of_the_old_bat_is_rolled_back_before_the_first_apply(self) -> None:
        legacy = self.setup.root / helper.STATE_DIR_RELATIVE
        legacy.mkdir(parents=True)
        (legacy / "state.json").write_text(json.dumps({"status": "applied", "build": BUILD,
                                                       "client": str(self.setup.client.parent)}), "utf-8")
        self.tool.seed(legacy, "applied", BUILD)
        self.install()
        commands = [(call[0], arg(call, "--state-dir")) for call in self.tool.calls if call[0] != "status"]
        self.assertEqual(commands, [("rollback", str(legacy)), ("apply", str(self.setup.state_dir))])

    def test_lh6_unknown_client_build_keeps_the_receipt_recoverable(self) -> None:
        self.install()
        self.tool.build, self.tool.profile_known = 0, False
        calls = len(self.tool.calls)
        for action in ("prepare_disable", "recover"):
            result = helper.handle(self.setup.request(action), FEATURES, self.tool)
            self.assertEqual((result["state"], result["success"]), ("failed", False), action)
            self.assertIn("client build cannot be read", result["message"])
            self.assertEqual(json.loads(self.setup.receipt.read_text("utf-8"))["state"], "recoverable", action)
        self.assertNotIn("rollback", [call[0] for call in self.tool.calls[calls:]])

    def test_lh7_bay_settings_follow_the_layers_of_the_server(self) -> None:
        (self.setup.smb / ".env").write_text("EVEJS_SMB_EXCLUDED_GROUP_IDS=29,31\n", "utf-8")
        self.install()
        overlay_path = self.setup.state_dir / helper.OVERLAY_FILE
        overlay = json.loads(overlay_path.read_text("utf-8"))["smbForEveryShip"]
        self.assertEqual((overlay["enabled"], overlay["excludedGroupIds"]), (True, [29, 31]))
        (self.setup.smb / ".env").unlink()
        override = self.setup.root / "_local" / "mods" / "smbForEveryShip" / "settings.override.json"
        override.parent.mkdir(parents=True)
        override.write_text(json.dumps({"schemaVersion": 1, "values": {"enabled": False}}), "utf-8")
        verified = helper.handle(self.setup.request("verify"), FEATURES, self.tool)
        self.assertEqual(verified["state"], "pending", verified["message"])
        self.install()
        self.assertFalse(json.loads(overlay_path.read_text("utf-8"))["smbForEveryShip"]["enabled"])
        override.unlink()
        self.setup.smb_settings(excludedGroupIds=[])
        self.install()
        self.assertEqual(json.loads(overlay_path.read_text("utf-8"))["smbForEveryShip"]["excludedGroupIds"], [])

    def test_lh12_marker_overlay_from_the_customtypes_file_without_ratio_or_mode(self) -> None:
        self.setup.smb_settings(enabled=True, mode="global", volumeRatio=0.9, maxCapacityM3=500)
        overlay_file = self.setup.root / "mods" / "customTypes" / "client" / "dogma-overlays.json"
        overlay_file.write_text(json.dumps({"schema": 1, "smbForEveryShip": {
            "enabled": "auto", "markerCapacityM3": 2.5, "volumeRatio": 0.75, "maxCapacityM3": 0}}), "utf-8")
        defaults = helper.overlay_defaults(self.setup.root / "mods" / "customTypes")
        self.assertEqual(defaults, {"markerCapacityM3": 2.5, "excludedGroupIds": [29]})
        tool = helper.load_tool(self.setup.root / "mods" / "customTypes")
        section = helper.smb_overlay(self.setup.root, defaults, tool, {})["smbForEveryShip"]
        self.assertEqual(section, {"enabled": True, "markerCapacityM3": 2.5, "excludedGroupIds": [29]})
        overlay_file.write_text(json.dumps({"schema": 1, "smbForEveryShip": {"markerCapacityM3": 0}}), "utf-8")
        self.assertEqual(helper.overlay_defaults(self.setup.root / "mods" / "customTypes")["markerCapacityM3"], 1)

    def test_lh8_disable_names_old_bat_data_without_a_build(self) -> None:
        self.install()
        legacy = self.setup.root / helper.STATE_DIR_RELATIVE
        legacy.mkdir(parents=True)
        (legacy / "state.json").write_text(json.dumps({"status": "applied",
                                                       "client": str(self.setup.client.parent)}), "utf-8")
        self.tool.seed(legacy, "applied", None)
        result = helper.handle(self.setup.request("prepare_disable"), FEATURES, self.tool)
        self.assertEqual((result["state"], result["success"]), ("failed", False))
        self.assertIn("This package's custom item data is off", result["message"])
        self.assertIn("does not record the client build", result["message"])
        self.assertIn("ApplyClientData.bat status", result["message"])

    def files(self) -> dict[Path, bytes]:
        return {path: path.read_bytes() for path in self.setup.client.parent.rglob("*") if path.is_file()}

    def test_lh9_new_pack_after_an_update_is_pending_by_name_and_applied_again(self) -> None:
        self.install()
        self.tool.packs_match = False
        self.tool.changes = {"added": ["hangar-fleet-rigs"], "removed": [], "changed": []}
        before, calls = self.files(), len(self.tool.calls)
        for action in ("verify", "prepare_profile"):
            result = helper.handle(self.setup.request(action), FEATURES, self.tool)
            self.assertEqual((result["state"], result["success"]), ("pending", True), action)
            self.assertIn("1 new pack (hangar-fleet-rigs)", result["message"])
        self.assertEqual([call[0] for call in self.tool.calls[calls:]], ["status", "status"])
        self.assertEqual(self.files(), before, "verify writes nothing")
        calls = len(self.tool.calls)
        self.install()
        self.assertIn("apply", [call[0] for call in self.tool.calls[calls:]])
        verified = helper.handle(self.setup.request("verify"), FEATURES, self.tool)
        self.assertEqual(verified["state"], "ready", verified["message"])

    def test_lh10_changed_client_data_format_is_pending(self) -> None:
        self.install()
        self.tool.format_matches = False
        result = helper.handle(self.setup.request("verify"), FEATURES, self.tool)
        self.assertEqual(result["state"], "pending", result["message"])
        self.assertIn("the client data tool changed", result["message"])

    def test_lh11_ready_message_names_the_packs_code_when_the_tool_reports_it(self) -> None:
        self.assertIn("code ct-00000000", self.install()["message"])
        self.tool.code = None
        message = self.install()["message"]
        self.assertNotIn("code", message)
        self.assertIn(f"client build {BUILD}", message)


@unittest.skipUnless(os.name == "nt" and shutil.which("powershell.exe"), "Windows PowerShell only")
class PowerShellHelper(unittest.TestCase):
    def run_helper(self, setup: Setup, action: str) -> tuple[int, dict]:
        request = setup.root / "request.json"
        result = setup.root / "result.json"
        request.write_text(json.dumps(setup.request(action)), "utf-8")
        process = subprocess.run(["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy",
                                  "Bypass", "-File", str(HERE / "helper.ps1"), "-RequestPath", str(request),
                                  "-ResultPath", str(result)], capture_output=True, text=True, check=False)
        self.assertLess(len(process.stdout) + len(process.stderr), 4096)
        return process.returncode, json.loads(result.read_text("utf-8"))

    def test_ps1_without_python_verify_fails_and_disable_restores(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            setup = Setup(Path(temporary))
            code, reply = self.run_helper(setup, "verify")
            self.assertEqual((code, reply["state"], reply["success"], reply["requestId"]),
                             (1, "failed", False, "id-verify"))
            self.assertIn("Python tools for the client data are not installed", reply["message"])
            self.assertEqual(reply["contributions"], [])
            code, reply = self.run_helper(setup, "prepare_disable")
            self.assertEqual((code, reply["state"], reply["receipt"]["state"]), (0, "ready", "restored"))
            receipt = json.loads(setup.receipt.read_text("utf-8-sig"))
            self.assertEqual((receipt["modIdentity"], receipt["clientRoot"], receipt["state"]),
                             (IDENTITY, str(setup.client), "restored"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
