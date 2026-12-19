"use strict";

const zlib = require("node:zlib");

const DELIVERY_KEY = Symbol.for("evejs.blueprintResearch.clientDelivery.v1");
const MAX_SIGNED_FUNC_BYTES = 256 * 1024;
const MAX_OWN_PAYLOAD_BYTES = 48 * 1024;
const MAX_TRACKED_CLIENTS = 4096;
const MARSHAL_STRING = 0x74;
const HEADER_BYTES = 5;
const VARIANT_NO_ANALYSIS = "noAnalysis";
const VARIANT_NO_LAB = "noLab";
const VARIANT_NO_ANALYSIS_NO_LAB = "noAnalysisNoLab";
const CODE_NAME = "<blueprintResearch-client>";
const STUB_NAME = "<blueprintResearch-stub>";
const STUB_SOURCE = "try:\n"
  + ` exec(compile(__import__("zlib").decompress(__import__("base64").b64decode(_bpr_b)), "${CODE_NAME}", "exec"), `
  + "_bpr_g)\n"
  + "except Exception:\n"
  + " print(\"BPR_UI:UNAVAILABLE:COMPILE\")\n";

const ASCII_RE = /^[\x00-\x7f]*$/;
const BASE64_RE = /^[A-Za-z0-9+/=]+$/;

function pyLiteral(text) {
  return `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n")}'`;
}

function wrapperHead(encoded) {
  return `(lambda _bpr_r: (eval(compile(${pyLiteral(STUB_SOURCE)}, '${STUB_NAME}', 'exec'), `
    + `{'__builtins__': __builtins__, '_bpr_b': '${encoded}', `
    + "'_bpr_g': {'__builtins__': __builtins__, '_bpr_context': globals()}}), _bpr_r)[1])(";
}

const WRAPPER_TAIL = ")";

function buildPayload(pythonSource, maxBytes = MAX_OWN_PAYLOAD_BYTES) {
  try {
    if (typeof pythonSource !== "string" || pythonSource.trim() === "" || !ASCII_RE.test(pythonSource)) {
      return { ok: false, reason: "CLIENT_SOURCE" };
    }
    const encoded = zlib.deflateSync(Buffer.from(pythonSource, "ascii"), { level: 9 }).toString("base64");
    const bytes = wrapperHead(encoded).length + WRAPPER_TAIL.length;
    const limit = Math.min(Number(maxBytes) || 0, MAX_OWN_PAYLOAD_BYTES);
    if (bytes > limit) return { ok: false, reason: "PAYLOAD_TOO_LARGE", bytes, limit };
    return { ok: true, encoded, bytes };
  } catch (_err) {
    return { ok: false, reason: "CLIENT_SOURCE" };
  }
}

function isAsciiBytes(buffer, from) {
  for (let i = from; i < buffer.length; i += 1) if (buffer[i] > 0x7f) return false;
  return true;
}

function createClientDelivery(deps) {
  const encoded = deps && typeof deps.encoded === "string" ? deps.encoded : "";
  if (encoded === "" || !BASE64_RE.test(encoded)) throw new Error("createClientDelivery: encoded payload required");
  const heads = new Map();
  const variants = deps.variants && typeof deps.variants === "object" ? deps.variants : {};
  for (const [name, text] of Object.entries(variants)) {
    if (typeof text !== "string" || text === "" || !BASE64_RE.test(text)) {
      throw new Error(`createClientDelivery: variant ${name} needs an encoded payload`);
    }
    heads.set(name, wrapperHead(text));
  }
  let head = wrapperHead(encoded);
  let variant = null;
  const log = deps.log || null;
  const counters = deps.counters && typeof deps.counters === "object" ? deps.counters : {};
  const detail = {};
  const clients = new Set();
  let ready = false;
  let warned = false;

  function bump(name) {
    detail[name] = (detail[name] || 0) + 1;
    if (name === "composed") counters.delivered = (counters.delivered || 0) + 1;
    else if (name !== "skipped.notReady") counters.deliveryRefused = (counters.deliveryRefused || 0) + 1;
  }

  function debug(line) {
    try {
      if (log && typeof log.debug === "function") log.debug(line);
    } catch (_err) {
    }
  }

  function warnOnce(line) {
    const first = !warned;
    warned = true;
    try {
      if (first && log && typeof log.warn === "function") log.warn(line);
      else if (log && typeof log.debug === "function") log.debug(line);
    } catch (_err) {
    }
  }

  function remember(clientId) {
    const id = Number(clientId);
    if (!Number.isSafeInteger(id) || id <= 0) return;
    clients.delete(id);
    clients.add(id);
    if (clients.size > MAX_TRACKED_CLIENTS) clients.delete(clients.values().next().value);
  }

  function compose(original, clientId) {
    try {
      if (!ready) {
        bump("skipped.notReady");
        return original;
      }
      if (!Buffer.isBuffer(original) || original.length < HEADER_BYTES || original[0] !== MARSHAL_STRING
        || original.readUInt32LE(1) !== original.length - HEADER_BYTES || !isAsciiBytes(original, HEADER_BYTES)) {
        bump("skipped.badHeader");
        return original;
      }
      const length = head.length + (original.length - HEADER_BYTES) + WRAPPER_TAIL.length;
      if (length > MAX_SIGNED_FUNC_BYTES) {
        bump("skipped.tooLarge");
        warnOnce(`client delivery skipped - signedFunc would be ${length} bytes (limit ${MAX_SIGNED_FUNC_BYTES}); `
          + "the client UI of this mod is missing for this login, further skips are logged at debug level");
        return original;
      }
      const data = Buffer.from(`${head}${original.toString("ascii", HEADER_BYTES)}${WRAPPER_TAIL}`, "ascii");
      const header = Buffer.alloc(HEADER_BYTES);
      header[0] = MARSHAL_STRING;
      header.writeUInt32LE(data.length, 1);
      bump("composed");
      remember(clientId);
      return Buffer.concat([header, data]);
    } catch (err) {
      bump("skipped.error");
      debug(`client delivery failed - ${(err && err.message) || err}`);
      return original;
    }
  }

  return Object.freeze({
    compose,
    setReady(flag) {
      ready = flag === true;
    },
    useVariant(name) {
      if (!heads.has(name)) return false;
      head = heads.get(name);
      variant = name;
      return true;
    },
    variant: () => variant,
    isReady: () => ready,
    hasClient: (clientId) => clients.has(Number(clientId)),
    stats: () => ({ ready, counters: { ...detail } }),
  });
}

module.exports = {
  DELIVERY_KEY, VARIANT_NO_ANALYSIS, VARIANT_NO_LAB, VARIANT_NO_ANALYSIS_NO_LAB, MAX_SIGNED_FUNC_BYTES, MAX_OWN_PAYLOAD_BYTES, CODE_NAME, STUB_NAME, STUB_SOURCE, buildPayload,
  createClientDelivery,
};
