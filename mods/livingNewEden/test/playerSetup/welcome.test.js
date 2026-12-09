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
const { createWelcomeMailer } = require("../../lib/playerSetup/welcome");
const { WELCOME_TABLE } = require("../../lib/playerSetup/schema");
const { MODS } = require("../../lib/playerSetup/rules");
const { startPlayerSetup } = require("../../lib/playerSetup");
const { textsOfLang } = require("../../lib/i18n/index");
const { resolveConfig, SCHEMA } = require("../../config");
const { createLiveApplier, createLiveConfig, APPLY_RESTART } = require("../../lib/modSettings/live");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 1760000000000;
const SENDER = 90000001;
const PILOT_A = 91000001;
const PILOT_B = 91000002;
const PILOT_C = 91000003;
const EN = textsOfLang(null, "en");
const MAX_BODY = 8000;

function snapshot(over = {}) {
  const configs = {};
  for (const m of MODS) if (m.id !== "livingNewEden") configs[m.id] = { ok: true, values: { enabled: true } };
  for (const [id, values] of Object.entries(over.values || {})) configs[id] = { ok: true, values };
  return { loadedDirs: over.loadedDirs || MODS.map((m) => m.id), configs,
    lne: { preset: "recommended", modules: { events: true, sites: true, materialization: true } } };
}

function fakeAdapter(online, opts = {}) {
  const mails = [];
  return {
    mails,
    online,
    readPresence: () => ({ ok: true, characters: online.map((characterId) => ({ characterId })) }),
    defaultMailSender: () => ({ ok: true, senderId: SENDER }),
    sendPlayerMail: (spec) => {
      mails.push(spec);
      return opts.refuse ? { ok: false, reason: "MAIL_REFUSED", definite: false } : { ok: true, messageId: mails.length };
    },
    listLoadedModDirs: () => ({ ok: true, dirs: ["livingNewEden"] }),
    loadModConfig: () => ({ ok: false, reason: "CONFIG_MISSING" }),
  };
}

function rows(store) {
  const r = store.transaction("test", (db) => db.prepare(`SELECT character_id, sent_at, setup_version
    FROM ${WELCOME_TABLE} ORDER BY character_id`).all());
  assert.ok(r.ok, JSON.stringify(r));
  return r.value.map((row) => [Number(row.character_id), Number(row.sent_at), Number(row.setup_version)]);
}

function mailer(store, adapter, clock, snap, settings = {}) {
  return createWelcomeMailer({ store, adapter, nowMs: () => clock.now(), pollMs: 30000, snapshot: () => snap,
    settingsOf: () => ({ welcomeMailEnabled: true, welcomeDelayMs: 60000, welcomeMaxPerPass: 20, ...settings }) });
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  if (!driver.ok) {
    skip("welcome mail on SQLite", `no SQLite driver: ${driver.detail}`);
    return;
  }

  test("welcome-first-login one mail and one row per character after the delay; env-only fixes, wing only when "
    + "loaded, body within the mail limit; over the per-pass cap waits for the next pass", () => {
    withStore(driver, (opened) => {
      const store = opened.store;
      const clock = createManualClock(T0);
      const adapter = fakeAdapter([PILOT_A, PILOT_B]);
      const snap = snapshot({ values: { marketAllRegions: { enabled: false } } });
      const w = mailer(store, adapter, clock, snap, { welcomeMaxPerPass: 1 });
      w.runPass();
      assert.deepStrictEqual([adapter.mails.length, rows(store)], [0, []], "nothing before the delay");
      clock.advance(60000);
      w.runPass();
      assert.deepStrictEqual(rows(store), [[PILOT_A, T0 + 60000, 1]]);
      assert.strictEqual(adapter.mails.length, 1);
      const mail = adapter.mails[0];
      assert.deepStrictEqual([mail.senderId, mail.toCharacterId, mail.title],
        [SENDER, PILOT_A, "Living New Eden: what is on in this server"]);
      assert.ok(mail.body.length <= MAX_BODY, String(mail.body.length));
      const lines = mail.body.split("<br>");
      for (const key of ["mail.welcome.on", "mail.welcome.needsAction", "mail.welcome.commands"]) {
        assert.ok(lines.includes(EN.t(key)), key);
      }
      const envFix = EN.t("chat.setup.fix.envFile", { mod: "Market All Regions", modId: "marketAllRegions" });
      assert.ok(lines.some((l) => l.startsWith("[Market All Regions]") && l.endsWith(envFix)), mail.body);
      assert.ok(!mail.body.includes("!settings"), "no settings chat hint in a mail");
      assert.ok(lines.includes(EN.t("chat.mods.setupLine")));
      assert.ok(lines.some((l) => l.startsWith("!wing - ")), "shipWing loaded");
      assert.strictEqual(w.getStatus().counters.deferred, 1);

      w.runPass();
      assert.deepStrictEqual(rows(store).map((r) => r[0]), [PILOT_A, PILOT_B]);
      assert.deepStrictEqual(adapter.mails.map((m) => m.toCharacterId), [PILOT_A, PILOT_B]);
      assert.deepStrictEqual([w.getStatus().counters.sent, w.getStatus().counters.deferred], [2, 1]);

      const noWing = fakeAdapter([PILOT_C]);
      const w2 = mailer(store, noWing, clock, snapshot({ loadedDirs: ["customTypes"] }), { welcomeDelayMs: 0 });
      w2.runPass();
      assert.strictEqual(noWing.mails.length, 1);
      assert.ok(!noWing.mails[0].body.split("<br>").some((l) => l.startsWith("!wing")), "no shipWing, no !wing");
    });
  });

  test("welcome-once a known character gets no second mail on a new login or after a restart; migration 154 "
    + "upgrades an older database and keeps the rows on a world reset; mail switch and interval apply at restart",
  () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lne-welcome-"));
    const file = path.join(tmp, "world.sqlite");
    const open = (migrations) => {
      const o = openStore({ filePath: file, openDatabase: (f) => new driver.Database(f), exclusiveLock: true,
        busyTimeoutMs: 0, maxRowsPerTransaction: 500, maxWriteMsPerPass: 5, randomSeed: () => 1, migrations });
      assert.ok(o.ok, JSON.stringify(o));
      return o;
    };
    try {
      assert.deepStrictEqual([MIGRATIONS.find((m) => m.version === 154).name, TABLE_POLICY[WELCOME_TABLE]],
        ["player-welcome", ACTION.KEEP]);
      open(MIGRATIONS.slice(0, 153)).store.close("upgrade");
      const resolved = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: tmp } });
      assert.deepStrictEqual(resolved.errors, []);
      const ps = resolved.config.playerSetup;
      assert.deepStrictEqual([ps.welcomeMailEnabled, ps.welcomePollMs, ps.welcomeDelayMs, ps.welcomeMaxPerPass],
        [true, 30000, 60000, 20]);
      const applier = createLiveApplier({ liveConfig: createLiveConfig(resolved.config), globalObj: {} });
      for (const key of ["playerSetup.welcomeMailEnabled", "playerSetup.welcomePollMs"]) {
        assert.strictEqual(applier.applyOf("livingNewEden", key, null), APPLY_RESTART, key);
        assert.ok(/needs a restart/.test(SCHEMA.find((row) => row.key === key).origin), key);
      }
      const clock = createManualClock(T0);
      const boot = (store, adapter, timers) => {
        const started = startPlayerSetup({ config: resolved.config, adapter, env: {}, store, clock,
          setTimer: (fn) => {
            timers.push(fn);
            return { cancel() {}, hasRef: () => false };
          } });
        assert.strictEqual(started.ok, true);
        return started.playerSetup;
      };
      const fire = (timers) => timers.shift()();

      const first = open(MIGRATIONS);
      assert.deepStrictEqual([first.schemaVersion, first.applied], [LATEST_SCHEMA_VERSION, LATEST_SCHEMA_VERSION - 153]);
      const adapter = fakeAdapter([PILOT_A]);
      const timers = [];
      const ps1 = boot(first.store, adapter, timers);
      fire(timers);
      clock.advance(60000);
      fire(timers);
      assert.deepStrictEqual([adapter.mails.length, rows(first.store)], [1, [[PILOT_A, T0 + 60000, 1]]]);
      adapter.online.length = 0;
      fire(timers);
      adapter.online.push(PILOT_A);
      fire(timers);
      clock.advance(60000);
      fire(timers);
      assert.strictEqual(adapter.mails.length, 1, "second login");
      assert.deepStrictEqual(ps1.getStatus().welcome.counters.skippedKnown, 1);
      ps1.stop("restart");
      first.store.close("restart");

      const second = open(MIGRATIONS);
      const again = fakeAdapter([PILOT_A]);
      const timers2 = [];
      const ps2 = boot(second.store, again, timers2);
      fire(timers2);
      clock.advance(60000);
      fire(timers2);
      assert.deepStrictEqual([again.mails.length, ps2.getStatus().welcome.counters.skippedKnown], [0, 1]);
      ps2.stop("test");
      second.store.close("test");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test("welcome-send-failed a refused mail counts sendFailed once and is never retried; a known character costs "
    + "no setup snapshot and no claim, in process no database read, after a restart one read per pass", () => {
    withStore(driver, (opened) => {
      const clock = createManualClock(T0);
      const adapter = fakeAdapter([PILOT_A], { refuse: true });
      const counted = [];
      const txs = [];
      let snapshots = 0;
      const store = { ...opened.store, transaction: (name, fn) => {
        txs.push(name);
        return opened.store.transaction(name, fn);
      } };
      const make = () => createWelcomeMailer({ store, adapter, nowMs: () => clock.now(), pollMs: 30000,
        snapshot: () => {
          snapshots += 1;
          return snapshot();
        }, telemetry: { count: (name, n) => counted.push([name, n]) },
        settingsOf: () => ({ welcomeMailEnabled: true, welcomeDelayMs: 0, welcomeMaxPerPass: 1 }) });
      const w = make();
      w.runPass();
      assert.deepStrictEqual([txs, snapshots], [["playerSetup.welcomeKnown", "playerSetup.welcomeClaim"], 1]);
      txs.length = 0;
      w.runPass();
      adapter.online.length = 0;
      w.runPass();
      adapter.online.push(PILOT_A);
      w.runPass();
      w.runPass();
      assert.deepStrictEqual([txs, snapshots], [[], 1], "known in process: no read, no compose, no claim");
      assert.strictEqual(adapter.mails.length, 1);
      assert.deepStrictEqual(rows(opened.store).map((r) => r[0]), [PILOT_A]);
      const c = w.getStatus().counters;
      assert.deepStrictEqual([c.sent, c.sendFailed, c.skippedKnown], [0, 1, 1]);
      assert.deepStrictEqual(counted, [["welcome.sendFailed", 1], ["welcome.skippedKnown", 1]]);
      w.stop();

      txs.length = 0;
      adapter.online.push(PILOT_B);
      const after = make();
      after.runPass();
      after.runPass();
      assert.deepStrictEqual(txs, ["playerSetup.welcomeKnown", "playerSetup.welcomeClaim"],
        "one read for both, a claim only for the new character");
      assert.deepStrictEqual([snapshots, adapter.mails.map((m) => m.toCharacterId)], [2, [PILOT_A, PILOT_B]]);
      const c2 = after.getStatus().counters;
      assert.deepStrictEqual([c2.skippedKnown, c2.deferred, c2.sendFailed], [1, 0, 1],
        "the known character does not use the per-pass cap");
    });
  });
};
