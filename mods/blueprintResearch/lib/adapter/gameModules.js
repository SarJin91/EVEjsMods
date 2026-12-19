"use strict";

const PILLARS = Object.freeze({ CORE: "core", CLAIM: "claim", DISCOVERY: "discovery", MARKET: "market",
  NO_POINTS: "noPoints", CLIENT: "client", ANALYSIS: "analysis", USAGE: "usage" });

const exportFn = (name) => Object.freeze({ name, kind: "export" });
const property = (name) => Object.freeze({ name, kind: "property" });
const moduleClass = (name) => Object.freeze({ name, kind: "moduleClass" });
const protoFn = (cls, name) => Object.freeze({ name, cls, kind: "prototypeMethod" });

const GAME_MODULES = Object.freeze([
  Object.freeze({ path: "../bootstrap", pillar: PILLARS.CORE, symbols: Object.freeze([exportFn("bootWorld")]) }),
  Object.freeze({
    path: "services/exploration/wormholes/wormholeRuntimeState",
    pillar: PILLARS.CORE,
    optional: true,
    symbols: Object.freeze([exportFn("mutateState")]),
  }),
  Object.freeze({
    path: "services/industry/industryStaticData",
    pillar: PILLARS.CORE,
    symbols: Object.freeze([exportFn("getBlueprintDefinitionByProductTypeID"),
      exportFn("getBlueprintDefinitionByTypeID"), exportFn("listBlueprintDefinitions")]),
  }),
  Object.freeze({
    path: "services/inventory/itemTypeRegistry",
    pillar: PILLARS.CORE,
    symbols: Object.freeze([exportFn("resolveItemByTypeID")]),
  }),
  Object.freeze({
    path: "services/inventory/blueprintRewardState",
    pillar: PILLARS.CORE,
    symbols: Object.freeze([exportFn("isBlueprintCopyRewardType")]),
  }),
  Object.freeze({
    path: "_secondary/chat/chatRuntime",
    pillar: PILLARS.CLAIM,
    symbols: Object.freeze([exportFn("broadcastLocalMessage")]),
  }),
  Object.freeze({
    path: "services/newEdenStore/rewardRedeemTokens",
    pillar: PILLARS.CLAIM,
    symbols: Object.freeze([exportFn("grantOnce"), exportFn("hasReceipt")]),
  }),
  Object.freeze({
    path: "space/modules/scannerModuleRuntime",
    pillar: PILLARS.DISCOVERY,
    symbols: Object.freeze([exportFn("executeScannerCycle")]),
  }),
  Object.freeze({
    path: "space/npc/nativeNpcStore",
    pillar: PILLARS.DISCOVERY,
    symbols: Object.freeze([exportFn("getNativeEntity")]),
  }),
  Object.freeze({
    path: "space/npc/npcLoot",
    pillar: PILLARS.DISCOVERY,
    symbols: Object.freeze([exportFn("rollNpcLootEntries")]),
  }),
  Object.freeze({
    path: "space/npc/nativeNpcWreckService",
    pillar: PILLARS.DISCOVERY,
    symbols: Object.freeze([exportFn("destroyNativeNpcEntityWithWreck")]),
  }),
  Object.freeze({
    path: "services/inventory/blueprintRewardState",
    pillar: PILLARS.DISCOVERY,
    symbols: Object.freeze([exportFn("buildBlueprintCopyState")]),
  }),
  Object.freeze({
    path: "services/market/marketDaemonClient",
    pillar: PILLARS.MARKET,
    symbols: Object.freeze([protoFn("MarketDaemonClient", "call")]),
  }),
  Object.freeze({
    path: "services/inventory/marketItemCustody",
    pillar: PILLARS.NO_POINTS,
    symbols: Object.freeze([exportFn("grantSeedItem")]),
  }),
  Object.freeze({
    path: "services/industry/industryRuntimeState",
    pillar: PILLARS.NO_POINTS,
    symbols: Object.freeze([exportFn("deliverIndustryJob"), exportFn("deliverManufacturingJob")]),
  }),
  Object.freeze({
    path: "services/baseService",
    pillar: PILLARS.CLIENT,
    symbols: Object.freeze([moduleClass("BaseService")]),
  }),
  Object.freeze({
    path: "services/inventory/itemStore",
    pillar: PILLARS.ANALYSIS,
    symbols: Object.freeze([exportFn("findItemById"), exportFn("listContainerItems"),
      exportFn("buildRemovedItemNotificationState"), property("ITEM_FLAGS")]),
  }),
  Object.freeze({
    path: "services/character/characterState",
    pillar: PILLARS.ANALYSIS,
    symbols: Object.freeze([exportFn("syncInventoryItemForSession")]),
  }),
  Object.freeze({
    path: "services/inventory/itemCustody",
    pillar: PILLARS.ANALYSIS,
    symbols: Object.freeze([exportFn("transfer"), exportFn("getCommittedReceipt"), property("CUSTODY_REASON"),
      property("custodyRef")]),
  }),
  Object.freeze({
    path: "services/inventory/itemCustody",
    pillar: PILLARS.ANALYSIS,
    optional: true,
    symbols: Object.freeze([exportFn("retireCommittedReceipts"), exportFn("pruneCommittedReceipts")]),
  }),
  Object.freeze({
    path: "services/inventory/itemTypeRegistry",
    pillar: PILLARS.ANALYSIS,
    optional: true,
    symbols: Object.freeze([exportFn("listItemTypes")]),
  }),
  Object.freeze({
    path: "space/runtime/solarSystemScene",
    pillar: PILLARS.USAGE,
    symbols: Object.freeze([protoFn("SolarSystemScene", "activateGenericModule"),
      protoFn("SolarSystemScene", "activatePropulsionModule")]),
  }),
]);

module.exports = { PILLARS, GAME_MODULES };
