"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {
  CRIMEWATCH_PATH, REGISTRY_PATH, MARKER, isProtectedCivilian, escalateEvaluation, createCivilianCrimewatch,
} = require("../../lib/adapter/civilianCrimewatch");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");
const { createAdapter } = require("../../lib/adapter");
const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const CONSUMER = "highsecLife.concord";
const SEAM_SYMBOLS = Object.freeze(["evaluateOffensiveAggression", "recordHighSecCriminalAggression",
  "triggerHighSecCriminalOffense", "isHighSecuritySystem", "getSafetyLevel", "SAFETY_LEVEL_NONE",
  "getCharacterSecurityStatus", "setCharacterSecurityStatus", "GROUPS_SKIP_CRIMINAL_FLAGS"]);

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const VENDOR = Object.freeze({
  state: path.join(SERVER_SRC, "services", "security", "crimewatchState.js"),
  adapter: path.join(SERVER_SRC, "space", "runtime", "crimewatchAdapter.js"),
  sentry: path.join(SERVER_SRC, "space", "npc", "empireSecurity", "empireSentryRuntime.js"),
  mjfg: path.join(SERVER_SRC, "space", "modules", "microJumpDriveRuntime.js"),
});
const HIGHSEC = 30000142;
const LOWSEC = 30002813;
const CHAR = 90000001;
const POLICY = Object.freeze({ requireRedSafety: true, secPenaltyMilli: 500, penaltyWindowMs: 60000,
  maxPenaltyKeys: 100 });

const textOf = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

function functionBody(text, name) {
  const start = new RegExp(`^function ${name}\\(`, "m").exec(text);
  if (!start) return null;
  const end = text.indexOf("\n}\n", start.index);
  return text.slice(start.index, end < 0 ? text.length : end + 2);
}

function fakeGame(opts = {}) {
  const calls = { trigger: 0, setSec: [], record: 0, evaluate: 0 };
  const secByChar = new Map([[CHAR, 2]]);
  const controllers = new Map(Object.entries(opts.controllers || {}).map(([k, v]) => [Number(k), v]));
  const crimewatch = {
    SAFETY_LEVEL_NONE: 0,
    GROUPS_SKIP_CRIMINAL_FLAGS: new Set([316, 515, 60, 1533, 4769]),
    safety: 2,
    evaluateOffensiveAggression(_scene, attacker, target) {
      calls.evaluate += 1;
      return { success: true, errorMsg: null, data: { attackerCharacterID: attacker.charID || 0,
        targetEntityID: target.itemID, legal: true, reason: opts.reason || "NON_PLAYER_COMBAT", consequence: "none",
        requiredSafetyLevel: 2 } };
    },
    recordHighSecCriminalAggression() {
      calls.record += 1;
      return { success: true, data: { applied: false, reason: opts.reason || "NON_PLAYER_COMBAT" } };
    },
    triggerHighSecCriminalOffense(scene, attacker, options) {
      calls.trigger += 1;
      if (opts.triggerThrows) throw new Error("boom");
      if (opts.triggerFails) return { success: false, errorMsg: "CHARACTER_NOT_FOUND" };
      if (!attacker.charID) return { success: true, data: { applied: false, reason: "NON_PLAYER_ATTACKER" } };
      return { success: true, data: { applied: true, reason: options.reason, characterID: attacker.charID,
        systemID: scene.systemID, concordResponseDueAtMs: options.now + 6000 } };
    },
    isHighSecuritySystem: (system) => Boolean(system) && system.solarSystemID === HIGHSEC,
    getSafetyLevel() {
      return crimewatch.safety;
    },
    getCharacterSecurityStatus: (id) => secByChar.get(id) || 0,
    setCharacterSecurityStatus(id, next) {
      calls.setSec.push([id, next]);
      secByChar.set(id, next);
      return { success: true };
    },
  };
  const registry = { getControllerByEntityID: (id) => controllers.get(Number(id)) || null };
  const modules = { [CRIMEWATCH_PATH]: crimewatch, [REGISTRY_PATH]: registry };
  const requireGame = (rel) => (modules[rel] ? { ok: true, exports: modules[rel] } : { ok: false, reason: "nope" });
  return { crimewatch, registry, requireGame, calls, secByChar };
}

const civilian = (id) => ({ itemID: id, operatorKind: "lneTraffic" });
const trafficController = { operatorKind: "lneTraffic" };
const scene = (systemId) => ({ systemID: systemId, system: { solarSystemID: systemId } });
const player = { itemID: 1001, charID: CHAR };

module.exports = ({ test, skip }) => {
  test("CC1 isProtectedCivilian: traffic entity with unarmed traffic controller only", () => {
    const of = (ctrl) => () => ctrl;
    assert.strictEqual(isProtectedCivilian(civilian(5), of(trafficController)), true);
    assert.strictEqual(isProtectedCivilian(civilian(5), of({ operatorKind: "lne" })), false);
    assert.strictEqual(isProtectedCivilian(civilian(5), of({ operatorKind: "lne-duel" })), false);
    assert.strictEqual(isProtectedCivilian(civilian(5), of(null)), false);
    assert.strictEqual(isProtectedCivilian({ itemID: 5, operatorKind: "lne" }, of(trafficController)), false);
    assert.strictEqual(isProtectedCivilian(null, of(trafficController)), false);
  });

  test("CC2 record wrapper: null policy passes the vendor result through without trigger", () => {
    const g = fakeGame({ controllers: { 5: trafficController } });
    const cc = createCivilianCrimewatch({ requireGame: g.requireGame });
    assert.deepStrictEqual(cc.setPolicy(null), { ok: true, installed: false });
    assert.strictEqual(g.crimewatch.recordHighSecCriminalAggression[MARKER], undefined);
    assert.deepStrictEqual(cc.setPolicy(POLICY), { ok: true, installed: true });
    assert.deepStrictEqual(cc.setPolicy(null), { ok: true, installed: true });
    const r = g.crimewatch.recordHighSecCriminalAggression(scene(HIGHSEC), player, civilian(5), 1000);
    assert.strictEqual(r.data.applied, false);
    assert.strictEqual(g.calls.trigger, 0);
    assert.strictEqual(cc.getStats().active, false);
  });

  test("CC2 record wrapper: civilian in highsec becomes a criminal offense with one penalty per window", () => {
    const g = fakeGame({ controllers: { 5: trafficController } });
    const cc = createCivilianCrimewatch({ requireGame: g.requireGame });
    assert.strictEqual(cc.setPolicy(POLICY).ok, true);
    const rec = g.crimewatch.recordHighSecCriminalAggression;
    const r = rec(scene(HIGHSEC), player, civilian(5), 1000);
    assert.strictEqual(r.success, true);
    assert.strictEqual(r.data.applied, true);
    assert.strictEqual(r.data.reason, "HIGHSEC_PLAYER_AGGRESSION");
    assert.ok(r.data.concordResponseDueAtMs > 0);
    assert.deepStrictEqual(g.calls.setSec, [[CHAR, 1.5]]);
    rec(scene(HIGHSEC), player, civilian(5), 30000);
    assert.strictEqual(g.calls.setSec.length, 1);
    rec(scene(HIGHSEC), player, civilian(5), 61000);
    assert.deepStrictEqual(g.calls.setSec[1], [CHAR, 1]);
    const s = cc.getStats().counters;
    assert.strictEqual(s.triggered, 3);
    assert.strictEqual(s.penaltyApplied, 2);
  });

  test("CC2 record wrapper: trigger failure keeps the vendor result", () => {
    for (const opts of [{ triggerThrows: true }, { triggerFails: true }]) {
      const g = fakeGame({ controllers: { 5: trafficController }, ...opts });
      const lines = [];
      const cc = createCivilianCrimewatch({ requireGame: g.requireGame, logger: { log: (l) => lines.push(l) } });
      cc.setPolicy(POLICY);
      const r = g.crimewatch.recordHighSecCriminalAggression(scene(HIGHSEC), player, civilian(5), 1000);
      g.crimewatch.recordHighSecCriminalAggression(scene(HIGHSEC), player, civilian(5), 2000);
      assert.strictEqual(r.success, true);
      assert.strictEqual(r.data.applied, false);
      assert.strictEqual(r.data.reason, "NON_PLAYER_COMBAT");
      assert.strictEqual(cc.getStats().counters.triggerFailed, 2);
      assert.strictEqual(lines.length, 1);
      assert.ok(lines[0].startsWith("highsecLife: concord trigger failed - "));
      assert.strictEqual(g.calls.setSec.length, 0);
    }
  });

  test("CC2 record wrapper: lowsec, other reason, armed civilian and NPC attacker keep the vendor result", () => {
    const g = fakeGame({ controllers: { 5: trafficController, 6: { operatorKind: "lne" } } });
    const cc = createCivilianCrimewatch({ requireGame: g.requireGame });
    cc.setPolicy(POLICY);
    const rec = g.crimewatch.recordHighSecCriminalAggression;
    assert.strictEqual(rec(scene(LOWSEC), player, civilian(5), 1000).data.applied, false);
    assert.strictEqual(rec(scene(HIGHSEC), player, civilian(6), 1000).data.applied, false);
    assert.strictEqual(g.calls.trigger, 0);
    const npc = rec(scene(HIGHSEC), { itemID: 2002 }, civilian(5), 1000);
    assert.strictEqual(npc.data.applied, false);
    assert.strictEqual(cc.getStats().counters.notPlayerAttacker, 1);
    const g2 = fakeGame({ controllers: { 5: trafficController }, reason: "FRIENDLY_OR_SELF" });
    createCivilianCrimewatch({ requireGame: g2.requireGame }).setPolicy(POLICY);
    const other = g2.crimewatch.recordHighSecCriminalAggression(scene(HIGHSEC), player, civilian(5), 1000);
    assert.strictEqual(other.data.reason, "FRIENDLY_OR_SELF");
    assert.strictEqual(g2.calls.trigger, 0);
  });

  test("CC2 record wrapper: a module group without criminal flags keeps the vendor result", () => {
    const g = fakeGame({ controllers: { 5: trafficController } });
    const cc = createCivilianCrimewatch({ requireGame: g.requireGame });
    cc.setPolicy(POLICY);
    const rec = g.crimewatch.recordHighSecCriminalAggression;
    for (const group of [1533, "4769"]) {
      const r = rec(scene(HIGHSEC), player, civilian(5), 1000, { sourceModuleGroupID: group });
      assert.strictEqual(r.data.applied, false);
      assert.strictEqual(r.data.reason, "NON_PLAYER_COMBAT");
    }
    assert.strictEqual(g.calls.trigger, 0);
    assert.strictEqual(g.calls.setSec.length, 0);
    const weapon = rec(scene(HIGHSEC), player, civilian(5), 1000, { sourceModuleGroupID: 53 });
    assert.strictEqual(weapon.data.applied, true);
    assert.strictEqual(g.calls.trigger, 1);
    const g2 = fakeGame();
    delete g2.crimewatch.GROUPS_SKIP_CRIMINAL_FLAGS;
    const r2 = createCivilianCrimewatch({ requireGame: g2.requireGame }).setPolicy(POLICY);
    assert.strictEqual(r2.reason, "SEAM_UNAVAILABLE");
    assert.ok(r2.detail.includes("GROUPS_SKIP_CRIMINAL_FLAGS"));
  });

  test("CC2 record wrapper: penalty key limit evicts the oldest pair", () => {
    const g = fakeGame({ controllers: { 5: trafficController, 6: trafficController, 7: trafficController } });
    const cc = createCivilianCrimewatch({ requireGame: g.requireGame });
    cc.setPolicy({ ...POLICY, maxPenaltyKeys: 2 });
    for (const id of [5, 6, 7]) g.crimewatch.recordHighSecCriminalAggression(scene(HIGHSEC), player, civilian(id), 1000);
    const s = cc.getStats().counters;
    assert.strictEqual(s.penaltyApplied, 3);
    assert.strictEqual(s.penaltyKeysEvicted, 1);
    g.crimewatch.recordHighSecCriminalAggression(scene(HIGHSEC), player, civilian(5), 2000);
    assert.strictEqual(cc.getStats().counters.penaltyApplied, 4);
  });

  test("CC2 second install in the same process reuses the slot without a second wrap layer", () => {
    const g = fakeGame({ controllers: { 5: trafficController } });
    const first = createCivilianCrimewatch({ requireGame: g.requireGame });
    first.setPolicy(POLICY);
    const wrapped = g.crimewatch.recordHighSecCriminalAggression;
    const second = createCivilianCrimewatch({ requireGame: g.requireGame });
    assert.strictEqual(second.setPolicy(POLICY).ok, true);
    assert.strictEqual(g.crimewatch.recordHighSecCriminalAggression, wrapped);
    g.crimewatch.recordHighSecCriminalAggression(scene(HIGHSEC), player, civilian(5), 1000);
    assert.strictEqual(g.calls.trigger, 1);
    assert.strictEqual(g.calls.record, 1);
    assert.strictEqual(second.getStats().counters.triggered, 1);
  });

  test("CC2 setPolicy refuses invalid policy and missing seams", () => {
    const g = fakeGame();
    const cc = createCivilianCrimewatch({ requireGame: g.requireGame });
    assert.deepStrictEqual(cc.setPolicy({ ...POLICY, maxPenaltyKeys: 0 }), { ok: false, reason: "INVALID_POLICY" });
    delete g.crimewatch.getSafetyLevel;
    const r = cc.setPolicy(POLICY);
    assert.strictEqual(r.reason, "SEAM_UNAVAILABLE");
    assert.ok(r.detail.includes("getSafetyLevel"));
    const none = createCivilianCrimewatch({ requireGame: () => ({ ok: false, reason: "not_booted" }) });
    assert.strictEqual(none.setPolicy(POLICY).reason, "SEAM_UNAVAILABLE");
    const frozen = fakeGame();
    Object.freeze(frozen.crimewatch);
    const fr = createCivilianCrimewatch({ requireGame: frozen.requireGame }).setPolicy(POLICY);
    assert.strictEqual(fr.reason, "WRAP_FAILED");
  });

  test("CC3 evaluate wrapper: red safety required for a civilian in highsec", () => {
    const g = fakeGame({ controllers: { 5: trafficController } });
    const cc = createCivilianCrimewatch({ requireGame: g.requireGame });
    cc.setPolicy(POLICY);
    const ev = g.crimewatch.evaluateOffensiveAggression;
    const blocked = ev(scene(HIGHSEC), player, civilian(5), 1000);
    assert.strictEqual(blocked.success, false);
    assert.strictEqual(blocked.errorMsg, "SafetyActivated");
    assert.strictEqual(blocked.data.requiredSafetyLevel, 0);
    assert.strictEqual(blocked.data.consequence, "criminal");
    g.crimewatch.safety = 0;
    const open = ev(scene(HIGHSEC), player, civilian(5), 1000);
    assert.strictEqual(open.success, true);
    assert.strictEqual(open.data.legal, false);
    assert.strictEqual(open.data.reason, "HIGHSEC_PLAYER_AGGRESSION");
    g.crimewatch.safety = 2;
    cc.setPolicy({ ...POLICY, requireRedSafety: false });
    const free = ev(scene(HIGHSEC), player, civilian(5), 1000);
    assert.strictEqual(free.success, true);
    assert.strictEqual(free.data.reason, "NON_PLAYER_COMBAT");
    const s = cc.getStats().counters;
    assert.strictEqual(s.escalated, 2);
    assert.strictEqual(s.safetyBlocked, 1);
  });

  test("CC3 escalateEvaluation leaves other reasons unchanged", () => {
    const result = { success: true, errorMsg: null, data: { reason: "FRIENDLY_OR_SELF" } };
    assert.strictEqual(escalateEvaluation(result, 2, 0), result);
  });

  test("CC4 GAME_MODULES: highsecLife.concord consumes the crimewatch seams, two of them wrapped", () => {
    const entry = (p) => GAME_MODULES.find((m) => m.path === p);
    const cw = entry(CRIMEWATCH_PATH);
    assert.ok(cw);
    for (const name of SEAM_SYMBOLS) {
      const s = cw.symbols.find((x) => x.name === name);
      assert.ok(s && s.kind === "export" && s.consumers.includes(CONSUMER), name);
      const wrapped = name === "evaluateOffensiveAggression" || name === "recordHighSecCriminalAggression";
      assert.strictEqual(Boolean(s.wrap), wrapped, `${name} wrap`);
      assert.ok(!s.firstLoad, `${name} firstLoad`);
    }
    assert.strictEqual(cw.symbols.find((x) => x.name === "SAFETY_LEVEL_NONE").valueType, "number");
    assert.strictEqual(cw.symbols.find((x) => x.name === "GROUPS_SKIP_CRIMINAL_FLAGS").valueType, "object");
    const reg = GAME_MODULES.filter((m) => m.path === REGISTRY_PATH).flatMap((m) => m.symbols)
      .filter((x) => x.name === "getControllerByEntityID");
    assert.ok(reg.some((s) => s.consumers.includes(CONSUMER)));
  });

  test("CC2 adapter facade: civilianCrimewatch over createAdapter with an allow-listed module cache", () => {
    const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
    assert.ok(found.ok, JSON.stringify(found));
    const key = (rel) => path.join(found.srcDir, `${rel}.js`);
    const g = fakeGame({ controllers: { 5: trafficController } });
    const adapter = createAdapter({ moduleApi: { _cache: {
      [key(CRIMEWATCH_PATH)]: { exports: g.crimewatch },
      [key(REGISTRY_PATH)]: { exports: g.registry },
    } }, logger: { log() {} } });
    adapter.setServerSrc(found.srcDir);
    const facade = adapter.civilianCrimewatch;
    assert.deepStrictEqual(Object.keys(facade).sort(), ["getStats", "setPolicy"]);
    assert.deepStrictEqual(facade.getStats().installed, false);
    assert.deepStrictEqual(facade.setPolicy(POLICY), { ok: true, installed: true });
    const r = g.crimewatch.recordHighSecCriminalAggression(scene(HIGHSEC), player, civilian(5), 1000);
    assert.strictEqual(r.data.applied, true);
    assert.strictEqual(facade.getStats().counters.triggered, 1);
    assert.deepStrictEqual(facade.setPolicy(null), { ok: true, installed: true });
    assert.strictEqual(facade.getStats().active, false);
    const blind = createAdapter({ moduleApi: { _cache: {} }, logger: { log() {} } });
    assert.strictEqual(blind.civilianCrimewatch.setPolicy(POLICY).reason, "SEAM_UNAVAILABLE");
  });

  const name = "CC4 vendor facts: crimewatchState exports and call sites for civilian crimewatch wraps";
  const missing = Object.values(VENDOR).filter((f) => !fs.existsSync(f));
  if (missing.length > 0) {
    skip(name, `vendor file not found: ${missing.map((f) => path.basename(f)).join(", ")}`);
    return;
  }
  test(name, () => {
    const state = textOf(VENDOR.state);
    const exportsAt = state.lastIndexOf("\nmodule.exports = {");
    assert.ok(exportsAt > 0);
    const exported = state.slice(exportsAt);
    for (const sym of SEAM_SYMBOLS) {
      assert.ok(new RegExp(`\\n\\s+${sym},`).test(exported), `export ${sym}`);
    }
    assert.ok(/\nconst GROUPS_SKIP_CRIMINAL_FLAGS = Object\.freeze\(new Set\(\[316, 515, 60, 1533, 4769\]\)\);\n/
      .test(state), "skip groups set");
    const record = functionBody(state, "recordHighSecCriminalAggression");
    const npcReturn = record.indexOf("reason: \"NON_PLAYER_COMBAT\"");
    const skipCheck = record.indexOf("GROUPS_SKIP_CRIMINAL_FLAGS.has(toPositiveInt(options && options.sourceModuleGroupID, 0))");
    assert.ok(npcReturn > 0 && skipCheck > npcReturn, "NPC target returns before the skip-group check");
    const mjfg = textOf(VENDOR.mjfg);
    assert.ok(mjfg.includes("sourceModuleGroupID: toInt(effectState.microJumpModuleGroupID, 0)"), "MJFG group");
    for (const fn of ["evaluateOffensiveAggression", "recordHighSecCriminalAggression"]) {
      const uses = state.match(new RegExp(`\\b${fn}\\(`, "g")) || [];
      assert.strictEqual(uses.length, 1, `${fn} called inside crimewatchState`);
    }
    const evaluate = functionBody(state, "evaluateOffensiveAggression");
    assert.ok(evaluate && evaluate.includes("let reason = \"NON_PLAYER_COMBAT\";"));
    assert.ok(evaluate.includes("errorMsg: safetyAllows ? null : \"SafetyActivated\""));
    const trigger = functionBody(state, "triggerHighSecCriminalOffense");
    assert.ok(trigger && trigger.includes("scheduleConcordResponse("));
    assert.ok(trigger.includes("reason: \"NON_PLAYER_ATTACKER\""));
    const adapter = textOf(VENDOR.adapter);
    assert.ok(adapter.includes("crimewatchState.recordHighSecCriminalAggression("));
    assert.ok(adapter.includes("crimewatchState.evaluateOffensiveAggression("));
    assert.ok(adapter.includes(".noteOffense("));
    const sentry = textOf(VENDOR.sentry);
    const reasons = /const OFFENSE_REASONS = new Set\(\[([\s\S]*?)\]\);/.exec(sentry);
    assert.ok(reasons && reasons[1].includes("\"HIGHSEC_PLAYER_AGGRESSION\""));
  });
};
