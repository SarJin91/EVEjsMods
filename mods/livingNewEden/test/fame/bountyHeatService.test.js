"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { startFame } = require("../../lib/fame");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 1760000000000;
const C1 = 90000001;
const GURISTAS = 500010;
const ANGELS = 500011;
const SYS = 4;

function cfg(env) {
  const r = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(),
    EVEJS_LNE_FAME_ENABLED: "1", EVEJS_LNE_FAME_BOUNTY_ENABLED: "1", ...env }, settings: {}, envFile: {} });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  return r.config;
}

function rig(env, getCorpMemory) {
  const clock = { t: T0, now() { return this.t; } };
  const calls = [];
  const store = { transaction: (_name, fn) => ({ ok: true, value: fn({}) }) };
  const graph = { getSystem: (id) => ({ id, secClass: "nullsec", regionId: 10000001, constellationId: 20000001 }),
    getNeighbors: () => [], getSystemIds: () => [SYS], findRoute: () => ({ ok: true, jumps: 0 }) };
  const C = cfg(env);
  const r = startFame({ config: C, clock, logger: { log() {} }, setTimer: () => ({ cancel() {}, hasRef: () => false }),
    persistence: { ok: true, store, journal: {} },
    readStanding: () => ({ ok: true, found: true, standing: -3 }),
    readFactionNames: () => ({ ok: true, names: new Map([[GURISTAS, "Guristas Pirates"]]) }),
    getPresence: () => ({ listPresence: () => [{ systemId: SYS,
      characters: [{ characterId: C1, name: "Bob", state: "space" }] }] }),
    getRegistry: () => ({ listActiveFactions: () => [{ factionId: GURISTAS }] }),
    getNotices: () => null, getGraph: () => ({ getGraph: () => ({ ok: true, graph }) }),
    getBounty: () => ({ postFameBounty: (spec) => {
      calls.push(spec);
      return { outcome: "created", revengeId: "rev:x" };
    } }),
    ...(getCorpMemory ? { getCorpMemory } : {}) });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const delay = C.fame.bountyDelayAfterTierMs;
  r.fame.reviewNow(T0);
  clock.t = T0 + delay;
  r.fame.reviewNow(T0 + delay);
  const out = { calls: calls.length, cold: r.fame.getStatus().counters.bountyWaitCold };
  r.fame.stop();
  return out;
}

module.exports = ({ test }) => {
  test("BHS1 bountyStep heat: max tier of the hunted faction only, no corpMemory = COLD, empty tier = no read", () => {
    const reads = [];
    const memory = (rows) => () => ({ grudgesOf: (characterId, opts) => {
      reads.push([characterId, opts.minTier, opts.limit]);
      return rows;
    } });
    const hot = { EVEJS_LNE_FAME_BOUNTY_MIN_HEAT_TIER: "HOSTILE" };
    const mixed = [{ ownerId: 1, factionId: ANGELS, tier: "VENDETTA" }, { ownerId: 2, factionId: GURISTAS, tier: "WARY" },
      { ownerId: 3, factionId: GURISTAS, tier: "HOSTILE" }];
    assert.deepStrictEqual(rig(hot, memory(mixed)), { calls: 1, cold: 0 }, "HOSTILE of Guristas posts");
    assert.deepStrictEqual(reads[0], [C1, "WARY", 64]);
    assert.deepStrictEqual(rig(hot, memory(mixed.slice(0, 2))), { calls: 0, cold: 1 },
      "VENDETTA of another faction does not count");
    assert.deepStrictEqual(rig(hot, null), { calls: 0, cold: 1 }, "no corpMemory seam");
    assert.deepStrictEqual(rig(hot, () => null), { calls: 0, cold: 1 }, "corpMemory off");
    assert.deepStrictEqual(rig(hot, () => ({ grudgesOf: () => {
      throw new Error("boom");
    } })), { calls: 0, cold: 1 }, "a throwing read closes the gate");
    reads.length = 0;
    assert.deepStrictEqual(rig({}, memory([])), { calls: 1, cold: 0 }, "empty tier: as without the gate");
    assert.deepStrictEqual(reads, [], "empty tier: corpMemory not read");
  });
};
