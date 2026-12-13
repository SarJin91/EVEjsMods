"use strict";

const crypto = require("crypto");
const { fingerprintFunctions } = require("./blueprintOwnerRead");

const MARKER = "__hotPathPerfBountyList";
const DETAIL_MAX = 200;
const LIST_HANDLER = "Handle_GetBounties";
const PAIR_HANDLER = "Handle_GetBountiesAndKillRights";
const HANDLERS = Object.freeze([LIST_HANDLER, PAIR_HANDLER]);
const TABLES = Object.freeze(["characters", "playerBounties", "corporations", "alliances"]);
const CHARACTERS = 0;
const ID_WALK_MAX_DEPTH = 8;
const SCALAR_TYPES = Object.freeze(["int", "long", "float", "double", "token", "wstring"]);
// A one-element target list skips the owner scan, and target 0 resolves without a character read.
const KILL_RIGHTS_ONLY_IDS = Object.freeze([0]);

const PROXY_FUNCTIONS = Object.freeze([
  "collectRequestedIds", "extractIdList", "buildBountyPayload", "buildBountyPayloadFromPool", "buildBountyEntries",
  "buildKnownBountyOwnerIds", "resolveRequestedBountyIds",
]);
const STATE_FUNCTIONS = Object.freeze([
  "readState", "readCorporationRecord", "readAllianceRecord", "inferOwnerKind", "resolveOwnerAffiliation",
  "normalizePool", "getPool", "getPools", "toInteger",
]);
const CHAR_FUNCTIONS = Object.freeze([
  "readCharacters", "getCharacterRecord", "readSharedCharacterRecord", "normalizeCharacterRecord",
  "reconcileCharacterLocationFromActiveShip",
]);
const STATE_TABLE_LINE = "const TABLE_NAME = \"playerBounties\";";
const CHAR_TABLE_LINE = "const CHARACTERS_TABLE = \"characters\";";
const HANDLERS_START = "\n  Handle_GetBounties(args, session) {\n";
const HANDLERS_END = "\n  Handle_GetMyBounties(";

const FINGERPRINTS = Object.freeze({
  proxy: Object.freeze({
    collectRequestedIds: "09177bd5857b31ab967a23b9538abb7448e5d342",
    extractIdList: "ce4eccf9263854f167d06c2422d4547e0a9a0c93",
    buildBountyPayload: "36d5d41443da0f56f82a365e37c3f5e07eeee7f5",
    buildBountyPayloadFromPool: "4b3a5ae453b6fa69f20c915b93b6dcbf1231e2b3",
    buildBountyEntries: "ea78f01d394d055a300f0f581067dc7523d56238",
    buildKnownBountyOwnerIds: "a78b7e4e2798c19556228c71711ad40b8ba362f2",
    resolveRequestedBountyIds: "8c2bf6957dd752deb94aee4e23e3dda6a389b99f",
  }),
  handlers: "d9aa214ac87b497bf190321a26280f4e7cd5db23",
  state: Object.freeze({
    readState: "e88f1ee96b50a85780c16394411fe591a3b5f915",
    readCorporationRecord: "b129f830f61dd5788eb1012e0ba8aa4a6176295d",
    readAllianceRecord: "60ca5379ea30212b32fbe4ea2a8a82c91f8d0b6f",
    inferOwnerKind: "36f99d7ede22f0b80ac58ad8b82d23228cd5fb99",
    resolveOwnerAffiliation: "067bfadaf0927c95834b6e95a0fabad83c320579",
    normalizePool: "02df973a553322d74a59ef8bcc04a4d05ebe396e",
    getPool: "f69d70c99d67caf324ac8e9560f6afa505471644",
    getPools: "cee8f1bffe9bf9ec0bb2121bc82d7583adc9ad69",
    toInteger: "a0f7947430688ab5f04fe9959774fa2ecf783989",
  }),
  char: Object.freeze({
    readCharacters: "f152ea868598f44bfe69098c3bdb18db7fb6c9d7",
    getCharacterRecord: "6552b17eafb3004cc33300acf585ad90d98f10ac",
    readSharedCharacterRecord: "e3997b5ac0dc3d8521b77668eae15e09dfb4129a",
    normalizeCharacterRecord: "60e908e1a9a3ddd56dc62257cb535e4a8181e9c2",
    reconcileCharacterLocationFromActiveShip: "cf13c501ed6c1d0388cbe559ca7b0f86733550e2",
  }),
});

function lf(text) {
  return String(text || "").replace(/\r\n/g, "\n");
}

function fit(text) {
  const s = String(text);
  return s.length > DETAIL_MAX ? s.slice(0, DETAIL_MAX) : s;
}

function handlersBlock(proxyText) {
  const text = lf(proxyText);
  const start = text.indexOf(HANDLERS_START);
  const end = start < 0 ? -1 : text.indexOf(HANDLERS_END, start);
  return start < 0 || end < 0 ? null : text.slice(start, end);
}

function censusBountySources(src) {
  const s = src || {};
  const problems = [];
  const groups = [
    ["bountyProxyService.js", s.proxyText, PROXY_FUNCTIONS, FINGERPRINTS.proxy],
    ["playerBountyState.js", s.stateText, STATE_FUNCTIONS, FINGERPRINTS.state],
    ["characterState.js", s.charText, CHAR_FUNCTIONS, FINGERPRINTS.char],
  ];
  for (const [file, text, names, expected] of groups) {
    const got = fingerprintFunctions(text, names);
    const changed = names.filter((name) => got.get(name) !== expected[name]);
    if (changed.length > 0) problems.push(`${file} ${changed.join(",")}`);
  }
  const block = handlersBlock(s.proxyText);
  if (block === null || crypto.createHash("sha1").update(block).digest("hex") !== FINGERPRINTS.handlers) {
    problems.push("bountyProxyService.js handlers");
  }
  if (!lf(s.stateText).split("\n").includes(STATE_TABLE_LINE)) problems.push("playerBountyState.js TABLE_NAME");
  if (!lf(s.charText).split("\n").includes(CHAR_TABLE_LINE)) problems.push("characterState.js CHARACTERS_TABLE");
  return { ok: problems.length === 0, problems };
}

// The walk must match the vendor's collectRequestedIds: a client set() arrives as an objectex1 with its IDs in the header, which the vendor ignores.
function selectsId(raw, depth) {
  if (depth > ID_WALK_MAX_DEPTH || raw === null || raw === undefined) return false;
  const inside = (value) => selectsId(value, depth + 1);
  if (typeof raw === "number" || typeof raw === "bigint") return Number.isInteger(Number(raw));
  if (typeof raw === "string") return raw.trim() !== "" && Number.isInteger(Number(raw));
  if (Array.isArray(raw)) return raw.some(inside);
  if (raw instanceof Set) return Array.from(raw).some(inside);
  if (typeof raw !== "object") return false;
  if ((raw.type === "list" || raw.type === "set") && Array.isArray(raw.items)) return raw.items.some(inside);
  if ((raw.type === "objectex1" || raw.type === "objectex2") && Array.isArray(raw.list)) return raw.list.some(inside);
  if (raw.type === "object" && Object.prototype.hasOwnProperty.call(raw, "args")) return inside(raw.args);
  if (raw.type === "dict" && Array.isArray(raw.entries)) return raw.entries.some(([, value]) => inside(value));
  return SCALAR_TYPES.includes(raw.type) && Object.prototype.hasOwnProperty.call(raw, "value") && inside(raw.value);
}

function isEmptyIdList(raw) {
  return !selectsId(raw, 0);
}

function sessionKey(session) {
  const characterID = Number(session && (session.characterID || session.charid)) || 0;
  const corporationID = Number(session && (session.corporationID || session.corpid)) || 0;
  const allianceID = Number(session && (session.allianceID || session.allianceid)) || 0;
  return `${characterID}|${corporationID}|${allianceID}`;
}

function clonePlain(value) {
  if (Array.isArray(value)) return value.map(clonePlain);
  if (value !== null && typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const out = {};
    for (const key of Object.keys(value)) out[key] = clonePlain(value[key]);
    return out;
  }
  return value;
}

function isRecord(value) {
  return value !== null && typeof value === "object";
}

function ownerNumber(value) {
  return Number(value) || 0;
}

function buildProjection(root) {
  const keys = Object.keys(root || {});
  const owners = new Float64Array(keys.length * 2);
  const present = new Uint8Array(keys.length);
  for (let i = 0; i < keys.length; i += 1) {
    const record = root[keys[i]];
    if (!isRecord(record)) continue;
    present[i] = 1;
    owners[i * 2] = ownerNumber(record.corporationID);
    owners[i * 2 + 1] = ownerNumber(record.allianceID);
  }
  return { keys, owners, present };
}

function matchesProjection(projection, root) {
  const keys = Object.keys(root || {});
  if (keys.length !== projection.keys.length) return false;
  for (let i = 0; i < keys.length; i += 1) {
    if (keys[i] !== projection.keys[i]) return false;
    const record = root[keys[i]];
    if (!isRecord(record)) {
      if (projection.present[i] !== 0) return false;
    } else if (projection.present[i] !== 1 || ownerNumber(record.corporationID) !== projection.owners[i * 2] ||
      ownerNumber(record.allianceID) !== projection.owners[i * 2 + 1]) {
      return false;
    }
  }
  return true;
}

function isThenable(value) {
  return value !== null && (typeof value === "object" || typeof value === "function") && typeof value.then === "function";
}

function emptyWindow() {
  return { hits: 0, misses: 0, stale: 0, staleBy: TABLES.map(() => 0), kept: 0, passthrough: 0, evictions: 0, missMaxMs: 0,
    parityChecks: 0 };
}

function createBountyListCache(options) {
  const config = (options && options.config) || {};
  const log = (options && options.log) || (() => {});
  const now = (options && options.now) || (() => process.hrtime.bigint());
  const loadStore = (options && options.loadStore) || null;
  const maxEntries = Math.max(1, Math.floor(Number(config.bountyListCacheMaxEntries) || 1));
  const parityCheck = config.bountyListCacheParityCheck === true;
  const priv = {
    disabledReason: null,
    armed: false,
    storePath: null,
    store: null,
    entries: new Map(),
    characters: null,
    window: emptyWindow(),
  };

  function disable(reason, detail) {
    if (priv.disabledReason) return;
    priv.disabledReason = reason;
    priv.entries.clear();
    priv.characters = null;
    log(`WARN bountyListCache disabled: ${reason}${detail ? ` (${fit(detail)})` : ""}`);
  }

  function storeOf() {
    if (priv.store) return priv.store;
    const store = loadStore ? loadStore(priv.storePath) : require(priv.storePath);
    if (!store || typeof store.read !== "function" || typeof store.getTableWriteGeneration !== "function") {
      disable("seam", "gameStore.read or gameStore.getTableWriteGeneration missing");
      return null;
    }
    priv.store = store;
    return store;
  }

  function versionOf(store) {
    const roots = [];
    const gens = [];
    for (const table of TABLES) {
      let root = null;
      if (typeof store.tableExists !== "function" || store.tableExists(table)) {
        const r = store.read(table, "/");
        root = r && r.success === true && r.data && typeof r.data === "object" ? r.data : null;
      }
      roots.push(root);
      gens.push(store.getTableWriteGeneration(table));
    }
    return { roots, gens };
  }

  function sameFrom(first, entry, version) {
    for (let i = first; i < TABLES.length; i += 1) {
      if (entry.roots[i] !== version.roots[i] || entry.gens[i] !== version.gens[i]) return false;
    }
    return true;
  }

  function sameVersion(entry, version) {
    return sameFrom(0, entry, version);
  }

  // Equal projections share one object, so entries compare them by identity. Null means a table changed during the pass.
  function projectionOf(store, version) {
    const root = version.roots[CHARACTERS];
    const gen = version.gens[CHARACTERS];
    const last = priv.characters;
    if (last !== null && last.root === root && last.gen === gen) return last.projection;
    const projection = last !== null && matchesProjection(last.projection, root) ? last.projection : buildProjection(root);
    if (!sameVersion(versionOf(store), version)) return null;
    priv.characters = { root, gen, projection };
    return projection;
  }

  function adoptCharacters(entry, store, version) {
    if (entry.projection === null || !sameFrom(CHARACTERS + 1, entry, version)) return false;
    if (projectionOf(store, version) !== entry.projection) return false;
    entry.roots = version.roots;
    entry.gens = version.gens;
    priv.window.kept += 1;
    return true;
  }

  function noteStale(entry, store, version) {
    const w = priv.window;
    w.stale += 1;
    if (projectionOf(store, version) !== entry.projection || entry.projection === null) w.staleBy[CHARACTERS] += 1;
    for (let i = CHARACTERS + 1; i < TABLES.length; i += 1) {
      if (entry.roots[i] !== version.roots[i] || entry.gens[i] !== version.gens[i]) w.staleBy[i] += 1;
    }
  }

  function lookup(key, store, version) {
    const entry = priv.entries.get(key);
    if (entry === undefined) return null;
    if (!sameVersion(entry, version) && !adoptCharacters(entry, store, version)) {
      priv.entries.delete(key);
      noteStale(entry, store, version);
      return null;
    }
    priv.entries.delete(key);
    priv.entries.set(key, entry);
    return entry;
  }

  function remember(plan, list) {
    const { key, version, projection } = plan;
    priv.entries.delete(key);
    priv.entries.set(key, { roots: version.roots, gens: version.gens, projection, list: clonePlain(list) });
    while (priv.entries.size > maxEntries) {
      priv.entries.delete(priv.entries.keys().next().value);
      priv.window.evictions += 1;
    }
  }

  function listOf(name, result) {
    if (isThenable(result)) return null;
    if (name === LIST_HANDLER) return result !== null && typeof result === "object" ? result : null;
    return Array.isArray(result) && result.length === 2 && result[0] !== null && typeof result[0] === "object" ? result[0] : null;
  }

  function planOf(args, session) {
    if (priv.disabledReason || !priv.armed) return null;
    const raw = args && args.length > 0 ? args[0] : [];
    if (!isEmptyIdList(raw)) return null;
    const store = storeOf();
    if (store === null) return null;
    const plan = { key: sessionKey(session), version: versionOf(store), entry: null, projection: null };
    plan.entry = lookup(plan.key, store, plan.version);
    if (plan.entry === null) plan.projection = projectionOf(store, plan.version);
    return plan;
  }

  function sameJson(a, b) {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch (_error) {
      return false;
    }
  }

  function answerFromEntry(name, original, self, callArgs, entry) {
    if (name === LIST_HANDLER) return clonePlain(entry.list);
    const [args, ...rest] = callArgs;
    const tail = args ? Array.prototype.slice.call(args, 1) : [];
    const out = original.call(self, [KILL_RIGHTS_ONLY_IDS.slice(), ...tail], ...rest);
    if (listOf(name, out) === null) return null;
    out[0] = clonePlain(entry.list);
    return out;
  }

  function wrap(name, original) {
    if (typeof original !== "function") return original;
    if (original[MARKER]) return original;
    const wrapped = {
      [`hotPathPerfBountyList_${name}`]: function (args) {
        let plan;
        try {
          plan = planOf(args, arguments[1]);
        } catch (error) {
          disable("error", `${name}: ${error && error.message || error}`);
          plan = null;
        }
        if (plan === null) {
          priv.window.passthrough += 1;
          return original.apply(this, arguments);
        }
        if (plan.entry === null) {
          priv.window.misses += 1;
          const started = now();
          const result = original.apply(this, arguments);
          const ms = Number(now() - started) / 1e6;
          if (ms > priv.window.missMaxMs) priv.window.missMaxMs = ms;
          const list = listOf(name, result);
          if (list === null) disable("seam", `${name} result shape`);
          else remember(plan, list);
          return result;
        }
        priv.window.hits += 1;
        let out;
        try {
          out = answerFromEntry(name, original, this, arguments, plan.entry);
        } catch (error) {
          const vendor = original.apply(this, arguments);
          disable("error", `${name}: ${error && error.message || error}`);
          return vendor;
        }
        if (out === null) {
          disable("seam", `${name} result shape`);
          return original.apply(this, arguments);
        }
        if (parityCheck) {
          const vendor = original.apply(this, arguments);
          priv.window.parityChecks += 1;
          if (!sameJson(out, vendor)) {
            disable("parity", `${name} session=${plan.key}`);
            return vendor;
          }
        }
        return out;
      },
    }[`hotPathPerfBountyList_${name}`];
    Object.defineProperty(wrapped, MARKER, { value: original });
    return wrapped;
  }

  function patchService(serviceClass, storePath) {
    if (priv.disabledReason) return false;
    const proto = typeof serviceClass === "function" ? serviceClass.prototype : null;
    if (!proto || !HANDLERS.every((name) => typeof proto[name] === "function")) {
      disable("seam", `${HANDLERS.join(", ")} not on the service prototype`);
      return false;
    }
    priv.storePath = storePath;
    for (const name of HANDLERS) proto[name] = wrap(name, proto[name]);
    priv.armed = true;
    return true;
  }

  function stateText() {
    if (priv.disabledReason) return `disabled:${priv.disabledReason}`;
    return priv.armed ? "on" : "waiting";
  }

  function status() {
    return { enabled: priv.disabledReason === null, armed: priv.armed, disabledReason: priv.disabledReason, state: stateText(),
      entries: priv.entries.size };
  }

  function drainStatsLines() {
    const w = priv.window;
    const line = `stats bountyListCache state=${stateText()} hits=${w.hits} misses=${w.misses} stale=${w.stale} ` +
      `staleBy=${TABLES.map((table, i) => `${table}:${w.staleBy[i]}`).join(",")} kept=${w.kept} ` +
      `passthrough=${w.passthrough} entries=${priv.entries.size} evictions=${w.evictions} missMaxMs=${w.missMaxMs.toFixed(1)} ` +
      `parityChecks=${w.parityChecks}`;
    priv.window = emptyWindow();
    return [line];
  }

  return { patchService, wrap, disable, status, stateText, drainStatsLines, snapshot: () => ({ ...priv.window, staleBy: priv.window.staleBy.slice() }) };
}

module.exports = {
  createBountyListCache, censusBountySources, handlersBlock, isEmptyIdList, sessionKey, clonePlain,
  FINGERPRINTS, TABLES, HANDLERS, PROXY_FUNCTIONS, STATE_FUNCTIONS, CHAR_FUNCTIONS, MARKER,
};
