"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { findCompose } = require("../config/composeKeys.test");
const { loadDriver } = require("../notices/storeHelper");
const { createPopulationService } = require("../../lib/population/service");
const { startPopulation } = require("../../lib/population");
const { CORPS_VIEW_ID, CORPS_VIEW_ORDER, buildCorpsPanel } = require("../../lib/population/corpsView");
const { VIEW_ID } = require("../../lib/population/view");
const { generateName } = require("../../lib/freeCorps/names");
const { buildHubDistance } = require("../../lib/highsecLife/density");
const F = require("./fixture");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SEED = 4711;
const T0 = 1700000000000;
const MIN = 60000;
const KEYS = ["PANEL_ENABLED", "TOP_N", "REFRESH_MS"].map((k) => `EVEJS_LNE_POPULATION_CORPS_OBSERVER_${k}`);

const CORPS_RUN = Object.freeze({ enabled: true, targetCorps: 10, foundPerPass: 2, foundingIntervalMs: 1000,
  maxCorpsPerPass: 8, reviewMs: 10 * MIN, scanPerReview: 64, recruitsPerReview: 10, leavePermille: 50, membersMin: 1,
  membersMax: 120, corplessPermille: 0, focusMatchPermille: 1000, otherFocusPermille: 1000, joinMaxDistance: 60,
  dissolveAfterMs: 3 * MIN, retentionMs: 31536000000, flushRowsPerSlice: 100, maxNameAttempts: 8,
  economy: { enabled: true, upkeepIskPerMember: 200 }, smallFaction: { enabled: true } });

const ALLY_RUN = Object.freeze({ enabled: true, maxAlliances: 3, minCorps: 2, founderMinMembers: 1,
  foundingIntervalMs: MIN, reviewMs: 10 * MIN, joinMaxDistance: 200, leaveMinDistance: 200, nearRegionHops: 3,
  retentionMs: 31536000000, taxPermille: 300, upkeepIskPerCorp: 500, relationDwellMs: 0, napMaxDistance: 200,
  napPermille: 500, warMinDistance: 0, warPermille: 500, warMinMs: 20 * MIN, peacePermille: 200 });

const PANEL_KEYS = ["available", "corps", "alliances", "claims", "totals", "generatedAt"];

function gatedStore(raw, box) {
  return { limits: raw.limits, labelTx: (l) => raw.labelTx(l),
    transaction(name, fn) {
      if (box.locked) throw new Error(`transaction ${name} during a panel read`);
      return raw.transaction(name, fn);
    } };
}

function startWith(corps) {
  const calls = [];
  const lines = [];
  const population = F.populationConfig({ enabled: true, corps, standings: { enabled: true } });
  const r = startPopulation({ config: { population }, clock: { now: () => T0 },
    persistence: { ok: true, worldSeed: 1, store: { limits: { maxRowsPerTransaction: 500 },
      transaction: () => ({ ok: false, reason: "TEST" }) } },
    setTimer: () => ({ cancel() {}, hasRef: () => false }), getGraph: () => null, listStations: F.listStations,
    buildHubDistance: () => new Map(), logger: { log: (l) => lines.push(l) },
    views: { registerView: (id, def) => {
      calls.push([id, def]);
      return { ok: true, unregister() {} };
    } } });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  r.population.stop();
  return { ids: calls.map((c) => c[0]), defs: new Map(calls), lines };
}

module.exports = ({ test, skip }) => {
  test("CV2 view shape on a fake service: keys, not running = available false with a reason, cacheKey bucket, order",
    () => {
      const box = { t: T0, state: "running", panel: null };
      const S = F.settings({ enabled: true, corps: { observer: { panelEnabled: true, topN: 7, refreshMs: 60000 } } });
      const asked = [];
      const service = { getStatus: () => ({ state: box.state }),
        corpsPanel: (n) => {
          asked.push(n);
          return box.panel;
        } };
      const view = buildCorpsPanel({ service, settings: S, clock: { now: () => box.t } });
      assert.deepStrictEqual([view.order, CORPS_VIEW_ORDER, view.listed, CORPS_VIEW_ID],
        [82, 82, true, "population-corps"]);
      assert.strictEqual(view.title, "NPC corporations and alliances");
      box.panel = { ok: true, corps: { open: 1, top: [] }, alliances: null, claims: [], totals: null };
      const a = view.getData();
      assert.deepStrictEqual(Object.keys(a), PANEL_KEYS);
      assert.deepStrictEqual([a.available, a.corps, a.alliances, a.generatedAt], [true, box.panel.corps, null, T0]);
      assert.deepStrictEqual(asked, [7]);
      box.panel = { ok: false, reason: "NOT_RUNNING" };
      const b = view.getData();
      assert.deepStrictEqual([b.available, b.reason], [false, "NOT_RUNNING"]);
      box.state = "starting";
      assert.deepStrictEqual([view.getData().available, view.getData().reason], [false, "starting"]);
      assert.strictEqual(asked.length, 2);
      const k0 = view.cacheKey();
      box.t = T0 + 59999 - (T0 % 60000);
      assert.strictEqual(view.cacheKey(), k0);
      box.t += 1;
      assert.notStrictEqual(view.cacheKey(), k0);
      assert.ok(view.cacheKey().startsWith("pc"));
    });

  test("CV3 flags: panel off or corps off = no population-corps view, population panel unchanged; config defaults, "
    + "compose and both .env.example", () => {
    const off = startWith({ enabled: true });
    const noCorps = startWith({ enabled: false, observer: { panelEnabled: true, topN: 20, refreshMs: 60000 } });
    const on = startWith({ enabled: true, observer: { panelEnabled: true, topN: 20, refreshMs: 60000 } });
    for (const x of [off, noCorps]) assert.ok(!x.ids.includes(CORPS_VIEW_ID), x.ids.join(","));
    assert.ok(noCorps.lines.includes(`population: view ${CORPS_VIEW_ID} off - corps disabled`), noCorps.lines.join("|"));
    assert.ok(!off.lines.some((l) => l.includes(CORPS_VIEW_ID)));
    assert.deepStrictEqual(on.ids.filter((id) => id === VIEW_ID || id === CORPS_VIEW_ID), [VIEW_ID, CORPS_VIEW_ID]);
    assert.strictEqual(on.defs.get(CORPS_VIEW_ID).order, 82);
    for (const x of [off, noCorps]) {
      assert.deepStrictEqual(Object.keys(x.defs.get(VIEW_ID)), Object.keys(on.defs.get(VIEW_ID)));
      assert.strictEqual(x.defs.get(VIEW_ID).order, 76);
    }

    const env0 = { EVEJS_DATA_ROOT: os.tmpdir() };
    const def = resolveConfig({ modDir: MOD_DIR, env: env0 });
    assert.deepStrictEqual(def.config.population.corps.observer, { panelEnabled: false, topN: 20, refreshMs: 60000 });
    const clamp = resolveConfig({ modDir: MOD_DIR, env: { ...env0, [KEYS[1]]: "999", [KEYS[2]]: "10" } });
    assert.deepStrictEqual([clamp.config.population.corps.observer.topN, clamp.config.population.corps.observer
      .refreshMs], [200, 5000]);
    const modEnv = fs.readFileSync(path.join(MOD_DIR, ".env.example"), "utf8");
    assert.deepStrictEqual(KEYS.filter((k) => !modEnv.includes(`# ${k}=`)), []);
    const composeFile = findCompose();
    if (composeFile) {
      const compose = fs.readFileSync(composeFile, "utf8");
      assert.ok(compose.includes(`${KEYS[0]}: \${${KEYS[0]}:-0}`));
      assert.deepStrictEqual(KEYS.slice(1).filter((k) => !compose.includes(`${k}: \${${k}:-}`)), []);
      const rootEnv = fs.readFileSync(path.join(path.dirname(composeFile), ".env.example"), "utf8");
      assert.deepStrictEqual(KEYS.filter((k) => !rootEnv.includes(`# ${k}=`)), []);
    }
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("CV1 population corps panel", `no sqlite driver: ${driver.detail || driver.reason}`);
    return;
  }

  test("CV1 corpsPanel from memory: top N by members, balance, goal names, alliance tickers, relations of the top, "
    + "no transaction", async () => {
    await F.withStore(driver, async (raw) => {
      const box = { locked: false };
      const clock = { t: T0, now() { return this.t; } };
      const settings = F.settings({ enabled: true, size: 200, seedRowsPerSlice: 400, flushRowsPerSlice: 400,
        maxEventsPerPass: 5000, maxPassMs: 50, maxRoutesPerPass: 5000, standings: { enabled: true },
        corps: CORPS_RUN, alliances: ALLY_RUN });
      const svc = createPopulationService({ store: gatedStore(raw, box), worldSeed: SEED, clock, settings,
        getGraph: () => ({ whenReady: () => Promise.resolve({ ok: true, graph: F.fakeGraph() }) }),
        listStations: F.listStations, buildHubDistance, yieldTurn: () => Promise.resolve(), nowMs: () => 0,
        generateName });
      assert.deepStrictEqual(svc.corpsPanel(5), { ok: false, reason: "NOT_RUNNING" });
      assert.strictEqual(await svc.boot(), "running", JSON.stringify(svc.getStatus()));
      for (let t = T0; t <= T0 + 4 * 3600000; t += 5 * MIN) {
        clock.t = t;
        assert.strictEqual(svc.runPass(t).ok, true);
      }
      box.locked = true;
      const p = svc.corpsPanel(5);
      box.locked = false;
      assert.strictEqual(p.ok, true, JSON.stringify(p));
      const top = p.corps.top;
      const all = svc.corps();
      assert.ok(top.length > 0 && top.length <= 5, String(top.length));
      assert.strictEqual(p.corps.open, all.getStatus().open);
      for (let i = 1; i < top.length; i += 1) {
        assert.ok(top[i - 1].members > top[i].members
          || (top[i - 1].members === top[i].members && top[i - 1].corpId < top[i].corpId));
      }
      for (const r of top) {
        const rec = all.corp(r.corpId);
        assert.deepStrictEqual([r.members, r.isk, r.iskEarned, r.iskSpent, r.ore, r.hullsByClass],
          [rec.members, rec.isk, rec.iskEarned, rec.iskSpent, [rec.oreHs, rec.oreLs, rec.oreNs], [...rec.hulls]]);
        assert.strictEqual(r.hulls, rec.hulls.reduce((s, n) => s + n, 0));
        assert.ok(["GROW", "REARM", "STOCKPILE", "WAR"].includes(r.goal), String(r.goal));
        assert.strictEqual(r.opsState, null);
        if (r.allianceId > 0) assert.ok(typeof r.allianceTicker === "string" && r.allianceTicker.length >= 2);
        else assert.strictEqual(r.allianceTicker, null);
      }
      assert.ok(top.some((r) => r.allianceId > 0), "a member of an alliance in the top");
      assert.ok(p.corps.goals && typeof p.corps.goals.GROW === "number");
      assert.ok(p.totals && typeof p.totals.pendingCorps === "number");
      assert.strictEqual(p.corps.ops, null);
      assert.deepStrictEqual(p.claims, []);
      const A = p.alliances;
      assert.ok(A.top.length > 0 && A.top.length <= 5);
      const inTop = new Set(A.top.map((a) => a.allianceId));
      for (const rel of A.relations) {
        assert.ok(inTop.has(rel.a) || inTop.has(rel.b));
        assert.ok(rel.state === "NAP" || rel.state === "WAR");
        assert.ok(typeof rel.aTicker === "string" && typeof rel.bTicker === "string");
      }
      const narrow = svc.corpsPanel(1);
      assert.deepStrictEqual([narrow.corps.top.length, narrow.alliances.top.length], [1, 1]);
      assert.ok(narrow.alliances.relations.every((r) => r.a === narrow.alliances.top[0].allianceId
        || r.b === narrow.alliances.top[0].allianceId));
      assert.strictEqual(svc.corpsPanel(999).corps.top.length, Math.min(20, all.getStatus().open));
      svc.stop();
    });
  });
};
