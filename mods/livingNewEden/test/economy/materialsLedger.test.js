"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const config = require("../../config");
const E = require("../../lib/economy/schema");
const { HULL_GROUPS } = require("../../lib/fleets/schema");
const { createLedger } = require("../../lib/economy/materials/ledger");
const { classOfReason, FLOW_CLASS } = require("../../lib/economy/materials/reasonClass");
const { CURSOR_KEY } = require("../../lib/economy/materials/schema");
const { UPKEEP_DRAW_REASON } = require("../../lib/economy/materials/upkeepDraw");

const MOD_DIR = path.join(__dirname, "..", "..");
const LIB_DIR = path.join(MOD_DIR, "lib");
const DEFAULTS = config.resolveConfig({ modDir: MOD_DIR, env: {} }).config;
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);
const F1 = 500001;
const SETTINGS = Object.freeze({ maxEntriesPerPass: 512, scanWindow: 20000, retentionDays: 30, windowDays: 7,
  viewMaxRows: 500 });
const DYNAMIC_REASON_SITES = Object.freeze({
  "economy/market/populationSales.js": ["SALE_REASON", "BUY_REASON"],
});
const MIN_CALL_SITES = 25;

function rig(store) {
  const { createJournal } = require("../../lib/persistence/journal");
  const { createStationRepository } = require("../../lib/stations/stationRepository");
  const clock = { now: () => T0 };
  const journal = createJournal({ clock, maxPayloadBytes: 16384, maxRows: 500 });
  const repo = createStationRepository({ journal, isKnownFaction: () => true, hullGroups: HULL_GROUPS,
    limits: { maxPerSystem: 8, maxPerSystemPerFaction: 3, maxPerFaction: 64, maxStations: 2000,
      maxStockItemsPerStation: 256, maxStockQuantity: 1000000000000,
      maxDeltasPerChange: DEFAULTS.stations.maxDeltasPerChange } });
  const tx = (fn) => {
    const r = store.transaction("ml", fn);
    assert.ok(r.ok, JSON.stringify(r));
    return r.value;
  };
  tx((db) => repo.createStation(db, { stationId: "st-a", kind: "npc", npcStationId: 60000001, systemId: 30000142,
    ownerFactionId: F1, ownerCorporationId: 1000101, origin: "seed", at: T0 }, "ml:st-a"));
  let seq = 0;
  const change = (reason, rows) => tx((db) => {
    seq += 1;
    return repo.applyStockChange(db, { stationId: "st-a", key: `ml:${seq}`, reason, at: T0,
      deltas: rows.map(([itemKey, delta]) => ({ itemKind: "mineral", itemKey, delta })) });
  });
  const counts = [];
  const gauges = [];
  const logs = [];
  const telemetry = { count: (name, n) => counts.push([name, n]), gauge: (name, v) => gauges.push([name, v]) };
  const ledger = (extra) => createLedger({ store, journal, settings: { ...SETTINGS, ...extra }, telemetry,
    getStationRepository: () => repo, elapsedNow: () => 0, logger: { log: (line) => logs.push(line) } });
  const flows = () => tx((db) => ({ ok: true, rows: db.prepare("SELECT faction_id, item_key, flow_class, in_units, "
    + "out_units FROM world_material_flow_days ORDER BY faction_id, item_key, flow_class").all()
    .map((r) => [Number(r.faction_id), r.item_key, r.flow_class, Number(r.in_units), Number(r.out_units)]) })).rows;
  const cursorRow = () => tx((db) => ({ ok: true,
    row: db.prepare("SELECT value FROM world_market_state WHERE key = ?").get(CURSOR_KEY) || null })).row;
  return { store, journal, repo, clock, change, ledger, flows, counts, gauges, logs, cursorRow };
}

function libFiles(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) libFiles(full, out);
    else if (name.endsWith(".js")) out.push(full);
  }
  return out;
}

function callArgs(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === "(") depth += 1;
    else if (src[i] === ")") {
      depth -= 1;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return src.slice(open + 1);
}

function resolveReason(src, file, expr) {
  const lit = /^"([^"]+)"$/.exec(expr);
  if (lit) return { value: lit[1] };
  const member = /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/.exec(expr);
  const requireOf = (rel) => require(path.resolve(path.dirname(file), rel));
  if (member) {
    const m = new RegExp(`const ${member[1]} = require\\("([^"]+)"\\)`).exec(src);
    return m ? { value: requireOf(m[1])[member[2]] } : { unresolved: expr };
  }
  const name = /^[A-Za-z_$][\w$]*$/.test(expr) ? expr : null;
  if (name === null) return { unresolved: expr };
  const local = new RegExp(`const ${name} = "([^"]+)"`).exec(src);
  if (local) return { value: local[1] };
  const destructured = new RegExp(`const \\{[^}]*\\b${name}\\b[^}]*\\} = require\\("([^"]+)"\\)`).exec(src);
  if (destructured) return { value: requireOf(destructured[1])[name] };
  return { unresolved: expr };
}

function stockReasonSites() {
  const sites = [];
  for (const file of libFiles(LIB_DIR)) {
    const src = fs.readFileSync(file, "utf8");
    const rel = path.relative(LIB_DIR, file).split(path.sep).join("/");
    const re = /applyStockChange\(/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      if (/function\s+$/.test(src.slice(Math.max(0, m.index - 12), m.index))) continue;
      const args = callArgs(src, m.index + "applyStockChange".length);
      if (!args.includes("{")) continue;
      const r = /\breason\b\s*(?::\s*([^,}\n]+?))?\s*[,}\n]/.exec(args);
      const expr = r ? (r[1] === undefined ? "reason" : r[1].trim()) : "";
      if (DYNAMIC_REASON_SITES[rel] && expr === "reason") {
        const mod = require(file);
        for (const k of DYNAMIC_REASON_SITES[rel]) sites.push({ rel, expr: k, value: mod[k] });
        continue;
      }
      sites.push({ rel, expr, ...resolveReason(src, file, expr) });
    }
  }
  return sites;
}

module.exports = ({ test, skip }) => {
  test("ML4 every reason passed to applyStockChange in lib has a flow class", () => {
    const sites = stockReasonSites();
    assert.ok(sites.length >= MIN_CALL_SITES, `only ${sites.length} call sites found`);
    const bad = sites.filter((s) => s.unresolved !== undefined || typeof s.value !== "string"
      || classOfReason(s.value).known !== true);
    assert.deepStrictEqual(bad, [], "add the new stock reason to lib/economy/materials/reasonClass.js");
    assert.deepStrictEqual(classOfReason("SOMETHING_NEW"), { flowClass: FLOW_CLASS.OTHER, known: false });
  });

  const { loadDriver, withStore, withStoreAsync } = require("../notices/storeHelper");
  const driver = loadDriver();
  const names = ["ML1 two ledger passes over the same entries give identical sums",
    "ML2 a mining delivery and a production start give MINED in and CONSUMED_BUILD out of the owner faction",
    "ML3 an unknown reason is OTHER and counts materials.ledger.unclassified",
    "ML5 materials off: no ledger pass, no cursor, no materials view",
    "ML6 a backlog of three batches is caught up in one tick and the lag reaches telemetry",
    "ML7 an upkeep draw of the station stock is FLEET out of the owner faction"];
  if (!driver.ok) {
    for (const n of names) skip(n, `better-sqlite3 unavailable (${driver.detail})`);
    return;
  }

  test(names[0], () => withStore(driver, (opened) => {
    const h = rig(opened.store);
    h.change(E.DELIVERY_REASON, [["type:34", 100]]);
    const first = h.ledger();
    const init = first.runLedgerPass(T0);
    assert.deepStrictEqual([init.ok, init.init, init.applied], [true, true, 0], JSON.stringify(init));
    assert.deepStrictEqual(h.flows(), [], "the ledger starts at the journal head");
    h.change(E.DELIVERY_REASON, [["type:34", 250], ["type:35", 40]]);
    h.change(E.CONVOY_LOAD_REASON, [["type:34", -30]]);
    const a = first.runLedgerPass(T0);
    assert.deepStrictEqual([a.ok, a.applied], [true, 2], JSON.stringify(a));
    const sums = h.flows();
    assert.deepStrictEqual(sums, [[F1, "type:34", "MINED", 250, 0], [F1, "type:34", "TRANSFER", 0, 30],
      [F1, "type:35", "MINED", 40, 0]]);
    const b = first.runLedgerPass(T0);
    assert.deepStrictEqual([b.ok, b.applied], [true, 0]);
    const c = h.ledger().runLedgerPass(T0);
    assert.deepStrictEqual([c.ok, c.applied, c.init === true], [true, 0, false], "a new instance reads the cursor");
    assert.deepStrictEqual(h.flows(), sums);
  }));

  test(names[1], () => withStore(driver, (opened) => {
    const h = rig(opened.store);
    const ledger = h.ledger();
    assert.ok(ledger.runLedgerPass(T0).init);
    h.change(E.DELIVERY_REASON, [["type:34", 700]]);
    h.change(E.PRODUCTION_REASON, [["type:34", -320]]);
    assert.strictEqual(ledger.runLedgerPass(T0).applied, 2);
    assert.deepStrictEqual(h.flows(), [[F1, "type:34", "CONSUMED_BUILD", 0, 320], [F1, "type:34", "MINED", 700, 0]]);
    const view = ledger.readView(T0);
    assert.deepStrictEqual([view.ok, view.stock], [true, [{ factionId: F1, itemKey: "type:34", quantity: 380 }]]);
  }));

  test(names[2], () => withStore(driver, (opened) => {
    const h = rig(opened.store);
    const ledger = h.ledger();
    ledger.runLedgerPass(T0);
    h.change("SOMETHING_NEW", [["type:36", 9]]);
    const r = ledger.runLedgerPass(T0);
    assert.strictEqual(r.applied, 1);
    assert.deepStrictEqual(h.flows(), [[F1, "type:36", "OTHER", 9, 0]]);
    assert.deepStrictEqual(h.counts.filter(([n]) => n === "materials.ledger.unclassified"),
      [["materials.ledger.unclassified", 1]]);
    assert.strictEqual(ledger.getStatus().counters.unclassified, 1);
  }));

  test(names[3], () => withStoreAsync(driver, async (opened) => {
    const { startMaterials } = require("../../lib/economy/materials");
    const { createViewRegistry } = require("../../lib/observer/views");
    const h = rig(opened.store);
    const run = async (enabled) => {
      const views = createViewRegistry();
      const timers = [];
      const cfg = { ...DEFAULTS, trade: { ...DEFAULTS.trade, enabled: true },
        materials: { ...DEFAULTS.materials, enabled } };
      const started = startMaterials({ config: cfg, clock: h.clock, views,
        adapter: { readLocalResources: () => ({ ok: true, systems: new Map() }) },
        world: { listSystems: () => ({ ok: true, systems: [], nextAfterSystemId: null }) },
        persistence: { ok: true, store: h.store, journal: h.journal }, getStations: () => ({ repository: h.repo }),
        setTimer: (fn, ms) => {
          timers.push(ms);
          return { cancel() {} };
        } });
      assert.ok(started.ok, JSON.stringify(started));
      await new Promise((resolve) => setImmediate(resolve));
      const m = started.materials;
      const out = { pass: m.runLedgerPass(T0), view: views.getView("materials") !== null, timers: timers.length,
        cursor: h.cursorRow(), ledger: m.getStatus().ledger.state };
      m.stop();
      return out;
    };
    const off = await run(false);
    assert.deepStrictEqual(off, { pass: { ok: false, reason: "MATERIALS_LEDGER_OFF" }, view: false, timers: 0,
      cursor: null, ledger: "off" });
    const on = await run(true);
    assert.deepStrictEqual([on.pass.ok, on.view, on.ledger, on.cursor !== null], [true, true, "on", true]);
  }));

  test(names[4], () => withStore(driver, (opened) => {
    const h = rig(opened.store);
    const batch = 4;
    const lagging = { maxEntriesPerPass: batch, catchUpPasses: 1, catchUpBudgetMs: 1000, retentionMinAgeMs: 1000,
      lagWarnPercent: 50 };
    const slow = h.ledger(lagging);
    assert.ok(slow.runLedgerPass(T0).init);
    for (let i = 0; i < 3 * batch; i += 1) h.change(E.DELIVERY_REASON, [["type:34", 1]]);
    const later = T0 + 2000;
    const cut = slow.runLedgerPass(later);
    assert.deepStrictEqual([cut.ok, cut.applied, cut.passes, cut.truncated], [true, batch, 1, true]);
    const lagGauge = () => h.gauges.filter(([n]) => n === "materials.ledger.lag").map(([, v]) => v).pop();
    assert.strictEqual(lagGauge(), slow.getStatus().lag);
    assert.ok(lagGauge() > 0);
    assert.strictEqual(slow.getStatus().lagAgeMs, 2000);
    slow.runLedgerPass(later);
    assert.strictEqual(h.logs.filter((l) => l.includes("ledger lag")).length, 1, "one warning per crossing");
    const fast = h.ledger({ ...lagging, catchUpPasses: 8 });
    const caught = fast.runLedgerPass(later);
    assert.deepStrictEqual([caught.ok, caught.applied, caught.truncated], [true, batch, false]);
    for (let i = 0; i < 3 * batch; i += 1) h.change(E.DELIVERY_REASON, [["type:34", 1]]);
    const all = fast.runLedgerPass(later);
    assert.deepStrictEqual([all.ok, all.applied, all.passes, all.truncated], [true, 3 * batch, 3, false]);
    assert.deepStrictEqual([fast.getStatus().lag, fast.getStatus().lagAgeMs, lagGauge()], [0, 0, 0]);
    assert.deepStrictEqual(h.flows(), [[F1, "type:34", "MINED", 6 * batch, 0]]);
    for (let i = 0; i < 3 * batch; i += 1) h.change(E.DELIVERY_REASON, [["type:34", 1]]);
    let t = 0;
    const tight = createLedger({ store: h.store, journal: h.journal, settings: { ...SETTINGS, ...lagging,
      catchUpPasses: 8, catchUpBudgetMs: 1 }, getStationRepository: () => h.repo, elapsedNow: () => (t += 1) });
    const r = tight.runLedgerPass(later);
    assert.deepStrictEqual([r.ok, r.passes, r.truncated], [true, 1, true], "the time budget stops catch-up");
  }));

  test(names[5], () => withStore(driver, (opened) => {
    const h = rig(opened.store);
    const ledger = h.ledger();
    assert.ok(ledger.runLedgerPass(T0).init);
    h.change(E.DELIVERY_REASON, [["type:34", 9000], ["type:35", 2000]]);
    h.change(UPKEEP_DRAW_REASON, [["type:34", -5000], ["type:35", -1500]]);
    assert.strictEqual(ledger.runLedgerPass(T0).applied, 2);
    assert.deepStrictEqual(h.flows(), [[F1, "type:34", "FLEET", 0, 5000], [F1, "type:34", "MINED", 9000, 0],
      [F1, "type:35", "FLEET", 0, 1500], [F1, "type:35", "MINED", 2000, 0]]);
  }));
};
