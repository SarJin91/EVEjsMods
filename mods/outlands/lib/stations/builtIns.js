"use strict";

const { WRAPPED } = require("../adapter/methodWrap");
const { idOf } = require("../hangar/usage");

const REGISTRY_KEY = "outlandsBuiltIns";
const REFUSAL_NOTICE = "Built-in services cannot be removed.";
const RULE_NAME = "builtInFitting";

const MODULES = Object.freeze({
  state: "services/structure/structureState",
  items: "services/inventory/itemStore",
  loot: "services/structure/structureDestructionLootState",
  assetSafety: "services/structure/structureAssetSafetyState",
  broker: "services/inventory/invBrokerService",
});

const FUNCTIONS = Object.freeze({
  state: ["getStructureByID", "updateStructureRecord"],
  items: ["findItemById", "removeInventoryItem"],
  loot: ["handleStructureDestroyedLoot"],
  assetSafety: ["handleStructureUnanchored"],
});

const EXPORT_WRAPS = Object.freeze([
  Object.freeze({ module: "loot", name: "handleStructureDestroyedLoot", stage: "loot" }),
  Object.freeze({ module: "assetSafety", name: "handleStructureUnanchored", stage: "unanchor" }),
]);

function textOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function builtInsOf(structure) {
  const flags = structure && typeof structure === "object" ? structure.devFlags : null;
  const raw = flags && typeof flags === "object" ? flags[REGISTRY_KEY] : null;
  const registry = {};
  if (!raw || typeof raw !== "object") return registry;
  for (const [typeID, itemID] of Object.entries(raw)) {
    const id = idOf(itemID);
    if (idOf(typeID) > 0 && id > 0) registry[String(idOf(typeID))] = id;
  }
  return registry;
}

function isBuiltIn(structure, itemID) {
  const id = idOf(itemID);
  return id > 0 && Object.values(builtInsOf(structure)).includes(id);
}

function writeRegistry(structureID, deps, nextOf) {
  let refusal = null;
  const result = deps.updateStructureRecord(structureID, (record) => {
    const devFlags = record && record.devFlags && typeof record.devFlags === "object" ? { ...record.devFlags } : {};
    const next = nextOf(builtInsOf(record));
    if (next && next.refuse) {
      refusal = next.refuse;
      return record;
    }
    if (Object.keys(next).length > 0) devFlags[REGISTRY_KEY] = next;
    else delete devFlags[REGISTRY_KEY];
    return { ...record, devFlags };
  });
  if (refusal) return { ok: false, reason: refusal };
  return result && result.success === true ? { ok: true }
    : { ok: false, reason: (result && result.errorMsg) || "UPDATE_FAILED" };
}

function recordBuiltIn(structureID, typeID, itemID, deps) {
  const id = idOf(structureID);
  const type = idOf(typeID);
  const item = idOf(itemID);
  if (!id || !type || !item) return { ok: false, reason: "BAD_ARGUMENT" };
  return writeRegistry(id, deps, (registry) => {
    const current = registry[String(type)];
    if (current === item) return registry;
    if (current) return { refuse: "ENTRY_EXISTS" };
    return { ...registry, [String(type)]: item };
  });
}

function forgetBuiltIns(structureID, entries, deps) {
  const id = idOf(structureID);
  if (!id) return { ok: false, reason: "BAD_ARGUMENT" };
  return writeRegistry(id, deps, (registry) => {
    const next = { ...registry };
    for (const [typeID, itemID] of Object.entries(entries || {})) {
      if (next[String(idOf(typeID))] === idOf(itemID)) delete next[String(idOf(typeID))];
    }
    return next;
  });
}

function purgeBuiltIns(structureID, deps) {
  const id = idOf(structureID);
  const structure = id ? deps.getStructureByID(id, { refresh: false }) : null;
  if (!structure) return { ok: false, removed: 0, reason: "STRUCTURE_NOT_FOUND" };
  const itemIDs = Object.values(builtInsOf(structure));
  if (itemIDs.length === 0) return { ok: true, removed: 0 };
  let removed = 0;
  const failed = [];
  for (const itemID of itemIDs) {
    const item = deps.findItemById(itemID);
    if (!item || idOf(item.locationID) !== id) continue;
    const result = deps.removeInventoryItem(itemID, { removeContents: true });
    if (result && result.success === true) removed += 1;
    else failed.push(`${itemID}: ${(result && result.errorMsg) || "REMOVE_FAILED"}`);
  }
  const cleared = writeRegistry(id, deps, () => ({}));
  if (failed.length > 0) return { ok: false, removed, reason: `REMOVE_FAILED ${failed.join(", ")}` };
  if (!cleared.ok) return { ok: false, removed, reason: cleared.reason };
  return { ok: true, removed };
}

function loadModules(requireGame) {
  const loaded = {};
  for (const [key, relPath] of Object.entries(MODULES)) {
    const result = typeof requireGame === "function" ? requireGame(relPath) : { ok: false, reason: "no_loader" };
    if (!result || result.ok !== true || result.exports === null || result.exports === undefined) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${relPath}: ${(result && result.reason) || "not_loaded"}` };
    }
    loaded[key] = result.exports;
  }
  for (const [key, names] of Object.entries(FUNCTIONS)) {
    for (const name of names) {
      if (typeof loaded[key][name] !== "function") return { ok: false, reason: "SEAM_UNAVAILABLE", detail: name };
    }
  }
  return { ok: true, modules: loaded };
}

function wrapExport(exportsObject, name, makeWrapper) {
  const original = exportsObject[name];
  if (original[WRAPPED] === true) return { ok: false, reason: "already_wrapped" };
  const wrapper = makeWrapper(original);
  wrapper[WRAPPED] = true;
  try {
    exportsObject[name] = wrapper;
  } catch (_err) {
    return { ok: false, reason: "assign_failed" };
  }
  if (exportsObject[name] !== wrapper) return { ok: false, reason: "assign_failed" };
  return { ok: true, restore() {
    if (exportsObject[name] === wrapper) exportsObject[name] = original;
  } };
}

function installBuiltInProtection({ requireGame, rpcGuards, logger }) {
  const loaded = loadModules(requireGame);
  if (!loaded.ok) return loaded;
  if (!rpcGuards || typeof rpcGuards.addRule !== "function") return { ok: false, reason: "NO_RPC_GUARDS" };
  const { state, items } = loaded.modules;
  const getStructureByID = (structureID) => state.getStructureByID(structureID, { refresh: false });

  function say(level, line) {
    try {
      logger[level](line);
    } catch (_ignored) {
    }
  }

  function purgeBefore(stage, structure) {
    const structureID = idOf(structure && structure.structureID);
    if (!structureID || Object.keys(builtInsOf(structure)).length === 0) return;
    try {
      const result = purgeBuiltIns(structureID, {
        getStructureByID: (id) => (idOf(id) === structureID ? structure : getStructureByID(id)),
        findItemById: (itemID) => items.findItemById(itemID),
        removeInventoryItem: (itemID, options) => items.removeInventoryItem(itemID, options),
        updateStructureRecord: (id, updater) => state.updateStructureRecord(id, updater),
      });
      if (result.ok) say("log", `outlands built-ins: removed ${result.removed} from ${structureID} before ${stage}`);
      else say("logError", `outlands built-ins: purge failed for ${structureID} before ${stage} - ${result.reason}`);
    } catch (err) {
      say("logError", `outlands built-ins: purge failed for ${structureID} before ${stage} - ${textOf(err)}`);
    }
  }

  function builtInAt(locationID, itemID) {
    const structure = getStructureByID(idOf(locationID));
    return Boolean(structure) && isBuiltIn(structure, itemID);
  }

  function refusal(matched) {
    return matched ? { refuse: true, message: REFUSAL_NOTICE } : null;
  }

  const rules = [
    { method: "_moveSourceItemToDestination", check: ({ args }) => {
      const item = args[1] && args[1].item;
      return refusal(Boolean(item) && builtInAt(item.locationID, item.itemID));
    } },
    { method: "Handle_StripFitting", check: ({ self, args }) => {
      const session = args[1];
      const host = self._getShipInventoryRecord(session, self._getBoundContext(session));
      const structure = host ? getStructureByID(idOf(host.itemID)) : null;
      if (!structure || Object.keys(builtInsOf(structure)).length === 0) return null;
      const fitted = self._listFittedItemsForFitHost(session, host) || [];
      return refusal(fitted.some((item) => item && isBuiltIn(structure, item.itemID)));
    } },
  ];

  const restores = [];
  function rollback() {
    while (restores.length > 0) restores.pop()();
  }
  for (const rule of rules) {
    const added = rpcGuards.addRule({ modulePath: MODULES.broker, method: rule.method },
      { name: RULE_NAME, check: rule.check });
    if (!added.ok) {
      rollback();
      return { ok: false, reason: added.reason, detail: added.detail };
    }
    restores.push(added.remove);
  }
  for (const target of EXPORT_WRAPS) {
    const wrapped = wrapExport(loaded.modules[target.module], target.name, (original) => function outlandsBuiltIns(structure) {
      purgeBefore(target.stage, structure);
      return original.apply(this, arguments);
    });
    if (!wrapped.ok) {
      rollback();
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${target.name}: ${wrapped.reason}` };
    }
    restores.push(wrapped.restore);
  }
  return { ok: true, restore: rollback };
}

module.exports = { REGISTRY_KEY, REFUSAL_NOTICE, MODULES, builtInsOf, isBuiltIn, recordBuiltIn, forgetBuiltIns,
  purgeBuiltIns, installBuiltInProtection };
