"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { planCharacter, opKeyOf } = require("../../lib/localPilots/contacts/plan");
const S = require("../../lib/localPilots/contacts/schema");
const { createLocalContactsRepository } = require("../../lib/localPilots/contacts/repository");
const { startLocalContacts } = require("../../lib/localPilots/contacts/service");
const { applyPersonalContactsFrom, MAX_OPS } = require("../../lib/adapter/personalContacts");
const { createAdapter } = require("../../lib/adapter");
const { findServerSrcOnDisk } = require("../../lib/adapter/locator");
const { resolveConfig, SCHEMA } = require("../_support/configCache");
const { harness: H } = require("../battle/settlement.test");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const FAKE_SRC = path.join(path.sep, "x", "server", "src");
const CHAR = 90000123;
const ALLY_A = 99000001;
const ALLY_B = 99000002;
const ALLY_C = 99000003;
const ALLY_D = 99000004;
const ALLY_E = 99000005;
const FACTION = 500001;
const NOW = 1700000000000;
const DELAY = 10000;

const lne = (rel) => ({ relationshipId: rel, inWatchlist: false, labelMask: 0 });
const reg = (contactId, state, writtenRel, changedAt, prevRel = null) => ({ contactId, factionId: FACTION,
  level: "alliance", state, writtenRel, prevRel, changedAt });

function fakeCharacterState(records) {
  const log = { writes: 0 };
  return { log,
    peekCharacterRecord: (id) => records.get(id) || null,
    updateCharacterRecord(id, updater) {
      const current = records.get(id);
      if (!current) return { success: false, errorMsg: "CHARACTER_NOT_FOUND" };
      const next = updater(JSON.parse(JSON.stringify(current)));
      records.set(id, { ...next });
      log.writes += 1;
      return { success: true, data: next };
    } };
}

module.exports = ({ test, skip }) => {
  test("LCP1 plan: hostile -10, friendly +10, neutral none; manual rows skipped; OWNED edited / deleted -> RELEASED; "
    + "ADDING without a row before confirmDelayMs retried; unknown standing unchanged", () => {
    const known = new Set([ALLY_A, ALLY_B, ALLY_C, ALLY_D]);
    const desired = new Map([[ALLY_A, { factionId: FACTION, level: "alliance", rel: -10 }],
      [ALLY_B, { factionId: FACTION, level: "alliance", rel: 10 }],
      [ALLY_D, { factionId: FACTION, level: "alliance", rel: 10 }]]);
    const fresh = planCharacter({ desired, known, unknown: new Set(), registry: [],
      vendor: new Map([[ALLY_D, { relationshipId: 5, inWatchlist: false, labelMask: 0 }]]), nowMs: NOW,
      confirmDelayMs: DELAY });
    assert.deepStrictEqual(fresh.ops, [
      { contactId: ALLY_A, op: "set", relationshipId: -10, expect: [null] },
      { contactId: ALLY_B, op: "set", relationshipId: 10, expect: [null] }]);
    assert.deepStrictEqual(fresh.transitions.map((t) => [t.contactId, t.from, t.to, t.rel]),
      [[ALLY_A, null, S.ADDING, -10], [ALLY_B, null, S.ADDING, 10]]);
    assert.strictEqual(fresh.skippedManual, 1);
    const watch = planCharacter({ desired, known, unknown: new Set(), registry: [],
      vendor: new Map([[ALLY_A, { relationshipId: -10, inWatchlist: true, labelMask: 0 }],
        [ALLY_B, { relationshipId: 10, inWatchlist: false, labelMask: 4 }], [ALLY_D, lne(10)]]), nowMs: NOW,
      confirmDelayMs: DELAY });
    assert.deepStrictEqual([watch.ops, watch.transitions, watch.skippedManual], [[], [], 3]);

    const ab = new Map([...desired].filter(([id]) => id !== ALLY_D));
    const owned = planCharacter({ desired: ab, known, unknown: new Set(),
      registry: [reg(ALLY_A, S.OWNED, -10, NOW - 1), reg(ALLY_B, S.OWNED, 10, NOW - 1)],
      vendor: new Map([[ALLY_A, { relationshipId: -5, inWatchlist: false, labelMask: 0 }]]), nowMs: NOW,
      confirmDelayMs: DELAY });
    assert.deepStrictEqual([owned.ops, owned.transitions.map((t) => [t.contactId, t.to, t.reason])],
      [[], [[ALLY_A, S.RELEASED, "MANUAL_EDIT"], [ALLY_B, S.RELEASED, "MANUAL_DELETE"]]]);

    const adding = planCharacter({ desired: ab, known, unknown: new Set([ALLY_B]),
      registry: [reg(ALLY_A, S.ADDING, -10, NOW - 1), reg(ALLY_B, S.OWNED, 10, NOW - 1)],
      vendor: new Map(), nowMs: NOW, confirmDelayMs: DELAY });
    assert.deepStrictEqual(adding.ops, [{ contactId: ALLY_A, op: "set", relationshipId: -10, expect: [null] }]);
    assert.deepStrictEqual(adding.transitions.map((t) => [t.contactId, t.from, t.to]), [[ALLY_A, S.ADDING, S.ADDING]]);
    const later = planCharacter({ desired: new Map([[ALLY_A, desired.get(ALLY_A)]]), known, unknown: new Set(),
      registry: [reg(ALLY_A, S.ADDING, -10, NOW - DELAY), reg(ALLY_B, S.OWNED, 10, NOW - 1)],
      vendor: new Map([[ALLY_A, lne(-10)], [ALLY_B, lne(10)]]), nowMs: NOW, confirmDelayMs: DELAY });
    assert.deepStrictEqual([later.ops, later.transitions.map((t) => [t.contactId, t.to])],
      [[{ contactId: ALLY_B, op: "delete", expect: [10] }], [[ALLY_A, S.OWNED], [ALLY_B, S.REMOVING]]]);
  });

  test("LCP2 plan: ADDING / REMOVING row without prevRel that leaves desired yields a delete the vendor seam "
    + "accepts; row removed, repeat pass is a no-op, row confirmed for deletion", () => {
    const known = new Set([ALLY_A, ALLY_B, ALLY_C]);
    const records = new Map([[CHAR, { characterID: CHAR, personalContacts: {
      [ALLY_A]: { contactID: ALLY_A, inWatchlist: false, relationshipID: -10, labelMask: 0 },
      [ALLY_B]: { contactID: ALLY_B, inWatchlist: false, relationshipID: 10, labelMask: 0 } } }]]);
    const vendor = fakeCharacterState(records);
    const registry = [reg(ALLY_A, S.ADDING, -10, NOW - 1), reg(ALLY_B, S.REMOVING, 10, NOW - 1),
      reg(ALLY_C, S.ADDING, -10, NOW - 1)];
    const vendorMap = () => new Map(Object.values(records.get(CHAR).personalContacts)
      .map((c) => [c.contactID, lne(c.relationshipID)]));
    const first = planCharacter({ desired: new Map(), known, unknown: new Set(), registry, vendor: vendorMap(),
      nowMs: NOW, confirmDelayMs: DELAY });
    assert.deepStrictEqual(first.ops, [{ contactId: ALLY_A, op: "delete", expect: [-10] },
      { contactId: ALLY_B, op: "delete", expect: [10] }, { contactId: ALLY_C, op: "delete", expect: [-10] }]);
    assert.deepStrictEqual(first.transitions.map((t) => [t.contactId, t.from, t.to]),
      [[ALLY_A, S.ADDING, S.REMOVING], [ALLY_B, S.REMOVING, S.REMOVING], [ALLY_C, S.ADDING, S.REMOVING]]);
    const applied = applyPersonalContactsFrom(vendor, CHAR, first.ops);
    assert.deepStrictEqual(applied,
      { ok: true, applied: [ALLY_A, ALLY_B, ALLY_C], conflicts: [], rejected: [], written: true });
    assert.deepStrictEqual(records.get(CHAR).personalContacts, {});
    assert.deepStrictEqual(applyPersonalContactsFrom(vendor, CHAR, first.ops),
      { ok: true, applied: [ALLY_A, ALLY_B, ALLY_C], conflicts: [], rejected: [], written: false });
    assert.strictEqual(vendor.log.writes, 1);

    const removing = [ALLY_A, ALLY_B, ALLY_C].map((id) => reg(id, S.REMOVING, id === ALLY_B ? 10 : -10, NOW - 1));
    const early = planCharacter({ desired: new Map(), known, unknown: new Set(), registry: removing,
      vendor: vendorMap(), nowMs: NOW, confirmDelayMs: DELAY });
    assert.deepStrictEqual([early.ops, early.transitions], [[], []]);
    const done = planCharacter({ desired: new Map(), known, unknown: new Set(), registry: removing,
      vendor: vendorMap(), nowMs: NOW + DELAY, confirmDelayMs: DELAY });
    assert.deepStrictEqual([done.ops, done.transitions.map((t) => [t.contactId, t.to])],
      [[], [[ALLY_A, S.DELETE_ROW], [ALLY_B, S.DELETE_ROW], [ALLY_C, S.DELETE_ROW]]]);
  });

  test("LCB1 plan: maxOps caps the ops, the rest is deferred without a transition; no maxOps keeps all; a blocked "
    + "op key is skipped, another key is not; ADDING -> OWNED still moves when the batch is full", () => {
    const five = [ALLY_A, ALLY_B, ALLY_C, ALLY_D, ALLY_E];
    const desired = new Map(five.map((id) => [id, { factionId: FACTION, level: "alliance", rel: -10 }]));
    const base = { desired, known: new Set(five), unknown: new Set(), registry: [], vendor: new Map(), nowMs: NOW,
      confirmDelayMs: DELAY };
    const capped = planCharacter({ ...base, maxOps: 2 });
    assert.deepStrictEqual(capped.ops.map((o) => o.contactId), [ALLY_A, ALLY_B]);
    assert.deepStrictEqual(capped.transitions.map((t) => t.contactId), [ALLY_A, ALLY_B]);
    assert.deepStrictEqual([capped.deferredOps, capped.blockedOps], [3, 0]);
    const all = planCharacter(base);
    assert.deepStrictEqual([all.ops.length, all.transitions.length, all.deferredOps], [5, 5, 0]);
    const key = opKeyOf({ contactId: ALLY_A, op: "set", relationshipId: -10, expect: [null] });
    const blocked = planCharacter({ ...base, blocked: new Map([[ALLY_A, key]]) });
    assert.deepStrictEqual(blocked.ops.map((o) => o.contactId), [ALLY_B, ALLY_C, ALLY_D, ALLY_E]);
    assert.deepStrictEqual(blocked.transitions.map((t) => t.contactId), [ALLY_B, ALLY_C, ALLY_D, ALLY_E]);
    assert.strictEqual(blocked.blockedOps, 1);
    const other = planCharacter({ ...base, blocked: new Map([[ALLY_A, opKeyOf({ op: "set", relationshipId: 10,
      expect: [null] })]]) });
    assert.deepStrictEqual([other.ops[0].contactId, other.blockedOps], [ALLY_A, 0]);

    const owned = planCharacter({ ...base, desired: new Map([...desired].filter(([id]) => id !== ALLY_C)),
      registry: [reg(ALLY_E, S.ADDING, -10, NOW - DELAY)], vendor: new Map([[ALLY_E, lne(-10)]]), maxOps: 1 });
    assert.deepStrictEqual(owned.ops.map((o) => o.contactId), [ALLY_A]);
    assert.deepStrictEqual(owned.transitions.map((t) => [t.contactId, t.to]), [[ALLY_A, S.ADDING], [ALLY_E, S.OWNED]]);
    assert.strictEqual(owned.deferredOps, 2);
  });

  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("LCC1 cleanup (flag off): 2 passes remove only the LNE rows, manual rows byte for byte, tombstone stays, "
    + "service stops", () => H.withStore(driver, async (reopen) => {
    const { store } = reopen();
    const repo = createLocalContactsRepository();
    const t = (fn) => {
      const r = store.transaction("test", fn);
      assert.ok(r.ok, JSON.stringify(r));
      return r.value;
    };
    t((db) => {
      for (const [id, rel] of [[ALLY_A, -10], [ALLY_B, 10], [ALLY_D, -10]]) {
        assert.ok(repo.insertAdding(db, { characterId: CHAR, contactId: id, factionId: FACTION, level: "alliance",
          writtenRel: rel, changedAt: NOW - DELAY }).ok);
        const next = id === ALLY_D
          ? { state: S.RELEASED, writtenRel: rel, prevRel: null, changedAt: NOW - 1, releaseReason: "MANUAL_EDIT" }
          : { state: S.OWNED, writtenRel: rel, prevRel: null, changedAt: NOW - DELAY, releaseReason: null };
        assert.ok(repo.updateRow(db, { characterId: CHAR, contactId: id }, 1, next).ok);
      }
    });
    const manualC = { contactID: ALLY_C, inWatchlist: false, relationshipID: 5, labelMask: 0 };
    const manualD = { contactID: ALLY_D, inWatchlist: true, relationshipID: -10, labelMask: "8" };
    const records = new Map([[CHAR, { characterID: CHAR, personalContacts: {
      [ALLY_A]: { contactID: ALLY_A, inWatchlist: false, relationshipID: -10, labelMask: 0 },
      [ALLY_B]: { contactID: ALLY_B, inWatchlist: false, relationshipID: 10, labelMask: 0 },
      [ALLY_C]: manualC, [ALLY_D]: manualD } }]]);
    const vendor = fakeCharacterState(records);
    const adapter = createAdapter({ moduleApi: { _cache: {
      [path.join(FAKE_SRC, "services/character/characterState.js")]: { exports: vendor } } } });
    adapter.setServerSrc(FAKE_SRC);
    const r = resolveConfig({ modDir: MOD_DIR, env: {} });
    assert.strictEqual(r.config.localContacts.enabled, false);
    let now = NOW;
    const started = startLocalContacts({ config: r.config, clock: { now: () => now },
      ctx: { persistence: { ok: true, store }, adapter }, setTimer: () => ({ cancel() {}, hasRef: () => false }) });
    assert.ok(started.ok, JSON.stringify(started));
    const lc = started.localContacts;
    assert.deepStrictEqual([lc.getStatus().mode, lc.getStatus().liveRows], ["cleanup", 2]);
    assert.deepStrictEqual(lc.runPassNow(), { ok: true });
    assert.deepStrictEqual([vendor.log.writes, Object.keys(records.get(CHAR).personalContacts).map(Number)],
      [1, [ALLY_C, ALLY_D]]);
    assert.deepStrictEqual(lc.getStatus().counters.removed, 2);
    now += DELAY;
    assert.deepStrictEqual(lc.runPassNow(), { ok: true });
    const pc = records.get(CHAR).personalContacts;
    assert.deepStrictEqual([JSON.stringify(pc[ALLY_C]), JSON.stringify(pc[ALLY_D])],
      [JSON.stringify(manualC), JSON.stringify(manualD)]);
    assert.strictEqual(vendor.log.writes, 1);
    const rows = t((db) => repo.listForCharacter(db, CHAR)).rows;
    assert.deepStrictEqual(rows.map((x) => [x.contactId, x.state]), [[ALLY_D, S.RELEASED]]);
    const st = lc.getStatus();
    assert.deepStrictEqual([st.mode, st.liveRows, st.releasedRows], ["stopped", 0, 1]);
    assert.deepStrictEqual(startLocalContacts({ config: r.config, ctx: { persistence: { ok: true, store }, adapter } }),
      { ok: false, reason: "disabled_by_config" });
  }));

  needsDriver("CMR4 grudge contacts: an LNE corporation with a grudge gets -10 at corporation level, the grudge "
    + "read refused -> contact and row kept, grudge gone -> REMOVING and delete, no dep -> no write", () => H.withStore(driver, async (reopen) => {
    const { store } = reopen();
    const repo = createLocalContactsRepository();
    const GRUDGE_CORP = 98000077;
    const t = (fn) => {
      const r = store.transaction("test", fn);
      assert.ok(r.ok, JSON.stringify(r));
      return r.value;
    };
    const base = resolveConfig({ modDir: MOD_DIR, env: {} }).config;
    const config = { ...base, localContacts: { ...base.localContacts, enabled: true },
      localPilots: { ...base.localPilots, enabled: true },
      modules: { ...base.modules, virtualCorps: { ...base.modules.virtualCorps, enabled: true } } };
    const vc = { listIdentities: () => [{ owner_kind: "faction", owner_id: FACTION }],
      getFactionIdentity: () => ({ ok: true, allianceId: ALLY_A, corporationIds: [ALLY_B] }),
      whenReady: () => Promise.resolve() };
    const boot = (grudgeContactsOf) => {
      const records = new Map([[CHAR, { characterID: CHAR, personalContacts: {} }]]);
      const vendor = fakeCharacterState(records);
      const real = createAdapter({ moduleApi: { _cache: {
        [path.join(FAKE_SRC, "services/character/characterState.js")]: { exports: vendor } } } });
      real.setServerSrc(FAKE_SRC);
      const adapter = { personalContactsSeams: () => real.personalContactsSeams(),
        readCharacterStanding: () => ({ ok: true, standing: 0 }),
        readPresence: () => ({ ok: true, characters: [{ characterId: CHAR }] }) };
      let now = NOW;
      const started = startLocalContacts({ config, clock: { now: () => now }, getFactionKind: () => "empire",
        ctx: { persistence: { ok: true, store }, adapter, virtualCorps: vc }, grudgeContactsOf,
        setTimer: () => ({ cancel() {}, hasRef: () => false }) });
      assert.ok(started.ok, JSON.stringify(started));
      return { lc: started.localContacts, records, vendor, later: (ms) => { now += ms; } };
    };
    const grudge = { on: true, fail: false };
    const a = boot((characterId) => (grudge.fail ? { ok: false, reason: "READ_REFUSED" }
      : { ok: true, entries: grudge.on && characterId === CHAR
        ? [{ contactId: GRUDGE_CORP, factionId: FACTION }, { contactId: GRUDGE_CORP + 1, factionId: null }] : [] }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(a.lc.runPassNow(), { ok: true });
    assert.deepStrictEqual(a.records.get(CHAR).personalContacts[GRUDGE_CORP],
      { contactID: GRUDGE_CORP, inWatchlist: false, relationshipID: -10, labelMask: 0 });
    let rows = t((db) => repo.listForCharacter(db, CHAR)).rows;
    assert.deepStrictEqual(rows.map((x) => [x.contactId, x.state, x.level, x.factionId, x.writtenRel]),
      [[GRUDGE_CORP, S.ADDING, "corporation", FACTION, -10]]);
    assert.deepStrictEqual([a.lc.getStatus().counters.grudgeDesired, a.lc.getStatus().counters.grudgeNoFaction],
      [1, 1]);
    a.later(DELAY);
    assert.deepStrictEqual(a.lc.runPassNow(), { ok: true });
    rows = t((db) => repo.listForCharacter(db, CHAR)).rows;
    assert.deepStrictEqual(rows.map((x) => [x.contactId, x.state]), [[GRUDGE_CORP, S.OWNED]]);
    grudge.fail = true;
    assert.deepStrictEqual(a.lc.runPassNow(), { ok: true });
    assert.strictEqual(a.records.get(CHAR).personalContacts[GRUDGE_CORP].relationshipID, -10);
    rows = t((db) => repo.listForCharacter(db, CHAR)).rows;
    assert.deepStrictEqual(rows.map((x) => [x.contactId, x.state]), [[GRUDGE_CORP, S.OWNED]]);
    assert.strictEqual(a.lc.getStatus().counters.grudgeReadFailed, 1);
    grudge.fail = false;
    grudge.on = false;
    assert.deepStrictEqual(a.lc.runPassNow(), { ok: true });
    assert.strictEqual(a.records.get(CHAR).personalContacts[GRUDGE_CORP], undefined);
    rows = t((db) => repo.listForCharacter(db, CHAR)).rows;
    assert.deepStrictEqual(rows.map((x) => [x.contactId, x.state]), [[GRUDGE_CORP, S.REMOVING]]);
    a.later(DELAY);
    assert.deepStrictEqual(a.lc.runPassNow(), { ok: true });
    assert.deepStrictEqual(t((db) => repo.listForCharacter(db, CHAR)).rows, []);
    assert.strictEqual(a.lc.getStatus().counters.failed, 0);
    a.lc.stop();
    const b = boot(null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(b.lc.runPassNow(), { ok: true });
    assert.deepStrictEqual([b.vendor.log.writes, b.records.get(CHAR).personalContacts], [0, {}]);
    assert.deepStrictEqual(t((db) => repo.listForCharacter(db, CHAR)).rows, []);
    b.lc.stop();
  }));

  const corpConfig = (extra) => {
    const base = resolveConfig({ modDir: MOD_DIR, env: {} }).config;
    return { ...base, localContacts: { ...base.localContacts, enabled: true, contactLevel: "corporation", ...extra },
      localPilots: { ...base.localPilots, enabled: true },
      modules: { ...base.modules, virtualCorps: { ...base.modules.virtualCorps, enabled: true } } };
  };
  const corpFaction = (corps) => ({ listIdentities: () => [{ owner_kind: "faction", owner_id: FACTION }],
    getFactionIdentity: () => ({ ok: true, allianceId: null, corporationIds: corps() }),
    whenReady: () => Promise.resolve() });
  const startWith = (store, config, adapter, corps, lines) => {
    const started = startLocalContacts({ config, clock: { now: () => NOW }, getFactionKind: () => "empire",
      ctx: { persistence: { ok: true, store }, adapter, virtualCorps: corpFaction(corps) },
      logger: { log: (line) => lines.push(line) }, setTimer: () => ({ cancel() {}, hasRef: () => false }) });
    assert.ok(started.ok, JSON.stringify(started));
    return started.localContacts;
  };

  needsDriver("LCB2 a character with 70 contact changes gets 64 in the first pass and the other 6 in the next pass, "
    + "one record write per pass, no refused batch", () => H.withStore(driver, async (reopen) => {
    const { store } = reopen();
    const corps = Array.from({ length: 70 }, (_, i) => 98100001 + i);
    const records = new Map([[CHAR, { characterID: CHAR, personalContacts: {} }]]);
    const vendor = fakeCharacterState(records);
    const real = createAdapter({ moduleApi: { _cache: {
      [path.join(FAKE_SRC, "services/character/characterState.js")]: { exports: vendor } } } });
    real.setServerSrc(FAKE_SRC);
    const adapter = { personalContactsSeams: () => real.personalContactsSeams(),
      readCharacterStanding: () => ({ ok: true, standing: -10 }),
      readPresence: () => ({ ok: true, characters: [{ characterId: CHAR }] }) };
    const lines = [];
    const lc = startWith(store, corpConfig({ maxOpsPerCharacter: 64 }), adapter, () => corps, lines);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(lc.runPassNow(), { ok: true });
    assert.deepStrictEqual([Object.keys(records.get(CHAR).personalContacts).length, vendor.log.writes], [64, 1]);
    assert.strictEqual(lc.getStatus().counters.opsDeferred, 6);
    assert.deepStrictEqual(lc.runPassNow(), { ok: true });
    const pc = records.get(CHAR).personalContacts;
    assert.deepStrictEqual([Object.keys(pc).length, vendor.log.writes], [70, 2]);
    assert.ok(corps.every((id) => pc[id] && pc[id].relationshipID === -10));
    const st = lc.getStatus();
    assert.deepStrictEqual([st.counters.opsDeferred, st.counters.failed, st.counters.opsRejected, st.liveRows],
      [6, 0, 0, 70]);
    assert.ok(!lines.some((line) => line.includes("BAD_OP")), lines.join("\n"));
    lc.stop();
  }));

  needsDriver("LCB4 a refused op is blocked: a refused batch is logged once and not resent, registry untouched; "
    + "a rejected single op is skipped while a new contact still gets its op", async () => {
    const X = 98200001;
    const Y = 98200002;
    const stubbed = (respond, calls) => ({
      personalContactsSeams: () => ({ ok: true, seam: {
        read: () => ({ ok: true, rows: new Map() }),
        apply: (characterId, ops) => {
          calls.push(ops.map((o) => o.contactId));
          return respond(ops);
        } } }),
      readCharacterStanding: () => ({ ok: true, standing: -10 }),
      readPresence: () => ({ ok: true, characters: [{ characterId: CHAR }] }) });
    const repo = createLocalContactsRepository();

    await H.withStore(driver, async (reopen) => {
      const { store } = reopen();
      const calls = [];
      const lines = [];
      const lc = startWith(store, corpConfig({}), stubbed(() => ({ ok: false, reason: "BAD_OP", permanent: true }),
        calls), () => [X, Y], lines);
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepStrictEqual(lc.runPassNow(), { ok: true });
      const refused = () => lines.filter((line) => line.includes("vendor write refused")).length;
      assert.deepStrictEqual([calls.length, refused(), lc.getStatus().counters.opsRejected], [1, 1, 2]);
      const versions = () => {
        const r = store.transaction("test", (db) => repo.listForCharacter(db, CHAR));
        assert.ok(r.ok, JSON.stringify(r));
        return r.value.rows.map((row) => [row.contactId, row.state, row.version]);
      };
      const before = versions();
      assert.deepStrictEqual(before, [[X, S.ADDING, 1], [Y, S.ADDING, 1]]);
      assert.deepStrictEqual(lc.runPassNow(), { ok: true });
      assert.deepStrictEqual([calls.length, refused(), lc.getStatus().counters.opsBlocked], [1, 1, 2]);
      assert.deepStrictEqual(versions(), before);
      assert.strictEqual(lc.getStatus().blockedContacts, 2);
      lc.stop();
    });

    await H.withStore(driver, async (reopen) => {
      const { store } = reopen();
      const calls = [];
      const lines = [];
      const corps = [X];
      const respond = (ops) => {
        const ids = ops.map((o) => o.contactId);
        return { ok: true, applied: ids.filter((id) => id !== X), conflicts: [], rejected: ids.filter((id) => id === X),
          written: ids.some((id) => id !== X) };
      };
      const lc = startWith(store, corpConfig({}), stubbed(respond, calls), () => corps, lines);
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepStrictEqual(lc.runPassNow(), { ok: true });
      assert.deepStrictEqual(calls, [[X]]);
      assert.strictEqual(lines.filter((line) => line.includes("contact ops for")).length, 1);
      corps.push(Y);
      assert.deepStrictEqual(lc.runPassNow(), { ok: true });
      assert.deepStrictEqual(calls, [[X], [Y]]);
      const st = lc.getStatus();
      assert.deepStrictEqual([st.counters.opsRejected, st.counters.opsBlocked, st.counters.set, st.blockedContacts],
        [1, 1, 1, 1]);
      lc.stop();
    });
  });

  test("LCA1 adapter CAS: a player row seen only by the updater -> conflict, no write; contactId = characterId -> "
    + "rejected; set writes exactly the vendor row shape", () => {
    const records = new Map([[CHAR, { characterID: CHAR, personalContacts: {} }]]);
    const vendor = fakeCharacterState(records);
    const racing = { peekCharacterRecord: vendor.peekCharacterRecord,
      updateCharacterRecord(id, updater) {
        records.set(id, { characterID: CHAR, personalContacts: {
          [ALLY_A]: { contactID: ALLY_A, inWatchlist: false, relationshipID: 5, labelMask: 0 } } });
        return vendor.updateCharacterRecord(id, updater);
      } };
    const op = { contactId: ALLY_A, op: "set", relationshipId: -10, expect: [null] };
    assert.deepStrictEqual(applyPersonalContactsFrom(racing, CHAR, [op]),
      { ok: true, applied: [], conflicts: [ALLY_A], rejected: [], written: false });
    assert.strictEqual(vendor.log.writes, 0);
    assert.strictEqual(records.get(CHAR).personalContacts[ALLY_A].relationshipID, 5);
    assert.deepStrictEqual(applyPersonalContactsFrom(vendor, CHAR, [{ ...op, contactId: CHAR }]),
      { ok: true, applied: [], conflicts: [], rejected: [CHAR], written: false });
    assert.deepStrictEqual(applyPersonalContactsFrom(vendor, CHAR, [{ ...op, contactId: ALLY_B, relationshipId: 5 }]),
      { ok: true, applied: [], conflicts: [], rejected: [ALLY_B], written: false });
    assert.strictEqual(vendor.log.writes, 0);
    assert.deepStrictEqual(applyPersonalContactsFrom(vendor, CHAR, [{ ...op, contactId: ALLY_B, relationshipId: 10 }]),
      { ok: true, applied: [ALLY_B], conflicts: [], rejected: [], written: true });
    assert.deepStrictEqual(records.get(CHAR).personalContacts[ALLY_B],
      { contactID: ALLY_B, inWatchlist: false, relationshipID: 10, labelMask: 0 });
    assert.deepStrictEqual(applyPersonalContactsFrom(vendor, 1, [op]),
      { ok: false, reason: "CHARACTER_NOT_FOUND", permanent: true });
  });

  test("LCB3 adapter: bad single ops are rejected while the rest is written; an oversized batch or a duplicate "
    + "contactId refuses the whole batch", () => {
    const records = new Map([[CHAR, { characterID: CHAR, personalContacts: {} }]]);
    const vendor = fakeCharacterState(records);
    const op = { contactId: ALLY_A, op: "set", relationshipId: -10, expect: [null] };
    assert.deepStrictEqual(applyPersonalContactsFrom(vendor, CHAR,
      [op, { ...op, contactId: CHAR }, { ...op, contactId: ALLY_B, relationshipId: 5 }]),
    { ok: true, applied: [ALLY_A], conflicts: [], rejected: [CHAR, ALLY_B], written: true });
    assert.deepStrictEqual(Object.keys(records.get(CHAR).personalContacts).map(Number), [ALLY_A]);
    const many = Array.from({ length: 65 }, (_, i) => ({ ...op, contactId: 98000001 + i }));
    assert.deepStrictEqual(applyPersonalContactsFrom(vendor, CHAR, many),
      { ok: false, reason: "BAD_OP", permanent: true });
    assert.deepStrictEqual(applyPersonalContactsFrom(vendor, CHAR, [{ ...op, contactId: ALLY_C },
      { ...op, contactId: ALLY_C }]), { ok: false, reason: "BAD_OP", permanent: true });
    assert.strictEqual(vendor.log.writes, 1);
  });

  test("LCB5 config: maxOpsPerCharacter defaults to the adapter batch cap and clamps a larger env value", () => {
    const row = SCHEMA.find((r) => r.key === "localContacts.maxOpsPerCharacter");
    assert.ok(row, "SCHEMA row");
    assert.strictEqual(row.default, 64);
    assert.strictEqual(row.min, 1);
    assert.strictEqual(row.max, MAX_OPS);
    assert.strictEqual(resolveConfig({ modDir: MOD_DIR, env: {} }).config.localContacts.maxOpsPerCharacter, 64);
    const r = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_LOCAL_CONTACTS_MAX_OPS_PER_CHARACTER: "100" } });
    assert.strictEqual(r.config.localContacts.maxOpsPerCharacter, 64);
  });

  const found = findServerSrcOnDisk(MOD_DIR, 5, fs.existsSync);
  (found.ok ? test : (name) => skip(name, "EveJS server/src not found above the mod"))("LCF1 vendor facts: "
    + "personalContacts row fields, upsertPersonalContact not exported, characterState exports peekCharacterRecord "
    + "and updateCharacterRecord", () => {
    const charMgr = fs.readFileSync(path.join(found.srcDir, "services", "character", "charMgrService.js"), "utf8");
    assert.match(charMgr, /record\.personalContacts\s*=\s*contacts/);
    for (const field of ["contactID", "inWatchlist", "relationshipID", "labelMask"]) {
      assert.match(charMgr, new RegExp(`\\b${field}:`), field);
    }
    assert.match(charMgr, /module\.exports\s*=\s*CharMgrService;/);
    assert.doesNotMatch(charMgr, /module\.exports\.upsertPersonalContact|exports\.upsertPersonalContact/);
    const state = fs.readFileSync(path.join(found.srcDir, "services", "character", "characterState.js"), "utf8");
    const start = state.indexOf("module.exports = {");
    assert.ok(start >= 0, "characterState module.exports object");
    const exportsBlock = state.slice(start, state.indexOf("};", start));
    assert.match(exportsBlock, /\bpeekCharacterRecord,/);
    assert.match(exportsBlock, /\bupdateCharacterRecord,/);
  });
};
