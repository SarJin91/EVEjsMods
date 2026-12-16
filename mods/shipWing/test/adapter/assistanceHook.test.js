"use strict";

const assert = require("node:assert");
const { createAssistanceHook, installAssistanceHookFromGame, wrapEvaluateRemoteAssistance, CONSUMER,
  MODULE_PATH } = require("../../lib/adapter/assistanceHook");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");
const { createCrimewatch } = require("../vendor/realCrimewatch");

const PILOT = 140000010;
const RIVAL = 140000011;
const THIRD = 140000012;
const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const SCENE = { systemID: 30000142, system: { solarSystemID: 30000142 } };

const isTwin = (entity) => Boolean(entity && entity.twin === true);
const twinOf = (ownerID, itemID = 1) => ({ itemID, kind: "ship", ownerID, characterID: 0, twin: true });
const shipOf = (charId, itemID = 2) => ({ itemID, kind: "ship", ownerID: charId, characterID: charId,
  session: { characterID: charId } });

module.exports = ({ test }) => {
  test("AH1 one pilot on both sides -> the original is not called and each call gets its own success object; a twin of "
    + "another pilot, a stranger, an NPC, no entity, no twin at all or an error in the check -> the original once with "
    + "the same this and arguments", () => {
    const calls = [];
    const counted = [];
    const answer = { success: false, errorMsg: "SafetyActivated" };
    function original(...args) {
      calls.push([this, args]);
      return answer;
    }
    const wrapped = wrapEvaluateRemoteAssistance(original, { isTwin, count: (name) => counted.push(name) });
    const own = [[twinOf(PILOT), shipOf(PILOT)], [twinOf(PILOT), twinOf(PILOT, 3)], [shipOf(PILOT), twinOf(PILOT)],
      [twinOf(PILOT), { ...shipOf(PILOT), session: { charID: PILOT }, characterID: 0 }],
      [twinOf(PILOT), { ...shipOf(PILOT), session: null }]];
    for (const [source, target] of own) assert.deepStrictEqual(wrapped(SCENE, source, target), { success: true });
    assert.notStrictEqual(wrapped(SCENE, ...own[0]), wrapped(SCENE, ...own[0]));
    assert.deepStrictEqual([calls.length, counted.every((name) => name === "logi.assist.own")], [0, true]);
    counted.length = 0;
    const other = [[twinOf(PILOT), twinOf(RIVAL)], [twinOf(PILOT), shipOf(RIVAL)], [shipOf(RIVAL), twinOf(PILOT)],
      [twinOf(PILOT), { ...shipOf(PILOT), npcEntityType: "concord" }], [twinOf(PILOT), { ...shipOf(PILOT), entityType: "npc" }],
      [twinOf(PILOT), { itemID: 9, ownerID: PILOT }], [twinOf(0), twinOf(0)], [twinOf(PILOT), null], [null, twinOf(PILOT)],
      [shipOf(PILOT), shipOf(PILOT, 8)]];
    const self = {};
    for (const [source, target] of other) {
      calls.length = 0;
      assert.strictEqual(wrapped.call(self, SCENE, source, target, 5), answer);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0][0], self);
      assert.deepStrictEqual(calls[0][1], [SCENE, source, target, 5]);
    }
    assert.deepStrictEqual([counted.length, counted.every((name) => name === "logi.assist.vendor")],
      [other.length, true]);
    const failing = wrapEvaluateRemoteAssistance(original, { count() {}, isTwin: () => {
      throw new Error("boom");
    } });
    assert.strictEqual(failing(SCENE, ...own[0]), answer);
  });

  const states = {
    clean() {},
    "weapon, PvP and NPC timers": (api) => api.setCharacterCrimewatchDebugState(PILOT,
      { weaponTimerMs: MINUTE, pvpTimerMs: MINUTE, npcTimerMs: MINUTE }, { now: NOW }),
    suspect: (api) => api.setCharacterCrimewatchDebugState(PILOT, { suspect: true }, { now: NOW }),
    criminal: (api) => api.setCharacterCrimewatchDebugState(PILOT, { criminal: true }, { now: NOW }),
    "limited engagement": (api) => api.createOrRefreshLimitedEngagement(PILOT, THIRD, { now: NOW }),
    duel: (api) => api.createOrRefreshLimitedEngagement(PILOT, THIRD, { now: NOW, reason: "DUEL" }),
    "failed assistance write": (api, world) => {
      api.setCharacterCrimewatchDebugState(THIRD, { suspect: true }, { now: NOW });
      api.setSafetyLevel(PILOT, 0);
      world.failWrites = true;
      const failed = api.recordRemoteAssistance(SCENE, shipOf(PILOT), shipOf(THIRD), NOW);
      world.failWrites = false;
      assert.strictEqual(failed.success, false);
    },
  };

  test("AH2 the real evaluateRemoteAssistance: for a clean pilot, one with timers, a suspect, a criminal, in a limited "
    + "engagement, in a duel and with a failed assistance write, the shortcut gives the answer of the game with no "
    + "character read; recording it changes nothing; a stranger still gets the full check", () => {
    for (const [name, prepare] of Object.entries(states)) {
      const world = createCrimewatch({ characterIds: [PILOT, RIVAL, THIRD], nowMs: NOW });
      const { api } = world;
      const vendor = api.evaluateRemoteAssistance;
      prepare(api, world);
      const before = api.getCharacterCrimewatchState(PILOT, NOW);
      const hook = createAssistanceHook({ runtime: api, isTwin });
      assert.deepStrictEqual(hook.install(), { ok: true });
      const strangerArgs = [SCENE, twinOf(RIVAL), shipOf(PILOT), NOW];
      const stranger = api.evaluateRemoteAssistance(...strangerArgs);
      assert.deepStrictEqual(stranger, vendor(...strangerArgs), name);
      if (!["clean", "failed assistance write"].includes(name)) {
        assert.notStrictEqual(stranger.data.consequence, null, `${name}: the state has consequences for a stranger`);
      }
      const pairs = [[twinOf(PILOT), shipOf(PILOT)], [twinOf(PILOT), twinOf(PILOT, 3)], [shipOf(PILOT), twinOf(PILOT)]];
      for (const [source, target] of pairs) {
        world.reads = 0;
        const expected = vendor(SCENE, source, target, NOW);
        const vendorReads = world.reads;
        world.reads = 0;
        world.writes = 0;
        const got = api.evaluateRemoteAssistance(SCENE, source, target, NOW);
        assert.deepStrictEqual(got, expected, name);
        assert.deepStrictEqual([vendorReads > 0, world.reads], [true, 0], `${name}: character reads`);
        assert.strictEqual(api.recordRemoteAssistance(SCENE, source, target, NOW, got), got);
        assert.strictEqual(world.writes, 0, name);
      }
      assert.deepStrictEqual(api.getCharacterCrimewatchState(PILOT, NOW), before, `${name}: no flag taken over`);
    }
  });

  test("AH3 install: double install and a missing seam refused, uninstall restores the original, under an outer wrapper "
    + "the hook goes quiet; from the game: consumer or module missing -> a reason; the GAME_MODULES row", () => {
    const original = () => "vendor";
    const runtime = { evaluateRemoteAssistance: original };
    const hook = createAssistanceHook({ runtime, isTwin });
    assert.deepStrictEqual(hook.install(), { ok: true });
    assert.strictEqual(hook.install().reason, "ASSISTANCE_ALREADY_INSTALLED");
    assert.strictEqual(createAssistanceHook({ runtime, isTwin }).install().reason, "ASSISTANCE_ALREADY_INSTALLED");
    const inner = runtime.evaluateRemoteAssistance;
    assert.deepStrictEqual(inner(SCENE, twinOf(PILOT), shipOf(PILOT)), { success: true });
    const outer = (...args) => inner(...args);
    runtime.evaluateRemoteAssistance = outer;
    hook.uninstall();
    assert.deepStrictEqual([runtime.evaluateRemoteAssistance, outer(SCENE, twinOf(PILOT), shipOf(PILOT))],
      [outer, "vendor"]);
    runtime.evaluateRemoteAssistance = original;
    const second = createAssistanceHook({ runtime, isTwin });
    second.install();
    second.uninstall();
    assert.strictEqual(runtime.evaluateRemoteAssistance, original);
    assert.strictEqual(createAssistanceHook({ runtime: {}, isTwin }).install().reason, "ASSISTANCE_SEAM_UNAVAILABLE");

    const game = (available, loaded) => ({ isConsumerAvailable: (name) => available && name === CONSUMER,
      requireGame: (rel) => (rel === MODULE_PATH ? loaded : { ok: false, reason: "UNKNOWN" }) });
    assert.strictEqual(installAssistanceHookFromGame(game(false), { isTwin }).reason, "probe_assistance_unavailable");
    assert.strictEqual(installAssistanceHookFromGame(game(true, { ok: false, reason: "X" }), { isTwin }).reason,
      "require_failed:X");
    assert.strictEqual(installAssistanceHookFromGame(game(true, { ok: true, exports: runtime }), { isTwin }).ok, true);
    assert.deepStrictEqual(GAME_MODULES.flatMap((m) => m.symbols.filter((s) => s.consumer === CONSUMER)
      .map((s) => [m.path, s.name, s.kind, s.wrap === true])), [[MODULE_PATH, "evaluateRemoteAssistance", "export", true]]);
  });
};
