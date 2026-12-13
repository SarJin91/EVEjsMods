"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { findServerSrcOnDisk } = require("../../lib/adapter/locator");
const F = require("../../lib/adapter/factionPosSeams");
const { layoutFor, towerTypeFor, batteryPositions } = require("../../lib/factionPos/layouts");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SERVER_SEARCH_MAX_DEPTH = 5;
const CORP = 1000127;
const SYS = 30002100;
const FACTION = 500001;
const FUEL = 4051;
const STRONTIUM = 16275;
const SR_FLAG = 122;
const FF_ATTR = 680;
const AMMO_CAPACITY_M3 = 10;
const CHARGE_VOLUME = 0.025;
const FIELD_TYPE = 16103;
const FIELD_GROUP = 411;

function srcDir() {
  const found = findServerSrcOnDisk(MOD_DIR, SERVER_SEARCH_MAX_DEPTH, fs.existsSync);
  return found.ok ? found.srcDir : null;
}

function bodyOf(source, name) {
  const text = source.replace(/\r\n/g, "\n");
  const start = text.search(new RegExp(`^function ${name}\\(`, "m"));
  assert.ok(start >= 0, `${name} declared`);
  const rest = text.slice(start);
  return rest.slice(0, rest.search(/^\}/m));
}

function typeTable() {
  const types = new Map([
    [towerTypeFor(FACTION), { categoryID: 23, groupID: 365, raceID: 1 }],
    [FUEL, { categoryID: 4, groupID: 1136 }],
    [STRONTIUM, { categoryID: 4, groupID: 423 }],
  ]);
  for (const m of layoutFor(towerTypeFor(FACTION)).modules) {
    types.set(m.typeId, { categoryID: 23, groupID: m.groupId });
    if (m.ammoTypeId !== null) types.set(m.ammoTypeId, { categoryID: 8, groupID: 85, volume: CHARGE_VOLUME });
  }
  return types;
}

function fakeVendor(normalizeStarbaseAccessState) {
  const types = typeTable();
  const v = { items: new Map(), receipts: new Map(), nextId: 7000001, refuseOnline: new Set(),
    refuseResources: new Set(), online: [], incompatibleCharges: new Set(), charterRequired: false,
    charterAvailable: true, scene: new Set(), sceneCalls: [], sceneLoaded: false, sceneFailure: null };
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const isTower = (i) => Boolean(i) && i.categoryID === 23 && i.groupID === 365;
  const fieldsOf = (towerId) => [...v.items.values()].filter((i) => i.typeID === FIELD_TYPE
    && i.spaceState.controlTowerID === towerId);
  v.vendor = {
    itemStore: {
      findItemById: (id) => (v.items.has(id) ? clone(v.items.get(id)) : null),
      grantItemToOwnerLocationIdempotent(owner, loc, flag, typeId, qty, opts) {
        const prior = v.receipts.get(opts.receiptKey);
        if (prior) {
          if (prior.owner !== owner || prior.loc !== loc || prior.flag !== flag || prior.typeId !== typeId
            || prior.qty !== qty) return { success: false, ambiguous: true, errorMsg: "IDEMPOTENCY_RECEIPT_MISMATCH" };
          return { success: true, duplicate: true, data: { itemIDs: [prior.itemId] } };
        }
        const meta = types.get(typeId);
        if (!meta) return { success: false, ambiguous: false, errorMsg: "ITEM_TYPE_NOT_FOUND" };
        const itemId = v.nextId++;
        v.items.set(itemId, { itemID: itemId, typeID: typeId, groupID: meta.groupID, categoryID: meta.categoryID,
          ownerID: owner, locationID: loc, flagID: flag, singleton: opts.singleton === 1 ? 1 : 0, stacksize: qty });
        v.receipts.set(opts.receiptKey, { owner, loc, flag, typeId, qty, itemId });
        return { success: true, data: { itemIDs: [itemId] } };
      },
      updateInventoryItem(id, updater) {
        if (!v.items.has(id)) return { success: false, errorMsg: "ITEM_NOT_FOUND" };
        const next = updater(clone(v.items.get(id)));
        v.items.set(id, next);
        return { success: true, data: clone(next) };
      },
      listContainerItems: (_owner, container, flag) => [...v.items.values()]
        .filter((i) => i.locationID === container && (flag === null || i.flagID === flag)).map(clone),
      getIdempotentGrantReceipt(key) {
        const r = v.receipts.get(key);
        return r ? { success: true, found: true, data: { receiptKey: key, ownerID: r.owner, locationID: r.loc,
          flagID: r.flag, typeID: r.typeId, quantity: r.qty, resultData: { itemIDs: [r.itemId] } } }
          : { success: true, found: false, data: null };
      },
      removeInventoryItem(id, opts) {
        if (!v.items.has(id)) return { success: false, errorMsg: "ITEM_NOT_FOUND" };
        const doomed = [id];
        for (let i = 0; i < doomed.length && opts.removeContents === true; i += 1) {
          for (const item of v.items.values()) if (item.locationID === doomed[i]) doomed.push(item.itemID);
        }
        for (const x of doomed) v.items.delete(x);
        return { success: true };
      },
    },
    types: { resolveItemByTypeID: (id) => (types.has(id) ? { typeID: id, ...types.get(id) } : null) },
    fitting: {
      getTypeAttributeMap: (id) => (isTower({ ...types.get(id) }) ? { [FF_ATTR]: 21215 } : {}),
      isChargeCompatibleWithModule: (moduleTypeId, chargeTypeId) => types.has(moduleTypeId)
        && types.has(chargeTypeId) && !v.incompatibleCharges.has(chargeTypeId),
    },
    inventory: { getBatteryAmmoCapacity: (_item, flag) => (flag === 27 ? AMMO_CAPACITY_M3 : 0) },
    gm: {
      forcePosOnlineState(id, online) {
        v.online.push(id);
        const tower = v.items.get(id);
        if (online && isTower(tower) && fieldsOf(id).length === 0) {
          const fieldId = v.nextId++;
          v.items.set(fieldId, { itemID: fieldId, typeID: FIELD_TYPE, groupID: FIELD_GROUP, categoryID: 23,
            ownerID: tower.ownerID, locationID: tower.locationID, flagID: 0, singleton: 1, stacksize: 1,
            customInfo: `evejs:control-tower-force-field:${id}`,
            spaceState: { systemID: tower.locationID, controlTowerID: id, mode: "FIELD" } });
          v.scene.add(fieldId);
        }
        if (v.refuseOnline.has(id)) return { success: false, errorMsg: "POS_RUNTIME_SYNC_FAILED" };
        const cur = v.items.get(id);
        v.items.set(id, { ...cur, spaceState: { ...cur.spaceState, onlineState: online ? "online" : "offline",
          online: online ? 1 : 0 } });
        return { success: true };
      },
    },
    tower: {
      isControlTowerType: isTower,
      getControlTowerFuelRequirements: (item) => (isTower(item) ? { fuelBlockTypeID: FUEL, fuelBlockQuantity: 10,
        fuelPeriodMs: 3600000, charterRequired: v.charterRequired, charterAvailable: v.charterAvailable,
        charterTypeID: 0 } : null),
      getControlTowerOnlineState: (item) => ({ isOnline: Boolean(item.spaceState)
        && item.spaceState.onlineState === "online" }),
      ATTRIBUTE_SHIELD_RADIUS: FF_ATTR,
      removeControlTowerForceFields(tower, opts) {
        const removedItemIDs = fieldsOf(tower.itemID).map((f) => f.itemID);
        for (const id of removedItemIDs) {
          v.items.delete(id);
          if (opts.updateScene !== false) v.scene.delete(id);
        }
        return { success: true, data: { removedItemIDs } };
      },
    },
    access: { normalizeStarbaseAccessState },
    resources: {
      validateModuleResources: (_tower, m) => (v.refuseResources.has(m.itemID)
        ? { success: false, errorMsg: "STARBASE_CPU_INSUFFICIENT" } : { success: true }),
      listTowerModules: (tower) => [...v.items.values()].filter((i) => i.typeID !== FIELD_TYPE && i.spaceState
        && i.spaceState.controlTowerID === tower.itemID).sort((a, b) => a.itemID - b.itemID).map(clone),
    },
    reinforcement: {
      getReinforcementState: () => ({ active: false, endsAtMs: null }),
      getReinforcementProfile: () => ({ quantityPerPeriod: 100, periodMs: 3600000 }),
      STRONTIUM_TYPE_ID: STRONTIUM,
      STRONTIUM_BAY_FLAG: SR_FLAG,
    },
    runtime: {
      isSolarSystemSceneLoaded: () => v.sceneLoaded,
      removeDynamicEntity(systemId, id, opts) {
        v.sceneCalls.push({ systemId, id, opts });
        if (v.sceneFailure) return { success: false, errorMsg: v.sceneFailure };
        if (!v.sceneLoaded) return { success: false, errorMsg: "SCENE_NOT_FOUND" };
        if (!v.scene.has(id)) return { success: false, errorMsg: "DYNAMIC_ENTITY_NOT_FOUND" };
        v.scene.delete(id);
        return { success: true, data: { entityID: id } };
      },
    },
  };
  return v;
}

function specFor(rowId) {
  const towerTypeId = towerTypeFor(FACTION);
  const layout = layoutFor(towerTypeId);
  const center = { x: 1e6, y: 0, z: -2e6 };
  const ring = batteryPositions(center, layout.forceFieldRadiusMeters, layout.modules.length, 0.5);
  return { rowId, ownerCorpId: CORP, systemId: SYS, towerTypeId, position: center, fuelQty: 720, strontiumQty: 400,
    modules: layout.modules.map((m, i) => ({ slot: m.slot, typeId: m.typeId, position: ring[i],
      ammoTypeId: m.ammoTypeId, ammoQty: m.ammoQty })), fireStanding: 0.1 };
}

module.exports = ({ test }) => {
  const src = srcDir();
  const access = src ? require(path.join(src, "services", "starbase", "starbaseAccessRuntime.js")) : null;

  test("FPS1 vendor facts: tower online validates fuel and raises the force field, sentries read the standing "
    + "threshold and controlTowerID, a destroyed starbase removes its contents, strontium bay of the owner", () => {
    assert.ok(src, "EveJS server/src not found above the mod");
    const read = (...p) => fs.readFileSync(path.join(src, ...p), "utf8");
    const gm = read("services", "starbase", "posGmState.js");
    const online = bodyOf(gm, "forcePosOnlineState");
    const fuelAt = online.indexOf("controlTowerRuntime.validateControlTowerFuel(item)");
    const writeAt = online.indexOf("updateInventoryItem(targetID");
    assert.ok(fuelAt >= 0 && writeAt > fuelAt, "fuel validated before the online write");
    assert.ok(online.includes("reconcileControlTowerRuntimeState(current, online)"), "runtime state reconciled");
    assert.ok(online.includes("fuelRuntime.initializeControlTowerFuelState(current"), "fuel cycle started");
    assert.ok(bodyOf(gm, "reconcileControlTowerRuntimeState").includes("controlTowerRuntime.ensureControlTowerForceField"
      + "(item"), "force field ensured");
    assert.match(gm, /^const controlTowerRuntime = require\(path\.join\(\r?\n\s+__dirname,\r?\n\s+"\.\.\/ship\/controlTowerRuntime"/m);

    const defense = read("services", "starbase", "starbaseDefenseController.js");
    const policy = bodyOf(defense, "evaluateSentryTargetPolicy");
    assert.ok(policy.includes("resolveContactStanding(context.contacts, identity) < settings.standing"), "standing");
    assert.ok(policy.includes("!context.highSecurity && settings.standing !== null"), "standing outside highsec");
    assert.ok(defense.includes("normalizeStarbaseAccessState(tower.spaceState.starbaseAccessState).sentry"),
      "settings from the access state");
    assert.ok(defense.includes("item.spaceState && item.spaceState.controlTowerID || item.controlTowerID"),
      "battery binding");
    assert.ok(bodyOf(read("services", "starbase", "starbaseCombatRuntime.js"), "destroyStarbase")
      .includes("options: { removeContents: true }"), "destroyStarbase removes contents");

    const rf = read("services", "starbase", "starbaseReinforcementRuntime.js");
    assert.match(rf, /^const STRONTIUM_TYPE_ID = 16275;$/m);
    assert.match(rf, /^const STRONTIUM_BAY_FLAG = 122;$/m);
    assert.ok(rf.includes("item.typeID === STRONTIUM_TYPE_ID && item.ownerID === tower.ownerID && !item.singleton"),
      "strontium stack of the tower owner");
    const normalized = access.normalizeStarbaseAccessState({ sentry: { standing: 0.1 } });
    assert.strictEqual(normalized.sentry.standing, 0.1);
  });

  test("FPS2 deployTower twice with the same rowId -> the same item ids, granted 0 the second time", () => {
    const v = fakeVendor(access.normalizeStarbaseAccessState);
    const first = F.deployTowerFrom(v.vendor, specFor(41));
    assert.strictEqual(first.ok, true, JSON.stringify(first));
    assert.strictEqual(first.moduleItemIds.length, 6);
    assert.strictEqual(first.granted, 1 + 1 + 1 + 6 + 3, "tower, fuel, strontium, batteries, ammo");
    const count = v.items.size;
    const second = F.deployTowerFrom(v.vendor, specFor(41));
    assert.deepStrictEqual(second, { ...first, granted: 0 });
    assert.strictEqual(v.items.size, count);
    const keys = [...v.receipts.keys()].sort();
    assert.deepStrictEqual(keys.filter((k) => k.startsWith("lne-fpos:")), ["lne-fpos:41"]);
    assert.deepStrictEqual(keys.filter((k) => k.startsWith("lne-fpos-ammo:")),
      ["lne-fpos-ammo:41:0:0", "lne-fpos-ammo:41:1:0", "lne-fpos-ammo:41:2:0"]);
    assert.strictEqual(F.deployTowerFrom(v.vendor, { ...specFor(41), modules: [{ slot: 1 }] }).reason, "SPEC_INVALID");
    assert.strictEqual(F.deployTowerFrom(v.vendor, { ...specFor(42), towerTypeId: 99 }).reason, "TYPE_NOT_FOUND");
    assert.strictEqual(F.deployTowerFrom({}, specFor(43)).reason, "VENDOR_MISSING");

    const wrongAmmo = fakeVendor(access.normalizeStarbaseAccessState);
    wrongAmmo.incompatibleCharges.add(specFor(44).modules[2].ammoTypeId);
    const refused = F.deployTowerFrom(wrongAmmo.vendor, specFor(44));
    assert.strictEqual(refused.reason, "SPEC_INVALID", JSON.stringify(refused));
    assert.deepStrictEqual([wrongAmmo.items.size, wrongAmmo.receipts.size], [0, 0], "no grants on incompatible ammo");
  });

  test("FPS3 deployTower: tower starbaseAccessState.sentry.standing = fireStanding, batteries bound by "
    + "controlTowerID, fuel and strontium in the tower, readTower and readFuelNeeds", () => {
    const v = fakeVendor(access.normalizeStarbaseAccessState);
    const spec = specFor(7);
    const r = F.deployTowerFrom(v.vendor, spec);
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    const tower = v.items.get(r.towerItemId);
    assert.deepStrictEqual(tower.spaceState.starbaseAccessState,
      access.normalizeStarbaseAccessState({ sentry: { standing: 0.1 } }));
    assert.deepStrictEqual([tower.ownerID, tower.locationID, tower.flagID, tower.spaceState.anchorState,
      tower.spaceState.onlineState, tower.spaceState.corporationID], [CORP, SYS, 0, "anchored", "offline", CORP]);
    for (const [i, id] of r.moduleItemIds.entries()) {
      const b = v.items.get(id);
      assert.strictEqual(b.spaceState.controlTowerID, r.towerItemId);
      assert.deepStrictEqual(b.spaceState.position, spec.modules[i].position);
    }
    const inTower = [...v.items.values()].filter((i) => i.locationID === r.towerItemId);
    assert.deepStrictEqual(inTower.map((i) => [i.typeID, i.flagID, i.ownerID, i.stacksize]),
      [[FUEL, 0, CORP, 720], [STRONTIUM, SR_FLAG, CORP, 400]]);
    const ammo = [...v.items.values()].filter((i) => i.flagID === 27);
    assert.deepStrictEqual(ammo.map((i) => i.stacksize), [400, 400, 400], "ammo capped to the battery capacity");

    const read = F.readTowerFrom(v.vendor, r.towerItemId);
    assert.deepStrictEqual(read, { ok: true, exists: true, online: false, reinforcedUntilMs: null, fuelQty: 720,
      strontiumQty: 400, shieldFrac: 1, sceneLoaded: false, position: spec.position, forceFieldRadiusMeters: 21215 });
    assert.strictEqual(F.readTowerFrom(v.vendor, 1).exists, false);
    assert.deepStrictEqual(F.readFuelNeedsFrom(v.vendor, spec.towerTypeId, SYS),
      { ok: true, fuelTypeId: FUEL, fuelPerHour: 10, strontiumPerHour: 100, charterTypeId: null });
  });

  test("FPS4 onlineTower: the tower first, a refused battery stays in refused and does not undo the tower", () => {
    const v = fakeVendor(access.normalizeStarbaseAccessState);
    const r = F.deployTowerFrom(v.vendor, specFor(9));
    v.refuseResources.add(r.moduleItemIds[5]);
    const out = F.onlineTowerFrom(v.vendor, r.towerItemId, { loadedSceneOnly: false });
    assert.deepStrictEqual(out, { ok: true, tower: true, modulesOnline: 5,
      refused: [{ itemId: r.moduleItemIds[5], reason: "STARBASE_CPU_INSUFFICIENT" }] });
    assert.strictEqual(v.online[0], r.towerItemId, "tower onlined first");
    assert.strictEqual(F.readTowerFrom(v.vendor, r.towerItemId).online, true);
    v.refuseOnline.add(r.moduleItemIds[0]);
    v.items.set(r.moduleItemIds[0], { ...v.items.get(r.moduleItemIds[0]),
      spaceState: { ...v.items.get(r.moduleItemIds[0]).spaceState, onlineState: "offline", online: 0 } });
    const again = F.onlineTowerFrom(v.vendor, r.towerItemId, {});
    assert.deepStrictEqual(again.refused.map((x) => x.reason), ["POS_RUNTIME_SYNC_FAILED", "STARBASE_CPU_INSUFFICIENT"]);
    assert.strictEqual(F.onlineTowerFrom(v.vendor, r.towerItemId, { loadedSceneOnly: true }).reason,
      F.SCENE_NOT_LOADED);
    v.refuseOnline.add(r.towerItemId);
    v.items.set(r.towerItemId, { ...v.items.get(r.towerItemId),
      spaceState: { ...v.items.get(r.towerItemId).spaceState, onlineState: "offline", online: 0 } });
    assert.strictEqual(F.onlineTowerFrom(v.vendor, r.towerItemId, {}).ok, false, "tower refused -> ok false");
    const seam = F.createFactionPosSeam({ requireGame: () => ({ ok: false }) });
    assert.strictEqual(seam.onlineTower(r.towerItemId, {}).reason, "VENDOR_MISSING");
  });

  test("FPS5 charter or fuel configuration refused -> nothing granted; removeTower deletes the granted tower, "
    + "batteries, their contents, the force field and scene entities by receipt, skips a receipt item with another "
    + "owner or type and is idempotent", () => {
    const v = fakeVendor(access.normalizeStarbaseAccessState);
    Object.assign(v, { charterRequired: true, charterAvailable: false });
    const refused = F.deployTowerFrom(v.vendor, specFor(51));
    assert.deepStrictEqual([refused.reason, v.items.size, v.receipts.size], ["CHARTER_UNAVAILABLE", 0, 0]);

    const items = fs.readFileSync(path.join(src, "services", "inventory", "itemStore.js"), "utf8");
    assert.ok(bodyOf(items, "readReceiptItemIDs").includes("receipt && receipt.resultData && receipt.resultData.itemIDs"),
      "receipt names its granted rows");
    const remove = bodyOf(items, "removeInventoryItem");
    assert.ok(remove.includes("errorMsg: \"ITEM_NOT_FOUND\",") && remove.includes("options.removeContents !== false"),
      "removeInventoryItem contents and missing item");

    const read = (...p) => fs.readFileSync(path.join(src, ...p), "utf8");
    const ctr = read("services", "ship", "controlTowerRuntime.js");
    assert.ok(bodyOf(ctr, "removeControlTowerForceFieldItem").includes("getSpaceRuntime().removeDynamicEntity("),
      "force field removal clears its scene entity");
    assert.ok(bodyOf(ctr, "removeControlTowerForceFields").includes("listControlTowerForceFields(itemOrID)"),
      "force fields found from the tower item");
    assert.ok(!remove.includes("removeDynamicEntity"), "removeInventoryItem leaves the scene entity");
    const online = bodyOf(read("services", "starbase", "posGmState.js"), "forcePosOnlineState");
    assert.ok(online.indexOf("reconcileControlTowerRuntimeState(current, online)")
      < online.indexOf("syncPosRuntime("), "force field raised before the runtime sync can fail");
    const runtimeRemove = read("space", "runtime", "spaceRuntime", "dynamicEntities.js").replace(/\r\n/g, "\n");
    assert.match(runtimeRemove, /^removeDynamicEntity\(systemID, entityID, options = \{\}\) \{$/m);
    assert.ok(runtimeRemove.includes("errorMsg: \"SCENE_NOT_FOUND\","), "unloaded scene is not loaded");
    const sceneRemove = read("space", "runtime", "scene", "dynamicEntities.js");
    assert.ok(sceneRemove.includes("errorMsg: \"DYNAMIC_ENTITY_NOT_FOUND\","), "missing entity code");

    const w = fakeVendor(access.normalizeStarbaseAccessState);
    w.sceneLoaded = true;
    const spec = specFor(52);
    const d = F.deployTowerFrom(w.vendor, spec);
    const other = F.deployTowerFrom(w.vendor, specFor(53));
    assert.strictEqual(F.onlineTowerFrom(w.vendor, d.towerItemId, {}).ok, true);
    const fields = () => [...w.items.values()].filter((i) => i.typeID === FIELD_TYPE).length;
    assert.strictEqual(fields(), 1, "online raised the force field");
    for (const id of [d.towerItemId, ...d.moduleItemIds]) w.scene.add(id);
    const [foreign, retyped] = d.moduleItemIds;
    w.items.get(foreign).ownerID = CORP + 1;
    w.items.get(retyped).typeID = FUEL;
    const asc = (ids) => [...ids].sort((a, b) => a - b);
    const kept = [...w.items.values()].filter((i) => i.typeID !== FIELD_TYPE && (i.itemID >= other.towerItemId
      || [foreign, retyped].includes(i.itemID) || [foreign, retyped].includes(i.locationID))).map((i) => i.itemID);
    const slots = spec.modules.map((m) => m.slot);
    const before = asc(w.items.keys());
    w.sceneFailure = "DYNAMIC_ENTITY_SESSION_OWNED";
    const owned = F.removeTowerFrom(w.vendor, { rowId: 52, ownerCorpId: CORP, slots });
    assert.deepStrictEqual([owned.ok, owned.reason, asc(w.items.keys())], [false, "WRITE_FAILED", before]);
    assert.ok(w.items.has(w.sceneCalls[w.sceneCalls.length - 1].id), "item stays when the scene refuses");
    w.sceneFailure = null;
    w.sceneCalls.length = 0;
    const out = F.removeTowerFrom(w.vendor, { rowId: 52, ownerCorpId: CORP, slots });
    assert.deepStrictEqual([d.ok, out, asc(w.items.keys()), fields(), asc(w.scene)],
      [true, { ok: true, removed: 5 }, asc(kept), 0, asc([foreign, retyped])]);
    assert.deepStrictEqual(w.sceneCalls[0].opts, { broadcast: true, persistSpaceState: false });
    assert.deepStrictEqual(F.removeTowerFrom(w.vendor, { rowId: 52, ownerCorpId: CORP, slots }),
      { ok: true, removed: 0 });
    assert.strictEqual(F.removeTowerFrom(w.vendor, { rowId: 52, ownerCorpId: CORP, slots: [-1] }).reason,
      "SPEC_INVALID");
  });
};

Object.assign(module.exports, { fakeVendor, srcDir, FACTION, CORP, SYS });
