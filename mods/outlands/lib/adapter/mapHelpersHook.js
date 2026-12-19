"use strict";

const REQUEST = /[\\/]_shared[\\/]serviceHelpers(\.js)?$/;
const PARENT = /[\\/]services[\\/]map[\\/]mapService\.js$/;
const ROWSET = "buildRowset";
const DICT = "buildDict";

function isObjectLike(value) {
  return value !== null && (typeof value === "object" || typeof value === "function");
}

function mapServiceCached(moduleApi) {
  const cache = moduleApi && moduleApi._cache;
  return Boolean(cache) && Object.keys(cache).some((file) => PARENT.test(file));
}

function activeController(getController) {
  try {
    const controller = getController();
    return controller && controller.active === true ? controller : null;
  } catch (_err) {
    return null;
  }
}

function filtered(controller, filterName, input, header) {
  try {
    return filterName === ROWSET ? controller.rowsetFilter(header, input) : controller.dictFilter(input);
  } catch (_err) {
    return input;
  }
}

function createHelpersView(base, getController) {
  const buildRowset = function buildRowset(header, rows) {
    const controller = activeController(getController);
    if (controller === null) return base[ROWSET].apply(this, arguments);
    const kept = filtered(controller, ROWSET, rows, header);
    if (kept === rows) return base[ROWSET].apply(this, arguments);
    const args = Array.prototype.slice.call(arguments);
    args[1] = kept;
    return base[ROWSET].apply(this, args);
  };
  const buildDict = function buildDict(entries) {
    const controller = activeController(getController);
    if (controller === null) return base[DICT].apply(this, arguments);
    const kept = filtered(controller, DICT, entries);
    if (kept === entries) return base[DICT].apply(this, arguments);
    const args = Array.prototype.slice.call(arguments);
    args[0] = kept;
    return base[DICT].apply(this, args);
  };
  return Object.create(base, {
    [ROWSET]: { value: buildRowset, enumerable: true },
    [DICT]: { value: buildDict, enumerable: true },
  });
}

function createMapHelpersHook(deps) {
  const getController = deps && typeof deps.getController === "function" ? deps.getController : () => null;
  let status = { replaced: false, reason: null };
  return {
    name: "fogOfWar",
    request: REQUEST,
    parent: PARENT,
    match: (request) => REQUEST.test(request),
    replace(exportsObject) {
      if (!isObjectLike(exportsObject) || typeof exportsObject[ROWSET] !== "function"
        || typeof exportsObject[DICT] !== "function") {
        status = { replaced: false, reason: "EXPORT_MISSING" };
        return exportsObject;
      }
      const view = createHelpersView(exportsObject, getController);
      status = { replaced: true, reason: null };
      return view;
    },
    state: () => ({ ...status }),
  };
}

module.exports = { REQUEST, PARENT, isObjectLike, activeController, mapServiceCached, createHelpersView,
  createMapHelpersHook };
