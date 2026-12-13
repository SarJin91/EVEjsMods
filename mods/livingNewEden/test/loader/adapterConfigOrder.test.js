"use strict";

const assert = require("node:assert");
const path = require("node:path");

const fp = require("../../lib/adapter/factionProfiles");
const loader = require("../../loader");

const CATALOG = path.join(path.sep, "x", "server", "src", "space", "npc", "capitals", "capitalNpcCatalog");
const PARENT_NPC = { filename: path.join(path.sep, "x", "server", "src", "space", "npc", "npcData.js") };

module.exports = ({ test }) => {
  test("adapter created by a catalog hook before boot reads the config set later", () => {
    const logger = { log: () => {}, logError: () => {}, debug: () => {} };
    const catalogExports = { getCapitalNpcGeneratedRows: () => [] };
    const moduleApi = { _cache: {}, _load: (request) => (request === CATALOG ? catalogExports : {}) };
    const bootConfig = { enabled: true, debug: false, dataDir: "/x",
      modules: { materialization: { enabled: false } },
      materialization: { capitalLiveEnabled: false, factionProfilesEnabled: true },
      factionPos: { enabled: true }, trade: { contractSkillsEnabled: false } };
    const ctx = { state: {}, logger, moduleApi, config: null,
      loadConfig: () => ({ ok: true, sources: {}, warnings: [], errors: [], config: bootConfig }) };
    fp._resetForTest();
    try {
      loader.installModuleHook(moduleApi, loader.buildHooks(ctx), logger);
      moduleApi._load(CATALOG, PARENT_NPC);
      catalogExports.getCapitalNpcGeneratedRows("npcProfiles");
      const adapter = ctx.adapterInstance;
      assert.ok(adapter, "catalog build creates the adapter before boot");
      assert.strictEqual(adapter.factionPosSeams().detail, "disabled_by_config", "no config yet");

      ctx.config = bootConfig;
      assert.notStrictEqual(adapter.factionPosSeams().detail, "disabled_by_config");
      assert.deepStrictEqual(adapter.ensureContractSkills(90000001), { ok: false, reason: "DISABLED" });
      assert.strictEqual(ctx.adapterInstance, adapter, "no second adapter");
    } finally {
      fp._resetForTest();
    }
  });
};
