"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");
const { CONFIG_MODULE, CONFIG_KEY, EVEJS_DEFAULT_MULTIPLIER } = require("../../lib/adapter/industrySpeed");
const { TABLE: STATIONS_TABLE } = require("../../lib/adapter/structureTypes");
const { STATION_TYPES, STATION_FAMILY, STATION_SERVICES } = require("../../lib/stations/types");
const { SERVER_SRC } = require("../helpers");
const { DEFAULTS } = require("../../config");
const { sha256, SEAM_FUNCTION, SEAM_CALL } = require("../../lib/adapter/handshakeHook");
const { ASSET_SAFETY_WRAP_TYPE_ID, HANGAR_FLAG_ID, DELIVERIES_FLAG_ID, SHIP_CATEGORY_ID,
  CAPSULE_GROUP_ID } = require("../../lib/hangar/usage");
const { SPECS: BUILT_IN_SPECS } = require("../../lib/stations/builtInServices");
const { READS: ICE_READS } = require("../../lib/adapter/iceAuthorityWrap");
const { SCOPED_HANDLERS, SUMMARY_METHODS } = require("../../lib/adapter/empireMarketWrap");
const { MAP_SEAM_TEXT, MAP_SEAM_CALLS, mapSeamDrift } = require("../../lib/adapter/mapScopeWrap");
const { FUEL_BAY_ATTRIBUTE_ID, REQUEST: FUEL_BAY_REQUEST,
  PARENT: FUEL_BAY_PARENT } = require("../../lib/adapter/fuelBayHook");

function readVendor(...parts) {
  return fs.readFileSync(path.join(SERVER_SRC, ...parts), "utf8");
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function exportsBlockOf(source) {
  const at = Math.max(source.lastIndexOf("module.exports = {"), source.lastIndexOf("Object.assign(module.exports, {"));
  assert.ok(at >= 0, "module.exports missing");
  return source.slice(at);
}

function foundingFacts() {
  const base = readVendor("services", "baseService.js");
  assert.ok(base.includes("const handlerName = `Handle_${normalizedMethod}`;"), "baseService handler lookup");
  assert.ok(base.includes("if (typeof this[handlerName] === \"function\") {"), "baseService dynamic handler");
  const registry = readVendor("services", "corporation", "corpRegistryRuntime.js");
  const alliance = registry.slice(registry.indexOf("  async Handle_CreateAlliance(args, session) {"));
  assert.ok(alliance.length < registry.length, "Handle_CreateAlliance");
  const allianceBody = alliance.slice(0, alliance.indexOf("\n  }\n"));
  for (const part of ["getPersistedCorporationAuthority(session);", "!authority || !authority.isCEO",
    "name: normalizeText(args && args[0], \"\"),", "shortName: normalizeText(args && args[1], \"\"),",
    "description: normalizeText(args && args[2], \"\"),", "url: normalizeText(args && args[3], \"\"),",
    "checkAllianceFormationEligibility({", "founderWallet.balance < ALLIANCE_FOUNDING_COST", "return allianceID;"]) {
    assert.ok(allianceBody.includes(part), `Handle_CreateAlliance: ${part}`);
  }
  assert.ok(registry.includes("    return settleCorporationFounding(creatorCharacterID).then((result) => {"),
    "Handle_AddCorporation returns the settlement promise");
  assert.ok(registry.includes("      return buildCorporationKeyVal(corporationID);"), "Handle_AddCorporation result");
  const settle = readVendor("services", "corporation", "allianceFoundingState.js");
  const order = ["ensureAllianceMaintenanceBill(", "notifyAllianceChanged(settlement.allianceID, null);",
    "notifyAllianceMemberChanged(", "notifyCorporationChanged("].map((part) => settle.indexOf(part,
    settle.indexOf("async function settleAllianceFoundingInternal(")));
  assert.ok(order.every((at, index) => at > 0 && (index === 0 || at > order[index - 1])), "alliance settlement order");
  const runtimeState = readVendor("services", "corporation", "corporationRuntimeState.js");
  assert.ok(runtimeState.includes("\nfunction createAllianceWithRuntime(characterID, corporationID, options = {}) {"),
    "createAllianceWithRuntime is synchronous");
  assert.ok(runtimeState.includes("      allianceRecord: getAllianceRecord(allianceID),"), "allianceRecord in result");
  const wallet = readVendor("services", "account", "walletState.js");
  assert.ok(wallet.includes("  CORPORATION_REGISTRATION_FEE: 39,"), "CORPORATION_REGISTRATION_FEE");
  assert.ok(readVendor("services", "corporation", "corporationFoundingState.js")
    .includes("entryTypeID: JOURNAL_ENTRY_TYPE.CORPORATION_REGISTRATION_FEE,"), "founding fee entry type");
  assert.ok(readVendor("services", "account", "walletCommandAuthority.js")
    .includes("synchronous wallet command ${commandType} is disabled in process mode"), "sync wallet refused");
  const skillState = readVendor("services", "skills", "skillState.js");
  assert.ok(skillState.includes("if (!options.readOnly && !options.skipBootstrap && (!existingSkills "
    + "|| Object.keys(existingSkills).length === 0)) {"), "starter skills only for an empty skill table");
  const grant = skillState.slice(skillState.indexOf("function grantCharacterSkillLevels("));
  assert.ok(grant.slice(0, grant.indexOf("\n}\n")).includes("skipBootstrap: true,"), "grant skips the bootstrap");
  const skillExports = exportsBlockOf(skillState);
  for (const name of ["ensureCharacterSkills", "getSkillTypeByID", "getCharacterSkillMap", "grantCharacterSkillLevels"]) {
    assert.ok(new RegExp(`\\n\\s+${name},`).test(skillExports), `skillState exports ${name}`);
  }
  const records = skillState.slice(skillState.indexOf("function ensureSkillRecords("));
  assert.ok(/if \(hasCustomGrantedSkillLevel\) \{\s+normalizedRecord = buildSkillRecord\(\s+numericCharId,\s+skillType,\s+grantedSkillLevelForType,\s+\);/
    .test(records.slice(0, records.indexOf("\n}\n"))), "grant sets the level as given, also below the current one");
  const charService = readVendor("services", "character", "charService.js");
  assert.ok(charService.includes("    const charId = resolveCharacterRequestId(args, kwargs, 0);"), "charId read");
  assert.ok(charService.includes("return readKeywordIntArg(kwargs, [\"charID\", \"characterID\"], fallback);"),
    "charId keywords");
  assert.ok(charService.includes("normalizeAccountID(character && character.accountId) === expectedAccountID"),
    "account check");
}

function deploymentFacts() {
  for (const parts of [["structure", "structureDeploymentService.js"], ["ship", "orbitalLaunchRuntime.js"]]) {
    const imported = /const \{([^}]*)\} = require\(path\.join\(__dirname, "\.\.\/sovereignty\/sovPlayerDeployment"\)\);/
      .exec(readVendor("services", ...parts));
    assert.ok(imported && /\bdeployStructureFromInventoryItem,/.test(imported[1]),
      `${parts[1]} destructures deployStructureFromInventoryItem`);
  }
  const deployment = readVendor("services", "sovereignty", "sovPlayerDeployment.js");
  const generic = deployment.slice(deployment.indexOf("function deployGenericStructureFromItem("));
  const body = generic.slice(0, generic.indexOf("\n}\n"));
  const flags = body.indexOf("...(options.devFlags && typeof options.devFlags === \"object\"");
  assert.ok(flags > 0 && flags < body.indexOf("structureState.startAnchoring("), "devFlags copied before anchoring");
  const deploy = deployment.slice(deployment.indexOf("function deployStructureFromInventoryItem("));
  const deployBody = deploy.slice(0, deploy.indexOf("\n}\n"));
  assert.ok(deployBody.indexOf("deployGenericStructureFromItem(session, item,")
    < deployBody.indexOf("consumeInventoryItemForDeployment(session, item.itemID)"), "item consumed after deployment");
  const stateSource = readVendor("services", "structure", "structureState.js");
  const advance = stateSource.slice(stateSource.indexOf("function maybeAdvanceStructureState("));
  const advanceBody = advance.slice(0, advance.indexOf("\n}\n"));
  const anchoringStart = advanceBody.indexOf("if (structure.state === STRUCTURE_STATE.ANCHOR_VULNERABLE) {");
  assert.ok(anchoringStart > 0 && advanceBody.indexOf("state: STRUCTURE_STATE.ANCHORING,", anchoringStart) > 0
    && advanceBody.indexOf("stateEndsAt: nowMs + scaledTimerMs(STRUCTURE_TIMER_SECONDS.ANCHORING, structure),",
      anchoringStart) > 0, "anchoring timer set when the anchor vulnerable window ends");
  assert.ok(/if \(structure\.state === STRUCTURE_STATE\.ANCHORING\) \{\s*return \{\s*structure: buildOnliningVulnerableStructure\(structure, nowMs\),/
    .test(advanceBody), "onlining window starts when anchoring ends");
  const persist = stateSource.slice(stateSource.indexOf("function persistStructures("));
  const persistBody = persist.slice(0, persist.indexOf("\n}\n"));
  assert.ok(persistBody.indexOf("writeTable(STRUCTURES_TABLE,")
    < persistBody.indexOf("notifyStructureChangeListeners(previousRows, cachedRows);"), "listeners after the write");
  const setState = stateSource.slice(stateSource.indexOf("function setStructureState("));
  const setStateBody = setState.slice(0, setState.indexOf("\n}\n"));
  for (const part of ["const nowMs = toInt(options.nowMs, Date.now());", "stateStartedAt: nowMs,",
    "? toInt(options.stateEndsAt, 0)"]) {
    assert.ok(setStateBody.includes(part), `setStructureState: ${part}`);
  }
  const constantsSource = readVendor("services", "structure", "structureConstants.js");
  assert.ok(constantsSource.includes("  ANCHORING: 2,"), "STRUCTURE_STATE.ANCHORING");
  for (const part of ["  [STRUCTURE_STATE.ANCHOR_VULNERABLE]: 900,", "  [STRUCTURE_STATE.ONLINING_VULNERABLE]: 900,",
    "  STRUCTURE_REPAIR_SECONDS_BY_STATE,"]) {
    assert.ok(constantsSource.includes(part), `structureConstants: ${part.trim()}`);
  }
  assert.ok(stateSource.includes("Math.round(Math.max(0, toFloat(seconds, 0)) * getTimerScale(structure) * 1000)"),
    "scaledTimerMs is seconds times scale in whole ms");
  const bodyOf = (signature) => {
    const from = stateSource.slice(stateSource.indexOf(signature));
    assert.ok(stateSource.includes(signature), signature);
    return from.slice(0, from.indexOf("\n}\n"));
  };
  const windowTimer = (state, current) => new RegExp(`stateStartedAt: nowMs,\\s*stateEndsAt: [^;]*nowMs \\+ `
    + `scaledTimerMs\\(\\s*STRUCTURE_REPAIR_SECONDS_BY_STATE\\[STRUCTURE_STATE\\.${state}\\],\\s*${current},\\s*\\)`);
  assert.match(bodyOf("function startAnchoring("), windowTimer("ANCHOR_VULNERABLE", "current"),
    "anchor vulnerable window starts at deployment with the full EveJS length");
  assert.match(bodyOf("function buildOnliningVulnerableStructure("), windowTimer("ONLINING_VULNERABLE", "structure"),
    "onlining window starts with the full EveJS length");
  const pause = bodyOf("function applyStructureRepairTimerForDamage(");
  assert.ok(/stateEndsAt: previousPauseAt > 0\s*\? currentStateEndsAt \+ resolveStructureRepairHoldMs/.test(pause)
    && !/stateStartedAt: nowMs,\s*stateEndsAt: previousPauseAt/.test(pause), "a damage hold moves only the end");
  assert.ok(stateSource.includes("setLoadedStructureState(module.exports);"), "structureState exports shared");
  assert.ok(readVendor("services", "character", "accessGroupStore.js")
    .includes("const publicEntry = group.members.find((m) => Number(m.memberID) === 0);"), "member 0 is everyone");
}

function hangarFacts() {
  const includes = (parts, texts) => {
    const source = readVendor(...parts).replace(/\r\n/g, "\n");
    for (const text of texts) assert.ok(source.includes(text), `${parts[parts.length - 1]}: ${text}`);
  };
  includes(["services", "structure", "structureAssetSafetyState.js"],
    [`const ASSET_SAFETY_WRAP_TYPE_ID = ${ASSET_SAFETY_WRAP_TYPE_ID};`]);
  includes(["services", "inventory", "itemStore.js"], [`  HANGAR: ${HANGAR_FLAG_ID},`,
    `  DELIVERIES: ${DELIVERIES_FLAG_ID},`, `const SHIP_CATEGORY_ID = ${SHIP_CATEGORY_ID};`]);
  includes(["services", "security", "crimewatchState.js"], [`const GROUP_CAPSULE = ${CAPSULE_GROUP_ID};`]);
  includes(["services", "inventory", "invBrokerService.js"], ["moveResult = this._moveSourceItemToDestination(",
    "  _moveSourceItemToDestination(session, sourceItemDescriptor, destination, quantity = null,",
    "flagID: requestedFlag ?? ITEM_FLAGS.HANGAR,", "  _getBoundContext(session) {",
    "  _getShipInventoryRecord(session, boundContext) {", "  _listFittedItemsForFitHost(session, fitHostRecord) {",
    "attachInvBrokerMethods(require(path.join(__dirname, \"./invBroker/fittingOperations\")));",
    "    Object.defineProperty(InvBrokerService.prototype, name, {\n      value: method,\n      writable: true,\n"
      + "      configurable: true,"]);
  includes(["services", "inventory", "invBroker", "fittingOperations.js"], [
    "  Handle_StripFitting(args, session) {",
    "    const shipRecord = this._getShipInventoryRecord(session, boundContext);",
    "    const fittedItems = listFittedItems(charID, shipRecord.itemID);",
    "      if (SLOT_FAMILY_FLAGS.rig.includes(fittedItem.flagID)) {\n        continue;\n      }",
    "    this._emitStripFittingMoveChanges(session, allChanges);",
    "  Handle_FitFitting(args, session, kwargs) {",
    "    const shipID = this._normalizeInventoryId(args && args.length > 0 ? args[0] : 0, 0);",
    "      args && args.length > 4 ? args[4] : {},",
    "      ? this._listFittedItemsForFitHost(session, shipRecord)",
    "  _findFitFittingSlotOccupant(fittedItemsSnapshot, flagID) {",
    "  _canDisplaceFitFittingSlot(session, shipRecord, flagID) {",
    "  _displaceFitFittingSlotOccupant(session, shipRecord, occupant) {",
    "      locationID: shipRecord.locationID,\n      flagID: ITEM_FLAGS.HANGAR,",
    "    for (const item of [...occupant.charges, occupant.module]) {"]);
  includes(["services", "structure", "structureDeliveriesService.js"], [
    "const itemIDs = normalizeItemIDList(Array.isArray(args) ? args[2] : null);",
    "Array.isArray(args) ? unwrapMarshalValue(args[1]) : null,", "flagID: ITEM_FLAGS.DELIVERIES,",
    "toInt(item.flagID, 0) === ITEM_FLAGS.HANGAR,",
    "if (!structureID || !sessionStructureID || structureID !== sessionStructureID) {"]);
  includes(["services", "structure", "structureCargoDeliveryService.js"], [
    "const itemIDs = normalizeItemIDList(Array.isArray(args) ? args[0] : null);",
    "const shipID = toPositiveInt(Array.isArray(args) ? unwrapMarshalValue(args[1]) : null, 0);",
    "const structureID = toPositiveInt(Array.isArray(args) ? unwrapMarshalValue(args[2]) : null, 0);",
    "if (!cargoDepositRules.isDepositableHold(item.flagID)) {"]);
  includes(["services", "structure", "structureCargoDepositRules.js"],
    ["  dockable: Object.freeze({\n    owner: \"depositor\",\n    flagID: ITEM_FLAGS.HANGAR,"]);
  includes(["services", "structure", "structureDockingService.js"],
    ["const structureID = normalizePositiveInt(args && args[0], 0);",
      "const dockCheck = structureState.canCharacterDockAtStructure(session, structure, {\n"
        + "      shipTypeID: session && session.shipTypeID,"]);
  includes(["services", "ship", "shipService.js"], [
    "const shipIds = this._extractShipIds(args && args.length > 0 ? args[0] : null);",
    "shipItem.flagID !== ITEM_FLAGS.HANGAR ||\n        shipItem.singleton === 1"]);
}

function industryFacts() {
  const includes = (name, texts) => {
    const source = readVendor("services", "industry", name).replace(/\r\n/g, "\n");
    for (const text of texts) assert.ok(source.includes(text), `${name}: ${text}`);
    return source;
  };
  includes("industryManagerService.js", ["  async Handle_InstallJob(args, session) {\n"
    + "    const request = parseIndustryRequest(args && args.length > 0 ? args[0] : null);\n"
    + "    const result = await installIndustryJob(session, request);"]);
  includes("industryConstants.js", ["  MANUFACTURING: 1,", "  COPYING: 5,", "  INVENTION: 8,", "  REACTION: 9,",
    "  DELIVERED: 101,", "  CANCELLED: 102,"]);
  includes("industryParityHelpers.js", ["[INDUSTRY_ACTIVITY.MANUFACTURING]: \"manufacturing\",",
    "[INDUSTRY_ACTIVITY.INVENTION]: \"invention\",", "[INDUSTRY_ACTIVITY.REACTION]: \"reaction\","]);
  const runtime = includes("industryRuntimeState.js", ["function listJobsByOwner(ownerID, includeCompleted = false) {",
    "outputInventoryLocationID: getIndustryInventoryLocationID(quote.outputLocation),",
    "outputInventoryFlagID: getIndustryLocationInventoryFlagID(quote.outputLocation),"]);
  const quote = runtime.slice(runtime.indexOf("function quoteIndustryJob(session, requestInput) {"));
  const quoteBody = quote.slice(0, quote.indexOf("\n}\n"));
  for (const part of ["      ownerID,", "      blueprint,", "      inputLocation,", "      outputLocation,",
    "      materialMap,", "      runs,", "      productTypeID: activityProductTypeID,"]) {
    assert.ok(quoteBody.includes(part), `quoteIndustryJob: ${part.trim()}`);
  }
  assert.ok(!/updateInventoryItem|\.write\(|grantItem|consume|adjustCharacterBalance/.test(quoteBody),
    "quoteIndustryJob body calls no item, store or wallet writer directly");
  const install = runtime.slice(runtime.indexOf("async function installIndustryJob(session, requestInput) {"));
  assert.ok(install.slice(0, 600).includes(".getPendingIndustryInstallSettlement(characterID);"),
    "installIndustryJob resumes a pending settlement first");
}

function miniStructureFacts() {
  const bodyOf = (source, head) => {
    const at = source.indexOf(head);
    assert.ok(at >= 0, head);
    const end = source.indexOf("\n}\n", at);
    assert.ok(end > at, `${head} has an end`);
    return source.slice(at, end);
  };
  const statics = readVendor("services", "industry", "industryStaticData.js").replace(/\r\n/g, "\n");
  const facility = bodyOf(statics, "\nfunction buildFacilityPayloadFromStructure(structure, session = null) {");
  assert.match(facility, /activities: applyIndustryJobSpeedModifier\(\s*applySystemCostIndexModifiers\(/,
    "structure facility activities pass the industry job speed modifier");
  const mining = readVendor("services", "mining", "miningIndustry.js").replace(/\r\n/g, "\n");
  const context = bodyOf(mining, "\nfunction resolveReprocessingContext(session) {");
  const serviceCheck = ["if (dockedKind === \"structure\") {",
    "if (!structureHasOnlineService(structure, STRUCTURE_SERVICE_ID.REPROCESSING)) {", "return {", "success: false,",
    "errorMsg: \"REPROCESSING_OFFLINE\","].map(escapeRegExp).join("\\s*");
  assert.match(context, new RegExp(serviceCheck), "structure reprocessing needs the online reprocessing service");
  assert.doesNotMatch(context, /categoryID|CATEGORY_/, "structure reprocessing context filters no item category");
  const refinable = bodyOf(mining, "\nfunction isRefinableType(itemType) {");
  assert.match(refinable, /toInt\(itemType\.categoryID, 0\) === CATEGORY_ASTEROID/, "ore and ice are refinable");
  assert.doesNotMatch(refinable, /dockedKind|structure/i, "refinable types do not depend on the docking place");
}

function windowFacts() {
  const handshake = readVendor("network", "tcp", "handshake.js");
  assert.ok(DEFAULTS.clientHandshakeHashes.includes(sha256(handshake)), `handshake.js hash ${sha256(handshake)}`);
  assert.ok(handshake.includes(SEAM_FUNCTION), "handshake login function");
  assert.ok(handshake.includes(SEAM_CALL), "handshake login call");
  const session = readVendor("network", "clientSession.js");
  assert.ok(session.includes("this.clientID = handshakeData.clientId || 0;"), "session clientID");
  assert.ok(session.includes("  sendNotification(notifyType, idType, payloadTuple = []) {"), "sendNotification");
  const world = readVendor("space", "worldData.js");
  const system = world.slice(world.indexOf("function getSolarSystemByID("));
  assert.ok(system.length < world.length, "getSolarSystemByID");
  assert.ok(readVendor("_secondary", "chat", "chatRuntime.js").includes("function broadcastLocalMessage(session, message) {"),
    "broadcastLocalMessage(session, message)");
  const states = readVendor("services", "structure", "structureConstants.js");
  for (const part of ["  ONLINING_VULNERABLE: 102,", "  ARMOR_REINFORCE: 111,", "  HULL_REINFORCE: 113,",
    "  ANCHOR_VULNERABLE: 115,", "  DEPLOY_VULNERABLE: 116,", "  LOW_POWER: 2,", "  ABANDONED: 3,"]) {
    assert.ok(states.includes(part), `structureConstants: ${part}`);
  }
  const structureSource = readVendor("services", "structure", "structureState.js").replace(/\r\n/g, "\n");
  const peek = structureSource.slice(structureSource.indexOf("function peekStructures(options = {}) {"));
  const peekBody = peek.slice(0, peek.indexOf("\n}\n"));
  assert.ok(peekBody.includes("const rows = ensureStructureCache().rows;"), "peekStructures reads the live cache");
  assert.ok(peekBody.includes("options.includeDestroyed === true\n    ? rows.slice()"), "peekStructures includeDestroyed");
  assert.ok(!/cloneValue|tickStructures/.test(peekBody), "peekStructures neither clones nor ticks");
}

function builtInFacts() {
  const state = readVendor("services", "structure", "structureState.js");
  for (const call of ["structureDestructionLootState.handleStructureDestroyedLoot(",
    "structureAssetSafetyState.handleStructureUnanchored("]) {
    assert.ok(state.includes(call), `structureState calls ${call} through the module object`);
  }
  for (const name of ["structureDestructionLootState", "structureAssetSafetyState"]) {
    assert.ok(state.includes(`\nconst ${name} = require(`), `structureState keeps ${name} as a module object`);
  }
  assert.ok(state.includes("function updateStructureRecord(structureID, updater, options = {}) {"),
    "updateStructureRecord(structureID, updater)");
  const itemStore = readVendor("services", "inventory", "itemStore.js");
  assert.ok(itemStore.includes("function removeInventoryItem(itemId, options = {}) {"),
    "removeInventoryItem(itemId, options)");
  assert.match(itemStore, /function grantItemToOwnerLocationIdempotent\(\s*ownerId,\s*locationId,\s*flagId,\s*itemType,\s*quantity = 1,\s*options = \{\},\s*\) \{/,
    "grantItemToOwnerLocationIdempotent(owner, location, flag, type, quantity, options)");
  assert.match(itemStore, /errorMsg: "IDEMPOTENCY_RECEIPT_MISMATCH",\s*receipt: existingReceipt,/,
    "a receipt mismatch returns the earlier receipt");
  const authority = readVendor("services", "structure", "structureServiceAuthority.js");
  for (const spec of BUILT_IN_SPECS) {
    assert.ok(authority.includes(`  ${spec.typeID}: Object.freeze([STRUCTURE_SERVICE_ID.${spec.serviceKey}]),`),
      `${spec.typeID} -> ${spec.serviceKey}`);
  }
  const serviceModules = readVendor("services", "structure", "structureServiceModules.js");
  assert.ok(serviceModules.includes("function tryAutoOnlineFittedStructureServiceModule(structureID, moduleItem, options = {}) {"),
    "tryAutoOnlineFittedStructureServiceModule(structureID, moduleItem)");
  assert.ok(serviceModules.includes("errorMsg: \"STRUCTURE_DAMAGED\","), "STRUCTURE_DAMAGED refusal");
  assert.ok(serviceModules.includes("function syncStructureServiceModuleState(structureID, options = {}) {"),
    "syncStructureServiceModuleState(structureID)");
}

function iceFacts() {
  const authority = readVendor("services", "mining", "iceSystemAuthority.js");
  const exported = exportsBlockOf(authority);
  for (const name of [...ICE_READS, "getSecurityBandForSystem", "clearCache"]) {
    assert.match(exported, new RegExp(`\\n  ${name},`), `iceSystemAuthority exports ${name}`);
  }
  assert.ok(authority.includes("const worldData = require(path.join(__dirname, \"../../space/worldData\"));"),
    "worldData location");
  const consumers = ["services/dungeon/dungeonUniverseRuntime.js", "services/dungeon/dungeonInstanceCacheMgrService.js",
    "services/mining/miningResourceSiteService.js", "services/mining/miningRuntimeState.js"];
  const destructured = new RegExp(`\\{[^}]*\\b(${ICE_READS.join("|")})\\b[^}]*\\}\\s*=\\s*require\\(`);
  for (const rel of consumers) {
    const source = readVendor(...rel.split("/"));
    assert.ok(source.includes("iceSystemAuthority"), `${rel} uses iceSystemAuthority`);
    assert.doesNotMatch(source, destructured, `${rel} destructures an ice read`);
  }
  const sites = readVendor("services", "mining", "miningResourceSiteService.js");
  const body = sites.slice(sites.indexOf("function buildGeneratedResourceSiteDefinitionsForSystem("));
  assert.ok(body.length < sites.length, "buildGeneratedResourceSiteDefinitionsForSystem");
  assert.match(body.slice(0, 800), /iceSystemAuthority\.getIceSystemAuthorityRow\(numericSystemID\)/);
  assert.match(body.slice(0, 800), /toInt\(authorityRow\.slotCount, 0\)/);
}

function iceBuyOrderFacts() {
  const proxy = readVendor("services", "market", "marketProxyService.js");
  assert.match(proxy, /isSeedBuyOrder = isNpcCorporationID\(playerBuyOrder && playerBuyOrder\.owner_id\);/,
    "a buy order of an NPC corporation settles like a seeded one");
  assert.match(proxy, /book && book\.buys/, "GetOrders book has buys");
  assert.match(proxy, /book && book\.sells/, "GetOrders book has sells");
  assert.match(proxy, /sellOrder\.source \|\| ""\)\.toLowerCase\(\) === "seed"/, "seeded rows carry source seed");
  const air = readVendor("services", "npe", "airEconomyRuntime.js");
  const ensure = air.slice(air.indexOf("async function ensureOreBuyOrder("));
  assert.ok(ensure.length < air.length, "ensureOreBuyOrder");
  const body = ensure.slice(0, ensure.indexOf("\n}\n"));
  assert.match(body, /marketDaemonClient\.call\("GetOrders", \{ region_id: /);
  assert.match(body, /marketDaemonClient\.call\("PlaceOrder", \{\s*owner_id: Number\(station\.corporationID\), is_corp: true, station_id: stationID,\s*station_metadata: \{/);
  for (const field of ["duration_days: ORE_BUY_ORDER.durationDays", "range_value: RANGE_STATION", "bid: true",
    "source: \"player\"", "min_volume: 1"]) {
    assert.ok(body.includes(field), field);
  }
  assert.match(readVendor("services", "market", "marketDaemonClient.js"),
    /\nconst marketDaemonClient = new MarketDaemonClient\(\);/);
}

function repairPriceFacts() {
  const repair = readVendor("services", "station", "repairRuntime.js");
  assert.match(repair, /const \{\r?\n  getAdjustedAveragePrice,\r?\n\} = require\(path\.join\(__dirname, "\.\.\/reprocessing\/reprocessingStaticData"\)\);/,
    "repairRuntime destructures getAdjustedAveragePrice");
  assert.equal(repair.split("getAdjustedAveragePrice(").length - 1, 1, "one getAdjustedAveragePrice call");
  assert.match(repair, /\nconst STATION_REPAIR_COST_MULTIPLIER = 0\.1;/);
  const profile = repair.slice(repair.indexOf("\nfunction getRepairCostProfile(item, context) {"));
  assert.ok(profile.length < repair.length, "getRepairCostProfile");
  const profileBody = profile.slice(0, profile.indexOf("\n}\n"));
  assert.match(profileBody, /toFiniteNumber\(getAdjustedAveragePrice\(item\.typeID\), 0\)/);
  assert.match(profileBody, /staticBasePrice > 0 \? staticBasePrice : getFallbackRepairBasePrice\(item\);/,
    "a zero price takes the EveJS fallback");
  const structure = profileBody.slice(profileBody.indexOf("if (context && context.dockedKind === \"structure\") {"));
  assert.ok(structure.length < profileBody.length, "structure branch");
  assert.match(structure.slice(0, structure.indexOf("\n  }\n")),
    /baseUnitCost: 0,\s*unitCost: 0,\s*structureTaxRate: 0,/, "structure repairs cost nothing");
  const plan = repair.slice(repair.indexOf("\nasync function executeRepairPlan(context, targets, options = {}) {"));
  assert.ok(plan.length < repair.length, "executeRepairPlan");
  assert.match(plan.slice(0, plan.indexOf("\n}\n")),
    /toFiniteNumber\(target && target\.quote && target\.quote\.costToRepairOneUnitOfDamage, 0\)/,
    "the charge reads the quote record");
  const statics = readVendor("services", "reprocessing", "reprocessingStaticData.js");
  assert.match(exportsBlockOf(statics), /\n  getAdjustedAveragePrice,/);
}

function gateTollFacts() {
  const beyonce = readVendor("services", "ship", "beyonceService.js");
  const jump = beyonce.slice(beyonce.indexOf("\n  Handle_CmdStargateJump(args, session) {"));
  assert.ok(jump.length < beyonce.length, "Handle_CmdStargateJump(args, session)");
  const jumpBody = jump.slice(0, jump.indexOf("\n  }\n"));
  assert.match(jumpBody, /const result = jumpSessionViaStargate\(session, fromStargateID, toStargateID\);/);
  assert.match(jumpBody, /if \(result\.errorMsg === "ACADEMY_SHIP_TRAVEL_DECLINED"\) \{[^}]*return null;/);
  const transitions = readVendor("space", "transitions.js");
  const begin = transitions.slice(transitions.indexOf("function beginTransition(session, kind"));
  assert.match(begin.slice(0, begin.indexOf("\n}\n")), /session\._transitionState = \{\s*kind,/);
  const end = transitions.slice(transitions.indexOf("function endTransition(session, kind) {"));
  assert.match(end.slice(0, end.indexOf("\n}\n")), /session\._transitionState = null;/);
  const bodyOf = (head) => {
    const from = transitions.indexOf(head);
    assert.ok(from >= 0, head);
    return transitions.slice(from, transitions.indexOf("\n}\n", from));
  };
  const start = bodyOf("function jumpSessionViaStargate(session, fromStargateID, toStargateID) {");
  assert.ok(start.includes("const transitionState = session._transitionState;"), "jump keeps its transition object");
  assert.match(start, /scheduleStargateJumpHandoff\(\s*session,/);
  const complete = bodyOf("function completeStargateJump(");
  const record = complete.indexOf("buildLocationIdentityPatch(record, destinationGate.solarSystemID, {");
  const done = complete.lastIndexOf("endTransition(session, \"stargate-jump\");");
  assert.ok(record > 0 && done > record, "arrival writes the destination system before the transition ends");
  assert.match(bodyOf("function buildLocationIdentityPatch(record, solarSystemID, extra = {}) {"),
    /solarSystemID: targetSolarSystemID,/);
  const handoff = bodyOf("function scheduleStargateJumpHandoff(");
  assert.match(handoff, /const cancelExpectedTransition = \(\) => \{\s*if \(session && session\._transitionState === transitionState\) \{\s*endTransition\(session, "stargate-jump"\);/);
  assert.match(bodyOf("function createStargateClientRecovery(session, transitionState) {"),
    /if \(session\._transitionState === transitionState\) endTransition\(session, "stargate-jump"\);/);
  const characters = readVendor("services", "character", "characterState.js");
  assert.match(characters,
    /function peekCharacterRecord\(charId\) \{\s*ensureMigrated\(\);\s*return readCharacters\(\)\[String\(charId\)\] \|\| null;/);
  const wallet = readVendor("services", "account", "walletState.js");
  assert.ok(wallet.includes("  STRUCTURE_GATE_JUMP: 140,"), "STRUCTURE_GATE_JUMP 140");
  assert.ok(wallet.includes("async function adjustCharacterBalanceAsync(charId, amount, options = {}, metadata = {}) {"),
    "adjustCharacterBalanceAsync signature");
  assert.ok(readVendor("services", "account", "walletCommandAuthority.js").includes("\"SYNC_WALLET_AUTHORITY_DISABLED\""),
    "sync wallet commands refused in process mode");
  const base = readVendor("services", "baseService.js");
  assert.ok(base.includes("const result = this[handlerName](args, session, kwargs, callContext);"), "callContext");
  assert.ok(base.includes("if (result && typeof result.then === \"function\") {"), "promise results");
  assert.match(readVendor("services", "inventory", "itemTypeRegistry.js"),
    /mass: Number\.isFinite\(Number\(entry\.mass\)\) \? Number\(entry\.mass\) : null,/);
}

function empireMarketFacts() {
  const proxy = readVendor("services", "market", "marketProxyService.js").replace(/\r\n/g, "\n");
  for (const name of SCOPED_HANDLERS) {
    assert.ok(proxy.includes(`\n  async ${name}(args, session) {`), `${name}(args, session)`);
  }
  assert.match(proxy, /\nconst \{[^}]*\bmarketDaemonClient\b[^}]*\} = require\(/, "proxy imports the daemon instance");
  const calls = proxy.split("marketDaemonClient.call(\"GetOrders\", {").length - 1;
  assert.ok(calls >= 3, `GetOrders read by the handler and by the buy and sell matching (${calls})`);
  for (const name of ["matchSellOrdersForBuyer", "matchBuyOrdersForSeller"]) {
    const at = proxy.indexOf(`function ${name}(`);
    assert.ok(at >= 0, name);
    assert.ok(proxy.slice(at, proxy.indexOf("\n}\n", at)).includes("marketDaemonClient.call(\"GetOrders\", {"),
      `${name} reads the book through the daemon`);
  }
  for (const [method, summary] of Object.entries(SUMMARY_METHODS)) {
    assert.match(proxy, new RegExp(`marketDaemonClient\\.call\\("${method}", \\{\\s*${summary.param}: `),
      `${method} ${summary.param}`);
  }
  assert.ok(proxy.includes("\nfunction marshalObjectToPlainObject(rawValue) {"), "sell entry reader");
  assert.ok(proxy.includes("\nfunction marshalListToPlainArray(rawValue) {"), "sell list reader");
  for (const name of ["Handle_PlaceMultiSellOrder", "Handle_PlacePlexSellOrder"]) {
    const at = proxy.indexOf(`\n  async ${name}(`);
    assert.ok(proxy.slice(at, proxy.indexOf("\n  }\n", at)).includes("marshalObjectToPlainObject("),
      `${name} reads entries with the module reader`);
  }
  const daemon = readVendor("services", "market", "marketDaemonClient.js").replace(/\r\n/g, "\n");
  assert.ok(daemon.includes("  async call(method, params = {}, options = {}) {"), "MarketDaemonClient.call");
  const standing = readVendor("services", "character", "standingRuntime.js").replace(/\r\n/g, "\n");
  const pirates = /const PIRATE_FACTION_IDS = new Set\(\[([^\]]*)\]\);/.exec(standing);
  assert.ok(pirates, "PIRATE_FACTION_IDS");
  assert.deepEqual(pirates[1].split(",").map((part) => Number(part.trim())).filter(Boolean),
    [...DEFAULTS.empireMarketFreeFactionIds]);
  const types = readVendor("services", "inventory", "itemTypeRegistry.js");
  assert.match(types, /groupID: Number\(entry\.groupID\),/);
  assert.match(types, /categoryID: Number\(entry\.categoryID\),/);
}

function fogOfWarFacts() {
  if (!fs.existsSync(SERVER_SRC)) return { skip: "server/src not found" };
  const map = readVendor("services", "map", "mapService.js").replace(/\r\n/g, "\n");
  for (const fragment of MAP_SEAM_TEXT) assert.ok(map.includes(fragment), `mapService: ${fragment}`);
  for (const call of MAP_SEAM_CALLS) assert.equal(map.split(call.text).length - 1, call.count, `mapService: ${call.text}`);
  assert.equal(mapSeamDrift(map).ok, true);
  const sov = readVendor("services", "sovereignty", "sovPayloads.js").replace(/\r\n/g, "\n");
  for (const builder of ["buildCurrentSovDataPayload", "buildRecentSovActivityPayload"]) {
    const body = sov.slice(sov.indexOf(`function ${builder}(rows = []) {`));
    assert.ok(body.length < sov.length, `sovPayloads: ${builder}`);
    assert.ok(body.slice(0, body.indexOf("\n}\n")).includes("row.solarSystemID || null,"), `${builder}: solarSystemID`);
  }
  const incursions = readVendor("services", "incursion", "incursionPayloads.js").replace(/\r\n/g, "\n");
  for (const part of ["rawIncursion.stagingSolarSystemID || rawIncursion.solarSystemID",
    "entry && (entry.stagingSolarSystemID || entry.solarSystemID)", "Array.isArray(rawIncursion.systems)",
    "Array.isArray(rawIncursion.systemRows)", "rawSystem.locationID || rawSystem.solarSystemID",
    "if (typeof rawSystem === \"number\") {"]) {
    assert.ok(incursions.includes(part), `incursionPayloads: ${part}`);
  }
  assert.ok(map.includes("...require(\"../incursion/incursionRewardReports\").listControlledRewardReports()]"),
    "reward reports bypass the incursion runtime");
  const telemetry = readVendor("services", "map", "mapTelemetryState.js").replace(/\r\n/g, "\n");
  assert.match(telemetry, /\nfunction listSolarSystemVisitRows\(characterID\) \{/);
  assert.match(exportsBlockOf(telemetry), /\blistSolarSystemVisitRows,/);
  assert.match(telemetry, /return \[\n\s*buildFiletimeLong\(lastDateTime\),\n\s*solarSystemID,\n\s*visits,\n\s*\];/);
  assert.ok(readVendor("space", "runtime", "scene", "sessions.js")
    .includes("mapTelemetryState.recordSolarSystemVisit(session, this.systemID)"), "sessions record the visit");
  const store = readVendor("gameStore", "index.js").replace(/\r\n/g, "\n");
  assert.match(store, /\n\s*"mapTelemetry",\n/);
  assert.match(readVendor("gameStore", "sqliteStore.js"), /mapTelemetry: \["visitsByCharacterID"\]/);
  const callers = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".js") && fs.readFileSync(full, "utf8").includes(".clearCharacterVisits(")) {
        callers.push(path.relative(SERVER_SRC, full).replace(/\\/g, "/"));
      }
    }
  };
  walk(SERVER_SRC);
  assert.deepEqual(callers, ["services/character/characterDeletionRuntime.js"]);
  return undefined;
}

function insuranceFacts() {
  if (!fs.existsSync(SERVER_SRC)) return { skip: "server/src not found" };
  const runtime = readVendor("services", "insurance", "insuranceRuntime.js").replace(/\r\n/g, "\n");
  const at = runtime.indexOf("\nfunction handleShipDestroyed(context = {}) {");
  assert.ok(at >= 0, "handleShipDestroyed(context = {})");
  const body = runtime.slice(at, runtime.indexOf("\n}\n", at));
  const skip = body.indexOf("context.skipInsurance === true");
  assert.ok(skip >= 0, "handleShipDestroyed reads skipInsurance");
  const pending = body.indexOf("findPendingPremiumOperationForShip(");
  assert.ok(pending > skip, "skipInsurance is checked before the pending premium");
  assert.match(body.slice(0, pending), /if \(!shipID \|\| !typeID \|\| context\.skipInsurance === true\) \{\s*return \{/);
  assert.match(exportsBlockOf(runtime), /\n  handleShipDestroyed,\n/);
  assert.match(runtime, /\n  MANUAL: "manual",\n/);
  const death = readVendor("space", "shipDestruction.js").replace(/\r\n/g, "\n");
  assert.equal(death.split(".handleShipDestroyed(").length - 1, 2, "two insurance calls in shipDestruction");
  assert.equal(death.split("{ handleShipDestroyed").length - 1, 0, "no destructured handleShipDestroyed");
  assert.ok(death.includes("require(\"../services/insurance/insuranceRuntime\").handleShipDestroyed({"),
    "durable death reads the export at call time");
  assert.match(death, /const insuranceRuntime = require\(path\.join\(\s*__dirname,\s*"\.\.\/services\/insurance\/insuranceRuntime",\s*\)\);(?:(?!\n\}\n)[\s\S])*return insuranceRuntime\.handleShipDestroyed\(\{/,
    "safe handler reads the export at call time");
  const service = readVendor("services", "insurance", "insuranceService.js").replace(/\r\n/g, "\n");
  assert.match(service, /\nmodule\.exports = InsuranceService;\n?$/);
  const unrelated = new Set(["services/security/customsInspectionRuntime.js"]);
  const users = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      const rel = path.relative(SERVER_SRC, full).replace(/\\/g, "/");
      if (!entry.name.endsWith(".js") || unrelated.has(rel)) continue;
      const text = fs.readFileSync(full, "utf8");
      const named = text.split("handleShipDestroyed").length - 1;
      if (named === 0) continue;
      users.push(rel);
      if (rel !== "services/insurance/insuranceRuntime.js") {
        assert.equal(text.split(".handleShipDestroyed").length - 1, named,
          `${rel}: handleShipDestroyed read from the module object`);
      }
    }
  };
  walk(SERVER_SRC);
  assert.deepEqual(users.sort(), ["services/insurance/insuranceRuntime.js", "space/shipDestruction.js"]);
  return undefined;
}

function fullLootFacts() {
  if (!fs.existsSync(SERVER_SRC)) return { skip: "server/src not found" };
  const death = readVendor("space", "shipDestruction.js").replace(/\r\n/g, "\n");
  assert.match(death, /\nconst \{\n  resolveLocationDeathOutcome,\n  prepareLocationDeathOutcome,\n  applyPreparedLocationDeathOutcome,\n\} = require\(path\.join\(__dirname, "\.\.\/services\/killmail\/deathOutcomeResolver"\)\);\n/,
    "shipDestruction destructures the death outcome functions at load");
  assert.ok(death.includes("prepareLocationDeathOutcome(shipRecord.itemID, { seed: key, forceAllDestroyed: capsule || suppressWreck })"),
    "durable death plan destroys everything only for capsules and suppressed wrecks");
  const resolver = readVendor("services", "killmail", "deathOutcomeResolver.js").replace(/\r\n/g, "\n");
  for (const name of ["resolveStackDropCounts", "resolveSnapshotNode"]) {
    const at = resolver.indexOf(`\nfunction ${name}(snapshot, seed, options = {}) {`);
    assert.ok(at >= 0, `${name}(snapshot, seed, options = {})`);
    const body = resolver.slice(at, resolver.indexOf("\n}\n", at));
    const always = body.indexOf("isAlwaysDestroyedFlag(");
    const dropped = body.indexOf("options.forceAllDropped === true");
    assert.ok(always >= 0 && dropped > always, `${name}: always destroyed flags are checked before forceAllDropped`);
  }
  assert.match(exportsBlockOf(resolver), /\n  prepareLocationDeathOutcome,\n/);
  assert.match(exportsBlockOf(resolver), /\n  resolveLocationDeathOutcome,\n/);
  assert.deepEqual(vendorFilesWith("deathOutcomeResolver"), ["services/sovereignty/sovHubLossDrops.js",
    "services/structure/structureDestructionLootState.js", "space/shipDestruction.js"]);
  return undefined;
}

function vendorFilesWith(text) {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".js") && fs.readFileSync(full, "utf8").includes(text)) {
        files.push(path.relative(SERVER_SRC, full).replace(/\\/g, "/"));
      }
    }
  };
  walk(SERVER_SRC);
  return files.sort();
}

function medicalCloneFacts() {
  if (!fs.existsSync(SERVER_SRC)) return { skip: "server/src not found" };
  const source = readVendor("services", "character", "homeStationService.js").replace(/\r\n/g, "\n");
  assert.match(source, /\nmodule\.exports = \{\n  HomeStationService,\n\};\n?$/);
  const baseAt = source.indexOf("\nclass HomeStationServiceBase extends BaseService {");
  const serviceAt = source.indexOf("\nclass HomeStationService extends HomeStationServiceBase {");
  assert.ok(baseAt >= 0 && serviceAt > baseAt, "HomeStationService extends HomeStationServiceBase");
  const base = source.slice(baseAt, serviceAt);
  assert.ok(base.includes("\n  Handle_set_home_station(args, session) {"), "set handler on the base class");
  assert.ok(base.includes("\n  Handle_get_home_station_candidates(args, session) {"), "candidates handler on the base");
  assert.match(base, /return setHomeStation\(\s*session,\s*args && args\.length > 0 \? args\[0\] : null,/,
    "the station ID is the first argument");
  assert.ok(!source.slice(serviceAt).includes("Handle_"), "the subclass adds no handlers");
  const payload = source.slice(source.indexOf("\nfunction buildStationCandidatePayload("));
  const payloadBody = payload.slice(0, payload.indexOf("\n}\n"));
  assert.ok(payloadBody.includes("buildObjectEx2(\"homestation.types.StationCandidateData\", ["), "candidate type");
  assert.ok(payloadBody.includes("[\"errors\", buildList("), "candidate errors list");
  assert.ok(payloadBody.includes("[\"id\", Number(station.stationID) || 0],"), "candidate id");
  assert.match(source, /\n  INVALID_CANDIDATE: 5,\n/);
  const helpers = readVendor("services", "_shared", "serviceHelpers.js").replace(/\r\n/g, "\n");
  assert.match(helpers, /function buildObjectEx2\(name, stateEntries = \[\]\) \{\n  return \{\n    type: "objectex2",\n    header: \[\n      \[\{ type: "token", value: String\(name \|\| ""\) \}\],\n      buildDict\(/);
  assert.match(helpers, /function buildList\(items = \[\]\) \{\n  return \{\n    type: "list",\n    items,\n/);
  assert.match(helpers, /function buildDict\(entries = \[\]\) \{\n  return \{\n    type: "dict",\n    entries,\n/);
  return undefined;
}

function cloneBayFacts() {
  if (!fs.existsSync(SERVER_SRC)) return { skip: "server/src not found" };
  const authority = readVendor("services", "structure", "structureServiceAuthority.js").replace(/\r\n/g, "\n");
  const at = authority.indexOf("\nfunction structureHasOnlineService(structure, serviceID) {");
  assert.ok(at >= 0, "structureHasOnlineService");
  const body = authority.slice(at, authority.indexOf("\n}\n", at));
  assert.ok(body.includes("structure.serviceStates && structure.serviceStates[String(normalizedServiceID)]"),
    "reads serviceStates by the string service ID");
  assert.ok(body.includes("return stateID === STRUCTURE_SERVICE_STATE.ONLINE;"), "online state only");
  assert.match(exportsBlockOf(authority), /\n  structureHasOnlineService,\n/);
  const constants = readVendor("services", "structure", "structureConstants.js");
  assert.match(constants, /\n  MEDICAL: 6,\r?\n/);
  const homeStation = readVendor("services", "character", "homeStationService.js");
  for (const part of ["structureHasOnlineService", "STRUCTURE_SERVICE_ID", "MEDICAL"]) {
    assert.ok(!homeStation.includes(part), `homeStationService checks no structure service: ${part}`);
  }
  return undefined;
}

function fuelBayFacts() {
  if (!fs.existsSync(SERVER_SRC)) return { skip: "server/src not found" };
  const fuelBay = require(path.join(SERVER_SRC, "services", "inventory", "fuelBayInventory.js"));
  assert.equal(fuelBay.FUEL_BAY_ATTRIBUTE_ID, FUEL_BAY_ATTRIBUTE_ID);
  assert.equal(fuelBay.FUEL_BAY_FLAG, 133);
  assert.equal(fuelBay.FUEL_BAY_RESOURCE_KEY, "specialFuelBayCapacity");
  assert.equal(fuelBay.getFuelBayCapacity({ specialFuelBayCapacity: 2 }), 2);
  const fitting = readVendor("services", "fitting", "liveFittingState.js");
  assert.ok(FUEL_BAY_PARENT.test(path.join(SERVER_SRC, "services", "fitting", "liveFittingState.js")));
  const gmRequest = fitting.match(/\{ getAttributeOverrides: getGmDogmaOverrides, hasItemOverrides \} = require\("([^"]+)"\);/);
  assert.ok(gmRequest && FUEL_BAY_REQUEST.test(gmRequest[1]), "liveFittingState requires gmDogmaOverrides");
  assert.ok(fitting.includes("{ ...options.baseAttributeOverrides, ...getGmDogmaOverrides(shipItem) },"),
    "fit evaluation reads the overrides for every ship");
  assert.match(fitting, /resourceState\[FUEL_BAY_RESOURCE_KEY\] = round6\(\s*toFiniteNumber\(attributes\[FUEL_BAY_ATTRIBUTE_ID\], 0\),/);
  assert.match(exportsBlockOf(fitting), /\n  getShipBaseAttributeValue,\r?\n/);
  const broker = readVendor("services", "inventory", "invBrokerService.js");
  assert.ok(broker.includes("getFuelBayCapacity("), "inventory broker sizes the fuel bay from the resource state");
  return undefined;
}

module.exports = ({ test }) => {
  test("vendor facts fuel bay", fuelBayFacts);
  test("vendor facts medical clone", medicalCloneFacts);
  test("vendor facts clone bay", cloneBayFacts);
  test("vendor facts full loot", fullLootFacts);
  test("vendor facts insurance", insuranceFacts);
  test("vendor facts fog of war", fogOfWarFacts);
  test("vendor facts empire market", empireMarketFacts);
  test("vendor facts founding", foundingFacts);
  test("vendor facts gate toll", gateTollFacts);
  test("vendor facts repair price", repairPriceFacts);
  test("vendor facts ice buy orders", iceBuyOrderFacts);
  test("vendor facts ice authority", iceFacts);
  test("vendor facts station built-ins", builtInFacts);
  test("vendor facts mini structures", miniStructureFacts);
  test("vendor facts stations window", windowFacts);
  test("vendor facts hangar limits", hangarFacts);
  test("vendor facts industry hangar check", industryFacts);
  test("vendor facts station deployment", deploymentFacts);

  test("vendor facts", () => {
    for (const entry of GAME_MODULES) {
      const file = path.join(SERVER_SRC, `${entry.path}.js`);
      assert.ok(fs.existsSync(file), `${entry.path}.js missing`);
      const source = fs.readFileSync(file, "utf8");
      for (const symbol of entry.symbols) {
        if (symbol.kind === "property") {
          assert.equal(entry.path, CONFIG_MODULE, `${entry.path}: property ${symbol.name}`);
          continue;
        }
        if (symbol.kind === "moduleClass") {
          assert.match(source, new RegExp(`\\nclass ${symbol.name} \\{`), `${entry.path}: class ${symbol.name}`);
          assert.match(source, new RegExp(`\\nmodule\\.exports = ${symbol.name};`), `${entry.path}: export class`);
          continue;
        }
        if (symbol.kind === "classMethod") {
          const exported = /\nmodule\.exports = ([A-Za-z]+);(?:\r?\n|$)/.exec(source);
          assert.ok(exported, `${entry.path}: module.exports = <class>`);
          assert.match(source, new RegExp(`\\nclass ${exported[1]} extends BaseService \\{`), `${entry.path}: class`);
          const params = symbol.params === undefined ? "(args, )?session" : escapeRegExp(symbol.params);
          assert.match(source, new RegExp(`\\n  (async )?${symbol.name}\\(${params}`), `${entry.path}: ${symbol.name}`);
          continue;
        }
        if (symbol.kind === "prototypeMethod") {
          assert.match(source, new RegExp(`\\nclass ${symbol.cls}(?: extends [A-Za-z]+)? \\{`),
            `${entry.path}: class ${symbol.cls}`);
          assert.match(source, new RegExp(`\\n  (async )?${symbol.name}\\(`), `${entry.path}: ${symbol.cls}.${symbol.name}`);
          assert.match(exportsBlockOf(source), new RegExp(`\\b${symbol.cls}\\b`), `${entry.path}: export ${symbol.cls}`);
          continue;
        }
        if (symbol.valueType && symbol.valueType !== "function") {
          assert.match(source, new RegExp(`\\nconst ${symbol.name} = `), `${entry.path}: const ${symbol.name}`);
        } else {
          assert.match(source, new RegExp(`function ${symbol.name}\\(`), `${entry.path}: function ${symbol.name}(`);
        }
        assert.match(exportsBlockOf(source), new RegExp(`\\b${symbol.name}\\b`), `${entry.path}: export ${symbol.name}`);
      }
    }

    assert.match(readVendor("config", "index.js"), /module\.exports = createConfigManager\(\{/);
    const managerSource = readVendor("config", "manager.js");
    assert.match(managerSource, /const config = \{\};\s*function applyState\(state\) \{/);
    assert.match(managerSource, /Object\.assign\(config, state\.resolvedConfig\);/);
    assert.doesNotMatch(managerSource, /Object\.freeze\(config\)/);
    const speedSchema = readVendor("config", "schema", "mining.js");
    const speedEntry = speedSchema.slice(speedSchema.indexOf(`"key": "${CONFIG_KEY}"`));
    assert.ok(speedEntry.length < speedSchema.length, `schema key ${CONFIG_KEY}`);
    assert.match(speedEntry.slice(0, 200), new RegExp(`"defaultValue": ${EVEJS_DEFAULT_MULTIPLIER},`));
    const speedSource = readVendor("services", "industry", "industryJobSpeed.js");
    assert.match(speedSource, /const config = require\(path\.join\(__dirname, "\.\.\/\.\.\/config"\)\);/);
    for (const fn of ["resolveIndustryJobSpeedMultiplier", "resolveIndustryJobTimeFactor"]) {
      assert.ok(speedSource.includes(`function ${fn}(value = config.${CONFIG_KEY})`), fn);
    }
    assert.match(readVendor("services", "industry", "industryStaticData.js"),
      /activities: applyIndustryJobSpeedModifier\(/);

    const stateSource = readVendor("services", "structure", "structureState.js");
    const bodyOf = (name) => {
      const at = stateSource.indexOf(`function ${name}(`);
      assert.ok(at >= 0, `function ${name}(`);
      return stateSource.slice(at, stateSource.indexOf("\n}\n", at));
    };
    assert.match(bodyOf("normalizeStructureTypeRecord"), /\(preset && preset\.size\) \|\| entry\.structureSize \|\|/);
    assert.match(bodyOf("normalizeStructureTypeRecord"), /Array\.isArray\(entry\.allowedServices\)/);
    assert.match(bodyOf("ensureStructureTypes"), /if \(rows\.length === 0\) \{/);
    assert.match(stateSource, new RegExp(`const STRUCTURE_TYPES_TABLE = "${STATIONS_TABLE}";`));
    assert.match(stateSource, /const database = require\(path\.join\(__dirname, "\.\.\/\.\.\/gameStore"\)\);/);
    const constants = readVendor("services", "structure", "structureConstants.js");
    const sizes = Object.values(STATION_TYPES).map((entry) => entry.structureSize);
    assert.deepEqual(sizes, ["STRUCTURE_SIZE_MEDIUM", "STRUCTURE_SIZE_LARGE", "STRUCTURE_SIZE_EXTRA_LARGE"]);
    for (const [name, size] of [["MEDIUM", sizes[0]], ["LARGE", sizes[1]], ["EXTRA_LARGE", sizes[2]]]) {
      assert.ok(constants.includes(`  ${name}: "${size}",`), size);
    }
    assert.ok(constants.includes(`  CITADEL: "${STATION_FAMILY}",`), STATION_FAMILY);
    const serviceNames = ["DOCKING", "FITTING", "REPAIR", "INSURANCE"];
    assert.equal(STATION_SERVICES.length, serviceNames.length);
    STATION_SERVICES.forEach((id, index) => {
      assert.ok(constants.includes(`  ${serviceNames[index]}: ${id},`), `${serviceNames[index]} ${id}`);
    });
  });
};
