# SPDX-License-Identifier: AGPL-3.0-only
"""customTypes client data tool: the client half of mods/customTypes/data/*.json packs.

The server half is the customTypes loader mod (in memory, no files). The client needs, per pack:

1. the item type rows (``types`` and ``typedogma`` .fsdbinary, localization pickles for the name),
   cloned from a source type by the encoder in ``fsd/`` and read back by the client's own generated
   loader; the client build must have a profile in ``profiles/`` (``profile`` derives one);
2. the blueprint activity rows, added to a COPY of ``res:/staticdata/blueprints.static`` (SQLite:
   ``cache(key, value JSON, time)`` + ``indexes('productTypeID.<id>' -> '<blueprintTypeID>')``),
   each row a clone of the Vexor Blueprint (971) row with the pack's activities;
3. new ``resfileindex.txt`` / ``resfileindex_prefetch.txt`` entries pointing at the new
   content-addressed ResFiles payloads (new hash and size).

Nothing is overwritten in ResFiles (payloads are new content-addressed files). The index files are
backed up first; ``rollback`` restores them and deletes the payloads this tool created.

Commands (the operator runs them, the client and the launcher closed):
    plan      build everything into a staging folder, write nothing to the client
    apply     plan + write the payloads and the index files (backup first); while an apply is
              active: no-op for the same pack files, otherwise rollback first, then a fresh apply

All data/*.json packs are applied together by default (one plan, one backup, one rollback);
--pack (repeatable) selects packs.
    rollback  restore the backed-up index files, delete the created payloads
    status    show the recorded state and whether the client index still matches it; with --json one JSON
              object on stdout (no compilation, nothing written)
    profile   derive the item-table profile of the client's build (layout check, content hash, encoder
              proof read back by the client loader from a temporary folder); writes only to profiles/

Needs Python 3.11+ with Pillow and a Python 2.7 runtime for the client loaders: ApplyClientData.bat.
"""

from __future__ import annotations

import argparse
import copy
import datetime
import hashlib
import json
import io
import math
import os
import re
import shutil
import sqlite3
import struct
import subprocess
import sys
import time
import zlib
from pathlib import Path, PureWindowsPath
from typing import Any, Callable

CLIENT_TOOL_DIR = Path(__file__).resolve().parent
if str(CLIENT_TOOL_DIR) not in sys.path:
    sys.path.insert(0, str(CLIENT_TOOL_DIR))

from fsd.cfsd import (  # noqa: E402
    CfsdEncodingError,
    Mutator,
    _finish,
    _shadow_existing_bucket,
    _split,
    append_vector,
    body_contains_root_key,
    clone_record_in_body,
    contains_root_key,
    integer_root_keys,
)
from fsd.items import (  # noqa: E402
    ICONIDS_STRIDE,
    REQUIRED_SKILLS_STRIDE,
    TYPE_MATERIALS_STRIDE,
    TYPEDOGMA_EFFECT_FORMAT,
    TYPEDOGMA_EFFECT_SIZE,
    TYPEDOGMA_STRIDE,
    TYPES_STRIDE,
    ItemCloneRequest,
    ItemCompileResult,
    _append_dogma_effects,
    _patch_dogma,
    _patch_icon_file,
    _patch_types,
)
from fsd.localization import (  # noqa: E402
    LocalizedItem,
    localization_records,
    patch_language_payload,
    translation_key,
    used_message_ids,
)
from fsd.native_loader import NativeLoaderHost  # noqa: E402
from fsd.profile import ClientProfile, ProfileError, derive_profile, discover, require_supported, write_profile  # noqa: E402
from fsd.resource_index import INDEX_FILES, ResourceIndex, ResourceRecord, md5_bytes, sha256_file  # noqa: E402

MOD_DIR = CLIENT_TOOL_DIR.parent
REPO_ROOT = MOD_DIR.parent.parent
DATA_DIR = MOD_DIR / "data"
PROFILES_DIR = CLIENT_TOOL_DIR / "profiles"
DEFAULT_STATE_DIR = REPO_ROOT / "_local" / "customTypes-client"
SDE_ROOT = REPO_ROOT / "_local" / "sde"
PYTHON27_ENV = "EVEJS_CLIENT_PYTHON27"
DEFAULT_PYTHON27 = REPO_ROOT / "tools" / ".elysian-suite" / "runtime" / "python27" / "python.exe"
TYPE_RANGE = range(340_000, 350_000)
MESSAGE_RANGE = range(2_000_000, 3_000_000)
BLUEPRINTS_LOGICAL = "res:/staticdata/blueprints.static"
TEMPLATE_BLUEPRINT_TYPE_ID = 971
CLIENT_PROCESS = "exefile.exe"
STATE_FILE = "state.json"
ACTIVE_STATUSES = ("applied", "applying")
CLIENT_DATA_FORMAT = 1
CODE_PREFIX = "ct-"
CODE_LENGTH = 8
FINGERPRINT_HEADER = "customTypes-client-data\nformat:{format}\n"
LAUNCHER_STATE_RELATIVE = Path("_local") / "customTypes-client"
LAUNCHER_PACKAGE_NAME = "Custom Types client data"
VERDICT_EXIT = {"upToDate": 0, "stale": 3, "notApplied": 3, "otherBuild": 3,
                "managedByLauncher": 4, "unknownBuild": 5, "interrupted": 5, "indexChanged": 5, "packsUnreadable": 5}
VERDICT_LIST_LIMIT = 5
CLIENT_ACTIVITY_FIELDS = ("skills", "materials", "products", "time")
CLIENT_ITEM_FIELDS = {
    "skills": ("typeID", "level"),
    "materials": ("typeID", "quantity"),
    "products": ("typeID", "probability", "quantity"),
}
DOGMA_OVERLAYS_FILE = CLIENT_TOOL_DIR / "dogma-overlays.json"
ROOT_ENV_FILE = REPO_ROOT / ".env"
SMB_OVERLAY_ID = "overlay:smbForEveryShip"
SMB_OVERLAY_FORMAT = "marker"
ATTRIBUTE_HAS_SMB = 907
ATTRIBUTE_SMB_CAPACITY = 908
CATEGORY_SHIP = 6
TYPEDOGMA_ATTRIBUTE_SIZE = 16
SMB_VOLUME_RATIO_MIN = 0.001
SMB_VOLUME_RATIO_MAX = 10.0
SMB_RATIO_SCALE = 1000
SMB_DEFAULT_MARKER_M3 = 1.0
SMB_MAX_MARKER_M3 = 1000.0
SMB_IGNORED_OVERLAY_KEYS = ("volumeRatio", "ratioPermille", "maxCapacityM3")
SMB_ENV_ENABLED = "EVEJS_SMB_ENABLED"
SMB_ENV_ENABLED_LEGACY = "EVEJS_SOLO_SMB_FOR_EVERY_SHIP"
SMB_FIELD_KEYS = {
    "enabled": (SMB_ENV_ENABLED, SMB_ENV_ENABLED_LEGACY),
    "excludedGroupIds": ("EVEJS_SMB_EXCLUDED_GROUP_IDS", "EVEJS_SOLO_SMB_EXCLUDED_GROUP_IDS"),
    "maxCapacityM3": ("EVEJS_SMB_MAX_CAPACITY_M3", "EVEJS_SOLO_SMB_MAX_CAPACITY_M3"),
    "fittingService": ("EVEJS_SMB_FITTING_SERVICE", "EVEJS_SOLO_SMB_FITTING_SERVICE"),
    "verbose": ("EVEJS_SMB_VERBOSE", None),
    "rigRatios": ("EVEJS_SMB_RIG_RATIOS", None),
}
SMB_SETTING_KINDS = {
    "enabled": "boolean",
    "excludedGroupIds": "idList",
    "maxCapacityM3": "number",
    "fittingService": "boolean",
    "verbose": "boolean",
    "rigRatios": "string",
}
SMB_REMOVED_SETTINGS = ("mode", "volumeRatio")
SMB_MOD_DIR = MOD_DIR.parent / "smbForEveryShip"
SMB_LOADER_FILE = "loader.js"
SMB_DEFAULT_ENABLED = True
SMB_TRUE_WORDS = ("1", "true", "yes", "on", "enabled")
SMB_FALSE_WORDS = ("0", "false", "no", "off", "disabled")
DATA_ROOT_ENV = "EVEJS_DATA_ROOT"
OVERRIDE_FILE_NAME = "settings.override.json"
OVERRIDE_IGNORE_ENV = "EVEJS_MOD_SETTINGS_OVERRIDES_IGNORE"
OVERRIDE_SCHEMA_VERSION = 1
SMB_RATIO_TEXT = re.compile(r"\s*\+?(\d+(\.\d*)?|\.\d+)\s*")
SMB_NATIVE_PROBES = 40
FUEL_BAY_OVERLAY_ID = "overlay:outlandsFuelBay"
FUEL_BAY_OVERLAY_FORMAT = "marker"
ATTRIBUTE_FUEL_BAY_CAPACITY = 1549
OUTLANDS_MOD_DIR = MOD_DIR.parent / "outlands"
OUTLANDS_LOADER_FILE = "loader.js"
OUTLANDS_FUEL_BAY_KEYS = ("enabled", "gateFuelEnabled", "gateFuelBayEnabled")
OUTLANDS_TRUE_WORDS = ("1", "true", "on", "yes")
OUTLANDS_FALSE_WORDS = ("0", "false", "off", "no")
CHECK_MODES = ("auto", "native", "offline")
OFFLINE_CHECK_TEXT = "offline: the client loaders run on Windows only; pure-Python checks done"
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
PNG_COLOUR_MODES = {0: "L", 2: "RGB", 3: "P", 4: "LA"}
PNG_RGBA_COLOUR = 6
PNG_RGBA_DEPTHS = (8, 16)
PNG_IHDR_LENGTH = 13

PACK_KEYS = frozenset({"packID", "version", "types", "blueprints", "icons", "source", "description"})
TYPE_KEYS = frozenset({"typeID", "sourceTypeID", "overrides", "dogma"})
OVERRIDE_KEYS = frozenset({"name", "groupID", "iconID", "basePrice", "published", "marketGroupID", "description",
                           "mass", "volume", "capacity", "radius", "translations"})
TRANSLATION_KEYS = frozenset({"name", "description"})
TRANSLATION_LIMITS = {"name": 100, "description": 3000}
TRANSLATION_LANGUAGE = re.compile(r"[a-z]{2}(?:[-_][a-z0-9]{2,8})?", re.IGNORECASE)
DOGMA_KEYS = frozenset({"attributes", "effects"})
BLUEPRINT_KEYS = frozenset({"blueprintTypeID", "productTypeID", "maxProductionLimit", "activities", "shop"})
ICON_KEYS = frozenset({"iconID", "templateIconID", "file", "sha256"})
NUMERIC_FIELD_OVERRIDES = ("mass", "volume", "capacity", "radius")
NATIVE_FIELD_CHECKS = ("groupID", "basePrice", "mass", "volume", "capacity", "radius")
ICON_RANGE_CUSTOM = range(950_000, 960_000)
ICON_LOGICAL = "res:/ui/texture/icons/customtypes/{icon_id}.png"
ICONS_DIR = CLIENT_TOOL_DIR / "icons"
ICON_SIZE = (64, 64)
SHA256_HEX = re.compile(r"[0-9a-f]{64}")
ATTRIBUTE_KEY = re.compile(r"[0-9]+")


class ToolError(RuntimeError):
    """A refusal with a message for the operator; nothing was written when raised before `apply` writes."""


def _require_keys(where: str, value: Any, allowed: frozenset[str]) -> dict[str, Any]:
    """value must be an object with only the allowed keys; an unknown key is refused by name."""
    if not isinstance(value, dict):
        raise ToolError(f"{where} must be an object")
    unknown = sorted(set(value) - allowed)
    if unknown:
        raise ToolError(f"{where}: unknown key {', '.join(unknown)} (allowed: {', '.join(sorted(allowed))})")
    return value


def _is_number(value: Any) -> bool:
    return not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value)


def _check_type_entry(path: Path, entry: Any) -> int:
    _require_keys(f"{path}: type {entry.get('typeID') if isinstance(entry, dict) else entry!r}", entry, TYPE_KEYS)
    type_id = entry.get("typeID")
    if not isinstance(type_id, int) or type_id not in TYPE_RANGE:
        raise ToolError(f"type {type_id!r} outside {TYPE_RANGE.start}-{TYPE_RANGE.stop - 1}")
    if not isinstance(entry.get("sourceTypeID"), int):
        raise ToolError(f"type {type_id}: sourceTypeID missing")
    overrides = _require_keys(f"{path}: type {type_id} overrides", entry.get("overrides", {}), OVERRIDE_KEYS)
    for key in NUMERIC_FIELD_OVERRIDES:
        if key in overrides and not (_is_number(overrides[key]) and overrides[key] > 0):
            raise ToolError(f"type {type_id}: overrides.{key} must be a finite number > 0")
    translations = overrides.get("translations", {})
    if not isinstance(translations, dict):
        raise ToolError(f"type {type_id}: overrides.translations must be an object")
    for language, text in translations.items():
        if not TRANSLATION_LANGUAGE.fullmatch(language):
            raise ToolError(f"type {type_id}: overrides.translations {language!r} is not a client language code")
        text = _require_keys(f"{path}: type {type_id} overrides.translations.{language}", text, TRANSLATION_KEYS)
        for key, limit in TRANSLATION_LIMITS.items():
            if key not in text:
                continue
            value = text[key]
            if not isinstance(value, str) or not value.strip() or len(value) > limit:
                raise ToolError(f"type {type_id}: overrides.translations.{language}.{key} must be a non-empty string "
                                f"of at most {limit} characters")
    if "dogma" in entry:
        dogma = _require_keys(f"{path}: type {type_id} dogma", entry["dogma"], DOGMA_KEYS)
        attributes = dogma.get("attributes", {})
        if not isinstance(attributes, dict):
            raise ToolError(f"type {type_id}: dogma.attributes must be an object")
        for key, value in attributes.items():
            if not ATTRIBUTE_KEY.fullmatch(key) or not _is_number(value):
                raise ToolError(f"type {type_id}: dogma.attributes {key!r} must be an attributeID (digits) "
                                f"with a finite number")
        effects = dogma.get("effects", [])
        if not isinstance(effects, list):
            raise ToolError(f"type {type_id}: dogma.effects must be a list")
        for effect_id in effects:
            if isinstance(effect_id, bool) or not isinstance(effect_id, int) or effect_id <= 0:
                raise ToolError(f"type {type_id}: dogma.effects {effect_id!r} must be an effectID (positive integer)")
        if len(set(effects)) != len(effects):
            raise ToolError(f"type {type_id}: dogma.effects lists an effect twice")
    return type_id


def _check_icons(path: Path, pack: dict[str, Any]) -> None:
    """icons[]: own range, unique, a sha256 and a file; every icon used by a type of this pack and every
    custom-range iconID of a type declared here."""
    icons = pack.get("icons", [])
    if not isinstance(icons, list):
        raise ToolError(f"{path}: icons must be a list")
    declared: set[int] = set()
    for icon in icons:
        _require_keys(f"{path}: icon {icon.get('iconID') if isinstance(icon, dict) else icon!r}", icon, ICON_KEYS)
        icon_id = icon.get("iconID")
        if isinstance(icon_id, bool) or not isinstance(icon_id, int) or icon_id not in ICON_RANGE_CUSTOM:
            raise ToolError(f"icon {icon_id!r} outside {ICON_RANGE_CUSTOM.start}-{ICON_RANGE_CUSTOM.stop - 1}")
        if icon_id in declared:
            raise ToolError(f"icon {icon_id} declared twice in {path}")
        template = icon.get("templateIconID")
        if isinstance(template, bool) or not isinstance(template, int) or template <= 0:
            raise ToolError(f"icon {icon_id}: templateIconID must be an existing client iconID")
        if not isinstance(icon.get("file"), str) or not icon["file"]:
            raise ToolError(f"icon {icon_id}: file missing")
        if not isinstance(icon.get("sha256"), str) or not SHA256_HEX.fullmatch(icon["sha256"]):
            raise ToolError(f"icon {icon_id}: sha256 must be 64 lowercase hex digits")
        declared.add(icon_id)
    used = {entry.get("overrides", {}).get("iconID") for entry in pack["types"]}
    unused = sorted(declared - used)
    if unused:
        raise ToolError(f"{path}: icons {', '.join(map(str, unused))} are used by no type")
    undeclared = sorted(value for value in used
                        if isinstance(value, int) and value in ICON_RANGE_CUSTOM and value not in declared)
    if undeclared:
        raise ToolError(f"{path}: iconID {', '.join(map(str, undeclared))} has no entry in icons")


def load_pack(path: Path) -> dict[str, Any]:
    pack = json.loads(path.read_text("utf-8"))
    if not isinstance(pack, dict) or not isinstance(pack.get("packID"), str):
        raise ToolError(f"{path}: not a customTypes pack (packID missing)")
    _require_keys(f"{path}", pack, PACK_KEYS)
    types = pack.get("types")
    if not isinstance(types, list) or not types:
        raise ToolError(f"{path}: no types")
    type_ids = {_check_type_entry(path, entry) for entry in types}
    for blueprint in pack.get("blueprints", []):
        _require_keys(f"{path}: blueprint {blueprint.get('blueprintTypeID') if isinstance(blueprint, dict) else blueprint!r}",
                      blueprint, BLUEPRINT_KEYS)
        if blueprint.get("blueprintTypeID") not in type_ids:
            raise ToolError(f"blueprint {blueprint.get('blueprintTypeID')!r} is not a type of this pack")
    _check_icons(path, pack)
    return pack


def load_icon(entry: dict[str, Any], base: Path = CLIENT_TOOL_DIR) -> bytes:
    """The PNG of an icons[] entry: inside base, sha256 as declared, 64x64 RGBA (Item Forge validate_icon)."""
    icon_id = entry["iconID"]
    root = base.resolve()
    path = (root / entry["file"]).resolve()
    if not path.is_relative_to(root):
        raise ToolError(f"icon {icon_id}: {entry['file']} is outside {root}")
    if not path.is_file():
        raise ToolError(f"icon {icon_id}: {path} not found")
    payload = path.read_bytes()
    digest = hashlib.sha256(payload).hexdigest()
    if digest != entry["sha256"]:
        raise ToolError(f"icon {icon_id}: sha256 of {path} is {digest}, the pack says {entry['sha256']}")
    try:
        from PIL import Image
    except ImportError:
        if not payload.startswith(PNG_SIGNATURE):
            _check_icon_facts(icon_id, path, None, (0, 0), "")
        facts = png_problem(payload)
        if isinstance(facts, str):
            raise ToolError(f"icon {icon_id}: {path} is not a valid PNG ({facts})")
        _check_icon_facts(icon_id, path, "PNG", facts[1], facts[0])
        return payload

    try:
        with Image.open(io.BytesIO(payload)) as image:
            _check_icon_facts(icon_id, path, image.format, image.size, image.mode)
            image.verify()
    except ToolError:
        raise
    except Exception as error:
        raise ToolError(f"icon {icon_id}: {path} is not a valid PNG ({error})") from error
    return payload


def _check_icon_facts(icon_id: int, path: Path, image_format: str | None, size: tuple[int, int], mode: str) -> None:
    if image_format != "PNG":
        raise ToolError(f"icon {icon_id}: {path} is not a PNG")
    if size != ICON_SIZE:
        raise ToolError(f"icon {icon_id}: must be 64x64, got {size[0]}x{size[1]}")
    if mode != "RGBA":
        raise ToolError(f"icon {icon_id}: must be RGBA (with alpha), got {mode}")


def png_problem(payload: bytes) -> tuple[str, tuple[int, int]] | str:
    """Stdlib PNG facts for load_icon when Pillow is missing: (mode, size) or a problem text."""
    if not payload.startswith(PNG_SIGNATURE):
        return "no PNG signature"
    offset = len(PNG_SIGNATURE)
    header: tuple[int, int, int, int] | None = None
    while True:
        if offset + 8 > len(payload):
            return "missing IEND chunk"
        length, kind = struct.unpack_from(">I4s", payload, offset)
        name = kind.decode("ascii", "replace")
        data_end = offset + 8 + length
        if data_end + 4 > len(payload):
            return f"chunk {name} runs past the end of the file"
        data = payload[offset + 8:data_end]
        if zlib.crc32(kind + data) & 0xFFFFFFFF != struct.unpack_from(">I", payload, data_end)[0]:
            return f"CRC mismatch in chunk {name}"
        if header is None:
            if kind != b"IHDR" or length != PNG_IHDR_LENGTH:
                return "the first chunk is not a 13-byte IHDR"
            width, height, depth, colour = struct.unpack_from(">IIBB", data)
            header = (width, height, depth, colour)
        if kind == b"IEND":
            break
        offset = data_end + 4
    width, height, depth, colour = header
    if colour == PNG_RGBA_COLOUR:
        if depth not in PNG_RGBA_DEPTHS:
            return f"bit depth {depth} with colour type {colour}"
        return "RGBA", (width, height)
    return PNG_COLOUR_MODES.get(colour, f"colour type {colour}"), (width, height)


def default_pack_paths(data_dir: Path = DATA_DIR) -> list[Path]:
    """Every data/*.json pack, in the server's load order (lib/pack.js loadPackFiles: name order)."""
    paths = sorted((path for path in data_dir.iterdir() if path.is_file() and path.name.lower().endswith(".json")),
                   key=lambda path: path.name)
    if not paths:
        raise ToolError(f"no packs in {data_dir}")
    return paths


def load_packs(paths: list[Path], icon_base: Path = CLIENT_TOOL_DIR) -> dict[str, Any]:
    """All packs as one client change (one plan, one apply, one backup, one rollback).

    Refuses the whole set when two packs declare the same typeID, blueprint or product, or the same
    packID: the server would refuse the later pack, and the client must carry exactly what the
    server accepts. Same for an iconID; every icon PNG is read and checked here (load_icon)."""
    packs: list[dict[str, Any]] = []
    seen_packs: set[str] = set()
    seen_types: dict[int, str] = {}
    seen_products: dict[int, str] = {}
    seen_icons: dict[int, str] = {}
    icons: list[dict[str, Any]] = []
    for path in paths:
        pack = load_pack(path)
        pack_id = pack["packID"]
        if pack_id in seen_packs:
            raise ToolError(f"{path}: packID {pack_id} used by two pack files")
        seen_packs.add(pack_id)
        for entry in pack["types"]:
            type_id = entry["typeID"]
            if type_id in seen_types:
                raise ToolError(f"type {type_id} declared by packs {seen_types[type_id]} and {pack_id}")
            seen_types[type_id] = pack_id
        for blueprint in pack.get("blueprints", []):
            product = blueprint.get("productTypeID")
            if product in seen_products:
                raise ToolError(f"product {product} has blueprints in packs {seen_products[product]} and {pack_id}")
            seen_products[product] = pack_id
        for icon in pack.get("icons", []):
            icon_id = icon["iconID"]
            if icon_id in seen_icons:
                raise ToolError(f"icon {icon_id} declared by packs {seen_icons[icon_id]} and {pack_id}")
            seen_icons[icon_id] = pack_id
            icons.append({**icon, "packID": pack_id, "payload": load_icon(icon, icon_base)})
        packs.append({"path": path, "pack": pack, "sha256": hashlib.sha256(path.read_bytes()).hexdigest()})
    if not packs:
        raise ToolError("no packs")
    return {
        "packIDs": [entry["pack"]["packID"] for entry in packs],
        "packs": [{"packID": entry["pack"]["packID"], "file": str(entry["path"]), "sha256": entry["sha256"]}
                  for entry in packs],
        "types": [(entry["pack"]["packID"], item) for entry in packs for item in entry["pack"]["types"]],
        "blueprints": [item for entry in packs for item in entry["pack"].get("blueprints", [])],
        "icons": icons,
    }


def state_packs(state: dict[str, Any]) -> list[dict[str, Any]]:
    """Packs of a state file; a state written by the single-pack version has packID/packFile/packSha256."""
    if isinstance(state.get("packs"), list):
        return state["packs"]
    if state.get("packID"):
        return [{"packID": state["packID"], "file": state.get("packFile"), "sha256": state.get("packSha256")}]
    return []


def same_packs(state: dict[str, Any], packs: list[dict[str, Any]]) -> bool:
    """True when the state was applied from exactly these pack files (packID, content and overlay format)."""
    return _pack_key(state_packs(state)) == _pack_key(packs)


def client_activity(activity: dict[str, Any]) -> dict[str, Any]:
    """One activity in the client's key order; item fields in the client's order too."""
    result: dict[str, Any] = {}
    for field in CLIENT_ACTIVITY_FIELDS:
        if field not in activity:
            continue
        if field == "time":
            result["time"] = int(activity["time"])
            continue
        order = CLIENT_ITEM_FIELDS[field]
        result[field] = [
            {key: item[key] for key in order if key in item}
            for item in activity[field]
        ]
    return result


def client_blueprint_row(template: dict[str, Any], blueprint: dict[str, Any]) -> dict[str, Any]:
    """Clone of the template row: activities, blueprintTypeID and maxProductionLimit replaced.

    Only the pack's activities remain (a PI blueprint has manufacturing only)."""
    row = copy.deepcopy(template)
    row["activities"] = {
        key: client_activity(value) for key, value in blueprint["activities"].items()
    }
    row["blueprintTypeID"] = int(blueprint["blueprintTypeID"])
    row["maxProductionLimit"] = int(blueprint["maxProductionLimit"])
    return row


def product_type_ids(row: dict[str, Any]) -> list[int]:
    """`indexes` rows of the client file: one productTypeID.<id> per product of every activity."""
    found: list[int] = []
    for activity in row["activities"].values():
        for product in activity.get("products", []):
            if int(product["typeID"]) not in found:
                found.append(int(product["typeID"]))
    return found


def merge_blueprints(payload: bytes, rows: list[dict[str, Any]], destination: Path) -> bytes:
    """Adds the rows to a copy of blueprints.static (pattern: Serenity Importer
    auxiliary._merge_skin_cache_once). Refuses a key or a product that already exists."""
    destination.write_bytes(payload)
    connection = sqlite3.connect(destination)
    try:
        tables = {name for (name,) in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if tables != {"cache", "indexes"}:
            raise ToolError(f"blueprints.static has unexpected tables {sorted(tables)}")
        template = connection.execute(
            "SELECT value, time FROM cache WHERE key = ?", (str(TEMPLATE_BLUEPRINT_TYPE_ID),)
        ).fetchone()
        if template is None:
            raise ToolError(f"blueprints.static has no template row {TEMPLATE_BLUEPRINT_TYPE_ID}")
        row_time = float(template[1])
        connection.execute("PRAGMA journal_mode=DELETE")
        connection.execute("BEGIN IMMEDIATE")
        for row in rows:
            key = str(row["blueprintTypeID"])
            if connection.execute("SELECT 1 FROM cache WHERE key = ?", (key,)).fetchone():
                raise ToolError(f"blueprints.static already has blueprint {key} (applied already?)")
            for product in product_type_ids(row):
                index_key = f"productTypeID.{product}"
                existing = connection.execute("SELECT value FROM indexes WHERE key = ?", (index_key,)).fetchone()
                if existing:
                    raise ToolError(f"product {product} already has client blueprint {existing[0]}")
                connection.execute("INSERT INTO indexes (key, value) VALUES (?, ?)", (index_key, key))
            connection.execute(
                "INSERT INTO cache (key, value, time) VALUES (?, ?, ?)", (key, json.dumps(row), row_time)
            )
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()
    return destination.read_bytes()


def template_row(payload: bytes, scratch: Path) -> dict[str, Any]:
    scratch.write_bytes(payload)
    connection = sqlite3.connect(scratch)
    try:
        found = connection.execute(
            "SELECT value FROM cache WHERE key = ?", (str(TEMPLATE_BLUEPRINT_TYPE_ID),)
        ).fetchone()
    finally:
        connection.close()
    if found is None:
        raise ToolError(f"blueprints.static has no template row {TEMPLATE_BLUEPRINT_TYPE_ID}")
    return json.loads(found[0])


def content_path(logical_path: str, payload: bytes, original: ResourceRecord | None) -> str:
    """Content-addressed ResFiles path, same rule as Item Forge deployment._content_path."""
    content_hash = md5_bytes(payload)
    if original:
        normalized = original.hashed_path.replace("\\", "/")
        directory, filename = normalized.split("/", 1) if "/" in normalized else (content_hash[:2], normalized)
        prefix = filename.split("_", 1)[0]
    else:
        prefix = hashlib.sha256(logical_path.casefold().encode("utf-8")).hexdigest()[:16]
        directory = prefix[:2]
    return f"{directory}/{prefix}_{content_hash}"


def clone_integer_records(payload: bytes, clones: list[tuple[int, int, Mutator | None]], stride: int) -> bytes:
    """Byte for byte the same as one clone_integer_record(payload, s, t, stride, m) per (s, t, m) in
    order, with one _split and one _finish (the pure-Python content hash of the whole table once).
    Works on a local copy: an exception half-way returns nothing. No clones = the same payload."""
    if not clones:
        return payload
    header, body = _split(payload)
    for source_key, target_key, mutator in clones:
        clone_record_in_body(body, source_key, target_key, stride, mutator)
    return _finish(header, body)


def _identity_clones(
    payload: bytes, pairs: list[tuple[int, int]], stride: int, table: str, skipped: dict[str, str]
) -> list[tuple[int, int, Mutator | None]]:
    """Clones of the sources that have a record (requiredskillsfortypes / typematerials): the check
    sees earlier targets of the same batch, as a sequence of single clones does."""
    body = payload[32:]
    cloned: set[int] = set()
    clones: list[tuple[int, int, Mutator | None]] = []
    for source, target in pairs:
        if source in cloned or body_contains_root_key(body, source, stride):
            clones.append((source, target, None))
            cloned.add(target)
        else:
            skipped[table] = f"source {source} has no identity record"
    return clones


def _patch_dogma_record(body: bytearray, context: Any, request: ItemCloneRequest) -> None:
    _patch_dogma(body, context, request.dogma_overrides)
    _append_dogma_effects(body, context, request.dogma_effects)


def compile_tables(source: Callable[[str], bytes], requests: list[ItemCloneRequest]) -> ItemCompileResult:
    """Every request cloned into the item tables, one batch per table. Dynamic item, type list and
    manufacturable memberships are not written (packs do not use them). source(name) = the client
    payload of a table."""
    if not requests:
        return ItemCompileResult({}, [], {})
    resources: dict[str, bytes] = {}
    skipped: dict[str, str] = {}
    sources = {name: source(name) for name in ("types", "typedogma", "requiredskillsfortypes", "typematerials",
                                               "iconids")}
    resources["types"] = clone_integer_records(sources["types"], [
        (request.source_type_id, request.target_type_id,
         lambda body, context, item=request: _patch_types(body, context, item))
        for request in requests
    ], TYPES_STRIDE)
    resources["typedogma"] = clone_integer_records(sources["typedogma"], [
        (request.source_type_id, request.target_type_id,
         lambda body, context, item=request: _patch_dogma_record(body, context, item))
        for request in requests
    ], TYPEDOGMA_STRIDE)
    skills = clone_integer_records(sources["requiredskillsfortypes"], _identity_clones(
        sources["requiredskillsfortypes"],
        [(request.source_type_id if request.skills_source_type_id is None else request.skills_source_type_id,
          request.target_type_id) for request in requests],
        REQUIRED_SKILLS_STRIDE, "requiredskillsfortypes", skipped,
    ), REQUIRED_SKILLS_STRIDE)
    materials = clone_integer_records(sources["typematerials"], _identity_clones(
        sources["typematerials"], [(request.source_type_id, request.target_type_id) for request in requests],
        TYPE_MATERIALS_STRIDE, "typematerials", skipped,
    ), TYPE_MATERIALS_STRIDE)
    if skills != sources["requiredskillsfortypes"]:
        resources["requiredskillsfortypes"] = skills
    if materials != sources["typematerials"]:
        resources["typematerials"] = materials
    icon_clones: list[tuple[int, int, Mutator | None]] = []
    seen_icons: dict[int, tuple[int, str]] = {}
    for request in requests:
        if not request.custom_icon_file:
            continue
        source_icon_id = int(request.source_icon_id or 0)
        if not source_icon_id:
            raise CfsdEncodingError("custom icon request is missing source_icon_id")
        key = (source_icon_id, request.custom_icon_file)
        previous = seen_icons.get(request.icon_id)
        if previous is not None:
            if previous != key:
                raise CfsdEncodingError(f"icon {request.icon_id}: requests disagree on template/file")
            continue
        seen_icons[request.icon_id] = key
        icon_clones.append((source_icon_id, request.icon_id,
                            lambda body, context, path=request.custom_icon_file: _patch_icon_file(body, context, path)))
    icons = clone_integer_records(sources["iconids"], icon_clones, ICONIDS_STRIDE)
    if icons != sources["iconids"]:
        resources["iconids"] = icons
    return ItemCompileResult(resources, sorted(resources), skipped)


def compile_items(profile: ClientProfile, requests: list[ItemCloneRequest]) -> ItemCompileResult:
    """compile_tables on the client's item tables (the profile was checked by require_supported)."""
    return compile_tables(lambda name: profile.table(name).resource_path.read_bytes(), requests)


def smb_installed(mod_dir: Path = SMB_MOD_DIR) -> bool:
    """The launcher renames loader.js to loader.js.disabled when the mod is turned off."""
    return (mod_dir / SMB_LOADER_FILE).is_file()


def smb_overlay_auto(
    mod_dir: Path = SMB_MOD_DIR,
    layers: list[dict[str, Any]] | None = None,
) -> tuple[bool, str]:
    """(on, source) of "enabled": "auto": on iff smbForEveryShip is installed, turned on in the launcher and its
    settings turn it on."""
    if not smb_installed(mod_dir):
        return False, f"{mod_dir} not installed or turned off in the launcher"
    state = smb_server_state(smb_server_layers(mod_dir) if layers is None else layers)
    return state["enabled"], f"smbForEveryShip enabled={str(state['enabled']).lower()} ({state['enabledSource']})"


def outlands_installed(mod_dir: Path = OUTLANDS_MOD_DIR) -> bool:
    """The launcher renames loader.js to loader.js.disabled when the mod is turned off."""
    return (mod_dir / OUTLANDS_LOADER_FILE).is_file()


def outlands_server_layers(
    mod_dir: Path = OUTLANDS_MOD_DIR,
    environ: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    """The fuel bay switches of mods/outlands, highest first, as its config.js reads them: the in-game panel
    override, then the launcher's settings.json. A file that is not a JSON object adds no values."""
    environ = os.environ if environ is None else environ
    layers: list[dict[str, Any]] = []
    if environ.get(OVERRIDE_IGNORE_ENV) != "1":
        configured = str(environ.get(DATA_ROOT_ENV) or "").strip()
        data_root = Path(configured) if configured else mod_dir.parent.parent / "_local"
        override_path = data_root / "mods" / mod_dir.name / OVERRIDE_FILE_NAME
        override = json_object_file(override_path)
        values = {}
        if override and override.get("schemaVersion") == OVERRIDE_SCHEMA_VERSION and isinstance(override.get("values"), dict):
            values = {key: value for key, value in override["values"].items() if key in OUTLANDS_FUEL_BAY_KEYS}
        layers.append({"label": str(override_path), "values": values})
    settings_path = mod_dir / "settings.json"
    settings = json_object_file(settings_path) or {}
    layers.append({"label": str(settings_path),
                   "values": {key: value for key, value in settings.items() if key in OUTLANDS_FUEL_BAY_KEYS}})
    return layers


def _outlands_bool(value: Any) -> bool | None:
    """The outlands rule for a switch: true/false or one of its words, None when the server ignores the value."""
    if isinstance(value, bool):
        return value
    word = _smb_word(value)
    if word in OUTLANDS_TRUE_WORDS:
        return True
    if word in OUTLANDS_FALSE_WORDS:
        return False
    return None


def outlands_fuel_bay_state(layers: list[dict[str, Any]]) -> tuple[bool, str]:
    """(on, source) of the outlands fuel bay: enabled, gateFuelEnabled and gateFuelBayEnabled all true, each
    from the highest layer with a valid value, else on by default."""
    for key in OUTLANDS_FUEL_BAY_KEYS:
        for layer in layers:
            value = _outlands_bool(layer["values"].get(key))
            if value is not None:
                if not value:
                    return False, f"outlands {key}=false ({key} in {layer['label']})"
                break
    return True, "outlands " + ", ".join(f"{key}=true" for key in OUTLANDS_FUEL_BAY_KEYS)


def fuel_bay_overlay_auto(
    mod_dir: Path = OUTLANDS_MOD_DIR,
    layers: list[dict[str, Any]] | None = None,
) -> tuple[bool, str]:
    """(on, source) of "enabled": "auto": on iff outlands is installed, turned on in the launcher and its
    settings turn the fuel bay on."""
    if not outlands_installed(mod_dir):
        return False, f"{mod_dir} not installed or turned off in the launcher"
    return outlands_fuel_bay_state(outlands_server_layers(mod_dir) if layers is None else layers)


def smb_wanted(group_id: int, attributes: dict[int, float], config: dict[str, Any]) -> dict[int, float] | None:
    capacity = smb_capacity(group_id, attributes.get(ATTRIBUTE_SMB_CAPACITY), config)
    if capacity is None or capacity <= 0:
        return None
    return {ATTRIBUTE_HAS_SMB: 1.0, ATTRIBUTE_SMB_CAPACITY: capacity}


def fuel_bay_wanted(group_id: int, attributes: dict[int, float], config: dict[str, Any]) -> dict[int, float] | None:
    """The marker fuel bay of a ship type without its own; the client lists the bay only when 1549 > 0, the size
    it shows comes from the server."""
    if group_id in config["excludedGroupIds"]:
        return None
    own = attributes.get(ATTRIBUTE_FUEL_BAY_CAPACITY)
    if own is not None and math.isfinite(own) and own > 0:
        return None
    return {ATTRIBUTE_FUEL_BAY_CAPACITY: config["markerCapacityM3"]}


OVERLAYS: dict[str, dict[str, Any]] = {
    SMB_OVERLAY_ID: {
        "section": "smbForEveryShip", "label": "SMB overlay", "format": SMB_OVERLAY_FORMAT,
        "flags": (ATTRIBUTE_HAS_SMB,), "size": ATTRIBUTE_SMB_CAPACITY, "ignored": SMB_IGNORED_OVERLAY_KEYS,
        "modDir": SMB_MOD_DIR,
        "auto": lambda mod_dir, layers: smb_overlay_auto(mod_dir, layers),
        "wanted": lambda group_id, attributes, config: smb_wanted(group_id, attributes, config),
    },
    FUEL_BAY_OVERLAY_ID: {
        "section": "outlandsFuelBay", "label": "Fuel bay overlay", "format": FUEL_BAY_OVERLAY_FORMAT,
        "flags": (), "size": ATTRIBUTE_FUEL_BAY_CAPACITY, "ignored": (),
        "modDir": OUTLANDS_MOD_DIR,
        "auto": lambda mod_dir, layers: fuel_bay_overlay_auto(mod_dir, layers),
        "wanted": lambda group_id, attributes, config: fuel_bay_wanted(group_id, attributes, config),
    },
}
OVERLAY_IDS = tuple(OVERLAYS)


def _overlay_document(path: Path) -> tuple[bytes, dict[str, Any]] | None:
    if not path.is_file():
        return None
    raw = path.read_bytes()
    try:
        document = json.loads(raw.decode("utf-8"))
    except ValueError as error:
        raise ToolError(f"{path}: not JSON ({error})") from error
    if not isinstance(document, dict) or document.get("schema") != 1:
        raise ToolError(f"{path}: schema 1 expected")
    return raw, document


def _load_overlay_section(
    path: Path,
    raw: bytes,
    document: dict[str, Any],
    overlay_id: str,
    log: Callable[[str], None] | None,
    source: tuple[Path, list[dict[str, Any]] | None] | None,
) -> dict[str, Any] | None:
    spec = OVERLAYS[overlay_id]
    name, label = spec["section"], spec["label"]
    section = document.get(name)
    if section is None:
        return None
    if not isinstance(section, dict) or not (isinstance(section.get("enabled"), bool) or section.get("enabled") == "auto"):
        raise ToolError(f"{path}: {name}.enabled must be true, false or \"auto\"")
    if section["enabled"] == "auto":
        mod_dir, layers = source if source is not None else (spec["modDir"], None)
        enabled, origin = spec["auto"](mod_dir, layers)
        decision = f"{label}: auto -> {'on' if enabled else 'off'} ({origin})"
    else:
        enabled = section["enabled"]
        decision = f"{label}: {'on' if enabled else 'off'} (enabled={str(enabled).lower()} in {path})"
    if log:
        log(decision)
    if not enabled:
        return None
    marker = section.get("markerCapacityM3", SMB_DEFAULT_MARKER_M3)
    if (isinstance(marker, bool) or not isinstance(marker, (int, float)) or not math.isfinite(marker)
            or marker <= 0 or marker > SMB_MAX_MARKER_M3):
        raise ToolError(f"{path}: {name}.markerCapacityM3 must be a number above 0 and at most "
                        f"{SMB_MAX_MARKER_M3:g}")
    excluded = section.get("excludedGroupIds", [])
    if not isinstance(excluded, list) or any(
        isinstance(value, bool) or not isinstance(value, int) or value <= 0 for value in excluded
    ):
        raise ToolError(f"{path}: {name}.excludedGroupIds must be a list of integers > 0")
    ignored = [key for key in spec["ignored"] if key in section]
    if ignored and log:
        names = ", ".join(ignored[:-1]) + f" and {ignored[-1]}" if len(ignored) > 1 else ignored[0]
        log(f"{label}: {names} {'are' if len(ignored) > 1 else 'is'} ignored; the client gets a {marker:g} m3 "
            "marker bay and the server sizes the bay from the SMB rig")
    return {
        "id": overlay_id,
        "config": {"markerCapacityM3": float(marker), "excludedGroupIds": frozenset(excluded)},
        "pack": {"packID": overlay_id, "file": str(path), "sha256": hashlib.sha256(raw).hexdigest(),
                 "overlayFormat": spec["format"]},
    }


def load_dogma_overlays(
    path: Path = DOGMA_OVERLAYS_FILE,
    log: Callable[[str], None] | None = None,
    smb_mod_dir: Path = SMB_MOD_DIR,
    smb_layers: list[dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    """The enabled SMB marker overlay ({"id", "config", "pack"}) or None (file missing or overlay disabled).
    "enabled": "auto" follows the smbForEveryShip settings; true/false force the overlay on/off.
    The bay size fields of older files are ignored: the server sizes the bay from the SMB rig."""
    document = _overlay_document(path)
    if document is None:
        return None
    return _load_overlay_section(path, *document, SMB_OVERLAY_ID, log, (smb_mod_dir, smb_layers))


def load_overlay_list(
    path: Path = DOGMA_OVERLAYS_FILE,
    log: Callable[[str], None] | None = None,
    sources: dict[str, tuple[Path, list[dict[str, Any]] | None]] | None = None,
) -> list[dict[str, Any]]:
    """Every enabled overlay of the file in OVERLAY_IDS order, whatever the order of its sections; [] when the
    file is missing. `sources` gives an overlay ID the mod folder and settings layers its "auto" reads."""
    document = _overlay_document(path)
    if document is None:
        return []
    overlays = [_load_overlay_section(path, *document, overlay_id, log, (sources or {}).get(overlay_id))
                for overlay_id in OVERLAY_IDS]
    return [overlay for overlay in overlays if overlay]


def _overlay_list(overlay: dict[str, Any] | list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    """One overlay, a list of overlays or None as a list."""
    if not overlay:
        return []
    return [overlay] if isinstance(overlay, dict) else list(overlay)


def overlay_config(overlay: dict[str, Any] | list[dict[str, Any]] | None, overlay_id: str) -> dict[str, Any] | None:
    for entry in _overlay_list(overlay):
        if entry.get("id", SMB_OVERLAY_ID) == overlay_id:
            return entry["config"]
    return None


def volume_ratio_permille(value: Any) -> int | None:
    """A rig volume ratio (number or decimal text) as an integer per mille, None when not a number from 0.001 to 10
    with at most 3 decimals. The same rule as mods/smbForEveryShip/config.js."""
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
    if isinstance(value, str) and not SMB_RATIO_TEXT.fullmatch(value):
        return None
    number = float(value)
    if not math.isfinite(number) or number < SMB_VOLUME_RATIO_MIN or number > SMB_VOLUME_RATIO_MAX:
        return None
    if abs(number * SMB_RATIO_SCALE - round(number * SMB_RATIO_SCALE)) > 1e-9:
        return None
    return round(number * SMB_RATIO_SCALE)


def overlay_pack_entries(overlay: dict[str, Any] | list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    """State `packs` entries of the enabled overlays: a changed overlay file forces a re-apply."""
    return [entry["pack"] for entry in _overlay_list(overlay)]


def smb_capacity(group_id: int, base: float | None, config: dict[str, Any]) -> float | None:
    """The marker bay of a ship type without its own bay; None = the type stays as it is (excluded group or a
    type with its own bay). The client needs attribute 907 to list the bay at all; the size it shows in the bay
    window comes from the server."""
    if group_id in config["excludedGroupIds"]:
        return None
    if base is not None and math.isfinite(base) and base > 0:
        return None
    return config["markerCapacityM3"]


def load_sde_ships(sde_dir: Path) -> dict[int, tuple[int, float | None]]:
    """Every category-6 type of the SDE as {typeID: (groupID, volume)} (groups.jsonl + types.jsonl)."""
    groups_path, types_path = sde_dir / "groups.jsonl", sde_dir / "types.jsonl"
    if not groups_path.is_file() or not types_path.is_file():
        raise ToolError(f"SDE not found in {sde_dir} (groups.jsonl, types.jsonl); use --sde <dir>")
    ship_groups: set[int] = set()
    with groups_path.open("r", encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                row = json.loads(line)
                if row.get("categoryID") == CATEGORY_SHIP:
                    ship_groups.add(int(row["_key"]))
    ships: dict[int, tuple[int, float | None]] = {}
    with types_path.open("r", encoding="utf-8") as handle:
        for line in handle:
            if not line.strip():
                continue
            row = json.loads(line)
            group_id = row.get("groupID")
            if group_id in ship_groups:
                volume = row.get("volume")
                ships[int(row["_key"])] = (int(group_id), float(volume) if volume is not None else None)
    if not ships:
        raise ToolError(f"no ship types (category {CATEGORY_SHIP}) in {sde_dir}")
    return ships


def _dogma_record(body: bytes | bytearray, type_id: int) -> int | None:
    """Offset of the typedogma record of type_id in a cFSD body, None when the type has no record."""
    root_offset, _rows, bucket_count = struct.unpack_from("<QQQ", body, 0)
    pointer = struct.unpack_from("<Q", body, root_offset + (type_id % bucket_count) * 8)[0]
    count = struct.unpack_from("<Q", body, pointer - 8)[0]
    for index in range(count):
        record = pointer + index * TYPEDOGMA_STRIDE
        if struct.unpack_from("<I", body, record)[0] == type_id:
            return record
    return None


def read_dogma_effects(body: bytes | bytearray, type_id: int) -> list[tuple[int, int]] | None:
    """[(effectID, isDefault)] of one typedogma record in stored order (body = payload without the header)."""
    record = _dogma_record(body, type_id)
    if record is None:
        return None
    pointer = struct.unpack_from("<Q", body, record + 16)[0]
    count = struct.unpack_from("<Q", body, pointer - 8)[0]
    return [struct.unpack_from(TYPEDOGMA_EFFECT_FORMAT, body, pointer + index * TYPEDOGMA_EFFECT_SIZE)
            for index in range(count)]


def read_dogma_attributes(body: bytes | bytearray, type_id: int) -> dict[int, float] | None:
    """{attributeID: value} of one typedogma record (body = payload without the 32-byte header)."""
    record = _dogma_record(body, type_id)
    if record is None:
        return None
    pointer = struct.unpack_from("<Q", body, record + 8)[0]
    count = struct.unpack_from("<Q", body, pointer - 8)[0]
    return {
        attribute_id: value
        for value, attribute_id, _pad in (
            struct.unpack_from("<dII", body, pointer + index * TYPEDOGMA_ATTRIBUTE_SIZE) for index in range(count)
        )
    }


def _set_dogma_attributes(body: bytearray, context: Any, type_id: int, wanted: dict[int, float]) -> None:
    """Rewrites the attributes vector of the shadowed record: wanted IDs overwritten or added, sorted by
    attribute ID (the layout of fsd.items.append_type_dogma_attributes)."""
    location = context.record_offset + 8
    old_pointer = struct.unpack_from("<Q", body, location)[0]
    if old_pointer < max(8, context.nested_start) or old_pointer > context.nested_end:
        raise ToolError(f"typeDogma[{type_id}] attributes pointer is invalid")
    count = struct.unpack_from("<Q", body, old_pointer - 8)[0]
    if count >= 100_000 or old_pointer + count * TYPEDOGMA_ATTRIBUTE_SIZE > context.nested_end:
        raise ToolError(f"typeDogma[{type_id}] attributes vector is invalid")
    entries = [
        list(struct.unpack_from("<dII", body, old_pointer + index * TYPEDOGMA_ATTRIBUTE_SIZE))
        for index in range(count)
    ]
    present = {entry[1]: entry for entry in entries}
    for attribute_id, value in wanted.items():
        if attribute_id in present:
            present[attribute_id][0] = float(value)
        else:
            entries.append([float(value), attribute_id, 0])
    entries.sort(key=lambda entry: entry[1])
    new_pointer = append_vector(
        body,
        b"".join(struct.pack("<dII", *entry) for entry in entries),
        len(entries),
        pointer_modulo=old_pointer % 8,
    )
    struct.pack_into("<Q", body, location, new_pointer)


def apply_overlays(
    payload: bytes, ships: dict[int, tuple[int, float | None]], overlays: list[dict[str, Any]]
) -> tuple[bytes, dict[str, dict[str, Any]]]:
    """The attributes of every overlay ({"id", "config"}) on every ship record of a typedogma payload that
    does not have them yet; one report per overlay ID.

    Batch form of `rewrite_integer_record` (fsd/cfsd.py): the same shadow-and-append per record,
    but one split and one content hash for the whole table (the pure-Python hash per record would take
    hours for ~500 ships). Byte-identical to calling append_type_dogma_attributes per ship."""
    ordered = sorted(overlays, key=lambda overlay: OVERLAY_IDS.index(overlay["id"]))
    header, body = _split(payload)
    present = set(integer_root_keys(payload, TYPEDOGMA_STRIDE))
    changed: dict[str, dict[int, dict[int, float]]] = {overlay["id"]: {} for overlay in ordered}
    reports: dict[str, dict[str, Any]] = {
        overlay["id"]: {"shipTypes": len(ships), "excluded": 0, "notApplicable": 0,
                        "withoutDogmaRecord": 0, "unchanged": 0, "changed": 0}
        for overlay in ordered
    }
    for type_id in sorted(ships):
        group_id = ships[type_id][0]
        attributes: dict[int, float] | None = None
        record_wanted: dict[int, float] = {}
        for overlay in ordered:
            report, config = reports[overlay["id"]], overlay["config"]
            if group_id in config["excludedGroupIds"]:
                report["excluded"] += 1
                continue
            if type_id not in present:
                report["withoutDogmaRecord"] += 1
                continue
            if attributes is None:
                attributes = read_dogma_attributes(body, type_id) or {}
            wanted = OVERLAYS[overlay["id"]]["wanted"](group_id, attributes, config)
            if not wanted:
                report["notApplicable"] += 1
                continue
            if all(attributes.get(key) == value for key, value in wanted.items()):
                report["unchanged"] += 1
                continue
            record_wanted.update(wanted)
            changed[overlay["id"]][type_id] = wanted
        if record_wanted:
            context = _shadow_existing_bucket(header, body, type_id, TYPEDOGMA_STRIDE)
            _set_dogma_attributes(body, context, type_id, record_wanted)
    for overlay_id, report in reports.items():
        size = OVERLAYS[overlay_id]["size"]
        values = {type_id: wanted[size] for type_id, wanted in changed[overlay_id].items()}
        report["changed"] = len(values)
        report["examples"] = {str(type_id): values[type_id] for type_id in sorted(values)[:5]}
        for type_id in (24700, 28606):
            if type_id in values:
                report["examples"][str(type_id)] = values[type_id]
    if not any(changed.values()):
        return payload, reports
    result = _finish(header, body)
    result_body = result[32:]
    for overlay_id, entries in changed.items():
        size = OVERLAYS[overlay_id]["size"]
        for type_id, wanted in entries.items():
            attributes = read_dogma_attributes(result_body, type_id) or {}
            if any(attributes.get(key) != value for key, value in wanted.items()):
                raise ToolError(f"{OVERLAYS[overlay_id]['label']} read-back of type {type_id} failed: "
                                f"{attributes.get(size)}")
        if entries:
            reports[overlay_id]["changedTypeIDs"] = sorted(entries)
    return result, reports


def apply_smb_overlay(
    payload: bytes, ships: dict[int, tuple[int, float | None]], config: dict[str, Any]
) -> tuple[bytes, dict[str, Any]]:
    """907 = 1 and 908 = smb_capacity on every ship record of a typedogma payload without its own bay."""
    result, reports = apply_overlays(payload, ships, [{"id": SMB_OVERLAY_ID, "config": config}])
    return result, reports[SMB_OVERLAY_ID]


def env_file_values(path: Path) -> dict[str, str]:
    """KEY=value lines of a .env file (the last one of a key wins); {} when the file is missing."""
    if not path.is_file():
        return {}
    values: dict[str, str] = {}
    for line in path.read_text("utf-8", errors="replace").splitlines():
        stripped = line.strip()
        if stripped.startswith("#") or "=" not in stripped:
            continue
        name, _, raw = stripped.partition("=")
        if name.strip():
            values[name.strip()] = raw.strip().strip("\"'")
    return values


def json_object_file(path: Path) -> dict[str, Any] | None:
    """A JSON object file (BOM allowed), None when missing or not a JSON object."""
    if not path.is_file():
        return None
    try:
        document = json.loads(path.read_text("utf-8-sig"))
    except (OSError, ValueError):
        return None
    return document if isinstance(document, dict) else None


def smb_server_layers(
    mod_dir: Path = SMB_MOD_DIR,
    root_env: Path = ROOT_ENV_FILE,
    environ: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    """The settings layers of mods/smbForEveryShip, highest first, as its config.js reads them: the in-game panel
    override, the environment (Docker takes it from the repository .env), the mod's .env, the launcher's
    settings.json. `fields` = the values are keyed by setting name, else by environment key."""
    environ = os.environ if environ is None else environ
    layers: list[dict[str, Any]] = []
    if environ.get(OVERRIDE_IGNORE_ENV) != "1":
        configured = str(environ.get(DATA_ROOT_ENV) or "").strip()
        data_root = Path(configured) if configured else mod_dir.parent.parent / "_local"
        override_path = data_root / "mods" / mod_dir.name / OVERRIDE_FILE_NAME
        override = json_object_file(override_path)
        if override and override.get("schemaVersion") == OVERRIDE_SCHEMA_VERSION and isinstance(override.get("values"), dict):
            values = {field: value for field, value in override["values"].items()
                      if field in SMB_SETTING_KINDS and _smb_override_value_ok(field, value)}
            layers.append({"label": str(override_path), "fields": True, "values": values})
    layers.append({"label": str(root_env), "fields": False, "values": env_file_values(root_env)})
    mod_env = mod_dir / ".env"
    layers.append({"label": str(mod_env), "fields": False, "values": env_file_values(mod_env)})
    settings_path = mod_dir / "settings.json"
    values, problems = smb_settings_file(settings_path)
    layers.append({"label": str(settings_path), "fields": True, "values": values, "problems": problems})
    return layers


def _smb_override_value_ok(field: str, value: Any) -> bool:
    """The server ignores a panel override value whose JSON type differs from the default of the field."""
    kind = SMB_SETTING_KINDS[field]
    if kind == "idList":
        return (isinstance(value, str) and value.strip() != "") or (
            isinstance(value, list) and all(_is_number(item) for item in value))
    if kind == "boolean":
        return isinstance(value, bool)
    if kind == "string":
        return isinstance(value, str)
    return _is_number(value) and math.isfinite(value)


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def smb_settings_file(path: Path) -> tuple[dict[str, Any], list[str]]:
    """(known settings, problems) of the launcher's settings.json of smbForEveryShip; the server refuses to install
    on any problem."""
    if not path.is_file():
        return {}, []
    try:
        text = path.read_text("utf-8-sig")
    except OSError:
        return {}, []
    try:
        document = json.loads(text)
    except ValueError:
        return {}, [f"{path.name} is not valid JSON"]
    if not isinstance(document, dict):
        return {}, [f"{path.name} must contain an object"]
    values = {key: value for key, value in document.items() if key in SMB_SETTING_KINDS}
    problems = [f"{path.name}: unknown setting {key}" for key in document
                if key not in SMB_SETTING_KINDS and key not in SMB_REMOVED_SETTINGS]
    return values, problems


def _blank(value: Any) -> bool:
    return value is None or (not isinstance(value, (list, dict)) and str(value).strip() == "")


def smb_server_setting(layers: list[dict[str, Any]], field: str) -> tuple[Any, str, bool] | None:
    """(raw value, source, legacy key) of a smbForEveryShip setting from the highest layer that has it."""
    key, legacy_key = SMB_FIELD_KEYS[field]
    for layer in layers:
        values = layer["values"]
        if layer["fields"]:
            if field in values:
                return values[field], f"{field} in {layer['label']}", False
            continue
        if not _blank(values.get(key)):
            return values[key], f"{key} in {layer['label']}", False
        if legacy_key and not _blank(values.get(legacy_key)):
            return values[legacy_key], f"{legacy_key} in {layer['label']}", True
    return None


def _smb_word(value: Any) -> str | None:
    """The text of a boolean word candidate as the server sees it, None for other JSON types."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if not isinstance(value, (str, int, float)):
        return None
    return str(value).strip().lower()


def _smb_number(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if _is_number(value):
        return float(value)
    if isinstance(value, str):
        try:
            number = float(value.strip())
        except ValueError:
            return None
        return number if math.isfinite(number) else None
    return None


def smb_rig_ratios_ok(value: Any) -> bool:
    """The rigRatios rule of the server: a non-empty map of distinct type IDs > 0 to volume ratios."""
    if isinstance(value, str):
        entries = []
        for part in (piece.strip() for piece in value.split(",")):
            if part:
                type_id, separator, ratio = part.partition(":")
                entries.append((type_id.strip(), ratio.strip()) if separator and type_id.strip() else (part, None))
    elif isinstance(value, dict):
        entries = list(value.items())
    else:
        return False
    seen: set[int] = set()
    for raw_type_id, raw_ratio in entries:
        if not re.fullmatch(r"\d+", str(raw_type_id)):
            return False
        type_id = int(raw_type_id)
        if type_id <= 0 or type_id in seen or volume_ratio_permille(raw_ratio) is None:
            return False
        seen.add(type_id)
    return bool(entries)


def smb_server_problems(layers: list[dict[str, Any]]) -> list[str]:
    """The configuration problems for which the smbForEveryShip server installs nothing (mods/smbForEveryShip/config.js)."""
    problems = [problem for layer in layers for problem in layer.get("problems", [])]
    for field, kind in SMB_SETTING_KINDS.items():
        picked = smb_server_setting(layers, field)
        if picked is None or _blank(picked[0]):
            continue
        raw, source, legacy = picked
        if kind == "boolean":
            word = _smb_word(raw)
            if word not in SMB_TRUE_WORDS and word not in SMB_FALSE_WORDS:
                problems.append(f"{field} must be true or false ({source})")
        elif field == "maxCapacityM3":
            number = _smb_number(raw)
            if number is None or number < 0:
                problems.append(f"maxCapacityM3 must be a finite number of 0 or more ({source})")
        elif kind == "idList":
            parts = raw if isinstance(raw, list) else [part.strip() for part in str(raw).split(",")]
            numbers = [_smb_number(part) for part in parts]
            if any(number is None or not number.is_integer() or number <= 0 for number in numbers):
                problems.append(f"{field} must be a comma-separated list of integers greater than 0 ({source})")
        elif field == "rigRatios" and not smb_rig_ratios_ok(raw):
            problems.append(f"rigRatios must be a comma-separated list of typeID:ratio ({source})")
    return problems


def smb_server_state(layers: list[dict[str, Any]]) -> dict[str, Any]:
    """{"enabled", "enabledSource", "problems"} of the server; a configuration the server refuses counts as off."""
    picked = smb_server_setting(layers, "enabled")
    enabled, source = SMB_DEFAULT_ENABLED, "default"
    if picked is not None and not _blank(picked[0]):
        raw, source, _legacy = picked
        word = _smb_word(raw)
        enabled = word in SMB_TRUE_WORDS
        if not enabled and word not in SMB_FALSE_WORDS:
            source = f"{source}, not true/false: the server refuses it"
    problems = smb_server_problems(layers)
    if problems and enabled:
        more = f" (+{len(problems) - 1} more)" if len(problems) > 1 else ""
        enabled = False
        source = f"{source}, but the server installs nothing: {problems[0]}{more}"
    return {"enabled": enabled, "enabledSource": source, "problems": problems}


def smb_overlay_warnings(
    config: dict[str, Any] | None,
    mod_dir: Path = SMB_MOD_DIR,
    layers: list[dict[str, Any]] | None = None,
) -> list[str]:
    """Differences between the SMB overlay (None = off) and the smbForEveryShip settings the server uses.
    With "enabled": "auto" the on/off cases cannot differ: auto reads the same settings."""
    if not smb_installed(mod_dir):
        if config is None:
            return []
        return [f"SMB overlay is on but {mod_dir} is not installed or turned off in the launcher: the client shows "
                "bays the server does not have; "
                "set enabled to \"auto\" or false in dogma-overlays.json"]
    state = smb_server_state(smb_server_layers(mod_dir) if layers is None else layers)
    if not state["enabled"]:
        if config is None:
            return []
        return [f"SMB overlay is on but smbForEveryShip is off on the server ({state['enabledSource']}): the client "
                "lists bays the server does not have; set enabled to \"auto\" or false in dogma-overlays.json"]
    if config is None:
        return [f"smbForEveryShip is on on the server ({state['enabledSource']}) but the SMB overlay is off: the "
                "client lists no bay on ships whose type data has none, also with an SMB rig fitted; set enabled to "
                "\"auto\" or true in dogma-overlays.json"]
    return []


def apply_dogma_overlays(
    dogma_payload: bytes,
    overlay: dict[str, Any] | list[dict[str, Any]] | None,
    sde_dir: Path,
    ships_loader: Callable[[Path], dict[int, tuple[int, float | None]]] = load_sde_ships,
) -> tuple[bytes, dict[str, dict[str, Any]] | None]:
    """(payload, {overlay ID: report}); no overlay enabled -> the payload unchanged (same bytes) and no report."""
    overlays = [{"id": entry.get("id", SMB_OVERLAY_ID), "config": entry["config"]} for entry in _overlay_list(overlay)]
    if not overlays:
        return dogma_payload, None
    return apply_overlays(dogma_payload, ships_loader(sde_dir), overlays)


def native_read(host: NativeLoaderHost, profile: ClientProfile, table: str, payload: bytes, keys: list[int],
                staging: Path):
    """The records of keys in payload, read by the client's own generated loader of the table."""
    path = staging / f"{table}.verify.fsdbinary"
    path.write_bytes(payload)
    try:
        return host.verify_table(profile.table(table).loader_module, path, [{"key": key} for key in keys])
    finally:
        path.unlink(missing_ok=True)


def verify_overlays_natively(host: NativeLoaderHost, profile: ClientProfile, payload: bytes,
                             reports: dict[str, dict[str, Any]], staging: Path) -> None:
    """Reads changed ship records back with the client's own FSD loader (as verify_types_natively), one read
    for all overlays."""
    samples = {overlay_id: overlay_sample(report) for overlay_id, report in reports.items()}
    keys = sorted({key for sample in samples.values() for key in sample})
    if not keys:
        return
    native = native_read(host, profile, "typedogma", payload, keys, staging)
    if not native.success:
        raise ToolError(f"native loader could not read the overlaid typedogma table: {native.error}")
    records = [(int(probe.get("key")), {int(entry["attributeID"]): entry["value"]
                                        for entry in ((probe.get("value") or {}).get("dogmaAttributes") or [])})
               for probe in native.probes]
    for overlay_id, sample in samples.items():
        if not sample:
            continue
        check_overlay_records([(key, values) for key, values in records if key in sample], reports[overlay_id],
                              "native read of typedogma", overlay_id)
        reports[overlay_id]["nativeCheck"] = f"{len(sample)} ship records read back by the client loader"


def verify_overlays_offline(payload: bytes, reports: dict[str, dict[str, Any]]) -> None:
    """Same samples and ToolError messages as verify_overlays_natively, read with read_dogma_attributes."""
    body = payload[32:]
    for overlay_id, report in reports.items():
        sample = overlay_sample(report)
        if not sample:
            continue
        check_overlay_records([(key, read_dogma_attributes(body, key) or {}) for key in sample], report,
                              "read of typedogma", overlay_id)
        report["nativeCheck"] = f"{len(sample)} ship records read back in Python"


def overlay_sample(report: dict[str, Any]) -> list[int]:
    changed = report.get("changedTypeIDs") or []
    return sorted({*changed[:SMB_NATIVE_PROBES], *(key for key in (24700, 28606) if key in changed)})


def check_overlay_records(records: list[tuple[int, dict[int, float]]], report: dict[str, Any], label: str,
                          overlay_id: str = SMB_OVERLAY_ID) -> None:
    flags, size = OVERLAYS[overlay_id]["flags"], OVERLAYS[overlay_id]["size"]
    expected = {int(key): value for key, value in report["examples"].items()}
    for key, values in records:
        if any(values.get(flag) != 1.0 for flag in flags) or values.get(size) is None:
            shown = " ".join(f"{attribute}={values.get(attribute)}" for attribute in (*flags, size))
            raise ToolError(f"{label} {key}: {shown}")
        if key in expected and values[size] != expected[key]:
            raise ToolError(f"{label} {key}: {size}={values[size]} != {expected[key]}")


def allocate_messages(index: ResourceIndex, count: int) -> list[int]:
    used = used_message_ids(index)
    result: list[int] = []
    for value in MESSAGE_RANGE:
        if value not in used:
            result.append(value)
            if len(result) == count:
                return result
    raise ToolError("localization message ID range exhausted")


def verify_types_natively(host: NativeLoaderHost, profile: ClientProfile, payload: bytes,
                          requests: list[ItemCloneRequest], staging: Path) -> list[str]:
    """Reads the compiled types table back with the client's own FSD loader and checks every custom record."""
    market_sources = sorted({request.source_type_id for request in requests if request.market_group_id is not None})
    keys = [request.target_type_id for request in requests] + market_sources
    report = native_read(host, profile, "types", payload, keys, staging)
    if not report.success:
        raise ToolError(f"native loader could not read the compiled types table: {report.error}")
    records = {probe.get("key"): probe.get("value") or {} for probe in report.probes}
    without_market = [request for request in requests if request.market_group_id is not None
                      and records.get(request.source_type_id, {}).get("marketGroupID") is None]
    if without_market:
        raise ToolError("; ".join(f"type {request.target_type_id}: overrides.marketGroupID {request.market_group_id}, "
                                  f"but the source type {request.source_type_id} has no market group"
                                  for request in without_market)
                        + " - pick a source that has one (the encoder can only change a market group the source carries)")
    warnings: list[str] = []
    for request in requests:
        record = records.get(request.target_type_id, {})
        expected = {
            "typeID": request.target_type_id,
            "typeNameID": request.name_message_id,
            **{key: value for key, value in request.field_overrides.items() if key in NATIVE_FIELD_CHECKS},
        }
        if request.market_group_id is not None:
            expected["marketGroupID"] = request.market_group_id
        actual = {key: record.get(key) for key in expected}
        if actual != expected:
            raise ToolError(f"native read of type {request.target_type_id}: {actual} != {expected}")
        if record.get("iconID") is None:
            if request.custom_icon_file:
                raise ToolError(f"source {request.source_type_id} has no iconID; a custom icon needs one "
                                f"(type {request.target_type_id})")
            warnings.append(f"type {request.target_type_id}: source has no iconID, the client keeps the "
                            f"source's look (graphicID {record.get('graphicID')})")
        elif request.icon_id == 0:
            raise ToolError(f"type {request.target_type_id}: overrides.iconID is null, but source "
                            f"{request.source_type_id} has iconID {record.get('iconID')} (null is only for a "
                            f"source without one)")
        elif record.get("iconID") != request.icon_id:
            raise ToolError(f"native read of type {request.target_type_id}: iconID {record.get('iconID')}")
    return warnings


def verify_icons_natively(host: NativeLoaderHost, profile: ClientProfile, payload: bytes,
                          requests: list[ItemCloneRequest], staging: Path) -> None:
    """Reads the new iconids records back with the client's FSD loader: iconFile = the new logical path."""
    custom = [request for request in requests if request.custom_icon_file]
    if not custom:
        return
    report = native_read(host, profile, "iconids", payload, [request.icon_id for request in custom], staging)
    if not report.success:
        raise ToolError(f"native loader could not read the compiled iconids table: {report.error}")
    for request in custom:
        record = next((probe.get("value") for probe in report.probes if probe.get("key") == request.icon_id), None)
        if (record or {}).get("iconFile") != request.custom_icon_file:
            raise ToolError(f"native read of icon {request.icon_id}: iconFile {(record or {}).get('iconFile')!r}")


def require_dogma_attributes(dogma_payload: bytes, requests: list[ItemCloneRequest]) -> None:
    """dogma.attributes may only change attributes the source's typeDogma record carries (_patch_dogma
    raises CfsdEncodingError otherwise); refused up front with a readable message."""
    body = dogma_payload[32:]
    problems: list[str] = []
    for request in requests:
        if not request.dogma_overrides:
            continue
        present = read_dogma_attributes(body, request.source_type_id) or {}
        missing = sorted(set(request.dogma_overrides) - set(present))
        if missing:
            problems.append(f"type {request.target_type_id}: dogma.attributes {', '.join(map(str, missing))} not on "
                            f"source {request.source_type_id}")
    if problems:
        raise ToolError("; ".join(problems) + " - only attributes the source record carries can be overridden")


def require_new_dogma_effects(dogma_payload: bytes, requests: list[ItemCloneRequest]) -> None:
    """dogma.effects may only add effects the source's typeDogma record does not carry yet."""
    body = dogma_payload[32:]
    problems: list[str] = []
    for request in requests:
        if not request.dogma_effects:
            continue
        present = {effect_id for effect_id, _default in read_dogma_effects(body, request.source_type_id) or []}
        carried = sorted(set(request.dogma_effects) & present)
        if carried:
            problems.append(f"type {request.target_type_id}: dogma.effects {', '.join(map(str, carried))} already on "
                            f"source {request.source_type_id}")
    if problems:
        raise ToolError("; ".join(problems))


def verify_dogma_effects_natively(host: NativeLoaderHost, profile: ClientProfile, payload: bytes,
                                  requests: list[ItemCloneRequest], staging: Path) -> None:
    """Reads the clones with dogma.effects back with the client's FSD loader: their effects are the source's
    effects plus the added ones."""
    added = [request for request in requests if request.dogma_effects]
    if not added:
        return
    keys = sorted({key for request in added for key in (request.source_type_id, request.target_type_id)})
    report = native_read(host, profile, "typedogma", payload, keys, staging)
    if not report.success:
        raise ToolError(f"native loader could not read the compiled typedogma table: {report.error}")
    effects = {
        probe.get("key"): {int(entry["effectID"]) for entry in (probe.get("value") or {}).get("dogmaEffects") or []}
        for probe in report.probes
    }
    for request in added:
        expected = effects.get(request.source_type_id, set()) | set(request.dogma_effects)
        actual = effects.get(request.target_type_id, set())
        if actual != expected:
            raise ToolError(f"native read of typedogma {request.target_type_id}: effects {sorted(actual)} != "
                            f"{sorted(expected)}")


def check_dogma_overrides(dogma_payload: bytes, requests: list[ItemCloneRequest]) -> None:
    """Self-check after compiling: every override and added effect reads back from the result as planned."""
    body = dogma_payload[32:]
    for request in requests:
        if request.dogma_effects:
            source = {effect_id for effect_id, _default in read_dogma_effects(body, request.source_type_id) or []}
            target = {effect_id for effect_id, _default in read_dogma_effects(body, request.target_type_id) or []}
            if target != source | set(request.dogma_effects):
                raise ToolError(f"typeDogma read-back of type {request.target_type_id}: effects {sorted(target)}, "
                                f"planned {sorted(source | set(request.dogma_effects))}")
        if not request.dogma_overrides:
            continue
        values = read_dogma_attributes(body, request.target_type_id) or {}
        for attribute_id, value in request.dogma_overrides.items():
            if values.get(attribute_id) != value:
                raise ToolError(f"typeDogma read-back of type {request.target_type_id}: attribute {attribute_id} = "
                                f"{values.get(attribute_id)}, planned {value}")


def require_icon_ids(iconids_payload: bytes, icons: list[dict[str, Any]]) -> None:
    """templateIconID must be a client iconids record, the new iconID must not be one yet."""
    body = iconids_payload[32:]
    for icon in icons:
        if not body_contains_root_key(body, icon["templateIconID"], ICONIDS_STRIDE):
            raise ToolError(f"icon {icon['iconID']}: templateIconID {icon['templateIconID']} is not in the client's iconids")
        if body_contains_root_key(body, icon["iconID"], ICONIDS_STRIDE):
            raise ToolError(f"icon {icon['iconID']} already in the client (status?)")


def icon_logical_path(icon_id: int) -> str:
    return ICON_LOGICAL.format(icon_id=icon_id)


def icon_resources(
    index: ResourceIndex, icons: list[dict[str, Any]]
) -> tuple[dict[str, bytes], dict[str, ResourceRecord | None], list[dict[str, Any]]]:
    """The PNG of every icon as a new ResFiles payload (no original record: content_path derives the
    prefix from the logical path, render_updated_files appends a line to resfileindex.txt only)."""
    payloads: dict[str, bytes] = {}
    originals: dict[str, ResourceRecord | None] = {}
    entries: list[dict[str, Any]] = []
    for icon in icons:
        logical = icon_logical_path(icon["iconID"])
        if index.get(logical):
            raise ToolError(f"{logical} is already in the client index (status?)")
        payloads[logical] = icon["payload"]
        originals[logical] = None
        entries.append({"iconID": icon["iconID"], "templateIconID": icon["templateIconID"], "packID": icon["packID"],
                        "file": icon["file"], "sha256": icon["sha256"], "logical": logical})
    return payloads, originals, entries


def stage_payloads(
    index: ResourceIndex, payloads: dict[str, bytes], originals: dict[str, ResourceRecord | None], staging: Path
) -> tuple[dict[str, ResourceRecord], dict[Path, bytes]]:
    """Writes every payload under staging/ResFiles and the updated index files under staging/tq."""
    replacements: dict[str, ResourceRecord] = {}
    for logical, payload in payloads.items():
        record = ResourceRecord(
            logical, content_path(logical, payload, originals[logical]), md5_bytes(payload), len(payload), len(payload)
        )
        replacements[logical] = record
        target = staging / "ResFiles" / Path(record.hashed_path)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(payload)
    index_outputs = index.render_updated_files(replacements)
    for path, payload in index_outputs.items():
        (staging / "tq").mkdir(exist_ok=True)
        (staging / "tq" / path.name).write_bytes(payload)
    return replacements, index_outputs


def require_dogma_sources(
    dogma_payload: bytes,
    requests: list[ItemCloneRequest],
    has_record: Callable[[bytes, int, int], bool] = contains_root_key,
) -> None:
    """compile_tables clones the typedogma record of every source; a source without one makes the
    clone raise a KeyError. Refuse such a pack up front, by name."""
    missing = sorted({
        request.source_type_id for request in requests
        if not has_record(dogma_payload, request.source_type_id, TYPEDOGMA_STRIDE)
    })
    if missing:
        raise ToolError(
            "; ".join(f"source {type_id} has no typeDogma record" for type_id in missing)
            + " - the client encoder cannot clone it; use a source type with a dogma record"
        )


def item_description(pack_id: str, entry: dict[str, Any], name: str) -> str:
    """overrides.description if the pack has one, else the generic text."""
    description = entry.get("overrides", {}).get("description")
    if description:
        return str(description)
    return f"{name}. Custom type {entry['typeID']} (customTypes pack {pack_id})."


def market_group_override(overrides: dict[str, Any]) -> int | None:
    value = overrides.get("marketGroupID")
    return None if value is None else int(value)


def default_sde_dir(build: int) -> Path:
    return SDE_ROOT / f"eve-online-static-data-{build}-jsonl"


def python27_path(explicit: Path | None = None) -> Path:
    if explicit:
        return Path(explicit)
    configured = os.environ.get(PYTHON27_ENV)
    return Path(configured) if configured else DEFAULT_PYTHON27


def native_check_mode(requested: str = "auto", os_name: str = os.name) -> str:
    """'native' or 'offline'; 'auto' is native only on Windows."""
    if requested not in CHECK_MODES:
        raise ToolError(f"check mode {requested!r} is not one of {', '.join(CHECK_MODES)}")
    if requested == "auto":
        return "native" if os_name == "nt" else "offline"
    return requested


def supported_profile(index: ResourceIndex, profiles_dir: Path = PROFILES_DIR) -> ClientProfile:
    """The discovered item-table profile of the client; refuses a build without a matching stored profile."""
    profile = discover(index.client_root, index)
    try:
        require_supported(profile, profiles_dir)
    except ProfileError as error:
        raise ToolError(str(error)) from error
    return profile


def build_plan(
    client: Path,
    pack_paths: list[Path],
    staging: Path,
    skip_proof: bool,
    overlay: dict[str, Any] | list[dict[str, Any]] | None = None,
    sde_dir: Path | None = None,
    python27: Path | None = None,
    profiles_dir: Path = PROFILES_DIR,
    check: str = "native",
) -> dict[str, Any]:
    started = time.perf_counter()
    timings: dict[str, float] = {}
    native = native_check_mode(check) == "native" and not skip_proof
    index = ResourceIndex.load(client)
    profile = supported_profile(index, profiles_dir)
    host = NativeLoaderHost(profile.bin_root, python27_path(python27)) if native else None
    sde_dir = sde_dir or default_sde_dir(profile.build)
    packs = load_packs(pack_paths)
    pack_label = "+".join(packs["packIDs"] + [entry["packID"] for entry in overlay_pack_entries(overlay)])

    types = packs["types"]
    icons_by_id = {icon["iconID"]: icon for icon in packs["icons"]}
    messages = allocate_messages(index, 2 * len(types))
    items: list[LocalizedItem] = []
    requests: list[ItemCloneRequest] = []
    for position, (pack_id, entry) in enumerate(types):
        overrides = entry.get("overrides", {})
        if "iconID" not in overrides:
            raise ToolError(f"type {entry['typeID']}: overrides.iconID is required by this tool "
                            f"(null only for a source without an iconID)")
        icon = icons_by_id.get(overrides["iconID"])
        name = str(overrides.get("name") or f"Custom type {entry['typeID']}")
        item = LocalizedItem(name=name, description=item_description(pack_id, entry, name),
                             name_message_id=messages[2 * position], description_message_id=messages[2 * position + 1],
                             translations=dict(overrides.get("translations", {})))
        field_overrides: dict[str, Any] = {}
        if overrides.get("groupID") is not None:
            field_overrides["groupID"] = int(overrides["groupID"])
        if overrides.get("basePrice") is not None:
            field_overrides["basePrice"] = float(overrides["basePrice"])
        for key in NUMERIC_FIELD_OVERRIDES:
            if key in overrides:
                field_overrides[key] = float(overrides[key])
        dogma_overrides = {int(key): float(value)
                           for key, value in entry.get("dogma", {}).get("attributes", {}).items()}
        items.append(item)
        requests.append(
            ItemCloneRequest(
                source_type_id=int(entry["sourceTypeID"]),
                target_type_id=int(entry["typeID"]),
                name_message_id=item.name_message_id,
                description_message_id=item.description_message_id,
                icon_id=0 if overrides["iconID"] is None else int(overrides["iconID"]),
                market_group_id=market_group_override(overrides),
                published=bool(overrides.get("published", True)),
                source_icon_id=icon["templateIconID"] if icon else None,
                dogma_overrides=dogma_overrides,
                dogma_effects=tuple(sorted(int(effect_id) for effect_id in entry.get("dogma", {}).get("effects", []))),
                field_overrides=field_overrides,
                custom_icon_file=icon_logical_path(icon["iconID"]) if icon else None,
            )
        )

    dogma_client = profile.table("typedogma").resource_path.read_bytes()
    require_dogma_sources(dogma_client, requests)
    require_dogma_attributes(dogma_client, requests)
    require_new_dogma_effects(dogma_client, requests)
    if packs["icons"]:
        require_icon_ids(profile.table("iconids").resource_path.read_bytes(), packs["icons"])
    phase = time.perf_counter()
    try:
        compiled = compile_items(profile, requests)
    except CfsdEncodingError as error:
        raise ToolError(f"the item encoder refused the pack: {error}") from error
    except KeyError as error:
        raise ToolError(f"item encoder: {error} - the type is already in the client data (status?)") from error
    check_dogma_overrides(compiled.resources["typedogma"], requests)
    timings["encoder"] = time.perf_counter() - phase

    staging.mkdir(parents=True, exist_ok=False)
    phase = time.perf_counter()
    warnings = verify_types_natively(host, profile, compiled.resources["types"], requests, staging) if native else []
    if native:
        verify_dogma_effects_natively(host, profile, compiled.resources["typedogma"], requests, staging)
    if native and "iconids" in compiled.resources:
        verify_icons_natively(host, profile, compiled.resources["iconids"], requests, staging)
    timings["nativeCheck"] = time.perf_counter() - phase

    phase = time.perf_counter()
    overlay_reports = None
    if overlay:
        dogma_source = compiled.resources.get("typedogma") or profile.table("typedogma").resource_path.read_bytes()
        dogma_payload, overlay_reports = apply_dogma_overlays(dogma_source, overlay, sde_dir)
        if dogma_payload is not dogma_source:
            compiled.resources["typedogma"] = dogma_payload
            if skip_proof:
                for overlay_report in overlay_reports.values():
                    overlay_report["nativeCheck"] = "skipped (--skip-proof)"
            elif native:
                verify_overlays_natively(host, profile, dogma_payload, overlay_reports, staging)
            else:
                verify_overlays_offline(dogma_payload, overlay_reports)
    warnings.extend(smb_overlay_warnings(overlay_config(overlay, SMB_OVERLAY_ID)))
    timings["dogmaOverlays"] = time.perf_counter() - phase

    payloads: dict[str, bytes] = {}
    originals: dict[str, ResourceRecord | None] = {}
    for table_name, payload in compiled.resources.items():
        logical = profile.table(table_name).logical_path
        payloads[logical] = payload
        originals[logical] = index.require(logical)
    icon_payloads, icon_originals, icon_entries = icon_resources(index, packs["icons"])
    payloads.update(icon_payloads)
    originals.update(icon_originals)

    phase = time.perf_counter()
    client_languages: set[str] = set()
    for record in localization_records(index):
        payloads[record.logical_path] = patch_language_payload(index.read(record), items, client_languages)
        originals[record.logical_path] = record
    known_languages = {translation_key(language) for language in client_languages}
    unknown_languages = sorted({language for item in items for language in item.translations
                                if translation_key(language) not in known_languages})
    if unknown_languages:
        warnings.append(f"translations for languages the client does not have: {', '.join(unknown_languages)} "
                        f"(client: {', '.join(sorted(client_languages))})")
    timings["localization"] = time.perf_counter() - phase

    phase = time.perf_counter()
    blueprint_rows: list[dict[str, Any]] = []
    if packs["blueprints"]:
        original = index.require(BLUEPRINTS_LOGICAL)
        source = index.read(original)
        template = template_row(source, staging / "template.sqlite")
        (staging / "template.sqlite").unlink()
        blueprint_rows = [client_blueprint_row(template, entry) for entry in packs["blueprints"]]
        payloads[original.logical_path] = merge_blueprints(source, blueprint_rows, staging / "blueprints.static")
        originals[original.logical_path] = original
    timings["blueprints"] = time.perf_counter() - phase

    phase = time.perf_counter()
    replacements, index_outputs = stage_payloads(index, payloads, originals, staging)
    timings["indexes"] = time.perf_counter() - phase
    timings["total"] = time.perf_counter() - started

    summary = {
        "packID": pack_label,
        "packIDs": packs["packIDs"],
        "packs": packs["packs"] + overlay_pack_entries(overlay),
        "dogmaOverlays": overlay_reports or {},
        "client": str(index.client_root),
        "build": profile.build,
        "typeIDs": [request.target_type_id for request in requests],
        "sde": str(sde_dir) if overlay else None,
        "messageIDs": messages,
        "encoderSkippedTables": compiled.skipped_tables,
        "nativeCheck": ("skipped (--skip-proof)" if skip_proof
                        else "types read back by the client loader" if native else OFFLINE_CHECK_TEXT),
        "warnings": warnings,
        "replacements": {
            logical: {
                "from": originals[logical].hashed_path if originals[logical] else None,
                "to": record.hashed_path,
                "size": record.uncompressed_size,
            }
            for logical, record in sorted(replacements.items())
        },
        "indexSha256Before": {path.name: sha256_file(path) for path in index_outputs},
        "icons": icon_entries,
        "timings": {name: round(seconds, 3) for name, seconds in timings.items()},
        "blueprintRows": blueprint_rows,
    }
    (staging / "plan.json").write_text(json.dumps(summary, indent=2) + "\n", "utf-8")
    return {"summary": summary, "replacements": replacements, "index": index, "indexOutputs": index_outputs}


def client_running(os_name: str = os.name, proc_root: Path = Path("/proc"), run=subprocess.run) -> bool:
    """Windows: tasklist. Elsewhere: any /proc/<pid>/cmdline argument whose last path part (split on '/' and
    '\\') casefolds to exefile.exe, which covers the client under Wine or Proton."""
    if os_name == "nt":
        result = run(
            ["tasklist", "/FI", f"IMAGENAME eq {CLIENT_PROCESS}", "/NH"],
            capture_output=True, text=True, check=False,
        )
        return CLIENT_PROCESS.casefold() in result.stdout.casefold()
    try:
        entries = list(Path(proc_root).iterdir())
    except OSError:
        return False
    target = CLIENT_PROCESS.casefold()
    for entry in entries:
        if not entry.name.isdigit():
            continue
        try:
            arguments = (entry / "cmdline").read_bytes().split(b"\0")
        except OSError:
            continue
        for argument in arguments:
            text = argument.decode("utf-8", errors="replace")
            if re.split(r"[\\/]", text)[-1].casefold() == target:
                return True
    return False


def read_state(state_dir: Path) -> dict[str, Any] | None:
    path = state_dir / STATE_FILE
    return json.loads(path.read_text("utf-8")) if path.is_file() else None


def write_state(state_dir: Path, state: dict[str, Any]) -> None:
    state_dir.mkdir(parents=True, exist_ok=True)
    temporary = state_dir / (STATE_FILE + ".tmp")
    temporary.write_text(json.dumps(state, indent=2) + "\n", "utf-8")
    os.replace(temporary, state_dir / STATE_FILE)


def client_build(client: Path) -> int:
    try:
        return discover(Path(client)).build
    except (OSError, ValueError):
        return 0


def load_client_index(client: Path) -> ResourceIndex:
    try:
        return ResourceIndex.load(Path(client))
    except (OSError, ValueError) as error:
        raise ToolError(f"cannot read the client folder {client}: {error}") from error


def require_client_build(client: Path, profiles_dir: Path = PROFILES_DIR) -> int:
    """The build of a readable client with a stored profile; refuses before any state is touched."""
    index = load_client_index(client)
    try:
        profile = discover(index.client_root, index)
    except (OSError, ValueError) as error:
        raise ToolError(f"cannot read the item tables of {index.client_root}: {error}") from error
    if profile.build <= 0:
        raise ToolError(f"{index.tq_root / 'start.ini'} names no client build; check --client "
                        f"(or EVEJS_CLIENT_PATH) - nothing changed")
    try:
        require_supported(profile, profiles_dir)
    except ProfileError as error:
        raise ToolError(str(error)) from error
    return profile.build


def _positive_int(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def recorded_build(state_dir: Path, state: dict[str, Any]) -> int | None:
    """The client build of a state: its `build` field, else the build in the plan.json of its apply."""
    build = _positive_int(state.get("build"))
    if build:
        return build
    plan_path = state_dir / f"apply-{state.get('appliedAt')}" / "plan.json"
    try:
        planned = json.loads(plan_path.read_text("utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(planned, dict) or planned.get("client") != state.get("client"):
        return None
    return _positive_int(planned.get("build"))


def state_with_build(state_dir: Path, state: dict[str, Any] | None) -> dict[str, Any] | None:
    """The state with its client build filled in; an active state of an unknown build is refused,
    with --force too: its backup may hold the index of another build."""
    if not state:
        return state
    build = recorded_build(state_dir, state)
    if build:
        return {**state, "build": build}
    if state.get("status") in ACTIVE_STATUSES:
        raise ToolError(
            f"{state_dir / STATE_FILE} records no client build (written by an older version of this tool) and "
            f"its plan.json is gone, so its backup may belong to another build - nothing changed (not even with "
            f"--force). If the client was updated since that apply, rename it to state.<old build>.json; if not, "
            f"add \"build\": <client build> to it."
        )
    return state


def other_build_state(state: dict[str, Any] | None, build: int) -> bool:
    """True when the state was written for another client build or for an unknown one."""
    return bool(state) and state.get("build") != build


def archive_state(state_dir: Path, state: dict[str, Any]) -> Path:
    """Moves state.json aside as state.<build>.json; the backups it names stay where they are."""
    label = state.get("build") or "unknown"
    target = state_dir / f"state.{label}.json"
    if target.exists():
        target = state_dir / f"state.{label}-{now_stamp()}.json"
    os.replace(state_dir / STATE_FILE, target)
    return target


def replace_file(target: Path, payload: bytes) -> None:
    temporary = target.with_name(target.name + ".customtypes.tmp")
    temporary.write_bytes(payload)
    os.replace(temporary, target)


def now_stamp() -> str:
    return datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")


def command_plan(args: argparse.Namespace) -> int:
    staging = args.state_dir / f"plan-{now_stamp()}"
    build = require_client_build(args.client, args.profiles_dir)
    state = read_state(args.state_dir)
    if state and not recorded_build(args.state_dir, state) and state.get("status") in ACTIVE_STATUSES:
        print(f"Note: {args.state_dir / STATE_FILE} records no client build; `apply` and `rollback` refuse it "
              f"until it is renamed to state.<old build>.json or given a \"build\" field.")
    elif other_build_state(state_with_build(args.state_dir, state), build):
        label = recorded_build(args.state_dir, state) or "unknown"
        print(f"Note: {args.state_dir / STATE_FILE} belongs to client build {label}; `apply` moves it to "
              f"state.{label}.json and starts a fresh state.")
    elif state and state.get("status") == "applied":
        print("Note: a previous apply is active. `plan` reads the CURRENT client index, so it refuses the "
              "types applied already; `apply` rolls the previous apply back first (README, Re-apply).")
    plan = build_plan(args.client, args.pack, staging, args.skip_proof,
                      load_overlay_list(args.dogma_overlays, print), args.sde, args.python27, args.profiles_dir,
                      native_check_mode(args.check))
    printed = {key: value for key, value in plan["summary"].items() if key != "blueprintRows"}
    printed["dogmaOverlays"] = {
        name: {key: value for key, value in report.items() if key != "changedTypeIDs"}
        for name, report in printed["dogmaOverlays"].items()
    }
    print(json.dumps(printed, indent=2))
    shutil.rmtree(staging / "ResFiles", ignore_errors=True)
    print(f"Plan in {staging} - nothing written to the client.")
    return 0


def index_as_applied(state: dict[str, Any]) -> bool:
    tq_root = Path(state["tqRoot"])
    return all(
        (tq_root / name).is_file() and sha256_file(tq_root / name) == digests.get("appliedSha256")
        for name, digests in state["indexFiles"].items()
    )


def command_apply(args: argparse.Namespace) -> int:
    """Re-apply = rollback, then a fresh apply (the encoder and blueprints.static refuse a type or a
    blueprint that is already in the client data, so an in-place rewrite is not possible). The same
    pack files on an unchanged index written by the same client data format: nothing to do."""
    build = require_client_build(args.client, args.profiles_dir)
    state = state_with_build(args.state_dir, read_state(args.state_dir))
    if other_build_state(state, build):
        archived = archive_state(args.state_dir, state)
        print(f"The state of client build {state.get('build') or 'unknown'} was moved to {archived}; "
              f"client build {build} starts fresh.")
        state = None
    if state and state.get("status") == "applying":
        raise ToolError(f"the apply at {state['appliedAt']} was interrupted - run `rollback --force` first")
    if state and state.get("status") == "applied":
        if not state.get("tqRoot") or not isinstance(state.get("indexFiles"), dict):
            raise ToolError(f"{args.state_dir / STATE_FILE} records an apply without its client index files, so it "
                            f"cannot be rolled back; move it aside and verify the client files in the EVE launcher "
                            f"before applying again")
        packs = load_packs(args.pack)["packs"] + overlay_pack_entries(load_overlay_list(args.dogma_overlays, print))
        if (same_packs(state, packs) and index_as_applied(state)
                and state.get("clientDataFormat", 1) == CLIENT_DATA_FORMAT):
            print(f"Already applied at {state['appliedAt']} from the same pack files "
                  f"({', '.join(entry['packID'] for entry in packs)}); nothing to do.")
            return 0
        print(f"Re-apply: rolling back the apply of {state.get('packID')} at {state['appliedAt']} first.")
        command_rollback(args)
    return apply_fresh(args)


def applying_state(stamp: str, plan: dict[str, Any], index: ResourceIndex, backup: Path,
                   index_files: dict[str, dict[str, str]], created: list[str]) -> dict[str, Any]:
    """The state written before the first client file changes; `created` and `index_files` fill in later."""
    return {
        "status": "applying",
        "appliedAt": stamp,
        "build": plan["summary"]["build"],
        "clientDataFormat": CLIENT_DATA_FORMAT,
        "client": str(index.client_root),
        "tqRoot": str(index.tq_root),
        "backupDir": str(backup),
        "indexFiles": index_files,
        "plannedPayloads": [
            str(index.client_root / "ResFiles" / Path(record.hashed_path))
            for record in plan["replacements"].values()
            if not (index.client_root / "ResFiles" / Path(record.hashed_path)).exists()
        ],
        "createdPayloads": created,
        **{key: plan["summary"][key] for key in ("packID", "packIDs", "packs", "typeIDs", "messageIDs",
                                                 "replacements")},
    }


def apply_fresh(args: argparse.Namespace) -> int:
    if client_running():
        raise ToolError(f"close the EVE client ({CLIENT_PROCESS}) first")
    stamp = now_stamp()
    plan = build_plan(args.client, args.pack, args.state_dir / f"apply-{stamp}", args.skip_proof,
                      load_overlay_list(args.dogma_overlays, print), args.sde, args.python27, args.profiles_dir,
                      native_check_mode(args.check))
    index: ResourceIndex = plan["index"]
    for path, digest in plan["summary"]["indexSha256Before"].items():
        if sha256_file(index.tq_root / path) != digest:
            raise ToolError(f"{path} changed while planning - retry")

    backup = args.state_dir / f"backup-{stamp}"
    backup.mkdir(parents=True, exist_ok=False)
    index_files: dict[str, dict[str, str]] = {}
    for path in plan["indexOutputs"]:
        shutil.copy2(path, backup / path.name)
        if sha256_file(backup / path.name) != plan["summary"]["indexSha256Before"][path.name]:
            raise ToolError(f"backup of {path.name} does not match the original - nothing written")
        index_files[path.name] = {"originalSha256": plan["summary"]["indexSha256Before"][path.name]}

    created: list[str] = []
    written_index: list[Path] = []
    state = applying_state(stamp, plan, index, backup, index_files, created)
    write_state(args.state_dir, state)
    try:
        for record in plan["replacements"].values():
            target = index.client_root / "ResFiles" / Path(record.hashed_path)
            if target.exists():
                if md5_bytes(target.read_bytes()) != record.md5:
                    raise ToolError(f"content-addressed payload collision: {target}")
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            payload = (args.state_dir / f"apply-{stamp}" / "ResFiles" / Path(record.hashed_path)).read_bytes()
            replace_file(target, payload)
            created.append(str(target))
        for path, payload in plan["indexOutputs"].items():
            replace_file(path, payload)
            written_index.append(path)
            index_files[path.name]["appliedSha256"] = sha256_file(path)
    except Exception:
        for path in written_index:
            shutil.copyfile(backup / path.name, path)
        for name in created:
            Path(name).unlink(missing_ok=True)
        state["status"] = "failed"
        write_state(args.state_dir, state)
        raise

    state["status"] = "applied"
    write_state(args.state_dir, state)
    shutil.rmtree(args.state_dir / f"apply-{stamp}" / "ResFiles", ignore_errors=True)
    print(f"Applied packs {plan['summary']['packID']}: {len(plan['replacements'])} resources, "
          f"{len(created)} new payload files, index backup in {backup}.")
    print("Timings (s): " + json.dumps(plan["summary"]["timings"]))
    return 0


def command_rollback(args: argparse.Namespace) -> int:
    state = read_state(args.state_dir)
    if not state or state.get("status") not in ("applied", "applying"):
        raise ToolError("nothing applied (no active state)")
    state = state_with_build(args.state_dir, state)
    if state["status"] == "applying" and not args.force:
        raise ToolError("the last apply was interrupted; `rollback --force` restores the backed-up index")
    current_build = client_build(Path(state["client"]))
    if other_build_state(state, current_build):
        raise ToolError(f"the state belongs to client build {state['build']}, the client is build {current_build}: its "
                        f"backup would put an old index on the new client (not even with --force). The client update "
                        f"already replaced the applied files; `apply` moves this state aside.")
    if client_running():
        raise ToolError(f"close the EVE client ({CLIENT_PROCESS}) first")
    tq_root = Path(state["tqRoot"])
    backup = Path(state["backupDir"])
    drifted = [
        name for name, digests in state["indexFiles"].items()
        if not (tq_root / name).is_file() or sha256_file(tq_root / name) != digests.get("appliedSha256")
    ]
    if drifted and not args.force:
        raise ToolError(
            "these index files changed after apply (client update, launcher repair, another tool): "
            + ", ".join(drifted) + ". Restoring the backup would undo that change; use --force only if you are sure."
        )
    for name, digests in state["indexFiles"].items():
        if sha256_file(backup / name) != digests["originalSha256"]:
            raise ToolError(f"backup {backup / name} is damaged - nothing restored")
    for name in state["indexFiles"]:
        replace_file(tq_root / name, (backup / name).read_bytes())
    restored = ResourceIndex.load(Path(state["client"]))
    referenced = {
        str(Path(state["client"]) / "ResFiles" / Path(record.hashed_path)).casefold() for record in restored.records
    }
    removed = 0
    for name in dict.fromkeys([*state["createdPayloads"], *state.get("plannedPayloads", [])]):
        if name.casefold() not in referenced and Path(name).is_file():
            Path(name).unlink()
            removed += 1
    state["status"] = "rolled_back"
    state["rolledBackAt"] = now_stamp()
    write_state(args.state_dir, state)
    print(f"Rolled back packs {state.get('packID')}: index restored from {backup}, {removed} payload files removed.")
    return 0


def index_as_original(state: dict[str, Any]) -> bool:
    """True when every index file holds its content from before the apply again (a client repair undid it)."""
    tq_root = Path(state["tqRoot"])
    return all(
        (tq_root / name).is_file() and sha256_file(tq_root / name) == digests.get("originalSha256")
        for name, digests in state["indexFiles"].items()
    )


def _pack_key(entries: list[dict[str, Any]]) -> list[tuple[Any, Any, Any]]:
    """An overlay applied by a tool that wrote another 908 keeps its file sha, so the format tag is compared too."""
    return sorted((entry.get("packID"), entry.get("sha256"), entry.get("overlayFormat") or "") for entry in entries)


def _without_overlay(entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [entry for entry in entries if entry.get("packID") not in OVERLAY_IDS]


def client_data_fingerprint(entries: list[dict[str, Any]], data_format: int) -> str | None:
    """sha256 hex of the format and every pack file name with its sha256, sorted by file name; overlay
    entries are left out. State files keep full paths, often from another computer, so only the name counts."""
    lines = []
    for entry in _without_overlay(entries):
        if not entry.get("file") or not entry.get("sha256"):
            return None
        lines.append((PureWindowsPath(str(entry["file"])).name, str(entry["sha256"])))
    text = FINGERPRINT_HEADER.format(format=data_format) + "".join(f"{name}:{sha}\n" for name, sha in sorted(lines))
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def code_of(fingerprint: str | None) -> str | None:
    return CODE_PREFIX + fingerprint[:CODE_LENGTH] if fingerprint else None


def pack_changes(stored: list[dict[str, Any]], current: list[dict[str, Any]]) -> dict[str, list[str]]:
    """packIDs added, removed and changed (same packID, other sha256) from the stored packs to the current ones."""
    before = {entry.get("packID"): entry.get("sha256") for entry in _without_overlay(stored)}
    after = {entry.get("packID"): entry.get("sha256") for entry in _without_overlay(current)}
    return {
        "added": sorted(str(pack_id) for pack_id in after if pack_id not in before),
        "removed": sorted(str(pack_id) for pack_id in before if pack_id not in after),
        "changed": sorted(str(pack_id) for pack_id in after if pack_id in before and before[pack_id] != after[pack_id]),
    }


def is_default_state_dir(state_dir: Path) -> bool:
    try:
        return Path(state_dir).resolve() == DEFAULT_STATE_DIR.resolve()
    except OSError:
        return False


def launcher_state(client: Path | None, packs: list[dict[str, Any]] | None) -> dict[str, Any] | None:
    """The state of the launcher package in the client folder when it has client data applied, else None."""
    if not client:
        return None
    try:
        state = read_state(Path(client) / LAUNCHER_STATE_RELATIVE)
    except (OSError, ValueError):
        return None
    if not isinstance(state, dict) or state.get("status") not in ACTIVE_STATUSES:
        return None
    stored = state_packs(state)
    data_format = state.get("clientDataFormat", 1)
    return {
        "code": code_of(client_data_fingerprint(stored, data_format)),
        "upToDate": state.get("status") == "applied" and packs is not None and data_format == CLIENT_DATA_FORMAT
        and _pack_key(_without_overlay(stored)) == _pack_key(packs),
    }


def status_report(args: argparse.Namespace) -> dict[str, Any]:
    """The state compared with the client, the pack files and the overlay file, for the launcher helper."""
    state = read_state(args.state_dir)
    client = args.client or (Path(state["client"]) if state and state.get("client") else None)
    build, profile_known, problem = 0, False, None
    if client:
        try:
            build = require_client_build(Path(client), args.profiles_dir)
            profile_known = True
        except ToolError as error:
            build, problem = client_build(Path(client)), str(error)
    else:
        problem = "no client folder (--client or EVEJS_CLIENT_PATH)"
    status = state.get("status") if state else None
    applied = status == "applied" and bool(state.get("tqRoot")) and isinstance(state.get("indexFiles"), dict)
    stored = state_packs(state) if state else []
    try:
        overlay = overlay_pack_entries(load_overlay_list(args.dogma_overlays))
        packs = load_packs(args.pack or default_pack_paths())["packs"]
        packs_problem = None
    except ToolError as error:
        overlay, packs, packs_problem = None, None, str(error)
    state_format = state.get("clientDataFormat", 1) if state else None
    fingerprint = client_data_fingerprint(packs, CLIENT_DATA_FORMAT) if packs is not None else None
    applied_fingerprint = client_data_fingerprint(stored, state_format) if state else None
    changes = pack_changes(stored, packs) if applied and packs is not None else {"added": [], "removed": [], "changed": []}
    report = {
        "applied": applied,
        "status": status,
        "build": build,
        "stateBuild": recorded_build(args.state_dir, state) if state else None,
        "profileKnown": profile_known,
        "problem": problem,
        "indexMatches": applied and index_as_applied(state),
        "indexOriginal": applied and index_as_original(state),
        "packsMatch": applied and packs is not None
        and _pack_key(_without_overlay(stored)) == _pack_key(packs),
        "overlayMatches": applied and overlay is not None
        and _pack_key([entry for entry in stored if entry.get("packID") in OVERLAY_IDS]) == _pack_key(overlay),
        "packsProblem": packs_problem,
        "stateDir": str(args.state_dir),
        "clientDataFormat": CLIENT_DATA_FORMAT,
        "stateClientDataFormat": state_format,
        "formatMatches": applied and state_format == CLIENT_DATA_FORMAT,
        "packsFingerprint": fingerprint,
        "packsCode": code_of(fingerprint),
        "appliedPacksCode": code_of(applied_fingerprint),
        "packCount": len(packs) if packs is not None else None,
        "packsAdded": changes["added"],
        "packsRemoved": changes["removed"],
        "packsChanged": changes["changed"],
        "launcher": launcher_state(client, packs) if is_default_state_dir(args.state_dir) else None,
    }
    report["verdict"] = verdict_of(report)
    return report


def verdict_of(report: dict[str, Any]) -> str:
    """One word for the state of the client data, checked in this order; VERDICT_EXIT maps it to an exit code."""
    if report.get("launcher"):
        return "managedByLauncher"
    if report.get("packsProblem"):
        return "packsUnreadable"
    if not report.get("profileKnown"):
        return "unknownBuild"
    if report.get("status") == "applying" and report.get("stateBuild") == report.get("build"):
        return "interrupted"
    if report.get("status") in ACTIVE_STATUSES and report.get("stateBuild") != report.get("build"):
        return "otherBuild"
    if not report.get("applied"):
        return "notApplied"
    if not report.get("indexMatches"):
        return "indexChanged"
    if not (report.get("packsMatch") and report.get("overlayMatches") and report.get("formatMatches")):
        return "stale"
    return "upToDate"


def _names(pack_ids: list[str]) -> str:
    shown = ", ".join(pack_ids[:VERDICT_LIST_LIMIT])
    hidden = len(pack_ids) - VERDICT_LIST_LIMIT
    return f"{shown} +{hidden} more" if hidden > 0 else shown


def _stale_parts(report: dict[str, Any]) -> list[str]:
    parts = []
    added, changed, removed = report.get("packsAdded") or [], report.get("packsChanged") or [], report.get("packsRemoved") or []
    if added:
        parts.append(f"{len(added)} new pack{'s' if len(added) != 1 else ''} ({_names(added)})")
    if changed:
        parts.append(f"{len(changed)} changed ({_names(changed)})")
    if removed:
        parts.append(f"{len(removed)} removed ({_names(removed)})")
    if not report.get("packsMatch") and not parts:
        parts.append("the pack files changed")
    if not report.get("overlayMatches"):
        parts.append("the ship bay overlays changed")
    if not report.get("formatMatches"):
        parts.append("the client data tool changed")
    return parts


def verdict_text(report: dict[str, Any], os_name: str = os.name) -> str:
    """One English sentence for a player: what the client data is and what to do."""
    verdict = report.get("verdict") or verdict_of(report)
    code = report.get("packsCode") or "unknown"
    if os_name == "nt":
        rerun = "Open cmd in this folder and run: ApplyClientData.bat rollback --force, then double-click again."
    else:
        rerun = ("Open a terminal in this folder and run: bash apply-client-data.sh rollback --force, then "
                 "bash apply-client-data.sh apply --client <EVE folder>.")
    if verdict == "managedByLauncher":
        launcher = report.get("launcher") or {}
        freshness = "up to date" if launcher.get("upToDate") else "updated before the next Play"
        return (f"This EVE client's custom item data is managed by the launcher package '{LAUNCHER_PACKAGE_NAME}' "
                f"(code {launcher.get('code') or 'unknown'}, {freshness}). Start the game from the EveJS launcher.")
    if verdict == "packsUnreadable":
        return f"The pack files cannot be read: {report.get('packsProblem')}"
    if verdict == "unknownBuild":
        if report.get("build"):
            return (f"EVE client build {report['build']} is not supported by this Custom Types version; update Custom "
                    f"Types or play without custom items.")
        return f"The EVE client folder cannot be used: {report.get('problem')}"
    if verdict == "interrupted":
        return f"The last apply was interrupted. {rerun}"
    if verdict == "otherBuild":
        return (f"The EVE client was updated (build {report.get('stateBuild') or 'unknown'} -> {report.get('build')}); "
                f"the custom item data is applied again.")
    if verdict == "indexChanged":
        return f"The EVE client files changed after the last apply (client repair or another tool). {rerun}"
    if verdict == "notApplied":
        return (f"No custom item data is applied to this client yet (server packs: {report.get('packCount')}, "
                f"code {code}).")
    if verdict == "stale":
        return (f"The custom item data of this client is out of date: {', '.join(_stale_parts(report))}. "
                f"Code now {code}, applied {report.get('appliedPacksCode') or 'unknown'}.")
    return f"The custom item data of this client is up to date ({report.get('packCount')} packs, code {code})."


def command_status(args: argparse.Namespace) -> int:
    if args.json:
        print(json.dumps(status_report(args)))
        return 0
    report = status_report(args)
    print(verdict_text(report))
    if args.verdict:
        return VERDICT_EXIT[report["verdict"]]
    state = read_state(args.state_dir)
    if not state:
        print("No state: nothing applied by this tool.")
        return 0
    print(json.dumps({key: state[key] for key in ("status", "build", "packID", "typeIDs", "appliedAt") if key in state},
                     indent=2))
    for entry in state_packs(state):
        current = "missing"
        if entry.get("file") and Path(entry["file"]).is_file():
            current = "same" if sha256_file(Path(entry["file"])) == entry.get("sha256") else "CHANGED since apply"
            if (current == "same" and entry.get("packID") in OVERLAYS
                    and entry.get("overlayFormat") != OVERLAYS[entry["packID"]]["format"]):
                current = "applied by an older tool"
        print(f"pack {entry.get('packID')} ({entry.get('file')}): {current}")
    for pack_id in report["packsAdded"]:
        print(f"pack {pack_id}: NEW since apply")
    if state.get("status") == "applied":
        tq_root = Path(state["tqRoot"])
        for name, digests in state["indexFiles"].items():
            current = sha256_file(tq_root / name) if (tq_root / name).is_file() else None
            verdict = "as applied" if current == digests.get("appliedSha256") else "CHANGED since apply"
            print(f"{name}: {verdict}")
    return 0


def command_profile(args: argparse.Namespace) -> int:
    """Derives the stored profile of the client's build from its files; writes only to the profiles folder."""
    if native_check_mode(args.check) == "offline":
        raise ToolError("the profile of a client build needs the client loaders: run `profile` on Windows, or pass "
                        "--check native --python27 <Python 2.7 that can load the client's bin64 modules>")
    profile = discover(args.client)
    started = time.perf_counter()
    try:
        value = derive_profile(profile, NativeLoaderHost(profile.bin_root, python27_path(args.python27)))
        path, written = write_profile(args.profiles_dir, value)
    except ProfileError as error:
        raise ToolError(str(error)) from error
    print(json.dumps({"build": value["build"], "tables": value["tables"], "assertions": value["proof"]["assertions"]},
                     indent=2))
    verdict = "written" if written else "unchanged (same tables)"
    print(f"Profile of client build {value['build']} {verdict}: {path} ({time.perf_counter() - started:.1f} s); "
          f"nothing written to the client.")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="customTypes client data (blueprints.static + item types)")
    parser.add_argument("command", choices=("plan", "apply", "rollback", "status", "profile"))
    parser.add_argument("--client", type=Path, default=os.environ.get("EVEJS_CLIENT_PATH"),
                        help="client folder, e.g. \"D:\\EVE Online\" (or EVEJS_CLIENT_PATH)")
    parser.add_argument("--pack", type=Path, action="append", default=None,
                        help="pack JSON, repeatable (default: every data/*.json pack, applied together)")
    parser.add_argument("--state-dir", type=Path, default=DEFAULT_STATE_DIR, help="backups, staging, state.json")
    parser.add_argument("--skip-proof", action="store_true",
                        help="do not read the compiled tables back with the client loader")
    parser.add_argument("--force", action="store_true", help="rollback even if the index changed after apply")
    parser.add_argument("--dogma-overlays", type=Path, default=DOGMA_OVERLAYS_FILE,
                        help="dogma overlay file (default: dogma-overlays.json next to this tool; disabled overlays "
                             "change nothing)")
    parser.add_argument("--sde", type=Path, default=None,
                        help="SDE jsonl folder for the ship list of the dogma overlays "
                             "(default: _local/sde/eve-online-static-data-<client build>-jsonl)")
    parser.add_argument("--python27", type=Path, default=None,
                        help=f"Python 2.7 for the client loaders (or {PYTHON27_ENV}; default: {DEFAULT_PYTHON27})")
    parser.add_argument("--profiles-dir", type=Path, default=PROFILES_DIR, help="per-build item-table profiles")
    parser.add_argument("--check", choices=CHECK_MODES, default="auto",
                        help="read the compiled tables back: native = with the client loaders (Python 2.7, Windows), "
                             "offline = pure-Python checks only; auto = native on Windows, offline elsewhere")
    output = parser.add_mutually_exclusive_group()
    output.add_argument("--json", action="store_true", help="status: one JSON object on stdout")
    output.add_argument("--verdict", action="store_true",
                        help="status: one sentence; exit 0 up to date, 3 apply needed, 4 managed by the launcher "
                             "package, 5 needs a fix by hand")
    args = parser.parse_args(argv)
    if args.command in ("plan", "apply", "profile") and not args.client:
        parser.error("--client is required (or set EVEJS_CLIENT_PATH)")
    commands = {"plan": command_plan, "apply": command_apply, "rollback": command_rollback, "status": command_status,
                "profile": command_profile}
    try:
        if args.pack is None and args.command in ("plan", "apply"):
            args.pack = default_pack_paths()
        return commands[args.command](args)
    except ToolError as error:
        print(f"REFUSED: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
