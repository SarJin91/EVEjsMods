"use strict";

const ITEM_STORE_MODULE = "services/inventory/itemStore";
const CUSTODY_MODULE = "services/inventory/itemCustody";
const CHARACTER_STATE_MODULE = "services/character/characterState";
const DESTROY_REASON = "INDUSTRY_MATERIAL_COMMIT";
const HANGAR_FLAG = 4;
const RECEIPTS_UNAVAILABLE = "RECEIPTS_UNAVAILABLE";

function messageOf(err) {
  return String((err && err.message) || err);
}

function int(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) ? numeric : 0;
}

function itemOf(raw) {
  if (!raw || typeof raw !== "object") return null;
  const singleton = int(raw.singleton) > 0;
  const units = singleton ? 1 : int(raw.stacksize !== undefined && raw.stacksize !== null ? raw.stacksize : raw.quantity);
  return {
    itemId: int(raw.itemID),
    typeId: int(raw.typeID),
    ownerId: int(raw.ownerID),
    locationId: int(raw.locationID),
    flagId: int(raw.flagID),
    quantity: Math.max(0, units),
    singleton,
    categoryId: int(raw.categoryID),
    name: typeof raw.itemName === "string" ? raw.itemName : "",
  };
}

function createItemAccess(deps) {
  const loadStore = typeof deps.loadStore === "function" ? deps.loadStore : () => null;
  const loadCustody = typeof deps.loadCustody === "function" ? deps.loadCustody : () => null;
  const loadCharacterState = typeof deps.loadCharacterState === "function" ? deps.loadCharacterState : () => null;

  function itemStore() {
    const loaded = loadStore();
    if (!loaded || typeof loaded.findItemById !== "function" || typeof loaded.listContainerItems !== "function") {
      throw new Error("itemStore unavailable");
    }
    return loaded;
  }

  function custody() {
    const loaded = loadCustody();
    if (!loaded || typeof loaded.transfer !== "function" || typeof loaded.getCommittedReceipt !== "function"
      || !loaded.custodyRef || typeof loaded.custodyRef.ownerLocation !== "function"
      || typeof loaded.custodyRef.void !== "function" || !loaded.CUSTODY_REASON
      || typeof loaded.CUSTODY_REASON[DESTROY_REASON] !== "string") {
      throw new Error("itemCustody unavailable");
    }
    return loaded;
  }

  function hangarFlag() {
    const flags = itemStore().ITEM_FLAGS;
    const flag = flags && int(flags.HANGAR);
    return flag > 0 ? flag : HANGAR_FLAG;
  }

  function check() {
    try {
      itemStore();
      custody();
      return { ok: true, hangarFlag: hangarFlag() };
    } catch (err) {
      return { ok: false, reason: "ANALYSIS_SEAMS_MISSING", detail: messageOf(err) };
    }
  }

  function findHangarItem(itemId) {
    try {
      return { ok: true, item: itemOf(itemStore().findItemById(itemId)) };
    } catch (err) {
      return { ok: false, reason: "ITEM_READ_FAILED", detail: messageOf(err) };
    }
  }

  function hasContents(itemId) {
    try {
      const inside = itemStore().listContainerItems(null, itemId, null);
      return { ok: true, value: Array.isArray(inside) && inside.length > 0 };
    } catch (err) {
      return { ok: false, reason: "ITEM_READ_FAILED", detail: messageOf(err) };
    }
  }

  function listHangar(ownerId, stationId, limit) {
    try {
      const raw = itemStore().listContainerItems(ownerId, stationId, hangarFlag());
      const items = (Array.isArray(raw) ? raw : []).map(itemOf).filter((item) => item && item.itemId > 0);
      return { ok: true, items: items.slice(0, limit), hasMore: items.length > limit };
    } catch (err) {
      return { ok: false, reason: "ITEM_READ_FAILED", detail: messageOf(err) };
    }
  }

  function destroyToVoid(command) {
    const c = command || {};
    let api;
    try {
      api = custody();
    } catch (err) {
      return { ok: false, reason: "CUSTODY_UNAVAILABLE", ambiguous: false, detail: messageOf(err) };
    }
    let result;
    try {
      result = api.transfer({
        items: { itemID: c.itemId, quantity: c.quantity },
        from: api.custodyRef.ownerLocation(c.owner, c.station, hangarFlag()),
        to: api.custodyRef.void(),
        reason: api.CUSTODY_REASON[DESTROY_REASON],
        actor: c.owner,
        idempotencyKey: c.idempotencyKey,
      });
    } catch (err) {
      return { ok: false, reason: "TRANSFER_THREW", ambiguous: true, detail: messageOf(err) };
    }
    if (result && result.success === true) {
      return { ok: true, duplicate: result.duplicate === true, changes: custodyChanges(result) };
    }
    return { ok: false, reason: String((result && result.errorMsg) || "TRANSFER_FAILED"),
      ambiguous: Boolean(result && result.ambiguous === true) };
  }

  function custodyChanges(result) {
    const data = result && result.data;
    if (!data) return [];
    if (Array.isArray(data.changes) && data.changes.length > 0) return data.changes;
    return Array.isArray(data.committedChanges) ? data.committedChanges : [];
  }

  function clientItemOf(change) {
    if (change.item) return change.item;
    const previous = change.previousData || change.previousState;
    if (change.removed !== true || !previous) return null;
    const store = itemStore();
    return typeof store.buildRemovedItemNotificationState === "function"
      ? store.buildRemovedItemNotificationState(previous) : null;
  }

  function syncToSession(session, changes) {
    const list = Array.isArray(changes) ? changes : [];
    if (!session || list.length === 0) return { ok: true, sent: 0 };
    try {
      const state = loadCharacterState();
      if (!state || typeof state.syncInventoryItemForSession !== "function") {
        return { ok: false, reason: "SYNC_UNAVAILABLE", sent: 0 };
      }
      let sent = 0;
      for (const change of list) {
        if (!change) continue;
        const item = clientItemOf(change);
        if (!item) continue;
        state.syncInventoryItemForSession(session, item, change.previousData || change.previousState || {},
          { emitCfgLocation: false });
        sent += 1;
      }
      return { ok: true, sent };
    } catch (err) {
      return { ok: false, reason: "SYNC_FAILED", sent: 0, detail: messageOf(err) };
    }
  }

  function committedReceipt(idempotencyKey) {
    try {
      const result = custody().getCommittedReceipt(idempotencyKey);
      if (result && result.success === true) return { ok: true, committed: result.committed === true };
      return { ok: false, reason: String((result && result.errorMsg) || "RECEIPT_LOOKUP_FAILED"),
        ambiguous: Boolean(result && result.ambiguous === true) };
    } catch (err) {
      return { ok: false, reason: "RECEIPT_LOOKUP_THREW", ambiguous: true, detail: messageOf(err) };
    }
  }

  function receiptsCall(name, arg) {
    try {
      const api = loadCustody();
      if (!api || typeof api[name] !== "function") return { ok: false, reason: RECEIPTS_UNAVAILABLE, unavailable: true, removed: 0 };
      const result = api[name](arg);
      if (result && result.success === true) return { ok: true, removed: int(result.removed) };
      return { ok: false, reason: String((result && result.errorMsg) || "RECEIPT_CLEANUP_FAILED"), removed: 0 };
    } catch (err) {
      return { ok: false, reason: messageOf(err), removed: 0 };
    }
  }

  function retireReceipts(idempotencyKeys) {
    const keys = (Array.isArray(idempotencyKeys) ? idempotencyKeys : []).filter((k) => typeof k === "string" && k);
    if (keys.length === 0) return { ok: true, removed: 0 };
    return receiptsCall("retireCommittedReceipts", keys);
  }

  function pruneReceipts(isDeadKey) {
    return receiptsCall("pruneCommittedReceipts", (key) => isDeadKey(String(key)) === true);
  }

  return Object.freeze({ check, hangarFlag, findHangarItem, hasContents, listHangar, destroyToVoid, committedReceipt,
    syncToSession, retireReceipts, pruneReceipts });
}

function createItemAccessFromGame(adapter) {
  const pick = (relPath) => () => {
    const loaded = adapter.requireGame(relPath);
    return loaded && loaded.ok ? loaded.exports : null;
  };
  return createItemAccess({ loadStore: pick(ITEM_STORE_MODULE), loadCustody: pick(CUSTODY_MODULE),
    loadCharacterState: pick(CHARACTER_STATE_MODULE) });
}

module.exports = { ITEM_STORE_MODULE, CUSTODY_MODULE, CHARACTER_STATE_MODULE, DESTROY_REASON, HANGAR_FLAG,
  RECEIPTS_UNAVAILABLE, itemOf, createItemAccess, createItemAccessFromGame };
