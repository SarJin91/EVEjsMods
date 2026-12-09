"use strict";

const assert = require("node:assert");

const PH = require("../../lib/playerHunt/schema");
const { harness: H } = require("./huntStep.test");

const TRIG = 500026;
const SYS_A = 30000144;
const QUARRY = 103;
const KINDS = Object.freeze({ [H.PIRATE]: "pirate", [TRIG]: "invader" });
const FIVE = Object.freeze([{ hullGroup: "cruiser", count: 5 }]);
const THREE = Object.freeze([{ hullGroup: "cruiser", count: 3 }]);

function insertEnded(db, r) {
  db.prepare(`INSERT INTO world_player_hunts (hunt_id, fleet_id, faction_id, system_id, character_id, mode, state,
    standing, members_json, seed, started_at, live_at, ended_at, end_reason, losses_json, updated_at, version)
    VALUES (?, 'f-x', ?, ?, ?, 'SWEEP', 'ENDED', -6, '[]', 1, ?, ?, ?, ?, '[]', ?, 3)`)
    .run(r.huntId, r.factionId, H.SYS, r.characterId, r.endedAt - 10, r.endedAt - 5, r.endedAt, r.endReason,
      r.endedAt);
}

function withProfiles(env) {
  const base = env.w.npcSpawn.resolveProfiles;
  const invaders = [];
  env.w.npcSpawn.resolveProfiles = (reqs, o) => {
    invaders.push(o.invaders === true);
    if (reqs.some((r) => r.factionId === TRIG) && o.invaders !== true) {
      return { ok: false, reason: "NO_PROFILE", factionId: TRIG, hullGroup: reqs[0].hullGroup };
    }
    return base(reqs, o);
  };
  return invaders;
}

module.exports = ({ test, skip }) => {
  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };
  const scene = (opened, ph, deps) => {
    const env = H.setup(opened, { ph, deps: { getFactionKind: (f) => KINDS[f] || null, ...(deps || {}) } });
    return { env, invaders: withProfiles(env) };
  };

  needsDriver("HCA1 a bigger fleet without a profile is no candidate: the smaller pirate fleet starts in the same "
    + "pass, skippedNoProfile counts, one NO_PROFILE line per faction", () => {
    H.withStore(driver, (opened) => {
      const { env } = scene(opened);
      env.newFleet("hca1-t1", TRIG, { composition: FIVE });
      env.newFleet("hca1-t2", TRIG, { composition: FIVE });
      const pirate = env.newFleet("hca1-p", H.PIRATE, { composition: THREE });
      env.standings.set(`${QUARRY}:${TRIG}`, -6);
      env.w.player(QUARRY);
      env.pass(1000);
      assert.deepStrictEqual(env.rows().map((r) => [r.hunt_id, r.state]), [[PH.huntIdOf(pirate, 1), "LIVE"]]);
      env.pass(1000);
      env.pass(1000);
      const c = env.counters();
      assert.strictEqual(c.refusedProfile, 0);
      assert.ok(c.skippedNoProfile >= 2, String(c.skippedNoProfile));
      assert.strictEqual(env.lines.filter((l) => l.includes("NO_PROFILE")).length, 1);
    });
  });

  needsDriver("HCA2 materialization.invaderProfilesEnabled reaches resolveProfiles as invaders: 500026 hunts; "
    + "off -> skipped, no hunt", () => {
    H.withStore(driver, (opened) => {
      const { env, invaders } = scene(opened, null, { invaderProfilesEnabled: true });
      env.newFleet("hca2-on", TRIG, { composition: THREE });
      env.standings.set(`${QUARRY}:${TRIG}`, -6);
      env.w.player(QUARRY);
      env.pass(1000);
      assert.deepStrictEqual(env.rows().map((r) => r.state), ["LIVE"]);
      assert.ok(invaders.length >= 2 && invaders.every((x) => x === true), JSON.stringify(invaders));
    });
    H.withStore(driver, (opened) => {
      const { env, invaders } = scene(opened);
      env.newFleet("hca2-off", TRIG, { composition: THREE });
      env.standings.set(`${QUARRY}:${TRIG}`, -6);
      env.w.player(QUARRY);
      env.pass(1000);
      assert.deepStrictEqual([env.rows(), env.counters().skippedNoProfile], [[], 1]);
      assert.ok(invaders.every((x) => x === false));
    });
  });

  needsDriver("HCA2b a NO_PROFILE with a detail (capital index not built) is not cached: the fleet is a candidate "
    + "once the profile resolves", () => {
    H.withStore(driver, (opened) => {
      const { env } = scene(opened);
      const base = env.w.npcSpawn.resolveProfiles;
      let ready = false;
      env.w.npcSpawn.resolveProfiles = (reqs, o) => (ready ? base(reqs, o)
        : { ok: false, reason: "NO_PROFILE", factionId: H.PIRATE, hullGroup: reqs[0].hullGroup, detail: "NOT_BUILT" });
      env.newFleet("hca2b", H.PIRATE, { composition: THREE });
      env.w.player(QUARRY);
      env.pass(1000);
      assert.deepStrictEqual([env.rows(), env.counters().skippedNoProfile], [[], 1]);
      ready = true;
      env.pass(1000);
      assert.deepStrictEqual(env.rows().map((r) => r.state), ["LIVE"]);
    });
  });

  needsDriver("HCA3 trail: 40 s in A, a jump to nullsec B with a fleet, noticeDelayMs 60 s -> hunt in B after "
    + "25 s; trailEnabled false or a restart in between -> none; hunts off -> nothing", () => {
    const run = (ph, { restart = false } = {}) => {
      let out = null;
      H.withStore(driver, (opened) => {
        const { env } = scene(opened, { noticeDelayMs: 60000, ...ph });
        env.newFleet("hca3", H.PIRATE, { composition: THREE });
        env.w.player(QUARRY, { systemId: SYS_A });
        env.pass(0);
        env.pass(40000);
        if (restart) env.restart();
        env.w.player(QUARRY, { systemId: H.SYS });
        env.pass(1000);
        env.pass(24000);
        out = { rows: env.rows().length, carried: env.counters().trailCarried,
          noticed: env.step.getStatus().noticed };
      });
      return out;
    };
    assert.deepStrictEqual(run({ trailEnabled: true }), { rows: 1, carried: 1, noticed: 1 });
    assert.deepStrictEqual(run({ trailEnabled: false }), { rows: 0, carried: 0, noticed: 1 });
    assert.deepStrictEqual(run({ trailEnabled: true }, { restart: true }), { rows: 0, carried: 0, noticed: 1 });
    assert.deepStrictEqual(run({ trailEnabled: true, trailSecClasses: "lowsec" }),
      { rows: 0, carried: 0, noticed: 1 });
    assert.deepStrictEqual(run({ trailEnabled: true, enabled: false }), { rows: 0, carried: 0, noticed: 0 });
  });

  needsDriver("HCA4 cooldown by end reason: NOT_FOUND 130 s ago + NOT_FOUND:120000 -> a new hunt; WIPED -> still "
    + "cooldownMs; empty table -> cooldownMs for NOT_FOUND too", () => {
    const run = (table, endReason) => {
      let out = null;
      H.withStore(driver, (opened) => {
        const { env } = scene(opened, { cooldownByEndReason: table });
        env.newFleet("hca4", H.PIRATE, { composition: THREE });
        env.tx((db) => insertEnded(db, { huntId: "ph:old:1", factionId: H.PIRATE, characterId: QUARRY,
          endReason, endedAt: H.START_MS - 130000 }));
        env.w.player(QUARRY);
        env.pass(0);
        const c = env.counters();
        out = [env.rows().filter((r) => r.state === "LIVE").length, c.refusedCooldown, c.cooldownByReason];
      });
      return out;
    };
    assert.deepStrictEqual(run("NOT_FOUND:120000", "NOT_FOUND"), [1, 0, 1]);
    assert.deepStrictEqual(run("NOT_FOUND:120000", "WIPED"), [0, 1, 0]);
    assert.deepStrictEqual(run("", "NOT_FOUND"), [0, 1, 0]);
  });
};
