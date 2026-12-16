"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { diagnose } = require("../../lib/playerSetup/diagnose");
const { MODS } = require("../../lib/playerSetup/rules");
const { logLine } = require("../../lib/playerSetup/format");
const { startPlayerSetup } = require("../../lib/playerSetup");
const { formatSetupReply, startModsHelp } = require("../../lib/modsHelp");
const { createProvider, createReadOnlyProvider } = require("../../lib/modSettings/providers");
const { createAdapter } = require("../../lib/adapter");
const { textsOfLang } = require("../../lib/i18n/index");
const { startModSettings } = require("../../lib/modSettings");
const { resolveConfig } = require("../../config");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const MODS_ROOT = path.resolve(MOD_DIR, "..");
const EN = textsOfLang(null, "en");
const PL = textsOfLang(null, "pl");
const ENV_NAME_RE = /EVEJS_|HOTPATH_/;

function snapshot(over = {}) {
  const configs = {};
  for (const m of MODS) if (m.id !== "livingNewEden") configs[m.id] = { ok: true, values: { enabled: true } };
  configs.shipWing = { ok: true, values: { enabled: true, clientWindowEnabled: true } };
  for (const [id, values] of Object.entries(over.values || {})) {
    configs[id] = { ok: true, values: { ...configs[id].values, ...values } };
  }
  return { loadedDirs: over.loadedDirs || MODS.map((m) => m.id),
    configs, lne: { preset: "recommended", modules: { events: true, sites: true, materialization: true },
      ...(over.lne || {}) } };
}

function needing(d) {
  return d.rows.filter((r) => r.state === "needsAction").map((r) => [r.mod, r.reasonKey, r.fixKey]);
}

module.exports = ({ test }) => {
  test("PS1 all mods on: zero need action, client data rows unknown, ready line, service logs one line", () => {
    const d = diagnose(snapshot());
    assert.deepStrictEqual(d.counts, { on: MODS.length, off: 0, needsAction: 0, notLoaded: 0, unknown: 0 });
    assert.deepStrictEqual(d.rows.filter((r) => r.state === "unknown").map((r) => r.mod),
      ["customTypes", "smbForEveryShip", "shipWing"]);
    assert.strictEqual(logLine(d, { maxItems: 5, tx: EN }), `setup: all ${MODS.length} mods ready`);
    const lines = [];
    const fakeAdapter = { listLoadedModDirs: () => ({ ok: true, dirs: ["livingNewEden"] }),
      loadModConfig: () => ({ ok: false, reason: "CONFIG_MISSING" }) };
    const config = { playerSetup: { enabled: true, logLineEnabled: true, logMaxItems: 5 }, preset: "none",
      modules: { events: { enabled: false } } };
    const started = startPlayerSetup({ config, adapter: fakeAdapter, env: {}, logger: { log: (l) => lines.push(l) } });
    assert.strictEqual(started.ok, true);
    assert.deepStrictEqual(lines, ["setup: 0 on, 1 need action (livingNewEden: nothing of it shows in the game yet) "
      + "- type !mods setup in game"]);
    assert.strictEqual(started.playerSetup.getStatus().setup.counts.needsAction, 1);
    assert.deepStrictEqual(startPlayerSetup({ config: { playerSetup: { enabled: false } }, adapter: fakeAdapter }),
      { ok: false, reason: "disabled_by_config" });
  });

  test("PS2 customTypes loaded and off: needs action with the launcher field, drill flagged, chat in en and pl", () => {
    const d = diagnose(snapshot({ values: { customTypes: { enabled: false } } }));
    assert.deepStrictEqual(needing(d), [
      ["customTypes", "chat.setup.reason.enabledOff", "chat.setup.fix.field"],
      ["smbForEveryShip", "chat.setup.reason.smbRigsNeedCustomTypes", "chat.setup.fix.customTypes"],
      ["planetaryDrill", "chat.setup.reason.drillNeedsCustomTypes", "chat.setup.fix.customTypes"],
    ]);
    assert.strictEqual(d.counts.needsAction, 3);
    assert.strictEqual(logLine(d, { maxItems: 1, tx: EN }), `setup: ${MODS.length - 3} on, 3 need action `
      + "(customTypes: turned off in its settings; +2 more) - type !mods setup in game");
    const en = formatSetupReply(d, { tx: EN, lineBreak: "\n", maxReplyChars: 100000 }).split("\n");
    assert.strictEqual(en[1], "[Custom Types] needs action - turned off in its settings. How to turn it on: in the "
      + "launcher click Configure at Custom Types, turn on \"Custom types and blueprints on the server\" and restart "
      + "the server");
    const pl = formatSetupReply(d, { tx: PL, lineBreak: "\n", maxReplyChars: 100000 });
    assert.ok(pl.includes("[Custom Types] wymaga działania - wyłączony w swoich ustawieniach. Jak włączyć:"), pl);
    assert.ok(!ENV_NAME_RE.test(en.join("\n")) && !ENV_NAME_RE.test(pl));
    const page2 = formatSetupReply(d, { tx: EN, lineBreak: "\n", maxReplyChars: 400, page: 2 });
    assert.ok(page2.startsWith("Mods setup, page 2:"), page2);
  });

  test("PS3 shipWing on without the client window: needs action, !wing named, client data still unknown", () => {
    const d = diagnose(snapshot({ values: { shipWing: { clientWindowEnabled: false } } }));
    assert.deepStrictEqual(needing(d), [["shipWing", "chat.setup.reason.windowOff", "chat.setup.fix.window"]]);
    const line = formatSetupReply(d, { tx: EN, lineBreak: "\n" }).split("\n")[1];
    assert.strictEqual(line, "[Ship Wing] needs action - window off. How to turn it on: !wing works in Local chat; for "
      + "the window click Configure at Ship Wing in the launcher, turn on \"Client window\" and restart the server");
    const off = diagnose(snapshot({ values: { shipWing: { enabled: false, clientWindowEnabled: false } } }));
    assert.deepStrictEqual(needing(off), [["shipWing", "chat.setup.reason.enabledOff", "chat.setup.fix.field"]]);
  });

  test("PS4 LNE preset none with events, sites and live fleets off: needs action; one visible module = on", () => {
    const none = { preset: "none", modules: { events: false, sites: false, materialization: false } };
    const d = diagnose(snapshot({ lne: none }));
    assert.deepStrictEqual(needing(d), [["livingNewEden", "chat.setup.reason.nothingVisible", "chat.setup.fix.preset"]]);
    const fix = formatSetupReply(d, { tx: EN, lineBreak: "\n" }).split("\n")[1];
    assert.ok(fix.includes("set \"Preset\" to \"Recommended\""), fix);
    const sites = diagnose(snapshot({ lne: { ...none, modules: { ...none.modules, sites: true } } }));
    assert.strictEqual(sites.counts.needsAction, 0);
    const notLoaded = diagnose(snapshot({ lne: none, loadedDirs: ["livingNewEden", "customTypes"] }));
    assert.strictEqual(notLoaded.counts.notLoaded, MODS.length - 3, "blueprintDrops is not a launcher mod");
  });

  test("PS5 provider fact: real configs of customTypes, planetaryDrill, smbForEveryShip, shipWing and sharedStorePerfFix give enabled",
    () => {
    const adapter = createAdapter({ moduleApi: { _cache: {} }, modsRoot: MODS_ROOT });
    for (const modId of ["customTypes", "planetaryDrill", "smbForEveryShip", "shipWing"]) {
      const made = createProvider(modId, { adapter, env: {}, config: {}, modDir: MOD_DIR });
      assert.strictEqual(made.ok, true, `${modId}: ${made.reason}`);
      const values = made.provider.current();
      assert.strictEqual(typeof values.enabled, "boolean", modId);
      if (modId === "shipWing") assert.strictEqual(typeof values.clientWindowEnabled, "boolean");
    }
    const sspf = createReadOnlyProvider("sharedStorePerfFix", { adapter, env: {} });
    assert.strictEqual(sspf.ok, true, `sharedStorePerfFix: ${sspf.reason}`);
    assert.strictEqual(typeof sspf.provider.current().enabled, "boolean", "sharedStorePerfFix");
    assert.strictEqual(typeof sspf.provider.set, "undefined", "read only");
    const off = createReadOnlyProvider("sharedStorePerfFix", { adapter, env: { EVEJS_SSPF_ENABLED: "0" } });
    assert.strictEqual(off.provider.current().enabled, false);
  });

  test("PS6 unreadable settings give unknown, never works; mods without settings.json get the .env fix, the !settings fix only for allowed players", () => {
    const base = snapshot();
    const broken = { ...base, configs: { ...base.configs, customTypes: { ok: false, reason: "CONFIG_SHAPE" },
      sharedStorePerfFix: { ok: false, reason: "NO_PROVIDER" } } };
    const d = diagnose(broken);
    const rowsOf = (id) => d.rows.filter((r) => r.mod === id).map((r) => [r.state, r.reasonKey]);
    for (const id of ["customTypes", "sharedStorePerfFix"]) {
      assert.deepStrictEqual(rowsOf(id), [["unknown", "chat.setup.reason.settingsUnreadable"]], id);
    }
    assert.deepStrictEqual(d.counts, { on: MODS.length - 2, off: 0, needsAction: 0, notLoaded: 0, unknown: 2 });
    assert.strictEqual(logLine(d, { maxItems: 5, tx: EN }), `setup: ${MODS.length - 2} on, 0 need action, 2 unknown `
      + "(customTypes: its settings could not be read; sharedStorePerfFix: its settings could not be read) "
      + "- type !mods setup in game");
    const market = diagnose(snapshot({ values: { marketAllRegions: { enabled: false } } }));
    assert.deepStrictEqual(needing(market), [["marketAllRegions", "chat.setup.reason.enabledOff",
      "chat.setup.fix.envFile"]]);
    const text = formatSetupReply(market, { tx: EN, lineBreak: "\n", maxReplyChars: 100000 });
    assert.ok(text.includes("How to turn it on: turn its switch on in the .env file of Market All Regions "
      + "(mods/marketAllRegions/.env), then restart the server"), text);
    assert.ok(!text.includes("!settings") && !text.includes("settings.json") && !ENV_NAME_RE.test(text));
    const asked = [];
    const withChat = formatSetupReply(market, { tx: EN, lineBreak: "\n", maxReplyChars: 100000,
      canUseSettingsChat: (modId) => asked.push(modId) > 0 });
    assert.ok(withChat.includes("type !settings set marketAllRegions enabled true in Local, or turn its switch on in "
      + "the .env file of Market All Regions (mods/marketAllRegions/.env)"), withChat);
    assert.deepStrictEqual(asked, ["marketAllRegions"]);
    const denied = formatSetupReply(market, { tx: EN, lineBreak: "\n", maxReplyChars: 100000,
      canUseSettingsChat: () => false });
    assert.strictEqual(denied, text);
    const lneBase = resolveConfig({ env: {}, settings: {}, envFile: {}, modDir: MOD_DIR }).config;
    const pilot = 90000001;
    const adapter = { listLoadedModDirs: () => ({ ok: true, dirs: ["livingNewEden"] }),
      loadModConfig: () => ({ ok: false, reason: "CONFIG_MISSING" }), installChatCommand: () => ({ ok: true }),
      uninstallChatCommand: () => ({ ok: true }) };
    const started = startModSettings({ config: { ...lneBase, modSettings: { ...lneBase.modSettings, enabled: true,
      mods: "livingNewEden", allowedCharacterIds: `${pilot}` } }, adapter, env: {}, modDir: MOD_DIR,
    logger: { log() {} } });
    assert.strictEqual(started.ok, true, JSON.stringify(started));
    const ms = started.modSettings;
    assert.deepStrictEqual([ms.canUseChat(pilot, "livingNewEden"), ms.canUseChat(pilot + 1, "livingNewEden"),
      ms.canUseChat(pilot, "marketAllRegions")], [true, false, false]);
    ms.stop("test");
    assert.strictEqual(ms.canUseChat(pilot, "livingNewEden"), false);
    let handle = null;
    const helpAdapter = { listLoadedModDirs: () => ({ ok: true, dirs: MODS.map((m) => m.id) }),
      listChatCommands: () => [], installChatCommand: (opts) => { handle = opts.handle; return { ok: true }; } };
    const help = startModsHelp({ config: { ...lneBase, modsHelp: { ...lneBase.modsHelp, enabled: true } },
      adapter: helpAdapter, getPlayerSetup: () => ({ snapshot: () => snapshot({ values: { marketAllRegions:
        { enabled: false } } }) }), getModSettings: () => ({ canUseChat: (id, modId) => id === pilot
        && modId === "marketAllRegions" }) });
    assert.strictEqual(help.ok, true, JSON.stringify(help));
    assert.ok(handle({ characterId: pilot }, "!mods setup", {}).includes("!settings set marketAllRegions"));
    assert.ok(!handle({ characterId: pilot + 1 }, "!mods setup", {}).includes("!settings"));
    const sspfOff = diagnose(snapshot({ values: { sharedStorePerfFix: { enabled: false } } }));
    assert.deepStrictEqual(needing(sspfOff), [["sharedStorePerfFix", "chat.setup.reason.enabledOff",
      "chat.setup.fix.field"]]);
  });

  test("PS7 SMB rigs: needs Custom Types and a seller of the rig blueprints, a leftover mode value changes nothing",
    () => {
    const smbRows = (over) => needing(diagnose(snapshot(over))).filter(([mod]) => mod === "smbForEveryShip");
    const needsCustomTypes = [["smbForEveryShip", "chat.setup.reason.smbRigsNeedCustomTypes",
      "chat.setup.fix.customTypes"]];
    const notSold = [["smbForEveryShip", "chat.setup.reason.smbRigsNotSold", "chat.setup.fix.customTypesMarket"]];
    const marketOff = { shopMarketEnabled: false };
    assert.deepStrictEqual(smbRows({}), [], "Custom Types ready and no market value");
    assert.deepStrictEqual(smbRows({ values: { customTypes: { enabled: false } } }), needsCustomTypes);
    assert.deepStrictEqual(smbRows({ loadedDirs: MODS.map((m) => m.id).filter((id) => id !== "customTypes") }),
      needsCustomTypes, "Custom Types not loaded");
    assert.deepStrictEqual(smbRows({ values: { customTypes: marketOff, smbForEveryShip: { mode: "rig" } } }), notSold);
    assert.deepStrictEqual(smbRows({ values: { customTypes: { ...marketOff, shopEnabled: true } } }), [],
      "the shop contracts sell them");
    for (const [customTypes, expected] of [[{ enabled: false }, needsCustomTypes], [marketOff, notSold]]) {
      assert.deepStrictEqual(smbRows({ values: { customTypes, smbForEveryShip: { mode: "global" } } }), expected,
        JSON.stringify(customTypes));
    }
    const line = formatSetupReply(diagnose(snapshot({ values: { customTypes: marketOff } })),
      { tx: EN, lineBreak: "\n", maxReplyChars: 100000 }).split("\n")[1];
    assert.strictEqual(line, "[SMB Rigs] needs action - nobody sells SMB rig blueprints. How to turn it on: in the "
      + "launcher click Configure at Custom Types, turn on \"Rig blueprints on the market\" and restart the server");
  });

  test("PS8 real Custom Types provider: shop and market values reach the rig-sale rule, which fires and stays silent",
    () => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lne-ps8-"));
    try {
      const real = createAdapter({ moduleApi: { _cache: {} }, modsRoot: MODS_ROOT });
      const adapter = { listLoadedModDirs: () => ({ ok: true, dirs: MODS.map((m) => m.id) }),
        loadModConfig: (dir, opts) => real.loadModConfig(dir, opts) };
      const config = { playerSetup: { enabled: true, logLineEnabled: false, logMaxItems: 5 }, preset: "recommended",
        modules: {} };
      const smbRows = (over) => {
        const env = { EVEJS_DATA_ROOT: dataRoot, EVEJS_CUSTOMTYPES_ENABLED: "1", EVEJS_CUSTOMTYPES_CLEANUP: "0",
          EVEJS_CUSTOMTYPES_SHOP_ENABLED: "0", EVEJS_CUSTOMTYPES_SHOP_MARKET_ENABLED: "1", ...over };
        const started = startPlayerSetup({ config, adapter, env, logger: { log() {} } });
        assert.strictEqual(started.ok, true, JSON.stringify(started));
        const snap = started.playerSetup.snapshot();
        started.playerSetup.stop("test");
        return { values: snap.configs.customTypes.values,
          rows: needing(diagnose(snap)).filter(([mod]) => mod === "smbForEveryShip") };
      };
      const notSold = [["smbForEveryShip", "chat.setup.reason.smbRigsNotSold", "chat.setup.fix.customTypesMarket"]];
      const marketOff = smbRows({ EVEJS_CUSTOMTYPES_SHOP_MARKET_ENABLED: "0" });
      assert.deepStrictEqual([marketOff.values.shopEnabled, marketOff.values.shopMarketEnabled], [false, false]);
      assert.deepStrictEqual(marketOff.rows, notSold);
      const marketOn = smbRows({});
      assert.deepStrictEqual([marketOn.values.shopMarketEnabled, marketOn.rows], [true, []]);
      assert.deepStrictEqual(smbRows({ EVEJS_CUSTOMTYPES_SHOP_MARKET_ENABLED: "0", EVEJS_CUSTOMTYPES_SHOP_ENABLED: "1" })
        .rows, [], "the shop contracts sell them");
      assert.deepStrictEqual(smbRows({ EVEJS_CUSTOMTYPES_SHOP_MARKET_ENABLED: "0", EVEJS_SMB_MODE: "global" }).rows,
        notSold, "a leftover mode key is ignored");
      fs.mkdirSync(path.join(dataRoot, "mods", "customTypes"), { recursive: true });
      fs.writeFileSync(path.join(dataRoot, "mods", "customTypes", "settings.override.json"),
        JSON.stringify({ schemaVersion: 1, revision: 1, values: { enabled: false } }));
      assert.deepStrictEqual(smbRows({ EVEJS_CUSTOMTYPES_SHOP_MARKET_ENABLED: "0" }).rows,
        [["smbForEveryShip", "chat.setup.reason.smbRigsNeedCustomTypes", "chat.setup.fix.customTypes"]],
        "the override layer turns Custom Types off before the environment");
      const provider = createProvider("customTypes", { adapter: real, env: { EVEJS_DATA_ROOT: dataRoot } }).provider;
      assert.deepStrictEqual(provider.rows().map((r) => r.key), ["enabled", "cleanup"], "the panel rows stay the same");
      assert.ok(!Object.prototype.hasOwnProperty.call(provider.current(), "shopMarketEnabled"));
    } finally {
      fs.rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  test("PS9 outlands without blueprintResearch needs action with the launcher hint; with both it is on", () => {
    const rule = [["outlands", "chat.setup.reason.outlandsNeedsBlueprintResearch", "chat.setup.fix.blueprintResearch"]];
    const withoutBpr = MODS.map((m) => m.id).filter((id) => id !== "blueprintResearch");
    assert.deepStrictEqual(needing(diagnose(snapshot({ loadedDirs: withoutBpr }))), rule);
    assert.deepStrictEqual(needing(diagnose(snapshot({ values: { blueprintResearch: { enabled: false } } })))
      .filter(([mod]) => mod === "outlands"), rule);
    const both = diagnose(snapshot());
    assert.deepStrictEqual(needing(both), []);
    assert.ok(both.rows.some((r) => r.mod === "outlands" && r.state === "on"));
    assert.ok(both.rows.some((r) => r.mod === "blueprintResearch" && r.state === "on"));
    const noOutlands = MODS.map((m) => m.id).filter((id) => id !== "outlands" && id !== "blueprintResearch");
    assert.deepStrictEqual(needing(diagnose(snapshot({ loadedDirs: noOutlands }))), []);
    const line = formatSetupReply(diagnose(snapshot({ loadedDirs: withoutBpr })),
      { tx: EN, lineBreak: "\n", maxReplyChars: 100000 }).split("\n")[1];
    assert.strictEqual(line, "[Outlands] needs action - the starter blueprints and the Codex need Blueprint Research. "
      + "How to turn it on: turn on Blueprint Research in the launcher (Mods) and restart the server");
    for (const lang of ["de", "fr", "ja", "ko", "nl", "pl", "ru", "zh_CN"]) {
      const tx = textsOfLang(null, lang);
      for (const key of [rule[0][1], rule[0][2]]) {
        const text = tx.t(key);
        assert.ok(typeof text === "string" && text !== key && text !== EN.t(key), `${lang} ${key}`);
      }
    }
  });

  test("PS10 spec config reader: values of DEFAULTS keys from loadConfig, missing loadConfig is CONFIG_SHAPE, real "
    + "outlands and blueprintResearch configs read", () => {
    const { createSpecConfigReader } = require("../../lib/modSettings/providers/specConfigReader");
    const seen = [];
    const exportsOk = { DEFAULTS: { enabled: true, starterKitEnabled: true },
      loadConfig: (opts) => { seen.push(opts); return { settings: { enabled: false, starterKitEnabled: true, extra: 1 },
        warnings: ["ignored"] }; } };
    const made = createSpecConfigReader("outlands", { loaded: { ok: true, exports: exportsOk, modDir: "/x" },
      env: { A: "1" } });
    assert.strictEqual(made.ok, true);
    assert.deepStrictEqual(made.provider.current(), { enabled: false, starterKitEnabled: true });
    assert.strictEqual(made.provider.readOnly, true);
    assert.deepStrictEqual(seen, [{ env: { A: "1" }, modDir: "/x" }]);
    assert.deepStrictEqual(createSpecConfigReader("outlands", { loaded: { ok: true, exports: { DEFAULTS: {} } } }),
      { ok: false, reason: "CONFIG_SHAPE" });
    const fakeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lne-ps10-"));
    try {
      fs.mkdirSync(path.join(fakeRoot, "outlands"));
      fs.writeFileSync(path.join(fakeRoot, "outlands", "config.js"),
        "\"use strict\";\nmodule.exports = { DEFAULTS: { enabled: true } };\n");
      const shapeAdapter = createAdapter({ moduleApi: { _cache: {} }, modsRoot: fakeRoot });
      assert.deepStrictEqual(createReadOnlyProvider("outlands", { adapter: shapeAdapter, env: {} }),
        { ok: false, reason: "CONFIG_SHAPE" });
      const adapter = createAdapter({ moduleApi: { _cache: {} }, modsRoot: MODS_ROOT });
      for (const modId of ["outlands", "blueprintResearch"]) {
        const real = createReadOnlyProvider(modId, { adapter, env: { EVEJS_DATA_ROOT: fakeRoot } });
        assert.strictEqual(real.ok, true, `${modId}: ${real.reason}`);
        assert.strictEqual(typeof real.provider.current().enabled, "boolean", modId);
      }
    } finally {
      fs.rmSync(fakeRoot, { recursive: true, force: true });
    }
  });
};
