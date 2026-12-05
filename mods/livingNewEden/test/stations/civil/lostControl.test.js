"use strict";

const assert = require("node:assert");

const repo = require("../../../lib/stations/civil/repository");
const S = require("../../../lib/stations/civil/schema");
const { loadDriver, withStore } = require("../../notices/storeHelper");
const F = require("./fixture");

const HOME = [30000600, 30000601, 30000602, 30000603];
const STEP = 13 * F.HOUR;

function world() {
  return F.fakeWorld(HOME.map((id) => [id, { controller: F.ANGEL, state: "STABLE" }]));
}

module.exports = ({ test, skip }) => {
  const driver = loadDriver();
  const needsDriver = (name, fn) => (driver.ok ? test(name, fn) : skip(name, `no sqlite driver: ${driver.detail}`));

  needsDriver("civil-lost-control on controller change, capped per pass, repeat is a no-op, cooldown from loss", () =>
    withStore(driver, (opened) => {
      const w = world();
      const { svc, journal } = F.pirateRig(opened, w);
      let now = F.T0;
      for (let i = 0; i < 20; i += 1, now += STEP) svc.runPass(now);
      const angelLive = () => F.civilRows(opened.store).filter((r) => r.f === F.ANGEL && r.state !== "DESTROYED");
      assert.deepStrictEqual(angelLive().map((r) => r.sys).sort(), HOME);

      w.rows.set(30000600, { controller: F.EMPIRE_A, state: "CONTESTED" });
      w.rows.delete(30000601);
      const one = F.pirateRig(opened, w, { journal, settings: { maxTransitionsPerPass: 1 } }).svc;
      const lossAt = now;
      const p1 = one.runPass(lossAt);
      const p2 = one.runPass(lossAt + 1);
      const p3 = one.runPass(lossAt + 2);
      assert.deepStrictEqual([p1.lost, p2.lost, p3.lost], [1, 1, 0]);
      const lost = F.civilRows(opened.store).filter((r) => r.state === "DESTROYED");
      assert.deepStrictEqual(lost.map((r) => [r.sys, r.reason, r.at]).sort((a, b) => a[0] - b[0]),
        [[30000600, S.LOST_CONTROL, lossAt], [30000601, S.LOST_CONTROL, lossAt + 1]]);
      assert.ok(F.civilRows(opened.store).filter((r) => r.f !== F.ANGEL).every((r) => r.state !== "DESTROYED"),
        "empire rows never lose control");
      const stale = opened.store.transaction("t", (db) => repo.transitionLost(db, lost[0].id, lost[0].v - 1,
        S.LOST_CONTROL, lossAt + 3));
      assert.deepStrictEqual(stale.value, { ok: true, changed: false }, "repeated loss is a no-op");
      assert.strictEqual(one.getStatus().counters.lostControl, 2);

      w.rows.set(30000600, { controller: F.ANGEL, state: "STABLE" });
      w.rows.set(30000601, { controller: F.ANGEL, state: "STABLE" });
      let t = lossAt + F.HOUR;
      for (; t < lossAt + 7 * F.DAY; t += STEP) one.runPass(t);
      assert.strictEqual(angelLive().length, 2, "no rebuild inside the cooldown");
      for (let i = 0; i < 6; i += 1, t += STEP) one.runPass(t);
      assert.deepStrictEqual(angelLive().map((r) => r.sys).sort(), HOME, "rebuilt after the cooldown");
    }));

  needsDriver("civil-bootstrap stopped by the total cap does not write the completion key", () =>
    withStore(driver, (opened) => {
      const { svc, journal } = F.pirateRig(opened, world(), { settings: { maxTotal: 2 } });
      const key = S.bootstrapKeyOf(F.EMPIRE_A);
      const first = opened.store.transaction("t", (db) => svc.bootstrapInTx(db, F.EMPIRE_A, F.T0, 16));
      assert.deepStrictEqual([first.value.ok, first.value.done, first.value.inserted, first.value.skipped],
        [true, false, 2, "TOTAL_CAP"]);
      assert.strictEqual(opened.store.transaction("t", (db) => journal.findByKey(db, key)).value.found, false);
      const wide = F.pirateRig(opened, world(), { journal }).svc;
      const second = opened.store.transaction("t", (db) => wide.bootstrapInTx(db, F.EMPIRE_A, F.T0, 16));
      assert.deepStrictEqual([second.value.done, second.value.inserted], [true, 1]);
      assert.strictEqual(opened.store.transaction("t", (db) => journal.findByKey(db, key)).value.found, true);
    }));
};
