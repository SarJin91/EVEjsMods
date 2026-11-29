"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { createNpcHostility } = require("../../lib/npcHostility/service");
const { startNpcHostility, createUnavailableNpcHostility } = require("../../lib/npcHostility");
const { settingsOf } = require("../../lib/npcHostility/schema");

const SYSTEM = 30000142;
const CALDARI = 500001;
const GURISTAS = 500010;
const ROWS = Object.freeze([{ fromId: CALDARI, toId: GURISTAS, standing: -9 }]);
const SETTINGS = Object.freeze({ enabled: true, hostileBelowStanding: 0, vetoFriendlyTable: true,
  excludeKinds: Object.freeze(["lneTraffic"]), maxScanEntities: 2000, maxCandidates: 16, maxEngaged: 3,
  maxRepairs: 1, ledgerTtlMs: 10000, maxSweepPerCall: 4, repairQuarantineMs: 5000 });

const RETURN_FIRE = Object.freeze({ ...SETTINGS, returnFireEnabled: true,
  responderKinds: Object.freeze(["asteroidBeltRat", "gateRats"]), responderSiteContent: true,
  responderPriority: "attackerFirst", maxResponsesPerSync: 16 });

function fakeScene() {
  const calls = { engage: [], releaseAttacker: [], releaseTarget: [], inspect: 0, scanOpts: null, borrows: [],
    readResponder: 0, respond: [], releaseResponder: [], respondInputs: [] };
  const state = { gone: new Set(), lost: new Set(), candidates: [], failRelease: false, orders: new Map(),
    foreign: new Set(), flagged: new Set(), failTarget: new Set(), busy: new Set(), noRespond: new Set(),
    kinds: new Map() };
  const scene = {
    readCandidates(systemId, opts) {
      calls.scanOpts = opts;
      return { ok: true, candidates: state.candidates, skipped: {} };
    },
    inspect(systemId, { attackerId, targetId }) {
      calls.inspect += 1;
      return { ok: true, attacker: state.gone.has(attackerId) ? "gone" : state.lost.has(attackerId) ? "lost" : "ok",
        target: state.gone.has(targetId) ? "gone" : "ok" };
    },
    engage(systemId, input) {
      calls.engage.push(input);
      if (state.gone.has(input.targetId)) return { ok: false, reason: "GONE" };
      const profile = input.targetProfileFlag === true;
      if (!input.targetEngaged && state.flagged.has(input.targetId) && !profile && !input.targetStrayFlag) {
        return { ok: false, reason: "FOREIGN_FLAG" };
      }
      return { ok: true, borrow: { attackerKindBefore: state.kinds.get(input.attackerId) || "beltNavy",
        attackerHadFlag: false, attackerGuarded: false,
        target: input.targetEngaged ? null : { kindBefore: null, hadFlag: profile, retagged: true, guarded: true } } };
    },
    releaseAttacker(systemId, input) {
      calls.releaseAttacker.push(input.attackerId);
      return state.failRelease ? { ok: false, reason: "BROKEN" } : { ok: true, state: "released" };
    },
    releaseTarget(systemId, input) {
      calls.releaseTarget.push(input.targetId);
      calls.borrows.push(input.borrow);
      if (state.failTarget.has(input.targetId)) return { ok: false, reason: "BROKEN", kindRestored: false };
      return state.failRelease ? { ok: false, reason: "BROKEN" } : { ok: true, state: "released" };
    },
    readResponder(systemId, { responderId }) {
      calls.readResponder += 1;
      if (state.gone.has(responderId)) return { ok: true, state: "gone", orderTargetId: 0 };
      if (state.foreign.has(responderId)) return { ok: true, state: "foreign", orderTargetId: 0 };
      const own = state.orders.get(responderId);
      return own ? { ok: true, state: "own", orderTargetId: own } : { ok: true, state: "none", orderTargetId: 0 };
    },
    respond(systemId, input) {
      const { responderId, attackerIds } = input;
      calls.respond.push([responderId, [...attackerIds]]);
      calls.respondInputs.push({ ...input, attackerIds: [...attackerIds] });
      if (state.foreign.has(responderId) && input.replaceOrder !== true) return { ok: false, reason: "OWNED" };
      if (input.priority === "playerFirst" && state.busy.has(responderId)) return { ok: false, reason: "BUSY_PLAYER" };
      if (state.noRespond.has(responderId)) return { ok: false, reason: "NO_ATTACKER" };
      const present = attackerIds.filter((id) => !state.gone.has(id));
      if (present.length === 0) return { ok: false, reason: "NO_ATTACKER" };
      const unchanged = state.orders.get(responderId) === present[0];
      state.orders.set(responderId, present[0]);
      return { ok: true, attackerId: present[0], unchanged };
    },
    releaseResponder(systemId, { responderId, clearIds }) {
      calls.releaseResponder.push([responderId, [...clearIds]]);
      state.orders.delete(responderId);
      return { ok: true, state: "released" };
    },
  };
  const writes = () => calls.engage.length + calls.releaseAttacker.length + calls.releaseTarget.length
    + calls.respond.length + calls.releaseResponder.length;
  return { scene, calls, state, writes };
}

const candidate = (entityId, distanceMeters, extra = {}) => ({ entityId, distanceMeters, liveKind: null,
  hasFlag: false, ownOrder: false, vendorFactionId: GURISTAS, ownerId: 0, corporationId: 0, ...extra });

function boot(settings = SETTINGS, extra = {}) {
  const f = fakeScene();
  const clock = { t: 1000000, now() { return this.t; } };
  const svc = createNpcHostility({ scene: f.scene, standingRows: ROWS, friendly: () => true, settings, clock,
    nowMs: () => 0 });
  f.state.candidates = [candidate(201, 100, extra), candidate(202, 200, extra), candidate(203, 300, extra)];
  const scan = svc.scan({ systemId: SYSTEM, selfFactionId: CALDARI, center: { x: 0, y: 0, z: 0 }, rangeMeters: 1,
    probeEntityId: 101, excludeIds: [101, 102] });
  assert.deepStrictEqual(scan.hostiles.map((h) => h.entityId), [201, 202, 203]);
  return { f, clock, svc };
}

module.exports = ({ test }) => {
  test("NH3 declarative sync: idempotent, swap, release, gone, owner release, TTL sweep and ledger cap", () => {
    const { f, clock, svc } = boot();
    const first = svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: 201 },
      { entityId: 102, targetId: 201 }] });
    assert.deepStrictEqual([first.ok, first.engaged], [true, [101, 102]]);
    assert.deepStrictEqual(f.calls.engage.map((e) => [e.attackerId, e.targetEngaged, e.engagementKind]),
      [[101, false, "lneHostility"], [102, true, "lneHostility"]], "the second attacker shares the target");
    const before = f.writes();
    const again = svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: 201 },
      { entityId: 102, targetId: 201 }] });
    assert.deepStrictEqual([again.kept, again.engaged, again.released], [[101, 102], [], []]);
    assert.strictEqual(f.writes() - before, 0, "the same list writes nothing");

    const swap = svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: 202 },
      { entityId: 102, targetId: 0 }] });
    assert.deepStrictEqual([swap.released.sort(), swap.engaged], [[101, 102], [101]]);
    assert.deepStrictEqual(f.calls.releaseTarget, [201], "201 lost its last attacker");
    assert.strictEqual(svc.getStatus().attackers, 1);

    f.state.lost.add(101);
    const repaired = svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: 202 }] });
    assert.deepStrictEqual(repaired.kept, [101]);
    assert.strictEqual(svc.getStatus().counters.repaired, 1);
    const limit = svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: 202 }] });
    assert.deepStrictEqual(limit.refused.map((r) => r.reason), ["REPAIR_LIMIT"]);
    f.state.lost.clear();

    f.state.gone.add(203);
    const gone = svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: 203 }] });
    assert.deepStrictEqual([gone.engaged, gone.refused.map((r) => r.reason)], [[], ["GONE"]]);
    assert.strictEqual(svc.getStatus().attackers, 0, "GONE leaves no entry");
    f.state.gone.clear();

    svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: 203 }] });
    svc.sync({ ownerKey: "g2", systemId: SYSTEM, attackers: [{ entityId: 111, targetId: 201 }] });
    f.state.gone.add(203);
    const vanished = svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: 203 }] });
    assert.deepStrictEqual(vanished.released, [101], "a target gone releases its attacker");
    f.state.gone.clear();

    svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: 203 }] });
    assert.deepStrictEqual(svc.releaseOwner("g1"), { ok: true, released: 1 });
    assert.strictEqual(svc.getStatus().owners, 1, "g2 stays");

    clock.t += SETTINGS.ledgerTtlMs + 1;
    svc.sync({ ownerKey: "g3", systemId: SYSTEM, attackers: [] });
    assert.strictEqual(svc.getStatus().counters.swept, 1, "g2 swept after the TTL");
    assert.strictEqual(svc.getStatus().attackers, 0);

    const full = svc.sync({ ownerKey: "g4", systemId: SYSTEM, attackers: [201, 202, 203, 204]
      .map((t, i) => ({ entityId: 121 + i, targetId: t === 204 ? 201 : t })) });
    assert.deepStrictEqual(full.refused.map((r) => [r.entityId, r.reason]), [[124, "LEDGER_FULL"]]);
    svc.stop();
    assert.deepStrictEqual([svc.getStatus().state, svc.getStatus().attackers, svc.getStatus().targets],
      ["stopped", 0, 0]);
    assert.strictEqual(svc.sync({ ownerKey: "g4", systemId: SYSTEM, attackers: [] }).reason, "STOPPED");
  });

  test("NH6 scene release, flag ownership, repair quarantine across passes, stray flags, cut after hostility", () => {
    const { f, clock, svc } = boot();
    assert.ok(!Object.prototype.hasOwnProperty.call(f.calls.scanOpts, "maxCandidates"), "the scene does not cut");
    svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: 201 }] });
    svc.sync({ ownerKey: "g2", systemId: SYSTEM + 1, attackers: [{ entityId: 111, targetId: 202 }] });
    assert.deepStrictEqual([svc.ownsFlag(101), svc.ownsFlag(201), svc.ownsFlag(999)], [true, true, false]);
    assert.deepStrictEqual(svc.releaseSystem(SYSTEM), { ok: true, released: 1 });
    assert.deepStrictEqual([f.calls.releaseAttacker, f.calls.releaseTarget], [[101], [201]]);
    assert.deepStrictEqual([svc.ownsFlag(101), svc.ownsFlag(201), svc.getStatus().attackers], [false, false, 1]);
    assert.deepStrictEqual(svc.releaseSystem(SYSTEM), { ok: true, released: 0 });
    assert.strictEqual(svc.getStatus().counters.sceneReleased, 1);
    svc.releaseOwner("g2");

    f.state.lost.add(121);
    const pass = () => svc.sync({ ownerKey: "g3", systemId: SYSTEM, attackers: [{ entityId: 121, targetId: 203 }] });
    assert.deepStrictEqual(pass().engaged, [121]);
    assert.deepStrictEqual(pass().kept, [121], "first repair");
    assert.deepStrictEqual(pass().refused.map((r) => r.reason), ["REPAIR_LIMIT"]);
    const scanOf = () => svc.scan({ systemId: SYSTEM, selfFactionId: CALDARI, center: { x: 0, y: 0, z: 0 },
      rangeMeters: 1, probeEntityId: 121, excludeIds: [121] }).hostiles.map((h) => h.entityId);
    assert.deepStrictEqual(scanOf(), [201, 202], "a quarantined target is not offered");
    const engagesBefore = f.calls.engage.length;
    assert.deepStrictEqual(pass().refused.map((r) => r.reason), ["QUARANTINED"]);
    assert.strictEqual(f.calls.engage.length, engagesBefore, "no new engage in the quarantine");
    clock.t += SETTINGS.repairQuarantineMs + 1;
    assert.deepStrictEqual(scanOf(), [201, 202, 203], "back after the quarantine");
    f.state.lost.clear();
    svc.releaseOwner("g3");

    svc.sync({ ownerKey: "g4", systemId: SYSTEM, attackers: [{ entityId: 131, targetId: 201 }] });
    f.state.failRelease = true;
    svc.sync({ ownerKey: "g4", systemId: SYSTEM, attackers: [{ entityId: 131, targetId: 0 }] });
    f.state.failRelease = false;
    assert.deepStrictEqual([svc.ownsFlag(131), svc.ownsFlag(201)], [true, true], "a failed release leaves a stray flag");
    f.state.candidates = [candidate(201, 100, { hasFlag: true }), candidate(204, 150, { hasFlag: true })];
    assert.deepStrictEqual(scanOf(), [201], "own stray flag is usable, a foreign flag is not");
    svc.sync({ ownerKey: "g4", systemId: SYSTEM, attackers: [{ entityId: 132, targetId: 201 }] });
    const last = f.calls.engage[f.calls.engage.length - 1];
    assert.deepStrictEqual([last.targetStrayFlag, last.attackerStrayFlag], [true, false]);

    const narrow = createNpcHostility({ scene: f.scene, standingRows: ROWS, friendly: () => true,
      settings: { ...SETTINGS, maxCandidates: 1 }, clock, nowMs: () => 0 });
    f.state.candidates = [candidate(301, 10, { vendorFactionId: CALDARI }), candidate(302, 20)];
    assert.deepStrictEqual(narrow.scan({ systemId: SYSTEM, selfFactionId: CALDARI, center: { x: 0, y: 0, z: 0 },
      rangeMeters: 1, probeEntityId: 121, excludeIds: [] }).hostiles.map((h) => h.entityId), [302],
    "a closer friendly NPC does not push the hostile one out");
  });

  test("NH3b start refusals and the unavailable facade", () => {
    const config = { npcHostility: { ...RETURN_FIRE, excludeKinds: "lneTraffic", responderKinds: "asteroidBeltRat",
      miningWaveResponds: false } };
    const clock = { now: () => 0 };
    assert.strictEqual(startNpcHostility({ config: { npcHostility: { ...config.npcHostility, enabled: false } }, clock })
      .reason, "disabled_by_config");
    const adapter = (rows, check = { ok: true }) => ({ getNpcHostilityScene: () => fakeScene().scene,
      checkNpcHostilityScene: () => check, readNpcStandingRows: () => ({ ok: true, rows }) });
    assert.deepStrictEqual(startNpcHostility({ config, clock, adapter: adapter(ROWS,
      { ok: false, reason: "SEAM_UNAVAILABLE", missing: ["space/runtime"] }) }),
    { ok: false, reason: "NPC_HOSTILITY_SEAM_UNAVAILABLE", detail: "space/runtime" });
    assert.strictEqual(startNpcHostility({ config, clock, adapter: adapter([]) }).reason, "NPC_STANDINGS_EMPTY");
    const lines = [];
    const started = startNpcHostility({ config, clock, adapter: adapter(ROWS), friendly: () => true,
      logger: { log: (l) => lines.push(l) } });
    assert.strictEqual(started.ok, true);
    assert.deepStrictEqual(lines, ["npcHostility: running pairs=1 hostilePairs=1"]);
    assert.strictEqual(started.npcHostility.getStatus().state, "ready");
    assert.strictEqual(startNpcHostility({ config: { npcHostility: { ...config.npcHostility,
      responderPriority: "never" } }, clock, adapter: adapter(ROWS) }).reason, "INVALID_SETTINGS");
    const waves = (on) => settingsOf({ npcHostility: { ...config.npcHostility, miningWaveResponds: on } })
      .settings.responderKinds;
    assert.deepStrictEqual([waves(false), waves(true)], [["asteroidBeltRat"], ["asteroidBeltRat", "lneMiningWave"]],
      "mining waves return fire only with their flag");
    const off = createUnavailableNpcHostility("disabled_by_config");
    assert.deepStrictEqual([off.getStatus().state, off.scan().ok, off.releaseOwner("g").released], ["disabled_by_config",
      false, 0]);
    assert.deepStrictEqual([off.getStatus().responders, off.getStatus().counters.responded], [0, 0]);
  });

  test("NH10 return fire: respond in the same sync, idempotent, retarget on release, owned, flag off, budget", () => {
    const eligible = { responderEligible: true };
    const { f, svc } = boot(RETURN_FIRE, eligible);
    const g1 = (attackers) => svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers });
    const first = g1([{ entityId: 101, targetId: 201 }, { entityId: 102, targetId: 201 }]);
    assert.deepStrictEqual([first.engaged, first.responded], [[101, 102], [201]]);
    assert.deepStrictEqual(f.calls.respond, [[201, [101, 102]]]);
    assert.deepStrictEqual([svc.getStatus().responders, svc.getStatus().counters.responded], [1, 1]);
    const before = f.writes();
    const again = g1([{ entityId: 101, targetId: 201 }, { entityId: 102, targetId: 201 }]);
    assert.deepStrictEqual(again.responded, []);
    assert.strictEqual(f.writes() - before, 0, "a second sync writes nothing");

    g1([{ entityId: 101, targetId: 201 }, { entityId: 102, targetId: 0 }]);
    assert.strictEqual(f.calls.respond.length, 1, "releasing another attacker leaves the response");
    g1([{ entityId: 101, targetId: 201 }, { entityId: 102, targetId: 201 }]);
    g1([{ entityId: 101, targetId: 0 }, { entityId: 102, targetId: 201 }]);
    assert.deepStrictEqual(f.calls.respond.at(-1), [201, [102]], "the rat turns to the remaining attacker");
    assert.deepStrictEqual([f.state.orders.get(201), svc.getStatus().counters.retargeted], [102, 1]);
    g1([{ entityId: 102, targetId: 0 }]);
    assert.deepStrictEqual(f.calls.borrows.at(-1), { kindBefore: null, hadFlag: false, retagged: true, guarded: true,
      responded: true, clearIds: [102] }, "the last attacker leaves: the target release resumes the rat");
    assert.strictEqual(svc.getStatus().responders, 0);

    svc.sync({ ownerKey: "g3", systemId: SYSTEM, attackers: [{ entityId: 121, targetId: 202 }] });
    assert.deepStrictEqual(f.state.orders.get(202), 121);
    g1([{ entityId: 202, targetId: 0 }]);
    const owned = svc.sync({ ownerKey: "g3", systemId: SYSTEM, attackers: [{ entityId: 121, targetId: 202 }] });
    assert.deepStrictEqual(owned.refused.map((r) => [r.entityId, r.reason]), [[202, "OWNED"]]);
    assert.deepStrictEqual(f.calls.releaseResponder.at(-1), [202, [121]], "a member of an owner stops responding");
    const responds = f.calls.respond.length;
    svc.sync({ ownerKey: "g3", systemId: SYSTEM, attackers: [{ entityId: 121, targetId: 202 }] });
    assert.strictEqual(f.calls.respond.length, responds, "never again for that target");
    svc.stop();

    const sub1 = boot({ ...RETURN_FIRE, returnFireEnabled: false }, eligible);
    sub1.svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: 201 }] });
    sub1.f.state.failRelease = true;
    sub1.svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: 0 }] });
    sub1.f.state.failRelease = false;
    assert.deepStrictEqual([sub1.f.calls.readResponder, sub1.f.calls.respond.length,
      sub1.f.calls.releaseResponder.length], [0, 0, 0], "return fire off = no responder calls");
    assert.strictEqual(sub1.f.calls.borrows[0].responded, false);
    sub1.svc.releaseSystem(SYSTEM);
    assert.deepStrictEqual(sub1.f.calls.borrows.at(-1), { kindBefore: null, hadFlag: true, retagged: true,
      guarded: true, responded: false, clearIds: [] }, "a kind not restored is retried by the scene release");
    const retries = sub1.f.calls.releaseTarget.length;
    sub1.svc.releaseSystem(SYSTEM);
    assert.strictEqual(sub1.f.calls.releaseTarget.length, retries, "retried until it succeeds");

    const one = boot({ ...RETURN_FIRE, maxResponsesPerSync: 1 }, eligible);
    const pair = [{ entityId: 101, targetId: 201 }, { entityId: 102, targetId: 202 }];
    assert.deepStrictEqual(one.svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: pair }).responded, [201]);
    assert.deepStrictEqual(one.svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: pair }).responded, [202]);
  });

  const HUNTER = 301;
  const WINGMAN = 302;
  const navyScan = (svc) => svc.scan({ systemId: SYSTEM, selfFactionId: CALDARI, center: { x: 0, y: 0, z: 0 },
    rangeMeters: 1, probeEntityId: 101, excludeIds: [101, 102, 103] });
  const huntersIn = (f) => {
    f.state.candidates = [candidate(HUNTER, 100, { hasFlag: true, vendorFactionId: CALDARI }),
      candidate(WINGMAN, 120, { hasFlag: true, vendorFactionId: CALDARI }),
      candidate(303, 150, { hasFlag: true }), candidate(304, 200, { hasFlag: true, liveKind: "lne" })];
    f.state.flagged = new Set([HUNTER, WINGMAN, 303, 304]);
  };

  test("NH14 owner roster: a tagged profile flag is a navy target, a flag outside a roster and an LNE fleet are not", () => {
    const { f, svc } = boot(RETURN_FIRE);
    huntersIn(f);
    const plain = svc.sync({ ownerKey: "hunt:h1", systemId: SYSTEM, attackers: [{ entityId: HUNTER, targetId: 0 }] });
    assert.deepStrictEqual(plain, { ok: true, engaged: [], kept: [], released: [], refused: [], responded: [],
      countered: [], uncountered: [] }, "a roster without the new fields");
    assert.deepStrictEqual(navyScan(svc).hostiles, [], "without the profile flag every flagged ship is skipped");

    svc.sync({ ownerKey: "hunt:h1", systemId: SYSTEM, factionId: GURISTAS, profileFlag: true,
      attackers: [{ entityId: HUNTER, targetId: 0 }, { entityId: WINGMAN, targetId: 0 }] });
    assert.deepStrictEqual(navyScan(svc).hostiles.map((h) => [h.entityId, h.factionId]),
      [[HUNTER, GURISTAS], [WINGMAN, GURISTAS]], "Guristas by the owner tag despite the Caldari vendor faction");
    const navy = svc.sync({ ownerKey: "navy", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: HUNTER },
      { entityId: 102, targetId: 303 }, { entityId: 103, targetId: 304 }] });
    assert.deepStrictEqual(navy.engaged, [101]);
    assert.deepStrictEqual(navy.refused.map((r) => [r.entityId, r.reason]), [[102, "FOREIGN_FLAG"], [103, "FOREIGN_FLAG"]],
      "a flag outside a roster and an LNE fleet stay out");
    assert.deepStrictEqual(f.calls.engage[0].targetProfileFlag, true);
    assert.strictEqual(svc.ownsFlag(HUNTER), false, "the hunter flag is not ours");
    svc.sync({ ownerKey: "navy", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: 0 }] });
    assert.deepStrictEqual([f.calls.releaseTarget, f.calls.borrows[0].hadFlag], [[HUNTER], true],
      "the release keeps the profile flag");
  });

  test("NH15 counterattack of a target: replace order, idempotent, nearest attacker, uncounter, repair limit, busy", () => {
    const { f, clock, svc } = boot(RETURN_FIRE);
    huntersIn(f);
    const hunters = (h, w, extra = {}) => svc.sync({ ownerKey: "hunt:h1", systemId: SYSTEM, factionId: GURISTAS,
      profileFlag: true, replaceOrders: true, attackers: [{ entityId: HUNTER, targetId: h },
        { entityId: WINGMAN, targetId: w }], ...extra });
    const navy = (attackers) => svc.sync({ ownerKey: "navy", systemId: SYSTEM, attackers });
    hunters(0, 0);
    navyScan(svc);
    navy([{ entityId: 101, targetId: HUNTER }]);
    const first = hunters(101, 0);
    assert.deepStrictEqual(first.countered, [HUNTER]);
    assert.deepStrictEqual([f.calls.respondInputs[0].attackerIds, f.calls.respondInputs[0].replaceOrder,
      f.calls.respondInputs[0].priority], [[101], true, "attackerFirst"]);
    assert.strictEqual(svc.getStatus().countering, 1);
    const before = f.writes();
    assert.deepStrictEqual(hunters(101, 0).countered, []);
    assert.strictEqual(f.writes() - before, 0, "the same roster writes nothing");

    assert.deepStrictEqual(hunters(0, 0).uncountered, [HUNTER]);
    assert.deepStrictEqual(f.calls.releaseResponder.at(-1), [HUNTER, [101]]);
    navy([{ entityId: 101, targetId: HUNTER }, { entityId: 102, targetId: HUNTER }]);
    hunters(999, 0);
    assert.deepStrictEqual(f.calls.respond.at(-1), [HUNTER, [101, 102]], "a target outside its attackers: nearest one");
    assert.strictEqual(f.state.orders.get(HUNTER), 101);
    const released = navy([{ entityId: 101, targetId: 0 }, { entityId: 102, targetId: HUNTER }]);
    assert.deepStrictEqual(released.uncountered, [HUNTER], "the attacker release drops the counter in the same call");
    assert.deepStrictEqual([f.calls.releaseResponder.at(-1), f.state.orders.has(HUNTER)], [[HUNTER, [101]], false]);

    hunters(102, 0);
    f.state.orders.delete(HUNTER);
    hunters(102, 0);
    assert.strictEqual(svc.getStatus().counters.counterRepaired, 1);
    f.state.orders.delete(HUNTER);
    assert.deepStrictEqual(hunters(102, 0).refused.map((r) => r.reason), ["COUNTER_REPAIR_LIMIT"]);
    const responds = f.calls.respond.length;
    assert.deepStrictEqual(hunters(102, 0).refused.map((r) => r.reason), ["COUNTER_REPAIR_LIMIT"]);
    assert.strictEqual(f.calls.respond.length, responds, "blocked until the quarantine ends");
    clock.t += RETURN_FIRE.repairQuarantineMs + 1;
    assert.deepStrictEqual(hunters(102, 0).countered, [HUNTER]);

    navy([{ entityId: 101, targetId: WINGMAN }, { entityId: 102, targetId: HUNTER }]);
    f.state.busy.add(WINGMAN);
    const busy = hunters(102, 101, { counterPriority: "playerFirst" });
    assert.deepStrictEqual(busy.refused.map((r) => [r.entityId, r.reason]), [[WINGMAN, "BUSY_PLAYER"]]);
    assert.ok(svc.getStatus().counters.refusedBy.BUSY_PLAYER >= 1);
    svc.releaseOwner("hunt:h1");
    assert.strictEqual(svc.getStatus().countering, 0, "the owner release drops its counters");
  });

  test("NH18 counter refusals: budget, failed responder read, target without attackers", () => {
    const tight = boot({ ...RETURN_FIRE, maxResponsesPerSync: 0 });
    huntersIn(tight.f);
    const hunters = (svc, h) => svc.sync({ ownerKey: "hunt:h1", systemId: SYSTEM, factionId: GURISTAS,
      profileFlag: true, replaceOrders: true, attackers: [{ entityId: HUNTER, targetId: h },
        { entityId: WINGMAN, targetId: 0 }] });
    hunters(tight.svc, 0);
    navyScan(tight.svc);
    tight.svc.sync({ ownerKey: "navy", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: HUNTER }] });
    assert.deepStrictEqual(hunters(tight.svc, 101).refused.map((r) => [r.entityId, r.targetId, r.reason]),
      [[HUNTER, 101, "BUDGET"]]);
    assert.strictEqual(tight.f.calls.respond.length, 0);
    assert.strictEqual(tight.svc.getStatus().counters.refusedBy.BUDGET, 1);

    const broken = boot(RETURN_FIRE);
    huntersIn(broken.f);
    broken.f.scene.readResponder = () => ({ ok: false, reason: "BROKEN" });
    hunters(broken.svc, 0);
    navyScan(broken.svc);
    broken.svc.sync({ ownerKey: "navy", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: HUNTER }] });
    assert.deepStrictEqual(hunters(broken.svc, 101).refused.map((r) => [r.entityId, r.reason]),
      [[HUNTER, "READ_FAILED"]]);

    const self = boot(RETURN_FIRE);
    self.svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: [{ entityId: 101, targetId: 201 }] });
    const lone = self.svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers: [{ entityId: 201, targetId: 101 },
      { entityId: 101, targetId: 0 }] });
    assert.deepStrictEqual(lone.refused.map((r) => [r.entityId, r.targetId, r.reason]), [[201, 101, "NO_ATTACKER"]],
      "the target lost its last attacker earlier in the same sync");
  });

  test("NH16 retry queue overflow, sweep rotation, release of an eligible target, one write budget per sync", () => {
    const tight = boot({ ...SETTINGS, maxEngaged: 2, maxSweepPerCall: 1 });
    const g1 = (svc, attackers) => svc.sync({ ownerKey: "g1", systemId: SYSTEM, attackers });
    tight.f.state.failTarget = new Set([201, 202, 203]);
    for (const target of [201, 202]) {
      g1(tight.svc, [{ entityId: 101, targetId: target }]);
      g1(tight.svc, [{ entityId: 101, targetId: 0 }]);
    }
    const mark = tight.f.calls.releaseTarget.length;
    for (let i = 0; i < 3; i += 1) g1(tight.svc, []);
    assert.deepStrictEqual(tight.f.calls.releaseTarget.slice(mark), [202, 201, 202], "a failed retry goes to the end");
    g1(tight.svc, [{ entityId: 101, targetId: 203 }]);
    g1(tight.svc, [{ entityId: 101, targetId: 0 }]);
    assert.strictEqual(tight.svc.getStatus().counters.pendingKindDropped, 1);
    assert.deepStrictEqual(tight.f.calls.releaseTarget.slice(-3), [203, 202, 201],
      "the dropped entry gets a last attempt before the sweep");

    const rf = boot({ ...RETURN_FIRE, maxEngaged: 8 }, { responderEligible: true });
    rf.f.state.noRespond.add(201);
    g1(rf.svc, [{ entityId: 101, targetId: 201 }]);
    rf.f.state.orders.set(201, 101);
    g1(rf.svc, [{ entityId: 101, targetId: 0 }]);
    assert.strictEqual(rf.f.calls.borrows.at(-1).responded, true, "an eligible target is resumed on release");

    const one = boot({ ...RETURN_FIRE, maxEngaged: 8, maxResponsesPerSync: 1 }, { responderEligible: true });
    const roster = (a, c) => [{ entityId: 101, targetId: a }, { entityId: 102, targetId: 201 },
      { entityId: 103, targetId: c }, { entityId: 104, targetId: 202 }];
    g1(one.svc, roster(201, 202));
    g1(one.svc, roster(201, 202));
    assert.deepStrictEqual([one.f.state.orders.get(201), one.f.state.orders.get(202)], [101, 103]);
    const responds = one.f.calls.respond.length;
    const moved = g1(one.svc, roster(0, 0));
    assert.strictEqual(one.f.calls.respond.length - responds, 1, "one write for two moves");
    assert.deepStrictEqual([one.f.state.orders.get(201), one.f.state.orders.has(202)], [102, false]);
    assert.deepStrictEqual(one.f.calls.releaseResponder.at(-1), [202, [103]], "the second responder is released");
    assert.deepStrictEqual(moved.responded, []);
  });

  const TARGETS_ON = Object.freeze({ ...RETURN_FIRE, attackerTargetsEnabled: true, maxEngaged: 8 });
  const NAVY = 101;
  const BOSS = 401;

  function bootWithLedger(settings) {
    const ledgerModule = require("../../lib/npcHostility/ledger");
    const servicePath = require.resolve("../../lib/npcHostility/service");
    const cached = require.cache[servicePath];
    const original = ledgerModule.createLedger;
    const made = [];
    ledgerModule.createLedger = () => {
      const ledger = original();
      made.push(ledger);
      return ledger;
    };
    delete require.cache[servicePath];
    try {
      const fresh = require(servicePath).createNpcHostility;
      const f = fakeScene();
      const clock = { t: 1000000, now() { return this.t; } };
      const svc = fresh({ scene: f.scene, standingRows: ROWS, friendly: () => true, settings, clock, nowMs: () => 0 });
      f.state.candidates = [candidate(201, 100), candidate(202, 200)];
      svc.scan({ systemId: SYSTEM, selfFactionId: CALDARI, center: { x: 0, y: 0, z: 0 }, rangeMeters: 1,
        probeEntityId: NAVY, excludeIds: [NAVY] });
      return { f, clock, svc, ledger: made[0] };
    } finally {
      ledgerModule.createLedger = original;
      require.cache[servicePath] = cached;
    }
  }

  const huntersSync = (svc, targetId) => svc.sync({ ownerKey: "hunt:h1", systemId: SYSTEM, factionId: GURISTAS,
    profileFlag: true, replaceOrders: true, attackers: [{ entityId: HUNTER, targetId }] });
  const navySync = (svc, targetId) => svc.sync({ ownerKey: "navy", systemId: SYSTEM,
    attackers: [{ entityId: NAVY, targetId }] });
  const bossSync = (svc, targetId) => svc.sync({ ownerKey: "boss", systemId: SYSTEM,
    attackers: [{ entityId: BOSS, targetId }] });
  const hunterSeen = (f) => {
    f.state.candidates = [candidate(HUNTER, 100, { hasFlag: true, vendorFactionId: CALDARI }), candidate(201, 300)];
    f.state.flagged = new Set([HUNTER]);
  };

  test("NH19 an attacker from the ledger is a target: piggyback engage, idempotent, flag off refuses", () => {
    const { f, svc, ledger } = bootWithLedger(TARGETS_ON);
    assert.deepStrictEqual(huntersSync(svc, 201).engaged, [HUNTER]);
    hunterSeen(f);
    assert.deepStrictEqual(navyScan(svc).hostiles.map((h) => [h.entityId, h.factionId, h.attackingId]),
      [[HUNTER, GURISTAS, 0], [201, GURISTAS, 0]], "the hunter busy with a rat is offered to the navy");
    const navy = navySync(svc, HUNTER);
    assert.deepStrictEqual([navy.engaged, navy.refused, navy.cascaded], [[NAVY], [], []]);
    const last = f.calls.engage.at(-1);
    assert.deepStrictEqual([last.attackerId, last.targetId, last.targetEngaged, last.engagementKind],
      [NAVY, HUNTER, true, "lneHostility"], "the navy takes the hunter's engagement kind");
    const entry = ledger.targets.get(HUNTER);
    assert.deepStrictEqual([entry.piggyback, entry.hadFlag, entry.retagged, entry.guarded, entry.responder.eligible,
      entry.counter], [true, true, false, false, false, null]);
    assert.strictEqual(ledger.targets.get(201).piggyback, false);

    const before = f.writes();
    assert.deepStrictEqual(huntersSync(svc, 201).kept, [HUNTER]);
    assert.deepStrictEqual(navySync(svc, HUNTER).kept, [NAVY]);
    assert.strictEqual(f.writes() - before, 0, "a second sync of both owners writes nothing");

    navySync(svc, 0);
    assert.deepStrictEqual([f.calls.releaseAttacker, f.calls.releaseTarget, ledger.targets.has(HUNTER)],
      [[NAVY], [], false], "the piggyback entry leaves the ledger only");
    assert.deepStrictEqual(huntersSync(svc, 201).kept, [HUNTER]);

    const off = bootWithLedger({ ...RETURN_FIRE, maxEngaged: 8 });
    huntersSync(off.svc, 201);
    hunterSeen(off.f);
    assert.deepStrictEqual(navyScan(off.svc).hostiles.map((h) => h.entityId), [201], "flag off skips the hunter");
    const refused = navySync(off.svc, HUNTER);
    assert.deepStrictEqual(refused.refused.map((r) => [r.entityId, r.reason]), [[NAVY, "SELF_ENGAGED"]]);
    assert.ok(!Object.prototype.hasOwnProperty.call(refused, "cascaded"), "flag off keeps the result shape");
  });

  test("NH20 releasing or retargeting an attacker that is a target releases its attackers in the same call", () => {
    const chain = () => {
      const env = bootWithLedger(TARGETS_ON);
      huntersSync(env.svc, 201);
      navySync(env.svc, HUNTER);
      assert.deepStrictEqual(bossSync(env.svc, NAVY).engaged, [BOSS]);
      return env;
    };
    const a = chain();
    const released = huntersSync(a.svc, 0);
    assert.deepStrictEqual([released.released, released.cascaded], [[HUNTER], [NAVY, BOSS]]);
    assert.deepStrictEqual([a.f.calls.releaseAttacker, a.f.calls.releaseTarget], [[HUNTER, NAVY, BOSS], [201]],
      "no target release for a piggyback entry");
    const status = a.svc.getStatus();
    assert.deepStrictEqual([status.attackers, status.targets, status.counters.cascadeReleased], [0, 0, 2]);

    const b = bootWithLedger(TARGETS_ON);
    huntersSync(b.svc, 201);
    navySync(b.svc, HUNTER);
    b.f.state.candidates = [candidate(NAVY, 100, { vendorFactionId: CALDARI, liveKind: "lneHostility" }),
      candidate(201, 300)];
    b.svc.scan({ systemId: SYSTEM, selfFactionId: GURISTAS, center: { x: 0, y: 0, z: 0 }, rangeMeters: 1,
      probeEntityId: HUNTER, excludeIds: [HUNTER] });
    const turned = huntersSync(b.svc, NAVY);
    assert.deepStrictEqual([turned.released, turned.cascaded, turned.engaged], [[HUNTER], [NAVY], [HUNTER]]);
    assert.deepStrictEqual([b.f.calls.engage.at(-1).targetEngaged, b.f.calls.engage.at(-1).engagementKind],
      [false, "beltNavy"], "the navy ship is a plain target with its restored kind, not the borrowed one");
    assert.strictEqual(b.ledger.targets.get(NAVY).piggyback, false);
    assert.deepStrictEqual(navySync(b.svc, HUNTER).countered, [NAVY], "the navy fires back next pass");

    const c = chain();
    assert.deepStrictEqual(c.svc.releaseOwner("hunt:h1"), { ok: true, released: 1 });
    assert.deepStrictEqual([c.f.calls.releaseAttacker, c.svc.getStatus().counters.cascadeReleased],
      [[HUNTER, NAVY, BOSS], 2]);

    const d = chain();
    d.svc.stop();
    assert.deepStrictEqual([d.f.calls.releaseAttacker, d.f.calls.releaseTarget], [[HUNTER, NAVY, BOSS], [201]]);
    assert.strictEqual(d.svc.getStatus().counters.cascadeReleased, 2);

    const e = chain();
    e.clock.t += TARGETS_ON.ledgerTtlMs + 1;
    const swept = e.svc.sync({ ownerKey: "g9", systemId: SYSTEM, attackers: [] });
    assert.deepStrictEqual([swept.cascaded, e.f.calls.releaseAttacker, e.f.calls.releaseTarget],
      [[NAVY, BOSS], [HUNTER, NAVY, BOSS], [201]]);
    assert.deepStrictEqual([e.svc.getStatus().counters.swept, e.svc.getStatus().attackers], [1, 0]);

    const g = bootWithLedger(TARGETS_ON);
    huntersSync(g.svc, 201);
    navySync(g.svc, HUNTER);
    g.ledger.addAttacker({ entityId: 201, systemId: SYSTEM, ownerKey: "crafted", targetId: 501, kindBefore: null,
      hadFlag: true, guarded: false, engagementKind: "lneHostility", syncedAt: g.clock.t, repairs: 0 });
    const engages = g.f.calls.engage.length;
    const cycle = g.svc.sync({ ownerKey: "x", systemId: SYSTEM, attackers: [{ entityId: 501, targetId: NAVY }] });
    assert.deepStrictEqual(cycle.refused.map((r) => [r.entityId, r.targetId, r.reason]), [[501, NAVY, "CYCLE"]]);
    assert.strictEqual(g.f.calls.engage.length, engages);
    assert.strictEqual(g.svc.getStatus().counters.refusedBy.CYCLE, 1);
  });

  test("NH21 scan by ids: no hostility or range filter, foreign flag skipped, hints for the next sync", () => {
    const f = fakeScene();
    const clock = { now: () => 1000000 };
    const svc = createNpcHostility({ scene: f.scene, standingRows: ROWS, friendly: () => true, settings: TARGETS_ON,
      clock, nowMs: () => 0 });
    f.state.candidates = [candidate(602, 100, { hasFlag: true }), candidate(601, 500, { vendorFactionId: CALDARI })];
    f.state.flagged = new Set([602]);
    const read = svc.scan({ systemId: SYSTEM, ids: [601, 602], probeEntityId: NAVY, excludeIds: [NAVY] });
    assert.deepStrictEqual(read, { ok: true, hostiles: [{ entityId: 601, distanceMeters: 500, factionId: CALDARI,
      attackingId: 0 }] }, "a neutral entity comes back, a foreign flag does not");
    assert.deepStrictEqual([f.calls.scanOpts.onlyIds, "center" in f.calls.scanOpts], [[601, 602], false]);
    const engaged = svc.sync({ ownerKey: "escort", systemId: SYSTEM, attackers: [{ entityId: NAVY, targetId: 601 }] });
    assert.deepStrictEqual([engaged.engaged, engaged.refused], [[NAVY], []]);

    const tooMany = Array.from({ length: TARGETS_ON.maxCandidates + 1 }, (_, i) => 700 + i);
    for (const ids of [[], tooMany, [601, 601], [0]]) {
      assert.strictEqual(svc.scan({ systemId: SYSTEM, ids, probeEntityId: NAVY, excludeIds: [] }).reason,
        "INVALID_INPUT");
    }
    assert.strictEqual(svc.scan({ systemId: SYSTEM, ids: [601], selfFactionId: -1, probeEntityId: NAVY,
      excludeIds: [] }).reason, "INVALID_INPUT");
  });

  test("NH22 an attacker of an excluded own kind is never offered as a target unless it attacks us; the attack "
    + "orbit reaches the scene", () => {
    const { f, svc } = bootWithLedger(TARGETS_ON);
    const ESCORT = 901;
    f.state.kinds.set(ESCORT, "lneTraffic");
    const escort = svc.sync({ ownerKey: "fleet:1", systemId: SYSTEM, replaceOrders: true, attackOrbitMeters: 2500,
      attackers: [{ entityId: ESCORT, targetId: 201 }] });
    assert.deepStrictEqual(escort.engaged, [ESCORT]);
    assert.strictEqual(f.calls.engage.at(-1).orbitMeters, 2500);
    f.state.candidates = [candidate(ESCORT, 100, { hasFlag: true, liveKind: "asteroidBeltRat" }), candidate(202, 200)];
    assert.deepStrictEqual(navyScan(svc).hostiles.map((h) => h.entityId), [202], "the escort is skipped");
    f.state.candidates = f.state.candidates.slice(0, 1);
    const self = svc.scan({ systemId: SYSTEM, ids: [ESCORT], probeEntityId: 201, excludeIds: [201] });
    assert.deepStrictEqual(self.hostiles.map((h) => [h.entityId, h.attackingId]), [[ESCORT, 201]],
      "self defence still sees the escort");
    assert.deepStrictEqual(huntersSync(svc, 201).engaged, [HUNTER]);
    assert.ok(!("orbitMeters" in f.calls.engage.at(-1)), "no orbit without the option");
    for (const attackOrbitMeters of ["2500", 0, 1.5]) {
      assert.strictEqual(svc.sync({ ownerKey: "fleet:1", systemId: SYSTEM, attackOrbitMeters,
        attackers: [{ entityId: ESCORT, targetId: 201 }] }).reason, "INVALID_INPUT");
    }
  });

  const DEFAULT_CONFIG = resolveConfig({ modDir: path.resolve(__dirname, "..", ".."),
    env: { EVEJS_DATA_ROOT: os.tmpdir() } }).config;

  function registryBoot(overrides) {
    const parsed = settingsOf({ npcHostility: { ...DEFAULT_CONFIG.npcHostility, attackerTargetsEnabled: true,
      ...overrides } });
    assert.strictEqual(parsed.ok, true, parsed.detail);
    const f = fakeScene();
    const engage = f.scene.engage;
    f.scene.engage = (systemId, input) => {
      const r = engage(systemId, input);
      if (r.ok && r.borrow.target && f.state.kinds.has(input.targetId)) {
        r.borrow.target = { kindBefore: f.state.kinds.get(input.targetId), hadFlag: false, retagged: false,
          guarded: false };
      }
      return r;
    };
    const presented = new Map();
    const clock = { t: 1000000, now() { return this.t; } };
    const svc = createNpcHostility({ scene: f.scene, standingRows: ROWS, friendly: () => true,
      settings: parsed.settings, clock, nowMs: () => 0,
      getAffiliation: () => ({ chainOf: () => ({ ok: false, reason: "NOT_FOUND" }) }),
      getTrafficPresented: (id) => presented.get(id) || { ok: true, found: false } });
    return { f, svc, presented, settings: parsed.settings };
  }

  const member = (factionId, relation = "MEMBER") => ({ ok: true, found: true, factionId, relation });
  const scanAs = (svc, selfFactionId, probeEntityId = 101) => svc.scan({ systemId: SYSTEM, selfFactionId,
    center: { x: 0, y: 0, z: 0 }, rangeMeters: 1, probeEntityId, excludeIds: [probeEntityId] });

  test("NH24 traffic ships: registry faction only, MEMBER fights, own kind decides, flag off, stale hints, "
    + "held counter", () => {
    const on = registryBoot({ trafficEnabled: true });
    const traffic = (id, d, extra) => candidate(id, d, { liveKind: "lneTraffic", vendorFactionId: CALDARI,
      ownerId: 1000125, corporationId: 1000125, ...extra });
    on.f.state.candidates = [traffic(701, 100), traffic(702, 200), traffic(703, 300)];
    on.presented.set(701, member(GURISTAS));
    on.presented.set(702, member(CALDARI, "ALIGNED"));
    assert.deepStrictEqual(scanAs(on.svc, CALDARI).hostiles.map((h) => [h.entityId, h.factionId]), [[701, GURISTAS]],
      "the Guristas member is a navy target, the civilians are not");
    assert.strictEqual(on.svc.getStatus().counters.registrySkipped, 2);
    assert.strictEqual(on.svc.getStatus().counters.registryTargets, 1);
    assert.deepStrictEqual(scanAs(on.svc, GURISTAS).hostiles, [], "the pirates do not get the civilians either");
    assert.deepStrictEqual(on.f.calls.scanOpts.excludeKinds, ["lne-duel", "lneHeavyEvent"]);

    on.f.state.kinds.set(704, "lneAmbient");
    on.f.state.kinds.set(701, "lneTraffic");
    on.f.state.kinds.set(705, "lneTraffic");
    scanAs(on.svc, CALDARI);
    assert.deepStrictEqual(on.svc.sync({ ownerKey: "pirates", systemId: SYSTEM,
      attackers: [{ entityId: 704, targetId: 701 }] }).engaged, [704]);
    assert.strictEqual(on.f.calls.engage.at(-1).engagementKind, "lneTraffic", "the pirate borrows the traffic kind");
    on.f.state.candidates = [candidate(201, 50)];
    scanAs(on.svc, CALDARI);
    assert.deepStrictEqual(on.svc.sync({ ownerKey: "fleet:1", systemId: SYSTEM,
      attackers: [{ entityId: 705, targetId: 201 }] }).engaged, [705]);
    on.f.state.candidates = [candidate(704, 100, { liveKind: "lneTraffic", hasFlag: true }), traffic(701, 150,
      { hasFlag: true }), candidate(705, 200, { liveKind: "asteroidBeltRat", hasFlag: true, vendorFactionId: CALDARI })];
    on.presented.set(704, member(CALDARI));
    on.presented.set(705, member(GURISTAS));
    assert.deepStrictEqual(scanAs(on.svc, CALDARI, 102).hostiles.map((h) => [h.entityId, h.factionId]),
      [[704, GURISTAS], [701, GURISTAS], [705, GURISTAS]],
      "the pirate goes by its vendor faction, the escort and its target by presented");

    const off = registryBoot({});
    off.f.state.kinds.set(705, "lneTraffic");
    off.f.state.candidates = [candidate(201, 50)];
    scanAs(off.svc, CALDARI);
    assert.deepStrictEqual(off.f.calls.scanOpts.excludeKinds, ["lne-duel", "lneHeavyEvent", "lneTraffic"]);
    off.svc.sync({ ownerKey: "fleet:1", systemId: SYSTEM, attackers: [{ entityId: 705, targetId: 201 }] });
    off.presented.set(705, member(GURISTAS));
    off.f.state.candidates = [candidate(705, 200, { liveKind: "asteroidBeltRat", hasFlag: true }), candidate(202, 300)];
    assert.deepStrictEqual(scanAs(off.svc, CALDARI, 102).hostiles.map((h) => h.entityId), [202],
      "flag off skips the escort");

    on.f.state.candidates = [candidate(206, 100)];
    scanAs(on.svc, CALDARI);
    on.f.scene.readCandidates = () => ({ ok: false, reason: "READ_FAILED" });
    assert.strictEqual(scanAs(on.svc, CALDARI).reason, "READ_FAILED");
    const stale = on.svc.sync({ ownerKey: "late", systemId: SYSTEM, attackers: [{ entityId: 111, targetId: 206 }] });
    assert.deepStrictEqual(stale.refused.map((r) => [r.entityId, r.reason]), [[111, "NOT_SCANNED"]],
      "a failed scan leaves no hints of the previous one");

    const held = registryBoot({ trafficEnabled: true });
    held.f.state.kinds.set(706, "lneTraffic");
    held.f.state.candidates = [traffic(706, 100)];
    held.presented.set(706, member(GURISTAS));
    const fleet = (targetId) => held.svc.sync({ ownerKey: "fleet:1", systemId: SYSTEM,
      attackers: [{ entityId: 706, targetId }] });
    assert.deepStrictEqual(fleet(0).countering, []);
    assert.deepStrictEqual(scanAs(held.svc, CALDARI).hostiles.map((h) => h.entityId), [706]);
    assert.deepStrictEqual(held.svc.sync({ ownerKey: "navy", systemId: SYSTEM,
      attackers: [{ entityId: 101, targetId: 706 }] }).engaged, [101]);
    const first = fleet(101);
    assert.deepStrictEqual([first.countered, first.countering], [[706], [706]]);
    const before = held.f.writes();
    assert.deepStrictEqual(fleet(101).countering, [706], "a held counter stays in countering");
    assert.strictEqual(held.f.writes() - before, 0, "without a write");
  });
};
