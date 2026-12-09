"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { loadDriver, withStore } = require("../notices/storeHelper");
const { openStore } = require("../../lib/persistence/store");
const { MIGRATIONS, LATEST_SCHEMA_VERSION } = require("../../lib/persistence/migrations");
const { TABLE_POLICY, ACTION } = require("../../lib/persistence/worldReset");
const { createManualClock } = require("../../lib/util/clock");
const { createAdapter } = require("../../lib/adapter");
const { diagnose } = require("../../lib/playerSetup/diagnose");
const { MODS } = require("../../lib/playerSetup/rules");
const { createWelcomeMailer } = require("../../lib/playerSetup/welcome");
const { createClientDataNotice } = require("../../lib/playerSetup/clientDataNotice");
const { CLIENT_DATA_NOTICE_TABLE, WELCOME_TABLE } = require("../../lib/playerSetup/schema");
const { startPlayerSetup } = require("../../lib/playerSetup");
const { formatSetupReply } = require("../../lib/modsHelp");
const { textsOfLang } = require("../../lib/i18n/index");
const { resolveConfig, SCHEMA } = require("../../config");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const MODS_ROOT = path.resolve(MOD_DIR, "..");
const I18N_DIR = path.join(MOD_DIR, "i18n");
const EN = textsOfLang(null, "en");
const T0 = 1760000000000;
const SENDER = 90000001;
const PILOT_A = 91000001;
const PILOT_B = 91000002;
const API = Symbol.for("evejs.customTypes");
const CODE_A = "ct-1a2b3c4d";
const CODE_B = "ct-99887766";
const NEW_KEYS = ["chat.setup.reason.customItemsCode", "chat.setup.fix.customItemsData",
  "chat.setup.fix.customItemsDataNoCode", "mail.clientData.title", "mail.clientData.intro", "mail.clientData.since",
  "mail.clientData.latest", "mail.clientData.part.added", "mail.clientData.part.changed",
  "mail.clientData.part.removed", "mail.clientData.fix", "mail.clientData.footer"];

const dataOf = (code, extra = {}) => Object.freeze({ ok: true, code, packCount: 3, packIDs: ["a", "b", "c"],
  changedAt: null, previous: null, ...extra });

function snapshot(clientData) {
  const configs = {};
  for (const m of MODS) if (m.id !== "livingNewEden") configs[m.id] = { ok: true, values: { enabled: true } };
  configs.shipWing = { ok: true, values: { enabled: true, clientWindowEnabled: true } };
  const out = { loadedDirs: MODS.map((m) => m.id), configs,
    lne: { preset: "recommended", modules: { events: true, sites: true, materialization: true } } };
  if (clientData !== undefined) out.customTypesClientData = clientData;
  return out;
}

function fakeAdapter(online) {
  const mails = [];
  return {
    mails,
    online,
    readPresence: () => ({ ok: true, characters: online.map((characterId) => ({ characterId })) }),
    defaultMailSender: () => ({ ok: true, senderId: SENDER }),
    sendPlayerMail: (spec) => {
      mails.push(spec);
      return { ok: true, messageId: mails.length };
    },
    listLoadedModDirs: () => ({ ok: true, dirs: ["livingNewEden"] }),
    loadModConfig: () => ({ ok: false, reason: "CONFIG_MISSING" }),
  };
}

function spyStore(store, txs) {
  return { ...store, transaction: (name, fn) => {
    txs.push(name);
    return store.transaction(name, fn);
  } };
}

function noticeRows(store) {
  const r = store.transaction("test", (db) => db.prepare(`SELECT character_id, code, sent_at
    FROM ${CLIENT_DATA_NOTICE_TABLE} ORDER BY character_id`).all());
  assert.ok(r.ok, JSON.stringify(r));
  return r.value.map((row) => [Number(row.character_id), String(row.code), Number(row.sent_at)]);
}

function notice(store, adapter, clock, data, settings = {}) {
  return createClientDataNotice({ store, adapter, nowMs: () => clock.now(), pollMs: 30000,
    readClientData: () => data, settingsOf: () => ({ clientDataMailEnabled: true, welcomeMailEnabled: false,
      welcomeDelayMs: 0, clientDataMaxPerPass: 20, ...settings }) });
}

module.exports = ({ test, skip }) => {
  test("PSC1 adapter readCustomTypesClientData: no api = NOT_LOADED, no or malformed clientData = NO_CLIENT_DATA, "
    + "a throwing api = READ_FAILED, a valid record = frozen copy", () => {
    const adapter = createAdapter({ moduleApi: { _cache: {} }, modsRoot: MODS_ROOT });
    const read = (api) => adapter.readCustomTypesClientData(api === undefined ? {} : { [API]: api });
    assert.deepStrictEqual(read(), { ok: false, reason: "NOT_LOADED" });
    assert.deepStrictEqual(read({ version: "1.3.2" }), { ok: false, reason: "NO_CLIENT_DATA" });
    assert.deepStrictEqual(read({ clientData: { code: null, packCount: 2 } }), { ok: false, reason: "NO_CLIENT_DATA" });
    assert.deepStrictEqual(read({ clientData: { code: "ct-XYZ", packCount: 2 } }), { ok: false, reason: "NO_CLIENT_DATA" });
    assert.deepStrictEqual(read({ clientData: { code: CODE_A, packCount: -1 } }), { ok: false, reason: "NO_CLIENT_DATA" });
    const throwing = { get clientData() {
      throw new Error("boom");
    } };
    assert.deepStrictEqual(read(throwing), { ok: false, reason: "READ_FAILED", detail: "boom" });
    const source = { code: CODE_A, packCount: 2, packIDs: ["a", null, "b"], changedAt: "2026-12-06T10:00:00.000Z",
      previous: { code: CODE_B, added: ["b"], removed: [], changed: ["a"] }, fingerprint: "x" };
    const r = read({ clientData: source });
    assert.deepStrictEqual(r, { ok: true, code: CODE_A, packCount: 2, packIDs: ["a", "b"],
      changedAt: "2026-12-06T10:00:00.000Z", previous: { code: CODE_B, added: ["b"], removed: [], changed: ["a"] } });
    assert.ok(Object.isFrozen(r) && Object.isFrozen(r.packIDs) && Object.isFrozen(r.previous)
      && Object.isFrozen(r.previous.added));
  });

  test("PSC2 setup row: Custom Types shows the server code and pack count, a variant without the code when the "
    + "data is missing, no row when Custom Types is off; counts unchanged", () => {
    const base = diagnose(snapshot());
    const withCode = diagnose(snapshot(dataOf(CODE_A)));
    assert.deepStrictEqual(withCode.counts, base.counts);
    const reply = (d) => formatSetupReply(d, { tx: EN, lineBreak: "\n", maxReplyChars: 100000 }).split("\n")
      .filter((l) => l.startsWith("[Custom Types] check"));
    assert.deepStrictEqual(reply(withCode), [`[Custom Types] check - server custom items: 3 packs, code ${CODE_A}. `
      + `How to turn it on: ${EN.t("chat.setup.fix.customItemsData")}`]);
    const missing = reply(diagnose(snapshot({ ok: false, reason: "NOT_LOADED" })));
    assert.deepStrictEqual(missing, [`[Custom Types] check - the server cannot see your client data. How to turn it `
      + `on: ${EN.t("chat.setup.fix.customItemsDataNoCode")}`]);
    assert.deepStrictEqual(reply(base), missing);
    assert.ok(!missing[0].includes("ct-") && missing[0].includes("ApplyClientData.bat"));
    const off = snapshot(dataOf(CODE_A));
    off.configs.customTypes = { ok: true, values: { enabled: false } };
    assert.deepStrictEqual(diagnose(off).rows.filter((r) => r.mod === "customTypes").map((r) => r.reasonKey),
      ["chat.setup.reason.enabledOff"]);
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("client data mail on SQLite", `no SQLite driver: ${driver.detail}`);
    return;
  }

  test("PSC3 client data mail: one mail and one row per character and code, the same code costs no transaction, "
    + "a new code sends again and updates the row, the per-pass cap defers the rest", () => {
    withStore(driver, (opened) => {
      const clock = createManualClock(T0);
      const txs = [];
      const store = spyStore(opened.store, txs);
      const adapter = fakeAdapter([PILOT_A]);
      const changed = dataOf(CODE_A, { changedAt: "2026-12-06T10:00:00.000Z",
        previous: { code: CODE_B, added: ["x"], removed: [], changed: ["y", "z"] } });
      const first = notice(store, adapter, clock, changed);
      first.runPass();
      assert.deepStrictEqual(txs, ["playerSetup.clientDataKnown", "playerSetup.clientDataClaim"]);
      assert.deepStrictEqual(noticeRows(opened.store), [[PILOT_A, CODE_A, T0]]);
      assert.strictEqual(adapter.mails.length, 1);
      const mail = adapter.mails[0];
      assert.deepStrictEqual([mail.senderId, mail.toCharacterId, mail.title],
        [SENDER, PILOT_A, "Custom items changed on this server"]);
      const lines = mail.body.split("<br>");
      assert.strictEqual(lines[0], "The custom items of this server changed on 2026-12-06 10:00 UTC. Server custom "
        + `items now: 3 packs, code ${CODE_A}.`);
      assert.strictEqual(lines[1], "Latest change: new x; changed y, z.");
      assert.ok(lines.includes(EN.t("mail.clientData.fix")) && lines.includes(EN.t("mail.clientData.footer")));

      txs.length = 0;
      first.runPass();
      first.runPass();
      assert.deepStrictEqual([txs, adapter.mails.length], [[], 1], "same code: no read, no claim, no mail");
      first.stop();

      const restarted = notice(store, adapter, clock, dataOf(CODE_A));
      restarted.runPass();
      restarted.runPass();
      assert.deepStrictEqual([txs, adapter.mails.length], [["playerSetup.clientDataKnown"], 1]);
      assert.strictEqual(restarted.getStatus().counters.skippedSame, 1);

      clock.advance(1000);
      txs.length = 0;
      adapter.online.push(PILOT_B);
      const next = notice(store, adapter, clock, dataOf(CODE_B), { clientDataMaxPerPass: 1 });
      next.runPass();
      assert.deepStrictEqual(adapter.mails.map((m) => m.toCharacterId), [PILOT_A, PILOT_A]);
      assert.deepStrictEqual(noticeRows(opened.store), [[PILOT_A, CODE_B, T0 + 1000]]);
      assert.ok(adapter.mails[1].body.startsWith(`The custom items of this server changed. Server custom items now: `
        + `3 packs, code ${CODE_B}.<br><br>`), adapter.mails[1].body);
      assert.deepStrictEqual([next.getStatus().counters.sent, next.getStatus().counters.deferred], [1, 1]);
      next.runPass();
      assert.deepStrictEqual(adapter.mails.map((m) => m.toCharacterId), [PILOT_A, PILOT_A, PILOT_B]);
      next.runPass();
      assert.strictEqual(adapter.mails.length, 3);
    });
  });

  test("PSC4 welcome and client data mail: the welcome claim writes the current code in the same transaction, "
    + "the change mail waits for the welcome and then sends nothing; both start from the setup service", () => {
    withStore(driver, (opened) => {
      const clock = createManualClock(T0);
      const txs = [];
      const store = spyStore(opened.store, txs);
      const adapter = fakeAdapter([PILOT_A]);
      const settings = { welcomeMailEnabled: true, welcomeDelayMs: 0, welcomeMaxPerPass: 20 };
      const n = notice(store, adapter, clock, dataOf(CODE_A), settings);
      n.runPass();
      assert.deepStrictEqual([adapter.mails.length, noticeRows(opened.store), n.getStatus().counters.waitingWelcome],
        [0, [], 1]);
      const w = createWelcomeMailer({ store, adapter, nowMs: () => clock.now(), pollMs: 30000,
        snapshot: () => snapshot(dataOf(CODE_A)), readClientData: () => dataOf(CODE_A),
        settingsOf: () => ({ ...settings, welcomeMailEnabled: true }) });
      txs.length = 0;
      w.runPass();
      assert.deepStrictEqual(txs, ["playerSetup.welcomeKnown", "playerSetup.welcomeClaim"]);
      assert.deepStrictEqual(noticeRows(opened.store), [[PILOT_A, CODE_A, T0]]);
      assert.deepStrictEqual(adapter.mails.map((m) => m.title), ["Living New Eden: what is on in this server"]);
      assert.ok(adapter.mails[0].body.includes(`code ${CODE_A}`), "the welcome mail shows the code");
      n.runPass();
      assert.strictEqual(adapter.mails.length, 1, "no change mail after the welcome");
      assert.strictEqual(n.getStatus().counters.skippedSame, 1);
    });

    withStore(driver, (opened) => {
      const resolved = resolveConfig({ modDir: MOD_DIR, env: {}, settings: {}, envFile: {} });
      const clock = createManualClock(T0);
      const adapter = { ...fakeAdapter([PILOT_B]), readCustomTypesClientData: () => dataOf(CODE_B) };
      const timers = [];
      const lines = [];
      const started = startPlayerSetup({ config: resolved.config, adapter, env: {}, store: opened.store, clock,
        logger: { log: (l) => lines.push(l) }, setTimer: (fn) => {
          timers.push(fn);
          return { cancel() {}, hasRef: () => false };
        } });
      assert.strictEqual(started.ok, true);
      const fireAll = () => {
        for (const fn of timers.splice(0)) fn();
      };
      fireAll();
      clock.advance(60000);
      fireAll();
      fireAll();
      assert.deepStrictEqual(adapter.mails.map((m) => m.toCharacterId), [PILOT_B], "the welcome mail only");
      assert.deepStrictEqual(noticeRows(opened.store), [[PILOT_B, CODE_B, T0 + 60000]]);
      const status = started.playerSetup.getStatus();
      assert.strictEqual(status.clientDataMail.counters.sent, 0);
      started.playerSetup.stop("test");
      const noSeam = startPlayerSetup({ config: resolved.config, adapter: fakeAdapter([]), env: {},
        store: opened.store, clock, logger: { log: (l) => lines.push(l) }, setTimer: () => ({ cancel() {} }) });
      assert.strictEqual(noSeam.playerSetup.getStatus().clientDataMail, null);
      assert.ok(lines.includes("setup: client data mail off - adapter_unavailable"), lines.join("\n"));
      noSeam.playerSetup.stop("test");
    });
  });

  test("PSC5 migration 155 upgrades a database after 154 and keeps the rows on a world reset; config defaults and "
    + "restart texts; new texts in every language with the en placeholders", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-client-data-"));
    const file = path.join(tmp, "world.sqlite");
    const open = (migrations) => {
      const o = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
        busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5, randomSeed: () => 1, migrations });
      assert.ok(o.ok, JSON.stringify(o));
      return o;
    };
    try {
      assert.deepStrictEqual([MIGRATIONS.find((m) => m.version === 155).name,
        TABLE_POLICY[CLIENT_DATA_NOTICE_TABLE], TABLE_POLICY[WELCOME_TABLE]],
      ["client-data-notice", ACTION.KEEP, ACTION.KEEP]);
      open(MIGRATIONS.slice(0, 154)).store.close("upgrade");
      const up = open(MIGRATIONS);
      assert.deepStrictEqual([up.schemaVersion, up.applied], [LATEST_SCHEMA_VERSION, LATEST_SCHEMA_VERSION - 154]);
      const bad = up.store.transaction("test", (db) => db.prepare(`INSERT INTO ${CLIENT_DATA_NOTICE_TABLE}
        (character_id, code, sent_at) VALUES (?, ?, ?)`).run(PILOT_A, "x", 0));
      assert.strictEqual(bad.ok, false, "code length check");
      up.store.close("test");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }

    const ps = resolveConfig({ modDir: MOD_DIR, env: {}, settings: {}, envFile: {} }).config.playerSetup;
    assert.deepStrictEqual([ps.clientDataMailEnabled, ps.clientDataMaxPerPass], [true, 20]);
    const env = resolveConfig({ modDir: MOD_DIR, settings: {}, envFile: {}, env: {
      EVEJS_LNE_PLAYER_SETUP_CLIENT_DATA_MAIL_ENABLED: "0", EVEJS_LNE_PLAYER_SETUP_CLIENT_DATA_MAX_PER_PASS: "5" } })
      .config.playerSetup;
    assert.deepStrictEqual([env.clientDataMailEnabled, env.clientDataMaxPerPass], [false, 5]);
    for (const key of ["playerSetup.clientDataMailEnabled", "playerSetup.clientDataMaxPerPass"]) {
      assert.ok(/needs a restart/.test(SCHEMA.find((row) => row.key === key).origin), key);
    }

    const holes = (text) => (String(text).match(/\{\w+\}/g) || []).sort();
    const en = JSON.parse(fs.readFileSync(path.join(I18N_DIR, "en.json"), "utf8"));
    const langs = fs.readdirSync(I18N_DIR).filter((f) => f.endsWith(".json"));
    assert.strictEqual(langs.length, 9);
    for (const f of langs) {
      const cat = JSON.parse(fs.readFileSync(path.join(I18N_DIR, f), "utf8"));
      for (const key of NEW_KEYS) {
        assert.ok(typeof cat[key] === "string" && cat[key] !== "", `${f} ${key}`);
        assert.deepStrictEqual(holes(cat[key]), holes(en[key]), `${f} ${key}`);
      }
    }
  });
};
