"use strict";

const { capacityUnitsOf } = require("./sentryFaction");

const VENDOR_MISSING = "VENDOR_MISSING";
const SPEC_INVALID = "SPEC_INVALID";
const TYPE_NOT_FOUND = "TYPE_NOT_FOUND";
const GRANT_FAILED = "GRANT_FAILED";
const WRITE_FAILED = "WRITE_FAILED";
const SCENE_NOT_LOADED = "FPOS_SCENE_NOT_LOADED";
const RECEIPT_UNREADABLE = "RECEIPT_UNREADABLE";
const MAX_DETAIL = 120;
const SCENE_GONE = Object.freeze(["SCENE_NOT_FOUND", "DYNAMIC_ENTITY_NOT_FOUND"]);
const FLAG_SPACE = 0;
const FLAG_CHARGES = 27;
const HOUR_MS = 3600000;
const MAX_STANDING = 10;

const FPOS_PATHS = Object.freeze({
  itemStore: "services/inventory/itemStore",
  types: "services/inventory/itemTypeRegistry",
  fitting: "services/fitting/liveFittingState",
  inventory: "services/starbase/starbaseInventoryRuntime",
  gm: "services/starbase/posGmState",
  tower: "services/ship/controlTowerRuntime",
  access: "services/starbase/starbaseAccessRuntime",
  resources: "services/starbase/starbaseResourceRuntime",
  reinforcement: "services/starbase/starbaseReinforcementRuntime",
  runtime: "space/runtime",
});
const FPOS_REQUIRED = Object.freeze({
  itemStore: Object.freeze(["findItemById", "grantItemToOwnerLocationIdempotent", "updateInventoryItem",
    "listContainerItems", "getIdempotentGrantReceipt", "removeInventoryItem"]),
  types: Object.freeze(["resolveItemByTypeID"]),
  fitting: Object.freeze(["getTypeAttributeMap", "isChargeCompatibleWithModule"]),
  inventory: Object.freeze(["getBatteryAmmoCapacity"]),
  gm: Object.freeze(["forcePosOnlineState"]),
  tower: Object.freeze(["isControlTowerType", "getControlTowerFuelRequirements", "getControlTowerOnlineState",
    "removeControlTowerForceFields"]),
  access: Object.freeze(["normalizeStarbaseAccessState"]),
  resources: Object.freeze(["validateModuleResources", "listTowerModules"]),
  reinforcement: Object.freeze(["getReinforcementState", "getReinforcementProfile"]),
  runtime: Object.freeze(["isSolarSystemSceneLoaded", "removeDynamicEntity"]),
});
const ANCHOR_PATHS = Object.freeze({
  worldData: "space/worldData",
  structures: "services/structure/structureState",
});
const ANCHOR_REQUIRED = Object.freeze({
  worldData: Object.freeze(["getCelestialsForSystem", "getStargatesForSystem"]),
  structures: Object.freeze(["peekStructures"]),
});
const GROUP_MOON = 8;
const FPOS_CONSTANTS = Object.freeze({
  tower: Object.freeze(["ATTRIBUTE_SHIELD_RADIUS"]),
  reinforcement: Object.freeze(["STRONTIUM_TYPE_ID", "STRONTIUM_BAY_FLAG"]),
});

const isObj = (v) => v !== null && typeof v === "object";
const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const clip = (text) => String(text).slice(0, MAX_DETAIL);
const detailOf = (err) => clip((err && err.message) || err);
const refuse = (reason, detail) => (detail === undefined ? { ok: false, reason } : { ok: false, reason,
  detail: clip(detail) });
const vecOf = (p) => (isObj(p) && [p.x, p.y, p.z].every(Number.isFinite) ? { x: p.x, y: p.y, z: p.z } : null);

const towerReceipt = (rowId) => `lne-fpos:${rowId}`;
const fuelReceipt = (rowId) => `lne-fpos-fuel:${rowId}:0`;
const strontiumReceipt = (rowId) => `lne-fpos-sr:${rowId}:0`;
const moduleReceipt = (rowId, slot) => `lne-fpos-mod:${rowId}:${slot}`;
const ammoReceipt = (rowId, slot) => `lne-fpos-ammo:${rowId}:${slot}:0`;

function checkFposFrom(vendor) {
  try {
    if (!isObj(vendor)) return refuse(VENDOR_MISSING, "vendor");
    for (const key of Object.keys(FPOS_PATHS)) {
      const mod = vendor[key];
      if (!isObj(mod) && typeof mod !== "function") return refuse(VENDOR_MISSING, FPOS_PATHS[key]);
      for (const name of FPOS_REQUIRED[key]) {
        if (typeof mod[name] !== "function") return refuse(VENDOR_MISSING, `${FPOS_PATHS[key]}.${name}`);
      }
      for (const name of FPOS_CONSTANTS[key] || []) {
        if (!isId(mod[name])) return refuse(VENDOR_MISSING, `${FPOS_PATHS[key]}.${name}`);
      }
    }
    return { ok: true };
  } catch (err) {
    return refuse(VENDOR_MISSING, detailOf(err));
  }
}

function moduleSpecOf(m) {
  if (!isObj(m)) return null;
  const position = vecOf(m.position);
  const ammoTypeId = m.ammoTypeId === null || m.ammoTypeId === undefined ? null : m.ammoTypeId;
  if (!isCount(m.slot) || !isId(m.typeId) || position === null || !(ammoTypeId === null || isId(ammoTypeId))
    || !isCount(m.ammoQty)) return null;
  return { slot: m.slot, typeId: m.typeId, position, ammoTypeId, ammoQty: m.ammoQty };
}

function specOf(spec) {
  const s = isObj(spec) ? spec : {};
  const position = vecOf(s.position);
  if (!isId(s.rowId) || !isId(s.ownerCorpId) || !isId(s.systemId) || !isId(s.towerTypeId) || position === null
    || !isId(s.fuelQty) || !isCount(s.strontiumQty) || !Array.isArray(s.modules) || !Number.isFinite(s.fireStanding)
    || Math.abs(s.fireStanding) > MAX_STANDING) return null;
  const modules = s.modules.map(moduleSpecOf);
  if (modules.some((m) => m === null) || new Set(modules.map((m) => m.slot)).size !== modules.length) return null;
  return { rowId: s.rowId, ownerCorpId: s.ownerCorpId, systemId: s.systemId, towerTypeId: s.towerTypeId, position,
    fuelQty: s.fuelQty, strontiumQty: s.strontiumQty, modules, fireStanding: s.fireStanding };
}

function grantedIdOf(r) {
  const d = isObj(r) && isObj(r.data) ? r.data : {};
  const ids = Array.isArray(d.itemIDs) && d.itemIDs.length > 0 ? d.itemIDs
    : (Array.isArray(d.items) ? d.items : []).map((i) => i && i.itemID);
  const id = Math.trunc(num(ids[0]));
  return isId(id) ? id : null;
}

function spaceStateOf(cur, s, position, extra) {
  const state = isObj(cur.spaceState) ? cur.spaceState : {};
  return { onlineState: "offline", online: 0, ...state, systemID: s.systemId, position, velocity: { x: 0, y: 0, z: 0 },
    direction: { x: 1, y: 0, z: 0 }, mode: "STOP", corporationID: s.ownerCorpId, anchorState: "anchored",
    isAnchored: true, ...extra };
}

function deployTowerFrom(vendor, spec) {
  const s = specOf(spec);
  if (s === null) return refuse(SPEC_INVALID);
  const check = checkFposFrom(vendor);
  if (!check.ok) return check;
  let failReason = WRITE_FAILED;
  try {
    const { itemStore: S, types: T } = vendor;
    const towerMeta = T.resolveItemByTypeID(s.towerTypeId);
    if (!isObj(towerMeta)) return refuse(TYPE_NOT_FOUND, `tower ${s.towerTypeId}`);
    if (vendor.tower.isControlTowerType(towerMeta) !== true) return refuse(SPEC_INVALID, "towerTypeId");
    for (const m of s.modules) {
      if (!isObj(T.resolveItemByTypeID(m.typeId))) return refuse(TYPE_NOT_FOUND, `module ${m.typeId}`);
      if (m.ammoTypeId !== null && !isObj(T.resolveItemByTypeID(m.ammoTypeId))) {
        return refuse(TYPE_NOT_FOUND, `ammo ${m.ammoTypeId}`);
      }
      if (m.ammoTypeId !== null && vendor.fitting.isChargeCompatibleWithModule(m.typeId, m.ammoTypeId) !== true) {
        return refuse(SPEC_INVALID, `ammo ${m.ammoTypeId} for module ${m.typeId}`);
      }
    }
    const fuelType = fuelTypeOf(vendor, s.towerTypeId, s.systemId);
    if (!fuelType.ok) return fuelType;
    let granted = 0;
    const grant = (location, flag, typeId, qty, receiptKey, singleton) => {
      failReason = GRANT_FAILED;
      const r = S.grantItemToOwnerLocationIdempotent(s.ownerCorpId, location, flag, typeId, qty,
        singleton ? { receiptKey, singleton: 1 } : { receiptKey });
      if (!isObj(r) || r.success !== true) return { refusal: refuse(GRANT_FAILED, String((r && r.errorMsg) || "")) };
      if (r.duplicate !== true) granted += 1;
      return { itemId: grantedIdOf(r) };
    };
    const place = (itemId, extra) => {
      failReason = WRITE_FAILED;
      const u = S.updateInventoryItem(itemId, (cur) => ({ ...cur, ownerID: s.ownerCorpId, locationID: s.systemId,
        flagID: FLAG_SPACE, singleton: 1, spaceState: spaceStateOf(cur, s, extra.position, extra.state) }));
      return isObj(u) && u.success === true ? null : refuse(WRITE_FAILED, String((u && u.errorMsg) || ""));
    };

    const t = grant(s.systemId, FLAG_SPACE, s.towerTypeId, 1, towerReceipt(s.rowId), true);
    if (t.refusal) return t.refusal;
    if (t.itemId === null) return refuse(GRANT_FAILED, "tower item");
    const towerItemId = t.itemId;
    const accessState = vendor.access.normalizeStarbaseAccessState({ sentry: { standing: s.fireStanding } });
    const placed = place(towerItemId, { position: s.position, state: { starbaseAccessState: accessState } });
    if (placed) return placed;

    const f = grant(towerItemId, FLAG_SPACE, fuelType.fuelTypeId, s.fuelQty, fuelReceipt(s.rowId), false);
    if (f.refusal) return f.refusal;
    if (s.strontiumQty > 0) {
      const R = vendor.reinforcement;
      const sr = grant(towerItemId, R.STRONTIUM_BAY_FLAG, R.STRONTIUM_TYPE_ID, s.strontiumQty,
        strontiumReceipt(s.rowId), false);
      if (sr.refusal) return sr.refusal;
    }

    const moduleItemIds = [];
    for (const m of s.modules) {
      const g = grant(s.systemId, FLAG_SPACE, m.typeId, 1, moduleReceipt(s.rowId, m.slot), true);
      if (g.refusal) return g.refusal;
      if (g.itemId === null) return refuse(GRANT_FAILED, `module slot ${m.slot}`);
      const p = place(g.itemId, { position: m.position, state: { controlTowerID: towerItemId } });
      if (p) return p;
      moduleItemIds.push(g.itemId);
      if (m.ammoTypeId === null || m.ammoQty === 0) continue;
      failReason = WRITE_FAILED;
      const item = S.findItemById(g.itemId);
      const units = Math.min(m.ammoQty, isObj(item) ? capacityUnitsOf(vendor, item, m.ammoTypeId) : 0);
      if (units <= 0) continue;
      const a = grant(g.itemId, FLAG_CHARGES, m.ammoTypeId, units, ammoReceipt(s.rowId, m.slot), false);
      if (a.refusal) return a.refusal;
    }
    return { ok: true, towerItemId, moduleItemIds, granted };
  } catch (err) {
    return refuse(failReason, detailOf(err));
  }
}

function probeItemOf(meta, typeId, systemId) {
  return { itemID: 0, typeID: typeId, groupID: Math.trunc(num(meta.groupID)),
    categoryID: Math.trunc(num(meta.categoryID)), raceID: meta.raceID, locationID: systemId, flagID: FLAG_SPACE,
    spaceState: { systemID: systemId } };
}

function fuelTypeOf(vendor, towerTypeId, systemId) {
  const meta = vendor.types.resolveItemByTypeID(towerTypeId);
  if (!isObj(meta)) return refuse(TYPE_NOT_FOUND, `tower ${towerTypeId}`);
  const probe = probeItemOf(meta, towerTypeId, systemId);
  if (vendor.tower.isControlTowerType(probe) !== true) return refuse(SPEC_INVALID, "towerTypeId");
  const req = vendor.tower.getControlTowerFuelRequirements(probe);
  if (!isObj(req) || !isId(Math.trunc(num(req.fuelBlockTypeID))) || num(req.fuelPeriodMs) <= 0) {
    return refuse("FUEL_CONFIGURATION_UNAVAILABLE");
  }
  if (req.charterRequired === true && req.charterAvailable !== true) return refuse("CHARTER_UNAVAILABLE");
  return { ok: true, probe, req, fuelTypeId: Math.trunc(num(req.fuelBlockTypeID)) };
}

function readFuelNeedsFrom(vendor, towerTypeId, systemId) {
  if (!isId(towerTypeId) || !isId(systemId)) return refuse(SPEC_INVALID);
  const check = checkFposFrom(vendor);
  if (!check.ok) return check;
  try {
    const f = fuelTypeOf(vendor, towerTypeId, systemId);
    if (!f.ok) return f;
    const profile = vendor.reinforcement.getReinforcementProfile(f.probe);
    const strontiumPerHour = isObj(profile) && num(profile.periodMs) > 0
      ? (num(profile.quantityPerPeriod) * HOUR_MS) / num(profile.periodMs) : 0;
    const charter = Math.trunc(num(f.req.charterTypeID));
    return { ok: true, fuelTypeId: f.fuelTypeId,
      fuelPerHour: (num(f.req.fuelBlockQuantity) * HOUR_MS) / num(f.req.fuelPeriodMs), strontiumPerHour,
      charterTypeId: isId(charter) ? charter : null };
  } catch (err) {
    return refuse("SEAM_ERROR", detailOf(err));
  }
}

function systemOf(item) {
  const state = isObj(item.spaceState) ? item.spaceState : {};
  return Math.trunc(num(state.systemID, num(item.locationID)));
}

function stackUnits(vendor, containerId, flag, typeId, ownerId) {
  const rows = vendor.itemStore.listContainerItems(null, containerId, flag);
  return (Array.isArray(rows) ? rows : []).filter((r) => isObj(r) && Math.trunc(num(r.typeID)) === typeId
    && (ownerId === null || Math.trunc(num(r.ownerID)) === ownerId))
    .reduce((n, r) => n + Math.max(0, Math.trunc(num(r.stacksize ?? r.quantity))), 0);
}

function readTowerFrom(vendor, towerItemId) {
  if (!isId(towerItemId)) return refuse(SPEC_INVALID);
  const check = checkFposFrom(vendor);
  if (!check.ok) return check;
  try {
    const item = vendor.itemStore.findItemById(towerItemId);
    if (!isObj(item)) {
      return { ok: true, exists: false, online: false, reinforcedUntilMs: null, fuelQty: 0, strontiumQty: 0,
        shieldFrac: null, sceneLoaded: false, position: null, forceFieldRadiusMeters: null };
    }
    if (vendor.tower.isControlTowerType(item) !== true) return refuse("NOT_TOWER");
    const systemId = systemOf(item);
    const onlineState = vendor.tower.getControlTowerOnlineState(item);
    const rf = vendor.reinforcement.getReinforcementState(item);
    const req = vendor.tower.getControlTowerFuelRequirements(item);
    const fuelTypeId = isObj(req) ? Math.trunc(num(req.fuelBlockTypeID)) : 0;
    const R = vendor.reinforcement;
    const shield = Number((isObj(item.conditionState) ? item.conditionState.shieldCharge : undefined) ?? 1);
    const attrs = vendor.fitting.getTypeAttributeMap(item.typeID);
    const radius = isObj(attrs) ? num(attrs[vendor.tower.ATTRIBUTE_SHIELD_RADIUS]) : 0;
    return {
      ok: true,
      exists: true,
      online: isObj(onlineState) && onlineState.isOnline === true,
      reinforcedUntilMs: isObj(rf) && rf.active === true && isId(rf.endsAtMs) ? rf.endsAtMs : null,
      fuelQty: isId(fuelTypeId) ? stackUnits(vendor, towerItemId, null, fuelTypeId, null) : 0,
      strontiumQty: stackUnits(vendor, towerItemId, R.STRONTIUM_BAY_FLAG, R.STRONTIUM_TYPE_ID,
        Math.trunc(num(item.ownerID))),
      shieldFrac: Number.isFinite(shield) ? Math.min(1, Math.max(0, shield)) : null,
      sceneLoaded: isId(systemId) && vendor.runtime.isSolarSystemSceneLoaded(systemId) === true,
      position: vecOf(isObj(item.spaceState) ? item.spaceState.position : null),
      forceFieldRadiusMeters: radius > 0 ? radius : null,
    };
  } catch (err) {
    return refuse("SEAM_ERROR", detailOf(err));
  }
}

function onlineOne(vendor, itemId, isUp) {
  const r = vendor.gm.forcePosOnlineState(itemId, true);
  if (isObj(r) && r.success === true) return null;
  const reason = clip((r && r.errorMsg) || "VENDOR_REFUSED");
  const after = vendor.itemStore.findItemById(itemId);
  return isObj(after) && isUp(after) ? null : reason;
}

const moduleUp = (item) => isObj(item.spaceState) && String(item.spaceState.onlineState) === "online"
  && Math.trunc(num(item.spaceState.online)) === 1;

function onlineTowerFrom(vendor, towerItemId, opts) {
  if (!isId(towerItemId)) return refuse(SPEC_INVALID);
  const check = checkFposFrom(vendor);
  if (!check.ok) return check;
  try {
    const tower = vendor.itemStore.findItemById(towerItemId);
    if (!isObj(tower)) return refuse("NOT_FOUND");
    if (vendor.tower.isControlTowerType(tower) !== true) return refuse("NOT_TOWER");
    if (isObj(opts) && opts.loadedSceneOnly === true
      && vendor.runtime.isSolarSystemSceneLoaded(systemOf(tower)) !== true) return refuse(SCENE_NOT_LOADED);
    const towerUp = (item) => {
      const state = vendor.tower.getControlTowerOnlineState(item);
      return isObj(state) && state.isOnline === true;
    };
    const towerRefusal = onlineOne(vendor, towerItemId, towerUp);
    if (towerRefusal !== null) return refuse(towerRefusal);
    const current = vendor.itemStore.findItemById(towerItemId) || tower;
    const modules = vendor.resources.listTowerModules(current);
    let modulesOnline = 0;
    const refused = [];
    for (const m of Array.isArray(modules) ? modules : []) {
      const itemId = Math.trunc(num(m && m.itemID));
      if (!isId(itemId)) continue;
      const fit = vendor.resources.validateModuleResources(current, m);
      if (!isObj(fit) || fit.success !== true) {
        refused.push({ itemId, reason: clip((fit && fit.errorMsg) || "RESOURCES_REFUSED") });
        continue;
      }
      const reason = onlineOne(vendor, itemId, moduleUp);
      if (reason === null) modulesOnline += 1;
      else refused.push({ itemId, reason });
    }
    return { ok: true, tower: true, modulesOnline, refused };
  } catch (err) {
    return refuse("SEAM_ERROR", detailOf(err));
  }
}

function receiptItemIdsOf(data) {
  const ids = isObj(data) && isObj(data.resultData) && Array.isArray(data.resultData.itemIDs)
    ? data.resultData.itemIDs : [];
  return ids.map((id) => Math.trunc(num(id))).filter(isId);
}

function dropFromScene(vendor, item) {
  const systemId = systemOf(item);
  if (!isId(systemId)) return null;
  const out = vendor.runtime.removeDynamicEntity(systemId, item.itemID, { broadcast: true, persistSpaceState: false });
  if (isObj(out) && (out.success === true || SCENE_GONE.includes(out.errorMsg))) return null;
  return refuse(WRITE_FAILED, `scene ${item.itemID} ${(out && out.errorMsg) || ""}`);
}

function removeTowerFrom(vendor, spec) {
  const s = isObj(spec) ? spec : {};
  if (!isId(s.rowId) || !isId(s.ownerCorpId) || !Array.isArray(s.slots) || !s.slots.every(isCount)) {
    return refuse(SPEC_INVALID);
  }
  const check = checkFposFrom(vendor);
  if (!check.ok) return check;
  try {
    const S = vendor.itemStore;
    const keys = [...s.slots.map((slot) => moduleReceipt(s.rowId, slot)), towerReceipt(s.rowId)];
    let removed = 0;
    for (const key of keys) {
      const r = S.getIdempotentGrantReceipt(key, { requireDurable: true });
      if (!isObj(r) || r.success !== true) return refuse(RECEIPT_UNREADABLE, `${key} ${(r && r.errorMsg) || ""}`);
      if (r.found !== true || !isObj(r.data)) continue;
      const typeId = Math.trunc(num(r.data.typeID));
      for (const itemId of receiptItemIdsOf(r.data)) {
        const item = S.findItemById(itemId);
        if (!isObj(item) || Math.trunc(num(item.ownerID)) !== s.ownerCorpId
          || Math.trunc(num(item.typeID)) !== typeId) continue;
        if (key === towerReceipt(s.rowId)) {
          const ff = vendor.tower.removeControlTowerForceFields(item, { updateScene: true, broadcast: true });
          if (!isObj(ff) || ff.success !== true) return refuse(WRITE_FAILED, `force field ${(ff && ff.errorMsg) || ""}`);
        }
        const scene = dropFromScene(vendor, item);
        if (scene !== null) return scene;
        const out = S.removeInventoryItem(itemId, { removeContents: true });
        if (isObj(out) && out.success === true) removed += 1;
        else if (!isObj(out) || out.errorMsg !== "ITEM_NOT_FOUND") {
          return refuse(WRITE_FAILED, String((out && out.errorMsg) || ""));
        }
      }
    }
    return { ok: true, removed };
  } catch (err) {
    return refuse("SEAM_ERROR", detailOf(err));
  }
}

function readAnchorsFrom(vendor, systemId, opts) {
  if (!isId(systemId)) return refuse(SPEC_INVALID, "systemId");
  const max = opts && isId(opts.maxAnchors) ? opts.maxAnchors : 0;
  if (max === 0) return refuse(SPEC_INVALID, "maxAnchors");
  try {
    if (!isObj(vendor)) return refuse(VENDOR_MISSING, "vendor");
    for (const key of Object.keys(ANCHOR_PATHS)) {
      for (const name of ANCHOR_REQUIRED[key]) {
        if (!isObj(vendor[key]) || typeof vendor[key][name] !== "function") {
          return refuse(VENDOR_MISSING, `${ANCHOR_PATHS[key]}.${name}`);
        }
      }
    }
    const anchors = [];
    const push = (a) => {
      if (isId(a.anchorId) && a.position !== null) anchors.push(Object.freeze(a));
    };
    for (const c of vendor.worldData.getCelestialsForSystem(systemId) || []) {
      if (!isObj(c) || Math.trunc(num(c.groupID)) !== GROUP_MOON) continue;
      push({ kind: "moon", anchorId: Math.trunc(num(c.itemID)), position: vecOf(c.position),
        radius: Math.max(0, num(c.radius)), toSystemId: null, lneStationId: null });
    }
    for (const g of vendor.worldData.getStargatesForSystem(systemId) || []) {
      if (!isObj(g)) continue;
      push({ kind: "gate", anchorId: Math.trunc(num(g.itemID)), position: vecOf(g.position),
        radius: Math.max(0, num(g.radius)), toSystemId: Math.trunc(num(g.destinationSolarSystemID)) || null,
        lneStationId: null });
    }
    for (const r of vendor.structures.peekStructures({ includeDestroyed: false }) || []) {
      if (!isObj(r) || r.destroyedAt || Math.trunc(num(r.solarSystemID)) !== systemId) continue;
      const flags = isObj(r.devFlags) ? r.devFlags : {};
      if (typeof flags.lneStationId !== "string" || flags.lneStationId === "") continue;
      push({ kind: "station", anchorId: Math.trunc(num(r.structureID)), position: vecOf(r.position),
        radius: Math.max(0, num(r.radius)), toSystemId: null, lneStationId: flags.lneStationId });
    }
    const truncated = anchors.length > max;
    return { ok: true, anchors: truncated ? anchors.slice(0, max) : anchors, truncated };
  } catch (err) {
    return refuse("SEAM_ERROR", detailOf(err));
  }
}

function createFactionPosSeam(deps) {
  const requireGame = deps && typeof deps.requireGame === "function" ? deps.requireGame : null;
  let anchorVendor = null;
  const loadAnchors = () => {
    if (anchorVendor !== null) return anchorVendor;
    if (requireGame === null) return null;
    const out = {};
    for (const key of Object.keys(ANCHOR_PATHS)) {
      const r = requireGame(ANCHOR_PATHS[key]);
      if (!r || r.ok !== true) return null;
      out[key] = r.exports;
    }
    anchorVendor = out;
    return anchorVendor;
  };
  let vendor = null;
  const load = () => {
    if (vendor !== null) return vendor;
    if (requireGame === null) return null;
    const out = {};
    for (const key of Object.keys(FPOS_PATHS)) {
      const r = requireGame(FPOS_PATHS[key]);
      if (!r || r.ok !== true) return null;
      out[key] = r.exports;
    }
    vendor = out;
    return vendor;
  };
  const withVendor = (fn) => {
    try {
      const v = load();
      return v === null ? refuse(VENDOR_MISSING, "requireGame") : fn(v);
    } catch (err) {
      return refuse(VENDOR_MISSING, detailOf(err));
    }
  };
  return Object.freeze({
    check: () => withVendor((v) => checkFposFrom(v)),
    deployTower: (spec) => withVendor((v) => deployTowerFrom(v, spec)),
    onlineTower: (towerItemId, opts) => withVendor((v) => onlineTowerFrom(v, towerItemId, opts)),
    readTower: (towerItemId) => withVendor((v) => readTowerFrom(v, towerItemId)),
    removeTower: (spec) => withVendor((v) => removeTowerFrom(v, spec)),
    readFuelNeeds: (towerTypeId, systemId) => withVendor((v) => readFuelNeedsFrom(v, towerTypeId, systemId)),
    readAnchors: (systemId, opts) => {
      try {
        const v = loadAnchors();
        return v === null ? refuse(VENDOR_MISSING, "requireGame") : readAnchorsFrom(v, systemId, opts);
      } catch (err) {
        return refuse(VENDOR_MISSING, detailOf(err));
      }
    },
  });
}

module.exports = {
  FPOS_PATHS,
  FPOS_REQUIRED,
  ANCHOR_PATHS,
  ANCHOR_REQUIRED,
  SCENE_NOT_LOADED,
  towerReceipt,
  fuelReceipt,
  strontiumReceipt,
  moduleReceipt,
  ammoReceipt,
  checkFposFrom,
  deployTowerFrom,
  onlineTowerFrom,
  readTowerFrom,
  readFuelNeedsFrom,
  removeTowerFrom,
  readAnchorsFrom,
  createFactionPosSeam,
};
