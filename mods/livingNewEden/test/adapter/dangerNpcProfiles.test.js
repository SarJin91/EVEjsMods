"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const profiles = require("../../lib/adapter/dangerNpcProfiles");
const doctrines = require("../../lib/realFits/data/doctrines");
const factionLive = require("../../lib/adapter/data/factionLiveProfiles");
const { applyRoleProfiles } = require("../../lib/materialization/roleProfiles");

const DANGER_DIR = path.join(__dirname, "..", "..", "..", "dangerNPC");

function realApi(dpsEnabled) {
  const { createApi } = require(path.join(DANGER_DIR, "lib", "api"));
  const catalog = require(path.join(DANGER_DIR, "lib", "roles", "catalog"));
  return createApi({ config: { enabled: true, fits: { dpsEnabled }, roles: {} }, registry: {}, catalog,
    loadouts: { check: () => ({ ok: true, invalid: new Set() }) } });
}

module.exports = ({ test, skip }) => {
  const haveMod = fs.existsSync(path.join(DANGER_DIR, "lib", "api", "index.js"));
  const withMod = (name, fn) => (haveMod ? test(name, fn) : skip(name, "mods/dangerNPC not present"));

  withMod("DNP1 role profile rows carry the faction identity and the loadout of the dangerNPC fit", () => {
    const built = profiles.buildDangerNpcProfileRows({ read: { ok: true, api: realApi(false) }, doctrines });
    assert.strictEqual(built.ok, true, JSON.stringify(built));
    const rows = built.rows[profiles.PROFILES_TABLE];
    assert.ok(rows.length > 0);
    const logi = built.index["500001|logistics"];
    assert.strictEqual(logi.role, "logistics");
    const caldari = rows.find((r) => r.profileID === logi.profileId);
    assert.deepStrictEqual([caldari.factionID, caldari.corporationID, caldari.loadoutID, caldari.name],
      [500001, 1000035, `dangernpc_${logi.fitId}`, "Caldari Navy Logistics"]);
    const guristas = rows.find((r) => r.profileID === built.index["500010|tackle"].profileId);
    assert.deepStrictEqual([guristas.factionID, guristas.corporationID, guristas.securityStatus,
      guristas.lootTableID, guristas.bounty], [500010, 1000127, -5, doctrines.BY_SIZE["1"].lootTableId,
      doctrines.BY_SIZE["1"].bounty]);
    const soe = rows.find((r) => r.profileID === built.index["500016|ewar"].profileId);
    assert.deepStrictEqual([soe.corporationID, soe.behaviorProfileID],
      [1000130, factionLive.FACTION_LIVE_PROFILES[500016].byClass.frigate.behaviorProfileId]);
    assert.ok(Object.values(built.index).every((e) => e.role !== "dps"), "no dps rows without dpsFits");
    assert.ok(rows.every((r) => r.profileID.startsWith(`lne_danger_${r.factionID}_`)));
    const withDps = profiles.buildDangerNpcProfileRows({ read: { ok: true, api: realApi(true) }, doctrines,
      dpsFits: true });
    assert.strictEqual(withDps.index["500001|cruiser"].role, "dps");
  });

  withMod("OH a faction with own hulls gets no dangerNPC row, only ownHull entries, and keeps its LIVE profile", () => {
    const built = profiles.buildDangerNpcProfileRows({ read: { ok: true, api: realApi(true) }, doctrines,
      dpsFits: true });
    assert.strictEqual(built.ok, true, JSON.stringify(built));
    assert.ok(!built.rows[profiles.PROFILES_TABLE].some((r) => r.factionID === 500029), "no fit rows");
    const own = Object.keys(built.index).filter((k) => k.startsWith("500029|"));
    assert.ok(own.length > 0);
    assert.ok(own.every((k) => built.index[k].ownHull === true && built.index[k].profileId === undefined), own.join());
    assert.strictEqual(built.index["500016|cruiser"].role, "dps");
    const kept = "lne_faction_500029_destroyer";
    const applied = applyRoleProfiles({ members: [{ memberKey: "m1", factionId: 500029, hullGroup: "destroyer" }],
      profiles: [kept], roles: ["logistics"], index: built.index, dpsFits: true });
    assert.deepStrictEqual([applied.profiles, applied.noFit, applied.ownHull, applied.roleOf.get("m1")],
      [[kept], 0, 1, { role: "dps", fitId: null }]);
  });

  test("DNP2 without the API the wrap injects no row", () => {
    profiles._resetForTest();
    try {
      const vendor = Object.freeze([{ profileID: "vendor" }]);
      const exportsObject = { getCapitalNpcGeneratedRows: () => vendor };
      const r = profiles.install(exportsObject, { build: () => profiles.buildDangerNpcProfileRows({
        read: { ok: false, reason: "NOT_LOADED" }, doctrines }) });
      assert.strictEqual(r.ok, true);
      assert.strictEqual(exportsObject.getCapitalNpcGeneratedRows("npcProfiles"), vendor);
      assert.deepStrictEqual(profiles.installedIndex(), { ok: false, reason: "NOT_BUILT" });
    } finally {
      profiles._resetForTest();
    }
  });
};
