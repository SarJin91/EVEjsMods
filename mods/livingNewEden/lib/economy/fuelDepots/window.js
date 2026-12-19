"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createRateLimiter, WINDOW_MS } = require("../../frontChat/rateLimit");
const { clientTextsFor } = require("../../i18n/index");
const { buildView, VIEW_VERSION, MAX_TEXT } = require("./view");

const SERVICE_NAME = "lneFuelSvc";
const PART_NAME = "fuel";
const PART_NAMES = Object.freeze({ code: "<lne-fuel>", stub: "<lne-fuel-stub>", tag: "LNE_FUEL_UI" });
const LOG_TAG = "LNE_FUEL_UI";
const NOTIFY_CHANGED = "OnLneFuelChanged";
const CLIENT_TEXT_PREFIX = "client.fuel.";
const CLIENT_SOURCE = path.join(__dirname, "..", "..", "..", "client", "fuel.py");
const HOOK_OK = Object.freeze(["HOOKED", "WRAPPED"]);
const UNAVAILABLE = "UNAVAILABLE";
const NOT_IN_SPACE = "NOT_IN_SPACE";
const MAX_CODE_CHARS = 32;
const MAX_REPORT_ITEMS = 64;
const MAX_REPORT_ITEM_CHARS = 96;
const STATE = Object.freeze({ OFF: "off", ON: "on", STOPPED: "stopped" });
const ROLE = Object.freeze({ BUYER: "buyer", OWNER: "owner" });
const PASS_INT_FIELDS = Object.freeze(["retryMs", "distanceM", "rangeM", "unitPriceIsk", "min", "max", "depotId",
  "limit", "typeId"]);
const COUNTER_NAMES = Object.freeze(["views", "quotes", "confirms", "rateLimited", "pushes", "pushNoSession",
  "badArgs", "unavailable", "nearby", "reports", "errors"]);
const METHODS = Object.freeze(["GetView", "Quote", "Confirm", "OpenSale", "SetPrice", "CloseSale", "GetNearby",
  "GetTexts", "Report"]);

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const BAD = Symbol("bad");

function messageOf(err) {
  return String((err && err.message) || err).slice(0, MAX_TEXT);
}

function asciiOf(value, max) {
  const t = String(value ?? "").replace(/\s/g, "_").replace(/[^\x20-\x7e]/g, "?");
  return t.length > max ? t.slice(0, max) : t;
}

function intArg(args, i, required) {
  const v = args[i];
  if (v === undefined || v === null) return required ? BAD : 0;
  return Number.isSafeInteger(v) && v >= 0 ? v : BAD;
}

function refusal(reason, extra) {
  const out = { ok: false, v: VIEW_VERSION, reason: String(reason).slice(0, MAX_TEXT) };
  const src = extra || {};
  for (const key of PASS_INT_FIELDS) if (Number.isSafeInteger(src[key])) out[key] = src[key];
  if (typeof src.detail === "string" && src.detail !== "") out.detail = src.detail.slice(0, MAX_TEXT);
  return out;
}

function answerOf(r) {
  return refusal((r && r.reason) || "NO_RESULT", r);
}

function limiterOf(cooldownMs, maxTracked) {
  const perMinute = Math.max(1, maxTracked) * Math.max(1, Math.ceil(WINDOW_MS / Math.max(1, cooldownMs)));
  return createRateLimiter({ cooldownMs, maxPerMinute: perMinute, maxTracked });
}

function createFuelWindow(deps) {
  const { adapter, service, config } = deps || {};
  const C = (config && config.fuelDepots) || {};
  const W = C.window || {};
  const enabled = W.enabled === true;
  const clock = deps && deps.clock && typeof deps.clock.now === "function" ? deps.clock : { now: () => Date.now() };
  const counters = Object.fromEntries(COUNTER_NAMES.map((name) => [name, 0]));
  let viewLimiter = limiterOf(W.minCallIntervalMs, W.maxTrackedCharacters);
  let nearbyLimiter = limiterOf(W.minCallIntervalMs, W.maxTrackedCharacters);
  let reportLimiter = limiterOf(W.minCallIntervalMs, W.maxTrackedCharacters);
  let state = STATE.OFF;
  let hook = { status: "ABSENT" };
  let registered = null;
  let svcStatus = "off";
  let part = null;
  let payloadBytes = 0;
  let subscription = null;

  function log(line) {
    try {
      if (deps && typeof deps.log === "function") deps.log(line);
    } catch (_err) {
    }
  }

  function bump(name, n = 1) {
    if (COUNTER_NAMES.includes(name) && n > 0) counters[name] += n;
  }

  function call(name, ...args) {
    if (!service || typeof service[name] !== "function") return { ok: false, reason: UNAVAILABLE };
    const r = service[name](...args);
    return r && typeof r === "object" ? r : { ok: false, reason: "NO_RESULT" };
  }

  function i18nOf() {
    const i = deps && deps.i18n;
    return typeof i === "function" ? i() : i || null;
  }

  function neighborsOf() {
    const g0 = deps && deps.graph;
    const g = typeof g0 === "function" ? g0() : g0;
    if (g && typeof g.getNeighbors === "function") return (id) => g.getNeighbors(id) || [];
    if (g && typeof g.getGraph === "function") {
      const r = g.getGraph();
      const graph = r && r.ok ? r.graph : null;
      if (graph && typeof graph.getNeighbors === "function") return (id) => graph.getNeighbors(id) || [];
    }
    return null;
  }

  function typeNames(ids) {
    const names = new Map();
    const wanted = [...new Set(ids.filter(isId))];
    if (wanted.length === 0 || !adapter || typeof adapter.readItemTypeFacts !== "function") return names;
    try {
      const r = adapter.readItemTypeFacts(wanted);
      if (!r || r.ok !== true || !(r.facts instanceof Map)) return names;
      for (const id of wanted) {
        const fact = r.facts.get(id);
        if (fact && typeof fact.name === "string") names.set(id, fact.name);
      }
    } catch (_err) {
    }
    return names;
  }

  function limited(limiter, characterId) {
    const taken = limiter.take(characterId, clock.now());
    if (taken.ok) return null;
    bump("rateLimited");
    return refusal("RATE_LIMIT", { retryMs: Number.isSafeInteger(taken.waitMs) ? taken.waitMs : 0 });
  }

  function entry(name, fn) {
    return (req) => {
      try {
        if (!enabled) return refusal("DISABLED");
        if (state === STATE.STOPPED) return refusal(UNAVAILABLE);
        const characterId = req && req.characterId;
        if (!isId(characterId)) return refusal("NO_CHARACTER");
        if (req.badArgs === true) {
          bump("badArgs");
          return refusal("BAD_ARGS");
        }
        return fn(characterId, Array.isArray(req.args) ? req.args : [], req);
      } catch (err) {
        bump("errors");
        log(`fuelDepots: window ${name} failed - ${messageOf(err)}`);
        return refusal(UNAVAILABLE);
      }
    };
  }

  function badArgs() {
    bump("badArgs");
    return refusal("BAD_ARGS");
  }

  function getView(characterId, args, req) {
    const focusItemId = intArg(args, 0, false);
    if (focusItemId === BAD) return badArgs();
    const wait = limited(viewLimiter, characterId);
    if (wait) return wait;
    let sv = call("viewForCharacter", characterId);
    const docked = sv.ok !== true && sv.reason === NOT_IN_SPACE && isId(req && req.systemId);
    if (docked) {
      sv = { ok: true, systemId: req.systemId, rangeM: C.accessRangeMeters, ship: null, depots: [], price: {} };
    }
    if (sv.ok !== true) return answerOf(sv);
    const ov = call("ownerView", characterId, { recentLimit: W.recentSales, stations: { maxItems: W.mineScanLimit,
      limit: W.mineLimit, jumpsOf: (systemIds) => jumpsFrom(sv.systemId, systemIds) } });
    const focus = focusItemId > 0 && !docked
      ? { itemId: focusItemId, result: call("describeItem", characterId, focusItemId) } : null;
    const ids = [];
    for (const d of sv.depots || []) ids.push(d.typeId, d.isotopeTypeId);
    if (ov.ok === true) for (const d of ov.depots || []) ids.push(d.isotopeTypeId);
    if (focus && focus.result.ok === true) ids.push(focus.result.isotopeTypeId);
    bump("views");
    return buildView(sv, ov, focus, { names: typeNames(ids) }, { listLimit: C.listLimit,
      recentSales: W.recentSales, mineLimit: W.mineLimit, docked });
  }

  function jumpsFrom(origin, systemIds) {
    const jumpsOf = new Map();
    if (!isId(origin)) return jumpsOf;
    jumpsOf.set(origin, 0);
    const wanted = new Set(systemIds.filter((id) => isId(id) && id !== origin));
    const neighbors = wanted.size > 0 ? neighborsOf() : null;
    let frontier = [origin];
    for (let jumps = 1; neighbors && wanted.size > 0 && frontier.length > 0; jumps += 1) {
      const next = [];
      for (const systemId of frontier) {
        for (const n of neighbors(systemId)) {
          if (!isId(n) || jumpsOf.has(n)) continue;
          jumpsOf.set(n, jumps);
          wanted.delete(n);
          next.push(n);
        }
      }
      frontier = next;
    }
    return jumpsOf;
  }

  function quote(characterId, args) {
    const depotId = intArg(args, 0, true);
    const units = intArg(args, 1, false);
    if (depotId === BAD || units === BAD) return badArgs();
    const r = call("quote", { characterId, depotId, units });
    if (r.ok !== true) return answerOf(r);
    bump("quotes");
    return { ok: true, v: VIEW_VERSION, code: r.code, depotId: r.depotId, units: r.units,
      unitPriceIsk: r.unitPriceIsk, totalIsk: r.totalIsk, expiresInMs: Math.max(0, r.expiresAt - clock.now()) };
  }

  function confirm(characterId, args) {
    const code = args[0];
    if (typeof code !== "string" || code === "" || code.length > MAX_CODE_CHARS) return badArgs();
    const r = call("confirm", { characterId, code });
    if (r.ok !== true) return answerOf(r);
    bump("confirms");
    return { ok: true, v: VIEW_VERSION, saleId: r.saleId, state: r.state, duplicate: r.duplicate === true,
      units: r.units, totalIsk: r.totalIsk };
  }

  function openSale(characterId, args) {
    const itemId = intArg(args, 0, true);
    const unitPriceIsk = intArg(args, 1, true);
    if (itemId === BAD || unitPriceIsk === BAD) return badArgs();
    const r = call("openDepot", { characterId, itemId, unitPriceIsk });
    if (r.ok !== true) return answerOf(r);
    return { ok: true, v: VIEW_VERSION, depotId: r.depotId, duplicate: r.duplicate === true };
  }

  function setPrice(characterId, args) {
    const depotId = intArg(args, 0, true);
    const unitPriceIsk = intArg(args, 1, true);
    if (depotId === BAD || unitPriceIsk === BAD) return badArgs();
    const r = call("setPrice", { characterId, depotId, unitPriceIsk });
    if (r.ok !== true) return answerOf(r);
    return { ok: true, v: VIEW_VERSION, depotId: r.depotId, unitPriceIsk: r.unitPriceIsk };
  }

  function closeSale(characterId, args) {
    const depotId = intArg(args, 0, true);
    if (depotId === BAD) return badArgs();
    const r = call("closeDepot", { characterId, depotId });
    if (r.ok !== true) return answerOf(r);
    return { ok: true, v: VIEW_VERSION, depotId: r.depotId, state: r.state };
  }

  function getNearby(characterId, args, req) {
    const wait = limited(nearbyLimiter, characterId);
    if (wait) return wait;
    let origin = req && isId(req.systemId) ? req.systemId : null;
    if (origin === null) {
      const p = call("pilotSystemOf", characterId);
      if (p.ok !== true) return answerOf(p);
      origin = p.systemId;
    }
    const neighbors = neighborsOf();
    if (!neighbors) return refusal(UNAVAILABLE, { detail: "graph" });
    const maxJumps = Number.isSafeInteger(C.whereMaxJumps) ? C.whereMaxJumps : 0;
    const listLimit = Number.isSafeInteger(C.listLimit) ? C.listLimit : 0;
    const jumpsOf = new Map([[origin, 0]]);
    let frontier = [origin];
    for (let jumps = 0; jumps < maxJumps && frontier.length > 0; jumps += 1) {
      const next = [];
      for (const systemId of frontier) {
        for (const n of neighbors(systemId)) {
          if (isId(n) && !jumpsOf.has(n)) {
            jumpsOf.set(n, jumps + 1);
            next.push(n);
          }
        }
      }
      frontier = next;
    }
    const r = call("listOpenNear", [...jumpsOf.keys()], { limit: listLimit });
    if (r.ok !== true) return answerOf(r);
    const systems = [];
    for (const s of r.systems || []) {
      const depots = (s.depots || []).filter((d) => d.stockUnits > 0);
      if (depots.length === 0 || !jumpsOf.has(s.systemId)) continue;
      systems.push({ systemId: s.systemId, jumps: jumpsOf.get(s.systemId), depots: depots.length,
        minPriceIsk: Math.min(...depots.map((d) => d.unitPriceIsk)),
        stockUnits: depots.reduce((n, d) => n + d.stockUnits, 0) });
    }
    systems.sort((a, b) => a.jumps - b.jumps || a.minPriceIsk - b.minPriceIsk || a.systemId - b.systemId);
    bump("nearby");
    return { ok: true, v: VIEW_VERSION, systems, truncated: r.truncated ? 1 : 0 };
  }

  function getTexts(characterId) {
    return clientTextsFor(i18nOf(), characterId, CLIENT_TEXT_PREFIX);
  }

  function report(characterId, args) {
    const proto = Number.isSafeInteger(args[0]) ? args[0] : 0;
    const build = Number.isSafeInteger(args[1]) ? args[1] : 0;
    const items = (Array.isArray(args[2]) ? args[2] : []).slice(0, MAX_REPORT_ITEMS)
      .map((item) => asciiOf(item, MAX_REPORT_ITEM_CHARS)).filter((t) => t !== "");
    const wait = limited(reportLimiter, characterId);
    if (wait) return wait;
    bump("reports");
    log(`${LOG_TAG}:PROBE ${characterId} proto=${proto} build=${build} ${items.join(" ")}`.trimEnd());
    return { ok: true };
  }

  const handlers = { GetView: entry("GetView", getView), Quote: entry("Quote", quote),
    Confirm: entry("Confirm", confirm), OpenSale: entry("OpenSale", openSale), SetPrice: entry("SetPrice", setPrice),
    CloseSale: entry("CloseSale", closeSale), GetNearby: entry("GetNearby", getNearby),
    GetTexts: entry("GetTexts", getTexts), Report: entry("Report", report) };

  function onSettled(e) {
    if (state === STATE.STOPPED || !e) return;
    const base = { v: VIEW_VERSION, saleId: e.saleId, depotId: e.depotId, state: e.state };
    if (Number.isSafeInteger(e.units) && e.units >= 0) base.units = e.units;
    const recipients = [[e.buyerCharacterId, ROLE.BUYER]];
    if (e.ownerCharacterId !== e.buyerCharacterId) recipients.push([e.ownerCharacterId, ROLE.OWNER]);
    for (const [characterId, role] of recipients) {
      if (!isId(characterId)) continue;
      let sent;
      try {
        sent = adapter.sendFuelNotification(characterId, NOTIFY_CHANGED, { ...base, role });
      } catch (err) {
        sent = { ok: false, reason: "SEND_FAILED", detail: messageOf(err) };
      }
      if (sent && sent.ok === true) bump("pushes");
      else if (sent && sent.reason === "NO_SESSION") bump("pushNoSession");
      else bump("errors");
    }
  }

  function unavailable(why) {
    bump("unavailable");
    log(`${LOG_TAG}:UNAVAILABLE:${why}`);
    return why;
  }

  function publish() {
    let source;
    try {
      source = deps && typeof deps.readSource === "function" ? deps.readSource() : fs.readFileSync(CLIENT_SOURCE, "utf8");
    } catch (err) {
      return unavailable(`CLIENT_SOURCE:${messageOf(err)}`);
    }
    let published;
    try {
      published = adapter.publishClientPart(PART_NAME, { source: String(source),
        maxOwnBytes: W.maxClientPayloadBytes, names: PART_NAMES,
        log: { debug: (line) => log(line), warn: (line) => log(line) } });
    } catch (err) {
      published = { ok: false, reason: "CLIENT_SOURCE", detail: messageOf(err) };
    }
    if (published && published.ok === true) {
      part = published.delivery;
      payloadBytes = Number.isSafeInteger(published.bytes) ? published.bytes : 0;
      return null;
    }
    return unavailable(`${(published && published.reason) || "CLIENT_SOURCE"}`
      + `${published && published.detail ? `:${published.detail}` : ""}`);
  }

  function register() {
    try {
      const r = adapter.registerFuelClientService(deps.world || null, { name: SERVICE_NAME, handlers,
        log: (line) => log(`fuelDepots: ${line}`), detachedReason: "FUEL_WINDOW_UNAVAILABLE" });
      if (r && r.ok === true) {
        registered = r;
        svcStatus = "ok";
        return null;
      }
      svcStatus = String((r && r.reason) || "NO_RESULT");
    } catch (err) {
      svcStatus = `REGISTER_FAILED:${messageOf(err)}`;
    }
    return unavailable(`svc:${svcStatus}`);
  }

  function start() {
    if (state !== STATE.OFF) return { ok: true, state };
    if (!adapter || typeof adapter.registerFuelClientService !== "function"
      || typeof adapter.publishClientPart !== "function" || typeof adapter.sendFuelNotification !== "function") {
      state = "refused:adapter";
      return { ok: false, reason: "adapter_unavailable" };
    }
    const svcWhy = register();
    if (!enabled) {
      log(`fuelDepots: window off svc:${svcStatus}`);
      return { ok: true, state };
    }
    try {
      hook = typeof adapter.boardHookState === "function" ? adapter.boardHookState() : { status: "ABSENT" };
    } catch (_err) {
      hook = { status: "ABSENT" };
    }
    const partWhy = HOOK_OK.includes(hook.status) ? publish() : unavailable(`hook:${hook.status}`);
    if (part && registered) {
      try {
        part.setReady(true);
      } catch (_err) {
      }
    }
    const sub = call("onSaleSettled", onSettled);
    subscription = sub.ok === true && typeof sub.unsubscribe === "function" ? sub : null;
    const why = partWhy || svcWhy;
    state = why === null ? STATE.ON : `refused:${why}`;
    log(`fuelDepots: window=${state} hook:${hook.status} svc:${svcStatus} payload=${payloadBytes}`);
    return { ok: true, state };
  }

  function stop() {
    if (state === STATE.STOPPED) return;
    state = STATE.STOPPED;
    if (subscription) {
      try {
        subscription.unsubscribe();
      } catch (_err) {
      }
      subscription = null;
    }
    if (part) {
      try {
        part.setReady(false);
        adapter.withdrawClientPart(PART_NAME, part);
      } catch (err) {
        log(`fuelDepots: window part withdraw failed - ${messageOf(err)}`);
      }
      part = null;
    }
    try {
      if (registered) registered.unregister();
    } catch (err) {
      log(`fuelDepots: window service detach failed - ${messageOf(err)}`);
    }
    viewLimiter = limiterOf(W.minCallIntervalMs, W.maxTrackedCharacters);
    nearbyLimiter = limiterOf(W.minCallIntervalMs, W.maxTrackedCharacters);
    reportLimiter = limiterOf(W.minCallIntervalMs, W.maxTrackedCharacters);
  }

  function getStatus() {
    let delivery = null;
    try {
      delivery = part ? part.stats() : null;
    } catch (_err) {
      delivery = null;
    }
    return Object.freeze({ state, enabled, hook: hook.status, svc: svcStatus, payloadBytes, delivery,
      counters: Object.freeze({ ...counters }) });
  }

  return Object.freeze({ start, stop, getStatus, handlers });
}

module.exports = { SERVICE_NAME, PART_NAME, PART_NAMES, NOTIFY_CHANGED, CLIENT_SOURCE, COUNTER_NAMES, METHODS,
  createFuelWindow };
