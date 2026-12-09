"use strict";

const Module = require("node:module");
const path = require("node:path");

const OVERLAY_MARK = Symbol.for("evejs.smbForEveryShip.overlayInstalled");
const GM_DOGMA_REQUEST_TOKEN = "gmDogmaOverrides";

/**
 * Runs onCompiled(key, module) right after a target file compiles, before require() returns its exports.
 * @param {{ targets: Map<string,string>, onCompiled:Function, canonicalize:Function, moduleApi?:object,
 *   onError?:Function }} options  targets: canonical filename -> key
 * @returns {{ restore():void }}
 */
function installCompileHook(options) {
  const moduleApi = options.moduleApi || Module;
  const targets = options.targets;
  const basenames = new Set([...targets.keys()].map((canonical) => path.basename(canonical).toLowerCase()));
  const previous = moduleApi.prototype._compile;
  function compileWithSmbForEveryShip(content, filename) {
    const result = previous.apply(this, arguments);
    try {
      if (typeof filename === "string" && basenames.has(path.basename(filename).toLowerCase())) {
        const key = targets.get(options.canonicalize(filename));
        if (key) options.onCompiled(key, this);
      }
    } catch (error) {
      if (typeof options.onError === "function") options.onError(error);
    }
    return result;
  }
  moduleApi.prototype._compile = compileWithSmbForEveryShip;
  return {
    compileWithSmbForEveryShip,
    restore() {
      if (moduleApi.prototype._compile === compileWithSmbForEveryShip) moduleApi.prototype._compile = previous;
    },
  };
}

/**
 * Gives liveFittingState (and only it) the view options.createView(realExports) of gmDogmaOverrides; every other
 * parent gets the real module.
 * @returns {{ restore():void }}
 */
function installLoadHook(options) {
  const moduleApi = options.moduleApi || Module;
  const liveBase = path.basename(options.liveFittingCanonical).toLowerCase();
  const previous = moduleApi._load;
  let viewOf = null;
  let view = null;
  function loadWithSmbForEveryShip(request, parent, isMain) {
    const result = previous.apply(this, arguments);
    if (typeof request !== "string" || !request.includes(GM_DOGMA_REQUEST_TOKEN)) return result;
    try {
      if (!parent || typeof parent.filename !== "string") return result;
      if (path.basename(parent.filename).toLowerCase() !== liveBase) return result;
      if (options.canonicalize(parent.filename) !== options.liveFittingCanonical) return result;
      const resolved = moduleApi._resolveFilename(request, parent, isMain);
      if (options.canonicalize(resolved) !== options.gmDogmaCanonical) return result;
      if (!result || typeof result.getAttributeOverrides !== "function") return result;
      if (viewOf !== result) {
        view = options.createView(result);
        viewOf = result;
      }
      return view;
    } catch (error) {
      if (typeof options.onError === "function") options.onError(error);
      return result;
    }
  }
  moduleApi._load = loadWithSmbForEveryShip;
  return {
    loadWithSmbForEveryShip,
    restore() {
      if (moduleApi._load === loadWithSmbForEveryShip) moduleApi._load = previous;
    },
  };
}

module.exports = {
  OVERLAY_MARK,
  installCompileHook,
  installLoadHook,
};
