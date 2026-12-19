"use strict";

const READERS_KEY = Symbol.for("outlands.marketReaders.v1");
const READER_NAMES = Object.freeze(["unwrapMarshalValue", "marshalListToPlainArray", "marshalObjectToPlainObject",
  "normalizeInteger", "normalizePositiveInteger"]);
const PROXY_FILE = /[\\/]services[\\/]market[\\/]marketProxyService\.js$/i;
const TAIL_MARKER = "__outlandsMarketReaders";
const LOG_TAG = "market readers";

// The tail only publishes references to the vendor's own module-level readers; the guards must parse exactly as the sale does.
const TAIL = "\n;try {\n"
  + "  Object.defineProperty(module.exports, Symbol.for(\"outlands.marketReaders.v1\"), {\n"
  + `    value: Object.freeze({ ${READER_NAMES.join(", ")} }),\n`
  + "  });\n"
  + `} catch (${TAIL_MARKER}) {\n}\n`;

function count(text, token) {
  return text.split(token).length - 1;
}

function exposeReaders(source) {
  if (typeof source !== "string" || source.includes(TAIL_MARKER)) return null;
  if (!READER_NAMES.every((name) => count(source, `\nfunction ${name}(`) === 1)) return null;
  return source + TAIL;
}

function debugLine(logger, line) {
  try {
    if (logger && typeof logger.debug === "function") logger.debug(line);
  } catch (_ignored) {
  }
}

function installMarketReaderHook(deps) {
  const { moduleApi, logger } = deps || {};
  if (!moduleApi || !moduleApi.prototype || typeof moduleApi.prototype._compile !== "function") {
    return { ok: false, reason: "SEAM_CHANGED" };
  }
  if (Object.keys(moduleApi._cache || {}).some((file) => PROXY_FILE.test(file))) {
    return { ok: false, reason: "ALREADY_LOADED" };
  }
  const state = { status: "WAITING" };
  const previous = moduleApi.prototype._compile;

  function outlandsMarketReaders(content, filename) {
    if (state.status !== "WAITING" || typeof filename !== "string" || !PROXY_FILE.test(filename)) {
      return previous.apply(this, arguments);
    }
    let exposed = null;
    try {
      exposed = exposeReaders(content);
    } catch (_err) {
      exposed = null;
    }
    state.status = exposed === null ? "SOURCE_CHANGED" : "EXPOSED";
    debugLine(logger, `${LOG_TAG}: ${state.status === "EXPOSED" ? "exposed" : "not exposed - source changed"}`);
    if (exposed === null) return previous.apply(this, arguments);
    const args = Array.prototype.slice.call(arguments);
    args[0] = exposed;
    return previous.apply(this, args);
  }

  moduleApi.prototype._compile = outlandsMarketReaders;
  return { ok: true, state };
}

function marketReaders(exportsObject) {
  let readers;
  try {
    readers = exportsObject ? exportsObject[READERS_KEY] : null;
  } catch (_err) {
    return null;
  }
  if (!readers || typeof readers !== "object") return null;
  return READER_NAMES.every((name) => typeof readers[name] === "function") ? readers : null;
}

module.exports = { READERS_KEY, READER_NAMES, PROXY_FILE, TAIL, exposeReaders, installMarketReaderHook, marketReaders };
