"use strict";

const path = require("path");
const { fingerprintFunctions } = require("./blueprintOwnerRead");

const API_SYMBOL = Symbol.for("evejs.hotPathPerf.receiptOnlyWrite");
const API_TEXT = "globalThis[Symbol.for(\"evejs.hotPathPerf.receiptOnlyWrite\")]";
const TARGET = "/services/inventory/itemStore.js";
const PROJECTION_FILE = "simulationInventoryProjection.js";

const FINGERPRINTS = Object.freeze({
  itemStore: Object.freeze({
    buildKnownChangedItemPaths: "acbbfca424c110ede1cdf74a181b25a60dca29ab",
    writeItems: "89b08a6d9dac62da6ea212ddd4e4f756e6e15de9",
    publishSimulationInventoryMutation: "03d392f497784e8a69c981069c59265d198195fd",
    createItemRowMutationPlan: "dddacb24a174e1a1fc3a070ce5246dcfb66bdc39",
    completeSiteHazardDeathIdempotent: "a20505305c77fb0d5d5a20615ba58df1fb1eb4b5",
    ensureItemIndexes: "a7cd97f6f7bc9e6f6f3963e0bf1d9848aaea15e0",
    deleteIdempotentGrantReceipts: "0eba880ed3ba5feb91a9bd80cedd302708dcd939",
    grantItemToOwnerLocationIdempotent: "e510a7f25e1bb71ddfaca34d3668599149c04c59",
  }),
  projection: Object.freeze({
    replaceProjection: "2ee3962cad19d4b6239890cc5f692dd2c9bf3574",
    publishItemMutation: "000c4b5b3853aadade1c78ee9c217f5dbcfe4935",
    ensureInitialized: "bbfc471018ce6a7ca54ad73a76eb3b69897fbcc1",
  }),
});

const WRITE_HEAD = "function writeItems(";
const INDEX_LINE = "    if (indexDelta && itemIndexesCache && !itemIndexesDirty) {";
const PROJECTION_LINE = "    publishSimulationInventoryMutation(data, indexDelta);";

function isTargetFile(filename) {
  return String(filename || "").replace(/\\/g, "/").endsWith(`/server/src${TARGET}`);
}

function changedFunctions(key, text) {
  const expected = FINGERPRINTS[key];
  const got = fingerprintFunctions(text, Object.keys(expected));
  return Object.keys(expected).filter((name) => got.get(name) !== expected[name]);
}

function replaceOnce(text, from, to) {
  const at = text.indexOf(from);
  if (at < 0 || text.indexOf(from, at + from.length) >= 0) return null;
  return text.slice(0, at) + to + text.slice(at + from.length);
}

function transformItemStore(text) {
  const start = text.indexOf(WRITE_HEAD);
  const end = /\r?\n\}(\r?\n|$)/g;
  end.lastIndex = Math.max(start, 0);
  const hit = start < 0 ? null : end.exec(text);
  if (!hit) return null;
  const indexed = replaceOnce(text.slice(start, hit.index), INDEX_LINE,
    `    const hotPathPerfReceiptOnly = !indexDelta && ` +
    `${API_TEXT}?.receiptOnly(localizedPaths, IDEMPOTENT_GRANT_RECEIPTS_KEY) === true; ` +
    `if (hotPathPerfReceiptOnly && itemIndexesCache && !itemIndexesDirty) { ${API_TEXT}.noteKept(); } ` +
    `else ${INDEX_LINE.trim()}`);
  const body = indexed === null ? null : replaceOnce(indexed, PROJECTION_LINE,
    "    publishSimulationInventoryMutation(data, hotPathPerfReceiptOnly ? {} : indexDelta);");
  return body === null ? null : text.slice(0, start) + body + text.slice(hit.index);
}

function createReceiptOnlyWrite(o) {
  const log = o.log;
  const readSource = o.readSource;
  let transformed = false;
  let disabledReason = null;
  let win = { writes: 0, kept: 0 };

  function disable(reason, detail) {
    if (disabledReason) return;
    disabledReason = reason;
    log(`WARN receiptOnlyWrite disabled: ${reason} (${detail})`);
  }

  function transform(filename, content) {
    if (disabledReason || typeof content !== "string" || !isTargetFile(filename)) return content;
    try {
      const projection = changedFunctions("projection", readSource(path.join(path.dirname(filename), PROJECTION_FILE)));
      const changed = changedFunctions("itemStore", content);
      const next = projection.length + changed.length > 0 ? null : transformItemStore(content);
      if (next === null) {
        disable("drift", [...changed, ...projection].join(",") || "seam");
        return content;
      }
      transformed = true;
      return next;
    } catch (error) {
      disable("error", error && error.message || String(error));
      return content;
    }
  }

  // knownChangedPaths is what the vendor persists, so paths inside the receipt ledger alone mean that no item row changed.
  function receiptOnly(paths, ledgerKey) {
    if (disabledReason || !Array.isArray(paths) || paths.length === 0) return false;
    const prefix = `/${ledgerKey}/`;
    for (const changed of paths) {
      if (!changed.startsWith(prefix)) return false;
    }
    win.writes += 1;
    return true;
  }

  function stateText() {
    if (disabledReason) return `disabled:${disabledReason}`;
    return transformed ? "on" : "waiting";
  }

  return {
    disable, transform, receiptOnly, stateText,
    noteKept() { win.kept += 1; },
    drainStatsLines() {
      const s = win;
      win = { writes: 0, kept: 0 };
      if (s.writes === 0) return [];
      return [`stats receiptOnlyWrite state=${stateText()} writes=${s.writes} indexKept=${s.kept}`];
    },
  };
}

module.exports = {
  API_SYMBOL, FINGERPRINTS, TARGET, changedFunctions, createReceiptOnlyWrite, isTargetFile, transformItemStore,
};
