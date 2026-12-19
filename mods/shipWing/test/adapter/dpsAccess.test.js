"use strict";

const assert = require("node:assert");
const { createDpsAccess, UNSTORED_SHIP_ID } = require("../../lib/adapter/dpsAccess");
const { createCombatAccess } = require("../../lib/adapter/combatAccess");
const { twinModule, twinCharge } = require("../../lib/adapter/twinDogma");
const { twinWeaponSnapshot } = require("../../lib/adapter/weapons/snapshot");
const { buildTwinSpec } = require("../../lib/core/twinSpec");
const { sumDps } = require("../../lib/core/dpsMath");

const OWNER = 90000001;
const SHIP = 1000;
const SYSTEM = 31000005;
const HULL = 641;
const TURRET = 3146;
const LAUNCHER = 2410;
const SMARTBOMB = 3937;
const AMMO = 230;
const DRONE = 2454;
const STORED_STANCE = 34319;
const DEFAULT_STANCE = 34317;
const SKILLS = new Map([[3300, 5], [3315, 4]]);

function moduleItem(itemID, flagID, typeID, extra = {}) {
  return { itemID, flagID, typeID, categoryID: 7, locationID: SHIP, ownerID: OWNER, ...extra };
}

function chargeItem(itemID, flagID, typeID = AMMO) {
  return { itemID, flagID, typeID, categoryID: 8, locationID: SHIP, ownerID: OWNER, quantity: 100 };
}

function fixture(fit, opts = {}) {
  const calls = { snapshot: [], hidden: [] };
  const items = new Map([[SHIP, { itemID: SHIP, typeID: HULL, groupID: 26, categoryID: 6, itemName: "Vexor",
    ownerID: OWNER, conditionState: { damage: 0 } }]]);
  for (const drone of opts.spaceDrones || []) items.set(drone.itemID, drone);
  const deps = {
    findItemById: (id) => items.get(id) || null,
    readFit: (id) => (id === SHIP ? fit.map((item) => ({ ...item })) : null),
    isCharge: (item) => item.categoryID === 8,
    getCachedCharacterSkillMap: () => SKILLS,
    buildWeaponSnapshotForEntity: (entity, module, charge, options) => {
      calls.snapshot.push({ entity, module, charge, options });
      if (module.typeID === LAUNCHER) {
        return charge ? { family: "missileLauncher", durationMs: 10000, rawShotDamage: { thermal: 100 } } : null;
      }
      return { family: "hybridTurret", durationMs: 4000, rawShotDamage: { kinetic: 15, explosive: 5 },
        chargeTypeID: charge ? charge.typeID : 0 };
    },
    buildRuntimeShipItemFromEntity: (e) => (e && e.kind === "ship" ? { itemID: e.itemID, typeID: e.typeID,
      groupID: e.groupID, categoryID: e.categoryID, itemName: e.itemName, ownerID: e.ownerID,
      conditionState: e.conditionState } : null),
    getLocationModifierSourcesForSystem: (systemID) => [{ systemID, sourceKind: "wormhole" }],
    listHiddenModifierItems: (ownerID, shipID, shipItem) => {
      calls.hidden.push({ ownerID, shipID, shipItem });
      return shipID === SHIP ? [{ typeID: STORED_STANCE }] : [{ typeID: DEFAULT_STANCE }];
    },
    isCrystalBurnedOut: () => false,
    buildCrystalDurabilitySnapshot: (typeID, attributes) => ({ typeID, attributes }),
    getDroneBandwidthLoad: () => 5,
    isModuleOnline: (module) => module.offline !== true,
    resolveWeaponFamily: (module) => ({ [TURRET]: "hybridTurret", [LAUNCHER]: "missileLauncher" })[module.typeID]
      || null,
    isTurretCycleWeaponFamily: (f) => ["hybridTurret", "laserTurret", "projectileTurret"].includes(f),
    isVortonWeaponFamily: () => false,
    isPrecursorTurretFamily: () => false,
    isMissileWeaponFamily: (f) => f === "missileLauncher",
    isDefenderMissileWeaponSnapshot: () => false,
    isChargeOptionalTurretWeapon: () => false,
    resolveDefaultActivationEffect: (typeID) => (typeID === SMARTBOMB ? { effectID: 38 } : null),
    isSmartbombEffect: (rec) => Boolean(rec),
    isPointDefenseEffect: () => false,
  };
  const combat = createCombatAccess({ deps, scene: null,
    config: { combatAreaEnabled: true, combatMissilesEnabled: true } });
  const drones = opts.drones || null;
  const access = createDpsAccess({ deps, combat, drones, config: { droneMaxPerCopy: opts.droneMaxPerCopy || 5 } });
  return { deps, calls, access };
}

function comparable(call, deps) {
  const o = call.options;
  return {
    entity: [call.entity.pilotCharacterID, call.entity.characterID, call.entity.systemID, call.entity.typeID],
    module: [call.module.typeID, call.module.flagID],
    charge: call.charge ? [call.charge.typeID, call.charge.flagID] : null,
    shipItem: { ...o.shipItem, itemID: undefined },
    fittedItems: o.fittedItems.map((i) => [i.typeID, i.flagID, deps.isModuleOnline(i)]),
    skillMap: [...o.skillMap],
    activeModuleContexts: o.activeModuleContexts,
    sources: o.additionalLocationModifierSources,
  };
}

module.exports = ({ test }) => {
  test("DA1 parity with a twin: the options the stub hands to buildWeaponSnapshotForEntity equal those of a twin "
    + "built by buildTwinSpec from the same fit (skill map, fitted types, flags and online state, system sources, "
    + "no active contexts), apart from item ids; hidden modifiers come from a location with no stored item", () => {
    const fit = [moduleItem(1101, 27, TURRET), chargeItem(2101, 27), moduleItem(1102, 28, TURRET, { offline: true })];
    const f = fixture(fit);
    let next = 5000000000000000;
    const built = buildTwinSpec({ ship: f.deps.findItemById(SHIP), owner: { characterId: OWNER },
      allocId: () => { next += 1; return next; }, fit, isCharge: f.deps.isCharge, skillMap: SKILLS });
    assert.strictEqual(built.ok, true);
    const twin = { ...built.spec, kind: "ship", systemID: SYSTEM };
    const twinTurret = twinModule(twin, 0, 27);
    assert.ok(twinWeaponSnapshot(f.deps, twin, twinTurret, twinCharge(twin, twinTurret)));
    const out = f.access.weaponDps(OWNER, SHIP, SYSTEM);
    assert.strictEqual(out.ok, true);
    assert.strictEqual(f.calls.snapshot.length, 2);
    const [fromTwin, fromStub] = f.calls.snapshot;
    assert.deepStrictEqual(comparable(fromStub, f.deps), comparable(fromTwin, f.deps));
    assert.notStrictEqual(fromStub.options.skillMap, SKILLS, "the stub holds its own copy like the twin");
    assert.deepStrictEqual(f.calls.hidden.map((c) => [c.ownerID, c.shipID, c.shipItem.itemID, c.shipItem.typeID]),
      [[OWNER, UNSTORED_SHIP_ID, UNSTORED_SHIP_ID, HULL]]);
    assert.deepStrictEqual([fromStub.options.hiddenModifierItems, fromStub.options.directModuleModifierEntries,
      fromStub.options.directChargeModifierEntries], [[{ typeID: DEFAULT_STANCE }], [], []]);
    assert.strictEqual(fromTwin.options.hiddenModifierItems, undefined, "the twin lets the vendor resolve them");
  });

  test("DA2 known fit: three loaded turrets, one offline turret and a smartbomb -> three counted, one skipped, "
    + "3.75 kinetic and 1.25 explosive each", () => {
    const fit = [moduleItem(1101, 27, TURRET), moduleItem(1102, 28, TURRET), moduleItem(1103, 29, TURRET),
      moduleItem(1104, 30, TURRET, { offline: true }), moduleItem(1105, 31, SMARTBOMB),
      chargeItem(2101, 27), chargeItem(2102, 28), chargeItem(2103, 29), chargeItem(2104, 30)];
    const out = fixture(fit).access.weaponDps(OWNER, SHIP, SYSTEM);
    assert.strictEqual(out.ok, true);
    assert.deepStrictEqual(out.weapons.map((w) => [w.moduleId, w.noAmmo]), [[1101, false], [1102, false],
      [1103, false]]);
    assert.strictEqual(out.skipped, 1);
    assert.deepStrictEqual(sumDps(out.weapons.map((w) => w.dps)), { em: 0, th: 0, ki: 11.25, ex: 3.75 });
  });

  test("DA3 a launcher without a charge -> noAmmo, zero DPS and no snapshot; a missing ship is refused", () => {
    const f = fixture([moduleItem(1101, 27, LAUNCHER)]);
    const out = f.access.weaponDps(OWNER, SHIP, SYSTEM);
    assert.deepStrictEqual(out.weapons.map((w) => [w.family, w.noAmmo, w.dps]),
      [["missileLauncher", true, { em: 0, th: 0, ki: 0, ex: 0 }]]);
    assert.strictEqual(f.calls.snapshot.length, 0);
    assert.deepStrictEqual(f.access.weaponDps(OWNER, 999, SYSTEM), { ok: false, reason: "SHIP_NOT_FOUND" });
  });

  test("DA4 drones: five light drones in the bay and two in space, limit 5 and bandwidth 25 -> the planLaunch set "
    + "of five, max 5; bandwidth 10 -> two", () => {
    const snapshots = [];
    const drones = (bandwidth) => ({
      limits: () => ({ ok: true, maxActive: 5, bandwidth }),
      bayDrones: () => ({ ok: true, drones: [
        { itemId: 3001, typeId: DRONE, quantity: 5, bandwidth: 5, kind: "combat" },
        { itemId: 3002, typeId: 23707, quantity: 2, bandwidth: 5, kind: "other" }] }),
      makeProxy: ({ shipItemId, ownerCharId, systemId }) => ({ itemID: shipItemId, pilotCharacterID: ownerCharId,
        systemID: systemId }),
      combatSnapshot: (drone, proxy) => {
        snapshots.push([drone.itemID, drone.typeID, proxy.itemID, proxy.systemID]);
        return drone.typeID === DRONE ? { ok: true, snapshot: { durationMs: 4000, rawShotDamage: { thermal: 20 } } }
          : { ok: false, reason: "NO_SNAPSHOT" };
      },
    });
    const spaceDrones = [{ itemID: 4001, typeID: DRONE }, { itemID: 4002, typeID: DRONE }];
    const full = fixture([], { drones: drones(25), spaceDrones }).access.droneDps(OWNER, SHIP, [4001, 4002], SYSTEM);
    assert.deepStrictEqual(full, { ok: true, dps: { em: 0, th: 25, ki: 0, ex: 0 }, n: 5, max: 5 });
    assert.ok(snapshots.every((s) => s[2] === SHIP), "the controller is the real ship");
    assert.ok(snapshots.length > 0 && snapshots.every((s) => s[3] === SYSTEM),
      "the controller sits in the system the copy fires from");
    const narrow = fixture([], { drones: drones(10), spaceDrones }).access.droneDps(OWNER, SHIP, [4001, 4002], SYSTEM);
    assert.deepStrictEqual([narrow.n, narrow.max, narrow.dps.th], [2, 5, 10]);
  });
};
