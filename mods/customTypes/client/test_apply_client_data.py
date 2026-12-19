"""Tests of the client tool (nothing written outside a temp dir).

The client tests read EVEJS_CLIENT_PATH (default H:\\EVE Online - 3396210) and are skipped without it.
    tools\\.elysian-suite\\venv\\Scripts\\python.exe -B mods\\customTypes\\client\\test_apply_client_data.py
"""

from __future__ import annotations

import ast
import contextlib
import hashlib
import inspect
import io
import json
import os
import pickle
import pickletools
import struct
import subprocess
import sys
import tempfile
import unittest
import unittest.mock
import zlib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import apply_client_data as tool
from fsd import profile as fsd_profile
from fsd.cfsd import _split, clone_integer_record, clone_record_in_body, contains_root_key
from fsd.items import _patch_dogma, append_type_dogma_attributes
from fsd.localization import LocalizedItem, patch_language_payload, read_language_payload
from fsd.native_loader import NativeReport
from PIL import Image

CLIENT_TOOL_DIR = Path(__file__).resolve().parent
REAL_CLIENT = Path(os.environ.get("EVEJS_CLIENT_PATH") or r"H:\EVE Online - 3396210")

VEXOR_MINERALS = [
    {"typeID": 34, "quantity": 540000}, {"typeID": 35, "quantity": 180000}, {"typeID": 36, "quantity": 36000},
    {"typeID": 37, "quantity": 10000}, {"typeID": 38, "quantity": 1500}, {"typeID": 39, "quantity": 350},
    {"typeID": 40, "quantity": 140},
]


def write_pack(directory: Path, name: str, pack: dict) -> Path:
    path = directory / name
    path.write_text(json.dumps(pack), "utf-8")
    return path


class MultiPack(unittest.TestCase):
    def test_default_is_every_shipped_pack_in_server_order(self) -> None:
        paths = tool.default_pack_paths()
        self.assertEqual([path.name for path in paths],
                         ["archaeology-relics.json", "fuel-station.json", "hangar-fleet-rigs.json", "heavy-sentries.json",
                          "listening-post.json", "mobile-sentries.json", "officer-blueprints.json", "outlands-stations.json",
                          "pi-blueprints.json", "planetary-drill.json", "research-blueprints-extra.json",
                          "research-blueprints.json", "season-trophies.json", "trig-bridge.json"])
        packs = tool.load_packs(paths)
        self.assertEqual(packs["packIDs"], ["archaeology-relics", "fuel-station", "hangar-fleet-rigs", "heavy-sentries",
                                            "listening-post", "mobile-sentries", "officer-blueprints", "outlands-stations",
                                            "pi-blueprints", "planetary-drill", "research-blueprints-extra",
                                            "research-blueprints", "season-trophies", "trig-bridge"])
        research_packs = ("research-blueprints-extra", "research-blueprints")
        research = [entry for pack_id, entry in packs["types"] if pack_id in research_packs]
        research_ids = [entry["typeID"] for entry in research]
        extra_count = len([pack_id for pack_id, _ in packs["types"] if pack_id == "research-blueprints-extra"])
        self.assertEqual(research_ids, list(range(343000, 343000 + extra_count))
                         + list(range(342000, 342000 + len(research_ids) - extra_count)))
        self.assertTrue(all(entry["sourceTypeID"] == 33196 and entry["overrides"].get("iconID") for entry in research))
        self.assertEqual([entry["blueprintTypeID"] for entry in packs["blueprints"]
                          if entry["blueprintTypeID"] >= 342000], research_ids)
        packs["types"] = [(pack_id, entry) for pack_id, entry in packs["types"] if pack_id not in research_packs]
        packs["blueprints"] = [entry for entry in packs["blueprints"] if entry["blueprintTypeID"] < 342000]
        stations = [entry["typeID"] for pack_id, entry in packs["types"] if pack_id == "outlands-stations"]
        self.assertEqual(stations, list(range(341700, 341706)))
        station_blueprints = [341701, 341703, 341705]
        self.assertEqual([(entry["typeID"], entry["overrides"]["iconID"]) for pack_id, entry in packs["types"]
                          if pack_id == "outlands-stations"],
                         [(341700, None), (341701, 2185), (341702, None), (341703, 2185),
                          (341704, None), (341705, 2185)])
        packs["types"] = [(pack_id, entry) for pack_id, entry in packs["types"] if pack_id != "outlands-stations"]
        packs["blueprints"] = [entry for entry in packs["blueprints"]
                               if entry["blueprintTypeID"] not in station_blueprints]
        self.assertEqual([(entry["typeID"], entry["overrides"]["iconID"], entry["overrides"].get("radius"))
                          for pack_id, entry in packs["types"] if pack_id == "fuel-station"],
                         [(340560, None, 1200), (340561, 2185, None)])
        packs["types"] = [(pack_id, entry) for pack_id, entry in packs["types"] if pack_id != "fuel-station"]
        packs["blueprints"] = [entry for entry in packs["blueprints"] if entry["blueprintTypeID"] != 340561]
        all_type_ids = [entry["typeID"] for _, entry in packs["types"]]
        self.assertEqual(all_type_ids[:6], list(range(341600, 341606)))
        self.assertEqual(all_type_ids[6:54], list(range(341650, 341698)))
        all_type_ids = all_type_ids[54:]
        self.assertEqual(all_type_ids[:10], list(range(340522, 340530)) + [340520, 340521])
        type_ids = all_type_ids[10:]
        sentries = [340500, 340501, 340502, 340503]
        sentry_blueprints = [340510, 340511, 340512, 340513]
        officer_blueprints = [entry["typeID"] for pack_id, entry in packs["types"] if pack_id == "officer-blueprints"]
        self.assertEqual(len(officer_blueprints), 595)
        self.assertEqual(officer_blueprints, sorted(officer_blueprints))
        self.assertTrue(all(341000 <= type_id <= 341999 for type_id in officer_blueprints))
        officer_end = 8 + len(officer_blueprints)
        variants = list(range(340102, 340117))
        variant_blueprints = [type_id + 100 for type_id in variants]
        trophies = [341620, 341621, 341622, 341623]
        self.assertEqual(len(type_ids), 108 + 595 + 4 + 2)
        self.assertEqual(type_ids[:8], sentries + sentry_blueprints)
        self.assertEqual(type_ids[8:officer_end], officer_blueprints)
        self.assertEqual((type_ids[officer_end], type_ids[officer_end + 67:]),
                         (340365, [340435, 340100, 340101] + variants + variant_blueprints + trophies
                          + [341640, 341641]))
        self.assertIn(340431, type_ids)
        blueprint_ids = [entry["blueprintTypeID"] for entry in packs["blueprints"]]
        self.assertEqual(blueprint_ids[:2], [341601, 341603])
        self.assertEqual(blueprint_ids[2:26], list(range(341670, 341690)) + list(range(341694, 341698)))
        blueprint_ids = blueprint_ids[26:]
        self.assertEqual(blueprint_ids[:5], [340526, 340527, 340528, 340529, 340521])
        blueprint_ids = blueprint_ids[5:]
        self.assertEqual(len(blueprint_ids), 88 + 595 + 1)
        self.assertEqual(blueprint_ids,
                         sentry_blueprints + officer_blueprints + type_ids[officer_end:officer_end + 68] + [340101]
                         + variant_blueprints + [341641])
        self.assertTrue(all(entry["overrides"].get("iconID") for _, entry in packs["types"]))

    def test_drill_blueprint_client_row(self) -> None:
        packs = tool.load_packs(tool.default_pack_paths())
        drill = next(entry for entry in packs["blueprints"] if entry["blueprintTypeID"] == 340101)
        template = {"activities": {"invention": {"time": 1}}, "blueprintTypeID": 971, "maxProductionLimit": 10}
        row = tool.client_blueprint_row(template, drill)
        self.assertEqual(sorted(row["activities"]), ["copying", "manufacturing", "research_material", "research_time"])
        manufacturing = row["activities"]["manufacturing"]
        self.assertEqual(list(manufacturing), ["skills", "materials", "products", "time"])
        self.assertEqual(manufacturing["materials"], VEXOR_MINERALS)
        self.assertEqual(manufacturing["time"], 12000)
        self.assertEqual(row["activities"]["copying"], {"time": 9600})
        self.assertEqual((row["blueprintTypeID"], row["maxProductionLimit"]), (340101, 10))
        self.assertEqual(tool.product_type_ids(row), [340100])
        variant = next(entry for entry in packs["blueprints"] if entry["blueprintTypeID"] == 340204)
        variant_row = tool.client_blueprint_row(template, variant)
        self.assertEqual(variant_row["activities"]["manufacturing"]["materials"], VEXOR_MINERALS)
        self.assertEqual(tool.product_type_ids(variant_row), [340104])

    def test_mobile_sentry_laser_blueprint_plain_minerals(self) -> None:
        packs = tool.load_packs(tool.default_pack_paths())
        sentry = next(entry for entry in packs["blueprints"] if entry["blueprintTypeID"] == 340512)
        template = {"activities": {"invention": {"time": 1}}, "blueprintTypeID": 2826, "maxProductionLimit": 30}
        row = tool.client_blueprint_row(template, sentry)
        manufacturing = row["activities"]["manufacturing"]
        self.assertEqual(list(manufacturing), ["skills", "materials", "products", "time"])
        self.assertEqual(manufacturing["materials"], [{"quantity": 7200, "typeID": 34},
                                                      {"quantity": 3309, "typeID": 35},
                                                      {"quantity": 621, "typeID": 36}])
        self.assertEqual(manufacturing["time"], 6000)
        self.assertEqual(tool.product_type_ids(row), [340502])

    def test_type_or_product_in_two_packs_refuses_the_set(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            base = {"packID": "a", "types": [{"typeID": 340900, "sourceTypeID": 971, "overrides": {"iconID": 1}}]}
            first = write_pack(directory, "a.json", base)
            second = write_pack(directory, "b.json", {**base, "packID": "b"})
            with self.assertRaisesRegex(tool.ToolError, "type 340900 declared by packs a and b"):
                tool.load_packs([first, second])
            product = {"blueprintTypeID": 340901, "productTypeID": 626, "maxProductionLimit": 1, "activities": {}}
            third = write_pack(directory, "c.json", {"packID": "c", "types": [
                {"typeID": 340901, "sourceTypeID": 971}], "blueprints": [product]})
            fourth = write_pack(directory, "d.json", {"packID": "d", "types": [
                {"typeID": 340902, "sourceTypeID": 971}], "blueprints": [{**product, "blueprintTypeID": 340902}]})
            with self.assertRaisesRegex(tool.ToolError, "product 626 has blueprints in packs c and d"):
                tool.load_packs([third, fourth])

    def test_source_without_dogma_record_is_refused_by_name(self) -> None:
        def request(source: int, target: int) -> tool.ItemCloneRequest:
            return tool.ItemCloneRequest(
                source_type_id=source, target_type_id=target, name_message_id=1, description_message_id=2,
                icon_id=26063, market_group_id=None, published=True, field_overrides={},
            )

        with_dogma = {33196, 81080}
        seen: list[tuple[int, int]] = []

        def has_record(payload: bytes, key: int, stride: int) -> bool:
            seen.append((key, stride))
            return key in with_dogma

        requests = [request(81080, 340100), request(81086, 340101), request(81086, 340102)]
        with self.assertRaisesRegex(tool.ToolError, r"^source 81086 has no typeDogma record - "):
            tool.require_dogma_sources(b"", requests, has_record)
        self.assertEqual({stride for _, stride in seen}, {tool.TYPEDOGMA_STRIDE})
        tool.require_dogma_sources(b"", [request(81080, 340100), request(33196, 340101)], has_record)

    def test_mg1_clone_request_carries_the_pack_market_group(self) -> None:
        packs = tool.load_packs(tool.default_pack_paths())
        rigs = {entry["typeID"]: entry for pack_id, entry in packs["types"] if pack_id == "hangar-fleet-rigs"}
        self.assertEqual({type_id: tool.market_group_override(rigs[type_id]["overrides"]) for type_id in (341670, 341685, 341689)},
                         {341670: 1240, 341685: 1721, 341689: 1720})
        self.assertIsNone(tool.market_group_override(rigs[341650]["overrides"]))
        self.assertIsNone(tool.market_group_override({}))
        self.assertIn("market_group_id=market_group_override(overrides)", inspect.getsource(tool.build_plan))

    def test_mg2_source_without_market_group_is_refused_before_writing(self) -> None:
        def request(source: int, target: int, market_group: int | None) -> tool.ItemCloneRequest:
            return tool.ItemCloneRequest(
                source_type_id=source, target_type_id=target, name_message_id=target + 1, description_message_id=2,
                icon_id=3196, market_group_id=market_group, published=True, field_overrides={"groupID": 787},
            )

        def record(target: int, market_group: int | None) -> dict:
            value = {"typeID": target, "typeNameID": target + 1, "groupID": 787, "iconID": 3196}
            if market_group is not None:
                value["marketGroupID"] = market_group
            return value

        def run(requests: list, records: dict) -> list:
            report = NativeReport(True, probes=[{"key": key, "present": True, "value": value} for key, value in records.items()])
            with unittest.mock.patch.object(tool, "native_read", lambda *args: report):
                return tool.verify_types_natively(None, None, b"", requests, Path("."))

        good = [request(31118, 341670, 1240), request(31117, 341650, None)]
        self.assertEqual(run(good, {341670: record(341670, 1240), 341650: record(341650, None), 31118: {"marketGroupID": 1240}}), [])
        with self.assertRaisesRegex(tool.ToolError, r"^type 341670: overrides.marketGroupID 1240, but the source type 33196 "
                                                    r"has no market group - pick a source that has one"):
            run([request(33196, 341670, 1240)], {341670: record(341670, None), 33196: {"typeID": 33196}})
        with self.assertRaisesRegex(tool.ToolError, r"^native read of type 341670: "):
            run([request(31118, 341670, 1240)], {341670: record(341670, 1241), 31118: {"marketGroupID": 1240}})

    def test_shipped_drill_blueprint_uses_a_source_with_dogma(self) -> None:
        packs = tool.load_packs(tool.default_pack_paths())
        drill = {entry["typeID"]: entry for _, entry in packs["types"] if 340100 <= entry["typeID"] <= 340216}
        self.assertEqual(drill[340101]["sourceTypeID"], 33196)
        self.assertEqual(drill[340101]["overrides"]["groupID"], 1045)
        self.assertEqual(drill[340100]["sourceTypeID"], 81080)
        for type_id in range(340102, 340117):
            self.assertEqual(drill[type_id]["sourceTypeID"], 81080)
            self.assertEqual((drill[type_id + 100]["sourceTypeID"], drill[type_id + 100]["overrides"]["groupID"]), (33196, 1045))

    def test_item_description_from_override_or_default(self) -> None:
        packs = tool.load_packs(tool.default_pack_paths())
        drill = next(entry for _, entry in packs["types"] if entry["typeID"] == 340100)
        self.assertEqual(tool.item_description("planetary-drill", drill, "Planetary Drill"),
                         drill["overrides"]["description"])
        self.assertIn("Planetary Drill (Aqueous Liquids)", drill["overrides"]["description"])
        self.assertEqual([entry["typeID"] for _, entry in packs["types"]
                          if "[PI:" in entry["overrides"].get("description", "")], [])
        plain = {"typeID": 340431, "overrides": {"name": "Bacteria Blueprint"}}
        self.assertEqual(tool.item_description("pi-blueprints", plain, "Bacteria Blueprint"),
                         "Bacteria Blueprint. Custom type 340431 (customTypes pack pi-blueprints).")

    def test_same_packs_reads_old_single_pack_states(self) -> None:
        packs = tool.load_packs(tool.default_pack_paths())["packs"]
        self.assertTrue(tool.same_packs({"packs": list(reversed(packs))}, packs))
        pi = next(pack for pack in packs if pack["packID"] == "pi-blueprints")
        old ={"packID": "pi-blueprints", "packFile": pi["file"], "packSha256": pi["sha256"]}
        self.assertTrue(tool.same_packs(old, [pi]))
        self.assertFalse(tool.same_packs(old, packs), "a new pack forces a re-apply")
        self.assertFalse(tool.same_packs({"packs": [{**pi, "sha256": "0"}]}, [pi]), "a changed pack forces a re-apply")


SMB_CONFIG = {"markerCapacityM3": 1.0, "excludedGroupIds": frozenset({29})}
DOGMA_BUCKETS = 4


def dogma_table(records: dict[int, list[tuple[float, int]]], stride: int = tool.TYPEDOGMA_STRIDE,
                effects: dict[int, list[tuple[int, int]]] | None = None) -> bytes:
    """Synthetic typedogma payload in the layout of tools/ElysianFSD/tests/test_dogma_attribute_append.py:
    per bucket its count, the 24-byte records, then each record's attributes and effects vectors (empty
    unless given as (effectID, isDefault)).
    stride > 24: the same record padded with zero bytes (CT1 stride-32 variant)."""
    body = bytearray(struct.pack("<QQQ", 24, len(records), DOGMA_BUCKETS))
    body.extend(bytes(8 * DOGMA_BUCKETS))
    offsets = []
    for bucket in range(DOGMA_BUCKETS):
        keys = sorted(key for key in records if key % DOGMA_BUCKETS == bucket)
        body.extend(struct.pack("<Q", len(keys)))
        offsets.append(len(body))
        first = len(body)
        body.extend(bytes(stride * len(keys)))
        for position, key in enumerate(keys):
            body.extend(struct.pack("<Q", len(records[key])))
            attributes = len(body)
            body.extend(b"".join(struct.pack("<dII", value, attribute_id, 0) for value, attribute_id in records[key]))
            record_effects = (effects or {}).get(key, [])
            body.extend(struct.pack("<Q", len(record_effects)))
            effects_pointer = len(body)
            body.extend(b"".join(struct.pack("<II", *effect) for effect in record_effects))
            struct.pack_into("<IIQQ", body, first + position * stride, key, 0, attributes, effects_pointer)
    struct.pack_into(f"<{DOGMA_BUCKETS}Q", body, 24, *offsets)
    return bytes(bytes(range(16)) + bytes(8) + struct.pack("<Q", len(body)) + body)


def vector(payload: bytes, key: int) -> list[tuple[float, int]]:
    """One record's attributes in stored order."""
    body = payload[32:]
    record = tool._dogma_record(body, key)
    pointer = struct.unpack_from("<Q", body, record + 8)[0]
    count = struct.unpack_from("<Q", body, pointer - 8)[0]
    return [struct.unpack_from("<dII", body, pointer + index * 16)[:2] for index in range(count)]


def write_overlay(directory: Path, **smb: object) -> Path:
    """A field given as None is left out of the file."""
    path = directory / "dogma-overlays.json"
    settings = {"enabled": True, "markerCapacityM3": 1, "excludedGroupIds": [29], **smb}
    settings = {key: value for key, value in settings.items() if value is not None}
    path.write_text(json.dumps({"schema": 1, "smbForEveryShip": settings}), "utf-8")
    return path


class DogmaOverlays(unittest.TestCase):
    def test_co1_record_without_smb_gets_both_attributes_sorted(self) -> None:
        table = dogma_table({24700: [(0.0, 3), (400.0, 38)], 24702: [(1.0, 1000)], 5: [(25.0, 6)]})
        ships = {24700: (419, 270000.0), 24702: (419, 4000.0)}
        payload, report = tool.apply_smb_overlay(table, ships, SMB_CONFIG)
        self.assertEqual(vector(payload, 24700), [(0.0, 3), (400.0, 38), (1.0, 907), (1.0, 908)])
        self.assertEqual(vector(payload, 24702), [(1.0, 907), (1.0, 908), (1.0, 1000)])
        self.assertEqual(vector(payload, 5), [(25.0, 6)])
        self.assertEqual(tool.integer_root_keys(payload, tool.TYPEDOGMA_STRIDE), (5, 24700, 24702))
        self.assertEqual((report["changed"], report["changedTypeIDs"]), (2, [24700, 24702]))
        sequential = append_type_dogma_attributes(table, 24700, {907: 1.0, 908: 1.0})
        sequential = append_type_dogma_attributes(sequential, 24702, {907: 1.0, 908: 1.0})
        self.assertEqual(payload, sequential)

    def test_mk1_marker_bay_only_on_ship_types_without_their_own_bay(self) -> None:
        table = dogma_table({24700: [(400.0, 38)], 28606: [(1.0, 907), (400000.0, 908)], 670: [(5.0, 9)]})
        ships = {24700: (419, 270000.0), 28606: (941, 10250000.0), 670: (29, 1000.0), 33: (419, 5.0)}
        with tempfile.TemporaryDirectory() as temporary:
            overlay = tool.load_dogma_overlays(write_overlay(Path(temporary)))
        payload, report = tool.apply_smb_overlay(table, ships, overlay["config"])
        self.assertEqual(vector(payload, 24700), [(400.0, 38), (1.0, 907), (1.0, 908)])
        self.assertEqual(vector(payload, 28606), [(1.0, 907), (400000.0, 908)], "a type with its own bay stays")
        self.assertEqual(vector(payload, 670), [(5.0, 9)], "capsule group excluded")
        self.assertEqual({key: report[key] for key in ("changed", "notApplicable", "excluded", "withoutDogmaRecord")},
                         {"changed": 1, "notApplicable": 1, "excluded": 1, "withoutDogmaRecord": 1})
        marked = dogma_table({24701: [(1.0, 907), (1.0, 908)]})
        self.assertIs(tool.apply_smb_overlay(marked, {24701: (419, 270000.0)}, SMB_CONFIG)[0], marked)

    def test_mk2_old_overlay_file_gets_the_marker_and_one_ignored_line(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            lines: list[str] = []
            path = write_overlay(Path(temporary), markerCapacityM3=None, volumeRatio=0.6, maxCapacityM3=0)
            overlay = tool.load_dogma_overlays(path, lines.append)
            self.assertEqual(overlay["config"], {"markerCapacityM3": 1.0, "excludedGroupIds": frozenset({29})})
            self.assertEqual(len([line for line in lines if "ignored" in line]), 1, lines)
            self.assertIn("volumeRatio and maxCapacityM3 are ignored; the client gets a 1 m3 marker bay", lines[-1])
            for marker in (0, -1, 1000.5, True, "1", float("nan")):
                with self.subTest(marker=marker), self.assertRaises(tool.ToolError):
                    tool.load_dogma_overlays(write_overlay(Path(temporary), markerCapacityM3=marker))
            self.assertEqual(tool.load_dogma_overlays(write_overlay(Path(temporary), markerCapacityM3=1000))
                             ["config"]["markerCapacityM3"], 1000.0)

    def test_mk3_reapply_after_an_old_overlay_starts_from_the_original_data(self) -> None:
        original = dogma_table({24700: [(400.0, 38)], 28606: [(1.0, 907), (400000.0, 908)]})
        ships = {24700: (419, 270000.0), 28606: (941, 10250000.0)}
        old_applied = append_type_dogma_attributes(original, 24700, {907: 1.0, 908: 162000.0})
        self.assertEqual(vector(tool.apply_smb_overlay(old_applied, ships, SMB_CONFIG)[0], 24700)[-1], (162000.0, 908),
                         "on already overlaid data the marker cannot replace the old size")
        payload = tool.apply_smb_overlay(original, ships, SMB_CONFIG)[0]
        self.assertEqual(vector(payload, 24700), [(400.0, 38), (1.0, 907), (1.0, 908)])
        self.assertEqual(vector(payload, 28606), [(1.0, 907), (400000.0, 908)])
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            client = fake_client(directory, 3724492)
            state_dir = directory / "state"
            pack = tool.default_pack_paths()[0]
            overlay = write_overlay(directory, markerCapacityM3=None, volumeRatio=0.6, maxCapacityM3=0)
            old_entries = tool.load_packs([pack])["packs"] + tool.overlay_pack_entries(tool.load_dogma_overlays(overlay))
            write_applied_state(state_dir, client, directory, old_entries)
            argv = ["apply", "--client", str(client), "--state-dir", str(state_dir), "--pack", str(pack),
                    "--dogma-overlays", str(overlay)]
            for enabled in (True, False):
                write_overlay(directory, enabled=enabled)
                calls: list[str] = []
                with unittest.mock.patch.object(tool, "command_rollback", lambda args: calls.append("rollback") or 0), \
                        unittest.mock.patch.object(tool, "apply_fresh", lambda args: calls.append("apply") or 0), \
                        contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                    self.assertEqual(tool.main(argv), 0)
                self.assertEqual(calls, ["rollback", "apply"], f"enabled={enabled}")
        self.assertIs(tool.apply_dogma_overlays(original, None, Path("missing"))[0], original,
                      "overlay off: the original 907/908")
        build_plan = inspect.getsource(tool.build_plan)
        self.assertIn('profile.table("typedogma").resource_path.read_bytes()', build_plan)

    def test_mk4_auto_follows_the_installed_mod_and_records_the_file_sha(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            env = root / ".env"
            mod_dir = root / "mods" / "smbForEveryShip"
            path = write_overlay(root, enabled="auto")
            lines: list[str] = []

            def load() -> dict | None:
                layers = tool.smb_server_layers(mod_dir, env, {}) if mod_dir.is_dir() else None
                return tool.load_dogma_overlays(path, lines.append, mod_dir, layers)

            self.assertIsNone(load(), "smbForEveryShip not installed")
            self.assertIn("auto -> off", lines[-1])
            mod_dir.mkdir(parents=True)
            (mod_dir / "loader.js").write_text("", "utf-8")
            (mod_dir / "settings.json").write_text(json.dumps({"mode": "rig", "volumeRatio": 0.6}), "utf-8")
            overlay = load()
            self.assertIsNotNone(overlay, "removed server settings do not turn the overlay off")
            self.assertIn("auto -> on", lines[-1])
            self.assertEqual(overlay["pack"]["sha256"], tool.sha256_file(path), "status compares the file sha")
            self.assertEqual(tool.smb_overlay_warnings(overlay["config"], mod_dir, tool.smb_server_layers(mod_dir, env, {})),
                             [])

    def test_co3_disabled_overlay_changes_nothing(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            path = write_overlay(Path(temporary), enabled=False)
            overlay = tool.load_dogma_overlays(path)
        self.assertIsNone(overlay)
        table = dogma_table({24700: [(400.0, 38)]})

        def no_sde(_path: Path) -> dict:
            raise AssertionError("the SDE is not read for a disabled overlay")

        payload, report = tool.apply_dogma_overlays(table, overlay, Path("missing"), no_sde)
        self.assertIs(payload, table)
        self.assertIsNone(report)
        packs = tool.load_packs(tool.default_pack_paths())["packs"] + tool.overlay_pack_entries(overlay)
        self.assertEqual([entry["packID"] for entry in packs if entry["packID"].startswith("overlay:")], [])

    def test_co5_shipped_overlay_file_parses(self) -> None:
        overlay = tool.load_dogma_overlays(tool.DOGMA_OVERLAYS_FILE)
        self.assertTrue(overlay is None or isinstance(overlay, dict))

    def test_co4_overlay_file_change_forces_reapply(self) -> None:
        packs = tool.load_packs(tool.default_pack_paths())["packs"]
        with tempfile.TemporaryDirectory() as temporary:
            path = write_overlay(Path(temporary))
            applied = packs + tool.overlay_pack_entries(tool.load_dogma_overlays(path))
            state = {"packs": applied}
            self.assertEqual(applied[-1]["packID"], tool.SMB_OVERLAY_ID)
            self.assertTrue(tool.same_packs(state, packs + tool.overlay_pack_entries(tool.load_dogma_overlays(path))))
            write_overlay(Path(temporary), markerCapacityM3=2)
            self.assertFalse(tool.same_packs(state, packs + tool.overlay_pack_entries(tool.load_dogma_overlays(path))))
            self.assertFalse(tool.same_packs(state, packs), "disabling the overlay forces a re-apply too")

    def test_co11_overlay_state_against_the_server_state(self) -> None:
        config = dict(SMB_CONFIG)
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            env = root / ".env"
            mod_dir = root / "mods" / "smbForEveryShip"

            def warnings(overlay: dict | None) -> list[str]:
                layers = tool.smb_server_layers(mod_dir, env, {}) if mod_dir.is_dir() else None
                return tool.smb_overlay_warnings(overlay, mod_dir, layers)

            self.assertEqual(warnings(None), [], "no smbForEveryShip, no overlay")
            self.assertIn("is not installed", warnings(config)[0])
            mod_dir.mkdir(parents=True)
            (mod_dir / "loader.js.disabled").write_text("", "utf-8")
            self.assertEqual(warnings(None), [], "turned off in the launcher, overlay off")
            self.assertIn("turned off in the launcher", warnings(config)[0])
            (mod_dir / "loader.js").write_text("", "utf-8")
            self.assertIn("the SMB overlay is off", warnings(None)[0], "on by default")
            self.assertEqual(warnings(config), [], "on by default")
            env.write_text("EVEJS_SMB_ENABLED=0\n", "utf-8")
            self.assertEqual(warnings(None), [], "server off, overlay off")
            self.assertIn("off on the server", warnings(config)[0])
            env.write_text("EVEJS_SOLO_SMB_FOR_EVERY_SHIP=1\n", "utf-8")
            self.assertIn("the SMB overlay is off", warnings(None)[0])
            self.assertEqual(warnings(config), [], "server on")
            env.write_text("EVEJS_SMB_ENABLED=maybe\n", "utf-8")
            self.assertIn("the server refuses it", warnings(config)[0])

    def test_co12_auto_follows_the_smb_settings_and_true_false_force(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            env = root / ".env"
            mod_dir = root / "mods" / "smbForEveryShip"
            path = write_overlay(root, enabled="auto")
            lines: list[str] = []

            def load(enabled: object = "auto") -> dict | None:
                write_overlay(root, enabled=enabled)
                layers = tool.smb_server_layers(mod_dir, env, {}) if mod_dir.is_dir() else None
                return tool.load_dogma_overlays(path, lines.append, mod_dir, layers)

            self.assertIsNone(load(), "smbForEveryShip not installed")
            self.assertIn("auto -> off", lines[-1])
            self.assertIn("not installed", lines[-1])
            mod_dir.mkdir(parents=True)
            (mod_dir / "loader.js.disabled").write_text("", "utf-8")
            self.assertIsNone(load(), "installed, turned off in the launcher")
            self.assertIn("auto -> off", lines[-1])
            self.assertIn("turned off in the launcher", lines[-1])
            (mod_dir / "loader.js").write_text("", "utf-8")
            self.assertIsNotNone(load(), "turned on in the launcher, on by default")
            self.assertIn("auto -> on (smbForEveryShip enabled=true (default))", lines[-1])
            (mod_dir / "settings.json").write_text(json.dumps({"enabled": False}), "utf-8")
            self.assertIsNone(load(), "settings.json turns it off")
            (mod_dir / "settings.json").write_text(json.dumps({"enabled": True}), "utf-8")
            overlay = load()
            self.assertEqual(overlay["config"]["markerCapacityM3"], 1.0)
            self.assertIn("auto -> on", lines[-1])
            self.assertIn("settings.json", lines[-1])
            layers = tool.smb_server_layers(mod_dir, env, {})
            self.assertEqual(tool.smb_overlay_warnings(overlay["config"], mod_dir, layers), [])
            env.write_text("EVEJS_SMB_ENABLED=0\n", "utf-8")
            self.assertIsNone(load(), "the root .env is above settings.json")
            self.assertIn("EVEJS_SMB_ENABLED", lines[-1])
            self.assertEqual(tool.smb_overlay_warnings(None, mod_dir, tool.smb_server_layers(mod_dir, env, {})), [])
            self.assertIsNotNone(load(True), "true forces the overlay on")
            self.assertIn("enabled=true", lines[-1])
            env.write_text("EVEJS_SMB_ENABLED=1\n", "utf-8")
            self.assertIsNone(load(False), "false forces the overlay off")
            with self.assertRaises(tool.ToolError):
                load("yes")

    def test_co13_auto_is_off_when_the_server_refuses_its_configuration(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            env = root / ".env"
            mod_dir = root / "mods" / "smbForEveryShip"
            mod_dir.mkdir(parents=True)
            (mod_dir / "loader.js").write_text("", "utf-8")
            data_root = root / "data"
            override_dir = data_root / "mods" / "smbForEveryShip"
            override_dir.mkdir(parents=True)
            path = write_overlay(root, enabled="auto")
            settings = mod_dir / "settings.json"
            lines: list[str] = []

            def load(environ: dict | None = None) -> dict | None:
                layers = tool.smb_server_layers(mod_dir, env, environ or {tool.DATA_ROOT_ENV: str(data_root)})
                return tool.load_dogma_overlays(path, lines.append, mod_dir, layers)

            def override(values: dict) -> None:
                (override_dir / tool.OVERRIDE_FILE_NAME).write_text(
                    json.dumps({"schemaVersion": 1, "revision": 1, "values": values}), "utf-8")

            env.write_text("EVEJS_SMB_ENABLED=1\n", "utf-8")
            self.assertIsNotNone(load(), "valid configuration")
            for case, setup, reason in (
                ("unknown key", lambda: settings.write_text(json.dumps({"volumeRatioo": 0.75}), "utf-8"),
                 "unknown setting volumeRatioo"),
                ("bad JSON", lambda: settings.write_text("{\"enabled\": true,", "utf-8"), "not valid JSON"),
                ("bad rigRatios", lambda: override({"rigRatios": "341650:0"}), "rigRatios must be"),
            ):
                env.write_text("EVEJS_SMB_ENABLED=1\n", "utf-8")
                settings.unlink(missing_ok=True)
                override({})
                setup()
                self.assertIsNone(load(), case)
                self.assertIn("auto -> off", lines[-1], case)
                self.assertIn("the server installs nothing", lines[-1], case)
                self.assertIn(reason, lines[-1], case)
            env.write_text("", "utf-8")
            override({"enabled": "yes", "maxCapacityM3": "100"})
            self.assertIsNotNone(load(), "a wrong-type override value is ignored as by the server")
            self.assertIn("auto -> on (smbForEveryShip enabled=true (default))", lines[-1])
            env.write_text("EVEJS_SMB_ENABLED=0\n", "utf-8")
            self.assertIsNone(load(), "the environment turns the default off")
            override({"enabled": True, "volumeRatio": "0.7505", "mode": "global"})
            self.assertIsNotNone(load(), "removed settings in the override are ignored")


def write_overlay_sections(directory: Path, sections: dict) -> Path:
    path = directory / "dogma-overlays.json"
    path.write_text(json.dumps({"schema": 1, **sections}), "utf-8")
    return path


FUEL_BAY_SECTION = {"enabled": True, "markerCapacityM3": 1, "excludedGroupIds": [29]}
SMB_SECTION = {"enabled": True, "markerCapacityM3": 1, "excludedGroupIds": [29]}


class FuelBayOverlay(unittest.TestCase):
    def test_fb1_marker_fuel_bay_only_on_ships_without_their_own(self) -> None:
        table = dogma_table({24700: [(400.0, 38)], 32880: [(500.0, 1549)], 670: [(5.0, 9)]})
        ships = {24700: (419, 270000.0), 32880: (25, 2500.0), 670: (29, 1000.0)}
        with tempfile.TemporaryDirectory() as temporary:
            overlays = tool.load_overlay_list(write_overlay_sections(Path(temporary),
                                                                     {"outlandsFuelBay": FUEL_BAY_SECTION}))
        self.assertEqual([overlay["id"] for overlay in overlays], [tool.FUEL_BAY_OVERLAY_ID])
        payload, reports = tool.apply_dogma_overlays(table, overlays, Path("missing"), lambda _path: ships)
        self.assertEqual(vector(payload, 24700), [(400.0, 38), (1.0, 1549)])
        self.assertEqual(vector(payload, 32880), [(500.0, 1549)], "a type with its own fuel bay stays")
        self.assertEqual(vector(payload, 670), [(5.0, 9)], "capsule group excluded")
        report = reports[tool.FUEL_BAY_OVERLAY_ID]
        self.assertEqual({key: report[key] for key in ("changed", "notApplicable", "excluded", "changedTypeIDs")},
                         {"changed": 1, "notApplicable": 1, "excluded": 1, "changedTypeIDs": [24700]})
        self.assertEqual(payload, append_type_dogma_attributes(table, 24700, {1549: 1.0}))
        self.assertEqual(tool.overlay_pack_entries(overlays)[0]["packID"], "overlay:outlandsFuelBay")

    def test_fb2_both_overlays_in_one_record_whatever_the_section_order(self) -> None:
        table = dogma_table({24700: [(400.0, 38)], 28606: [(1.0, 907), (400000.0, 908)]})
        ships = {24700: (419, 270000.0), 28606: (941, 10250000.0)}
        payloads = []
        with tempfile.TemporaryDirectory() as temporary:
            for sections in ({"smbForEveryShip": SMB_SECTION, "outlandsFuelBay": FUEL_BAY_SECTION},
                             {"outlandsFuelBay": FUEL_BAY_SECTION, "smbForEveryShip": SMB_SECTION}):
                overlays = tool.load_overlay_list(write_overlay_sections(Path(temporary), sections))
                self.assertEqual([overlay["id"] for overlay in overlays], list(tool.OVERLAY_IDS))
                payload, reports = tool.apply_dogma_overlays(table, overlays, Path("missing"), lambda _path: ships)
                payloads.append(payload)
            smb_only = write_overlay_sections(Path(temporary), {"smbForEveryShip": SMB_SECTION})
            self.assertEqual(tool.overlay_pack_entries(tool.load_overlay_list(smb_only)),
                             tool.overlay_pack_entries(tool.load_dogma_overlays(smb_only)),
                             "without the fuel bay section the state entries stay as before")
        self.assertEqual(payloads[0], payloads[1])
        self.assertEqual(vector(payloads[0], 24700), [(400.0, 38), (1.0, 907), (1.0, 908), (1.0, 1549)])
        self.assertEqual(vector(payloads[0], 28606), [(1.0, 907), (400000.0, 908), (1.0, 1549)])
        self.assertEqual(payloads[0], append_type_dogma_attributes(
            append_type_dogma_attributes(table, 24700, {907: 1.0, 908: 1.0, 1549: 1.0}), 28606, {1549: 1.0}))
        self.assertEqual(reports[tool.SMB_OVERLAY_ID]["changedTypeIDs"], [24700])
        self.assertEqual(reports[tool.FUEL_BAY_OVERLAY_ID]["changedTypeIDs"], [24700, 28606])
        tool.verify_overlays_offline(payloads[0], reports)
        self.assertEqual(reports[tool.FUEL_BAY_OVERLAY_ID]["nativeCheck"], "2 ship records read back in Python")

    def test_fb3_auto_follows_the_outlands_fuel_bay_switches(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            mod_dir = root / "mods" / "outlands"
            data_root = root / "data"
            override_path = data_root / "mods" / "outlands" / tool.OVERRIDE_FILE_NAME
            path = write_overlay_sections(root, {"outlandsFuelBay": {**FUEL_BAY_SECTION, "enabled": "auto"}})
            lines: list[str] = []

            def load() -> list:
                layers = tool.outlands_server_layers(mod_dir, {tool.DATA_ROOT_ENV: str(data_root)})
                return tool.load_overlay_list(path, lines.append, {tool.FUEL_BAY_OVERLAY_ID: (mod_dir, layers)})

            self.assertEqual(load(), [], "outlands not installed")
            self.assertIn("Fuel bay overlay: auto -> off", lines[-1])
            mod_dir.mkdir(parents=True)
            (mod_dir / "loader.js.disabled").write_text("", "utf-8")
            self.assertEqual(load(), [], "turned off in the launcher")
            (mod_dir / "loader.js").write_text("", "utf-8")
            self.assertEqual([overlay["id"] for overlay in load()], [tool.FUEL_BAY_OVERLAY_ID], "on by default")
            self.assertIn("auto -> on", lines[-1])
            (mod_dir / "settings.json").write_text(json.dumps({"gateFuelBayEnabled": False}), "utf-8")
            self.assertEqual(load(), [], "settings.json turns the fuel bay off")
            self.assertIn("gateFuelBayEnabled=false", lines[-1])
            (mod_dir / "settings.json").write_text(json.dumps({"gateFuelEnabled": "off"}), "utf-8")
            self.assertEqual(load(), [], "no fuel for gates, no fuel bay")
            override_path.parent.mkdir(parents=True)
            override_path.write_text(json.dumps({"schemaVersion": 1, "values": {"gateFuelEnabled": True}}), "utf-8")
            self.assertEqual(len(load()), 1, "the in-game panel is above settings.json")
            override_path.write_text(json.dumps({"schemaVersion": 1, "values": {"gateFuelEnabled": "maybe",
                                                                                "enabled": False}}), "utf-8")
            self.assertEqual(load(), [], "an invalid panel value is ignored, enabled=false turns it off")


SOURCES = {24700: [(0.0, 3), (400.0, 38)], 24702: [(1.0, 1000)], 5: [(25.0, 6), (2.0, 38)]}


def request(source: int, target: int, icon_id: int = 21, **extra: object) -> tool.ItemCloneRequest:
    return tool.ItemCloneRequest(source_type_id=source, target_type_id=target, name_message_id=2000001,
                                 description_message_id=2000002, icon_id=icon_id, market_group_id=None, **extra)


def png(size: tuple[int, int] = (64, 64), mode: str = "RGBA") -> bytes:
    output = io.BytesIO()
    Image.new(mode, size).save(output, "PNG")
    return output.getvalue()


def icon_pack(directory: Path, payload: bytes, icon_id: int = 950000) -> Path:
    (directory / "icons").mkdir(exist_ok=True)
    (directory / "icons" / f"{icon_id}.png").write_bytes(payload)
    return write_pack(directory, "design.json", {
        "packID": "design-test", "version": 1,
        "types": [{"typeID": 342000, "sourceTypeID": 587,
                   "overrides": {"name": "Test", "iconID": icon_id, "mass": 1100000}}],
        "icons": [{"iconID": icon_id, "templateIconID": 21, "file": f"icons/{icon_id}.png",
                   "sha256": hashlib.sha256(payload).hexdigest()}],
    })


def single_clone_sequence(tables: dict[str, bytes], requests: list) -> tuple[dict[str, bytes], dict[str, str]]:
    """One clone_integer_record per request and table, each with its own split and hash."""
    from fsd.items import _patch_icon_file, _patch_types

    current = dict(tables)
    skipped: dict[str, str] = {}
    for item in requests:
        current["types"] = clone_integer_record(current["types"], item.source_type_id, item.target_type_id, 152,
                                                lambda body, context, item=item: _patch_types(body, context, item))
        current["typedogma"] = clone_integer_record(
            current["typedogma"], item.source_type_id, item.target_type_id, 24,
            lambda body, context, item=item: _patch_dogma(body, context, item.dogma_overrides))
        for name, stride in (("requiredskillsfortypes", 24), ("typematerials", 32)):
            if contains_root_key(current[name], item.source_type_id, stride):
                current[name] = clone_integer_record(current[name], item.source_type_id, item.target_type_id, stride)
            else:
                skipped[name] = f"source {item.source_type_id} has no identity record"
    for item in requests:
        if item.custom_icon_file:
            current["iconids"] = clone_integer_record(
                current["iconids"], item.source_icon_id, item.icon_id, 32,
                lambda body, context, path=item.custom_icon_file: _patch_icon_file(body, context, path))
    changed = {name: payload for name, payload in current.items()
               if name in ("types", "typedogma") or payload != tables[name]}
    return changed, skipped


class PackV2(unittest.TestCase):
    def test_ct1_batch_clones_equal_the_single_clone_sequence(self) -> None:
        set_38 = lambda body, context: _patch_dogma(body, context, {38: 999.0})
        clones = [(24700, 340000, set_38), (24702, 340001, None), (5, 340004, set_38),
                  (24700, 340002, None), (5, 340003, None)]
        for stride in (24, 32):
            table = dogma_table(SOURCES, stride)
            sequential = table
            for source, target, mutator in clones:
                sequential = clone_integer_record(sequential, source, target, stride, mutator)
            self.assertEqual(tool.clone_integer_records(table, clones, stride), sequential, f"stride {stride}")
            self.assertTrue(tool.body_contains_root_key(sequential[32:], 340004, stride))
            self.assertFalse(tool.body_contains_root_key(table[32:], 340004, stride))
        self.assertIs(tool.clone_integer_records(table, [], 32), table)
        tables = {"types": dogma_table(SOURCES, 152), "typedogma": dogma_table(SOURCES),
                  "requiredskillsfortypes": dogma_table({24700: [(1.0, 3)]}),
                  "typematerials": dogma_table(SOURCES, 32), "iconids": dogma_table({21: [(0.0, 1)]}, 32)}
        requests = [request(24700, 340000, dogma_overrides={38: 420.0}, field_overrides={"mass": 5.0}),
                    request(5, 340004, 950000, source_icon_id=21, custom_icon_file=tool.icon_logical_path(950000))]
        expected, skipped = single_clone_sequence(tables, requests)
        actual = tool.compile_tables(tables.__getitem__, requests)
        self.assertEqual(actual.resources, expected)
        self.assertEqual((actual.changed_tables, actual.skipped_tables), (sorted(expected), skipped))
        self.assertEqual(skipped, {"requiredskillsfortypes": "source 5 has no identity record"})
        self.assertIn("iconids", actual.resources)

    def test_ct2_unknown_key_is_refused_by_name(self) -> None:
        base = {"packID": "a", "types": [{"typeID": 340900, "sourceTypeID": 971, "overrides": {"iconID": 1}}]}
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            cases = {
                "foo": {**base, "foo": 1},
                "colour": {**base, "types": [{**base["types"][0], "colour": 1}]},
                "speed": {**base, "types": [{**base["types"][0], "overrides": {"iconID": 1, "speed": 2}}]},
            }
            for key, pack in cases.items():
                with self.assertRaisesRegex(tool.ToolError, f"unknown key {key}"):
                    tool.load_pack(write_pack(directory, f"{key}.json", pack))
            tool.load_pack(write_pack(directory, "ok.json", base))
        self.assertEqual(len(tool.load_packs(tool.default_pack_paths())["packIDs"]), 14)

    def test_ct7_translations_reach_the_language_pickles(self) -> None:
        overrides = {"iconID": 1, "name": "Drill", "translations": {"de": {"name": "Bohrer"}}}
        base = {"packID": "a", "types": [{"typeID": 340900, "sourceTypeID": 971, "overrides": overrides}]}
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            tool.load_pack(write_pack(directory, "ok.json", base))
            bad = {**base, "types": [{**base["types"][0], "overrides": {**overrides,
                                                                        "translations": {"de": {"title": "x"}}}}]}
            with self.assertRaisesRegex(tool.ToolError, "unknown key title"):
                tool.load_pack(write_pack(directory, "bad.json", bad))
        source = inspect.getsource(tool)
        self.assertIn('translations=dict(overrides.get("translations", {}))', source)
        item = LocalizedItem(name="Drill", description="Drill text", name_message_id=900001,
                             description_message_id=900002, translations=overrides["translations"])
        seen: set[str] = set()
        texts = {}
        for language in ("de", "en-us"):
            payload = pickletools.optimize(pickle.dumps((language, {1: ("x", None, None)}), protocol=0))
            _language, messages = read_language_payload(patch_language_payload(payload, [item], seen))
            texts[language] = (messages[900001][0], messages[900002][0])
        self.assertEqual(texts, {"de": ("Bohrer", "Drill text"), "en-us": ("Drill", "Drill text")})
        self.assertEqual(seen, {"de", "en-us"})

    def test_ct7_translation_length_limits_match_the_server(self) -> None:
        def pack(text: dict[str, str]) -> dict[str, Any]:
            overrides = {"iconID": 1, "name": "Drill", "translations": {"de": text}}
            return {"packID": "a", "types": [{"typeID": 340900, "sourceTypeID": 971, "overrides": overrides}]}

        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            tool.load_pack(write_pack(directory, "ok.json", pack({"name": "x" * 100, "description": "x" * 3000})))
            for text, message in (({"name": "x" * 101}, "de.name must be a non-empty string of at most 100"),
                                  ({"description": "x" * 3001},
                                   "de.description must be a non-empty string of at most 3000"),
                                  ({"name": " "}, "de.name must be a non-empty string of at most 100")):
                with self.subTest(text=list(text)), self.assertRaisesRegex(tool.ToolError, message):
                    tool.load_pack(write_pack(directory, "bad.json", pack(text)))

    def test_ct3_dogma_override_only_on_carried_attributes(self) -> None:
        table = dogma_table(SOURCES)
        with self.assertRaisesRegex(tool.ToolError, "dogma.attributes 37 not on source 24700 - only attributes the "
                                                    "source record carries"):
            tool.require_dogma_attributes(table, [request(24700, 340000, dogma_overrides={37: 1.0, 38: 2.0})])
        planned = request(24700, 340000, dogma_overrides={38: 420.0})
        tool.require_dogma_attributes(table, [planned])
        compiled = tool.clone_integer_records(table, [
            (24700, 340000, lambda body, context: _patch_dogma(body, context, planned.dogma_overrides))], 24)
        tool.check_dogma_overrides(compiled, [planned])
        self.assertEqual(tool.read_dogma_attributes(compiled[32:], 340000), {3: 0.0, 38: 420.0})
        self.assertEqual(tool.read_dogma_attributes(compiled[32:], 24700), {3: 0.0, 38: 400.0}, "source unchanged")

    def test_ct4_icon_png_checked_and_indexed(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            for payload, message in ((png((32, 32)), "must be 64x64"), (png(mode="RGB"), "must be RGBA")):
                path = icon_pack(directory, payload)
                with self.assertRaisesRegex(tool.ToolError, message):
                    tool.load_packs([path], directory)
            good = png()
            path = icon_pack(directory, good)
            (directory / "icons" / "950000.png").write_bytes(png(mode="RGBA") + b"x")
            with self.assertRaisesRegex(tool.ToolError, "sha256 of .* the pack says"):
                tool.load_packs([path], directory)
            path = icon_pack(directory, good)
            packs = tool.load_packs([path], directory)
            self.assertEqual(packs["icons"][0]["payload"], good)
            tq = directory / "client" / "tq"
            tq.mkdir(parents=True)
            (tq / "resfileindex.txt").write_text("res:/a.png,ab/abc_1,00,1,1\n", "utf-8")
            (tq / "resfileindex_prefetch.txt").write_text("res:/a.png,ab/abc_1,00,1,1\n", "utf-8")
            index = tool.ResourceIndex.load(directory / "client")
            payloads, originals, entries = tool.icon_resources(index, packs["icons"])
            logical = "res:/ui/texture/icons/customtypes/950000.png"
            self.assertEqual([entry["logical"] for entry in entries], [logical])
            replacements, outputs = tool.stage_payloads(index, payloads, originals, directory / "staging")
            primary = outputs[tq / "resfileindex.txt"].decode("utf-8").splitlines()
            self.assertEqual(primary, ["res:/a.png,ab/abc_1,00,1,1", replacements[logical].render()])
            self.assertTrue(primary[1].startswith(logical + ","))
            self.assertNotIn(logical, outputs[tq / "resfileindex_prefetch.txt"].decode("utf-8"))
            self.assertEqual((directory / "staging" / "ResFiles" / replacements[logical].hashed_path).read_bytes(), good)

    def test_ct5_icon_change_forces_reapply(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            applied = tool.load_packs([icon_pack(directory, png())], directory)["packs"]
            self.assertTrue(tool.same_packs({"packs": applied}, tool.load_packs([directory / "design.json"], directory)["packs"]))
            changed = Image.new("RGBA", (64, 64), (255, 0, 0, 255))
            output = io.BytesIO()
            changed.save(output, "PNG")
            current = tool.load_packs([icon_pack(directory, output.getvalue())], directory)["packs"]
            self.assertFalse(tool.same_packs({"packs": applied}, current))

    def test_ct6_shared_icon_cloned_once(self) -> None:
        tables = {"types": dogma_table(SOURCES, 152), "typedogma": dogma_table(SOURCES),
                  "requiredskillsfortypes": dogma_table({24700: [(1.0, 3)]}),
                  "typematerials": dogma_table(SOURCES, 32), "iconids": dogma_table({21: [(0.0, 1)]}, 32)}
        icon = {"source_icon_id": 21, "custom_icon_file": tool.icon_logical_path(950000)}
        shared = tool.compile_tables(tables.__getitem__, [request(24700, 340000, 950000, **icon),
                                                          request(5, 340004, 950000, **icon)])
        self.assertTrue(tool.body_contains_root_key(shared.resources["iconids"][32:], 950000, 32))
        single = tool.compile_tables(tables.__getitem__, [request(24700, 340000, 950000, **icon)])
        self.assertEqual(shared.resources["iconids"], single.resources["iconids"])
        with self.assertRaisesRegex(tool.CfsdEncodingError, "icon 950000: requests disagree on template/file"):
            tool.compile_tables(tables.__getitem__, [
                request(24700, 340000, 950000, **icon),
                request(5, 340004, 950000, source_icon_id=21, custom_icon_file=tool.icon_logical_path(950001))])


LOADERS = {"types": "typesLoader", "typedogma": "typeDogmaLoader", "requiredskillsfortypes": "requiredSkillsForTypesLoader",
           "typematerials": "typeMaterialsLoader", "iconids": "iconIDsLoader"}


def fake_client(directory: Path, build: int, fingerprints: dict[str, str] | None = None) -> Path:
    """A client folder with the five item tables (synthetic payloads, header fingerprints of the known layouts)."""
    client = directory / "client"
    (client / "tq" / "bin64").mkdir(parents=True)
    (client / "tq" / "start.ini").write_text(f"[main]\nversion = 99.01\nbuild = {build}\n", "utf-8")
    rows = []
    for name, loader in LOADERS.items():
        (client / "tq" / "bin64" / f"{loader}.pyd").write_bytes(b"")
        fingerprint = (fingerprints or {}).get(name) or next(iter(fsd_profile.LAYOUTS[name]))
        payload = bytes.fromhex(fingerprint) + dogma_table(SOURCES)[16:]
        hashed = f"aa/{name}_{tool.md5_bytes(payload)}"
        (client / "ResFiles" / "aa").mkdir(parents=True, exist_ok=True)
        (client / "ResFiles" / hashed).write_bytes(payload)
        rows.append(f"res:/staticdata/{name}.fsdbinary,{hashed},{tool.md5_bytes(payload)},{len(payload)},{len(payload)}")
    for filename in tool.INDEX_FILES:
        (client / "tq" / filename).write_text("\n".join(rows) + "\n", "utf-8")
    return client


class Standalone(unittest.TestCase):
    def test_st1_no_import_outside_the_mod(self) -> None:
        sources = [CLIENT_TOOL_DIR / "apply_client_data.py", *sorted((CLIENT_TOOL_DIR / "fsd").glob("*.py"))]
        self.assertGreater(len(sources), 6)
        for path in sources:
            tree = ast.parse(path.read_text("utf-8"))
            names = [alias.name for node in ast.walk(tree) if isinstance(node, ast.Import) for alias in node.names]
            names += [node.module or "" for node in ast.walk(tree) if isinstance(node, ast.ImportFrom) and node.level == 0]
            self.assertEqual([name for name in names if name.startswith("elysian")], [], str(path))
            self.assertNotIn("sys.path.append", path.read_text("utf-8"), str(path))
        self.assertEqual(sorted(name for name in sys.modules if name.startswith("elysian")), [])


class BuildProfiles(unittest.TestCase):
    def test_bp1_unknown_build_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            client = fake_client(Path(temporary), 9999999)
            index = tool.ResourceIndex.load(client)
            with self.assertRaisesRegex(tool.ToolError, r"no profile for client build 9999999 in .*ApplyClientData\.bat profile"):
                tool.supported_profile(index)

    def test_bp2_changed_layout_or_profile_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            client = fake_client(Path(temporary), 3724492, {"typedogma": "00" * 16})
            with self.assertRaisesRegex(tool.ToolError, "typedogma: schema fingerprint 0+ has no known native layout"):
                tool.supported_profile(tool.ResourceIndex.load(client))
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            client = fake_client(directory, 3724492)
            (client / "tq" / "bin64" / "typesLoader.pyd").rename(client / "tq" / "bin64" / "typesV2Loader.pyd")
            with self.assertRaisesRegex(tool.ToolError, "types: no generated loader"):
                tool.supported_profile(tool.ResourceIndex.load(client))
            stored = json.loads((tool.PROFILES_DIR / "build-3724492.json").read_text("utf-8"))
            stored["tables"]["types"]["loaderModule"] = "typesV2Loader"
            profiles = directory / "profiles"
            profiles.mkdir()
            (profiles / "build-3724492.json").write_text(json.dumps(stored), "utf-8")
            (client / "tq" / "bin64" / "typesV2Loader.pyd").rename(client / "tq" / "bin64" / "typesLoader.pyd")
            with self.assertRaisesRegex(tool.ToolError, "types: loaderModule is 'typesLoader', the profile says 'typesV2Loader'"):
                tool.supported_profile(tool.ResourceIndex.load(client), profiles)

    def test_bp3_shipped_profiles_match_the_known_layouts(self) -> None:
        for build in (3396210, 3724492):
            stored = fsd_profile.load_build_profile(tool.PROFILES_DIR, build)
            self.assertTrue(stored["proof"]["success"])
            for name in fsd_profile.ITEM_TABLES:
                self.assertIn(stored["tables"][name]["schemaFingerprint"], fsd_profile.LAYOUTS[name])
        with tempfile.TemporaryDirectory() as temporary:
            client = fake_client(Path(temporary), 3724492)
            profile = tool.supported_profile(tool.ResourceIndex.load(client))
            self.assertEqual((profile.build, sorted(profile.tables)), (3724492, sorted(fsd_profile.ITEM_TABLES)))
            self.assertEqual(tool.default_sde_dir(profile.build).name, "eve-online-static-data-3724492-jsonl")


class StatePerBuild(unittest.TestCase):
    def test_sb1_other_build_state_is_archived_and_never_rolled_back(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            client = fake_client(directory, 3724492)
            state_dir = directory / "state"
            old = {"status": "applied", "build": 3396210, "client": str(client), "appliedAt": "x",
                   "tqRoot": str(client / "tq"), "backupDir": str(directory), "indexFiles": {}, "createdPayloads": []}
            tool.write_state(state_dir, old)
            self.assertFalse(tool.other_build_state({**old, "build": 3724492}, 3724492))
            self.assertTrue(tool.other_build_state({"status": "applied"}, 3724492))
            self.assertTrue(tool.other_build_state(old, tool.client_build(client)))
            args = tool.argparse.Namespace(state_dir=state_dir, force=True)
            with self.assertRaisesRegex(tool.ToolError, "belongs to client build 3396210, the client is build 3724492"):
                tool.command_rollback(args)
            archived = tool.archive_state(state_dir, old)
            self.assertEqual(archived.name, "state.3396210.json")
            self.assertIsNone(tool.read_state(state_dir))
            tool.write_state(state_dir, old)
            self.assertNotEqual(tool.archive_state(state_dir, old).name, "state.3396210.json", "an older archive is kept")

    def test_sb2_unreadable_client_is_refused_before_the_state_is_touched(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            client = fake_client(directory, 3724492)
            state_dir = directory / "state"
            tool.write_state(state_dir, {"status": "applied", "build": 3396210, "client": str(client), "appliedAt": "x",
                                         "tqRoot": str(client / "tq"), "backupDir": str(directory), "indexFiles": {},
                                         "createdPayloads": []})
            before = (state_dir / tool.STATE_FILE).read_bytes()
            no_build = fake_client(directory / "no-start-ini", 3724492)
            (no_build / "tq" / "start.ini").unlink()
            unknown = fake_client(directory / "unknown-build", 9999999)
            cases = {"typo": (directory / "typo-no-client", "cannot read the client folder"),
                     "no start.ini": (no_build, "names no client build"),
                     "no profile": (unknown, "no profile for client build 9999999")}
            for name, (folder, reason) in cases.items():
                for command in ("apply", "plan"):
                    stderr = io.StringIO()
                    with contextlib.redirect_stderr(stderr), contextlib.redirect_stdout(io.StringIO()):
                        code = tool.main([command, "--client", str(folder), "--state-dir", str(state_dir)])
                    self.assertEqual(code, 2, f"{command} {name}")
                    self.assertRegex(stderr.getvalue(), f"^REFUSED: .*{reason}", f"{command} {name}")
                    self.assertEqual(sorted(path.name for path in state_dir.iterdir()), [tool.STATE_FILE], name)
                    self.assertEqual((state_dir / tool.STATE_FILE).read_bytes(), before, name)

    def test_sb3_state_without_build_is_refused_unless_its_plan_names_the_build(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            client = fake_client(directory, 3724492)
            state_dir = directory / "state"
            legacy = {"status": "applied", "client": str(client), "appliedAt": "20261030-121818-757176",
                      "tqRoot": str(client / "tq"), "backupDir": str(directory),
                      "indexFiles": {"resfileindex.txt": {"originalSha256": "0" * 64, "appliedSha256": "1" * 64}},
                      "createdPayloads": []}
            tool.write_state(state_dir, legacy)
            before = (state_dir / tool.STATE_FILE).read_bytes()
            for argv in (["rollback", "--force"], ["rollback"], ["apply", "--client", str(client)]):
                stderr = io.StringIO()
                with contextlib.redirect_stderr(stderr), contextlib.redirect_stdout(io.StringIO()):
                    code = tool.main([*argv, "--state-dir", str(state_dir)])
                self.assertEqual(code, 2, argv)
                self.assertRegex(stderr.getvalue(), r"REFUSED: .*records no client build.*not even with --force.*"
                                                    r"rename it to state\.<old build>\.json", argv)
                self.assertEqual(sorted(path.name for path in state_dir.iterdir()), [tool.STATE_FILE], argv)
                self.assertEqual((state_dir / tool.STATE_FILE).read_bytes(), before, argv)
            plan_dir = state_dir / f"apply-{legacy['appliedAt']}"
            plan_dir.mkdir()
            (plan_dir / "plan.json").write_text(json.dumps({"client": str(client), "build": 3396210}), "utf-8")
            self.assertEqual(tool.state_with_build(state_dir, legacy)["build"], 3396210)
            with self.assertRaisesRegex(tool.ToolError, "belongs to client build 3396210, the client is build 3724492"):
                tool.command_rollback(tool.argparse.Namespace(state_dir=state_dir, force=True))
            self.assertEqual((state_dir / tool.STATE_FILE).read_bytes(), before)
            self.assertEqual(tool.archive_state(state_dir, tool.state_with_build(state_dir, legacy)).name,
                             "state.3396210.json")
            (plan_dir / "plan.json").write_text(json.dumps({"client": str(directory / "other"), "build": 3396210}),
                                                "utf-8")
            self.assertIsNone(tool.recorded_build(state_dir, legacy), "a plan of another client folder is ignored")


FINGERPRINT_VECTOR = [{"packID": "b", "file": "C:\\y\\b.json", "sha256": "1" * 64},
                      {"packID": "a", "file": "/x/a.json", "sha256": "0" * 64}]
FINGERPRINT_VECTOR_HEX = "0f4c2c0dbdd3f48c469054738a7ac028dd23f0f89477b0ff11ed0e8ef8279432"


def write_applied_state(state_dir: Path, client: Path, directory: Path, entries: list, **extra: object) -> None:
    index = client / "tq" / tool.INDEX_FILES[0]
    tool.write_state(state_dir, {
        "status": "applied", "build": 3724492, "client": str(client), "tqRoot": str(client / "tq"),
        "appliedAt": "x", "backupDir": str(directory), "createdPayloads": [], "packs": entries,
        "indexFiles": {index.name: {"originalSha256": "0" * 64, "appliedSha256": tool.sha256_file(index)}}, **extra})


def listing(directory: Path) -> list:
    return sorted((path.name, path.stat().st_mtime_ns) for path in directory.iterdir())


class StatusJson(unittest.TestCase):
    def run_status(self, client: Path, state_dir: Path, pack: Path | list, overlay: Path) -> dict:
        stdout = io.StringIO()
        packs = [arg for path in (pack if isinstance(pack, list) else [pack]) for arg in ("--pack", str(path))]
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(io.StringIO()):
            code = tool.main(["status", "--json", "--client", str(client), "--state-dir", str(state_dir),
                              *packs, "--dogma-overlays", str(overlay)])
        self.assertEqual(code, 0)
        lines = stdout.getvalue().splitlines()
        self.assertEqual(len(lines), 1, stdout.getvalue())
        return json.loads(lines[0])

    def entries(self, packs: list, overlay: Path) -> list:
        return tool.load_packs(packs)["packs"] + tool.overlay_pack_entries(tool.load_dogma_overlays(overlay))

    def test_sj2_status_names_added_removed_and_changed_packs(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            client = fake_client(directory, 3724492)
            state_dir = directory / "state"
            shipped = tool.default_pack_paths()
            data = directory / "data"
            data.mkdir()
            first, second = (data / shipped[0].name, data / shipped[1].name)
            first.write_bytes(shipped[0].read_bytes())
            second.write_bytes(shipped[1].read_bytes())
            first_id, second_id = (tool.load_pack(first)["packID"], tool.load_pack(second)["packID"])
            overlay = write_overlay(directory)
            write_applied_state(state_dir, client, directory, self.entries([first], overlay))
            before = listing(state_dir)
            report = self.run_status(client, state_dir, [first, second], overlay)
            self.assertEqual([report[key] for key in ("packsMatch", "packsAdded", "packsRemoved", "packsChanged",
                                                      "verdict")],
                             [False, [second_id], [], [], "stale"])
            self.assertEqual(listing(state_dir), before, "status writes nothing")
            self.assertIn(f"1 new pack ({second_id})", tool.verdict_text(report))
            self.assertEqual(report["packsCode"], tool.code_of(report["packsFingerprint"]))
            self.assertNotEqual(report["packsCode"], report["appliedPacksCode"])
            write_applied_state(state_dir, client, directory, self.entries([first, second], overlay))
            before = listing(state_dir)
            second.write_text(json.dumps(json.loads(second.read_text("utf-8")), indent=1), "utf-8")
            report = self.run_status(client, state_dir, [second], overlay)
            self.assertEqual([report[key] for key in ("packsAdded", "packsRemoved", "packsChanged", "verdict")],
                             [[], [first_id], [second_id], "stale"])
            self.assertEqual(listing(state_dir), before, "status writes nothing")

    def test_sj3_client_data_code_vector_and_format(self) -> None:
        fingerprint = tool.client_data_fingerprint(FINGERPRINT_VECTOR, 1)
        self.assertEqual(fingerprint, FINGERPRINT_VECTOR_HEX)
        self.assertEqual(tool.client_data_fingerprint(list(reversed(FINGERPRINT_VECTOR)), 1), fingerprint)
        self.assertEqual(tool.code_of(fingerprint), "ct-" + fingerprint[:8])
        self.assertNotEqual(tool.client_data_fingerprint(FINGERPRINT_VECTOR, 2), fingerprint)
        self.assertIsNone(tool.client_data_fingerprint([{"packID": "a", "file": "a.json"}], 1))
        self.assertEqual(tool.client_data_fingerprint(
            [*FINGERPRINT_VECTOR, {"packID": tool.SMB_OVERLAY_ID, "file": "o.json", "sha256": "2" * 64}], 1), fingerprint)
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            client = fake_client(directory, 3724492)
            state_dir = directory / "state"
            pack = tool.default_pack_paths()[0]
            overlay = write_overlay(directory)
            write_applied_state(state_dir, client, directory, self.entries([pack], overlay))
            report = self.run_status(client, state_dir, pack, overlay)
            self.assertEqual([report[key] for key in ("clientDataFormat", "stateClientDataFormat", "formatMatches",
                                                      "verdict")],
                             [tool.CLIENT_DATA_FORMAT, 1, True, "upToDate"])
            self.assertEqual(report["appliedPacksCode"], report["packsCode"])
            write_applied_state(state_dir, client, directory, self.entries([pack], overlay), clientDataFormat=0)
            report = self.run_status(client, state_dir, pack, overlay)
            self.assertEqual([report[key] for key in ("formatMatches", "packsMatch", "verdict")], [False, True, "stale"])
            self.assertIn("the client data tool changed", tool.verdict_text(report))

    def test_sv1_status_verdict_exit_codes(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            client = fake_client(directory, 3724492)
            pack = tool.default_pack_paths()[0]
            overlay = write_overlay(directory)
            common = ["--client", str(client), "--pack", str(pack), "--dogma-overlays", str(overlay)]

            def verdict(*state_dir: str) -> tuple[int, str]:
                stdout = io.StringIO()
                with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(io.StringIO()):
                    code = tool.main(["status", "--verdict", *common, *state_dir])
                self.assertEqual(len(stdout.getvalue().splitlines()), 1, stdout.getvalue())
                return code, stdout.getvalue()

            state_dir = directory / "state"
            self.assertEqual(verdict("--state-dir", str(state_dir))[0], 3)
            write_applied_state(state_dir, client, directory, self.entries([pack], overlay))
            code, text = verdict("--state-dir", str(state_dir))
            self.assertEqual(code, 0)
            self.assertIn("up to date", text)
            write_applied_state(state_dir, client, directory, self.entries([pack], overlay), status="applying")
            code, text = verdict("--state-dir", str(state_dir))
            self.assertEqual(code, 5)
            self.assertIn("rollback --force", text)
            write_applied_state(client / tool.LAUNCHER_STATE_RELATIVE, client, directory, self.entries([pack], overlay))
            empty = directory / "default-state"
            with unittest.mock.patch.object(tool, "DEFAULT_STATE_DIR", empty):
                code, text = verdict()
            self.assertEqual(code, 4)
            self.assertIn("Custom Types client data", text)
            self.assertIn("up to date", text)
            self.assertEqual(verdict("--state-dir", str(client / tool.LAUNCHER_STATE_RELATIVE))[0], 0,
                             "an explicit state folder is never the launcher's")
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                tool.main(["status", "--verdict", "--json", *common])

    def test_sa2_apply_reapplies_when_the_client_data_format_changed(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            client = fake_client(directory, 3724492)
            state_dir = directory / "state"
            pack = tool.default_pack_paths()[0]
            overlay = write_overlay(directory)
            argv = ["apply", "--client", str(client), "--state-dir", str(state_dir), "--pack", str(pack),
                    "--dogma-overlays", str(overlay)]

            def apply(**extra: object) -> tuple[int, list[str], str]:
                write_applied_state(state_dir, client, directory, self.entries([pack], overlay), **extra)
                calls: list[str] = []
                stdout = io.StringIO()
                with unittest.mock.patch.object(tool, "command_rollback", lambda args: calls.append("rollback") or 0), \
                        unittest.mock.patch.object(tool, "apply_fresh", lambda args: calls.append("apply") or 0), \
                        contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(io.StringIO()):
                    code = tool.main(argv)
                return code, calls, stdout.getvalue()

            code, calls, text = apply()
            self.assertEqual((code, calls), (0, []))
            self.assertIn("nothing to do", text)
            code, calls, text = apply(clientDataFormat=tool.CLIENT_DATA_FORMAT - 1)
            self.assertEqual((code, calls), (0, ["rollback", "apply"]))
            self.assertNotIn("nothing to do", text)

    def test_mk5_overlay_entry_without_the_marker_format_forces_reapply(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            client = fake_client(directory, 3724492)
            state_dir = directory / "state"
            pack = tool.default_pack_paths()[0]
            overlay = write_overlay(directory, markerCapacityM3=None, volumeRatio=0.6, maxCapacityM3=0)
            current = self.entries([pack], overlay)
            self.assertEqual(current[-1]["overlayFormat"], tool.SMB_OVERLAY_FORMAT)
            self.assertEqual(current[-1]["sha256"], tool.sha256_file(overlay), "the entry sha stays the file sha")
            old = [{key: value for key, value in entry.items() if key != "overlayFormat"} for entry in current]
            argv = ["apply", "--client", str(client), "--state-dir", str(state_dir), "--pack", str(pack),
                    "--dogma-overlays", str(overlay)]
            for entries, expected in ((current, []), (old, ["rollback", "apply"])):
                write_applied_state(state_dir, client, directory, entries)
                calls: list[str] = []
                with unittest.mock.patch.object(tool, "command_rollback", lambda args: calls.append("rollback") or 0), \
                        unittest.mock.patch.object(tool, "apply_fresh", lambda args: calls.append("apply") or 0), \
                        contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                    self.assertEqual(tool.main(argv), 0)
                self.assertEqual(calls, expected)
            report = self.run_status(client, state_dir, pack, overlay)
            self.assertEqual([report[key] for key in ("packsMatch", "overlayMatches", "verdict")], [True, False, "stale"])
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(io.StringIO()):
                tool.main(["status", "--client", str(client), "--state-dir", str(state_dir), "--pack", str(pack),
                           "--dogma-overlays", str(overlay)])
            self.assertIn(f"pack {tool.SMB_OVERLAY_ID} ({overlay}): applied by an older tool", stdout.getvalue())

    def test_sa3_apply_refuses_an_applied_state_without_index_files(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            client = fake_client(directory, 3724492)
            state_dir = directory / "state"
            tool.write_state(state_dir, {"status": "applied", "build": 3724492, "client": str(client),
                                         "appliedAt": "x", "packs": []})
            before = (state_dir / tool.STATE_FILE).read_bytes()
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr), contextlib.redirect_stdout(io.StringIO()):
                code = tool.main(["apply", "--client", str(client), "--state-dir", str(state_dir)])
            self.assertEqual(code, 2)
            self.assertRegex(stderr.getvalue(), "^REFUSED: .*records an apply without its client index files")
            self.assertEqual((state_dir / tool.STATE_FILE).read_bytes(), before)

    def test_sv2_interrupted_only_for_the_same_client_build(self) -> None:
        report = {"profileKnown": True, "status": "applying", "build": 3724492, "stateBuild": 3724492}
        self.assertEqual(tool.verdict_of(report), "interrupted")
        self.assertEqual(tool.verdict_of({**report, "stateBuild": 3396210}), "otherBuild")

    def test_sa1_apply_state_records_the_client_data_format(self) -> None:
        summary = {"build": 3724492, "packID": "a", "packIDs": ["a"], "packs": [], "typeIDs": [], "messageIDs": [],
                   "replacements": {}}
        index = tool.argparse.Namespace(client_root=Path("client"), tq_root=Path("client") / "tq")
        state = tool.applying_state("x", {"summary": summary, "replacements": {}}, index, Path("backup"), {}, [])
        self.assertEqual((state["status"], state["clientDataFormat"]), ("applying", tool.CLIENT_DATA_FORMAT))
        self.assertIn("applying_state(", inspect.getsource(tool.apply_fresh))

    def test_sj1_status_json_compares_state_index_packs_and_overlay(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            client = fake_client(directory, 3724492)
            state_dir = directory / "state"
            pack = tool.default_pack_paths()[0]
            overlay = write_overlay(directory)
            report = self.run_status(client, state_dir, pack, overlay)
            self.assertEqual({key: report[key] for key in ("applied", "status", "build", "profileKnown", "indexMatches",
                                                           "packsMatch", "overlayMatches")},
                             {"applied": False, "status": None, "build": 3724492, "profileKnown": True,
                              "indexMatches": False, "packsMatch": False, "overlayMatches": False})
            self.assertEqual(report["stateDir"], str(state_dir))
            self.assertFalse(state_dir.exists(), "status writes nothing")
            index = client / "tq" / tool.INDEX_FILES[0]
            entries = tool.load_packs([pack])["packs"] + tool.overlay_pack_entries(tool.load_dogma_overlays(overlay))
            tool.write_state(state_dir, {
                "status": "applied", "build": 3724492, "client": str(client), "tqRoot": str(client / "tq"),
                "appliedAt": "x", "backupDir": str(directory), "createdPayloads": [], "packs": entries,
                "indexFiles": {index.name: {"originalSha256": "0" * 64, "appliedSha256": tool.sha256_file(index)}}})
            report = self.run_status(client, state_dir, pack, overlay)
            self.assertEqual([report[key] for key in ("applied", "stateBuild", "indexMatches", "indexOriginal",
                                                      "packsMatch", "overlayMatches")],
                             [True, 3724492, True, False, True, True])
            write_overlay(directory, markerCapacityM3=2)
            index.write_text("changed\n", "utf-8")
            report = self.run_status(client, state_dir, pack, overlay)
            self.assertEqual([report[key] for key in ("indexMatches", "packsMatch", "overlayMatches")],
                             [False, True, False])
            unknown = fake_client(directory / "unknown", 9999999)
            report = self.run_status(unknown, directory / "other-state", pack, overlay)
            self.assertEqual((report["build"], report["profileKnown"]), (9999999, False))
            self.assertIn("no profile for client build 9999999", report["problem"])


def real_client_build() -> int:
    return tool.client_build(REAL_CLIENT) if (REAL_CLIENT / "tq" / "start.ini").is_file() else 0


@unittest.skipUnless(real_client_build() == 3724492, f"client build 3724492 not found at {REAL_CLIENT}")
class ClientBuild3724492(unittest.TestCase):
    def test_cb1_encoder_roundtrip_on_the_client_tables(self) -> None:
        index = tool.ResourceIndex.load(REAL_CLIENT)
        profile = tool.supported_profile(index)
        dogma = profile.table("typedogma").resource_path.read_bytes()
        header, body = _split(dogma)
        source = tool.read_dogma_attributes(body, 24700)
        attribute = min(source)
        clone_record_in_body(body, 24700, 349999, tool.TYPEDOGMA_STRIDE,
                             lambda payload, context: _patch_dogma(payload, context, {attribute: 1234.0}))
        self.assertEqual(tool.read_dogma_attributes(body, 349999), {**source, attribute: 1234.0})
        self.assertEqual(tool.read_dogma_attributes(body, 24700), source, "source unchanged")
        self.assertTrue(tool.body_contains_root_key(body, 349999, tool.TYPEDOGMA_STRIDE))
        self.assertEqual(struct.unpack_from("<Q", body, 8)[0], struct.unpack_from("<Q", dogma, 40)[0] + 1)
        types = profile.table("types").resource_path.read_bytes()
        _header, types_body = _split(types)
        request = tool.ItemCloneRequest(source_type_id=24700, target_type_id=349999, name_message_id=2999998,
                                        description_message_id=2999999, icon_id=0, market_group_id=None,
                                        field_overrides={"mass": 5.0})
        from fsd.items import _patch_types
        clone_record_in_body(types_body, 24700, 349999, tool.TYPES_STRIDE,
                             lambda payload, context: _patch_types(payload, context, request))
        self.assertTrue(tool.body_contains_root_key(types_body, 349999, tool.TYPES_STRIDE))
        self.assertFalse(tool.body_contains_root_key(types[32:], 349999, tool.TYPES_STRIDE))

    def test_cb2_effects_vector_layout_matches_the_sde(self) -> None:
        sde = tool.default_sde_dir(3724492) / "typeDogma.jsonl"
        if not sde.is_file():
            self.skipTest(f"SDE not found at {sde}")
        wanted = {47515, 202, 24700}
        expected: dict[int, list[tuple[int, int]]] = {}
        with sde.open(encoding="utf-8") as handle:
            for line in handle:
                row = json.loads(line)
                if row["_key"] in wanted:
                    expected[row["_key"]] = sorted((effect["effectID"], int(effect["isDefault"]))
                                                   for effect in row.get("dogmaEffects", []))
        index = tool.ResourceIndex.load(REAL_CLIENT)
        body = tool.supported_profile(index).table("typedogma").resource_path.read_bytes()[32:]
        self.assertEqual({key: tool.read_dogma_effects(body, key) for key in wanted}, expected)
        self.assertIn((6759, 0), expected[47515])
        self.assertIn((9, 1), expected[202])


def png_chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)


def stdlib_png(colour: int, channels: int, size: tuple[int, int] = (64, 64)) -> bytes:
    width, height = size
    rows = b"".join(b"\0" + bytes(width * channels) for _ in range(height))
    return (tool.PNG_SIGNATURE + png_chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, colour, 0, 0, 0))
            + png_chunk(b"IDAT", zlib.compress(rows)) + png_chunk(b"IEND", b""))


EFFECT_SOURCES = {24700: [(6568, 0)], 5: [(6568, 0), (9, 1)]}


def effect_tables() -> dict[str, bytes]:
    return {"types": dogma_table(SOURCES, tool.TYPES_STRIDE), "typedogma": dogma_table(SOURCES, effects=EFFECT_SOURCES),
            "requiredskillsfortypes": dogma_table({24700: [(1.0, 3)]}),
            "typematerials": dogma_table(SOURCES, 32), "iconids": dogma_table({21: [(0.0, 1)]}, 32)}


def effects_pack(directory: Path, effects: object) -> Path:
    return write_pack(directory, "effects.json", {
        "packID": "effects-test", "version": 1,
        "types": [{"typeID": 342000, "sourceTypeID": 24700, "overrides": {"name": "Test", "iconID": 21},
                   "dogma": {"attributes": {"38": 420}, "effects": effects}}],
    })


class DogmaEffects(unittest.TestCase):
    def test_de1_effects_key_is_checked(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            tool.load_pack(effects_pack(directory, [6988, 6759]))
            for effects, message in ((6759, "dogma.effects must be a list"),
                                     ([0], "dogma.effects 0 must be an effectID"),
                                     ([True], "dogma.effects True must be an effectID"),
                                     (["6759"], "dogma.effects '6759' must be an effectID"),
                                     ([6759, 6759], "dogma.effects lists an effect twice")):
                with self.subTest(effects=effects), self.assertRaisesRegex(tool.ToolError, message):
                    tool.load_pack(effects_pack(directory, effects))

    def test_de2_clone_gets_source_effects_plus_added_sorted_source_unchanged(self) -> None:
        tables = effect_tables()
        planned = request(24700, 340000, dogma_overrides={38: 420.0}, dogma_effects=(6759, 6988))
        tool.require_new_dogma_effects(tables["typedogma"], [planned])
        compiled = tool.compile_tables(tables.__getitem__, [planned, request(5, 340004)]).resources["typedogma"]
        tool.check_dogma_overrides(compiled, [planned])
        body = compiled[32:]
        self.assertEqual(tool.read_dogma_effects(body, 340000), [(6568, 0), (6759, 0), (6988, 0)])
        self.assertEqual(tool.read_dogma_effects(body, 24700), [(6568, 0)], "source unchanged")
        self.assertEqual(tool.read_dogma_effects(body, 340004), [(6568, 0), (9, 1)])
        self.assertEqual(tool.read_dogma_attributes(body, 340000), {3: 0.0, 38: 420.0})
        plain = [request(24700, 340000, dogma_overrides={38: 420.0}), request(5, 340004)]
        self.assertEqual(tool.compile_tables(tables.__getitem__, plain).resources["typedogma"],
                         single_clone_sequence(tables, plain)[0]["typedogma"], "no effects: bytes as before")
        with self.assertRaisesRegex(tool.ToolError, "type 340001: dogma.effects 6568 already on source 24700"):
            tool.require_new_dogma_effects(tables["typedogma"], [request(24700, 340001, dogma_effects=(6568,))])
        with self.assertRaisesRegex(tool.CfsdEncodingError, "already carries effect IDs 6568"):
            tool.compile_tables(tables.__getitem__, [request(24700, 340001, dogma_effects=(6568,))])

    def test_de3_plan_writes_effects_and_checks_them_natively(self) -> None:
        tables = effect_tables()
        native_effects = {24700: [6568], 342000: [6568, 6759, 6988]}

        def native_verify(host, loader_module, resource_path, probes, timeout=180):
            if loader_module == "typeDogmaLoader":
                return NativeReport(True, probes=[
                    {"key": probe["key"], "present": True,
                     "value": {"dogmaEffects": [{"effectID": effect} for effect in native_effects[probe["key"]]]}}
                    for probe in probes])
            return NativeReport(True, probes=[{"key": probe["key"], "present": True,
                                               "value": {"typeID": 342000, "typeNameID": name_id, "iconID": 21}}
                                              for probe in probes])

        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            client = fake_client(directory, 3724492)
            pack = effects_pack(directory, [6988, 6759])
            name_id = tool.MESSAGE_RANGE.start
            seen: list[tool.ItemCloneRequest] = []

            def compile_items(profile, requests):
                seen.extend(requests)
                return tool.compile_tables(tables.__getitem__, requests)

            with unittest.mock.patch.object(tool, "compile_items", compile_items), \
                    unittest.mock.patch.object(tool.NativeLoaderHost, "verify_table", native_verify):
                plan = tool.build_plan(client, [pack], directory / "staging", False, check="native")
                self.assertEqual(seen[0].dogma_effects, (6759, 6988))
                self.assertTrue(plan["summary"]["replacements"])
                native_effects[342000] = [6568, 6759]
                with self.assertRaisesRegex(tool.ToolError, r"native read of typedogma 342000: effects \[6568, 6759\] "
                                                            r"!= \[6568, 6759, 6988\]"):
                    tool.build_plan(client, [pack], directory / "staging-2", False, check="native")


class OfflineCheck(unittest.TestCase):
    def test_offline_plan_matches_native_plan(self) -> None:
        tables = {"types": dogma_table(SOURCES, tool.TYPES_STRIDE), "typedogma": dogma_table(SOURCES),
                  "requiredskillsfortypes": dogma_table({24700: [(1.0, 3)]}),
                  "typematerials": dogma_table(SOURCES, 32), "iconids": dogma_table({21: [(0.0, 1)]}, 32)}
        name_id = tool.MESSAGE_RANGE.start
        native_record = {"typeID": 342000, "typeNameID": name_id, "iconID": 21}

        def native_verify(host, loader_module, resource_path, probes, timeout=180):
            return NativeReport(True, probes=[{"key": probe["key"], "present": True, "value": native_record}
                                              for probe in probes])

        def refuse_verify(*args, **kwargs):
            raise AssertionError("offline mode called the native loader")

        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            client = fake_client(directory, 3724492)
            pack = write_pack(directory, "linux.json", {
                "packID": "linux-test", "version": 1,
                "types": [{"typeID": 342000, "sourceTypeID": 24700, "overrides": {"name": "Test", "iconID": 21}}],
            })
            summaries = {}
            for check, verify in (("native", native_verify), ("offline", refuse_verify)):
                with unittest.mock.patch.object(tool, "compile_items",
                                                lambda profile, requests: tool.compile_tables(tables.__getitem__, requests)), \
                        unittest.mock.patch.object(tool.NativeLoaderHost, "verify_table", verify):
                    plan = tool.build_plan(client, [pack], directory / f"staging-{check}", False, check=check)
                summaries[check] = plan["summary"]
        self.assertEqual(summaries["offline"]["replacements"], summaries["native"]["replacements"])
        self.assertTrue(summaries["native"]["replacements"])
        self.assertEqual(summaries["native"]["nativeCheck"], "types read back by the client loader")
        self.assertEqual(summaries["offline"]["nativeCheck"], tool.OFFLINE_CHECK_TEXT)

    def test_native_check_mode(self) -> None:
        self.assertEqual(tool.native_check_mode("auto", "nt"), "native")
        self.assertEqual(tool.native_check_mode("auto", "posix"), "offline")
        self.assertEqual(tool.native_check_mode("native", "posix"), "native")
        self.assertEqual(tool.native_check_mode("offline", "nt"), "offline")

    def test_client_running_reads_proc(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            proc = Path(temporary) / "proc"
            for name, cmdline in (("123", b"tq\\bin64\\ExeFile.exe\0-x\0"), ("self", b"exefile.exe\0"),
                                  ("456", b"/usr/bin/steam\0-silent\0")):
                (proc / name).mkdir(parents=True)
                (proc / name / "cmdline").write_bytes(cmdline)
            self.assertTrue(tool.client_running("posix", proc))
            (proc / "123" / "cmdline").unlink()
            self.assertFalse(tool.client_running("posix", proc))
            self.assertFalse(tool.client_running("posix", Path(temporary) / "missing"))
        calls = []

        def run(command, **kwargs):
            calls.append(command)
            return subprocess.CompletedProcess(command, 0, stdout="exefile.exe  4242 Console\n")

        self.assertTrue(tool.client_running("nt", Path("unused"), run))
        self.assertEqual(calls[0][0], "tasklist")

    def test_load_icon_without_pillow(self) -> None:
        rgba = stdlib_png(6, 4)
        broken = bytearray(rgba)
        broken[-1] ^= 0xFF
        with tempfile.TemporaryDirectory() as temporary, unittest.mock.patch.dict(sys.modules, {"PIL": None}):
            directory = Path(temporary)
            (directory / "icons").mkdir()

            def load(payload: bytes) -> bytes:
                (directory / "icons" / "950000.png").write_bytes(payload)
                entry = {"iconID": 950000, "file": "icons/950000.png", "sha256": hashlib.sha256(payload).hexdigest()}
                return tool.load_icon(entry, directory)

            self.assertEqual(load(rgba), rgba)
            with self.assertRaisesRegex(tool.ToolError, r"must be RGBA \(with alpha\), got RGB$"):
                load(stdlib_png(2, 3))
            with self.assertRaisesRegex(tool.ToolError, "is not a valid PNG"):
                load(bytes(broken))

    def test_profile_refused_offline(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            client = fake_client(directory, 3724492)
            profiles = directory / "profiles"
            profiles.mkdir()
            errors = io.StringIO()
            with contextlib.redirect_stderr(errors):
                code = tool.main(["profile", "--client", str(client), "--check", "offline",
                                  "--profiles-dir", str(profiles)])
            self.assertEqual(code, 2)
            self.assertIn("Windows", errors.getvalue())
            self.assertIn("--check native --python27", errors.getvalue())
            self.assertEqual(list(profiles.iterdir()), [])


FAKE_TOOL = """import sys
from pathlib import Path
here = Path(__file__).parent
if "--verdict" in sys.argv:
    (here / "verdict-args.txt").write_text("\\n".join(sys.argv[1:]), encoding="utf-8")
    print("verdict sentence")
    verdict = here / "verdict.txt"
    sys.exit(int(verdict.read_text(encoding="utf-8")) if verdict.exists() else 3)
(here / "args.txt").write_text("\\n".join(sys.argv[1:]), encoding="utf-8")
if (here / "fail.txt").exists():
    print("REFUSED: exefile.exe is running", file=sys.stderr)
    sys.exit(2)
print("tool ran")
"""


@unittest.skipUnless(os.name == "nt", "the batch launcher needs cmd.exe")
class BatchLauncher(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / "Eve JS (copy)"
        self.client_dir = self.root / "mods" / "customTypes" / "client"
        self.client_dir.mkdir(parents=True)
        (self.client_dir / "ApplyClientData.bat").write_bytes((CLIENT_TOOL_DIR / "ApplyClientData.bat").read_bytes())
        (self.client_dir / "apply_client_data.py").write_text(FAKE_TOOL, encoding="utf-8")
        self.eve = str(Path(self._tmp.name) / "EVE Online (tq)")
        self.env = dict(os.environ, CUSTOMTYPES_PYTHON=sys.executable, EVEJS_CLIENT_PYTHON27=sys.executable,
                        TEMP=self._tmp.name, TMP=self._tmp.name)
        self.env.pop("EVEJS_CLIENT_PATH", None)

    def tearDown(self):
        self._tmp.cleanup()

    def write_client_config(self):
        scripts = self.root / "tools" / "ClientSETUP" / "scripts"
        scripts.mkdir(parents=True)
        (scripts / "EvEJSConfig.bat").write_bytes(
            f'@echo off\r\nset "EVEJS_CLIENT_PATH={self.eve}"\r\n'.encode("ascii"))

    def run_bat(self, args: str = ""):
        bat =self.client_dir / "ApplyClientData.bat"
        command = f'cmd.exe /c ""{bat}" {args}"'
        result = subprocess.run(command, input="\r\n\r\n", capture_output=True, text=True,
                                env=self.env, timeout=60)
        args_file = self.client_dir / "args.txt"
        passed = args_file.read_text(encoding="utf-8").split("\n") if args_file.exists() else None
        return result, passed

    def test_double_click_applies_to_the_configured_client(self):
        self.write_client_config()
        result, passed = self.run_bat()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(passed, ["apply", "--client", self.eve])
        self.assertEqual((self.client_dir / "verdict-args.txt").read_text(encoding="utf-8").split("\n"),
                         ["status", "--verdict", "--client", self.eve])
        self.assertIn("verdict sentence", result.stdout)
        self.assertIn("Done: custom item data applied. Start the game.", result.stdout)

    def test_sb1_double_click_checks_first_and_applies_only_when_needed(self):
        text = (CLIENT_TOOL_DIR / "ApplyClientData.bat").read_text("utf-8")
        block = text[text.index("\n:guided_apply"):text.index("\n:detect_double_click")]
        self.assertLess(block.index("status --verdict"), block.index("apply --client"))
        self.write_client_config()
        expected = {"0": (0, "Done: nothing to do."), "4": (0, "verdict sentence"), "5": (1, "Failed: see above.")}
        for verdict, (code, line) in expected.items():
            (self.client_dir / "verdict.txt").write_text(verdict, encoding="utf-8")
            result, passed = self.run_bat()
            self.assertEqual(result.returncode, code, verdict + result.stdout + result.stderr)
            self.assertIsNone(passed, f"verdict {verdict} must not apply")
            self.assertIn(line, result.stdout, verdict)
            self.assertNotIn("Close the EVE client", result.stdout, verdict)

    def test_double_click_repeats_the_last_error_line(self):
        self.write_client_config()
        (self.client_dir / "fail.txt").write_text("1", encoding="utf-8")
        result, _ = self.run_bat()
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("Failed: REFUSED: exefile.exe is running", result.stdout)
        self.assertNotIn("Done:", result.stdout)

    def test_double_click_without_client_config_points_to_client_setup(self):
        result, passed = self.run_bat()
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIsNone(passed)
        self.assertIn("Run EveJS Client Setup first", result.stdout)

    def test_explicit_command_is_passed_through_unchanged(self):
        self.write_client_config()
        result, passed = self.run_bat('status --client "D:\\EVE (x)"')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(passed, ["status", "--client", "D:\\EVE (x)"])
        self.assertNotIn("Done:", result.stdout)
        self.assertNotIn("EVE client:", result.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
