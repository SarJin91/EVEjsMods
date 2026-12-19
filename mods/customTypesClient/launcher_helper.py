# SPDX-License-Identifier: AGPL-3.0-only
"""Launcher helper of the Custom Types client data package.

Maps the launcher actions to the customTypes client tool (mods/customTypes/client/apply_client_data.py:
apply, rollback, status --json) and keeps the receipt beside the client. The tool's state, backups and
logs live in <clientRoot>/_local/customTypes-client, the receipt in <clientRoot>/_local/mod-receipts.

    python launcher_helper.py --request <request.json> --result <result.json>
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import importlib.util
import json
import math
import os
import subprocess
import sys
from pathlib import Path
from typing import Any, Callable

PROTOCOL = "evejs_launcher_mod_v1"
DISPLAY_NAME = "Custom Types client data"
CUSTOMTYPES_ID = "customTypes"
SMB_ID = "smbForEveryShip"
OUTLANDS_ID = "outlands"
FUEL_BAY_SECTION = "outlandsFuelBay"
FUEL_BAY_AUTO_ATTRIBUTE = "fuel_bay_overlay_auto"
MANIFEST_FILE = "evejs-launcher.mod.json"
TOOL_RELATIVE = Path("client") / "apply_client_data.py"
OVERLAY_DEFAULTS_RELATIVE = Path("client") / "dogma-overlays.json"
PACKS_RELATIVE = "data"
STATE_DIR_RELATIVE = Path("_local") / "customTypes-client"
TOOL_STATE_FILE = "state.json"
RECEIPT_RELATIVE = "_local/mod-receipts/customTypesClient.json"
RECEIPT_SCHEMA = 1
OVERLAY_FILE = "dogma-overlays.launcher.json"
ROOT_ENV_FILE = ".env"
TOOL_MODULE = "customtypes_client_tool"
INDEX_FILE = "resfileindex.txt"
MESSAGE_LIMIT = 4096
FEATURES_ENV = "EVEJS_LAUNCHER_HELPER_FEATURES"
PREPARATION_FEATURE = "client-preparation-v1"
LEGACY_VERSIONS: list[str] = []
LOG_PREFIX = "helper-"
LOG_KEEP = 10
CHANGE_LIST_LIMIT = 5
ACTIVE_TOOL_STATES = ("applied", "applying")
MARKER_MAX_M3 = 1000.0
FALLBACK_OVERLAY = {"markerCapacityM3": 1, "excludedGroupIds": [29]}

SDE_REFUSAL = "SDE not found"
CLOSE_CLIENT = "Close the EVE client before applying custom item data."
PLAY_WITHOUT = f"Disable '{DISPLAY_NAME}' in the launcher to play without custom items"
OLD_TOOL = (f"This Custom Types version cannot build the client data on Linux. Update Custom Types in the launcher, "
            f"then enable '{DISPLAY_NAME}' again.")
OFFLINE_CHECK_ATTRIBUTE = "native_check_mode"


def manual_tool(platform: str) -> str:
    """The command a player runs by hand in the client tool folder."""
    return "ApplyClientData.bat" if platform == "win32" else "bash apply-client-data.sh"


def manual_tool_name(platform: str) -> str:
    return manual_tool(platform).removeprefix("bash ")


def manual_tool_folder(platform: str) -> str:
    return "mods\\customTypes\\client" if platform == "win32" else "mods/customTypes/client"


def legacy_hint(platform: str) -> str:
    return (f"Run {manual_tool(platform)} status in {manual_tool_folder(platform)} and follow its advice, "
            f"then try again.")


class HelperFailure(Exception):
    """A refusal with a message for the player."""


class UnverifiedApply(HelperFailure):
    """The tool applied the data, but the check after it failed; the receipt stays recoverable."""


class ToolRun:
    def __init__(self, returncode: int, stdout: str, stderr: str) -> None:
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr


Run = Callable[[list[str]], Any]


def run_tool(argv: list[str]) -> ToolRun:
    """Runs the client tool with this Python; argv[0] is the tool path."""
    environment = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    result = subprocess.run([sys.executable, "-B", *argv], capture_output=True, text=True, encoding="utf-8",
                            errors="replace", env=environment, check=False)
    return ToolRun(result.returncode, result.stdout, result.stderr)


def read_json_object(path: Path) -> dict[str, Any] | None:
    """A JSON object file (BOM allowed); None when missing, unreadable or not an object."""
    try:
        document = json.loads(path.read_text("utf-8-sig"))
    except (OSError, ValueError):
        return None
    return document if isinstance(document, dict) else None


def locate_mod(evejs_root: Path, mod_id: str) -> Path | None:
    """The folder of the mod whose manifest has this id, below <evejs_root>/mods."""
    mods = Path(evejs_root) / "mods"
    if not mods.is_dir():
        return None
    for manifest in sorted(mods.glob(f"*/{MANIFEST_FILE}")):
        document = read_json_object(manifest)
        if document and str(document.get("id", "")).casefold() == mod_id.casefold():
            return manifest.parent
    return None


def locate_customtypes(evejs_root: Path) -> Path | None:
    folder = locate_mod(evejs_root, CUSTOMTYPES_ID)
    return folder if folder and (folder / TOOL_RELATIVE).is_file() else None


def _group_ids(value: Any) -> list[int] | None:
    parts = value if isinstance(value, list) else str(value).split(",") if isinstance(value, str) else None
    if parts is None:
        return None
    result: list[int] = []
    for part in parts:
        if isinstance(part, bool):
            return None
        try:
            number = float(part)
        except (TypeError, ValueError):
            return None
        if not math.isfinite(number) or not number.is_integer() or number <= 0:
            return None
        if int(number) not in result:
            result.append(int(number))
    return result


def _marker(value: Any) -> float | int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    if not math.isfinite(number) or number <= 0 or number > MARKER_MAX_M3:
        return None
    return int(number) if number.is_integer() else number


def _blank(value: Any) -> bool:
    return value is None or (isinstance(value, str) and value.strip() == "")


def overlay_defaults(customtypes_dir: Path | None, name: str = SMB_ID) -> dict[str, Any]:
    """markerCapacityM3 and excludedGroupIds of one section of the customTypes overlay file, per key a fallback."""
    defaults = dict(FALLBACK_OVERLAY)
    document = read_json_object(customtypes_dir / OVERLAY_DEFAULTS_RELATIVE) if customtypes_dir else None
    section = document.get(name) if document else None
    if not isinstance(section, dict):
        return defaults
    marker = _marker(section.get("markerCapacityM3"))
    if marker is not None:
        defaults["markerCapacityM3"] = marker
    groups = _group_ids(section.get("excludedGroupIds"))
    if groups is not None:
        defaults["excludedGroupIds"] = groups
    return defaults


def load_tool(customtypes_dir: Path) -> Any:
    """The customTypes client tool as a module; its SMB settings layers are the ones the server reads."""
    path = customtypes_dir / TOOL_RELATIVE
    spec = importlib.util.spec_from_file_location(TOOL_MODULE, path)
    if spec is None or spec.loader is None:
        raise HelperFailure(f"The client data tool cannot be loaded from {path}.")
    module = importlib.util.module_from_spec(spec)
    sys.modules[TOOL_MODULE] = module
    spec.loader.exec_module(module)
    return module


def smb_overlay(evejs_root: Path, defaults: dict[str, Any], tool: Any,
                environ: dict[str, str] | None = None) -> dict[str, Any]:
    """The SMB marker overlay for the client tool: on when smbForEveryShip is installed, turned on in the launcher
    and the settings the server reads turn it on (in-game panel override, the root .env when present in place of
    the server process environment, the mod's .env, settings.json); a configuration the server refuses counts as
    off. `environ` only locates the panel override. excludedGroupIds from the same layers, else the default; an
    empty list excludes no group. The marker size comes from the customTypes overlay file."""
    folder = locate_mod(evejs_root, SMB_ID)
    groups = defaults["excludedGroupIds"]
    enabled = False
    if folder is not None and tool.smb_installed(folder):
        layers = tool.smb_server_layers(folder, Path(evejs_root) / ROOT_ENV_FILE, {} if environ is None else environ)
        enabled = bool(tool.smb_server_state(layers)["enabled"])
        picked = tool.smb_server_setting(layers, "excludedGroupIds")
        if picked is not None and not _blank(picked[0]):
            parsed_groups = _group_ids(picked[0])
            groups = parsed_groups if parsed_groups is not None else groups
    return {"schema": 1, "smbForEveryShip": {"enabled": enabled, "markerCapacityM3": defaults["markerCapacityM3"],
                                             "excludedGroupIds": list(groups)}}


def fuel_bay_overlay(evejs_root: Path, defaults: dict[str, Any], tool: Any,
                     environ: dict[str, str] | None = None) -> dict[str, Any] | None:
    """The fuel bay marker section for the client tool, None when off: on when outlands is installed, turned on
    in the launcher and its settings (in-game panel override, settings.json) keep enabled, gateFuelEnabled and
    gateFuelBayEnabled on. Leaving the section out when off keeps the overlay file of a client without outlands
    as it was, so an update of this package alone needs no new apply."""
    folder = locate_mod(evejs_root, OUTLANDS_ID)
    if folder is None or not hasattr(tool, FUEL_BAY_AUTO_ATTRIBUTE):
        return None
    layers = tool.outlands_server_layers(folder, {} if environ is None else environ)
    enabled, _source = tool.fuel_bay_overlay_auto(folder, layers)
    if not enabled:
        return None
    return {"enabled": True, "markerCapacityM3": defaults["markerCapacityM3"],
            "excludedGroupIds": list(defaults["excludedGroupIds"])}


def client_key(path: str | Path) -> str:
    """The client folder above tq, as the tool records it."""
    candidate = Path(path).resolve()
    if (candidate / INDEX_FILE).is_file():
        candidate = candidate.parent
    return str(candidate).casefold()


def sha256_bytes(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def tool_reason(result: Any) -> str:
    lines = [line.strip() for line in f"{result.stderr or ''}\n{result.stdout or ''}".splitlines() if line.strip()]
    refused = [line for line in lines if line.startswith("REFUSED:")]
    line = (refused or lines or [f"the tool exited with code {result.returncode}"])[-1]
    return line.removeprefix("REFUSED:").strip()


def unsupported_message(status: dict[str, Any]) -> str:
    if status.get("build"):
        return (f"Your EVE client build {status['build']} is not supported yet. {PLAY_WITHOUT}, "
                f"or wait for a mod update.")
    return (f"The EVE client folder cannot be read ({status.get('problem') or 'unknown problem'}). Check the "
            f"client folder in the launcher. {PLAY_WITHOUT}.")


FOREIGN_INDEX = ("The EVE client files changed after the custom item data was applied (another tool or a client "
                 "repair), so the custom data cannot be checked or restored safely. Repair the client in the EVE "
                 "launcher and try again. " + PLAY_WITHOUT + ".")


def pack_names(pack_ids: list[Any]) -> str:
    names = [str(pack_id) for pack_id in pack_ids]
    shown = ", ".join(names[:CHANGE_LIST_LIMIT])
    hidden = len(names) - CHANGE_LIST_LIMIT
    return f"{shown} +{hidden} more" if hidden > 0 else shown


def change_summary(status: dict[str, Any], overlay_fresh: bool) -> str:
    """What made the applied client data out of date, in words for a player."""
    parts = []
    added = status.get("packsAdded") or []
    changed = status.get("packsChanged") or []
    removed = status.get("packsRemoved") or []
    if added:
        parts.append(f"{len(added)} new pack{'s' if len(added) != 1 else ''} ({pack_names(added)})")
    if changed:
        parts.append(f"{len(changed)} changed pack{'s' if len(changed) != 1 else ''} ({pack_names(changed)})")
    if removed:
        parts.append(f"{len(removed)} removed pack{'s' if len(removed) != 1 else ''} ({pack_names(removed)})")
    if not status.get("packsMatch") and not parts:
        parts.append("the custom item data changed")
    if not (status.get("overlayMatches") and overlay_fresh):
        parts.append("the ship bay markers changed")
    if not status.get("formatMatches", True):
        parts.append("the client data tool changed")
    if not parts:
        parts.append("the custom item data changed")
    return f"Changes since the last apply: {'; '.join(parts)}; the client data is applied again before the game starts."


def assess(status: dict[str, Any], overlay_fresh: bool) -> tuple[str, str]:
    """(ready | pending | failed, message) of the client data against the current packs and overlay."""
    if not status.get("profileKnown"):
        return "failed", unsupported_message(status)
    same_build = status.get("stateBuild") == status.get("build")
    if status.get("status") == "applying":
        return "pending", "An interrupted apply of the custom item data is repaired before the game starts."
    if status.get("applied") and same_build:
        if not status.get("indexMatches"):
            if status.get("indexOriginal"):
                return "pending", "The client was repaired; the custom item data is applied again before the game starts."
            return "failed", FOREIGN_INDEX
        if status.get("packsMatch") and status.get("overlayMatches") and overlay_fresh \
                and status.get("formatMatches", True):
            return "ready", "ready"
        return "pending", change_summary(status, overlay_fresh)
    return "pending", "The custom item data is not applied to this client yet."


def build_unknown(status: dict[str, Any]) -> bool:
    """The tool has data on the client, but the client build or the build of that data is unknown."""
    return status.get("status") in ACTIVE_TOOL_STATES and (not status.get("build") or not status.get("stateBuild"))


def build_unknown_message(status: dict[str, Any], platform: str) -> str:
    if not status.get("build"):
        return (f"The EVE client build cannot be read ({status.get('problem') or 'unknown problem'}), so the custom "
                f"item data on this client cannot be removed safely. Close the EVE client, check the client folder "
                f"in the launcher and try again.")
    return (f"The custom item data recorded in {status.get('stateDir')} names no client build, so it cannot be "
            f"removed safely. {legacy_hint(platform)}")


def receipt_state(status: dict[str, Any]) -> str:
    """The receipt state the tool's state proves."""
    if build_unknown(status):
        return "recoverable"
    same_build = status.get("stateBuild") == status.get("build")
    if status.get("applied") and same_build and status.get("indexMatches"):
        return "active"
    if status.get("status") == "applying" or (status.get("applied") and same_build):
        return "recoverable"
    return "restored"


class Context:
    def __init__(self, request: dict[str, Any], env: dict[str, str], run: Run, platform: str) -> None:
        self.request = request
        self.env = env
        self.run = run
        self.platform = platform
        mod = request.get("mod") if isinstance(request.get("mod"), dict) else {}
        runtime = request.get("runtime") if isinstance(request.get("runtime"), dict) else {}
        self.identity = str(mod.get("identity") or "")
        self.client_root = str(runtime.get("clientRoot") or "")
        if not self.client_root:
            raise HelperFailure("No EVE client folder is selected in the launcher.")
        self.client = Path(self.client_root)
        if not self.client.is_dir():
            raise HelperFailure(f"The EVE client folder {self.client_root} does not exist. Check the client folder "
                                f"in the launcher.")
        roots = [mod.get("root"), runtime.get("evejsRoot")]
        if mod.get("path"):
            roots.append(str(Path(mod["path"]).parent.parent))
        self.evejs_root: Path | None = None
        self.customtypes: Path | None = None
        for root in roots:
            if root and locate_customtypes(Path(root)):
                self.evejs_root, self.customtypes = Path(root), locate_customtypes(Path(root))
                break
        self.state_dir = self.client / STATE_DIR_RELATIVE
        self.overlay_path = self.state_dir / OVERLAY_FILE
        self.receipt_path = self.client / RECEIPT_RELATIVE
        self.log: Path | None = None
        self._tool_module: Any = None

    def require_tool(self) -> Path:
        if not self.customtypes:
            raise HelperFailure("The Custom Types mod was not found in the mods folder of EveJS. Install and enable "
                                "Custom Types in the launcher first.")
        return self.customtypes / TOOL_RELATIVE

    def tool_module(self) -> Any:
        if self._tool_module is None:
            self._tool_module = load_tool(self.require_tool().parent.parent)
        return self._tool_module

    def require_platform_tool(self) -> None:
        """Off Windows the tool must be able to check the data without the client's own loaders."""
        if self.platform != "win32" and not hasattr(self.tool_module(), OFFLINE_CHECK_ATTRIBUTE):
            raise HelperFailure(OLD_TOOL)

    def overlay_bytes(self) -> bytes:
        root, tool = self.evejs_root or Path(), self.tool_module()
        overlay = smb_overlay(root, overlay_defaults(self.customtypes), tool, self.env)
        fuel_bay = fuel_bay_overlay(root, overlay_defaults(self.customtypes, FUEL_BAY_SECTION), tool, self.env)
        if fuel_bay is not None:
            overlay[FUEL_BAY_SECTION] = fuel_bay
        return (json.dumps(overlay, indent=2) + "\n").encode("utf-8")

    def overlay_fresh(self) -> bool:
        try:
            return self.overlay_path.read_bytes() == self.overlay_bytes()
        except OSError:
            return False

    def write_overlay(self) -> None:
        if not self.overlay_fresh():
            write_atomic(self.overlay_path, self.overlay_bytes())

    def open_log(self) -> None:
        self.state_dir.mkdir(parents=True, exist_ok=True)
        old = sorted(self.state_dir.glob(f"{LOG_PREFIX}*.log"))
        for path in old[:max(0, len(old) - LOG_KEEP + 1)]:
            path.unlink(missing_ok=True)
        stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        self.log = self.state_dir / f"{LOG_PREFIX}{stamp}.log"

    def call(self, *args: str) -> Any:
        result = self.run([str(self.require_tool()), *args])
        if self.log:
            with self.log.open("a", encoding="utf-8") as handle:
                handle.write(f"> {' '.join(args)}\n{result.stdout or ''}{result.stderr or ''}"
                             f"exit {result.returncode}\n\n")
        return result

    def tool(self, *args: str) -> None:
        result = self.call(*args)
        if result.returncode != 0:
            reason = tool_reason(result)
            if "close the eve client" in reason.casefold():
                raise HelperFailure(CLOSE_CLIENT)
            if reason.startswith(SDE_REFUSAL):
                raise HelperFailure(f"The EVE static data of this client build is missing ({reason}). The Ship "
                                    f"Maintenance Bay and fuel bay markers need it: run the EveJS setup once, or "
                                    f"turn smbForEveryShip and the outlands fuel bay off.")
            details = f" Details: {self.log}" if self.log else ""
            raise HelperFailure(f"The client data tool refused: {reason}.{details}")

    def status(self, state_dir: Path | None = None) -> dict[str, Any]:
        result = self.call("status", "--json", "--client", self.client_root, "--state-dir",
                           str(state_dir or self.state_dir), "--dogma-overlays", str(self.overlay_path))
        lines = [line for line in (result.stdout or "").splitlines() if line.strip()]
        if result.returncode != 0 or not lines:
            raise HelperFailure(f"The state of the custom item data cannot be read: {tool_reason(result)}")
        try:
            status = json.loads(lines[-1])
        except ValueError as error:
            raise HelperFailure(f"The client data tool gave an unreadable status ({error}).") from error
        if not isinstance(status, dict):
            raise HelperFailure("The client data tool gave an unreadable status.")
        return status

    def receipt(self) -> dict[str, Any] | None:
        return read_json_object(self.receipt_path)

    def receipt_bound(self, state: str) -> bool:
        receipt = self.receipt()
        return bool(receipt) and receipt.get("schemaVersion") == RECEIPT_SCHEMA and receipt.get("state") == state \
            and receipt.get("modIdentity") == self.identity and receipt.get("clientRoot") == self.client_root

    def packs_sha(self) -> str | None:
        if not self.customtypes:
            return None
        digest = hashlib.sha256()
        for path in sorted((self.customtypes / PACKS_RELATIVE).glob("*.json")):
            digest.update(f"{path.name}:{sha256_bytes(path.read_bytes())}\n".encode("utf-8"))
        return digest.hexdigest()

    def pack_count(self) -> int:
        return len(list((self.customtypes / PACKS_RELATIVE).glob("*.json"))) if self.customtypes else 0

    def write_receipt(self, state: str, build: Any = None) -> dict[str, Any]:
        receipt = {"schemaVersion": RECEIPT_SCHEMA, "modIdentity": self.identity, "clientRoot": self.client_root,
                   "state": state, "build": build, "packsSha": self.packs_sha(),
                   "overlaySha": sha256_bytes(self.overlay_bytes()) if self.customtypes else None}
        write_atomic(self.receipt_path, (json.dumps(receipt, indent=2) + "\n").encode("utf-8"))
        return receipt_reference(state)

    def settle(self) -> None:
        """After a refusal: the receipt states what the tool's state proves."""
        try:
            status = self.status()
        except HelperFailure:
            return
        self.write_receipt(receipt_state(status), status.get("build"))

    def preparation_enabled(self) -> bool:
        features = [part.strip() for part in str(self.env.get(FEATURES_ENV, "")).split(",")]
        return PREPARATION_FEATURE in features


def write_atomic(path: Path, payload: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_bytes(payload)
    os.replace(temporary, path)


def receipt_reference(state: str) -> dict[str, Any]:
    return {"base": "client", "path": RECEIPT_RELATIVE, "state": state, "schemaVersion": RECEIPT_SCHEMA}


def reply(request_id: str, state: str, message: str, receipt: dict[str, Any] | None = None,
          preparation: bool = False) -> dict[str, Any]:
    result: dict[str, Any] = {
        "protocol": PROTOCOL, "requestId": request_id, "success": state != "failed", "state": state,
        "message": " ".join(message.split())[:MESSAGE_LIMIT], "restartRequired": [], "contributions": [],
        "environment": {}, "arguments": [],
    }
    if receipt:
        result["receipt"] = receipt
    if preparation:
        result["clientPreparation"] = {"mode": "verify-install", "legacyVersions": list(LEGACY_VERSIONS)}
    return result


def applied_message(context: Context, status: dict[str, Any]) -> str:
    code = f"code {status['packsCode']}, " if status.get("packsCode") else ""
    return (f"Client data for Custom Types is applied ({context.pack_count()} packs, {code}client build "
            f"{status.get('build')}).")


def action_verify(context: Context, request_id: str) -> dict[str, Any]:
    context.require_tool()
    context.require_platform_tool()
    status = context.status()
    state, message = assess(status, context.overlay_fresh())
    if state == "ready":
        if not context.receipt_bound("active"):
            return reply(request_id, "pending", "The launcher record of the custom item data is missing; it is "
                                                "written again before the game starts.")
        return reply(request_id, "ready", applied_message(context, status), receipt_reference("active"))
    return reply(request_id, state, message)


def migrate_legacy(context: Context, build: Any) -> None:
    """Removes data applied earlier by the command-line tool with its default state folder, for this client."""
    if not context.evejs_root or not build:
        return
    legacy_dir = context.evejs_root / STATE_DIR_RELATIVE
    if client_key(legacy_dir) == client_key(context.state_dir):
        return
    state = read_json_object(legacy_dir / TOOL_STATE_FILE)
    if not state or state.get("status") not in ACTIVE_TOOL_STATES or not state.get("client"):
        return
    if client_key(state["client"]) != client_key(context.client):
        return
    platform = context.platform
    name, hint = manual_tool_name(platform), legacy_hint(platform)
    legacy = context.status(legacy_dir)
    if not legacy.get("stateBuild"):
        raise HelperFailure(f"The data applied earlier with {name} does not record the client build it "
                            f"was made for, so it is not removed automatically. {hint}")
    if legacy["stateBuild"] != build:
        return
    applied = legacy.get("status") == "applied"
    if applied and not legacy.get("indexMatches") and not legacy.get("indexOriginal"):
        raise HelperFailure(f"Custom item data applied earlier with {name} cannot be removed safely: the "
                            f"client files changed after it was applied. Repair the client in the EVE launcher, or run "
                            f"{manual_tool(platform)} rollback --force in {manual_tool_folder(platform)}, then try "
                            f"again.")
    context.write_receipt("recoverable", build)
    force = [] if applied and legacy.get("indexMatches") else ["--force"]
    result = context.call("rollback", *force, "--state-dir", str(legacy_dir))
    if result.returncode != 0:
        raise HelperFailure(f"Custom item data applied earlier with {name} could not be removed first "
                            f"({tool_reason(result)}). {hint} Details: {context.log}")


def action_install(context: Context, request_id: str) -> dict[str, Any]:
    context.require_tool()
    context.require_platform_tool()
    context.open_log()
    context.write_overlay()
    status = context.status()
    if not status.get("profileKnown"):
        return reply(request_id, "failed", unsupported_message(status))
    try:
        migrate_legacy(context, status.get("build"))
        status = context.status()
        same_build = status.get("stateBuild") == status.get("build")
        context.write_receipt("recoverable", status.get("build"))
        if status.get("status") == "applying" and same_build:
            context.tool("rollback", "--force", "--state-dir", str(context.state_dir))
        elif status.get("applied") and same_build and not status.get("indexMatches"):
            if not status.get("indexOriginal"):
                raise HelperFailure(FOREIGN_INDEX)
            context.tool("rollback", "--force", "--state-dir", str(context.state_dir))
        context.tool("apply", "--client", context.client_root, "--state-dir", str(context.state_dir),
                     "--dogma-overlays", str(context.overlay_path))
        status = context.status()
        state, message = assess(status, context.overlay_fresh())
        if state != "ready":
            context.write_receipt("recoverable", status.get("build"))
            raise UnverifiedApply(f"The custom item data was applied but does not check out: {message} "
                                  f"Details: {context.log}")
    except HelperFailure as error:
        if not isinstance(error, UnverifiedApply):
            context.settle()
        raise
    receipt = context.write_receipt("active", status.get("build"))
    return reply(request_id, "ready", applied_message(context, status), receipt, context.preparation_enabled())


def restore(context: Context, status: dict[str, Any]) -> None:
    """Rolls the applied data back when the tool's state says it is on this client."""
    if build_unknown(status):
        context.write_receipt("recoverable", status.get("build"))
        raise HelperFailure(build_unknown_message(status, context.platform))
    same_build = status.get("stateBuild") == status.get("build")
    if status.get("status") == "applying" and same_build:
        context.write_receipt("recoverable", status.get("build"))
        context.tool("rollback", "--force", "--state-dir", str(context.state_dir))
    elif status.get("applied") and same_build:
        if not status.get("indexMatches") and not status.get("indexOriginal"):
            raise HelperFailure(FOREIGN_INDEX)
        context.write_receipt("recoverable", status.get("build"))
        force = [] if status.get("indexMatches") else ["--force"]
        context.tool("rollback", *force, "--state-dir", str(context.state_dir))


def receipt_restorable_without_tool(context: Context) -> bool:
    receipt = context.receipt()
    return receipt is None or receipt.get("state") == "restored"


def action_disable(context: Context, request_id: str) -> dict[str, Any]:
    if not context.customtypes and receipt_restorable_without_tool(context):
        return reply(request_id, "ready", "No custom item data is applied to this client.",
                     context.write_receipt("restored"))
    context.require_tool()
    context.open_log()
    status = context.status()
    try:
        restore(context, status)
    except HelperFailure:
        context.settle()
        raise
    try:
        migrate_legacy(context, status.get("build"))
    except HelperFailure as error:
        context.settle()
        raise HelperFailure(f"This package's custom item data is off, but the EVE client still has custom item data "
                            f"applied earlier with {manual_tool_name(context.platform)}, which the package does not "
                            f"remove by itself. {error}") from error
    return reply(request_id, "ready", "The custom item data was removed from the EVE client.",
                 context.write_receipt("restored", status.get("build")))


def action_recover(context: Context, request_id: str) -> dict[str, Any]:
    if not context.customtypes and receipt_restorable_without_tool(context):
        return reply(request_id, "ready", "No custom item data is applied to this client.",
                     context.write_receipt("restored"))
    context.require_tool()
    context.open_log()
    status = context.status()
    if receipt_state(status) == "active":
        return reply(request_id, "ready", applied_message(context, status),
                     context.write_receipt("active", status.get("build")))
    try:
        restore(context, status)
    except HelperFailure:
        context.settle()
        raise
    return reply(request_id, "ready", "The interrupted change was undone; the EVE client has no custom item data.",
                 context.write_receipt("restored", status.get("build")))


ACTIONS = {
    "install": action_install,
    "verify": action_verify,
    "prepare_profile": action_verify,
    "prepare_disable": action_disable,
    "prepare_remove": action_disable,
    "recover": action_recover,
}


def handle(request: dict[str, Any], env: dict[str, str], run: Run = run_tool,
           platform: str = sys.platform) -> dict[str, Any]:
    """The protocol reply of one launcher request; every refusal and error becomes a failed reply."""
    request_id = str(request.get("requestId") or "invalid-request") if isinstance(request, dict) else "invalid-request"
    try:
        if not isinstance(request, dict) or request.get("protocol") != PROTOCOL:
            raise HelperFailure("Unsupported request protocol.")
        action = ACTIONS.get(str(request.get("action")))
        if action is None:
            raise HelperFailure(f"Unsupported helper action {request.get('action')!r}.")
        return action(Context(request, env, run, platform), request_id)
    except HelperFailure as error:
        return reply(request_id, "failed", str(error))
    except Exception as error:  # noqa: BLE001 - the launcher needs a reply for every error
        return reply(request_id, "failed", f"The {DISPLAY_NAME} helper stopped: {type(error).__name__}: {error}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=f"{DISPLAY_NAME} launcher helper")
    parser.add_argument("--request", type=Path, required=True)
    parser.add_argument("--result", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        request = json.loads(args.request.read_text("utf-8-sig"))
    except (OSError, ValueError) as error:
        result = reply("invalid-request", "failed", f"The launcher request cannot be read: {error}")
    else:
        result = handle(request, dict(os.environ))
    args.result.write_text(json.dumps(result), "utf-8")
    return 0 if result["success"] else 1


if __name__ == "__main__":
    sys.exit(main())
