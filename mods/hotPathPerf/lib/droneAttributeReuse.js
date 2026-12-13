"use strict";

const path = require("path");
const { fingerprintFunctions } = require("./blueprintOwnerRead");

const API_SYMBOL = Symbol.for("evejs.hotPathPerf.droneAttributeReuse");
const API_TEXT = "globalThis[Symbol.for(\"evejs.hotPathPerf.droneAttributeReuse\")]";
const CLOAK_STABILIZATION_STRENGTH = "3117";

const TARGETS = Object.freeze({
  runtime: "/services/drone/droneRuntime.js",
  dogma: "/services/drone/droneDogma.js",
});
const MOTION_FILE = "../../space/destiny/commands/drone.js";

const FINGERPRINTS = Object.freeze({
  runtime: Object.freeze({
    isDroneEntity: "af2ac7197b5b44eae0ebd65dfa25af2076b02781",
    applyDroneOperationalEntityAttributes: "11c9116997d86643ecceea23293f44df3657c193",
  }),
  dogma: Object.freeze({
    buildDroneOperationalAttributes: "a5b9ef671bfdde48f1d31d96cd2a72d366fc4a06",
    resolveHomefrontForDroneWeather: "9669fa464da2cfdbd99d108a691867d6a0afc3ee",
    resolveDroneOperationalAttributes: "fe4075f899f4548a6d47249ed96e3bd3d27e4f5a",
  }),
  motion: Object.freeze({
    createDroneOperationalMotionCommand: "5ea46ab7fd7a672265e4f710f6aa3d59fa34de87",
  }),
});

const APPLY_HEAD = "function applyDroneOperationalEntityAttributes(";
const RESOLVE_LINE = "  const attributes = resolveDroneOperationalAttributes(droneEntity, controllerEntity);";
const MASS_SOURCE = "const hotPathPerfMass = () => attributes[ATTRIBUTE_MASS] ?? " +
  "getTypeAttributeValue(toInt(droneEntity.typeID, 0), \"mass\") ?? " +
  "resolveItemByTypeID(toInt(droneEntity.typeID, 0))?.mass ?? droneEntity.mass;";
const LAST_RETURN = "  return true;";
const MEMO_DECLARATION = "let homefrontModuleEntry = null;";
const MEMO_PATH = "filename = path.join(__dirname, \"../homefront/homefrontHooks.js\");";

function targetOfFile(filename) {
  const normalized = String(filename || "").replace(/\\/g, "/");
  const at = normalized.lastIndexOf("/server/src/");
  if (at < 0) return null;
  const rel = normalized.slice(at + "/server/src".length);
  for (const [key, suffix] of Object.entries(TARGETS)) {
    if (rel === suffix) return key;
  }
  return null;
}

function changedFunctions(key, text) {
  const expected = FINGERPRINTS[key];
  const got = fingerprintFunctions(text, Object.keys(expected));
  return Object.keys(expected).filter((name) => got.get(name) !== expected[name]);
}

function replaceOnce(text, from, to) {
  const at = text.indexOf(from);
  if (at < 0 || text.indexOf(from, at + from.length) >= 0) return null;
  return text.slice(0, at) + to + text.slice(at + from.length);
}

function transformRuntime(text) {
  const start = text.indexOf(APPLY_HEAD);
  const end = /\r?\n\}(\r?\n|$)/g;
  end.lastIndex = Math.max(start, 0);
  const hit = start < 0 ? null : end.exec(text);
  if (!hit) return null;
  const guarded = replaceOnce(text.slice(start, hit.index), RESOLVE_LINE,
    `${RESOLVE_LINE} ${MASS_SOURCE} ` +
    `if (${API_TEXT}?.unchanged(droneEntity, attributes, hotPathPerfMass)) return true;`);
  const body = guarded === null ? null : replaceOnce(guarded, LAST_RETURN,
    `  ${API_TEXT}?.remember(droneEntity, attributes, hotPathPerfMass()); return true;`);
  return body === null ? null : text.slice(0, start) + body + text.slice(hit.index);
}

function transformDogma(text) {
  const declared = replaceOnce(text, MEMO_DECLARATION, `${MEMO_DECLARATION} let homefrontModuleFilename = null;`);
  return declared === null ? null : replaceOnce(declared, MEMO_PATH,
    `filename = homefrontModuleFilename ??= ${MEMO_PATH.slice("filename = ".length)}`);
}

function createDroneAttributeReuse(o) {
  const log = o.log;
  const readSource = o.readSource;
  const applied = new WeakMap();
  const transformed = new Set();
  let checked = false;
  let disabledReason = null;
  let win = { skipped: 0, applied: 0 };

  function disable(reason, detail) {
    if (disabledReason) return;
    disabledReason = reason;
    log(`WARN droneAttributeReuse disabled: ${reason} (${detail})`);
  }

  function checkSources(filename) {
    const dir = path.dirname(filename);
    const files = {
      runtime: path.join(dir, "droneRuntime.js"),
      dogma: path.join(dir, "droneDogma.js"),
      motion: path.join(dir, MOTION_FILE),
    };
    const problems = [];
    for (const [key, file] of Object.entries(files)) {
      const changed = changedFunctions(key, readSource(file));
      if (changed.length > 0) problems.push(`${path.basename(file)} ${changed.join(",")}`);
    }
    if (problems.length > 0) disable("drift", problems.join("; "));
  }

  function transform(filename, content) {
    const key = disabledReason || typeof content !== "string" ? null : targetOfFile(filename);
    if (key === null) return content;
    try {
      if (!checked) {
        checked = true;
        checkSources(filename);
        if (disabledReason) return content;
      }
      const changed = changedFunctions(key, content);
      const next = changed.length > 0 ? null : key === "runtime" ? transformRuntime(content) : transformDogma(content);
      if (next === null) {
        disable("drift", `${path.basename(filename)} ${changed.join(",") || "seam"}`);
        return content;
      }
      transformed.add(key);
      return next;
    } catch (error) {
      disable("error", error && error.message || String(error));
      return content;
    }
  }

  function unchanged(entity, attributes, massSource) {
    const last = applied.get(entity);
    if (last === undefined || last.attributes !== attributes || disabledReason) return false;
    const passive = entity.passiveDerivedState;
    if (!passive || passive.attributes !== last.copy ||
      !Object.is(last.copy[CLOAK_STABILIZATION_STRENGTH], attributes[CLOAK_STABILIZATION_STRENGTH]) ||
      !Object.is(entity.mass, last.mass) || !Object.is(entity.inertia, last.inertia) ||
      !Object.is(entity.maxVelocity, last.maxVelocity) || !Object.is(entity.alignTime, last.alignTime) ||
      !Object.is(entity.maxAccelerationTime, last.maxAccelerationTime) ||
      !Object.is(entity.agilitySeconds, last.agilitySeconds) ||
      !Object.is(entity.shieldCapacity, last.shieldCapacity) ||
      !Object.is(entity.shieldRechargeRate, last.shieldRechargeRate) ||
      !Object.is(entity.armorHP, last.armorHP) || !Object.is(entity.structureHP, last.structureHP) ||
      !Object.is(massSource(), last.massSource)) {
      return false;
    }
    win.skipped += 1;
    return true;
  }

  function remember(entity, attributes, massSource) {
    win.applied += 1;
    applied.set(entity, {
      attributes, massSource, copy: entity.passiveDerivedState.attributes,
      mass: entity.mass, inertia: entity.inertia, maxVelocity: entity.maxVelocity, alignTime: entity.alignTime,
      maxAccelerationTime: entity.maxAccelerationTime, agilitySeconds: entity.agilitySeconds,
      shieldCapacity: entity.shieldCapacity, shieldRechargeRate: entity.shieldRechargeRate,
      armorHP: entity.armorHP, structureHP: entity.structureHP,
    });
  }

  function stateText() {
    if (disabledReason) return `disabled:${disabledReason}`;
    return transformed.has("runtime") ? "on" : "waiting";
  }

  return {
    disable, transform, unchanged, remember, stateText,
    status: () => ({ disabledReason, transformed: [...transformed] }),
    drainStatsLines() {
      const s = win;
      win = { skipped: 0, applied: 0 };
      if (s.skipped + s.applied === 0) return [];
      return [`stats droneAttributeReuse state=${stateText()} skipped=${s.skipped} applied=${s.applied}`];
    },
  };
}

module.exports = {
  API_SYMBOL, FINGERPRINTS, TARGETS, createDroneAttributeReuse, targetOfFile, transformDogma, transformRuntime,
};
