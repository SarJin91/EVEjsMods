"use strict";

const { wrapClassMethod } = require("./methodWrap");

const ERRORS_MODULE = "common/machoErrors";

function textOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function keyOf(target) {
  return `${target.modulePath}#${target.method}`;
}

function createRpcGuards(deps) {
  const requireGame = deps && deps.requireGame;
  const logger = deps && deps.logger;
  const entries = new Map();
  let errors = null;

  function say(line) {
    try {
      logger.log(line);
    } catch (_ignored) {
    }
  }

  function loadExports(relPath) {
    const result = typeof requireGame === "function" ? requireGame(relPath) : { ok: false, reason: "no_loader" };
    if (!result || result.ok !== true || result.exports === null || result.exports === undefined) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${relPath}: ${(result && result.reason) || "not_loaded"}` };
    }
    return { ok: true, exports: result.exports };
  }

  function ensureErrors() {
    if (errors) return { ok: true };
    const loaded = loadExports(ERRORS_MODULE);
    if (!loaded.ok) return loaded;
    if (typeof loaded.exports.throwWrappedUserError !== "function") {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "throwWrappedUserError" };
    }
    errors = loaded.exports;
    return { ok: true };
  }

  function verdictOf(entry, self, args) {
    const enters = [];
    for (const rule of entry.rules.slice()) {
      let result;
      try {
        result = rule.check({ self, args, method: entry.method });
      } catch (err) {
        say(`rpc guard ${rule.name} failed - ${textOf(err)}`);
        continue;
      }
      if (!result || typeof result !== "object") continue;
      if (result.refuse === true) return { message: String(result.message), enters };
      if (typeof result.enter === "function") enters.push({ name: rule.name, enter: result.enter });
    }
    return { message: null, enters };
  }

  function enterAll(enters) {
    const releases = [];
    for (const item of enters) {
      try {
        const release = item.enter();
        if (typeof release === "function") releases.push({ name: item.name, release });
      } catch (err) {
        say(`rpc guard ${item.name} failed - ${textOf(err)}`);
      }
    }
    return releases;
  }

  function releaseAll(releases) {
    while (releases.length > 0) {
      const item = releases.pop();
      try {
        item.release();
      } catch (err) {
        say(`rpc guard ${item.name} failed - ${textOf(err)}`);
      }
    }
  }

  function admit(entry, self, callArgs) {
    const verdict = verdictOf(entry, self, Array.from(callArgs));
    if (verdict.message !== null) errors.throwWrappedUserError("CustomNotify", { notify: verdict.message });
    return enterAll(verdict.enters);
  }

  function makeWrapper(entry, original) {
    if (entry.async) {
      return async function outlandsRpcGuard() {
        const releases = admit(entry, this, arguments);
        try {
          return await original.apply(this, arguments);
        } finally {
          releaseAll(releases);
        }
      };
    }
    return function outlandsRpcGuard() {
      const releases = admit(entry, this, arguments);
      try {
        return original.apply(this, arguments);
      } finally {
        releaseAll(releases);
      }
    };
  }

  function install(target) {
    const errorsReady = ensureErrors();
    if (!errorsReady.ok) return errorsReady;
    const loaded = loadExports(target.modulePath);
    if (!loaded.ok) return loaded;
    const entry = { method: target.method, async: target.async === true, rules: [], restore: null };
    const wrapped = wrapClassMethod(loaded.exports, target.method, (original) => makeWrapper(entry, original));
    if (!wrapped.ok) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${target.method}: ${wrapped.reason}` };
    entry.restore = wrapped.restore;
    return { ok: true, entry };
  }

  function addRule(target, rule) {
    if (!target || typeof target.modulePath !== "string" || typeof target.method !== "string") {
      return { ok: false, reason: "BAD_TARGET", remove() {} };
    }
    if (!rule || typeof rule.check !== "function") return { ok: false, reason: "BAD_RULE", remove() {} };
    const key = keyOf(target);
    let entry = entries.get(key);
    if (!entry) {
      const installed = install(target);
      if (!installed.ok) return { ...installed, remove() {} };
      entry = installed.entry;
      entries.set(key, entry);
    }
    const added = { name: String(rule.name || "rule"), check: rule.check };
    entry.rules.push(added);
    let removed = false;
    return {
      ok: true,
      remove() {
        if (removed) return;
        removed = true;
        const at = entry.rules.indexOf(added);
        if (at >= 0) entry.rules.splice(at, 1);
        if (entry.rules.length === 0 && entries.get(key) === entry) {
          entries.delete(key);
          entry.restore();
        }
      },
    };
  }

  return { addRule };
}

module.exports = { createRpcGuards };
