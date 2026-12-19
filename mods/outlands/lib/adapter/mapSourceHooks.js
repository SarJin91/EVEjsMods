"use strict";

const { PARENT, isObjectLike, activeController } = require("./mapHelpersHook");

const SOURCES = Object.freeze([
  Object.freeze({ name: "fogOfWarSov", request: /[\\/]sovereignty[\\/]sovState(\.js)?$/,
    exports: Object.freeze(["listCurrentSovData", "listRecentSovActivity"]) }),
  Object.freeze({ name: "fogOfWarIncursions", request: /[\\/]incursion[\\/]incursionRuntime(\.js)?$/,
    exports: Object.freeze(["listActiveIncursions"]) }),
]);

function filteredRecords(getController, sourceName, records) {
  const controller = activeController(getController);
  if (controller === null) return records;
  try {
    return controller.recordFilter(sourceName, records);
  } catch (_err) {
    return records;
  }
}

function createSourceView(base, names, getController) {
  const properties = {};
  for (const name of names) {
    const view = function () {
      return filteredRecords(getController, name, base[name].apply(this, arguments));
    };
    Object.defineProperty(view, "name", { value: name });
    properties[name] = { value: view, enumerable: true };
  }
  return Object.create(base, properties);
}

function createSourceHook(source, getController) {
  let status = { replaced: false, reason: null };
  return {
    name: source.name,
    request: source.request,
    parent: PARENT,
    match: (request) => source.request.test(request),
    replace(exportsObject) {
      if (!isObjectLike(exportsObject) || source.exports.some((name) => typeof exportsObject[name] !== "function")) {
        status = { replaced: false, reason: "EXPORT_MISSING" };
        return exportsObject;
      }
      status = { replaced: true, reason: null };
      return createSourceView(exportsObject, source.exports, getController);
    },
    state: () => ({ ...status }),
  };
}

function createMapSourceHooks(deps) {
  const getController = deps && typeof deps.getController === "function" ? deps.getController : () => null;
  return SOURCES.map((source) => createSourceHook(source, getController));
}

function combinedHookState(hooks) {
  return {
    state() {
      for (const hook of hooks) {
        const state = hook.state();
        if (state.replaced !== true) {
          return { replaced: false, reason: `${hook.name} ${state.reason || "not loaded"}` };
        }
      }
      return { replaced: true, reason: null };
    },
  };
}

module.exports = { SOURCES, createSourceView, createMapSourceHooks, combinedHookState };
