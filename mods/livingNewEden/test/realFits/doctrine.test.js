"use strict";

const assert = require("node:assert");

const doctrines = require("../../lib/realFits/data/doctrines");
const { createFitSelector, parseBands } = require("../../lib/realFits/doctrine");
const { pilotIdentity } = require("../../lib/realFits/identity");
const { createRealFits } = require("../../lib/realFits/runtime");
const { createFitPilots, NO_FIT_PILOTS } = require("../../lib/materialization/fitPilots");
const { isValidCharacterName } = require("../../lib/names");

const GURISTAS = 500010;
const SEED = 424242;

function fit(fitKey, shipTypeId, hullGroup, raceId, factionId, sizeClass, tier, prop) {
  return { fitKey, shipTypeId, hullGroup, raceId, factionId, sizeClass, tier, prop,
    modules: [{ typeId: 2000, flagId: 27 }], charges: [] };
}

const FITS = [
  fit("1-a", 1, "frigate", 1, 0, 1, 1, 1),
  fit("2-a", 2, "frigate", 8, 0, 1, 1, 0),
  fit("3-a", 3, "frigate", 1, 0, 1, 3, 0),
  fit("4-a", 4, "frigate", 1, GURISTAS, 1, 1, 0),
  fit("5-a", 5, "battleship", 1, 0, 3, 1, 2),
];

function catalogOf(fits) {
  const groups = [...new Set(fits.map((f) => f.hullGroup))].sort();
  return {
    get: (key) => fits.find((f) => f.fitKey === key) || null,
    list: (group) => fits.filter((f) => f.hullGroup === group),
    hull: (typeId) => ({ name: `Hull${typeId}` }),
    hullGroups: () => groups,
  };
}

const BAND_CONFIG = {
  highsec: { hullGroups: "frigate,destroyer,cruiser", maxTier: 2, factionHullPermille: 0, maxDpsBySize: "150,350,700" },
  lowsec: { hullGroups: "frigate,battlecruiser", maxTier: 3, factionHullPermille: 30, maxDpsBySize: "0,0,0" },
  nullsec: { hullGroups: "frigate,battleship", maxTier: 3, factionHullPermille: 80, maxDpsBySize: "0,0,0" },
  wormhole: { hullGroups: "", maxTier: 3, factionHullPermille: 80, maxDpsBySize: "0,0,0" },
};

const INDEX = new Map([
  [`${GURISTAS}:frigate`, ["1-a", "2-a", "3-a", "4-a"].map((k) => `lne_fit_${GURISTAS}_${k}`)],
  [`${GURISTAS}:battleship`, [`lne_fit_${GURISTAS}_5-a`]],
]);

function selector(reference, bandOverrides) {
  const parsed = parseBands({ ...BAND_CONFIG, ...(bandOverrides || {}) });
  assert.strictEqual(parsed.ok, true, JSON.stringify(parsed));
  return createFitSelector({ index: INDEX, catalog: catalogOf(FITS), doctrines, bands: parsed.bands, reference });
}

function keysOver(select, q, n) {
  const keys = new Set();
  for (let i = 0; i < n; i += 1) {
    const r = select({ ...q, seedKey: `fleet-${i}:m0` });
    if (r.ok) keys.add(r.fitKey);
  }
  return keys;
}

function realFitsWith(liveEnabled) {
  return createRealFits({
    config: { enabled: true, profiles: { enabled: true, factions: String(GURISTAS), maxFitsPerGroup: 12, maxRows: 100,
      maxChargesPerModule: 10, minDpsPermille: 0 }, live: { enabled: liveEnabled }, identity: { enabled: true },
    band: BAND_CONFIG },
    loadCatalog: () => ({ ok: true, catalog: catalogOf(FITS) }),
    doctrines,
  });
}

module.exports = ({ test }) => {
  test("RFD1 selectFit: same seedKey same profile, band filters hull group, tier and faction hulls, typeId first",
    () => {
      const select = selector(null);
      const q = { factionId: GURISTAS, hullGroup: "frigate", band: "highsec", seedKey: "b1:m3", worldSeed: SEED };
      const first = select(q);
      assert.strictEqual(first.ok, true, JSON.stringify(first));
      assert.deepStrictEqual(select({ ...q }), first, "restart and re-materialization pick the same fit");
      assert.ok(first.profileId.startsWith(`lne_fit_${GURISTAS}_`));
      const high = keysOver(select, q, 200);
      const nullsec = keysOver(select, { ...q, band: "nullsec" }, 200);
      assert.deepStrictEqual([...high].sort(), ["1-a", "2-a"], "tier 3 and faction hulls excluded in highsec");
      assert.ok(nullsec.has("3-a") && nullsec.has("4-a"), [...nullsec].join(","));
      assert.deepStrictEqual(select({ ...q, hullGroup: "battleship" }), { ok: false, reason: "BAND_EXCLUDED" });
      assert.strictEqual(select({ ...q, hullGroup: "battleship", band: "nullsec" }).fitKey, "5-a");
      assert.deepStrictEqual(select({ ...q, band: "wormhole" }), { ok: false, reason: "BAND_EXCLUDED" });
      assert.deepStrictEqual(select({ ...q, hullGroup: "cruiser" }), { ok: false, reason: "NO_FIT" });
      for (let i = 0; i < 20; i += 1) {
        assert.strictEqual(select({ ...q, typeId: 2, seedKey: `t${i}` }).fitKey, "2-a", "typeId has priority");
      }
      assert.deepStrictEqual(select({ ...q, band: "other" }), { ok: false, reason: "INVALID_INPUT" });
      assert.deepStrictEqual(select({ ...q, seedKey: "" }), { ok: false, reason: "INVALID_INPUT" });
      assert.strictEqual(select({ ...q, hullGroup: "battleship", band: "nullsec" }).prop, 2);
    });

  test("RFD2 selectFit dps limit: a fit above the band limit is never chosen, limit 0 = no filter, all above = "
    + "BAND_EXCLUDED", () => {
    const refs = { "1-a": 200, "2-a": 100, "3-a": 90, "4-a": 90, "5-a": 900 };
    const reference = { get: (k) => (refs[k] === undefined ? null : { dps: { total: refs[k] } }) };
    const q = { factionId: GURISTAS, hullGroup: "frigate", band: "highsec", seedKey: "x", worldSeed: SEED };
    assert.deepStrictEqual([...keysOver(selector(reference), q, 100)], ["2-a"]);
    const open = selector(reference, { highsec: { ...BAND_CONFIG.highsec, maxDpsBySize: "0,0,0" } });
    assert.deepStrictEqual([...keysOver(open, q, 200)].sort(), ["1-a", "2-a"]);
    const tight = selector(reference, { highsec: { ...BAND_CONFIG.highsec, maxDpsBySize: "50,350,700" } });
    assert.deepStrictEqual(tight(q), { ok: false, reason: "BAND_EXCLUDED" });
    assert.strictEqual(parseBands({ ...BAND_CONFIG, lowsec: { ...BAND_CONFIG.lowsec, maxDpsBySize: "1,2" } }).ok,
      false);
  });

  test("RFD3 pilotIdentity: deterministic valid name, fleet corporation first, then corporationForRole", () => {
    const base = { factionId: GURISTAS, seedKey: "b1:m3", worldSeed: SEED };
    const a = pilotIdentity({ ...base, fleetCorporationId: 98000001, corporationForRole: () => 1 });
    assert.deepStrictEqual(pilotIdentity({ ...base, fleetCorporationId: 98000001 }).slimName, a.slimName);
    assert.strictEqual(isValidCharacterName(a.slimName).ok, true, a.slimName);
    assert.strictEqual(a.ownerId, 98000001);
    const roles = [];
    const b = pilotIdentity({ ...base, fleetCorporationId: null,
      corporationForRole: (f, role) => { roles.push([f, role]); return 98000777; } });
    assert.strictEqual(b.ownerId, 98000777);
    assert.deepStrictEqual(roles, [[GURISTAS, "default"]]);
    assert.strictEqual(pilotIdentity({ ...base, corporationForRole: () => { throw new Error("x"); } }).ownerId, null);
    assert.notStrictEqual(pilotIdentity({ ...base, seedKey: "b1:m4" }).slimName, null);
    assert.deepStrictEqual(pilotIdentity({ ...base, worldSeed: "x" }), { slimName: null, ownerId: null });
  });

  test("RFD4 livePilots + materialization glue: fitSelect by system band, spec gets pilot and owner, flag off = "
    + "unchanged", () => {
    const rf = realFitsWith(true);
    assert.strictEqual(rf.livePilots({ worldSeed: SEED }), null, "no built rows yet");
    assert.strictEqual(rf.build().ok, true);
    const lp = rf.livePilots({ worldSeed: SEED, corporationForRole: () => 98000555 });
    const glue = createFitPilots({ getLivePilots: () => lp, secClassOf: (id) => (id === 1 ? "nullsec" : null) });
    const opts = glue.optionsFor(1);
    assert.strictEqual(typeof opts.fitSelect, "function");
    assert.deepStrictEqual(glue.optionsFor(2), {}, "unknown band keeps the old path");
    const profileId = opts.fitSelect({ factionId: GURISTAS, hullGroup: "battleship", typeId: null, seedKey: "h:m0" });
    assert.strictEqual(profileId, `lne_fit_${GURISTAS}_5-a`);
    assert.strictEqual(opts.fitSelect({ factionId: GURISTAS, hullGroup: "titan", seedKey: "h:m0" }), null);
    const spec = glue.specFor({ profileId, anchorDescriptor: {} }, { factionId: GURISTAS, seedKey: "h:m0",
      corporationId: null });
    assert.strictEqual(spec.pilot.chaseTier, "large");
    assert.strictEqual(isValidCharacterName(spec.pilot.slimName).ok, true);
    assert.strictEqual(spec.ownerId, 98000555);
    const kept = glue.specFor({ profileId, ownerId: 98000001 }, { factionId: GURISTAS, seedKey: "h:m0",
      corporationId: 98000002 });
    assert.strictEqual(kept.ownerId, 98000001, "an owner set by the caller wins");
    const old = { profileId: "guristas_frigate_1" };
    assert.strictEqual(glue.specFor(old, { factionId: GURISTAS, seedKey: "h:m0" }), old);
    assert.strictEqual(rf.stats()["live.selected"], 1);

    const off = realFitsWith(false);
    off.build();
    assert.strictEqual(off.livePilots({ worldSeed: SEED }), null);
    assert.deepStrictEqual(NO_FIT_PILOTS.optionsFor(1), {});
    assert.strictEqual(NO_FIT_PILOTS.specFor(old, {}), old);
  });
};
