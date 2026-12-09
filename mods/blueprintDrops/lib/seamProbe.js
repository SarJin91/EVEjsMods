"use strict";

const fs = require("node:fs");
const path = require("node:path");

const GROUPS = Object.freeze([
  Object.freeze({
    key: "drops",
    effect: "blueprint drops off - vanilla loot",
    requirements: Object.freeze([
      { file: "space/npc/npcLoot.js", exports: ["rollNpcLootEntries"] },
      { file: "space/npc/nativeNpcStore.js", exports: ["upsertNativeWreckItem", "getNativeWreckItem"] },
      {
        file: "space/npc/nativeNpcWreckService.js",
        exports: ["transferNativeWreckItemToCharacterLocation"],
        patterns: [
          /const \{\s*rollNpcLootEntries,\s*\} = require\(path\.join\(__dirname, "\.\/npcLoot"\)\)/,
          /rollNpcLootEntries\(lootTable, \{[\s\S]{0,200}npcTypeID: wreckRecord\.sourceTypeID/,
        ],
      },
      { file: "services/inventory/itemStore.js", exports: ["updateInventoryItem"] },
      { file: "services/industry/industryRuntimeState.js", exports: ["initializeBlueprintState"] },
      { file: "services/_shared/referenceData.js", exports: ["readStaticRows", "TABLE"] },
      { file: "gameStore/storeRoot.js", exports: ["resolveDataDir"] },
    ]),
  }),
  Object.freeze({
    key: "npcSource",
    effect: "resonators and faction loot off",
    requirements: Object.freeze([
      { file: "space/npc/npcData.js", exports: ["getNpcProfile"] },
      {
        file: "space/npc/nativeNpcWreckService.js",
        patterns: [
          /rollNpcLootEntries\(lootTable, \{[\s\S]{0,600}profileID: nativeEntityRecord && nativeEntityRecord\.profileID/,
          /rollNpcLootEntries\(lootTable, \{[\s\S]{0,700}factionName: nativeEntityRecord && nativeEntityRecord\.factionName/,
        ],
      },
    ]),
  }),
  Object.freeze({
    key: "nativeCopies",
    effect: "faction loot epic copies off",
    requirements: Object.freeze([
      { file: "services/inventory/blueprintRewardState.js", exports: ["buildBlueprintCopyState"] },
      {
        file: "space/npc/nativeNpcWreckService.js",
        patterns: [
          /const copyCount = lootEntry\.singleton === 2 \? lootEntry\.quantity : 1;/,
          /blueprintState: lootEntry\.blueprintStates && lootEntry\.blueprintStates\[index\] \|\| lootEntry\.blueprintState,/,
        ],
      },
    ]),
  }),
  Object.freeze({
    key: "salvage",
    effect: "salvage copy fix off - vanilla salvage",
    requirements: Object.freeze([
      { file: "services/inventory/salvageItemCustody.js", exports: ["transferNativeWreckLootToContainer"] },
      { file: "space/modules/salvagerRuntime.js", patterns: [/transferNativeWreckLootToContainer,\s*\} = require\(/] },
      {
        file: "services/inventory/blueprintRewardState.js",
        exports: ["resolveBlueprintLootCopyState", "ensureGrantedBlueprintCopyState"],
      },
      { file: "services/industry/industryRuntimeState.js", exports: ["removeBlueprintState"] },
      { file: "space/npc/nativeNpcStore.js", exports: ["listNativeWreckItemsForWreck", "removeNativeWreckItem"] },
      { file: "services/inventory/itemStore.js", exports: ["grantItemsToOwnerLocation", "ITEM_FLAGS"] },
      { file: "services/inventory/itemTypeRegistry.js", exports: ["resolveItemByTypeID"] },
    ]),
  }),
]);

function exportBlock(source) {
  const start = source.indexOf("module.exports = {");
  if (start < 0) return null;
  const end = source.indexOf("\n};", start);
  return source.slice(start, end < 0 ? source.length : end);
}

function exportsName(block, name) {
  return new RegExp(`(^|[\\s,{])${name}\\s*([,:\\n]|$)`).test(block);
}

function defaultReader(srcRoot) {
  return (rel) => fs.readFileSync(path.join(srcRoot, ...rel.split("/")), "utf8").replace(/\r\n/g, "\n");
}

function inspectGroup(group, readSource) {
  const problems = [];
  for (const req of group.requirements) {
    let source;
    try {
      source = readSource(req.file);
    } catch (error) {
      problems.push(`${req.file} unreadable (${error.code || error.message})`);
      continue;
    }
    const block = req.exports && req.exports.length ? exportBlock(source) : "";
    for (const name of req.exports || []) {
      if (block === null || !exportsName(block, name)) problems.push(`${req.file} export ${name} missing`);
    }
    for (const pattern of req.patterns || []) {
      if (!pattern.test(source)) problems.push(`${req.file} anchor ${pattern.source.slice(0, 60)} missing`);
    }
  }
  return { key: group.key, effect: group.effect, ok: problems.length === 0, problems };
}

function inspect({ srcRoot, readSource, groups = GROUPS } = {}) {
  const reader = readSource || defaultReader(srcRoot);
  const cache = new Map();
  const cached = (rel) => {
    if (!cache.has(rel)) {
      try {
        cache.set(rel, { source: reader(rel) });
      } catch (error) {
        cache.set(rel, { error });
      }
    }
    const hit = cache.get(rel);
    if (hit.error) throw hit.error;
    return hit.source;
  };
  const reports = groups.map((group) => inspectGroup(group, cached));
  const byKey = Object.fromEntries(reports.map((r) => [r.key, r]));
  return { ok: reports.every((r) => r.ok), reports, byKey };
}

module.exports = { GROUPS, inspect, exportBlock, exportsName };
