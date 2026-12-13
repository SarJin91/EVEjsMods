"use strict";

const assert = require("node:assert");
const fx = require("./fixtures/fitFixture");
const { createKillmailLibrary, killmailRecord } = require("../../tools/realFits/killmailLibrary");

const VALIDATION = { hullGroups: fx.hullGroups, defaults: [], maxCargoUnits: 200 };
const COPY = 2;

function loss(id, pilot, items) {
  return { killmail_id: id, killmail_time: `2026-11-18T00:00:0${id % 10}Z`, victim: { ship_type_id: fx.RIFTER,
    character_id: pilot, items: items.map(([type, flag, dropped, singleton = 0]) => ({ item_type_id: type, flag,
      quantity_dropped: dropped, singleton })) } };
}

const blasterFit = (extra = []) => [[fx.BLASTER, 27, 1], [fx.ANTIMATTER_S, 27, 40], [fx.DC_T1, 11, 1], ...extra];
const launcherFit = () => [[fx.LAUNCHER, 27, 1], [fx.SCOURGE_LIGHT, 27, 40], [fx.DC_T1, 11, 1]];

function library(overrides = {}) {
  return createKillmailLibrary({ sde: fx.sde(), validation: VALIDATION, perHull: 2, minFilledPermille: 0,
    ...overrides });
}

module.exports = ({ test }) => {
  test("RK1 a player loss becomes a fit record: stacks joined, blueprint copies and NPC losses left out", () => {
    const killmail = loss(1, 7, blasterFit([[fx.PASTE, 5, 3], [fx.IRON_S, 5, 1, COPY]]));
    killmail.victim.items.push({ item_type_id: fx.PASTE, flag: 5, quantity_destroyed: 4, singleton: 0 });
    const record = killmailRecord(killmail);
    assert.deepStrictEqual(record.fitData, [[fx.PASTE, 5, 7], [fx.DC_T1, 11, 1], [fx.ANTIMATTER_S, 27, 40],
      [fx.BLASTER, 27, 1]]);
    delete killmail.victim.character_id;
    assert.strictEqual(killmailRecord(killmail), null);
  });

  test("RK2 the fit flown by most pilots comes first and the smallest cargo represents it", () => {
    const lib = library();
    lib.add(loss(1, 7, launcherFit()));
    lib.add(loss(2, 7, launcherFit()));
    lib.add(loss(3, 8, blasterFit([[fx.PASTE, 5, 3]])));
    lib.add(loss(4, 9, blasterFit()));
    assert.deepStrictEqual(lib.records().map((r) => r.source.killmail_id), [4, 1]);
    assert.deepStrictEqual(lib.records().map((r) => [r.status, r.shipTypeID]), [["ok", fx.RIFTER], ["ok", fx.RIFTER]]);
  });

  test("RK3 half empty ships and fits the catalog would refuse are counted, not kept", () => {
    const strict = library({ minFilledPermille: 900 });
    strict.add(loss(1, 7, blasterFit()));
    assert.strictEqual(strict.stats().incomplete, 1);
    const lib = library();
    lib.add(loss(2, 7, [[fx.DC_T1, 11, 1]]));
    assert.deepStrictEqual(lib.stats().rejected, { NO_WEAPON: 1 });
    assert.strictEqual(strict.records().length + lib.records().length, 0);
  });

  test("RK4 the order of the killmails does not change the library", () => {
    const losses = [loss(1, 7, launcherFit()), loss(3, 8, blasterFit()), loss(4, 9, blasterFit())];
    const [a, b] = [library(), library()];
    losses.forEach((k) => a.add(k));
    [...losses].reverse().forEach((k) => b.add(k));
    assert.deepStrictEqual(a.records(), b.records());
  });
};
