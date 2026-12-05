"use strict";

const assert = require("node:assert");

const { parseHullCaps, applyHullCap, ladderClassOf, HULL_LADDER, SIZE_BY_GROUP, UNCAPPED_GROUPS,
  OFF_CATALOG_SIZE_BY_GROUP } = require("../../lib/bounty/hullCaps");
const { buildGroupIndex, hullClassOf } = require("../../lib/playerHunt/policy");
const { TYPES } = require("../../lib/battle/data/strengthCatalog");
const { HULL_LADDER: SCENE_LADDER } = require("../../lib/adapter/bountyScene");

const DEFAULT_CAPS = "frigate:2:destroyer,destroyer:2:cruiser,cruiser:3:battlecruiser,battlecruiser:4:battleship";

module.exports = ({ test }) => {
  test("HC1 parseHullCaps: default CSV, empty, bad class, bad count, duplicate", () => {
    assert.deepStrictEqual(HULL_LADDER, SCENE_LADDER, "the ladder of the bounty scene");
    const ok = parseHullCaps(DEFAULT_CAPS);
    assert.strictEqual(ok.ok, true);
    assert.deepStrictEqual([...ok.caps].map(([k, v]) => [k, v.maxEscorts, v.maxHull]), [
      ["frigate", 2, "destroyer"], ["destroyer", 2, "cruiser"], ["cruiser", 3, "battlecruiser"],
      ["battlecruiser", 4, "battleship"]]);
    assert.deepStrictEqual([parseHullCaps("").ok, parseHullCaps("").caps.size], [true, 0]);
    for (const bad of ["frigate:2:titan", "shuttle:2:frigate", "frigate:-1:destroyer", "frigate:11:destroyer",
      "frigate:2", "frigate:2:destroyer,frigate:1:frigate", null]) {
      const r = parseHullCaps(bad);
      assert.strictEqual(r.ok, false, String(bad));
      assert.strictEqual(typeof r.detail, "string");
    }
  });

  test("HC2 applyHullCap: frigate cut, commander boss lowered, no cap = unchanged, small squad untouched", () => {
    const caps = parseHullCaps(DEFAULT_CAPS).caps;
    const boss = { kind: "commander", hullClass: "battlecruiser" };
    const escorts = [{ hullClass: "cruiser" }, { hullClass: "battlecruiser" }, { hullClass: "cruiser" },
      { hullClass: "battlecruiser" }];
    const cut = applyHullCap(boss, escorts, caps.get("frigate"));
    assert.deepStrictEqual(cut, { boss: { kind: "hull", hullClass: "destroyer" },
      escorts: [{ hullClass: "destroyer" }, { hullClass: "destroyer" }], capped: true });
    const same = applyHullCap(boss, escorts, caps.get("battleship") || null);
    assert.deepStrictEqual([same.boss, same.escorts, same.capped], [boss, escorts, false]);
    const small = applyHullCap({ kind: "hull", hullClass: "frigate" }, [{ hullClass: "frigate" }], caps.get("cruiser"));
    assert.deepStrictEqual(small, { boss: { kind: "hull", hullClass: "frigate" }, escorts: [{ hullClass: "frigate" }],
      capped: false });
    const fitCommander = applyHullCap(boss, [], caps.get("battlecruiser"));
    assert.deepStrictEqual([fitCommander.boss, fitCommander.capped], [boss, false], "a fitting officer stays");
  });

  test("HC3 ladderClassOf: specialised hulls by group size, uncapped and unknown = null", () => {
    assert.strictEqual(ladderClassOf("tackle", 831), "frigate");
    assert.strictEqual(ladderClassOf("tackle", 894), "cruiser");
    assert.strictEqual(ladderClassOf("industrial", 463), "battlecruiser");
    assert.strictEqual(ladderClassOf("frigate", null), "frigate");
    for (const [cls, groupId] of [["capital", 485], ["industrial", 513], [null, 999999], ["capsule", 831]]) {
      assert.strictEqual(ladderClassOf(cls, groupId), null, `${cls}/${groupId}`);
    }
    const caps = parseHullCaps(DEFAULT_CAPS).caps;
    const escorts = [{ hullClass: "battlecruiser" }, { hullClass: "cruiser" }, { hullClass: "cruiser" },
      { hullClass: "battlecruiser" }];
    const cut = applyHullCap({ kind: "commander", hullClass: "battlecruiser" }, escorts,
      caps.get(ladderClassOf("tackle", 831)));
    assert.strictEqual(cut.capped, true);
    assert.ok(cut.escorts.length <= 2);
    for (const e of [cut.boss, ...cut.escorts]) assert.ok(HULL_LADDER.indexOf(e.hullClass) <= 1, e.hullClass);
  });

  test("HC4 officer boss inside the cap keeps its kind, outside it becomes the cap hull", () => {
    const caps = parseHullCaps(DEFAULT_CAPS).caps;
    const commander = { kind: "commander", hullClass: "battlecruiser", profileId: "p1" };
    assert.deepStrictEqual(applyHullCap(commander, [], caps.get("cruiser")).boss, commander);
    assert.deepStrictEqual(applyHullCap(commander, [], caps.get("frigate")).boss,
      { kind: "hull", hullClass: "destroyer" });
    const capital = { kind: "capital", hullClass: "battleship" };
    assert.deepStrictEqual(applyHullCap(capital, [], caps.get("battlecruiser")).boss, capital);
  });

  test("HC5 every catalog group outside the ladder is mapped or explicitly uncapped", () => {
    const missing = new Set();
    for (const row of Object.values(TYPES)) {
      if (HULL_LADDER.includes(row.hullGroup) || row.hullGroup === "capsule") continue;
      if (!SIZE_BY_GROUP.has(row.groupId) && !UNCAPPED_GROUPS.has(row.groupId)) missing.add(row.groupId);
    }
    assert.deepStrictEqual([...missing], []);
    for (const g of SIZE_BY_GROUP.keys()) assert.ok(!UNCAPPED_GROUPS.has(g), String(g));
    const catalogGroups = new Set(Object.values(TYPES).map((row) => row.groupId));
    for (const g of OFF_CATALOG_SIZE_BY_GROUP.keys()) {
      assert.ok(!catalogGroups.has(g) && !SIZE_BY_GROUP.has(g) && !UNCAPPED_GROUPS.has(g), String(g));
    }
  });

  test("HC6 off-catalog hulls: strategic cruiser capped as cruiser, corvette and shuttle as frigate", () => {
    const groupIndex = buildGroupIndex(TYPES);
    const ship = (groupId) => ({ characterId: 1, typeId: 999999001, groupId });
    const caps = parseHullCaps(DEFAULT_CAPS).caps;
    const boss = { kind: "commander", hullClass: "battleship" };
    const escorts = [{ hullClass: "battleship" }, { hullClass: "battlecruiser" }, { hullClass: "cruiser" },
      { hullClass: "battleship" }];
    const expected = { 963: "cruiser", 237: "frigate", 31: "frigate" };
    for (const [groupId, cls] of Object.entries(expected).map(([g, c]) => [Number(g), c])) {
      const hull = hullClassOf(ship(groupId), TYPES, groupIndex);
      assert.strictEqual(hull, null, `group ${groupId} is outside the catalog`);
      assert.strictEqual(ladderClassOf(hull, groupId), cls, String(groupId));
      const cap = caps.get(cls);
      const cut = applyHullCap(boss, escorts, cap);
      assert.strictEqual(cut.capped, true, String(groupId));
      assert.ok(cut.escorts.length <= cap.maxEscorts, String(groupId));
      for (const e of [cut.boss, ...cut.escorts]) {
        assert.ok(HULL_LADDER.indexOf(e.hullClass) <= HULL_LADDER.indexOf(cap.maxHull), `${groupId} ${e.hullClass}`);
      }
    }
    assert.strictEqual(ladderClassOf("capsule", 963), null);
    assert.strictEqual(ladderClassOf("tackle", 963), null);
  });
};
