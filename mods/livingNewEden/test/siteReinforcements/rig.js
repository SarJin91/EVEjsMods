"use strict";

const assert = require("node:assert");

const { createJournal } = require("../../lib/persistence/journal");
const { JOURNAL_TABLE } = require("../../lib/persistence/migrations");
const { factionKeyOf } = require("../../lib/adapter/officerSpawn");
const { settingsOf } = require("../../lib/siteReinforcements/schema");
const { createSiteReinforcements } = require("../../lib/siteReinforcements/service");

const T0 = 1760000000000;
const SYS = 30002510;
const SYS_B = 30002511;
const CHAR = 91000001;
const INST = 7001;
const GURISTAS = 500010;
const SEED = 4242;

function settings(over = {}) {
  const r = settingsOf({ enabled: true, triggerKills: 1, waveGapMs: 0, band1Permille: 1000, band2Permille: 1000,
    band3Permille: 1000, ...over });
  assert.ok(r.ok, JSON.stringify(r));
  return r.settings;
}

function fakeSeam(opts = {}) {
  const calls = { spawn: [], reserve: 0, despawn: [], facts: [] };
  let next = 800000;
  const seam = {
    factionKeyOf,
    readCombatSiteFacts(instanceId) {
      calls.facts.push(instanceId);
      return { ok: true, combatAnomaly: true, excluded: false, factionId: GURISTAS, systemId: SYS, reason: null };
    },
    spawnRatGroupAtPilot(input) {
      if (opts.refuse) return { ok: false, reason: opts.refuse };
      calls.reserve += 1;
      const r = input.reserve();
      if (!r || r.ok !== true) return { ok: false, reason: "RESERVE_REFUSED", detail: r && r.reason };
      if (opts.spawnFail) return { ok: false, reason: "SPAWN_FAILED", detail: "NO_RESULT" };
      calls.spawn.push(input);
      const entityIds = Array.from({ length: input.count }, () => { next += 1; return next; });
      return { ok: true, entityIds, profileIds: [], factionKey: input.factionKey, commander: false };
    },
    despawn(systemId, ids) {
      calls.despawn.push([systemId, [...ids]]);
      if (opts.despawnFailed) {
        const failed = ids.filter((id) => opts.despawnFailed.includes(id));
        if (failed.length > 0) return { ok: false, reason: "DESPAWN_FAILED", failed };
      }
      return { ok: true, removed: ids.length, missing: 0, purged: 0 };
    },
  };
  return { calls, seam };
}

function rig(opened, p, opts = {}) {
  const clock = opts.clock || { t: T0, now() { return this.t; } };
  const journal = opts.journal || createJournal({ clock, maxPayloadBytes: 16384, maxRows: 500 });
  const fake = opts.fake || fakeSeam(opts.seam);
  const presence = opts.presence || { list: [], listPresence() { return this.list; } };
  const svc = createSiteReinforcements({ store: opened.store, journal, worldSeed: SEED, settings: p,
    getSeam: () => fake.seam, readStanding: () => ({ ok: true, found: true, standing: opts.standing ?? -6 }),
    getGraph: () => ({ getSystem: () => ({ secClass: opts.secClass || "lowsec" }) }),
    getPresence: () => presence });
  const rows = () => {
    const r = opened.store.transaction("srf.test", (db) => db.prepare("SELECT idempotency_key AS key, payload"
      + ` FROM ${JOURNAL_TABLE} WHERE idempotency_key LIKE 'srf:%' ORDER BY journal_id`).all());
    assert.ok(r.ok, JSON.stringify(r));
    return r.value;
  };
  return { svc, clock, journal, fake, presence, rows };
}

const kill = (over = {}) => ({ characterId: CHAR, victimFactionId: GURISTAS, systemId: SYS, atMs: T0,
  victimId: 1, rewardable: true, siteInstanceId: INST, ...over });

module.exports = { T0, SYS, SYS_B, CHAR, INST, GURISTAS, SEED, settings, fakeSeam, rig, kill };
