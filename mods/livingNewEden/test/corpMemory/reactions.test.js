"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const config = require("../_support/configCache");
const { reactionSettingsOf } = require("../../lib/corpMemory/reactionRules");
const { findCompose } = require("../config/composeKeys.test");

const { startCorpMemoryReactions, createUnavailableCorpMemoryReactions,
  CORP_MEMORY_REACTIONS_METHODS } = require("../../lib/corpMemory");
const { CORP_NAME_FALLBACK, REACTION_COUNTER_NAMES } = require("../../lib/corpMemory/schema");
const { VIEW_ID, VIEW_ORDER } = require("../../lib/corpMemory/view");
const { createJournal } = require("../../lib/persistence/journal");
const { createNoticeRepository } = require("../../lib/notices/repository");
const { loadDriver, withStore } = require("../notices/storeHelper");

const T0 = 1760000000000;
const C1 = 90000001;
const C2 = 90000002;
const OWNER = 1000125;
const GURISTAS = 500010;
const ANGELS = 500011;
const BLOOD = 500012;
const LOW = 4;
const HIGH = 5;
const DAY = 86400000;
const WEEK = 7 * DAY;

const REACTIONS = Object.freeze({ mailEnabled: true, mailPeriodMs: WEEK, localEnabled: false,
  localMinTier: "HOSTILE", localMaxPerCharacter: 16, bountyEnabled: false, bountyEveryMs: 60000, bountyLevel: 3,
  bountyMaxPlayersPerPass: 32, bountyChecksPerPass: 4, bountyMaxTracked: 4096, huntEnabled: false,
  huntMinTier: "HOSTILE", viewTop: 20, favorMailEnabled: false, inviteEnabled: false, newsEnabled: false });
const FAME = Object.freeze({ bountyCooldownMs: DAY, bountyDelayMs: 120000, bountyWindowMs: 7200000,
  bountyHighsecEnabled: false });

const MOD_DIR = path.resolve(__dirname, "..", "..");
const REACTIONS_DEFAULTS = Object.freeze({ mailEnabled: true, mailPeriodMs: WEEK, localEnabled: true,
  localMinTier: "HOSTILE", localMaxPerCharacter: 16, bountyEnabled: true, bountyEveryMs: 60000, bountyLevel: 3,
  bountyMaxPlayersPerPass: 32, bountyChecksPerPass: 4, bountyMaxTracked: 4096, huntEnabled: true,
  huntMinTier: "HOSTILE", viewTop: 20, favorMailEnabled: false, inviteEnabled: false, newsEnabled: false });

function cfgOf(over = {}) {
  return { corpMemory: { enabled: true, reactions: { ...REACTIONS, ...over } }, fame: { ...FAME } };
}

function fakeCorpMemory(grudges = new Map()) {
  const listeners = [];
  return { listeners, grudges,
    addListener(l) {
      listeners.push(l);
      return { ok: true, remove: () => listeners.splice(listeners.indexOf(l), 1) };
    },
    grudgesOf: (characterId, opts) => (grudges.get(characterId) || []).filter((g) => opts.minTier !== "VENDETTA"
      || g.tier === "VENDETTA"),
    getStatus: () => ({ state: "running" }),
    topGrudges: () => [],
    tierUp: (ev) => listeners.forEach((l) => l.onTierUp(ev)) };
}

const tierUp = (characterId, to, from = "WARY") => ({ characterId, ownerId: OWNER, ownerKind: "npc_corp",
  factionId: GURISTAS, from, to, heat: 40, kills: 4, systemId: LOW, atMs: T0 });

function line() {
  return { getSystem: (id) => ({ id, secClass: id === HIGH ? "highsec" : "lowsec" }) };
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("CMR2 reactions mail: tier-up HOSTILE queues one CORP_GRUDGE item, the same tier-up in the period is a "
    + "duplicate, name read failure uses the fallback, mail flag off adds no listener", () => withStore(driver,
    (opened) => {
      const clock = { t: T0, now() { return this.t; } };
      const journal = createJournal({ clock, maxPayloadBytes: 4096, maxRows: 500 });
      const noticeRepo = createNoticeRepository();
      const notices = { getStatus: () => ({ state: "running" }),
        enqueueItemsInTx: (tx, items, now) => noticeRepo.enqueueItemsInTx(tx, items, now) };
      const q = (sql) => opened.store.transaction("cmr2.q", (db) => db.prepare(sql).all()).value;
      const mails = () => q("SELECT event_key, character_id, system_id, line FROM world_notice_items "
        + "WHERE kind = 'CORP_GRUDGE' ORDER BY item_id");
      const keys = () => q("SELECT idempotency_key AS k FROM world_event_journal WHERE idempotency_key LIKE 'cm:%' "
        + "ORDER BY journal_id").map((r) => r.k);
      const names = { fail: false };
      const cm = fakeCorpMemory();
      const views = { registerView: () => ({ ok: true, unregister() {} }) };
      const started = startCorpMemoryReactions({ config: cfgOf(), corpMemory: cm, clock, logger: { log() {} },
        persistence: { ok: true, store: opened.store, journal }, getNotices: () => notices, views,
        readCorpNames: (ids) => (names.fail ? (() => {
          throw new Error("vendor down");
        })() : { ok: true, corps: new Map(ids.map((id) => [id, "Ishukone Watch"])) }) });
      assert.strictEqual(started.ok, true, JSON.stringify(started));
      const r = started.corpMemoryReactions;
      assert.deepStrictEqual(Object.keys(r), [...CORP_MEMORY_REACTIONS_METHODS]);
      assert.deepStrictEqual(Object.keys(createUnavailableCorpMemoryReactions("X")),
        [...CORP_MEMORY_REACTIONS_METHODS]);
      cm.tierUp(tierUp(C1, "HOSTILE"));
      const period = Math.floor(T0 / WEEK);
      const key = `cm:tier:${OWNER}:${C1}:HOSTILE:${period}`;
      let m = mails();
      assert.strictEqual(m.length, 1);
      assert.deepStrictEqual([m[0].event_key, m[0].character_id, m[0].system_id], [key, C1, LOW]);
      assert.ok(m[0].line.startsWith("Ishukone Watch now counts you among its enemies"), m[0].line);
      clock.t += DAY;
      cm.tierUp(tierUp(C1, "HOSTILE"));
      cm.tierUp(tierUp(C1, "WARY", "NONE"));
      assert.deepStrictEqual([mails().length, keys()], [1, [key]]);
      names.fail = true;
      cm.tierUp(tierUp(C2, "VENDETTA"));
      m = mails();
      assert.strictEqual(m.length, 2);
      assert.ok(m[1].line.startsWith(`${CORP_NAME_FALLBACK} has sworn a vendetta`), m[1].line);
      const st = r.getStatus();
      assert.deepStrictEqual([st.counters.mailQueued, st.counters.mailDuplicate, st.counters.mailNameFallback,
        st.counters.mailFailed], [2, 1, 1, 0]);
      assert.deepStrictEqual(Object.keys(st.counters), [...REACTION_COUNTER_NAMES]);
      r.stop();
      assert.strictEqual(cm.listeners.length, 0);

      const off = fakeCorpMemory();
      const quiet = startCorpMemoryReactions({ config: cfgOf({ mailEnabled: false, huntEnabled: true }),
        corpMemory: off, clock, persistence: { ok: true, store: opened.store, journal }, getNotices: () => notices });
      assert.strictEqual(quiet.ok, true, JSON.stringify(quiet));
      assert.strictEqual(off.listeners.length, 0);
      quiet.corpMemoryReactions.stop();
      assert.strictEqual(mails().length, 2);
      assert.deepStrictEqual(startCorpMemoryReactions({ config: cfgOf({ mailEnabled: false }), corpMemory: off,
        clock }), { ok: false, reason: "disabled_by_config" });
    }));

  test("CMR3 reactions bounty: VENDETTA in lowsec posts one grudge hunt with the fame period and window, the same "
    + "period posts nothing, noGang skips the faction, disabled stops the pass; view registered and removed", () => {
    const clock = { t: T0, now() { return this.t; } };
    const calls = [];
    const answers = new Map([[GURISTAS, "created"], [ANGELS, "noGang"], [BLOOD, "duplicate"]]);
    const v = (factionId) => ({ ownerId: OWNER + factionId, ownerKind: "npc_corp", factionId, tier: "VENDETTA" });
    const cm = fakeCorpMemory(new Map([[C1, [v(GURISTAS), v(ANGELS), v(BLOOD)]], [C2, [v(GURISTAS)]]]));
    const players = [{ systemId: LOW, characters: [{ characterId: C1, state: "space" }] },
      { systemId: HIGH, characters: [{ characterId: C2, state: "space" }] }];
    const registered = [];
    const views = { registerView: (id, def) => {
      registered.push([id, def.order]);
      return { ok: true, unregister: () => registered.push(["gone", id]) };
    } };
    const started = startCorpMemoryReactions({ config: cfgOf({ mailEnabled: false, bountyEnabled: true }),
      corpMemory: cm, clock, setTimer: () => ({ cancel() {}, hasRef: () => false }), views,
      getPresence: () => ({ listPresence: () => players }), getGraph: () => ({ getGraph: () => ({ ok: true,
        graph: line() }) }),
      getBounty: () => ({ postFameBounty: (spec) => {
        calls.push(spec);
        return { outcome: answers.get(spec.factionId) };
      } }) });
    assert.strictEqual(started.ok, true, JSON.stringify(started));
    assert.deepStrictEqual(registered, [[VIEW_ID, VIEW_ORDER]]);
    const r = started.corpMemoryReactions;
    r.runPass();
    const period = Math.floor(T0 / DAY);
    assert.deepStrictEqual(calls, [
      { characterId: C1, factionId: GURISTAS, period, level: 3, systemId: LOW, at: T0, delayMs: FAME.bountyDelayMs,
        windowMs: FAME.bountyWindowMs },
      { characterId: C1, factionId: ANGELS, period, level: 3, systemId: LOW, at: T0, delayMs: FAME.bountyDelayMs,
        windowMs: FAME.bountyWindowMs },
      { characterId: C1, factionId: BLOOD, period, level: 3, systemId: LOW, at: T0, delayMs: FAME.bountyDelayMs,
        windowMs: FAME.bountyWindowMs }]);
    clock.t += 60000;
    r.runPass();
    assert.strictEqual(calls.length, 3, "same period and noGang faction: no call");
    let st = r.getStatus();
    assert.deepStrictEqual([st.counters.bountyPosted, st.counters.bountyNoGang, st.counters.bountyDuplicate,
      st.counters.bountySecClass, st.bounty.tracked, st.bounty.noGangFactions], [1, 1, 1, 2, 2, [ANGELS]]);
    answers.set(GURISTAS, "disabled");
    clock.t = (period + 1) * DAY;
    r.runPass();
    st = r.getStatus();
    assert.deepStrictEqual([calls.length, calls[3].factionId, st.counters.bountyDisabled, st.counters.passes],
      [4, GURISTAS, 1, 3], "disabled: the pass stops before the next faction");
    r.stop();
    assert.deepStrictEqual(registered[registered.length - 1], ["gone", VIEW_ID]);
  });

  test("CMR3b reactions bounty: the call limit stops the pass inside the second player, the next pass starts at "
    + "the player after it", () => {
    const C3 = 90000003;
    const C4 = 90000004;
    const clock = { t: T0, now() { return this.t; } };
    const calls = [];
    const v = (factionId) => ({ ownerId: OWNER + factionId, ownerKind: "npc_corp", factionId, tier: "VENDETTA" });
    const three = [v(GURISTAS), v(ANGELS), v(BLOOD)];
    const cm = fakeCorpMemory(new Map([[C1, three], [C2, three], [C3, [v(GURISTAS)]], [C4, [v(GURISTAS)]]]));
    const players = [{ systemId: LOW, characters: [C1, C2, C3, C4].map((characterId) => ({ characterId,
      state: "space" })) }];
    const started = startCorpMemoryReactions({
      config: cfgOf({ mailEnabled: false, bountyEnabled: true, bountyMaxPlayersPerPass: 3 }),
      corpMemory: cm, clock, setTimer: () => ({ cancel() {}, hasRef: () => false }),
      getPresence: () => ({ listPresence: () => players }), getGraph: () => ({ getGraph: () => ({ ok: true,
        graph: line() }) }),
      getBounty: () => ({ postFameBounty: (spec) => {
        calls.push(spec);
        return { outcome: "created" };
      } }) });
    assert.strictEqual(started.ok, true, JSON.stringify(started));
    const r = started.corpMemoryReactions;
    r.runPass();
    assert.deepStrictEqual(calls.map((c) => c.characterId), [C1, C1, C1, C2]);
    clock.t += 60000;
    r.runPass();
    assert.deepStrictEqual(calls.slice(4).map((c) => c.characterId), [C3, C4]);
    r.stop();
  });

  test("CMR6 config: 17 reaction keys with defaults, W350 for a reaction without its dependency, compose lines", () => {
    const rows = config.SCHEMA.filter((row) => row.key.startsWith("corpMemory.reactions."));
    assert.strictEqual(rows.length, 17);
    const resolve = (env) => config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(), ...env },
      settings: {}, envFile: {} });
    const base = resolve({});
    assert.deepStrictEqual(base.config.corpMemory.reactions, REACTIONS_DEFAULTS);
    assert.ok(!base.warnings.some((w) => w.includes("(W350)")), "corpMemory off: no W350");
    const on = resolve({ EVEJS_LNE_CORP_MEMORY_ENABLED: "1", EVEJS_LNE_NOTICES_ENABLED: "1",
      EVEJS_LNE_LOCAL_CONTACTS_ENABLED: "1", EVEJS_LNE_CORP_MEMORY_REACTIONS_HUNT_ENABLED: "0" });
    const w350 = on.warnings.filter((w) => w.includes("(W350)"));
    assert.deepStrictEqual(w350, ["corpMemory.reactions.bountyEnabled without its dependency - no effect (W350)"]);
    const parsed = reactionSettingsOf(on.config);
    assert.strictEqual(parsed.ok, true, JSON.stringify(parsed));
    const P = "EVEJS_LNE_CORP_MEMORY_";
    const quiet = { [`${P}ENABLED`]: "1", [`${P}REACTIONS_MAIL_ENABLED`]: "0", [`${P}REACTIONS_LOCAL_ENABLED`]: "0",
      [`${P}REACTIONS_BOUNTY_ENABLED`]: "0", [`${P}REACTIONS_HUNT_ENABLED`]: "0" };
    const w350Of = (env) => resolve({ ...quiet, ...env }).warnings.filter((w) => w.includes("(W350)"));
    const noDep = (key) => [`corpMemory.reactions.${key} without its dependency - no effect (W350)`];
    const favorDeps = { EVEJS_LNE_NOTICES_ENABLED: "1", [`${P}FAVOR_ENABLED`]: "1" };
    assert.deepStrictEqual(w350Of({}), []);
    for (const [key, env] of [["favorMailEnabled", "REACTIONS_FAVOR_MAIL_ENABLED"],
      ["inviteEnabled", "REACTIONS_INVITE_ENABLED"]]) {
      const flag = { [`${P}${env}`]: "1" };
      assert.deepStrictEqual(w350Of(flag), noDep(key), `${key} alone`);
      assert.deepStrictEqual(w350Of({ ...flag, EVEJS_LNE_NOTICES_ENABLED: "1" }), noDep(key), `${key} no favor`);
      assert.deepStrictEqual(w350Of({ ...flag, [`${P}FAVOR_ENABLED`]: "1" }), noDep(key), `${key} no notices`);
      assert.deepStrictEqual(w350Of({ ...flag, ...favorDeps }), [], `${key} with deps`);
    }
    const news = { [`${P}REACTIONS_NEWS_ENABLED`]: "1" };
    assert.deepStrictEqual(w350Of(news), noDep("newsEnabled"), "newsEnabled alone");
    assert.deepStrictEqual(w350Of({ ...news, EVEJS_LNE_NEWS_ENABLED: "1" }), noDep("newsEnabled"),
      "newsEnabled without a mail flag");
    assert.deepStrictEqual(w350Of({ ...news, ...favorDeps, [`${P}REACTIONS_INVITE_ENABLED`]: "1" }),
      noDep("newsEnabled"), "newsEnabled without news");
    assert.deepStrictEqual(w350Of({ ...news, EVEJS_LNE_NEWS_ENABLED: "1", EVEJS_LNE_NOTICES_ENABLED: "1",
      [`${P}REACTIONS_MAIL_ENABLED`]: "1" }), [], "newsEnabled with news and mail");
    const composeFile = findCompose();
    if (!composeFile) return;
    const text = fs.readFileSync(composeFile, "utf8");
    const missing = rows.filter((row) => !text.includes(`${row.env}: \${${row.env}:-}`)).map((row) => row.env);
    assert.deepStrictEqual(missing, [], `no \${NAME:-} line: ${missing.join(", ")}`);
  });
};
