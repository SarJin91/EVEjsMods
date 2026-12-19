"use strict";

const assert = require("node:assert");
const path = require("node:path");

const { createPilotStore } = require("../../lib/population/store");
const { localFilterOf } = require("../../lib/population/service");
const { STATE } = require("../../lib/population/schema");
const { resolveConfig } = require("../../config");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SYS = 30000145;
const IDS = Object.freeze({ docked: 1, active: 2, travel: 3, pod: 4, owned: 5, away: 6 });

function row(pilotId, state) {
  return { pilotId, systemId: SYS, prevId: 0, destId: 0, homeId: SYS, shipTypeId: 0, archetype: 1, intent: 1, state,
    seq: 0, sinceAt: 0, dueAt: 0, flags: 0 };
}

function crowd() {
  const store = createPilotStore(16);
  store.put(row(IDS.docked, STATE.DOCKED));
  store.put(row(IDS.active, STATE.ACTIVE));
  store.put(row(IDS.travel, STATE.TRAVEL));
  store.put(row(IDS.pod, STATE.POD));
  store.put(row(IDS.owned, STATE.ACTIVE));
  store.put(row(IDS.away, STATE.AWAY));
  return store;
}

const isOwned = (id) => id === IDS.owned;

module.exports = ({ test }) => {
  test("local-ids docked_or_owned: Local gets docked pilots and pilots owned by a ship, not ACTIVE/TRAVEL/AWAY "
    + "without a ship; filter first, then the limit", () => {
    const store = crowd();
    const filter = localFilterOf("docked_or_owned", isOwned);
    assert.deepStrictEqual(store.localIdsIn(SYS, 10, filter), [IDS.docked, IDS.owned]);
    assert.deepStrictEqual(store.localIdsIn(SYS, 1, filter), [IDS.docked]);
    assert.deepStrictEqual(store.localIdsIn(SYS, 10, localFilterOf(undefined, isOwned)), [IDS.docked, IDS.owned],
      "a missing setting behaves as the default");
  });

  test("local-ids all: every pilot of the system except pods, same as without a filter", () => {
    const store = crowd();
    const all = [IDS.docked, IDS.active, IDS.travel, IDS.owned, IDS.away];
    assert.strictEqual(localFilterOf("all", isOwned), null);
    assert.deepStrictEqual(store.localIdsIn(SYS, 10, localFilterOf("all", isOwned)), all);
    assert.deepStrictEqual(store.localIdsIn(SYS, 10), all);
    assert.deepStrictEqual(store.localIdsIn(SYS, 3), all.slice(0, 3));
  });

  test("local-ids config: population.live.localStates defaults to docked_or_owned, a bad value is ignored", () => {
    const def = resolveConfig({ env: {}, modDir: MOD_DIR });
    assert.strictEqual(def.config.population.live.localStates, "docked_or_owned");
    const all = resolveConfig({ env: { EVEJS_LNE_POPULATION_LIVE_LOCAL_STATES: "all" }, modDir: MOD_DIR });
    assert.strictEqual(all.config.population.live.localStates, "all");
    const bad = resolveConfig({ env: { EVEJS_LNE_POPULATION_LIVE_LOCAL_STATES: "everyone" }, modDir: MOD_DIR });
    assert.strictEqual(bad.config.population.live.localStates, "docked_or_owned");
  });
};
