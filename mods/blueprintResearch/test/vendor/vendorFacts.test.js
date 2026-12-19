"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");
const { createChatHook } = require("../../lib/adapter/chatHook");
const { COMMAND } = require("../../lib/service/chatCommands");
const { SUPPRESSORS } = require("../../lib/adapter/dropsMailbox");
const { WRAPPED: LOOT_WRAPPED } = require("../../lib/adapter/lootHook");
const { WRAPPED: WRECK_WRAPPED } = require("../../lib/adapter/wreckHook");
const { sha256, SEAM_FUNCTION, SEAM_CALL } = require("../../lib/adapter/handshakeHook");
const { DESTROY_REASON } = require("../../lib/adapter/itemAccess");
const { SCENE_MODULE } = require("../../lib/adapter/usageHook");
const loader = require("../../loader");
const { DEFAULTS } = require("../../config");
const { rowsFromGame } = require("../../lib/adapter/catalogSource");
const { buildCatalog } = require("../../lib/core/catalog");
const { SERVER_SRC, tempDir, removeDir } = require("../helpers");
const { ITEM_STORE, createItemStoreWorld } = require("./itemStoreWorld");

function readVendor(...parts) {
  return fs.readFileSync(path.join(SERVER_SRC, ...parts), "utf8");
}

function readSceneMethods() {
  return readVendor("space", "runtime", "scene", "modules.js");
}

function checkUsageSeams() {
  const modulesSource = readSceneMethods();
  assert.match(modulesSource, /startedAtMs: now,/);
  assert.match(modulesSource, /success: true,\s*data: \{\s*entity,\s*effectState,/);
  assert.match(modulesSource, /return this\.cancelStargateJumpCloakAfterCommand\(session, \{\s*success: true,/);
  assert.match(readVendor("space", "runtime", "scene", "tick.js"), /effectState\.startedAtMs = cycleBoundaryMs;/);
  const runtimeSource = readVendor("space", "runtime.js");
  assert.match(runtimeSource, /require\("\.\/runtime\/scene\/modules"\)/);
  assert.match(runtimeSource, /Object\.defineProperty\(SolarSystemScene\.prototype, methodName, \{[\s\S]{0,120}writable: true,/);
  const achievement = readVendor("services", "achievement", "sources", "moduleEffects.js");
  assert.match(achievement, /nativeNpcOccupied/);
  assert.match(achievement, /npcEntityType/);
  assert.ok(GAME_MODULES.some((entry) => entry.path === SCENE_MODULE), "GAME_MODULES has the scene");
  for (const dir of ["space", "services"]) {
    for (const file of fs.readdirSync(path.join(SERVER_SRC, dir), { recursive: true })) {
      if (!String(file).endsWith(".js")) continue;
      const source = readVendor(dir, String(file));
      assert.doesNotMatch(source, /\{[^}]*\bactivateGenericModule\b[^}]*\}\s*=/, `${dir}/${file}`);
      assert.doesNotMatch(source, /activateGenericModule\.bind\(/, `${dir}/${file}`);
    }
  }
}

async function checkLoaderMailbox() {
  const root = tempDir("mailbox");
  try {
    const world = { database: { _processRole: "world" } };
    const modules = {
      "/srv/space/npc/npcLoot": { rollNpcLootEntries: () => [{ typeID: 34 }] },
      "/srv/space/npc/nativeNpcWreckService": { destroyNativeNpcEntityWithWreck: () => ({ success: true }) },
      "/srv/bootstrap": { bootWorld: async () => world, PRODUCTION_STAGES: {} },
    };
    const moduleApi = { _load: (request) => modules[request], _cache: {}, _resolveFilename: (request) => request };
    const globalObj = {};
    const lines = [];
    const logger = { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} };
    const installed = loader.install({ settings: { ...DEFAULTS }, dataDir: root, moduleApi, globalObj, logger,
      env: { EVEJS_GAMESTORE_OWNER_ROLE: "world" }, isMainThread: true });
    assert.equal(installed.ok, true);
    assert.equal(globalObj[SUPPRESSORS] instanceof Set, true);
    assert.deepEqual([...globalObj[SUPPRESSORS]], ["blueprintResearch"]);
    const parent = { filename: "/srv/x.js" };
    const loot = moduleApi._load("/srv/space/npc/npcLoot", parent);
    assert.equal(loot.rollNpcLootEntries[LOOT_WRAPPED], true);
    assert.deepEqual(loot.rollNpcLootEntries(null, {}), [{ typeID: 34 }]);
    const wrecks = moduleApi._load("/srv/space/npc/nativeNpcWreckService", parent);
    assert.equal(wrecks.destroyNativeNpcEntityWithWreck[WRECK_WRAPPED], true);
    assert.deepEqual(wrecks.destroyNativeNpcEntityWithWreck(1, { itemID: 2 }, {}), { success: true });
    await moduleApi._load("/srv/bootstrap", parent).bootWorld();
    await Promise.resolve();
    assert.equal(globalObj[SUPPRESSORS].has("blueprintResearch"), false, lines.join("\n"));

    const off = {};
    const offInstall = loader.install({ settings: { ...DEFAULTS, discoveryEnabled: false }, dataDir: root,
      moduleApi: { _load: () => ({}), _cache: {} }, globalObj: off, logger, env: {}, isMainThread: true });
    assert.equal(offInstall.ok, true);
    assert.equal(off[SUPPRESSORS], undefined);
  } finally {
    removeDir(root);
  }
}

async function checkMailboxLeftWithoutStart() {
  const root = tempDir("mailbox-drift");
  try {
    const bootstraps = [
      { PRODUCTION_STAGES: {} },
      { bootWorld: async () => { throw new Error("boot broke"); }, PRODUCTION_STAGES: {} },
      { bootWorld: () => null, PRODUCTION_STAGES: {} },
    ];
    for (const bootstrap of bootstraps) {
      const moduleApi = { _load: () => bootstrap, _cache: {}, _resolveFilename: (request) => request };
      const globalObj = {};
      const lines = [];
      const logger = { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} };
      const installed = loader.install({ settings: { ...DEFAULTS }, dataDir: root, moduleApi, globalObj, logger,
        env: { EVEJS_GAMESTORE_OWNER_ROLE: "world" }, isMainThread: true });
      assert.equal(installed.ok, true);
      assert.equal(globalObj[SUPPRESSORS].has("blueprintResearch"), true);
      const loaded = moduleApi._load("/srv/bootstrap", { filename: "/srv/index.js" });
      if (typeof loaded.bootWorld === "function") {
        await Promise.resolve(loaded.bootWorld()).catch(() => {});
        await Promise.resolve();
      }
      assert.equal(globalObj[SUPPRESSORS].has("blueprintResearch"), false, lines.join("\n"));
    }
  } finally {
    removeDir(root);
  }
}

const LONGEST_RECEIPT_KEY = "blueprintResearch:bpo:2147483647:2147483647";

function exportsBlockOf(source) {
  const at = source.lastIndexOf("module.exports = ");
  assert.ok(at >= 0, "module.exports missing");
  return source.slice(at);
}

module.exports = ({ test }) => {
  test("vendor facts", async () => {
    for (const entry of GAME_MODULES) {
      const file = path.join(SERVER_SRC, `${entry.path}.js`);
      assert.ok(fs.existsSync(file), `${entry.path}.js missing`);
      const source = fs.readFileSync(file, "utf8");
      const exportsBlock = exportsBlockOf(source);
      for (const symbol of entry.symbols) {
        if (symbol.kind === "moduleClass") {
          assert.match(source, new RegExp(`\\nclass ${symbol.name} \\{`), `${entry.path}: class ${symbol.name}`);
          assert.match(exportsBlock, new RegExp(`^module\\.exports = ${symbol.name};`), `${entry.path}: export`);
          continue;
        }
        if (symbol.kind === "prototypeMethod") {
          const classBody = source.slice(source.indexOf(`class ${symbol.cls} {`));
          assert.ok(classBody.length < source.length, `${entry.path}: class ${symbol.cls}`);
          const methodTable = entry.path === SCENE_MODULE ? readSceneMethods() : classBody;
          assert.match(methodTable, new RegExp(`\\n {0,2}(async )?${symbol.name}\\(`), `${entry.path}: ${symbol.name}(`);
          assert.match(exportsBlock, new RegExp(`\\b${symbol.cls}\\b`), `${entry.path}: export ${symbol.cls}`);
          continue;
        }
        if (symbol.kind === "property") {
          assert.match(source, new RegExp(`\\nconst ${symbol.name} = `), `${entry.path}: const ${symbol.name}`);
          assert.match(exportsBlock, new RegExp(`\\b${symbol.name}\\b`), `${entry.path}: export ${symbol.name}`);
          continue;
        }
        assert.match(source, new RegExp(`function ${symbol.name}\\(`), `${entry.path}: function ${symbol.name}(`);
        assert.match(exportsBlock, new RegExp(`\\b${symbol.name}\\b`), `${entry.path}: export ${symbol.name}`);
      }
    }

    const scannerSource = fs.readFileSync(path.join(SERVER_SRC, "space", "modules", "scannerModuleRuntime.js"), "utf8");
    assert.match(scannerSource, /const SCAN_KIND_SHIP = "ship";/);
    assert.match(exportsBlockOf(scannerSource), /\bSCAN_KIND_SHIP\b/);
    assert.match(scannerSource, /payload = \[scannedShipID, capacitorCharge, capacitorCapacity, rows\]/);
    const tickSource = fs.readFileSync(path.join(SERVER_SRC, "space", "runtime", "scene", "tick.js"), "utf8");
    assert.match(tickSource, /scannerModuleRuntime\.executeScannerCycle\(/);
    for (const consumer of [["space", "runtime", "scene", "tick.js"], ["space", "runtime", "scene", "modules.js"],
      ["space", "runtime.js"]]) {
      const source = fs.readFileSync(path.join(SERVER_SRC, ...consumer), "utf8");
      assert.doesNotMatch(source, /\{[^}]*\bexecuteScannerCycle\b[^}]*\}\s*=\s*require/, consumer.join("/"));
    }

    const redeemTokens = require(path.join(SERVER_SRC, "services", "newEdenStore", "rewardRedeemTokens.js"));
    assert.equal(redeemTokens.RECEIPT_KEY_PATTERN.test(LONGEST_RECEIPT_KEY), true);

    const baseCalls = [];
    const chatRuntime = { broadcastLocalMessage(session, message) {
      baseCalls.push(message);
      return { entry: { message } };
    } };
    const foreignBase = chatRuntime.broadcastLocalMessage;
    const foreign = function shipWingChat(session, message) {
      if (/^!wing/.test(String(message))) throw new Error("wing reply");
      return foreignBase.apply(this, arguments);
    };
    foreign[Symbol.for("shipWing.chat")] = true;
    chatRuntime.broadcastLocalMessage = foreign;

    const hook = createChatHook({ chatRuntimeExports: chatRuntime, match: (m) => COMMAND.test(m),
      handle: () => "blueprintResearch reply" });
    assert.deepEqual(hook.install(), { ok: true });
    assert.equal(chatRuntime.broadcastLocalMessage[Symbol.for("shipWing.chat")], true);
    const session = { characterID: 1 };
    assert.deepEqual(chatRuntime.broadcastLocalMessage(session, "hello"), { entry: { message: "hello" } });
    assert.deepEqual(baseCalls, ["hello"]);
    assert.throws(() => chatRuntime.broadcastLocalMessage(session, "!wing status"), /wing reply/);
    assert.throws(() => chatRuntime.broadcastLocalMessage(session, "!bpr status"), /blueprintResearch reply/);
    assert.deepEqual(baseCalls, ["hello"]);
    hook.uninstall();
    assert.equal(chatRuntime.broadcastLocalMessage, foreign);

    const wreckSource = readVendor("space", "npc", "nativeNpcWreckService.js");
    assert.match(wreckSource,
      /\{[^}]*\brollNpcLootEntries\b[^}]*\}\s*=\s*require\(path\.join\(__dirname, "\.\/npcLoot"\)\)/);
    assert.match(wreckSource, /const rolledLootEntries = rollNpcLootEntries\(lootTable, \{/);
    assert.match(wreckSource, /options\.ownerCharacterID \|\| options\.characterID \|\| options\.killerCharacterID/);
    assert.match(wreckSource,
      /lootEntry\.blueprintStates && lootEntry\.blueprintStates\[index\] \|\| lootEntry\.blueprintState/);
    const destroySource = readVendor("space", "shipDestruction.js");
    const destroyBody = destroySource.slice(destroySource.indexOf("function destroyShipEntityWithWreck("));
    assert.match(destroyBody.slice(0, 400),
      /destroyNativeNpcEntityWithWreck,\s*\} = require\(path\.join\(__dirname, "\.\/npc\/nativeNpcWreckService"\)\)/);
    const deathSource = readVendor("space", "npc", "nativeNpcDeathWrecks.js");
    assert.match(deathSource, /wreck: \{ \.\.\.clone\(wreck\), nativeDeathEntityID: record\.entityID \}/);
    assert.match(deathSource,
      /return \{ success: true, pendingCleanup: !result\.success, data: \{\s*wreck: plan\.wreck,/);

    const typeRegistrySource = readVendor("services", "inventory", "itemTypeRegistry.js");
    const normalizeBody = typeRegistrySource.slice(typeRegistrySource.indexOf("function normalizeEntry("),
      typeRegistrySource.indexOf("function addEntry("));
    assert.match(normalizeBody, /\n {4}graphicID: Number\.isFinite\(Number\(entry\.graphicID\)\) \? Number\(entry\.graphicID\) : null,/);
    assert.match(typeRegistrySource, /function resolveItemByTypeID\(typeID\) \{[\s\S]{0,300}byTypeID\.get\(/);
    assert.match(readVendor("services", "inventory", "wreckRadius.js"), /itemType && itemType\.graphicID/);

    const rewardState = require(path.join(SERVER_SRC, "services", "inventory", "blueprintRewardState.js"));
    assert.deepEqual(rewardState.buildBlueprintCopyState({ runsRemaining: 10 }),
      { original: false, runsRemaining: 10, materialEfficiency: 0, timeEfficiency: 0, jobID: null });
    assert.throws(() => rewardState.buildBlueprintCopyState({}), /BLUEPRINT_LOOT_RUNS_REQUIRED/);

    const daemonClient = require(path.join(SERVER_SRC, "services", "market", "marketDaemonClient.js"));
    assert.equal(typeof daemonClient.MarketDaemonClient, "function");
    assert.equal(typeof daemonClient.MarketDaemonClient.prototype.call, "function");
    assert.equal(daemonClient.marketDaemonClient instanceof daemonClient.MarketDaemonClient, true);
    const proxySource = readVendor("services", "market", "marketProxyService.js");
    for (const owner of ["async function matchSellOrdersForBuyer(", "async function matchBuyOrdersForSeller(",
      "async Handle_GetOrders("]) {
      const at = proxySource.indexOf(owner);
      assert.ok(at >= 0, owner);
      const next = proxySource.slice(at + owner.length).search(/\n {0,2}(async )?(function )?\w+\(/);
      const body = proxySource.slice(at, next < 0 ? undefined : at + owner.length + next);
      assert.match(body, /marketDaemonClient\.call\("GetOrders", \{/, owner);
    }
    const rustFile = path.join(SERVER_SRC, "..", "..", "externalservices", "market-server", "crates", "market-common",
      "src", "lib.rs");
    if (fs.existsSync(rustFile)) {
      const seedBase = fs.readFileSync(rustFile, "utf8").match(/const SEED_SELL_ORDER_ID_BASE: i64 = ([\d_]+);/);
      assert.ok(seedBase, "SEED_SELL_ORDER_ID_BASE");
      assert.equal(seedBase[1].replace(/_/g, ""), DEFAULTS.marketSeedOrderIdMin);
    } else {
      console.log("SKIP vendor facts: market-common/src/lib.rs not found");
    }

    const industryRequire = /const \{[^}]*\}\s*=\s*require\(path\.join\(__dirname, "\.\/industryRuntimeState"\)\)/;
    for (const [file, symbol] of [["industryManagerService.js", "deliverIndustryJob"],
      ["industryChatCommands.js", "deliverManufacturingJob"]]) {
      const block = readVendor("services", "industry", file).match(industryRequire);
      assert.ok(block, `${file}: destructured require of industryRuntimeState`);
      assert.match(block[0], new RegExp(`\\b${symbol}\\b`), `${file}: ${symbol}`);
    }
    const industrySource = readVendor("services", "industry", "industryRuntimeState.js");
    assert.match(industrySource, /return \{\s*success: true,\s*data: getJobByID\(currentJob\.jobID\),\s*\};/);
    assert.match(industrySource,
      /function deliverManufacturingJob\(session, jobID\) \{\s*return deliverIndustryJob\(/);
    assert.match(proxySource,
      /const marketItemCustody = require\(path\.join\(\s*__dirname,\s*"\.\.\/inventory\/marketItemCustody"/);
    const grantCall = proxySource.slice(proxySource.indexOf("marketItemCustody.grantSeedItem({"));
    assert.ok(grantCall.length < proxySource.length, "marketItemCustody.grantSeedItem({");
    assert.match(grantCall.slice(0, grantCall.indexOf("});")), /idempotencyKey: options\.idempotencyKey,/);
    assert.doesNotMatch(proxySource, /\{[^}]*\bgrantSeedItem\b[^}]*\}\s*=\s*require/);

    const handshakeSource = readVendor("network", "tcp", "handshake.js");
    assert.ok(DEFAULTS.clientHandshakeHashes.includes(sha256(handshakeSource)),
      `clientHandshakeHashes misses ${sha256(handshakeSource)}`);
    assert.ok(handshakeSource.includes(SEAM_FUNCTION) && handshakeSource.includes(SEAM_CALL));
    assert.match(readVendor("network", "clientSession.js"), /this\.clientID = handshakeData\.clientId \|\| 0;/);

    const custodySource = readVendor("services", "inventory", "itemCustody.js");
    const durableAt = custodySource.indexOf("const DURABLE_LOCAL_MOVE_REASONS = new Set([");
    assert.ok(durableAt >= 0, "DURABLE_LOCAL_MOVE_REASONS");
    const durableSet = custodySource.slice(durableAt, custodySource.indexOf("]);", durableAt));
    assert.match(durableSet, new RegExp(`CUSTODY_REASON\\.${DESTROY_REASON},`));
    assert.match(custodySource, new RegExp(`\\n  ${DESTROY_REASON}: "`));
    assert.match(custodySource, /\n {2}void\(\) \{|\n {2}void: /);

    checkUsageSeams();
    await checkLoaderMailbox();
  });

  test("mailbox left when blueprintResearch cannot start", checkMailboxLeftWithoutStart);

  test("reaction formula product comes from the reaction activity", checkReactionFormula);

  test("custody removal takes part of a hangar stack and keeps the item", checkPartialStack);
};

function checkPartialStack() {
  const custodySource = readVendor("services", "inventory", "itemCustody.js");
  assert.match(custodySource, /toKind === CUSTODY_REF_KIND\.VOID\) \{\s*return "local-remove";/);
  assert.match(custodySource,
    /itemStore\.consumeInventoryItemQuantityIdempotent\(\s*command\.itemSpec\.itemID,\s*command\.itemSpec\.quantity,/);
  const file = path.join(SERVER_SRC, ...ITEM_STORE.split("/"));
  if (!fs.existsSync(file)) return { skip: "itemStore.js not found" };
  const rows = { 7001: { itemID: 7001, typeID: 34, groupID: 18, categoryID: 4, ownerID: 90000001, locationID: 60003760,
    flagID: 4, singleton: 0, quantity: 100, stacksize: 100, itemName: "Tritanium", customInfo: "" } };
  const world = createItemStoreWorld(SERVER_SRC, rows);
  const result = world.itemStore.consumeInventoryItemQuantity(7001, 20);
  assert.equal(result.success, true, String(result.errorMsg));
  const kept = world.itemStore.findItemById(7001);
  assert.deepEqual([kept.itemID, kept.stacksize, kept.locationID, kept.flagID], [7001, 80, 60003760, 4]);
  assert.equal(world.itemStore.consumeInventoryItemQuantity(7001, 81).errorMsg, "INSUFFICIENT_ITEMS");
  assert.equal(world.itemStore.consumeInventoryItemQuantity(7001, 80).success, true);
  assert.equal(world.itemStore.findItemById(7001), null);
  return undefined;
}

function checkReactionFormula() {
  const generatorFile = path.join(SERVER_SRC, "..", "..", "tools", "DatabaseCreator", "database-creator.js");
  if (fs.existsSync(generatorFile)) {
    const generator = fs.readFileSync(generatorFile, "utf8");
    assert.match(generator, /const manufacturing = row\.activities && row\.activities\.manufacturing;/);
    assert.match(generator, /productTypeID: product \? toInt\(product\.typeID\) : 0,/);
    assert.match(generator, /activities: row\.activities \|\| \{\},/);
  }
  const redeemSource = readVendor("services", "newEdenStore", "rewardRedeemTokens.js");
  const grantAt = redeemSource.indexOf("function grantOnce(");
  assert.ok(grantAt >= 0, "grantOnce");
  const grantBody = redeemSource.slice(grantAt, redeemSource.indexOf("\nfunction ", grantAt + 1));
  assert.doesNotMatch(grantBody, /categoryID|groupID|isBlueprint/);

  const rewardState = require(path.join(SERVER_SRC, "services", "inventory", "blueprintRewardState.js"));
  const sdeFile = path.join(SERVER_SRC, "..", "..", "_local", "sde", "eve-online-static-data-3724492-jsonl",
    "blueprints.jsonl");
  if (!fs.existsSync(sdeFile)) return { skip: "SDE blueprints.jsonl not found" };
  const line = fs.readFileSync(sdeFile, "utf8").split("\n").find((text) => text.startsWith("{\"_key\": 45732,"));
  if (!line) return { skip: "SDE blueprint 45732 not found" };
  const sde = JSON.parse(line);
  assert.equal(sde.activities.manufacturing, undefined);
  const definition = { blueprintTypeID: 45732, productTypeID: 0, maxProductionLimit: sde.maxProductionLimit,
    activities: sde.activities };
  const types = new Map([
    [45732, { typeID: 45732, name: "Test Reaction Formula", groupID: 1888, categoryID: 9, published: true }],
    [16672, { typeID: 16672, name: "Test Reaction Product", groupID: 429, categoryID: 4, basePrice: 0 }],
  ]);
  const rows = rowsFromGame({ listBlueprintDefinitions: () => [definition],
    resolveItemByTypeID: (typeId) => types.get(typeId) || null,
    isBlueprintCopyRewardType: rewardState.isBlueprintCopyRewardType });
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.productTypeId, 16672);
  assert.equal(row.outputPerRun, 20);
  assert.equal(row.reaction, true);
  assert.equal(row.activity, "reaction");
  assert.equal(row.copyable, false);
  assert.deepEqual(row.materials, [{ typeId: 16657, quantity: 100 }, { typeId: 16661, quantity: 100 }]);
  const catalog = buildCatalog(rows, { ...DEFAULTS, reactionFormulasEnabled: true });
  assert.equal(catalog.byProduct(16672).blueprintTypeId, 45732);
  assert.equal(catalog.byProduct(16672).reaction, true);
  assert.equal(buildCatalog(rows, { ...DEFAULTS, reactionFormulasEnabled: false }).size, 0);
  return undefined;
}
