"use strict";

const assert = require("node:assert");

const { createRng, deriveSeed } = require("../../lib/util/rng");
const rules = require("../../lib/population/rules");
const { createWorldContext } = require("../../lib/population/worldContext");
const { STATE, INTENT, ARCHETYPE } = require("../../lib/population/schema");
const { hourPermilleAt } = require("../../lib/highsecLife/density");
const F = require("./fixture");

const SEED = 4242;
const NOW = Date.UTC(2026, 0, 1, 3, 30);
const HOUR = 3600000;
const CURVE = Object.freeze(Array.from({ length: 24 }, (_, h) => 200 + h * 30));

function settingsOf(rhythmEnabled) {
  return F.settings({ context: { enabled: true, rhythmEnabled, hourWeightPermille: 1000 } });
}

function viewOf(S, T, extra) {
  const sources = { hourCurvePermille: CURVE, hourPermilleAt, ...(extra || {}) };
  return createWorldContext({ S, getTable: () => T, sources }).view();
}

function docked(systemId, seq) {
  return { pilotId: 7, systemId, prevId: 0, destId: 0, homeId: systemId, shipTypeId: 0,
    archetype: ARCHETYPE.TRADER, intent: INTENT.DOCK, state: STATE.DOCKED, seq, sinceAt: NOW, dueAt: NOW, flags: 0 };
}

function roll(S, T, view, p, now) {
  const graph = F.fakeGraph();
  const route = (from, to) => graph.findRoute(from, to, { maxJumps: S.maxTripJumps });
  const rng = createRng(deriveSeed(SEED, "pop", p.pilotId, p.seq));
  const notes = [];
  const r = rules.rollIntent(p, T, S, rng, route, now, { context: view, note: (n) => notes.push(n) });
  return { r, notes, after: rng.nextFloat() };
}

module.exports = ({ test }) => {
  test("population-rhythm: stay docked follows activity of the pilot system at pass time", () => {
    const S = settingsOf(true);
    const T = F.table(S);
    const asked = [];
    const view = viewOf(S, T, { activityPermille: (systemId, t) => {
      asked.push([systemId, t]);
      return systemId === F.sid(1) ? 0 : 1000;
    } });
    assert.strictEqual(view.hourPermille(NOW, F.sid(1)), 0);
    assert.strictEqual(view.hourPermille(NOW, F.sid(3)), 1000);
    asked.length = 0;
    const ref = viewOf(settingsOf(false), T, { hourCurvePermille: Array(24).fill(1000) });
    for (let seq = 0; seq < 20; seq += 1) {
      const quiet = roll(S, T, view, docked(F.sid(1), seq), NOW);
      assert.ok(quiet.notes.includes("context.stayedDocked"), `seq ${seq}`);
      assert.strictEqual(quiet.r.next.state, STATE.DOCKED);
      const busy = roll(S, T, view, docked(F.sid(3), seq), NOW);
      assert.ok(!busy.notes.includes("context.stayedDocked"), `seq ${seq}`);
      assert.deepStrictEqual(busy, roll(settingsOf(false), T, ref, docked(F.sid(3), seq), NOW));
    }
    assert.ok(asked.length > 0 && asked.every(([s, t]) => (s === F.sid(1) || s === F.sid(3)) && t === NOW));
  });

  test("population-rhythm-off: flag off or missing, null or failing source keep stay rolls and rng use bit for bit",
    () => {
      const T = F.table(settingsOf(false));
      const asked = [];
      const zero = (systemId) => {
        asked.push(systemId);
        return 0;
      };
      const base = viewOf(settingsOf(false), T);
      const variants = [
        [settingsOf(false), { activityPermille: zero }],
        [settingsOf(true), {}],
        [settingsOf(true), { activityPermille: () => null }],
        [settingsOf(true), { activityPermille: () => 1.5 }],
        [settingsOf(true), { activityPermille: () => {
          throw new Error("boom");
        } }],
      ];
      for (const [S, extra] of variants) {
        const view = viewOf(S, T, extra);
        for (let h = 0; h < 24; h += 1) {
          const now = NOW - 3 * HOUR + h * HOUR;
          assert.strictEqual(view.hourPermille(now, F.sid(1)), base.hourPermille(now, F.sid(1)), `hour ${h}`);
          for (const seq of [h, h + 24]) {
            assert.deepStrictEqual(roll(S, T, view, docked(F.sid(1), seq), now),
              roll(settingsOf(false), T, base, docked(F.sid(1), seq), now), `hour ${h} seq ${seq}`);
          }
        }
      }
      assert.deepStrictEqual(asked, []);

      const ctxOf = (S, extra) => createWorldContext({ S, getTable: () => T,
        sources: { hourCurvePermille: CURVE, hourPermilleAt, ...extra } });
      const failing = ctxOf(settingsOf(true), { activityPermille: () => {
        throw new Error("boom");
      } });
      for (let h = 0; h < 3; h += 1) failing.view().hourPermille(NOW + h * HOUR, F.sid(1));
      assert.strictEqual(failing.status().rhythmFallback, 3);
      const empty = ctxOf(settingsOf(true), { activityPermille: () => null });
      empty.view().hourPermille(NOW, F.sid(1));
      assert.strictEqual(empty.status().rhythmFallback, 0);
      assert.ok(!("rhythmFallback" in ctxOf(settingsOf(false), { activityPermille: zero }).status()));
    });
};
