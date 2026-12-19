"use strict";

const SHIP_CATEGORY_ID = 6;
const CAPSULE_GROUP_ID = 29;
const HANGAR_FLAG_ID = 4;
const DELIVERIES_FLAG_ID = 173;
const HANGAR_FLAGS = Object.freeze([HANGAR_FLAG_ID, DELIVERIES_FLAG_ID]);
const ASSET_SAFETY_WRAP_TYPE_ID = 60;
const DEFAULT_CONTAINER_DEPTH = 4;

function idOf(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function depthOf(depth) {
  const numeric = Number(depth);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : DEFAULT_CONTAINER_DEPTH;
}

function isHangarFlag(flagID) {
  return HANGAR_FLAGS.includes(Number(flagID));
}

function isSingleton(item) {
  return Number(item.singleton) > 0;
}

function isShip(item) {
  return Number(item.categoryID) === SHIP_CATEGORY_ID;
}

function isCapsule(item) {
  return Number(item.groupID) === CAPSULE_GROUP_ID;
}

function isAssembledShip(item) {
  return isShip(item) && isSingleton(item);
}

function stackOf(item) {
  if (isSingleton(item)) return 1;
  const stack = Number(item.stacksize ?? item.quantity);
  return Number.isFinite(stack) && stack > 0 ? stack : 0;
}

function quantityOf(item, quantity) {
  const stack = stackOf(item);
  const part = Number(quantity);
  if (isSingleton(item) || quantity === null || quantity === undefined || !Number.isFinite(part) || part <= 0) {
    return stack;
  }
  return Math.min(part, stack);
}

function unitVolumeOf(itemStore, item) {
  const volume = Number(itemStore.getInventoryItemUnitVolume(item));
  return Number.isFinite(volume) && volume > 0 ? volume : 0;
}

function contentsVolume(itemStore, ownerID, containerID, depthLeft) {
  let volume = 0;
  for (const item of itemStore.listOwnedItems(ownerID, { locationID: containerID })) {
    if (!item) continue;
    volume += unitVolumeOf(itemStore, item) * stackOf(item);
    if (depthLeft > 1 && itemStore.isCargoContainerInventoryItem(item)) {
      volume += contentsVolume(itemStore, ownerID, item.itemID, depthLeft - 1);
    }
  }
  return volume;
}

function placeOf(itemStore, item, depth) {
  let current = item;
  for (let step = 0; step < depthOf(depth); step += 1) {
    const parent = itemStore.findItemById(current.locationID);
    if (!parent || !itemStore.isCargoContainerInventoryItem(parent)) break;
    current = parent;
  }
  return { locationID: idOf(current.locationID), flagID: Number(current.flagID) };
}

function isInHangar(itemStore, item, structureID, depth) {
  const place = placeOf(itemStore, item, depth);
  return place.locationID === structureID && isHangarFlag(place.flagID);
}

function usageOf(itemStore, ownerID, structureID, options = {}) {
  const owner = idOf(ownerID);
  const structure = idOf(structureID);
  const usage = { ships: 0, volume: 0 };
  if (!owner || !structure) return usage;
  const depth = depthOf(options.depth);
  for (const item of itemStore.listOwnedItems(owner, { locationID: structure })) {
    if (!item || !isHangarFlag(item.flagID)) continue;
    if (isAssembledShip(item)) {
      if (!isCapsule(item)) usage.ships += 1;
      continue;
    }
    if (Number(item.typeID) === ASSET_SAFETY_WRAP_TYPE_ID) continue;
    usage.volume += unitVolumeOf(itemStore, item) * stackOf(item);
    if (itemStore.isCargoContainerInventoryItem(item)) {
      usage.volume += contentsVolume(itemStore, owner, item.itemID, depth);
    }
  }
  return usage;
}

function incomingOf(itemStore, entries, structureID, options = {}) {
  const structure = idOf(structureID);
  const owner = idOf(options.ownerID);
  const depth = depthOf(options.depth);
  const incoming = { ships: 0, volume: 0 };
  for (const entry of Array.isArray(entries) ? entries : []) {
    const item = entry && entry.item;
    if (!item || Number(item.typeID) === ASSET_SAFETY_WRAP_TYPE_ID) continue;
    if ((!owner || idOf(item.ownerID) === owner) && isInHangar(itemStore, item, structure, depth)) continue;
    if (isAssembledShip(item)) {
      if (!isCapsule(item)) incoming.ships += 1;
      continue;
    }
    incoming.volume += unitVolumeOf(itemStore, item) * quantityOf(item, entry.quantity);
    if (itemStore.isCargoContainerInventoryItem(item)) {
      incoming.volume += contentsVolume(itemStore, idOf(item.ownerID), item.itemID, depth);
    }
  }
  return incoming;
}

function assemblyOf(itemStore, shipIDs, ownerID, structureID) {
  const owner = idOf(ownerID);
  const structure = idOf(structureID);
  let ships = 0;
  for (const shipID of new Set((Array.isArray(shipIDs) ? shipIDs : []).map(idOf))) {
    const item = shipID ? itemStore.findItemById(shipID) : null;
    if (!item || !isShip(item) || isSingleton(item) || isCapsule(item)) continue;
    if (idOf(item.ownerID) !== owner || idOf(item.locationID) !== structure) continue;
    if (Number(item.flagID) !== HANGAR_FLAG_ID) continue;
    ships += 1;
  }
  return { ships, volume: 0 };
}

module.exports = { SHIP_CATEGORY_ID, CAPSULE_GROUP_ID, HANGAR_FLAG_ID, DELIVERIES_FLAG_ID, HANGAR_FLAGS,
  ASSET_SAFETY_WRAP_TYPE_ID, idOf, isHangarFlag, isCapsule, placeOf, usageOf, incomingOf, assemblyOf };
