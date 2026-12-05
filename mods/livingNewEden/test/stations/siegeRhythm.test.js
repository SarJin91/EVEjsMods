"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { SCHEMA, resolveConfig } = require("../../config");
const { rhythmSettingsOf, createRhythm, createUnavailableRhythm, KIND } = require("../../lib/rhythm");
const M = require("../../lib/stations/siege/siegeMachine");
const SS = require("../../lib/stations/siege/schema");
const siegeServiceModule = require("../../lib/stations/siege/siegeService");
const { exitAlignerOf } = siegeServiceModule;

const SIEGE_INDEX = require.resolve("../../lib/stations/siege/index.js");
const MOD_DIR = path.resolve(__dirname, "..", "..");

const SEED = 424242;
const HOUR = 3600000;
const DAY0 = Date.UTC(2026, 0, 1);
const OWNER = 500001;
const ATTACKER = 500002;
const ARMOR_MS = 4 * HOUR + 17 * 60000;
const HULL_MS = 2 * HOUR + 5 * 60000;
const MAX_SHIFT_MS = 16 * HOUR;

const RHYTHM_DEFAULTS = Object.freeze(Object.fromEntries(SCHEMA.filter((r) => r.key.startsWith("rhythm."))
  .map((r) => [r.key.slice("rhythm.".length), r.default])));

function rhythm() {
  const parsed = rhythmSettingsOf({ rhythm: { ...RHYTHM_DEFAULTS, enabled: true,
    zoneWeightsPermille: "EU:1000,US:0,AU:0" } });
  assert.strictEqual(parsed.ok, true, JSON.stringify(parsed));
  const created = createRhythm({ settings: parsed.settings, worldSeed: SEED, regionOf: () => null });
  assert.strictEqual(created.ok, true);
  return created.rhythm;
}

function siegeIn(state) {
  return { open: true, phaseSeq: 3, waitRound: 0, state, ownerFactionId: OWNER, attackerFactionId: ATTACKER,
    plan: { armorTimerMs: ARMOR_MS, hullTimerMs: HULL_MS } };
}

function stationFor(state) {
  return { state: M.stationStateFor(state), ownerFactionId: OWNER, kind: "npc" };
}

const HOLD = Object.freeze({ engaged: false, contested: false, attackerDps: 500, attackerShips: 4 });

function decide(state, at, alignExit) {
  return M.decideStep(siegeIn(state), stationFor(state), { ...HOLD },
    { at, phaseSeq: 3, round: 0, maxWaitRounds: 6, ...(alignExit ? { alignExit } : {}) });
}

function firstPrimeHourAfter(r, t) {
  for (let k = 1; k <= 24; k += 1) {
    const c = (Math.floor(t / HOUR) + k) * HOUR;
    if (r.isPrime(KIND.FACTION, OWNER, c)) return c;
  }
  return null;
}

function startOutsidePrime(r, timerMs) {
  for (let m = 0; m < 48 * 60; m += 7) {
    const at = DAY0 + m * 60000;
    const end = at + timerMs;
    if (r.isPrime(KIND.FACTION, OWNER, end)) continue;
    const prime = firstPrimeHourAfter(r, end);
    if (prime !== null && prime - end <= MAX_SHIFT_MS && prime - end > HOUR) return { at, end, prime };
  }
  return null;
}

function startSiegeCapturing(siegeOverrides, extraDeps) {
  const base = resolveConfig({ modDir: MOD_DIR, env: {} }).config;
  const config = { ...base, enabled: true, modules: { ...base.modules, strategy: { enabled: true } },
    stations: { ...base.stations, enabled: true }, siege: { ...base.siege, enabled: true, ...siegeOverrides } };
  const captured = [];
  const originalCreate = siegeServiceModule.createSiegeService;
  const cachedIndex = require.cache[SIEGE_INDEX];
  siegeServiceModule.createSiegeService = (deps) => {
    captured.push(deps);
    return { onCheck() {}, onStep() {}, onArrival() {}, reconcile: () => ({ ok: true, open: 0, enqueued: 0 }),
      getStatus: () => ({}), getMode: () => "off", isStopped: () => false, stop() {} };
  };
  delete require.cache[SIEGE_INDEX];
  try {
    const { startSiege } = require(SIEGE_INDEX);
    const started = startSiege({ config, persistence: { ok: true, store: {},
      journal: { applyOnce: () => ({ ok: true }), findByKey: () => null } },
      clock: { now: () => DAY0 }, ids: { next: () => "id" },
      scheduler: { getStatus: () => ({ state: "ready" }), registerHandler: () => ({ ok: true, unregister() {} }),
        enqueueMany: () => ({ ok: true }) },
      fleets: { repository: { listFleetsInSystem: () => [] },
        travel: { addArrivalListener: () => ({ ok: true, remove() {} }) } },
      strategy: { registry: { isActive: () => true, getFaction: () => null } }, ...extraDeps });
    return { started, captured, config };
  } finally {
    siegeServiceModule.createSiegeService = originalCreate;
    if (cachedIndex) require.cache[SIEGE_INDEX] = cachedIndex;
    else delete require.cache[SIEGE_INDEX];
  }
}

function startInsidePrime(r, timerMs) {
  for (let m = 0; m < 48 * 60; m += 7) {
    const at = DAY0 + m * 60000;
    if (r.isPrime(KIND.FACTION, OWNER, at + timerMs)) return at;
  }
  return null;
}

module.exports = ({ test }) => {
  test("siege rhythm: timer exit outside prime moves to the first prime hour, station timer matches", () => {
    const r = rhythm();
    const C = { rhythmEnabled: true, rhythmMaxShiftMs: MAX_SHIFT_MS };
    const align = exitAlignerOf(C, () => r, OWNER);
    assert.strictEqual(typeof align, "function");
    for (const [state, timerMs, to] of [[SS.SHIELD_ASSAULT, ARMOR_MS, SS.ARMOR_TIMER],
      [SS.ARMOR_ASSAULT, HULL_MS, SS.HULL_TIMER]]) {
      const pick = startOutsidePrime(r, timerMs);
      assert.ok(pick, `no off-prime start for ${state}`);
      const d = decide(state, pick.at, align);
      assert.strictEqual(d.action, "ADVANCE");
      assert.strictEqual(d.to, to);
      assert.strictEqual(d.phaseEndsAt, pick.prime, state);
      assert.strictEqual(d.station.stateUntilAt, d.phaseEndsAt, state);
      assert.ok(r.isPrime(KIND.FACTION, OWNER, d.phaseEndsAt));
    }
    let calls = 0;
    const spy = (t) => { calls += 1; return t + HOUR; };
    decide(SS.ARMOR_TIMER, DAY0, spy);
    assert.strictEqual(calls, 0, "a stored timer end is not re-aligned when the timer step runs");
  });

  test("siege rhythm: timer exit already in prime is not moved", () => {
    const r = rhythm();
    const align = exitAlignerOf({ rhythmEnabled: true, rhythmMaxShiftMs: MAX_SHIFT_MS }, () => r, OWNER);
    const at = startInsidePrime(r, ARMOR_MS);
    assert.ok(at !== null);
    const d = decide(SS.SHIELD_ASSAULT, at, align);
    assert.strictEqual(d.phaseEndsAt, at + ARMOR_MS);
    assert.strictEqual(d.station.stateUntilAt, at + ARMOR_MS);
  });

  test("siege rhythm: shift limit too small keeps the plain timer end", () => {
    const r = rhythm();
    const pick = startOutsidePrime(r, ARMOR_MS);
    assert.ok(pick);
    const align = exitAlignerOf({ rhythmEnabled: true, rhythmMaxShiftMs: pick.prime - pick.end - 1 }, () => r, OWNER);
    const d = decide(SS.SHIELD_ASSAULT, pick.at, align);
    assert.strictEqual(d.phaseEndsAt, pick.end);
    assert.strictEqual(d.station.stateUntilAt, pick.end);
    const bogus = decide(SS.SHIELD_ASSAULT, pick.at, (t) => t - 1);
    assert.strictEqual(bogus.phaseEndsAt, pick.end, "an aligner result before the timer end is ignored");
  });

  test("siege rhythm: startSiege hands getRhythm to the siege service and the flag turns it into an exit aligner",
    () => {
      const r = rhythm();
      const getRhythm = () => r;
      const on = startSiegeCapturing({ rhythmEnabled: true, rhythmMaxShiftMs: MAX_SHIFT_MS }, { getRhythm });
      assert.strictEqual(on.started.ok, true, JSON.stringify(on.started));
      assert.strictEqual(on.captured.length, 1);
      const deps = on.captured[0];
      assert.strictEqual(deps.getRhythm, getRhythm);
      const align = exitAlignerOf(deps.config.siege, deps.getRhythm, OWNER);
      assert.strictEqual(typeof align, "function");
      const pick = startOutsidePrime(r, ARMOR_MS);
      assert.ok(pick);
      const d = decide(SS.SHIELD_ASSAULT, pick.at, align);
      assert.strictEqual(d.phaseEndsAt, pick.prime);
      on.started.siege.stop();

      const off = startSiegeCapturing({ rhythmEnabled: false, rhythmMaxShiftMs: MAX_SHIFT_MS }, { getRhythm });
      assert.strictEqual(off.started.ok, true);
      assert.strictEqual(exitAlignerOf(off.captured[0].config.siege, off.captured[0].getRhythm, OWNER), null);
      const missing = startSiegeCapturing({ rhythmEnabled: true, rhythmMaxShiftMs: MAX_SHIFT_MS }, {});
      assert.strictEqual(missing.started.ok, true);
      assert.strictEqual(missing.captured[0].getRhythm, null);
      assert.strictEqual(exitAlignerOf(missing.captured[0].config.siege, missing.captured[0].getRhythm, OWNER), null);
    });

  test("siege rhythm: flag off or no rhythm facade is bit for bit", () => {
    const r = rhythm();
    const pick = startOutsidePrime(r, ARMOR_MS);
    assert.ok(pick);
    assert.strictEqual(exitAlignerOf({ rhythmEnabled: false, rhythmMaxShiftMs: MAX_SHIFT_MS }, () => r, OWNER), null);
    assert.strictEqual(exitAlignerOf({}, () => r, OWNER), null);
    assert.strictEqual(exitAlignerOf({ rhythmEnabled: true }, undefined, OWNER), null);
    assert.strictEqual(exitAlignerOf({ rhythmEnabled: true }, () => createUnavailableRhythm("RHYTHM_DISABLED"), OWNER),
      null);
    assert.strictEqual(exitAlignerOf({ rhythmEnabled: true }, () => { throw new Error("boom"); }, OWNER), null);
    for (const [state, timerMs] of [[SS.SHIELD_ASSAULT, ARMOR_MS], [SS.ARMOR_ASSAULT, HULL_MS]]) {
      const plain = decide(state, pick.at);
      assert.deepStrictEqual(plain.phaseEndsAt, pick.at + timerMs);
      assert.deepStrictEqual(decide(state, pick.at, null), plain);
      assert.ok(!Object.prototype.hasOwnProperty.call(plain, "rhythmShiftMs"));
    }
  });
};
