"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");

const { installHook, CONSUMER, SOURCE } = require("../lib/hook");
const { createStats } = require("../lib/equipmentView");
const loader = require("../loader");
const { hiddenView } = require("../../dangerNPC/lib/adapter/assistanceHide");
const { guidanceChargeEntries, hostileState, fakeRuntime, isMissileWeaponFamily, fakeEquipment } =
  require("./fixtures");

const ROOT = path.resolve(__dirname, "virtual", "server", "src");
const fileOf = (tail) => path.join(ROOT, `${tail}.js`);
const EQUIPMENT_REQUEST = path.join(ROOT, SOURCE);
const CONFIG = Object.freeze({ enabled: true, entityMissiles: true, rangeGate: true, statsLogMinutes: 10 });

function fakeModuleApi(files) {
  const api = { _cache: {} };
  api._load = function fakeLoad(request, parent) {
    const resolved = path.resolve(path.dirname(parent.filename), request);
    const key = resolved.endsWith(".js") ? resolved : `${resolved}.js`;
    api._cache[key] = { loaded: true, exports: files[key] };
    return files[key];
  };
  return api;
}

function world() {
  const { equipment } = fakeEquipment();
  equipment.getNpcAssistanceModules = () =>
    [{ definition: { family: "remoteArmor" } }, { definition: { family: "x" } }];
  const files = { [fileOf(SOURCE)]: equipment };
  const api = fakeModuleApi(files);
  const deps = {
    "space/modules/hostileModuleRuntime": fakeRuntime("hostileModuleState", []),
    "space/modules/assistanceModuleRuntime": fakeRuntime("assistanceModuleState", []),
    "services/dogma/evaluator/arithmetic": {
      applyModifierGroups: (attributes) => ({ ...attributes, 37: Number(attributes[37]) / 2 }),
    },
    "space/combat/weaponDogma": { isMissileWeaponFamily },
  };
  for (const [tail, exports] of Object.entries(deps)) api._cache[fileOf(tail)] = { loaded: true, exports };
  return { api, equipment };
}

function silentLog(lines = []) {
  return { info: (line) => lines.push(line), warn: (line) => lines.push(line) };
}

function installDangerLike(api) {
  const previous = api._load;
  api._load = function dangerLikeLoad(request, parent) {
    const result = previous.apply(this, arguments);
    const file = path.resolve(path.dirname(parent.filename), request).replace(/\\/gu, "/");
    if (!parent.filename.replace(/\\/gu, "/").endsWith(`/server/src/${CONSUMER}.js`)) return result;
    if (!file.replace(/\.js$/u, "").endsWith(`/server/src/${SOURCE}`)) return result;
    const made = hiddenView(result, { roleOf: () => ({ ok: true, role: "logistics" }) });
    return made.ok ? made.view : result;
  };
}

const brain = { filename: fileOf(CONSUMER) };
const wrecks = { filename: fileOf("space/npc/nativeNpcWreckService") };
const disrupted = () => ({ kind: "ship", hasHullMissiles: true,
  hostileModuleState: hostileState({ chargeEntries: guidanceChargeEntries() }) });

module.exports = ({ test }) => {
  test("view reaches only the brain and chains with another view", () => {
    for (const order of ["ours-inner", "ours-outer"]) {
      const { api, equipment } = world();
      const lines = [];
      if (order === "ours-outer") installDangerLike(api);
      const timers = [];
      const hook = installHook({ moduleApi: api, config: CONFIG, log: silentLog(lines), stats: createStats(),
        setTimer: (fn, ms, repeat) => timers.push({ fn, ms, repeat }) });
      if (order === "ours-inner") installDangerLike(api);
      assert.equal(api._load(EQUIPMENT_REQUEST, wrecks), equipment, order);
      assert.equal(hook.state(), "pending", order);
      const view = api._load(EQUIPMENT_REQUEST, brain);
      assert.equal(hook.state(), "served", order);
      assert.notEqual(view, equipment, order);
      assert.equal(view.getNpcAssistanceModules({ itemID: 1 }).length, 1, order);
      assert.equal(view.getNpcEntityMissileWeaponSource(disrupted()).maxVelocity, 1875, order);
      assert.equal(equipment.getNpcEntityMissileWeaponSource(disrupted()).maxVelocity, 3750, order);
      assert.equal(api._load(EQUIPMENT_REQUEST, brain) === view, false, order);
      assert.ok(lines.some((line) => line.startsWith("equipment view served to npcBehaviorLoop")), order);
      const probeTimer = timers.find((timer) => timer.repeat === false);
      probeTimer.fn();
      assert.equal(lines[lines.length - 1], "probe: passed", order);
    }
  });

  test("brain loaded before the hook leaves the fix inactive", () => {
    const { api } = world();
    api._cache[fileOf(CONSUMER)] = { loaded: true, exports: {} };
    const before = api._load;
    const lines = [];
    const hook = installHook({ moduleApi: api, config: CONFIG, log: silentLog(lines), stats: createStats() });
    assert.equal(hook.state(), "missed");
    assert.equal(api._load, before);
    assert.equal(lines[0], "DRIFT: npcBehaviorLoop was loaded before the hook - fix inactive");
  });

  test("disabled mod leaves Module._load untouched", () => {
    const { api } = world();
    const before = api._load;
    const result = loader.install({ env: {}, moduleApi: api, flagHost: {}, log: silentLog(),
      config: { ...CONFIG, enabled: false } });
    assert.equal(result.hook, null);
    assert.equal(api._load, before);
  });
};
