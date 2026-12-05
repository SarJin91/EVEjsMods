"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { findLeads, createLeadStore } = require("../../lib/bounty/leads");
const { createBountyService } = require("../../lib/bounty/service");
const { createUnavailableBounty, BOUNTY_METHODS } = require("../../lib/bounty");
const { LEVELS } = require("../../lib/bounty/data/levels");
const scanObs = require("../../lib/adapter/scanObservation");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 1760000000000;
const MIN = 60000;
const LINKS = Object.freeze({ 1: [2], 2: [1, 3], 3: [2, 4], 4: [3, 5], 5: [4] });
const NAMES = Object.freeze({ 1: "Alpha", 2: "Bravo", 3: "Charlie", 4: "Delta", 5: "Echo" });
const BOSS_NAMES = Object.freeze({ 91001: "Kor Vash", 91002: "Mira Tal", 91003: "Dax Holt" });
const PILOT = 90000001;
const LEAD_KEYS = Object.freeze(["leadEnabled", "leadScanJumps", "leadMaxPerScan", "leadScanCooldownMs", "leadTtlMs",
  "leadMaxCharacters", "leadPostMaxRows"]);

let baseSettings = null;
function settingsOf(extra) {
  if (!baseSettings) {
    const r = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } });
    assert.deepStrictEqual(r.errors || [], []);
    baseSettings = r.config.bountyHunters;
  }
  return Object.freeze({ ...baseSettings, liveEnabled: false, payoutEnabled: false, revengeEnabled: false,
    leadEnabled: true, leadScanJumps: 2, leadMaxPerScan: 3, leadScanCooldownMs: MIN, leadTtlMs: 15 * MIN,
    leadMaxCharacters: 500, leadPostMaxRows: 10, ...extra });
}

function target(n, o) {
  return Object.freeze({ wantedId: `bnt:${n}:1`, gangSlot: n, cycle: 1, factionId: 500010, characterId: 91000 + n,
    level: 2, archetype: "brawler", smuggler: 0, state: "ROAMING", systemId: 1, stayIndex: 0,
    nextMoveAt: T0 + 60 * MIN, expiresAt: T0 + 600 * MIN, traceSystemId: null, traceAt: null, rewardIsk: 1000000,
    createdAt: T0 - MIN, endedAt: null, ...o });
}

function graph() {
  return {
    getSystem: (id) => (NAMES[id] ? { id, name: NAMES[id], regionId: 10000001, constellationId: 20000001,
      secClass: "nullsec" } : null),
    getNeighbors: (id) => (LINKS[id] ? LINKS[id].slice() : null),
  };
}

function rig(settings, rows) {
  const state = { rows, tx: 0, lines: [], deferred: [] };
  const store = { transaction(name, _fn) {
    state.tx += 1;
    return { ok: true, value: { recovered: 0, rows: state.rows, heads: [], revenge: null, nemesis: null } };
  } };
  const service = createBountyService({ store, worldSeed: 4242, levels: LEVELS, settings, factionIds: [500010],
    getGraph: () => graph(), getVirtualCorps: () => null, characterNameOf: (id) => BOSS_NAMES[id] || null,
    sendCharacterSystemLine: (line) => {
      state.lines.push(line);
      return state.reply || { ok: true };
    },
    defer: (fn) => state.deferred.push(fn) });
  assert.deepStrictEqual(service.boot(T0), { ok: true });
  state.reload = (next) => {
    state.rows = next;
    assert.deepStrictEqual(service.boot(T0), { ok: true });
  };
  state.flush = () => {
    while (state.deferred.length > 0) state.deferred.shift()();
  };
  return { service, state };
}

module.exports = ({ test }) => {
  test("BL1 findLeads: BFS within maxJumps, order jumps/reward/wantedId, maxLeads cap", () => {
    const at = { 1: [], 2: [{ wantedId: "bnt:5:1", stayIndex: 0, rewardIsk: 10 }],
      3: [{ wantedId: "bnt:2:1", stayIndex: 4, rewardIsk: 50 }, { wantedId: "bnt:1:1", stayIndex: 1, rewardIsk: 50 },
        { wantedId: "bnt:3:1", stayIndex: 0, rewardIsk: 90 }], 4: [{ wantedId: "bnt:4:1", stayIndex: 0, rewardIsk: 999 }] };
    const q = { systemId: 1, maxJumps: 2, maxLeads: 10, neighborsOf: (id) => LINKS[id] || null,
      targetsIn: (id) => at[id] || [] };
    assert.deepStrictEqual(findLeads(q), [
      { wantedId: "bnt:5:1", systemId: 2, stayIndex: 0, jumps: 1, rewardIsk: 10 },
      { wantedId: "bnt:3:1", systemId: 3, stayIndex: 0, jumps: 2, rewardIsk: 90 },
      { wantedId: "bnt:1:1", systemId: 3, stayIndex: 1, jumps: 2, rewardIsk: 50 },
      { wantedId: "bnt:2:1", systemId: 3, stayIndex: 4, jumps: 2, rewardIsk: 50 }]);
    assert.deepStrictEqual(findLeads({ ...q, maxLeads: 2 }).map((l) => l.wantedId), ["bnt:5:1", "bnt:3:1"]);
    assert.deepStrictEqual(findLeads({ ...q, maxJumps: 0 }), []);
    assert.deepStrictEqual(findLeads({ ...q, neighborsOf: () => {
      throw new Error("boom");
    } }), []);
    const store = createLeadStore({ maxCharacters: 2, ttlMs: 100 });
    store.put(1, [{ wantedId: "a" }], 0);
    store.put(2, [], 0);
    store.markScan(3, 5);
    assert.strictEqual(store.size(), 2, "oldest character evicted");
    assert.deepStrictEqual(store.get(1, 10), []);
    assert.deepStrictEqual([store.cooling(3, 10, 20), store.cooling(3, 25, 20), store.cooling(2, 10, 20)],
      [true, false, false]);
  });

  test("BL2 service scan: FOUND, cooldown, lead gone after move and ttl, line deferred, no transaction", () => {
    const near = target(1, { systemId: 3, rewardIsk: 2000000 });
    const far = target(2, { systemId: 4 });
    const nameless = target(9, { systemId: 2 });
    const { service, state } = rig(settingsOf(), [near, far, nameless]);
    const txAfterBoot = state.tx;
    const r = service.onProbeScan({ characterId: PILOT, systemId: 1, atMs: T0 });
    assert.deepStrictEqual(r, { ok: true, outcome: "FOUND", leads: 1 });
    assert.deepStrictEqual(state.lines, [], "line is deferred");
    state.flush();
    assert.deepStrictEqual(state.lines, [{ characterId: PILOT, systemId: 1,
      text: "Fresh lead: Kor Vash (L2) in Charlie, 2 jumps away." }]);
    const got = service.leadsFor({ characterId: PILOT, now: T0 + MIN });
    assert.deepStrictEqual(got, { ok: true, rows: [{ wantedId: "bnt:1:1", nick: "Kor Vash", level: 2,
      rewardIsk: 2000000, smuggler: false, characterId: 91001, systemId: 3, systemName: "Charlie",
      regionId: 10000001, constellationId: 20000001, source: "scan", at: T0, expiresAt: T0 + 15 * MIN, jumps: 2 }] });
    assert.deepStrictEqual(service.onProbeScan({ characterId: PILOT, systemId: 1, atMs: T0 + MIN - 1 }),
      { ok: true, outcome: "COOLDOWN" });
    assert.deepStrictEqual(service.leadsFor({ characterId: PILOT, now: T0 + 15 * MIN }).rows, [], "ttl");
    assert.deepStrictEqual(service.leadsFor({ characterId: 777, now: T0 }), { ok: true, rows: [] });
    state.reload([target(1, { systemId: 3, stayIndex: 1, rewardIsk: 2000000 }), far]);
    assert.deepStrictEqual(service.leadsFor({ characterId: PILOT, now: T0 + MIN }).rows, [], "target moved");
    state.reply = { ok: false, reason: "NO_SESSION" };
    assert.strictEqual(service.onProbeScan({ characterId: PILOT, systemId: 2, atMs: T0 + 2 * MIN }).outcome, "FOUND");
    state.flush();
    assert.deepStrictEqual(service.onProbeScan({ characterId: PILOT + 1, systemId: 99, atMs: T0 }),
      { ok: false, reason: "NO_GRAPH" });
    const c = service.getStatus().counters;
    assert.deepStrictEqual([c.leadScans, c.leadCooldown, c.leadsFound, c.leadLinesSent, c.leadLinesFailed,
      c.leadNoGraph], [3, 1, 3, 1, 1, 1]);
    assert.strictEqual(state.tx, txAfterBoot + 1, "only the reload boot opened a transaction");
    const tab = service.listWantedTab({ now: T0, distances: null, topRows: 5 });
    assert.deepStrictEqual(tab.top.map((r) => [r.wantedId, r.nick]), [["bnt:1:1", "Kor Vash"], ["bnt:2:1", "Mira Tal"]],
      "tab rows carry wantedId, the key that matches a lead");
    assert.deepStrictEqual(service.leadsFor({ characterId: PILOT, now: T0 + 3 * MIN }).rows.map((r) => r.wantedId),
      ["bnt:1:1", "bnt:2:1"]);
  });

  test("BL3 leadsFor postSystemIds: source post, at = traceAt, dedup with scan, limit, INVALID_INPUT", () => {
    const scanned = target(1, { systemId: 3 });
    const moved = target(2, { systemId: 5, traceSystemId: 4, traceAt: T0 - 5 * MIN, rewardIsk: 500 });
    const fresh = target(3, { systemId: 5, rewardIsk: 900 });
    const expired = target(4, { systemId: 5, expiresAt: T0 });
    const { service } = rig(settingsOf({ leadPostMaxRows: 2 }), [scanned, moved, fresh, expired]);
    assert.strictEqual(service.onProbeScan({ characterId: PILOT, systemId: 2, atMs: T0 }).outcome, "FOUND");
    const r = service.leadsFor({ characterId: PILOT, postSystemIds: [3, 5, 5], now: T0 + MIN });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.rows.map((x) => [x.wantedId, x.source, x.at, x.expiresAt, x.jumps]), [
      ["bnt:1:1", "scan", T0, T0 + 15 * MIN, 1],
      ["bnt:3:1", "post", T0 - MIN, null, null],
      ["bnt:2:1", "post", T0 - 5 * MIN, null, null]]);
    const one = rig(settingsOf({ leadPostMaxRows: 1 }), [moved, fresh]).service;
    assert.deepStrictEqual(one.leadsFor({ characterId: PILOT, postSystemIds: [5], now: T0 }).rows
      .map((x) => x.wantedId), ["bnt:3:1"]);
    for (const postSystemIds of [5, [0], ["5"], new Array(1025).fill(5)]) {
      assert.deepStrictEqual(service.leadsFor({ characterId: PILOT, postSystemIds, now: T0 }),
        { ok: false, reason: "INVALID_INPUT" });
    }
  });

  test("BL4 observeScan: lead listener on every scan, frontJobs only on perfect, throws contained", () => {
    const leadSeen = [];
    const perfectSeen = [];
    let leadThrows = false;
    const deps = { now: () => T0,
      getBountyLeadScan: () => ({ onProbeScan(s) {
        if (leadThrows) throw new Error("boom");
        leadSeen.push(s);
        return { ok: true, outcome: "NONE" };
      } }),
      getFrontJobsScan: () => ({ onPerfectScan(s) {
        perfectSeen.push(s.signatureIds);
        return { ok: true };
      } }) };
    assert.deepStrictEqual(scanObs.observeScan({ perfectSignatureIDs: [] }, 3, { characterID: PILOT }, deps),
      { skipped: "NO_PERFECT", lead: { ok: true, outcome: "NONE" } });
    assert.deepStrictEqual(leadSeen, [{ characterId: PILOT, systemId: 3, atMs: T0 }]);
    assert.deepStrictEqual(perfectSeen, []);
    scanObs.observeScan({ perfectSignatureIDs: ["ABC-123"] }, 3, { characterID: PILOT }, deps);
    assert.deepStrictEqual([leadSeen.length, perfectSeen], [2, [["ABC-123"]]]);
    leadThrows = true;
    const r = scanObs.observeScan({ perfectSignatureIDs: ["ABC-123"] }, 3, { characterID: PILOT }, deps);
    assert.deepStrictEqual([r.lead.reason, r.result], ["LISTENER_THREW", { ok: true }]);
    assert.deepStrictEqual(scanObs.observeScan({ perfectSignatureIDs: [] }, 3, {}, deps).lead,
      { skipped: "NO_INPUT" });
    const vendorResult = { perfectSignatureIDs: [] };
    const w = scanObs.wrapSignatureScanResults(() => vendorResult, { ...deps, getFrontJobsScan: () => null });
    assert.strictEqual(w.wrapped(3, new Map(), { characterID: PILOT }), vendorResult);
    const listener = { onProbeScan: () => ({ ok: true }) };
    scanObs.setBountyLeadScan(listener);
    assert.strictEqual(scanObs.getBountyLeadScan(), listener);
    scanObs.setBountyLeadScan({});
    assert.strictEqual(scanObs.getBountyLeadScan(), null);
    const { buildHooks } = require("../../loader");
    const wasMounted = scanObs.isScanWrapMounted();
    const hookRun = (leadEnabled) => {
      const conf = { enabled: true, modules: { world: { enabled: true } }, occupation: { enabled: false },
        frontJobs: { enabled: false, scanEnabled: false }, bountyHunters: { enabled: true, leadEnabled } };
      const ctx = { logger: { log() {} }, state: { configResult: { ok: true, config: conf } } };
      const hook = buildHooks(ctx).find((h) => h.name === "frontJobsScan");
      const exportsObj = { buildSignatureScanResults: () => vendorResult };
      hook.run(exportsObj, "probeScanRuntime", null);
      return [ctx.state.frontJobsScan, exportsObj.buildSignatureScanResults[scanObs.WRAPPED] === true];
    };
    assert.deepStrictEqual(hookRun(false), ["disabled", false]);
    assert.deepStrictEqual(hookRun(true), ["wrapped", true], "the bounty lead alone mounts the scan wrap");
    scanObs.setScanWrapMounted(wasMounted);
  });

  test("BL5 lead flag off: LEAD_OFF without graph or RAM reads; unavailable facade refuses leadsFor", () => {
    let graphReads = 0;
    const store = { transaction: () => ({ ok: true, value: { recovered: 0, rows: [target(1, { systemId: 2 })],
      heads: [], revenge: null, nemesis: null } }) };
    const service = createBountyService({ store, worldSeed: 1, levels: LEVELS, factionIds: [500010],
      settings: settingsOf({ leadEnabled: undefined }), getGraph: () => {
        graphReads += 1;
        return graph();
      }, getVirtualCorps: () => null });
    service.boot(T0);
    assert.deepStrictEqual(service.onProbeScan({ characterId: PILOT, systemId: 1, atMs: T0 }),
      { ok: false, reason: "LEAD_OFF" });
    assert.deepStrictEqual(service.leadsFor({ characterId: PILOT, postSystemIds: [2], now: T0 }),
      { ok: false, reason: "LEAD_OFF" });
    assert.strictEqual(graphReads, 0);
    assert.ok(BOUNTY_METHODS.includes("leadsFor"));
    assert.deepStrictEqual(createUnavailableBounty("BOUNTY_UNAVAILABLE").leadsFor({ characterId: PILOT, now: T0 }),
      { ok: false, reason: "NOT_READY" });
    assert.deepStrictEqual(createUnavailableBounty("BOUNTY_DISABLED").leadsFor({}),
      { ok: false, reason: "BOUNTY_DISABLED" });
    const pick = (b) => LEAD_KEYS.map((k) => b[k]);
    const defaults = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } });
    assert.deepStrictEqual(pick(defaults.config.bountyHunters), [false, 2, 3, 60000, 900000, 500, 10]);
    const env = { EVEJS_LNE_BOUNTY_LEAD_ENABLED: "1", EVEJS_LNE_BOUNTY_LEAD_SCAN_JUMPS: "1",
      EVEJS_LNE_BOUNTY_LEAD_MAX_PER_SCAN: "5", EVEJS_LNE_BOUNTY_LEAD_SCAN_COOLDOWN_MS: "0",
      EVEJS_LNE_BOUNTY_LEAD_TTL_MS: "120000", EVEJS_LNE_BOUNTY_LEAD_MAX_CHARACTERS: "50",
      EVEJS_LNE_BOUNTY_LEAD_POST_MAX_ROWS: "0" };
    const set = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(), ...env } });
    assert.deepStrictEqual(set.errors || [], []);
    assert.deepStrictEqual(pick(set.config.bountyHunters), [true, 1, 5, 0, 120000, 50, 0]);
    const compose = path.resolve(MOD_DIR, "..", "..", "compose.yaml");
    if (fs.existsSync(compose)) {
      const text = fs.readFileSync(compose, "utf8");
      for (const name of Object.keys(env)) assert.ok(text.includes(`${name}: \${${name}:-`), `${name} in compose.yaml`);
    }
  });
};
