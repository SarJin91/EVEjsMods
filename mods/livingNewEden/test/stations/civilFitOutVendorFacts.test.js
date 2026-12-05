"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { SERVICE_IDS } = require("../../lib/stations/civil/data/roles");
const structures = require("../../lib/adapter/structures");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const FILES = Object.freeze({
  state: path.join(SERVER_SRC, "services", "structure", "structureState.js"),
  constants: path.join(SERVER_SRC, "services", "structure", "structureConstants.js"),
  rigs: path.join(SERVER_SRC, "services", "industry", "industryFacilityModifiers.js"),
  items: path.join(SERVER_SRC, "services", "inventory", "itemStore.js"),
});
const RECORD_LINE = 916;
const RIG_FLAGS_LINE = 22;
const GRANT_LINE = 6609;

const textOf = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

function bodyOf(source, name) {
  const start = source.search(new RegExp(`\\nfunction ${name}\\(`));
  assert.ok(start >= 0, `function ${name} not found`);
  const next = source.slice(start + 1).search(/\n(async )?function /);
  return source.slice(start, next < 0 ? source.length : start + 1 + next);
}

module.exports = ({ test, skip }) => {
  const name = "civil-fit-out-vendor-facts the record keeps serviceStates, the tick syncs services only with a due "
    + "online module, rig slots 92-99, the idempotent grant takes a receipt and onlyIfMissing";
  const missing = Object.values(FILES).filter((file) => !fs.existsSync(file));
  if (missing.length > 0) {
    skip(name, `vendor file not found: ${missing.map((file) => path.basename(file)).join(", ")}`);
    return;
  }
  test(name, () => {
    const state = textOf(FILES.state);
    const lines = state.split("\n");
    assert.strictEqual(lines[RECORD_LINE - 1].trim(),
      "serviceStates: normalizeServiceStates(entry.serviceStates, typeID, typeRecord.structureFamily),",
      `structureState.js:${RECORD_LINE}`);
    assert.ok(bodyOf(state, "normalizeStructureRecord").includes(lines[RECORD_LINE - 1]));
    const normalize = bodyOf(state, "normalizeServiceStates");
    assert.ok(normalize.includes("const next = buildDefaultServiceStates(typeID, family);"));
    assert.ok(normalize.includes("=== STRUCTURE_SERVICE_STATE.ONLINE\n        ? STRUCTURE_SERVICE_STATE.ONLINE\n"
      + "        : STRUCTURE_SERVICE_STATE.OFFLINE;"));
    const tick = bodyOf(state, "tickStructures");
    assert.ok(tick.includes("structureServiceModules.listOnlineStructureServiceModules(current.structureID)"));
    assert.ok(tick.includes("return nextCycleAt <= 0 || nowMs >= nextCycleAt;"));
    assert.ok(tick.includes("if (hasDueServiceFuelCycle && typeof "
      + "structureServiceModules.syncStructureServiceModuleState === \"function\") {"));
    assert.strictEqual(tick.split("syncStructureServiceModuleState(").length - 1, 1, "one sync call in the tick");

    const constants = textOf(FILES.constants);
    assert.match(constants, /\nconst STRUCTURE_SERVICE_STATE = Object\.freeze\(\{\n {2}ONLINE: 1,\n {2}OFFLINE: 2,\n/);
    for (const [key, id] of Object.entries(SERVICE_IDS)) {
      assert.match(constants, new RegExp(`\\n {2}${key}: ${id},\\n`), key);
    }

    const rigLines = textOf(FILES.rigs).split("\n");
    assert.strictEqual(rigLines[RIG_FLAGS_LINE - 1].trim(),
      "const RIG_SLOT_FLAGS = Object.freeze([92, 93, 94, 95, 96, 97, 98, 99]);",
      `industryFacilityModifiers.js:${RIG_FLAGS_LINE}`);
    assert.strictEqual(structures.RIG_FLAG_BASE, 92);

    const items = textOf(FILES.items);
    assert.strictEqual(items.split("\n")[GRANT_LINE - 1], "function grantItemToOwnerLocationIdempotent(",
      `itemStore.js:${GRANT_LINE}`);
    const grant = bodyOf(items, "grantItemToOwnerLocationIdempotent");
    assert.ok(grant.includes("const receiptKey = normalizeIdempotentGrantReceiptKey(options.receiptKey);"));
    assert.ok(grant.includes("duplicate: true,"));
    assert.ok(grant.includes("&& Boolean(existingReceipt.onlyIfMissing) === Boolean(options.onlyIfMissing)"));
    assert.ok(grant.includes("Number(item.flagID) === numericFlagID && Number(item.typeID) === numericTypeID"));
    assert.match(items, /\n {2}grantItemToOwnerLocationIdempotent,\n/);
    assert.ok(grant.includes("errorMsg: \"IDEMPOTENCY_RECEIPT_MISMATCH\","));
    assert.ok(grant.includes("receipt.resultData = { itemIDs: matching.map((item) => item.itemID), "
      + "skippedExisting: true };"));

    const remove = bodyOf(state, "removeStructure");
    const evacuate = remove.indexOf("structureDockedRecoveryState.evacuateDockedCharactersFromStructure(");
    const listed = remove.indexOf("let remainingTopLevelItems = listTopLevelItemsInStructure(targetID);");
    assert.ok(evacuate > 0 && listed > evacuate, "evacuation runs before the item listing");
    assert.ok(remove.includes("if (remainingTopLevelItems.length > 0 && options.discardContents === true) {"));
    assert.ok(remove.includes("errorMsg: \"STRUCTURE_NOT_EMPTY\","));
    assert.ok(bodyOf(state, "listTopLevelItemsInStructure")
      .includes(".filter((entry) => entry && toPositiveInt(entry.locationID, 0) === targetID)"));

    const attach = bodyOf(items, "attachIdempotentGrantReceiptForEntries");
    assert.ok(attach.includes("receipt.resultData = {") && attach.includes("      itemIDs,\n"));
    assert.ok(bodyOf(items, "readReceiptItemIDs")
      .includes("const stored = receipt && receipt.resultData && receipt.resultData.itemIDs;"));
    const receipt = bodyOf(items, "getIdempotentGrantReceipt");
    assert.ok(receipt.includes("if (receipt && options.requireDurable !== false && !pending) {"));
    assert.ok(receipt.includes("found: Boolean(receipt),"));
    assert.ok(bodyOf(items, "removeInventoryItem").includes("errorMsg: \"ITEM_NOT_FOUND\","));
    assert.ok(bodyOf(items, "listContainerItems").includes("entry.locationID === numericLocationId &&"));
    for (const fn of ["removeInventoryItem", "listContainerItems", "getIdempotentGrantReceipt",
      "retireIdempotentGrantReceipts"]) {
      assert.match(items, new RegExp(`\\n {2}${fn},\\n`), fn);
    }
  });
};
