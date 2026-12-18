"""Tests of the launcher helper (the client tool is replaced by a fake; nothing written outside a temp dir).

    tools\\.elysian-suite\\venv\\Scripts\\python.exe -B mods\\customTypesClient\\test_launcher_helper.py
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
import zipfile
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

    def test_lh13_outlands_fuel_bay_settings_change_the_overlay_and_force_an_apply(self) -> None:
        overlay_path = self.setup.state_dir / helper.OVERLAY_FILE
        self.install()
        self.assertNotIn("outlandsFuelBay", json.loads(overlay_path.read_text("utf-8")), "no outlands, no section")
        outlands = self.setup.root / "mods" / "outlands"
        outlands.mkdir()
        (outlands / "evejs-launcher.mod.json").write_text(json.dumps({"id": "outlands"}), "utf-8")
        (outlands / "loader.js").write_text("", "utf-8")

        def verify() -> str:
            return helper.handle(self.setup.request("verify"), FEATURES, self.tool)["state"]

        self.assertEqual(verify(), "pending", "outlands turned on")
        self.install()
        self.assertEqual(json.loads(overlay_path.read_text("utf-8"))["outlandsFuelBay"],
                         {"enabled": True, "markerCapacityM3": 1, "excludedGroupIds": [29]})
        self.assertEqual(verify(), "ready")
        (outlands / "settings.json").write_text(json.dumps({"gateFuelBayEnabled": False}), "utf-8")
        self.assertEqual(verify(), "pending", "the fuel bay turned off in the outlands settings")
        self.install()
        self.assertNotIn("outlandsFuelBay", json.loads(overlay_path.read_text("utf-8")))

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

    def test_linux_hints_use_shell_script(self) -> None:
        self.install()
        legacy = self.setup.root / helper.STATE_DIR_RELATIVE
        legacy.mkdir(parents=True)
        (legacy / "state.json").write_text(json.dumps({"status": "applied",
                                                       "client": str(self.setup.client.parent)}), "utf-8")
        self.tool.seed(legacy, "applied", None)
        result = helper.handle(self.setup.request("prepare_disable"), FEATURES, self.tool, platform="linux")
        self.assertEqual((result["state"], result["success"]), ("failed", False))
        self.assertIn("bash apply-client-data.sh status in mods/customTypes/client", result["message"])
        self.assertIn("applied earlier with apply-client-data.sh", result["message"])
        self.assertNotIn("ApplyClientData", result["message"])

    def test_linux_refuses_old_tool(self) -> None:
        tool_file = self.setup.root / "mods" / "customTypes" / "client" / "apply_client_data.py"
        tool_file.write_text("", "utf-8")
        for action in ("install", "verify"):
            result = helper.handle(self.setup.request(action), FEATURES, self.tool, platform="linux")
            self.assertEqual((result["state"], result["success"]), ("failed", False), action)
            self.assertIn("Update Custom Types", result["message"])
        self.assertNotIn("apply", [call[0] for call in self.tool.calls])
        windows = helper.handle(self.setup.request("verify"), FEATURES, self.tool, platform="win32")
        self.assertNotIn("Update Custom Types", windows["message"])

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


SYSTEM32 = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
POWERSHELL = SYSTEM32 / "WindowsPowerShell" / "v1.0" / "powershell.exe"


def quoted(value: object) -> str:
    return "'" + str(value).replace("'", "''") + "'"


def touch(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"")


@unittest.skipUnless(os.name == "nt" and POWERSHELL.is_file(), "Windows PowerShell only")
class PowerShellHelper(unittest.TestCase):
    def run_helper(self, setup: Setup, action: str, env: dict | None = None) -> tuple[int, dict]:
        request = setup.root / "request.json"
        result = setup.root / "result.json"
        request.write_text(json.dumps(setup.request(action)), "utf-8")
        process = subprocess.run([str(POWERSHELL), "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy",
                                  "Bypass", "-File", str(HERE / "helper.ps1"), "-RequestPath", str(request),
                                  "-ResultPath", str(result)], capture_output=True, text=True, check=False, env=env)
        self.assertLess(len(process.stdout) + len(process.stderr), 4096)
        return process.returncode, json.loads(result.read_text("utf-8"))

    def tools_script(self, body: str, env: dict | None = None) -> dict:
        script = f"$ErrorActionPreference = 'Stop'; . {quoted(HERE / 'python_tools.ps1')}\n{body}"
        process = subprocess.run([str(POWERSHELL), "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy",
                                  "Bypass", "-Command", script], capture_output=True, text=True, check=False, env=env)
        self.assertEqual(process.returncode, 0, process.stdout + process.stderr)
        return json.loads(process.stdout)

    def resolve(self, root: Path, probe: bool = False) -> dict:
        switch = " -Probe" if probe else ""
        return self.tools_script(f"Resolve-PythonTools -EvejsRoot {quoted(root)}{switch} | ConvertTo-Json -Compress")

    def no_python_env(self, directory: Path) -> dict:
        empty = directory / "LocalAppData"
        empty.mkdir()
        return dict(os.environ, PATH=os.pathsep.join([str(SYSTEM32), str(POWERSHELL.parent)]), LOCALAPPDATA=str(empty))

    def own_venv(self, root: Path, base: Path) -> Path:
        own = root / "_local" / "customTypes-client" / "python"
        touch(own / "venv" / "Scripts" / "python.exe")
        (own / "venv" / "pyvenv.cfg").write_text(f"home = {base}\ninclude-system-site-packages = false\n", "utf-8")
        self.tools_script(f"$layout = Get-PythonToolsLayout {quoted(root)}; "
                          "[System.IO.File]::WriteAllText($layout.ownStamp, (Get-PythonToolsStamp $layout), "
                          "(New-Object System.Text.UTF8Encoding($false))); '{}'")
        return own

    def own_python27(self, root: Path) -> None:
        own = root / "_local" / "customTypes-client" / "python"
        touch(own / "python27" / "python.exe")
        touch(own / "python27" / "python27.dll")

    def suite_runtime(self, root: Path) -> Path:
        suite = root / "tools" / ".elysian-suite"
        touch(suite / "venv" / "Scripts" / "python.exe")
        touch(root / "suite-base" / "python.exe")
        (suite / "venv" / "pyvenv.cfg").write_text(f"home = {root / 'suite-base'}\n", "utf-8")
        (suite / "venv" / "Lib" / "site-packages" / "PIL").mkdir(parents=True)
        touch(suite / "runtime" / "python27" / "python.exe")
        touch(suite / "runtime" / "python27" / "python27.dll")
        return suite

    def real_venv(self, path: Path) -> None:
        subprocess.run([sys.executable, "-I", "-m", "venv", "--without-pip", str(path)], check=True,
                       capture_output=True)

    def test_suite_runtime_is_used_when_it_is_complete(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.suite_runtime(root)
            tools = self.resolve(root)
            self.assertEqual((tools["pythonSource"], tools["python27Source"]), ("suite", "suite"))
            self.assertEqual(tools["python"], str(root / "tools" / ".elysian-suite" / "venv" / "Scripts" / "python.exe"))
            self.assertEqual(tools["python27"],
                             str(root / "tools" / ".elysian-suite" / "runtime" / "python27" / "python.exe"))

    def test_own_runtime_wins_over_the_suite(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.suite_runtime(root)
            own = root / "_local" / "customTypes-client" / "python"
            base = root / "base"
            touch(base / "python.exe")
            touch(own / "venv" / "Scripts" / "python.exe")
            (own / "venv" / "pyvenv.cfg").write_text(f"home = {base}\n", "utf-8")
            touch(own / "python27" / "python.exe")
            touch(own / "python27" / "python27.dll")
            tools = self.resolve(root)
            self.assertEqual((tools["pythonSource"], tools["python27Source"]), ("suite", "own"), "no stamp")
            self.own_venv(root, base)
            tools = self.resolve(root)
            self.assertEqual((tools["pythonSource"], tools["python27Source"]), ("own", "own"))
            self.assertEqual(tools["python"], str(own / "venv" / "Scripts" / "python.exe"))
            self.assertEqual(tools["python27"], str(own / "python27" / "python.exe"))
            (own / "venv" / ".customtypes-client-stamp").write_text("other", "utf-8")
            self.assertEqual(self.resolve(root)["pythonSource"], "suite", "stamp of another venv")

    def test_install_without_python3_downloads_the_pinned_nuget_python(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            root = directory / "EveJS"
            log = directory / "tools.log"
            result = self.tools_script(
                "$urls = New-Object System.Collections.Generic.List[string]\n"
                "function Save-PythonToolsDownload([string]$Url, [string]$OutFile) {\n"
                "    $urls.Add($Url); [System.IO.File]::WriteAllText($OutFile, 'part'); throw 'offline' }\n"
                f"$message = $null; try {{ Install-PythonTools {quoted(root)} {quoted(log)} | Out-Null }} "
                "catch { $message = $_.Exception.Message }\n"
                "@{ message = $message; urls = @($urls) } | ConvertTo-Json -Compress", self.no_python_env(directory))
            self.assertEqual(len(result["urls"]), 1, result)
            self.assertRegex(result["urls"][0],
                             r"^https://api\.nuget\.org/v3-flatcontainer/python/3\.12\.\d+/python\.3\.12\.\d+\.nupkg$")
            self.assertIn("Python 3.12", result["message"])
            self.assertIn("python.org", result["message"])
            self.assertIn("offline", result["message"])
            own = root / "_local" / "customTypes-client" / "python"
            self.assertFalse((own / "python3").exists())
            self.assertFalse((own / "python3.partial").exists())
            self.assertEqual(list((own / "downloads").iterdir()), [])

    def test_downloaded_python_is_checked_unpacked_and_moved_in_place(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            root = directory / "EveJS"
            own = root / "_local" / "customTypes-client" / "python"
            package = directory / "fake.nupkg"
            with zipfile.ZipFile(package, "w") as archive:
                archive.writestr("[Content_Types].xml", "<Types/>")
                archive.writestr("python.nuspec", "<package/>")
                archive.writestr("tools/python.exe", "exe")
                archive.writestr("tools/Lib/venv/__init__.py", "")
            digest = hashlib.sha256(package.read_bytes()).hexdigest()
            touch(own / "python3.partial" / "stale.txt")
            touch(own / "downloads" / "stale.nupkg.partial")
            result = self.tools_script(
                f"$Python3PackageSha256 = '{digest}'; $Python3PackageSize = {package.stat().st_size}\n"
                "$global:mode = 'damaged'; $calls = New-Object System.Collections.Generic.List[string]\n"
                "function Test-Python3Version([string]$Executable) { Test-Path -LiteralPath $Executable -PathType Leaf }\n"
                "function Save-PythonToolsDownload([string]$Url, [string]$OutFile) {\n"
                "    $calls.Add($global:mode)\n"
                "    if ($global:mode -eq 'damaged') { [System.IO.File]::WriteAllText($OutFile, 'garbage'); return }\n"
                "    if ($global:mode -eq 'offline') { throw 'offline' }\n"
                f"    Copy-Item -LiteralPath {quoted(package)} -Destination $OutFile }}\n"
                f"$layout = Get-PythonToolsLayout {quoted(root)}; $log = {quoted(directory / 'tools.log')}\n"
                "$damaged = $null; try { Install-Python3Portable $layout $log | Out-Null } "
                "catch { $damaged = $_.Exception.Message }\n"
                "$global:mode = 'good'; $first = Install-Python3Portable $layout $log\n"
                "$global:mode = 'offline'; $second = Install-Python3Portable $layout $log\n"
                "@{ damaged = $damaged; first = $first; second = $second; calls = @($calls) } | ConvertTo-Json -Compress")
            self.assertIn("damaged", result["damaged"])
            self.assertIn("python.org", result["damaged"])
            self.assertEqual(result["calls"], ["damaged", "good"], "the verified package is reused")
            self.assertEqual(result["first"], str(own / "python3" / "python.exe"))
            self.assertEqual(result["second"], result["first"])
            self.assertTrue((own / "python3" / "Lib" / "venv" / "__init__.py").is_file())
            self.assertFalse((own / "python3" / "[Content_Types].xml").exists())
            self.assertFalse((own / "python3.partial").exists())
            self.assertEqual(sorted(p.name for p in (own / "downloads").iterdir()), ["python.3.12.10.nupkg"])

    def test_dead_own_venv_is_not_used_and_is_rebuilt(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            root = directory / "EveJS"
            base = directory / "base"
            touch(base / "python.exe")
            self.own_python27(root)
            own = self.own_venv(root, directory / "removed-python")
            self.assertIsNone(self.resolve(root)["pythonSource"], "home of the venv is gone")
            (own / "venv" / "pyvenv.cfg").write_text(f"home = {base}\n", "utf-8")
            self.assertEqual(self.resolve(root)["pythonSource"], "own")
            self.assertIsNone(self.resolve(root, probe=True)["pythonSource"], "the venv does not start")
            (own / "venv" / "pyvenv.cfg").write_text(f"home = {directory / 'removed-python'}\n", "utf-8")
            result = self.tools_script(
                "$built = New-Object System.Collections.Generic.List[string]\n"
                "function Test-Python3Version([string]$Executable) { Test-Path -LiteralPath $Executable -PathType Leaf }\n"
                f"function Find-Python3 {{ {quoted(base / 'python.exe')} }}\n"
                "function Install-ToolsVenv($Layout, [string]$Python3, [string]$Log) {\n"
                "    $built.Add($Python3)\n"
                "    $config = 'home = ' + (Split-Path -Parent $Python3)\n"
                "    [System.IO.File]::WriteAllText((Join-Path $Layout.ownVenv 'pyvenv.cfg'), $config) }\n"
                f"$tools = Install-PythonTools {quoted(root)} {quoted(directory / 'tools.log')}\n"
                "@{ built = @($built); source = $tools.pythonSource } | ConvertTo-Json -Compress",
                self.no_python_env(directory))
            self.assertEqual(result["built"], [str(base / "python.exe")])
            self.assertEqual(result["source"], "own")

    def test_python3_order_is_own_portable_then_suite_then_system_then_download(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            root = directory / "EveJS"
            own = root / "_local" / "customTypes-client" / "python"
            system = directory / "system" / "python.exe"
            touch(system)
            touch(own / "python3" / "python.exe")
            self.own_python27(root)
            result = self.tools_script(
                "$searches = 0\n"
                "function Test-Python3Version([string]$Executable) { Test-Path -LiteralPath $Executable -PathType Leaf }\n"
                f"function Find-Python3 {{ $global:searches++; {quoted(system)} }}\n"
                f"$layout = Get-PythonToolsLayout {quoted(root)}\n"
                "$portable = Select-Python3Base $layout\n"
                "Remove-Item -LiteralPath $layout.ownPython3Root -Recurse -Force\n"
                "$found = Select-Python3Base $layout\n"
                "function Find-Python3 { $global:searches++; $null }\n"
                "$none = Select-Python3Base $layout\n"
                "$before = $searches\n"
                f"$suite = Join-Path {quoted(root)} 'tools\\.elysian-suite'\n"
                "foreach ($file in @('venv\\Scripts\\python.exe', 'runtime\\python27\\python.exe', "
                "'runtime\\python27\\python27.dll')) {\n"
                "    $path = Join-Path $suite $file; [System.IO.Directory]::CreateDirectory((Split-Path -Parent $path)) "
                "| Out-Null; [System.IO.File]::WriteAllText($path, '') }\n"
                "[System.IO.Directory]::CreateDirectory((Join-Path $suite 'venv\\Lib\\site-packages\\PIL')) | Out-Null\n"
                f"[System.IO.File]::WriteAllText((Join-Path $suite 'venv\\pyvenv.cfg'), {quoted('home = ' + str(system.parent))})\n"
                "function Test-PythonCode([string]$Executable, [string]$Code) { Test-Path -LiteralPath $Executable -PathType Leaf }\n"
                f"$tools = Install-PythonTools {quoted(root)} {quoted(directory / 'tools.log')}\n"
                "@{ portable = $portable; found = $found; none = $none; source = $tools.pythonSource; "
                "searched = $searches - $before } | ConvertTo-Json -Compress")
            self.assertEqual(result["portable"], str(own / "python3" / "python.exe"))
            self.assertEqual(result["found"], str(system))
            self.assertIsNone(result["none"])
            self.assertEqual((result["source"], result["searched"]), ("suite", 0))

    def test_dead_suite_venv_is_not_used(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            suite = self.suite_runtime(root)
            self.assertEqual(self.resolve(root)["pythonSource"], "suite")
            (suite / "venv" / "pyvenv.cfg").write_text(f"home = {root / 'removed-python'}\n", "utf-8")
            tools = self.resolve(root)
            self.assertEqual((tools["pythonSource"], tools["python27Source"]), (None, "suite"),
                             "home of the suite venv is gone")
            (suite / "venv" / "pyvenv.cfg").write_text(f"home = {root / 'suite-base'}\n", "utf-8")
            self.assertIsNone(self.resolve(root, probe=True)["pythonSource"], "the suite venv does not start")

    @unittest.skipUnless((3, 11) <= sys.version_info[:2] <= (3, 14),
                         "needs the test interpreter inside the supported Python 3 range")
    def test_system_python_outside_the_pillow_range_falls_back_to_the_download(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            root = directory / "EveJS"
            base = Path(getattr(sys, "_base_executable", sys.executable)).resolve()
            env = self.no_python_env(directory)
            env["PATH"] = os.pathsep.join([str(base.parent), env["PATH"]])
            below = f"{sys.version_info[0]}.{sys.version_info[1] - 1}"
            result = self.tools_script(
                "$urls = New-Object System.Collections.Generic.List[string]\n"
                "function Save-PythonToolsDownload([string]$Url, [string]$OutFile) { $urls.Add($Url); throw 'offline' }\n"
                f"$layout = Get-PythonToolsLayout {quoted(root)}\n"
                "$inside = Select-Python3Base $layout\n"
                f"$Python3MaxVersion = '{below}'\n"
                "$outside = Select-Python3Base $layout\n"
                f"$message = $null; try {{ Install-PythonTools {quoted(root)} {quoted(directory / 'tools.log')} | Out-Null }} "
                "catch { $message = $_.Exception.Message }\n"
                "@{ inside = $inside; outside = $outside; message = $message; urls = @($urls) } | ConvertTo-Json -Compress",
                env)
            self.assertEqual(Path(result["inside"]).resolve(), base)
            self.assertIsNone(result["outside"])
            self.assertEqual(len(result["urls"]), 1, result)
            self.assertIn("api.nuget.org", result["urls"][0])
            self.assertIn("offline", result["message"])

    def test_pip_failure_on_the_system_python_switches_to_the_downloaded_python(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            root = directory / "EveJS"
            own = root / "_local" / "customTypes-client" / "python"
            system = directory / "system" / "python.exe"
            touch(system)
            self.own_python27(root)
            self.own_venv(root, directory / "removed-python")
            result = self.tools_script(
                "$built = New-Object System.Collections.Generic.List[string]\n"
                "function Test-Python3Version([string]$Executable) { Test-Path -LiteralPath $Executable -PathType Leaf }\n"
                f"function Find-Python3 {{ {quoted(system)} }}\n"
                "function Install-Python3Portable($Layout, [string]$Log) {\n"
                "    [System.IO.Directory]::CreateDirectory($Layout.ownPython3Root) | Out-Null\n"
                "    [System.IO.File]::WriteAllText($Layout.ownPython3, ''); $Layout.ownPython3 }\n"
                "function Install-ToolsVenv($Layout, [string]$Python3, [string]$Log) {\n"
                "    $built.Add($Python3)\n"
                "    if ($Python3 -ne $Layout.ownPython3) { throw 'Downloading Pillow failed (no matching distribution)' }\n"
                "    $config = 'home = ' + (Split-Path -Parent $Python3)\n"
                "    [System.IO.File]::WriteAllText((Join-Path $Layout.ownVenv 'pyvenv.cfg'), $config) }\n"
                f"$tools = Install-PythonTools {quoted(root)} {quoted(directory / 'tools.log')}\n"
                "$first = @($built); $built.Clear()\n"
                "function Install-ToolsVenv($Layout, [string]$Python3, [string]$Log) { $built.Add($Python3); throw 'pip broken' }\n"
                f"$message = $null; try {{ Install-PythonTools {quoted(root)} {quoted(directory / 'tools.log')} | Out-Null }} "
                "catch { $message = $_.Exception.Message }\n"
                "@{ first = $first; source = $tools.pythonSource; second = @($built); message = $message } "
                "| ConvertTo-Json -Compress")
            portable = str(own / "python3" / "python.exe")
            self.assertEqual(result["first"], [str(system), portable])
            self.assertEqual(result["source"], "own")
            self.assertEqual((result["second"], result["message"]), ([portable], "pip broken"))

    def test_venv_with_a_hidden_store_base_is_not_dead(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            venv = Path(temporary) / "venv"
            touch(venv / "Scripts" / "python.exe")
            (venv / "pyvenv.cfg").write_text(f"home = {Path(temporary) / 'hidden-base'}\n", "utf-8")
            script = ("$asked = New-Object System.Collections.Generic.List[string]\n"
                      "function Test-PythonCode([string]$Executable, [string]$Code) { $asked.Add($Executable); $global:starts }\n"
                      f"$alive = Test-VenvBase {quoted(venv)}\n"
                      "@{ alive = $alive; asked = @($asked) } | ConvertTo-Json -Compress")
            result = self.tools_script("$global:starts = $true\n" + script)
            self.assertEqual((result["alive"], result["asked"]), (True, [str(venv / "Scripts" / "python.exe")]))
            self.assertFalse(self.tools_script("$global:starts = $false\n" + script)["alive"])
            aliases = Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "WindowsApps"
            if os.path.lexists(aliases / "python.exe"):
                (venv / "pyvenv.cfg").write_text(f"home = {aliases}\n", "utf-8")
                result = self.tools_script("$global:starts = $false\n" + script)
                self.assertEqual((result["alive"], result["asked"]), (True, []), "the alias is seen as a file")

    def test_locked_leftovers_give_a_readable_reply(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            root = directory / "EveJS"
            touch(root / "_local" / "customTypes-client" / "python" / "python3.partial" / "locked.txt")
            result = self.tools_script(
                "function Remove-PythonToolsPath([string]$Path) {\n"
                "    if (Test-Path -LiteralPath $Path) {\n"
                "        throw (New-Object System.UnauthorizedAccessException(\"Access to the path '$Path' is denied.\")) } }\n"
                f"$message = $null; try {{ Install-PythonTools {quoted(root)} {quoted(directory / 'tools.log')} | Out-Null }} "
                "catch { $message = $_.Exception.Message }\n"
                "@{ message = $message } | ConvertTo-Json -Compress", self.no_python_env(directory))
            self.assertIn("is denied", result["message"])
            self.assertIn("enable 'Custom Types client data' again", result["message"])

    def test_locked_venv_gives_a_readable_reply_without_the_download(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            root = directory / "EveJS"
            log = directory / "tools.log"
            system = directory / "system" / "python.exe"
            touch(system)
            self.own_python27(root)
            own = self.own_venv(root, directory / "removed-python")
            locked = own / "venv" / "Lib" / "locked.pyd"
            touch(locked)
            result = self.tools_script(
                "$portable = New-Object System.Collections.Generic.List[string]\n"
                "function Test-Python3Version([string]$Executable) { Test-Path -LiteralPath $Executable -PathType Leaf }\n"
                f"function Find-Python3 {{ {quoted(system)} }}\n"
                "function Install-Python3Portable($Layout, [string]$Log) {\n"
                "    $portable.Add('download')\n"
                "    [System.IO.Directory]::CreateDirectory($Layout.ownPython3Root) | Out-Null\n"
                "    [System.IO.File]::WriteAllText($Layout.ownPython3, ''); $Layout.ownPython3 }\n"
                f"$lock = [System.IO.File]::Open({quoted(locked)}, 'Open', 'ReadWrite', 'None')\n"
                f"$message = $null; try {{ Install-PythonTools {quoted(root)} {quoted(log)} | Out-Null }} "
                "catch { $message = $_.Exception.Message }\n"
                "$lock.Dispose()\n"
                "@{ message = $message -replace '[^\\x20-\\x7E]', '?'; portable = @($portable) } "
                "| ConvertTo-Json -Compress",
                self.no_python_env(directory))
            self.assertEqual(result["portable"], [], result["message"])
            self.assertIn("locked.pyd", result["message"])
            self.assertIn("Close the programs that use", result["message"])
            self.assertIn("enable 'Custom Types client data' again", result["message"])
            self.assertIn(str(log), result["message"])

    def test_read_only_files_of_an_old_venv_are_removed_without_following_links(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            root = directory / "EveJS"
            own = self.own_venv(root, directory / "removed-python")
            venv = own / "venv"
            touch(venv / "Lib" / "read-only.pyd")
            outside = directory / "outside"
            touch(outside / "kept.txt")
            subprocess.run(["cmd", "/c", "mklink", "/J", str(venv / "Lib" / "linked"), str(outside)], check=True,
                           capture_output=True)
            loose = own / "downloads" / "read-only.partial"
            touch(loose)
            for path in (venv / "Lib" / "read-only.pyd", venv / "Lib", outside / "kept.txt", loose):
                os.chmod(path, stat.S_IREAD)
            result = self.tools_script(
                f"$layout = Get-PythonToolsLayout {quoted(root)}\n"
                f"$message = $null; try {{ Clear-PythonToolsLeftovers $layout {quoted(directory / 'tools.log')} "
                "@($layout.ownVenv) } catch { $message = $_.Exception.Message -replace '[^\\x20-\\x7E]', '?' }\n"
                "@{ message = $message } | ConvertTo-Json -Compress")
            self.assertIsNone(result["message"])
            self.assertFalse(venv.exists())
            self.assertFalse(loose.exists())
            self.assertTrue((outside / "kept.txt").is_file())
            self.assertFalse(os.access(outside / "kept.txt", os.W_OK), "the linked folder is not touched")
            os.chmod(outside / "kept.txt", stat.S_IWRITE | stat.S_IREAD)

    def test_pythonhome_of_the_player_is_cleared_before_python_is_searched(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            setup = Setup(directory)
            package = directory / "package"
            package.mkdir()
            shutil.copy2(HERE / "helper.ps1", package / "helper.ps1")
            (package / "python_tools.ps1").write_text(
                "function Resolve-PythonTools([string]$EvejsRoot, [switch]$Probe) {\n"
                "    throw \"seen home=[$env:PYTHONHOME] path=[$env:PYTHONPATH]\" }\n", "utf-8")
            request = setup.root / "request.json"
            result = setup.root / "result.json"
            request.write_text(json.dumps(setup.request("install")), "utf-8")
            env = dict(os.environ, PYTHONHOME=str(directory / "missing-home"),
                       PYTHONPATH=str(directory / "missing-path"))
            subprocess.run([str(POWERSHELL), "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy",
                            "Bypass", "-File", str(package / "helper.ps1"), "-RequestPath", str(request),
                            "-ResultPath", str(result)], capture_output=True, text=True, check=False, env=env)
            reply = json.loads(result.read_text("utf-8"))
            self.assertEqual(reply["message"], "seen home=[] path=[]")

    def test_helper_ignores_pythonhome_and_pythonpath_of_the_player(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            setup = Setup(directory)
            suite = setup.root / "tools" / ".elysian-suite"
            self.real_venv(suite / "venv")
            (suite / "venv" / "Lib" / "site-packages" / "PIL").mkdir(parents=True)
            touch(suite / "runtime" / "python27" / "python.exe")
            touch(suite / "runtime" / "python27" / "python27.dll")
            env = dict(os.environ, PYTHONHOME=str(directory / "missing-home"),
                       PYTHONPATH=str(directory / "missing-path"))
            code, reply = self.run_helper(setup, "verify", env)
            self.assertEqual(reply["requestId"], "id-verify")
            self.assertNotIn("stopped without a reply", reply["message"])

    def test_missing_python_tools_file_gives_a_readable_reply(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            setup = Setup(directory)
            package = directory / "package"
            package.mkdir()
            shutil.copy2(HERE / "helper.ps1", package / "helper.ps1")
            request = setup.root / "request.json"
            result = setup.root / "result.json"
            request.write_text(json.dumps(setup.request("verify")), "utf-8")
            process = subprocess.run([str(POWERSHELL), "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy",
                                      "Bypass", "-File", str(package / "helper.ps1"), "-RequestPath", str(request),
                                      "-ResultPath", str(result)], capture_output=True, text=True, check=False)
            reply = json.loads(result.read_text("utf-8"))
            self.assertEqual((process.returncode, reply["state"], reply["requestId"]), (1, "failed", "id-verify"))
            self.assertIn("python_tools.ps1", reply["message"])
            self.assertIn("Reinstall", reply["message"])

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
