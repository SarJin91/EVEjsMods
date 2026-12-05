"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { installCustomsOwnerOverlay, isDefaultInterBusOffice, VENDOR_ANCHORS, WRAPPED_EXPORTS } =
  require("../../lib/adapter/customsOwner");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SERVER_SRC = path.resolve(MOD_DIR, "..", "..", "server", "src");

const OFFSET = 1_200_000_000_000;
const INTERBUS = 1000148;
const GROUP = 1025;
const OWNED_SYSTEM = 30000001;
const OTHER_SYSTEM = 30000009;
const PIRATE_CORP = 1000127;

function office(planetId, systemId, extra = {}) {
  return { itemID: OFFSET + planetId, typeID: 4318, groupID: GROUP, ownerID: INTERBUS, corporationID: INTERBUS,
    allianceID: 0, solarSystemID: systemId, planetID: planetId, taxRates: { corporation: 0.05 }, ...extra };
}

function fakeVendor() {
  const records = new Map();
  const add = (r) => records.set(r.itemID, r);
  add(office(40000001, OWNED_SYSTEM));
  add(office(40000002, OWNED_SYSTEM, { itemID: 9000000001, ownerID: 98000001, corporationID: 98000001 }));
  add(office(40000003, OWNED_SYSTEM, { itemID: 9000000002, groupID: 4736 }));
  add(office(40000004, OWNED_SYSTEM, { destroyedAtMs: 1700000000000 }));
  add(office(40000005, OTHER_SYSTEM));
  const ex = {
    GROUP_PLANETARY_CUSTOMS_OFFICES: GROUP,
    DEFAULT_CUSTOMS_OFFICE_OWNER_ID: INTERBUS,
    DEFAULT_CUSTOMS_OFFICE_ITEM_ID_OFFSET: OFFSET,
    listDefaultCustomsOfficesForSystem: (sys) => [...records.values()].filter((r) => r.solarSystemID === sys),
    resolveOrbitalOrDefaultByID: (id) => records.get(Number(id)) || null,
    getTaxRate: (id) => {
      const r = records.get(Number(id));
      if (!r) return 0.05;
      return r.ownerID === INTERBUS ? 0.17 : null;
    },
  };
  return { ex, records };
}

const sessionIdentity = { resolveSessionCharacterID: (s) => (s && s.characterID) || 0 };
const OWNER = Object.freeze({ systemId: OWNED_SYSTEM, factionId: 500010, corporationId: PIRATE_CORP, allianceId: 0,
  ownerKind: "pirate", source: "WORLD_ROW" });

function fakeResolver(overrides = {}) {
  const state = { active: true, taxCalls: [], ...overrides };
  return {
    state,
    isActive: () => state.active,
    lookupSystem: (id) => (id === OWNED_SYSTEM ? OWNER : null),
    taxFor: (systemId, characterId) => {
      state.taxCalls.push([systemId, characterId]);
      if (state.taxThrows) throw new Error("boom");
      if (characterId === 666) return { ok: true, allowed: false, rate: null };
      return { ok: true, allowed: true, rate: 0.15 };
    },
  };
}

function fakeTelemetry() {
  const counts = new Map();
  return { counts, count: (name, n) => counts.set(name, (counts.get(name) || 0) + n) };
}

const snapshotOf = (ex) => JSON.parse(JSON.stringify({
  list: ex.listDefaultCustomsOfficesForSystem(OWNED_SYSTEM),
  one: ex.resolveOrbitalOrDefaultByID(OFFSET + 40000001),
  tax: ex.getTaxRate(OFFSET + 40000001, { characterID: 5 }),
}));

module.exports = ({ test, skip }) => {
  test("CO7 overlay changes only default InterBus offices in owned systems, returns copies, never mutates vendor records",
    () => {
      const { ex, records } = fakeVendor();
      const before = JSON.stringify([...records.values()]);
      const telemetry = fakeTelemetry();
      const r = installCustomsOwnerOverlay(ex, sessionIdentity, fakeResolver(), { telemetry });
      assert.strictEqual(r.ok, true);
      const list = ex.listDefaultCustomsOfficesForSystem(OWNED_SYSTEM);
      const byPlanet = new Map(list.map((o) => [o.planetID, o]));
      assert.deepStrictEqual([byPlanet.get(40000001).ownerID, byPlanet.get(40000001).corporationID], [PIRATE_CORP, PIRATE_CORP]);
      assert.deepStrictEqual(byPlanet.get(40000001).taxRates, { corporation: 0.05 });
      assert.notStrictEqual(byPlanet.get(40000001), records.get(OFFSET + 40000001));
      for (const p of [40000002, 40000003, 40000004]) {
        assert.strictEqual(byPlanet.get(p), [...records.values()].find((o) => o.planetID === p), `planet ${p}`);
      }
      assert.strictEqual(ex.listDefaultCustomsOfficesForSystem(OTHER_SYSTEM)[0].ownerID, INTERBUS);
      assert.strictEqual(ex.resolveOrbitalOrDefaultByID(OFFSET + 40000001).ownerID, PIRATE_CORP);
      assert.strictEqual(ex.resolveOrbitalOrDefaultByID(9000000001).ownerID, 98000001);
      assert.strictEqual(JSON.stringify([...records.values()]), before);
      assert.strictEqual(telemetry.counts.get("customsOffices.overlay.records"), 2);
      assert.strictEqual(isDefaultInterBusOffice(records.get(OFFSET + 40000004), { groupId: GROUP, ownerId: INTERBUS,
        offset: OFFSET }), false);
      assert.deepStrictEqual(installCustomsOwnerOverlay(ex, sessionIdentity, fakeResolver(), {}),
        { ok: false, reason: "ALREADY_INSTALLED" });
      assert.deepStrictEqual(installCustomsOwnerOverlay({ getTaxRate() {} }, sessionIdentity, fakeResolver(), {}),
        { ok: false, reason: "SEAM_UNAVAILABLE" });
    });

  test("CO8 inactive resolver and uninstall give the vendor result 1:1; uninstall keeps a later foreign wrapper", () => {
    const plain = fakeVendor();
    const expected = snapshotOf(plain.ex);
    const { ex } = fakeVendor();
    const originals = WRAPPED_EXPORTS.map((n) => ex[n]);
    const resolver = fakeResolver();
    const r = installCustomsOwnerOverlay(ex, sessionIdentity, resolver, {});
    assert.notDeepStrictEqual(snapshotOf(ex), expected);
    resolver.state.active = false;
    assert.deepStrictEqual(snapshotOf(ex), expected);
    resolver.state.active = true;
    r.uninstall();
    assert.deepStrictEqual(WRAPPED_EXPORTS.map((n) => ex[n]), originals);
    assert.deepStrictEqual(snapshotOf(ex), expected);

    const second = fakeVendor().ex;
    const r2 = installCustomsOwnerOverlay(second, sessionIdentity, fakeResolver(), {});
    const ours = second.getTaxRate;
    const foreign = function foreignWrap() { return ours.apply(this, arguments); };
    second.getTaxRate = foreign;
    r2.uninstall();
    assert.strictEqual(second.getTaxRate, foreign);
  });

  test("CO9 getTaxRate: LNE office gives the owner rate or null on denial, other offices and errors go to the vendor", () => {
    const { ex } = fakeVendor();
    const telemetry = fakeTelemetry();
    const resolver = fakeResolver();
    installCustomsOwnerOverlay(ex, sessionIdentity, resolver, { telemetry });
    assert.strictEqual(ex.getTaxRate(OFFSET + 40000001, { characterID: 5 }), 0.15);
    assert.deepStrictEqual(resolver.state.taxCalls[0], [OWNED_SYSTEM, 5]);
    assert.strictEqual(ex.getTaxRate(OFFSET + 40000001, null), 0.15);
    assert.deepStrictEqual(resolver.state.taxCalls[1], [OWNED_SYSTEM, 0]);
    assert.strictEqual(ex.getTaxRate(OFFSET + 40000001, { characterID: 666 }), null);
    assert.strictEqual(ex.getTaxRate(9000000001, { characterID: 5 }), null);
    assert.strictEqual(ex.getTaxRate(OFFSET + 40000005, { characterID: 5 }), 0.17);
    assert.strictEqual(resolver.state.taxCalls.length, 3);
    resolver.state.taxThrows = true;
    assert.strictEqual(ex.getTaxRate(OFFSET + 40000001, { characterID: 5 }), 0.17);
    assert.strictEqual(telemetry.counts.get("customsOffices.overlayError"), 1);
  });

  test("CO10 vendor facts: anchors present once, no destructuring of the wrapped exports in server/src", () => {
    if (!fs.existsSync(SERVER_SRC)) return skip("CO10 customs vendor facts", "server/src not found");
    const cache = new Map();
    const read = (rel) => {
      if (!cache.has(rel)) cache.set(rel, fs.readFileSync(path.join(SERVER_SRC, rel), "utf8").replace(/\r\n/g, "\n"));
      return cache.get(rel);
    };
    for (const a of VENDOR_ANCHORS) {
      assert.strictEqual(read(a.file).split(a.text).length - 1, 1, `${a.file}: ${a.text}`);
    }
    const destructure = /\{([^}]*)\}\s*=\s*require\([^)]*planetOrbitalState/g;
    const offenders = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith(".js")) {
          const text = fs.readFileSync(full, "utf8");
          if (!text.includes("planetOrbitalState")) continue;
          for (const m of text.matchAll(destructure)) {
            if (WRAPPED_EXPORTS.some((n) => m[1].includes(n))) offenders.push(path.relative(SERVER_SRC, full));
          }
        }
      }
    };
    walk(SERVER_SRC);
    assert.deepStrictEqual(offenders, []);
    return undefined;
  });
};
