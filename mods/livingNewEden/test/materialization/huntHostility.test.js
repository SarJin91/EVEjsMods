"use strict";

const assert = require("node:assert");

const { assignHuntTargets } = require("../../lib/npcHostility/assign");
const { harness } = require("./huntStep.test");

const SHIPS = Object.freeze([11, 12, 13, 14]);
const PLAYER = 1000103;
const EMPIRE = 500001;
const NAVY_SHIP = 9100;
const RAT = 9200;
const OUTSIDER = 9007;

function fakeHostility(w) {
  const h = {
    state: "ready",
    hostiles: [],
    refused: [],
    getStatus: () => ({ state: h.state }),
    scan(input) {
      w.calls.push(["hostilityScan", input.systemId, [...input.excludeIds]]);
      return { ok: true, hostiles: h.hostiles.map((x) => ({ ...x })) };
    },
    sync(input) {
      w.calls.push(["hostilitySync", input.attackers.map((a) => [a.entityId, a.targetId]), input.ownerKey,
        input.profileFlag, input.replaceOrders]);
      return { ok: true, engaged: [], kept: [], released: [], refused: h.refused.map((x) => ({ ...x })),
        responded: [], countered: [],
        uncountered: [] };
    },
    releaseOwner(ownerKey) {
      w.calls.push(["hostilityRelease", ownerKey]);
      return { ok: true, released: 0 };
    },
  };
  return h;
}

function hostilityCalls(w) {
  return w.calls.filter((c) => String(c[0]).startsWith("hostility"));
}

function liveHunt(h, opened, ph) {
  const env = h.setup(opened, { ph, deps: { getNpcHostility: () => env.hostility } });
  env.hostility = fakeHostility(env.w);
  env.newFleet("hh2", h.PIRATE);
  env.standings.set(`103:${h.PIRATE}`, -6);
  env.w.player(103);
  env.pass(1000);
  assert.deepStrictEqual(env.rows().map((r) => r.state), ["LIVE"]);
  const ships = [...env.w.npc.keys()];
  return { env, ships, lead: { ...env.w.npc.get(ships[0]).position } };
}

const npcAggressor = (lead, id) => ({ aggressorId: id, aggressorKind: "npc", aggressorFactionId: EMPIRE,
  aggressorPosition: { ...lead, x: lead.x + 1000 }, aggressorInWarp: false });
const attacks = (env) => env.w.calls.filter((c) => c[0] === "attackTargets").map((c) => [c[1][0], c[2][0]]);

function pairs(map) {
  return [...map].map(([ship, a]) => [ship, a.cls, a.targetId]).sort((a, b) => a[0] - b[0]);
}

module.exports = ({ test, skip }) => {
  const driver = harness.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("HH2 hunt step as an npcHostility owner: flag off untouched, warp syncs zeros first, npc ships get no "
    + "player order, the outside NPC path is off, despawn releases the owner", () => {
    harness.withStore(driver, (opened) => {
      const { env, ships, lead } = liveHunt(harness, opened, { npcAggressorsEnabled: true });
      env.w.aggressors.set(ships[0], npcAggressor(lead, OUTSIDER));
      env.pass(1000);
      assert.deepStrictEqual(attacks(env), ships.map((s) => [s, OUTSIDER]), "flag off: the outside NPC path as before");
      assert.deepStrictEqual(hostilityCalls(env.w), [], "flag off: no npcHostility call");
    });

    harness.withStore(driver, (opened) => {
      const { env, ships, lead } = liveHunt(harness, opened, { npcAggressorsEnabled: true, npcHostilityEnabled: true });
      const huntId = env.live()[0].huntId;
      env.w.aggressors.set(ships[0], npcAggressor(lead, OUTSIDER));
      env.pass(1000);
      assert.deepStrictEqual(attacks(env), [], "an NPC outside the ledger gets no order");
      const scans = env.w.calls.filter((c) => c[0] === "hostilityScan");
      assert.deepStrictEqual(scans.at(-1).slice(1), [harness.SYS, ships]);
      env.w.aggressors.clear();

      env.hostility.hostiles = [{ entityId: RAT, distanceMeters: 500, factionId: EMPIRE, attackingId: 0 }];
      env.w.calls.length = 0;
      env.pass(env.config.playerHunt.objectDwellMs);
      const order = env.w.calls.map((c) => c[0]).filter((n) => n === "hostilitySync" || n === "warpShips");
      assert.deepStrictEqual(order, ["hostilitySync", "warpShips"], "the sync goes before the warp");
      const warpSync = env.w.calls.find((c) => c[0] === "hostilitySync");
      assert.deepStrictEqual(warpSync.slice(1), [ships.map((s) => [s, 0]), `hunt:${huntId}`, true, true],
        "a warp action sends zeros for the whole roster");

      env.hostility.hostiles = [{ entityId: NAVY_SHIP, distanceMeters: 500, factionId: EMPIRE,
        attackingId: ships[0] }];
      env.w.calls.length = 0;
      env.pass(1000);
      const engaged = env.w.calls.filter((c) => c[0] === "hostilitySync").at(-1);
      assert.deepStrictEqual(engaged[1], ships.map((s) => [s, s === ships[0] ? NAVY_SHIP : 0]),
        "the ship under fire counters its attacker");
      assert.strictEqual(env.live()[0].phase, "ENGAGED", "the hunters stay while NPCs shoot at them");
      assert.deepStrictEqual(attacks(env), [], "no attackTargets on the ledger NPC");
      assert.deepStrictEqual([env.counters().npcHostilitySynced > 0, env.counters().npcHostilityAssigned > 0],
        [true, true]);

      const quarry = env.w.player(103, { position: { ...env.w.npc.get(ships[0]).position } });
      env.w.calls.length = 0;
      env.pass(1000);
      const sync = env.w.calls.filter((c) => c[0] === "hostilitySync").at(-1);
      assert.deepStrictEqual(sync[1], ships.map((s) => [s, s === ships[0] ? NAVY_SHIP : 0]),
        "one of three may leave the quarry at share 0.5");
      assert.deepStrictEqual(attacks(env).sort((a, b) => a[0] - b[0]),
        ships.slice(1).map((s) => [s, quarry.entityId]), "the npc ship gets no player order");

      env.hostility.refused = [{ entityId: ships[0], targetId: NAVY_SHIP, reason: "BUDGET" }];
      env.w.calls.length = 0;
      env.pass(1000);
      assert.ok(attacks(env).some((a) => a[0] === ships[0] && a[1] === quarry.entityId),
        "a ship refused for budget goes back to the legacy player order");
      env.hostility.refused = [];

      env.ph = { ...env.ph, isEnabled: () => false };
      env.pass(1000);
      assert.deepStrictEqual(hostilityCalls(env.w).filter((c) => c[0] === "hostilityRelease"),
        [["hostilityRelease", `hunt:${huntId}`]], "despawn releases the owner once");
      assert.ok(env.w.calls.findIndex((c) => c[0] === "hostilityRelease")
        < env.w.calls.findIndex((c) => c[0] === "despawn"), "released before the despawn");
    });
  });

  test("HH1 hunter targets: quarry keep share, initiative round robin, defend, player aggressor first", () => {
    const shot = new Map([[12, 901], [13, 902], [14, 903]]);
    const base = { shipIds: SHIPS, playerTargets: [PLAYER], legacyAggressorOf: new Map(), npcAttackerOf: shot,
      npcHostiles: [], mode: "engage", keepShare: 0.5 };
    assert.deepStrictEqual(pairs(assignHuntTargets(base)),
      [[11, "legacy", 0], [12, "npc", 901], [13, "npc", 902], [14, "legacy", 0]],
      "4 ships, 3 under fire, half stay on the player: the two lowest ids fire back");
    assert.deepStrictEqual(pairs(assignHuntTargets({ ...base, keepShare: 1 })).filter((p) => p[1] === "npc"), [],
      "share 1 keeps everyone on the player");

    const idle = { ...base, playerTargets: [], npcAttackerOf: new Map([[13, 902]]), npcHostiles: [801, 802] };
    assert.deepStrictEqual(pairs(assignHuntTargets(idle)),
      [[11, "npc", 801], [12, "npc", 802], [13, "npc", 902], [14, "npc", 801]],
      "without players: the attacked ship fires back, the others round robin over hostile NPCs");
    assert.deepStrictEqual(pairs(assignHuntTargets({ ...idle, mode: "defend" })),
      [[11, "none", 0], [12, "none", 0], [13, "npc", 902], [14, "none", 0]], "defend: only the fire back");

    const aggressed = assignHuntTargets({ ...base, legacyAggressorOf: new Map([[12, PLAYER]]) });
    assert.deepStrictEqual(aggressed.get(12), { cls: "legacy", targetId: PLAYER }, "a player aggressor comes first");
    assert.deepStrictEqual(pairs(aggressed).filter((p) => p[1] === "npc").map((p) => p[0]), [13, 14]);
  });
};
