"use strict";

const { characterWalletOf } = require("./tradeContracts");
const { flushTable } = require("./gameStoreFlush");

const PATHS = Object.freeze({
  depot: "services/ship/mobileDepotRuntime",
  itemStore: "services/inventory/itemStore",
  types: "services/inventory/itemTypeRegistry",
  fitting: "services/fitting/liveFittingState",
  runtime: "space/runtime",
  scope: "space/destiny/identity/interactionScope",
  characterState: "services/character/characterState",
  sessions: "services/chat/sessionRegistry",
  wallet: "services/account/walletState",
  gameStore: "gameStore/index",
});

const REQUIRED = Object.freeze({
  depot: Object.freeze(["isMobileDepotDeployableType", "getMobileDepotStateFromItem", "isMobileDepotReinforced"]),
  itemStore: Object.freeze(["findItemById", "listContainerItems", "listSystemSpaceItems",
    "transferItemToOwnerLocationIdempotent", "consumeInventoryItemQuantityIdempotent",
    "grantItemToOwnerLocationIdempotent", "getIdempotentGrantReceipt"]),
  types: Object.freeze(["resolveItemByTypeID"]),
  fitting: Object.freeze(["buildShipResourceState"]),
  runtime: Object.freeze(["getEntity", "getSceneForSession"]),
  scope: Object.freeze(["canEntitiesInteractLocally"]),
  characterState: Object.freeze(["syncInventoryItemForSession"]),
  sessions: Object.freeze(["findSessionByCharacterID"]),
  wallet: Object.freeze(["adjustCharacterBalanceAsync", "getCharacterWallet"]),
  gameStore: Object.freeze(["flushTableSync"]),
});

const REASONS = Object.freeze({
  UNAVAILABLE: "FUEL_DEPOT_SEAM_UNAVAILABLE",
  SEAM_ERROR: "SEAM_ERROR",
  INVALID_INPUT: "INVALID_INPUT",
  NOT_FOUND: "NOT_FOUND",
  NOT_MOBILE_DEPOT: "NOT_MOBILE_DEPOT",
  NOT_IN_SPACE: "NOT_IN_SPACE",
  NO_SESSION: "NO_SESSION",
  OTHER_SYSTEM: "OTHER_SYSTEM",
  OUT_OF_SCOPE: "OUT_OF_SCOPE",
  ITEM_NOT_FOUND: "ITEM_NOT_FOUND",
  INSUFFICIENT_ITEMS: "INSUFFICIENT_ITEMS",
  WRONG_ITEM: "WRONG_ITEM",
  RECEIPT_MISMATCH: "IDEMPOTENCY_RECEIPT_MISMATCH",
  INSUFFICIENT_FUNDS: "INSUFFICIENT_FUNDS",
  CHARACTER_NOT_FOUND: "CHARACTER_NOT_FOUND",
  BALANCE_LIMIT: "BALANCE_LIMIT",
  WALLET_KEY_INVALID: "WALLET_KEY_INVALID",
  WALLET_FAILED: "WALLET_FAILED",
  FLUSH_FAILED: "FLUSH_FAILED",
});

const CONSUMER = "fuelDepots";
const LOOK_EXPORT = "hydrateMobileDepotEntityFromInventoryItem";
const LOOK_MARKER = Symbol.for("livingNewEden.fuelStationLook");
const MAX_GRAPHIC_ID = 100000;
const PLACEMENT_PATHS = Object.freeze({ worldData: "space/worldData", custody: "services/inventory/mobileItemCustody" });
const LAUNCH_EXPORT = "launchMobileDepotFromShip";
const STATIONS_EXPORT = "getStationsForSystem";
const GATES_EXPORT = "getStargatesForSystem";
const DEPLOY_EXPORT = "deployFromShip";
const SCENE_METHOD = "getSceneForSession";
const OWNED_EXPORT = "listOwnedItems";
const PLACEMENT_MARKER = Symbol.for("livingNewEden.fuelStationPlacement");
const PLACEMENT_REFUSALS = Object.freeze({ TOO_CLOSE: "FUEL_STATION_TOO_CLOSE",
  SYSTEM_FULL: "FUEL_STATION_SYSTEM_FULL" });
const NOTIFY_MESSAGE = "CustomNotify";
const MAX_PLACEMENT_METERS = 50000;
const MAX_STATIONS_PER_SYSTEM = 1000;
const GROUP_STARGATE = 10;
const CATEGORY_STATION = 3;
const DEPLOY_DISTANCE_METERS = 2500;
const KEY_PREFIX = "lne-fdep:";
const MAX_KEY_LENGTH = 120;
const MAX_DETAIL = 120;
const MAX_DESCRIPTION = 120;
const MAX_TYPE_IDS = 32;
const MAX_CHANGED_ITEMS = 8;
const FLAG_CARGO_HOLD = 5;
const FLAG_FUEL_BAY = 133;
const TARGET_FLAGS = Object.freeze([FLAG_FUEL_BAY, FLAG_CARGO_HOLD]);
const MARKET_TRANSACTION = 2;
const CHARACTERS_TABLE = "characters";
const VOLUME_PRECISION = 1e6;
const RECEIPT_READ = Object.freeze({ requireDurable: true, reconcileWriteRefusal: true });
const PERMANENT = Object.freeze(["ITEM_NOT_FOUND", "INSUFFICIENT_ITEMS", "IDEMPOTENCY_RECEIPT_MISMATCH", "WRONG_ITEM",
  "INVALID_INPUT", "INVALID_IDEMPOTENCY_KEY", "ITEM_QUANTITY_OUT_OF_RANGE", "ITEM_TYPE_NOT_FOUND",
  "INVALID_GRANT_DESTINATION"]);

const isObj = (v) => v !== null && typeof v === "object";
const isId = (v) => Number.isSafeInteger(v) && v > 0;
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const int = (v) => Math.trunc(num(v));
const detailOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL);
const refuse = (reason, detail) => (detail === undefined ? { ok: false, reason } : { ok: false, reason,
  detail: String(detail).slice(0, MAX_DETAIL) });
const refuseStep = (reason, detail) => ({ ...refuse(reason, detail), permanent: PERMANENT.includes(reason) });
const unavailable = (detail) => refuse(REASONS.UNAVAILABLE, detail);
const validKey = (key) => typeof key === "string" && key.startsWith(KEY_PREFIX) && key.length > KEY_PREFIX.length
  && key.length <= MAX_KEY_LENGTH && !key.includes("/");
const unitsOf = (row) => (num(row.singleton) === 1 ? 1 : Math.max(0, int(row.stacksize ?? row.quantity)));
const vendorFailure = (r, fallback) => refuseStep(String((r && r.errorMsg) || fallback),
  r && r.ambiguous === true ? "ambiguous" : undefined);

function checkSeamsFrom(vendor) {
  try {
    if (!isObj(vendor)) return unavailable("vendor");
    for (const key of Object.keys(PATHS)) {
      const mod = vendor[key];
      if (!isObj(mod)) return unavailable(PATHS[key]);
      for (const name of REQUIRED[key]) if (typeof mod[name] !== "function") return unavailable(`${PATHS[key]}.${name}`);
    }
    return { ok: true };
  } catch (err) {
    return unavailable(detailOf(err));
  }
}

function isDepotItem(vendor, item) {
  const M = vendor.depot;
  return M.isMobileDepotDeployableType(item) === true || M.isMobileDepotDeployableType(int(item.typeID)) === true;
}

function spaceSystemOf(item) {
  if (!isObj(item) || int(item.flagID) !== 0 || !isObj(item.spaceState)) return 0;
  const systemId = int(item.locationID);
  return isId(systemId) ? systemId : 0;
}

function readDepotFrom(vendor, itemId) {
  if (!isId(itemId)) return refuse(REASONS.INVALID_INPUT, "itemId");
  try {
    const item = vendor.itemStore.findItemById(itemId);
    if (!isObj(item)) return refuse(REASONS.NOT_FOUND);
    if (!isDepotItem(vendor, item)) return refuse(REASONS.NOT_MOBILE_DEPOT, String(int(item.typeID)));
    const state = vendor.depot.getMobileDepotStateFromItem(item);
    const systemId = spaceSystemOf(item);
    const activateAtMs = isObj(state) ? int(state.activateAtMs) : 0;
    const depot = Object.freeze({
      itemId,
      typeId: int(item.typeID),
      systemId,
      ownerId: (isObj(state) && isId(int(state.ownerID))) ? int(state.ownerID) : int(item.ownerID),
      active: isObj(state) && (state.active === true || (activateAtMs > 0 && activateAtMs <= Date.now())),
      reinforced: isObj(state) && vendor.depot.isMobileDepotReinforced(state) === true,
      expiresAtMs: isObj(state) ? int(state.expiresAtMs) : 0,
      inSpace: systemId > 0 && isObj(state),
    });
    return { ok: true, depot };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function validTypeIds(ids) {
  return Array.isArray(ids) && ids.length >= 1 && ids.length <= MAX_TYPE_IDS && ids.every(isId)
    && new Set(ids).size === ids.length;
}

function readDepotLinesFrom(vendor, itemId, opts) {
  const typeIds = isObj(opts) ? opts.typeIds : null;
  const maxLines = isObj(opts) ? opts.maxLines : null;
  if (!isId(itemId)) return refuse(REASONS.INVALID_INPUT, "itemId");
  if (!validTypeIds(typeIds)) return refuse(REASONS.INVALID_INPUT, "typeIds");
  if (!Number.isSafeInteger(maxLines) || maxLines < 0) return refuse(REASONS.INVALID_INPUT, "maxLines");
  try {
    const wanted = new Set(typeIds);
    const rows = vendor.itemStore.listContainerItems(null, itemId, null, typeIds);
    const lines = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!isObj(row) || int(row.locationID) !== itemId) continue;
      const lineItemId = int(row.itemID);
      const typeId = int(row.typeID);
      if (!isId(lineItemId) || !wanted.has(typeId)) continue;
      const units = unitsOf(row);
      if (units > 0) lines.push(Object.freeze({ itemId: lineItemId, typeId, units }));
    }
    lines.sort((a, b) => a.itemId - b.itemId);
    const truncated = lines.length > maxLines;
    return { ok: true, lines: truncated ? lines.slice(0, maxLines) : lines, truncated };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function listDepotsInSystemFrom(vendor, systemId, opts) {
  const maxItems = isObj(opts) ? opts.maxItems : null;
  if (!isId(systemId)) return refuse(REASONS.INVALID_INPUT, "systemId");
  if (!Number.isSafeInteger(maxItems) || maxItems < 0) return refuse(REASONS.INVALID_INPUT, "maxItems");
  try {
    const rows = vendor.itemStore.listSystemSpaceItems(systemId);
    const depots = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!isObj(row) || !isDepotItem(vendor, row)) continue;
      const itemId = int(row.itemID);
      if (!isId(itemId)) continue;
      depots.push(Object.freeze({ itemId, ownerId: int(row.ownerID), typeId: int(row.typeID) }));
    }
    depots.sort((a, b) => a.itemId - b.itemId);
    const truncated = depots.length > maxItems;
    return { ok: true, depots: truncated ? depots.slice(0, maxItems) : depots, truncated };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function listOwnedDepotsFrom(vendor, characterId, opts) {
  const maxItems = isObj(opts) ? opts.maxItems : null;
  if (!isId(characterId)) return refuse(REASONS.INVALID_INPUT, "characterId");
  if (!Number.isSafeInteger(maxItems) || maxItems < 0) return refuse(REASONS.INVALID_INPUT, "maxItems");
  if (typeof vendor.itemStore.listOwnedItems !== "function") {
    return unavailable(`${PATHS.itemStore}.${OWNED_EXPORT}`);
  }
  try {
    const rows = vendor.itemStore.listOwnedItems(characterId, { flagID: 0 });
    const depots = [];
    let truncated = false;
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!isObj(row) || spaceSystemOf(row) === 0 || !isDepotItem(vendor, row)) continue;
      const r = readDepotFrom(vendor, int(row.itemID));
      if (!r.ok || !r.depot.inSpace || r.depot.ownerId !== characterId) continue;
      if (depots.length >= maxItems) {
        truncated = true;
        break;
      }
      depots.push(r.depot);
    }
    return { ok: true, depots, truncated };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function vectorOf(v) {
  return isObj(v) && Number.isFinite(Number(v.x)) && Number.isFinite(Number(v.y)) && Number.isFinite(Number(v.z))
    ? { x: Number(v.x), y: Number(v.y), z: Number(v.z) } : null;
}

const centreDistance = (a, b) => Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2);

function hullDistance(vendor, session, shipEntity, targetEntity, shipPos, targetPos) {
  if (shipEntity && targetEntity) {
    const scene = vendor.runtime.getSceneForSession(session);
    const surface = scene && typeof scene.getEntitySurfaceDistance === "function"
      ? scene.getEntitySurfaceDistance(shipEntity, targetEntity)
      : Math.max(0, centreDistance(shipPos, targetPos) - Math.max(0, num(shipEntity.radius))
        - Math.max(0, num(targetEntity.radius)));
    if (Number.isFinite(surface)) return surface;
  }
  return centreDistance(shipPos, targetPos);
}

function readPilotShipFrom(vendor, characterId) {
  if (!isId(characterId)) return refuse(REASONS.INVALID_INPUT, "characterId");
  try {
    const session = vendor.sessions.findSessionByCharacterID(characterId);
    if (!isObj(session)) return refuse(REASONS.NO_SESSION);
    const space = isObj(session._space) ? session._space : null;
    const shipId = space ? int(space.shipID) : 0;
    const systemId = space ? int(space.systemID) : 0;
    if (!isId(shipId) || !isId(systemId)) return refuse(REASONS.NOT_IN_SPACE, "ship");
    return { ok: true, systemId, shipId };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function measureRangeFrom(vendor, characterId, targetItemId) {
  if (!isId(characterId)) return refuse(REASONS.INVALID_INPUT, "characterId");
  if (!isId(targetItemId)) return refuse(REASONS.INVALID_INPUT, "targetItemId");
  try {
    const session = vendor.sessions.findSessionByCharacterID(characterId);
    if (!isObj(session)) return refuse(REASONS.NO_SESSION);
    const space = isObj(session._space) ? session._space : null;
    const shipId = space ? int(space.shipID) : 0;
    const systemId = space ? int(space.systemID) : 0;
    if (!isId(shipId) || !isId(systemId)) return refuse(REASONS.NOT_IN_SPACE, "ship");
    const target = vendor.itemStore.findItemById(targetItemId);
    if (!isObj(target)) return refuse(REASONS.NOT_FOUND);
    const targetSystem = spaceSystemOf(target);
    if (targetSystem === 0) return refuse(REASONS.NOT_IN_SPACE, "target");
    if (targetSystem !== systemId) return refuse(REASONS.OTHER_SYSTEM);
    const shipEntity = vendor.runtime.getEntity(session, shipId) || null;
    const targetEntity = vendor.runtime.getEntity(session, targetItemId) || null;
    const shipItem = vendor.itemStore.findItemById(shipId);
    if (vendor.scope.canEntitiesInteractLocally(shipEntity || shipItem, targetEntity || target) !== true) {
      return refuse(REASONS.OUT_OF_SCOPE);
    }
    const shipPos = vectorOf(shipEntity && shipEntity.position)
      || vectorOf(isObj(shipItem) && isObj(shipItem.spaceState) ? shipItem.spaceState.position : null);
    const targetPos = vectorOf(targetEntity && targetEntity.position) || vectorOf(target.spaceState.position);
    if (!shipPos || !targetPos) return refuse(REASONS.NOT_IN_SPACE, "position");
    const distanceMeters = hullDistance(vendor, session, shipEntity, targetEntity, shipPos, targetPos);
    if (!Number.isFinite(distanceMeters)) return refuse(REASONS.NOT_IN_SPACE, "distance");
    const shipTypeId = int((shipEntity && shipEntity.typeID) || (isObj(shipItem) && shipItem.typeID));
    return { ok: true, systemId, shipId, shipTypeId, distanceMeters: Math.max(0, distanceMeters) };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function unitVolumeOf(vendor, row) {
  const own = num(row.volume, NaN);
  if (Number.isFinite(own) && own >= 0) return own;
  const meta = vendor.types.resolveItemByTypeID(int(row.typeID));
  return isObj(meta) ? Math.max(0, num(meta.volume)) : 0;
}

function usedVolume(vendor, shipId, flagId) {
  const rows = vendor.itemStore.listContainerItems(null, shipId, flagId);
  let used = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (isObj(row)) used += unitVolumeOf(vendor, row) * unitsOf(row);
  }
  return used;
}

function freeUnits(capacity, used, unitVolumeM3) {
  const room = Math.round((Math.max(0, capacity) - used) * VOLUME_PRECISION) / VOLUME_PRECISION;
  if (!(room > 0)) return 0;
  return Math.max(0, Math.floor(Math.round((room / unitVolumeM3) * VOLUME_PRECISION) / VOLUME_PRECISION));
}

function readShipFuelRoomFrom(vendor, characterId, shipId, unitVolumeM3) {
  if (!isId(characterId)) return refuse(REASONS.INVALID_INPUT, "characterId");
  if (!isId(shipId)) return refuse(REASONS.INVALID_INPUT, "shipId");
  if (!Number.isFinite(unitVolumeM3) || unitVolumeM3 <= 0) return refuse(REASONS.INVALID_INPUT, "unitVolumeM3");
  try {
    const shipItem = vendor.itemStore.findItemById(shipId);
    if (!isObj(shipItem)) return refuse(REASONS.NOT_FOUND);
    const resources = vendor.fitting.buildShipResourceState(characterId, shipItem);
    const fuelCapacity = isObj(resources) ? num(resources.specialFuelBayCapacity) : 0;
    const cargoCapacity = isObj(resources) ? num(resources.cargoCapacity) : 0;
    const fuelBayUnits = fuelCapacity > 0
      ? freeUnits(fuelCapacity, usedVolume(vendor, shipId, FLAG_FUEL_BAY), unitVolumeM3) : 0;
    const cargoUnits = cargoCapacity > 0
      ? freeUnits(cargoCapacity, usedVolume(vendor, shipId, FLAG_CARGO_HOLD), unitVolumeM3) : 0;
    const fuelBayCapUnits = fuelCapacity > 0 ? freeUnits(fuelCapacity, 0, unitVolumeM3) : 0;
    return { ok: true, fuelBayUnits, fuelBayCapUnits, cargoUnits };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function readPriorReceipt(vendor, receiptKey) {
  const prior = vendor.itemStore.getIdempotentGrantReceipt(receiptKey, RECEIPT_READ);
  if (!isObj(prior) || prior.success !== true) return { ok: false, refusal: vendorFailure(prior, "RECEIPT_READ_FAILED") };
  return { ok: true, found: prior.found === true };
}

function validMove(s) {
  return isObj(s) && validKey(s.receiptKey) && isId(s.depotId) && isId(s.fromItemId) && isId(s.toOwnerId)
    && isId(s.toShipId) && isId(s.units) && isObj(s.fingerprint) && isId(s.fingerprint.typeId);
}

function moveUnitsFrom(vendor, spec) {
  if (!validMove(spec)) return refuseStep(REASONS.INVALID_INPUT, "spec");
  if (!TARGET_FLAGS.includes(spec.flagId)) return refuseStep(REASONS.INVALID_INPUT, "flagId");
  try {
    const I = vendor.itemStore;
    const fingerprint = { ...spec.fingerprint, depotId: spec.depotId, fromItemId: spec.fromItemId,
      toOwnerId: spec.toOwnerId, toShipId: spec.toShipId, flagId: spec.flagId, units: spec.units };
    const prior = readPriorReceipt(vendor, spec.receiptKey);
    if (!prior.ok) return prior.refusal;
    if (!prior.found) {
      const item = I.findItemById(spec.fromItemId);
      if (!isObj(item)) return refuseStep(REASONS.ITEM_NOT_FOUND);
      if (int(item.locationID) !== spec.depotId || int(item.typeID) !== fingerprint.typeId) {
        return refuseStep(REASONS.WRONG_ITEM);
      }
      if (unitsOf(item) < spec.units) return refuseStep(REASONS.INSUFFICIENT_ITEMS);
    }
    const r = I.transferItemToOwnerLocationIdempotent(spec.fromItemId, spec.toOwnerId, spec.toShipId, spec.flagId,
      spec.units, { receiptKey: spec.receiptKey, fingerprint });
    if (!isObj(r) || r.success !== true) return vendorFailure(r, "TRANSFER_FAILED");
    return { ok: true, duplicate: r.duplicate === true, changed: changedItemsOf(r) };
  } catch (err) {
    return refuseStep(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function changedItemsOf(result) {
  const changes = isObj(result.data) && Array.isArray(result.data.changes) ? result.data.changes : [];
  const out = [];
  for (const c of changes.slice(0, MAX_CHANGED_ITEMS)) {
    const item = isObj(c) && isObj(c.item) ? c.item : null;
    if (!item || !isId(int(item.itemID)) || !isId(int(item.ownerID))) continue;
    out.push(Object.freeze({ itemId: int(item.itemID), ownerId: int(item.ownerID),
      previousData: isObj(c.previousData) ? c.previousData : {} }));
  }
  return Object.freeze(out);
}

function consumeUnitsFrom(vendor, spec) {
  if (!isObj(spec) || !validKey(spec.receiptKey) || !isId(spec.itemId) || !isId(spec.units)
    || !isObj(spec.fingerprint) || !isId(spec.fingerprint.typeId)) return refuseStep(REASONS.INVALID_INPUT, "spec");
  try {
    const I = vendor.itemStore;
    const fingerprint = { ...spec.fingerprint, itemId: spec.itemId, units: spec.units };
    const prior = readPriorReceipt(vendor, spec.receiptKey);
    if (!prior.ok) return prior.refusal;
    if (!prior.found) {
      const item = I.findItemById(spec.itemId);
      if (!isObj(item)) return refuseStep(REASONS.ITEM_NOT_FOUND);
      if (int(item.typeID) !== fingerprint.typeId) return refuseStep(REASONS.WRONG_ITEM);
      if (unitsOf(item) < spec.units) return refuseStep(REASONS.INSUFFICIENT_ITEMS);
    }
    const r = I.consumeInventoryItemQuantityIdempotent(spec.itemId, spec.units,
      { receiptKey: spec.receiptKey, fingerprint });
    if (!isObj(r) || r.success !== true) return vendorFailure(r, "CONSUME_FAILED");
    return { ok: true, duplicate: r.duplicate === true };
  } catch (err) {
    return refuseStep(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function grantUnitsFrom(vendor, spec) {
  if (!isObj(spec) || !validKey(spec.receiptKey) || !isId(spec.ownerId) || !isId(spec.shipId) || !isId(spec.typeId)
    || !isId(spec.units)) return refuseStep(REASONS.INVALID_INPUT, "spec");
  if (!TARGET_FLAGS.includes(spec.flagId)) return refuseStep(REASONS.INVALID_INPUT, "flagId");
  try {
    const r = vendor.itemStore.grantItemToOwnerLocationIdempotent(spec.ownerId, spec.shipId, spec.flagId, spec.typeId,
      spec.units, { receiptKey: spec.receiptKey });
    if (!isObj(r) || r.success !== true) return vendorFailure(r, "GRANT_FAILED");
    return { ok: true, duplicate: r.duplicate === true };
  } catch (err) {
    return refuseStep(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function readReceiptFrom(vendor, receiptKey) {
  if (!validKey(receiptKey)) return refuse(REASONS.INVALID_INPUT, "receiptKey");
  try {
    const prior = readPriorReceipt(vendor, receiptKey);
    if (!prior.ok) return refuse(prior.refusal.reason, prior.refusal.detail);
    return { ok: true, found: prior.found };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function retireReceiptsFrom(vendor, receiptKeys) {
  if (!Array.isArray(receiptKeys) || !receiptKeys.every(validKey)) return refuse(REASONS.INVALID_INPUT, "receiptKeys");
  if (receiptKeys.length === 0) return { ok: true, removed: 0 };
  try {
    const I = vendor.itemStore;
    if (typeof I.retireIdempotentGrantReceipts !== "function") {
      return refuse(REASONS.UNAVAILABLE, `${PATHS.itemStore}.retireIdempotentGrantReceipts`);
    }
    const r = I.retireIdempotentGrantReceipts([...receiptKeys]);
    if (!isObj(r) || r.success !== true) return refuse(String((r && r.errorMsg) || "RECEIPT_RETIRE_FAILED"));
    return { ok: true, removed: Math.max(0, int(r.removed)) };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function walletOptionsOf(spec) {
  const debit = spec.amountIsk < 0;
  const counterparty = isId(spec.counterpartyId) ? spec.counterpartyId : 0;
  return {
    idempotencyKey: spec.key,
    entryTypeID: MARKET_TRANSACTION,
    ownerID1: debit ? spec.characterId : counterparty,
    ownerID2: debit ? counterparty : spec.characterId,
    referenceID: spec.systemId,
    description: spec.description.slice(0, MAX_DESCRIPTION),
    requireExactCredit: true,
  };
}

function walletRefusal(errorMsg) {
  if (errorMsg === "INSUFFICIENT_FUNDS" || errorMsg === "CHARACTER_NOT_FOUND") {
    return { ...refuse(errorMsg), permanent: true };
  }
  if (errorMsg === "WALLET_LIMIT") return { ...refuse(REASONS.BALANCE_LIMIT, errorMsg), permanent: true };
  if (errorMsg === "IDEMPOTENCY_KEY_INVALID" || errorMsg === "IDEMPOTENCY_KEY_REUSED") {
    return { ...refuse(REASONS.WALLET_KEY_INVALID, errorMsg), permanent: true };
  }
  return { ...refuse(REASONS.WALLET_FAILED, errorMsg), permanent: false };
}

async function adjustWalletFrom(vendor, spec) {
  try {
    if (!isObj(spec) || !validKey(spec.key)) return { ...refuse(REASONS.WALLET_KEY_INVALID), permanent: true };
    if (!isId(spec.characterId) || !Number.isSafeInteger(spec.amountIsk) || spec.amountIsk === 0
      || !isId(spec.systemId) || typeof spec.description !== "string" || spec.description === "") {
      return refuseStep(REASONS.INVALID_INPUT, "spec");
    }
    const wallet = characterWalletOf(vendor.wallet, spec.characterId);
    if (!wallet.exists) return { ...refuse(REASONS.CHARACTER_NOT_FOUND), permanent: true };
    let result;
    try {
      result = await vendor.wallet.adjustCharacterBalanceAsync(spec.characterId, spec.amountIsk, walletOptionsOf(spec),
        { commandID: spec.key, source: CONSUMER });
    } catch (err) {
      return { ...refuse(REASONS.WALLET_FAILED, detailOf(err)), permanent: false };
    }
    if (!isObj(result)) return { ...refuse(REASONS.WALLET_FAILED, "no_result"), permanent: false };
    if (result.success !== true) return { ...walletRefusal(String(result.errorMsg || "")), refused: true };
    try {
      const flushed = await flushTable(vendor.gameStore, CHARACTERS_TABLE);
      if (!isObj(flushed) || flushed.success !== true) {
        return { ...refuse(REASONS.FLUSH_FAILED, String((flushed && flushed.errorMsg) || "no_result")),
          permanent: false, applied: true };
      }
    } catch (err) {
      return { ...refuse(REASONS.FLUSH_FAILED, detailOf(err)), permanent: false, applied: true };
    }
    return { ok: true, duplicate: result.duplicate === true };
  } catch (err) {
    return { ...refuse(REASONS.WALLET_FAILED, detailOf(err)), permanent: false };
  }
}

function syncItemForCharacterFrom(vendor, characterId, itemId, previousData) {
  if (!isId(characterId)) return refuse(REASONS.INVALID_INPUT, "characterId");
  if (!isId(itemId)) return refuse(REASONS.INVALID_INPUT, "itemId");
  try {
    const session = vendor.sessions.findSessionByCharacterID(characterId);
    if (!isObj(session)) return { ok: true, synced: false };
    const item = vendor.itemStore.findItemById(itemId);
    if (!isObj(item)) return { ok: true, synced: false };
    vendor.characterState.syncInventoryItemForSession(session, item, isObj(previousData) ? previousData : {},
      { emitCfgLocation: false });
    return { ok: true, synced: true };
  } catch (err) {
    return refuse(REASONS.SEAM_ERROR, detailOf(err));
  }
}

function normalizeLook(look) {
  if (!isObj(look) || !validTypeIds(look.typeIds)) return null;
  if (!Number.isSafeInteger(look.graphicId) || look.graphicId < 0 || look.graphicId > MAX_GRAPHIC_ID) return null;
  if (typeof look.global !== "boolean") return null;
  return Object.freeze({ typeIds: Object.freeze([...look.typeIds]), graphicId: look.graphicId, global: look.global });
}

function applyStationLook(slot, entity, item) {
  try {
    const look = slot.look;
    if (look === null) return;
    const typeId = int((isObj(item) && item.typeID) || (isObj(entity) && entity.typeID));
    if (!look.typeIds.includes(typeId)) return;
    if (!isObj(entity) || !Object.isExtensible(entity)) {
      slot.skipped += 1;
      return;
    }
    if (look.graphicId > 0) entity.slimGraphicID = look.graphicId;
    if (look.global) entity.isGlobal = true;
    slot.applied += 1;
  } catch (_err) {
    slot.skipped += 1;
  }
}

function makeLookWrapper(original, slot) {
  const wrapper = function hydrateMobileDepotEntityFromInventoryItem(...args) {
    const result = original.apply(this, args);
    applyStationLook(slot, args[0], args[1]);
    return result;
  };
  Object.defineProperty(wrapper, LOOK_MARKER, { value: slot });
  return wrapper;
}

function installLookWrap(depot) {
  const d = Object.getOwnPropertyDescriptor(depot, LOOK_EXPORT);
  if (!d || typeof d.value !== "function") return unavailable(`${PATHS.depot}.${LOOK_EXPORT}`);
  const prior = d.value[LOOK_MARKER];
  if (isObj(prior)) return { ok: true, slot: prior };
  if (Object.isFrozen(depot) || (d.writable !== true && d.configurable !== true)) {
    return unavailable(`${PATHS.depot}.${LOOK_EXPORT} not writable`);
  }
  const slot = { look: null, applied: 0, skipped: 0 };
  const wrapper = makeLookWrapper(d.value, slot);
  if (d.writable === true) depot[LOOK_EXPORT] = wrapper;
  else Object.defineProperty(depot, LOOK_EXPORT, { value: wrapper, writable: false, enumerable: d.enumerable,
    configurable: true });
  if (depot[LOOK_EXPORT] !== wrapper) return unavailable(`${PATHS.depot}.${LOOK_EXPORT} not replaced`);
  return { ok: true, slot };
}

function hasLook(look, entity) {
  return (look.graphicId === 0 || entity.slimGraphicID === look.graphicId) && (!look.global || entity.isGlobal === true);
}

function refreshLoadedLookFrom(vendor, look, maxEntities) {
  if (!Number.isSafeInteger(maxEntities) || maxEntities < 0) return refuse(REASONS.INVALID_INPUT, "maxEntities");
  if (look === null) return { ok: true, scenes: 0, refreshed: 0, failed: 0, truncated: false };
  const scenes = vendor.runtime.scenes;
  if (!(scenes instanceof Map)) return unavailable(`${PATHS.runtime}.scenes`);
  const due = [];
  let scanned = 0;
  for (const scene of scenes.values()) {
    if (!isObj(scene) || !(scene.dynamicEntities instanceof Map)
      || typeof scene.refreshInventoryBackedEntityPresentation !== "function") continue;
    scanned += 1;
    for (const entity of scene.dynamicEntities.values()) {
      if (isObj(entity) && look.typeIds.includes(int(entity.typeID)) && !hasLook(look, entity)) {
        due.push([scene, entity.itemID]);
      }
    }
  }
  let refreshed = 0;
  let failed = 0;
  for (const [scene, itemId] of due.slice(0, maxEntities)) {
    try {
      const r = scene.refreshInventoryBackedEntityPresentation(itemId);
      if (isObj(r) && r.success === true) refreshed += 1;
      else failed += 1;
    } catch (_err) {
      failed += 1;
    }
  }
  return { ok: true, scenes: scanned, refreshed, failed, truncated: due.length > maxEntities };
}

function normalizePlacement(p) {
  if (!isObj(p) || !validTypeIds(p.typeIds) || typeof p.anywhere !== "boolean") return null;
  if (!Number.isSafeInteger(p.minSurfaceMeters) || p.minSurfaceMeters < 0
    || p.minSurfaceMeters > MAX_PLACEMENT_METERS) return null;
  if (!Number.isSafeInteger(p.maxPerSystem) || p.maxPerSystem < 0 || p.maxPerSystem > MAX_STATIONS_PER_SYSTEM) {
    return null;
  }
  if (p.message !== undefined && p.message !== null && typeof p.message !== "function") return null;
  return Object.freeze({ typeIds: Object.freeze([...p.typeIds]), anywhere: p.anywhere,
    minSurfaceMeters: p.minSurfaceMeters, maxPerSystem: p.maxPerSystem,
    message: typeof p.message === "function" ? p.message : null });
}

const radiusOf = (rec) => {
  for (const v of [rec.spaceRadius, rec.radius, rec.interactionRadius]) if (num(v) > 0) return num(v);
  return 0;
};

const isStationOrGate = (e) => isObj(e) && (e.kind === "station" || e.kind === "stargate"
  || int(e.groupID) === GROUP_STARGATE || int(e.categoryID) === CATEGORY_STATION);

function sceneWithoutStationsAndGates(scene) {
  if (!isObj(scene) || !Array.isArray(scene.staticEntities)) return scene;
  const kept = scene.staticEntities.filter((e) => !isStationOrGate(e));
  if (kept.length === scene.staticEntities.length) return scene;
  return Object.create(scene, { staticEntities: { value: kept, enumerable: true } });
}

function stationCount(V, typeIds, systemId) {
  const rows = V.itemStore.listSystemSpaceItems(systemId);
  let n = 0;
  for (const row of Array.isArray(rows) ? rows : []) if (isObj(row) && typeIds.includes(int(row.typeID))) n += 1;
  return n;
}

function placementRefusal(slot, session, code, params) {
  slot.refused += 1;
  if (code === PLACEMENT_REFUSALS.SYSTEM_FULL) slot.full += 1;
  let notify = code;
  try {
    const text = slot.placement.message ? slot.placement.message(session, code, params) : null;
    if (typeof text === "string" && text !== "") notify = text;
  } catch (_err) {
    notify = code;
  }
  return { kind: "refuse", result: { success: false, errorMsg: code,
    userError: { message: NOTIFY_MESSAGE, values: { notify } } } };
}

const PASS = Object.freeze({ kind: "pass" });
const SCOPE = Object.freeze({ kind: "scope" });

const realOr = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

function deployPositionOf(ship) {
  if (!isObj(ship)) return null;
  const at = vectorOf(isObj(ship.spaceState) ? ship.spaceState.position : null) || vectorOf(ship.position);
  if (!at) return null;
  const raw = isObj(ship.direction) ? ship.direction : { x: 1, y: 0, z: 0 };
  const d = { x: realOr(raw.x, 1), y: realOr(raw.y, 0), z: realOr(raw.z, 0) };
  const length = Math.sqrt(d.x * d.x + d.y * d.y + d.z * d.z);
  const unit = length > 0 ? { x: d.x / length, y: d.y / length, z: d.z / length } : { x: 1, y: 0, z: 0 };
  return { x: at.x + unit.x * DEPLOY_DISTANCE_METERS, y: at.y + unit.y * DEPLOY_DISTANCE_METERS,
    z: at.z + unit.z * DEPLOY_DISTANCE_METERS };
}

function placedRadiusOf(item, type) {
  const own = radiusOf(item);
  if (own > 0) return own;
  return isObj(type) && num(type.radius) > 0 ? num(type.radius) : 0;
}

function tooCloseToStationOrGate(slot, systemId, deployPos, placedRadius, minSurfaceMeters) {
  for (const name of [STATIONS_EXPORT, GATES_EXPORT]) {
    const rows = slot.worldData[name](systemId);
    for (const rec of Array.isArray(rows) ? rows : []) {
      const pos = isObj(rec) ? vectorOf(rec.position) : null;
      if (pos && centreDistance(deployPos, pos) - placedRadius - radiusOf(rec) < minSurfaceMeters) return true;
    }
  }
  return false;
}

function planLaunch(slot, session, itemID) {
  try {
    const p = slot.placement;
    if (p === null || slot.active || slot.vendor === null) return PASS;
    const V = slot.vendor;
    const item = V.itemStore.findItemById(int(itemID));
    if (!isObj(item) || !p.typeIds.includes(int(item.typeID))) return PASS;
    const space = isObj(session) && isObj(session._space) ? session._space : null;
    const shipId = space ? int(space.shipID) : 0;
    const systemId = space ? int(space.systemID) : 0;
    if (!isId(shipId) || !isId(systemId) || int(item.locationID) !== shipId) return PASS;
    if (p.maxPerSystem > 0 && stationCount(V, p.typeIds, systemId) >= p.maxPerSystem) {
      return placementRefusal(slot, session, PLACEMENT_REFUSALS.SYSTEM_FULL, { max: p.maxPerSystem });
    }
    if (!p.anywhere) return PASS;
    const deployPos = deployPositionOf(V.runtime.getEntity(session, shipId));
    if (!deployPos) return PASS;
    const placedRadius = placedRadiusOf(item, V.types.resolveItemByTypeID(int(item.typeID)));
    if (tooCloseToStationOrGate(slot, systemId, deployPos, placedRadius, p.minSurfaceMeters)) {
      return placementRefusal(slot, session, PLACEMENT_REFUSALS.TOO_CLOSE, { meters: p.minSurfaceMeters });
    }
    return SCOPE;
  } catch (_err) {
    slot.errors += 1;
    return PASS;
  }
}

function swapIn(slot, target, name, make) {
  try {
    const current = target[name];
    const own = Object.getOwnPropertyDescriptor(target, name) || null;
    if (typeof current !== "function" || !Object.isExtensible(target) || (own !== null && own.configurable !== true)) {
      slot.errors += 1;
      return;
    }
    Object.defineProperty(target, name, { value: make(current), writable: true, enumerable: own !== null
      && own.enumerable === true, configurable: true });
    slot.swaps.push({ target, name, own });
  } catch (_err) {
    slot.errors += 1;
  }
}

function openScope(slot) {
  slot.active = true;
  slot.scoped += 1;
  slot.swaps = [];
  const empty = () => [];
  swapIn(slot, slot.worldData, STATIONS_EXPORT, () => empty);
  swapIn(slot, slot.worldData, GATES_EXPORT, () => empty);
  swapIn(slot, slot.vendor.runtime, SCENE_METHOD, (current) => function getSceneForSession(...args) {
    return sceneWithoutStationsAndGates(current.apply(this, args));
  });
}

function closeScope(slot) {
  if (!slot.active) return;
  slot.active = false;
  const swaps = slot.swaps;
  slot.swaps = [];
  for (const { target, name, own } of swaps.reverse()) {
    try {
      if (own === null) delete target[name];
      else Object.defineProperty(target, name, own);
    } catch (_err) {
      slot.errors += 1;
    }
  }
}

function makeLaunchWrapper(original, slot) {
  return function launchMobileDepotFromShip(...args) {
    const plan = planLaunch(slot, args[0], args[1]);
    if (plan.kind === "refuse") return plan.result;
    if (plan.kind !== "scope") return original.apply(this, args);
    openScope(slot);
    try {
      return original.apply(this, args);
    } finally {
      closeScope(slot);
    }
  };
}

function makeDeployWrapper(original, slot) {
  return function deployFromShip(...args) {
    closeScope(slot);
    return original.apply(this, args);
  };
}

function replaceMarked(target, name, slot, make) {
  const d = Object.getOwnPropertyDescriptor(target, name);
  if (!d || typeof d.value !== "function") return unavailable(name);
  const prior = d.value[PLACEMENT_MARKER];
  if (prior === slot) return { ok: true };
  if (isObj(prior)) return unavailable(`${name} wrapped by another seam`);
  if (Object.isFrozen(target) || (d.writable !== true && d.configurable !== true)) {
    return unavailable(`${name} not writable`);
  }
  const wrapper = make(d.value);
  Object.defineProperty(wrapper, PLACEMENT_MARKER, { value: slot });
  if (d.writable === true) target[name] = wrapper;
  else Object.defineProperty(target, name, { value: wrapper, writable: false, enumerable: d.enumerable,
    configurable: true });
  if (target[name] !== wrapper) return unavailable(`${name} not replaced`);
  return { ok: true };
}

function priorPlacementSlot(targets) {
  for (const [target, name] of targets) {
    const fn = isObj(target) ? target[name] : null;
    const prior = typeof fn === "function" ? fn[PLACEMENT_MARKER] : null;
    if (isObj(prior)) return prior;
  }
  return null;
}

function installPlacementWraps(vendor, worldData, custody) {
  for (const name of [STATIONS_EXPORT, GATES_EXPORT]) {
    if (typeof worldData[name] !== "function") return unavailable(`${PLACEMENT_PATHS.worldData}.${name}`);
  }
  const slot = priorPlacementSlot([[custody, DEPLOY_EXPORT], [vendor.depot, LAUNCH_EXPORT]])
    || { placement: null, vendor: null, worldData, active: false, swaps: [], scoped: 0, refused: 0, full: 0,
      errors: 0 };
  const deploy = replaceMarked(custody, DEPLOY_EXPORT, slot, (o) => makeDeployWrapper(o, slot));
  if (!deploy.ok) return deploy;
  const launch = replaceMarked(vendor.depot, LAUNCH_EXPORT, slot, (o) => makeLaunchWrapper(o, slot));
  if (!launch.ok) return launch;
  return { ok: true, slot };
}

function createFuelDepotSpaceSeam(deps) {
  let vendor = null;
  let lookSlot = null;
  let placementSlot = null;

  function load() {
    let off = null;
    try {
      off = deps && typeof deps.disabledReason === "function" ? deps.disabledReason(CONSUMER) : null;
    } catch (err) {
      off = detailOf(err);
    }
    if (off) return unavailable(String(off).slice(0, MAX_DETAIL));
    if (vendor !== null) return { ok: true };
    const requireGame = deps && deps.requireGame;
    if (typeof requireGame !== "function") return unavailable("requireGame");
    const loaded = {};
    for (const key of Object.keys(PATHS)) {
      let r;
      try {
        r = requireGame(PATHS[key]);
      } catch (err) {
        return unavailable(`${PATHS[key]}: ${detailOf(err)}`.slice(0, MAX_DETAIL));
      }
      if (!r || r.ok !== true || !isObj(r.exports)) {
        return unavailable(`${PATHS[key]}: ${String((r && r.reason) || "not loaded")}`.slice(0, MAX_DETAIL));
      }
      loaded[key] = r.exports;
    }
    const check = checkSeamsFrom(loaded);
    if (!check.ok) return check;
    vendor = Object.freeze(loaded);
    return { ok: true };
  }

  const withVendor = (fn, permanentKey) => (...args) => {
    const l = load();
    if (l.ok) return fn(...args);
    return permanentKey ? { ...l, permanent: false } : l;
  };
  const withVendorAsync = (fn) => (...args) => {
    const l = load();
    if (l.ok) return fn(...args);
    return Promise.resolve({ ...l, permanent: false });
  };

  function bindLook(look) {
    try {
      if (look === null) {
        if (lookSlot !== null) lookSlot.look = null;
        return { ok: true, bound: false };
      }
      const normalized = normalizeLook(look);
      if (normalized === null) return refuse(REASONS.INVALID_INPUT, "look");
      const l = load();
      if (!l.ok) return l;
      if (lookSlot === null) {
        const installed = installLookWrap(vendor.depot);
        if (!installed.ok) return installed;
        lookSlot = installed.slot;
      }
      lookSlot.look = normalized;
      return { ok: true, bound: true };
    } catch (err) {
      return refuse(REASONS.SEAM_ERROR, detailOf(err));
    }
  }

  const lookStats = () => (lookSlot === null ? { installed: false, bound: false, applied: 0, skipped: 0 }
    : { installed: true, bound: lookSlot.look !== null, applied: lookSlot.applied, skipped: lookSlot.skipped });

  function loadPlacementModules() {
    const out = {};
    for (const key of Object.keys(PLACEMENT_PATHS)) {
      const r = deps.requireGame(PLACEMENT_PATHS[key]);
      if (!r || r.ok !== true || !isObj(r.exports)) {
        return unavailable(`${PLACEMENT_PATHS[key]}: ${String((r && r.reason) || "not loaded")}`.slice(0, MAX_DETAIL));
      }
      out[key] = r.exports;
    }
    return { ok: true, modules: out };
  }

  function bindPlacement(placement) {
    try {
      if (placement === null) {
        if (placementSlot !== null) placementSlot.placement = null;
        return { ok: true, bound: false };
      }
      const normalized = normalizePlacement(placement);
      if (normalized === null) return refuse(REASONS.INVALID_INPUT, "placement");
      const l = load();
      if (!l.ok) return l;
      if (placementSlot === null) {
        const m = loadPlacementModules();
        if (!m.ok) return m;
        const installed = installPlacementWraps(vendor, m.modules.worldData, m.modules.custody);
        if (!installed.ok) return installed;
        placementSlot = installed.slot;
      }
      placementSlot.vendor = vendor;
      placementSlot.placement = normalized;
      return { ok: true, bound: true };
    } catch (err) {
      return refuse(REASONS.SEAM_ERROR, detailOf(err));
    }
  }

  const placementStats = () => (placementSlot === null
    ? { installed: false, bound: false, scoped: 0, refused: 0, full: 0, errors: 0 }
    : { installed: true, bound: placementSlot.placement !== null, scoped: placementSlot.scoped,
      refused: placementSlot.refused, full: placementSlot.full, errors: placementSlot.errors });

  return Object.freeze({
    checkSeams: withVendor(() => checkSeamsFrom(vendor)),
    readDepot: withVendor((itemId) => readDepotFrom(vendor, itemId)),
    readDepotLines: withVendor((itemId, opts) => readDepotLinesFrom(vendor, itemId, opts)),
    listDepotsInSystem: withVendor((systemId, opts) => listDepotsInSystemFrom(vendor, systemId, opts)),
    listOwnedDepots: withVendor((characterId, opts) => listOwnedDepotsFrom(vendor, characterId, opts)),
    readPilotShip: withVendor((characterId) => readPilotShipFrom(vendor, characterId)),
    measureRange: withVendor((characterId, targetItemId) => measureRangeFrom(vendor, characterId, targetItemId)),
    readShipFuelRoom: withVendor((characterId, shipId, unitVolumeM3) => readShipFuelRoomFrom(vendor, characterId,
      shipId, unitVolumeM3)),
    moveUnits: withVendor((spec) => moveUnitsFrom(vendor, spec), true),
    consumeUnits: withVendor((spec) => consumeUnitsFrom(vendor, spec), true),
    grantUnits: withVendor((spec) => grantUnitsFrom(vendor, spec), true),
    readReceipt: withVendor((receiptKey) => readReceiptFrom(vendor, receiptKey)),
    retireReceipts: withVendor((receiptKeys) => retireReceiptsFrom(vendor, receiptKeys)),
    adjustWallet: withVendorAsync((spec) => adjustWalletFrom(vendor, spec)),
    syncItemForCharacter: withVendor((characterId, itemId, previousData) => syncItemForCharacterFrom(vendor,
      characterId, itemId, previousData)),
    bindLook,
    lookStats,
    bindPlacement,
    placementStats,
    refreshLoadedLook: withVendor((maxEntities) => {
      try {
        return refreshLoadedLookFrom(vendor, lookSlot === null ? null : lookSlot.look, maxEntities);
      } catch (err) {
        return refuse(REASONS.SEAM_ERROR, detailOf(err));
      }
    }),
  });
}

const SEAM_METHODS = Object.freeze(["checkSeams", "readDepot", "readDepotLines", "listDepotsInSystem", "listOwnedDepots",
  "readPilotShip", "measureRange",
  "readShipFuelRoom", "moveUnits", "consumeUnits", "grantUnits", "readReceipt", "retireReceipts", "adjustWallet",
  "syncItemForCharacter", "bindLook", "lookStats", "bindPlacement", "placementStats", "refreshLoadedLook"]);

module.exports = { PATHS, REQUIRED, REASONS, CONSUMER, KEY_PREFIX, MAX_KEY_LENGTH, SEAM_METHODS, FLAG_FUEL_BAY,
  FLAG_CARGO_HOLD, MARKET_TRANSACTION, LOOK_EXPORT, LOOK_MARKER, PLACEMENT_PATHS, PLACEMENT_MARKER,
  PLACEMENT_REFUSALS, LAUNCH_EXPORT, DEPLOY_EXPORT, DEPLOY_DISTANCE_METERS, deployPositionOf, placedRadiusOf,
  checkSeamsFrom, createFuelDepotSpaceSeam };
