"use strict";

const assert = require("node:assert");

const SG = require("../../lib/adapter/stationGuests");
const { createRegistry } = require("../../lib/telemetry/registry");

const STATION = 60003760;
const PLAYER = 90000001;
const wire = (tuple) => ({ type: "list", items: tuple });

function fakeGame() {
  class StationService {
    Handle_GetGuests(args, session) {
      const id = (session && (session.stationid || session.stationID)) || 0;
      return { type: "list", items: id === STATION ? [wire([PLAYER, 1000169, null, null])] : [] };
    }
  }
  class StationSvcAlias extends StationService {}
  const exportsOf = {
    [SG.PATHS.station]: { StationService, StationSvcAlias },
    [SG.PATHS.guests]: { buildGuestWireList: wire },
  };
  return { StationService, StationSvcAlias,
    requireGame: (rel) => (exportsOf[rel] ? { ok: true, exports: exportsOf[rel] } : { ok: false, reason: "missing" }) };
}

const CHARACTERS = new Map([[3019001, { corporationId: 1000001, allianceId: 0 }],
  [3019002, { corporationId: 1000002, allianceId: 99000001 }]]);
const describeCharacter = (id) => (CHARACTERS.has(id) ? { ok: true, characterId: id, ...CHARACTERS.get(id) }
  : { ok: false, reason: "NO_RECORD" });

module.exports = ({ test }) => {
  test("station-guests wrap: one vendor guest + two population pilots = three in the vendor shape, a throwing "
    + "provider = the vendor answer, the alias sees the wrap, install twice keeps one wrap", () => {
    SG._resetForTest();
    const game = fakeGame();
    const vendor = game.StationService.prototype.Handle_GetGuests;
    let guests = () => [3019001, 3019002];
    const r = SG.installStationGuests({ requireGame: game.requireGame, describeCharacter,
      guestsFor: (stationId) => guests(stationId) });
    assert.deepStrictEqual(r, { ok: true, alreadyInstalled: false });
    const session = { stationid: STATION };
    const out = new game.StationSvcAlias().Handle_GetGuests([], session);
    assert.deepStrictEqual(out, { type: "list", items: [wire([PLAYER, 1000169, null, null]),
      wire([3019001, 1000001, null, null]), wire([3019002, 1000002, 99000001, null])] });

    guests = () => {
      throw new Error("boom");
    };
    const failed = new game.StationService().Handle_GetGuests([], session);
    assert.deepStrictEqual(failed, vendor.call({}, [], session));
    assert.strictEqual(failed.items.length, 1);
    assert.strictEqual(SG.getState().errors, 1);

    guests = () => [PLAYER, 3019001, 4040404];
    assert.deepStrictEqual(new game.StationService().Handle_GetGuests([], session).items.map((w) => w.items[0]),
      [PLAYER, 3019001], "a real guest is not doubled, an unknown character is skipped");
    assert.deepStrictEqual(new game.StationService().Handle_GetGuests([], { stationid: 0 }), { type: "list", items: [] });

    const again = SG.installStationGuests({ requireGame: game.requireGame, describeCharacter, guestsFor: () => [] });
    assert.deepStrictEqual(again, { ok: true, alreadyInstalled: true });
    assert.strictEqual(game.StationService.prototype.Handle_GetGuests[SG.MARK], true);
    assert.deepStrictEqual(new game.StationService().Handle_GetGuests([], session), vendor.call({}, [], session));

    SG.clearStationGuests();
    guests = () => [3019001];
    const cleared = new game.StationService().Handle_GetGuests([], session);
    assert.deepStrictEqual(cleared, vendor.call({}, [], session), "cleared provider = the vendor answer");
    assert.deepStrictEqual(SG.installStationGuests({ requireGame: () => ({ ok: false, reason: "x" }), describeCharacter,
      guestsFor: () => [] }).reason, "SEAM_UNAVAILABLE");
    SG._resetForTest();
  });

  test("station-guests wrap: a throwing provider counts an error in telemetry, a throwing telemetry stays inside",
    () => {
      SG._resetForTest();
      const game = fakeGame();
      const registry = createRegistry({ histogramSamples: 4, maxMetrics: 16 });
      let sink = registry;
      const telemetry = { count: (name, n) => sink.count(name, n) };
      const vendor = game.StationService.prototype.Handle_GetGuests;
      const session = { stationid: STATION };
      SG.installStationGuests({ requireGame: game.requireGame, describeCharacter, telemetry,
        guestsFor: () => {
          throw new Error("boom");
        } });
      new game.StationService().Handle_GetGuests([], session);
      new game.StationService().Handle_GetGuests([], session);
      assert.strictEqual(registry.read().counters[SG.ERROR_METRIC], 2);
      assert.strictEqual(registry.read().counters["telemetry.rejectedMetrics"], 0);
      sink = { count: () => {
        throw new Error("sink");
      } };
      assert.deepStrictEqual(new game.StationService().Handle_GetGuests([], session), vendor.call({}, [], session));
      assert.strictEqual(SG.getState().errors, 3);
      SG._resetForTest();
    });
};
