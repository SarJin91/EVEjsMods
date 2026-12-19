"use strict";

const path = require("node:path");

const MODULE_NAME = "newCharacterStartOverride";
const FILE = /[\\/]services[\\/]_shared[\\/]newCharacterStartOverride\.js$/;
const EXPORT_NAME = "NEW_CHARACTER_START_OVERRIDE";
const FIELDS = Object.freeze(["stationID", "solarSystemID", "stationName", "solarSystemName"]);

/**
 * Replaces the start station of new characters before any server module reads it.
 * The getters ask `startOf` on every read, so the EveJS value stays when the galaxy is off.
 * @returns {string|null} the reason of a refusal, or null
 */
function wrapStartStation({ moduleApi, request, parent, startOf }) {
  if (Object.keys(moduleApi._cache || {}).some((file) => FILE.test(file))) return "START_ALREADY_LOADED";
  const folder = path.dirname(moduleApi._resolveFilename(request, parent));
  const exportsObject = moduleApi._load(path.join(folder, MODULE_NAME), parent);
  const original = exportsObject && exportsObject[EXPORT_NAME];
  if (!original || FIELDS.some((field) => !Object.hasOwn(original, field))) return "START_SHAPE_DRIFT";
  const changed = Object.freeze(Object.defineProperties({}, Object.fromEntries(Object.keys(original).map((field) => [field, {
    enumerable: true,
    get: () => {
      const start = FIELDS.includes(field) ? startOf() : null;
      return start ? start[field] : original[field];
    },
  }]))));
  try {
    exportsObject[EXPORT_NAME] = changed;
  } catch (_err) {
  }
  return exportsObject[EXPORT_NAME] === changed ? null : "START_SHAPE_DRIFT";
}

module.exports = { EXPORT_NAME, wrapStartStation };
