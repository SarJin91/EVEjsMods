"use strict";

const { createAbortSentinel } = require("../../persistence/store");
const { createRateLimiter, WINDOW_MS } = require("../../frontChat/rateLimit");
const { STATE: EVENT_STATE } = require("../../scheduler/schema");
const { createSaleMachine } = require("./saleMachine");
const { createRng, deriveSeed } = require("../../util/rng");
const S = require("./schema");

const ABORT = createAbortSentinel("fuelDepots.ABORT");
const RECEIPT_PREFIX = "lne-fdep:";
const ANCHOR_MOBILE_DEPOT = "mobile_depot";
const BUYER_PLAYER = "player";
const BUYER_FACTION = "faction";
const OWNER_CLOSED = "OWNER_CLOSED";
const CHARGE_APPLIED = "CHARGE_APPLIED";
const DELIVERY_UNKNOWN = "DELIVERY_UNKNOWN";
const DEPOT_GONE = "DEPOT_GONE";
const CLOSE_GONE = "GONE";
const RESERVATION_EXPIRED = "RESERVATION_EXPIRED";
const BENIGN_DEPOT_RACES = Object.freeze(["VERSION_CONFLICT", "DEPOT_CLOSED", "TRANSITION_INVALID"]);
const MAX_DETAIL = 120;
const SWEEP_EVENT_ROWS = 2;
const ROWS_PER_RESUMED_SALE = 3;
const ROWS_PER_PRUNED_SALE = 3;
const GONE_REASONS = Object.freeze(["NOT_FOUND", "NOT_MOBILE_DEPOT"]);
const PERMANENT_ROOM_REASONS = Object.freeze(["NOT_FOUND", "INVALID_INPUT"]);
const LIMIT_REASONS = Object.freeze(["DEPOT_LIMIT", "WORLD_LIMIT"]);
const DESCRIPTIONS = Object.freeze({
  charge: "Fuel depot purchase",
  payout: "Fuel depot sale",
  refund: "Fuel depot refund",
});
const FINAL_STATES = Object.freeze([S.DONE, S.CANCELLED]);
const STEP_STATES = Object.freeze([S.RESERVED, S.CHARGED, S.DELIVERED, S.REFUNDING]);
const LIVE_EVENT_STATES = Object.freeze([EVENT_STATE.QUEUED, EVENT_STATE.RETRY, EVENT_STATE.CLAIMED]);
const EVENT_UNKNOWN = "unknown";
const EVENT_MISSING = "missing";
const EVENT_LIVE = "live";
const EVENT_DEAD = "dead";

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL);
const refuse = (reason, extra) => ({ ok: false, reason, ...(extra || {}) });
const moveKey = (saleId, stackItemId, flagId) => `${RECEIPT_PREFIX}${saleId}:move:${stackItemId}:${flagId}`;
const consumeKey = (saleId, stackItemId) => `${RECEIPT_PREFIX}${saleId}:consume:${stackItemId}`;
const walletKey = (saleId, step) => `${RECEIPT_PREFIX}${saleId}:${step}`;
const isNpcSale = (sale) => sale.buyerKind !== BUYER_PLAYER;
const payerOfSale = (sale) => ({ kind: sale.buyerKind, id: sale.buyerId });
const lineKey = (sale, line) => (isNpcSale(sale) ? consumeKey(sale.saleId, line.stackItemId)
  : moveKey(sale.saleId, line.stackItemId, line.flagId === undefined ? S.FLAG_FUEL_BAY : line.flagId));
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const SALE_ID_PATTERN = /^[A-Za-z0-9:_-]+$/;
const STOP_STREAM = "fuel-stop";
const TREASURY_OFF = "TREASURY_OFF";
const TREASURY_PREFIX = "TREASURY_";
const PAYER_OFF = "PAYER_OFF";
const PAYER_NONE = "none";
const FLOW_FUEL = "fuel";
const PERMANENT_PAYER_REASONS = Object.freeze(["NO_FUNDS", "PAYER_GONE", "PAYER_UNSUPPORTED", "PAYER_UNKNOWN"]);
const PERMILLE = 1000;
const DAY_MS = 86400000;
const CAP_COUNTERS = Object.freeze({
  price: "fuelDepots.npcBuys.capHit.price",
  owner: "fuelDepots.npcBuys.capHit.owner",
  galaxy: "fuelDepots.npcBuys.capHit.galaxy",
});
const NO_CAP = Object.freeze({ ok: true, iskLeft: Number.MAX_SAFE_INTEGER, cap: null });
const clampInt = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(v)));
const settledUnits = (sale) => (sale.deliveredUnits === null ? sale.units : Math.min(sale.units, sale.deliveredUnits));
const settledIsk = (sale) => (sale.state === S.CANCELLED ? 0 : settledUnits(sale) * sale.unitPriceIsk);

function createFuelDepotsService(deps) {
  const { store, repo, scheduler, seam, survival, settings: C, clock, quotes } = deps;
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const unitVolumeOf = typeof deps.unitVolumeOf === "function" ? deps.unitVolumeOf : () => null;
  const payers = deps.payers && typeof deps.payers.debitInTx === "function" ? deps.payers : null;
  const maxSpendPermille = Number.isSafeInteger(deps.maxSpendPermille) ? deps.maxSpendPermille : 0;
  const getFuel = typeof deps.getFuel === "function" ? deps.getFuel : () => null;
  const readStanding = typeof deps.readStanding === "function" ? deps.readStanding : null;
  const worldSeed = Number.isSafeInteger(deps.worldSeed) ? deps.worldSeed : null;
  const machine = createSaleMachine({ maxSaleAttempts: C.maxSaleAttempts, retryBackoffMs: C.retryBackoffMs });
  const inFlight = new Map();
  const listeners = new Set();
  const telemetry = deps.telemetry && typeof deps.telemetry.count === "function" ? deps.telemetry : null;
  const counters = { quotes: 0, quotesLimited: 0, confirmed: 0, done: 0, cancelled: 0, stepFailures: 0, stuck: 0,
    held: 0, resumed: 0, revived: 0, expired: 0, resumeRefused: 0, listenerErrors: 0, depotsClosed: 0,
    depotsPaused: 0, depotsReopened: 0, salesPruned: 0, receiptsRetired: 0,
    saleJournalPruned: 0, saleEventsPruned: 0, tanksPruned: 0, npcCapHits: 0 };
  const quoteTracked = Math.max(1, (C.window && C.window.maxTrackedCharacters) || 1);
  const quoteLimiter = createRateLimiter({ cooldownMs: C.quoteMinIntervalMs, maxTracked: quoteTracked,
    maxPerMinute: quoteTracked * Math.max(1, Math.ceil(WINDOW_MS / Math.max(1, C.quoteMinIntervalMs))) });
  let lastError = null;
  let stopped = false;
  let sweepCursor = "";
  let depotCursor = 0;
  let tankCursor = "";

  function call(fn, fallback) {
    try {
      return fn();
    } catch (_err) {
      return fallback;
    }
  }

  function count(name, n) {
    if (telemetry === null || !(n > 0)) return;
    try {
      telemetry.count(name, n);
    } catch (_err) {
    }
  }

  const txRows = store.limits && Number.isSafeInteger(store.limits.maxRowsPerTransaction)
    && store.limits.maxRowsPerTransaction > 0 ? store.limits.maxRowsPerTransaction : C.sweepPageSize;
  const resumePageSize = Math.max(1, Math.min(C.sweepPageSize,
    Math.floor((txRows - SWEEP_EVENT_ROWS) / ROWS_PER_RESUMED_SALE)));
  const prunePageSize = Math.max(1, Math.min(C.sweepPageSize, Math.floor(txRows / ROWS_PER_PRUNED_SALE)));
  const now = () => clock.now();
  const fuelOn = () => call(() => survival.fuelOn() === true, false);
  const fuelTypeIds = () => call(() => [...survival.fuelTypeIds()], []);

  function gate() {
    if (stopped) return refuse("FUEL_DEPOTS_STOPPED");
    if (!fuelOn()) return refuse("FUEL_OFF");
    return null;
  }

  function seamCall(name, ...args) {
    try {
      const r = seam[name](...args);
      return r && typeof r === "object" ? r : refuse("SEAM_NO_RESULT", { detail: name });
    } catch (err) {
      return refuse("SEAM_ERROR", { detail: messageOf(err), permanent: false });
    }
  }

  function read(label, fn) {
    const r = store.transaction(label, fn);
    if (!r || r.ok !== true) return refuse(String((r && r.reason) || "TX_FAILED"));
    return r.value && typeof r.value === "object" ? r.value : refuse("TX_NO_RESULT");
  }

  function write(label, fn) {
    let refusal = null;
    const r = store.transaction(label, (db) => {
      const v = fn(db);
      if (!v || v.ok !== true) {
        refusal = v || refuse("NO_RESULT");
        throw ABORT;
      }
      return v;
    });
    if (refusal) return refusal;
    if (!r || r.ok !== true) return refuse(String((r && r.reason) || "TX_FAILED"));
    return r.value;
  }

  function priceRefusal(price) {
    if (!isId(price) || price < C.minUnitPriceIsk || price > C.maxUnitPriceIsk) {
      return refuse("PRICE_OUT_OF_RANGE", { min: C.minUnitPriceIsk, max: C.maxUnitPriceIsk });
    }
    return null;
  }

  function stockOf(anchorId, reservedUnits, typeIds) {
    const ids = typeIds || fuelTypeIds();
    if (ids.length === 0) return refuse("FUEL_OFF");
    const lines = seamCall("readDepotLines", anchorId, { typeIds: ids, maxLines: C.maxDepotLines });
    if (!lines.ok) return lines;
    const byType = new Map();
    for (const line of lines.lines) {
      const t = byType.get(line.typeId) || { typeId: line.typeId, units: 0, biggest: 0, lines: [] };
      t.units += line.units;
      t.biggest = Math.max(t.biggest, line.units);
      t.lines.push(line);
      byType.set(line.typeId, t);
    }
    let best = null;
    for (const t of byType.values()) {
      if (!best || t.biggest > best.biggest || (t.biggest === best.biggest && t.typeId < best.typeId)) best = t;
    }
    if (!best) return { ok: true, typeId: null, units: 0, available: 0, lines: [] };
    return { ok: true, typeId: best.typeId, units: best.units, lines: best.lines,
      available: Math.max(0, best.units - reservedUnits) };
  }

  function rangeOf(characterId, anchorId) {
    const r = seamCall("measureRange", characterId, anchorId);
    if (!r.ok) return r;
    if (r.distanceMeters > C.accessRangeMeters) {
      return refuse("OUT_OF_RANGE", { distanceM: Math.round(r.distanceMeters), rangeM: C.accessRangeMeters });
    }
    return r;
  }

  function depotItem(itemId) {
    const r = seamCall("readDepot", itemId);
    if (!r.ok) return GONE_REASONS.includes(r.reason) ? refuse(DEPOT_GONE, { detail: r.reason }) : r;
    if (!r.depot.inSpace) return refuse(DEPOT_GONE, { detail: "NOT_IN_SPACE" });
    return r;
  }

  function usableDepot(anchorId, systemId) {
    const r = depotItem(anchorId);
    if (!r.ok) return r;
    if (r.depot.systemId !== systemId) return refuse(DEPOT_GONE, { detail: "OTHER_SYSTEM" });
    if (!r.depot.active || r.depot.reinforced) return refuse("NOT_ACTIVE");
    return r;
  }

  function setDepotState(depot, to, reason, at) {
    const r = write("fuelDepots.depotState", (db) => repo.setStateInTx(db, { depotId: depot.depotId,
      expectedVersion: depot.version, to, reason, at }));
    if (!r.ok) {
      if (!BENIGN_DEPOT_RACES.includes(r.reason)) {
        lastError = String(r.reason);
        log(`fuelDepots: depot ${depot.depotId} ${depot.state}->${to} refused ${r.reason}`);
      }
      return r;
    }
    if (r.duplicate) return r;
    if (to === S.CLOSED) {
      counters.depotsClosed += 1;
      count("fuelDepots.sweep.closed", 1);
    } else if (to === S.PAUSED) {
      counters.depotsPaused += 1;
    } else {
      counters.depotsReopened += 1;
    }
    log(`fuelDepots: depot ${depot.depotId} ${depot.state}->${to}${reason ? ` ${reason}` : ""}`);
    return r;
  }

  function usableSaleDepot(depot) {
    const usable = usableDepot(depot.anchorId, depot.systemId);
    if (!usable.ok && usable.reason === DEPOT_GONE) setDepotState(depot, S.CLOSED, CLOSE_GONE, now());
    return usable;
  }

  const goneDepot = (depot) => depot.state === S.CLOSED && depot.closeReason === CLOSE_GONE;

  function openDepot(spec) {
    try {
      const g = gate();
      if (g) return g;
      const s = spec || {};
      if (!isId(s.characterId) || !isId(s.itemId)) return refuse("INVALID_INPUT");
      const bad = priceRefusal(s.unitPriceIsk);
      if (bad) return bad;
      const d = depotItem(s.itemId);
      if (!d.ok) return d;
      if (d.depot.ownerId !== s.characterId) return refuse("NOT_OWNER");
      if (!d.depot.active || d.depot.reinforced) return refuse("NOT_ACTIVE");
      const range = rangeOf(s.characterId, s.itemId);
      if (!range.ok) return range;
      const at = isTime(s.at) ? s.at : now();
      const r = write("fuelDepots.open", (db) => repo.openDepotInTx(db, { kind: S.KIND_PLAYER,
        anchorKind: ANCHOR_MOBILE_DEPOT, anchorId: s.itemId, systemId: d.depot.systemId,
        ownerCharacterId: s.characterId, unitPriceIsk: s.unitPriceIsk, at }, S.openKey(ANCHOR_MOBILE_DEPOT, s.itemId, at)));
      if (!r.ok) {
        if (r.reason === "DEPOT_EXISTS") return refuse("ALREADY_OPEN", { depotId: r.depotId });
        if (LIMIT_REASONS.includes(r.reason)) return refuse("LIMIT", { detail: r.reason, limit: r.limit });
        return r;
      }
      if (!r.depot) return refuse("DEPOT_LOST");
      if (!r.duplicate) {
        log(`fuelDepots: depot ${r.depot.depotId} OPEN owner=${s.characterId} system=${d.depot.systemId} `
          + `price=${s.unitPriceIsk}`);
      }
      return { ok: true, duplicate: r.duplicate === true, depotId: r.depot.depotId };
    } catch (err) {
      return refuse("FUEL_DEPOTS_FAILED", { detail: messageOf(err) });
    }
  }

  function ownedDepot(characterId, depotId) {
    const r = read("fuelDepots.owned", (db) => repo.getDepotInTx(db, depotId));
    if (!r.ok) return r;
    if (!r.depot) return refuse("DEPOT_NOT_FOUND");
    if (r.depot.ownerCharacterId !== characterId) return refuse("NOT_OWNER");
    if (r.depot.state === S.CLOSED) return refuse("DEPOT_CLOSED");
    return r;
  }

  function setPrice(spec) {
    try {
      const g = gate();
      if (g) return g;
      const s = spec || {};
      if (!isId(s.characterId) || !isId(s.depotId)) return refuse("INVALID_INPUT");
      const bad = priceRefusal(s.unitPriceIsk);
      if (bad) return bad;
      const o = ownedDepot(s.characterId, s.depotId);
      if (!o.ok) return o;
      const at = isTime(s.at) ? s.at : now();
      const r = write("fuelDepots.price", (db) => repo.setPriceInTx(db, { depotId: s.depotId,
        expectedVersion: o.depot.version, unitPriceIsk: s.unitPriceIsk, at }));
      return r.ok ? { ok: true, depotId: s.depotId, unitPriceIsk: s.unitPriceIsk } : r;
    } catch (err) {
      return refuse("FUEL_DEPOTS_FAILED", { detail: messageOf(err) });
    }
  }

  function closeDepot(spec) {
    try {
      if (stopped) return refuse("FUEL_DEPOTS_STOPPED");
      const s = spec || {};
      if (!isId(s.characterId) || !isId(s.depotId)) return refuse("INVALID_INPUT");
      const o = ownedDepot(s.characterId, s.depotId);
      if (!o.ok) return o;
      const at = isTime(s.at) ? s.at : now();
      const r = write("fuelDepots.close", (db) => repo.setStateInTx(db, { depotId: s.depotId,
        expectedVersion: o.depot.version, to: S.CLOSED, reason: OWNER_CLOSED, at }));
      if (!r.ok) return r;
      log(`fuelDepots: depot ${s.depotId} CLOSED ${OWNER_CLOSED}`);
      return { ok: true, depotId: s.depotId, state: S.CLOSED, reason: OWNER_CLOSED };
    } catch (err) {
      return refuse("FUEL_DEPOTS_FAILED", { detail: messageOf(err) });
    }
  }

  function suggestedPrice() {
    const unit = call(() => survival.isotopeUnitIsk(), null);
    if (typeof unit !== "number" || !Number.isFinite(unit) || unit <= 0) return null;
    return clampInt(unit, C.minUnitPriceIsk, C.maxUnitPriceIsk);
  }

  function shipView(characterId, shipId, types) {
    const ids = [...types].sort((a, b) => a - b);
    const volume = ids.length > 0 ? call(() => unitVolumeOf(ids[0]), null) : null;
    if (!(volume > 0)) return null;
    const room = seamCall("readShipFuelRoom", characterId, shipId, volume);
    if (!room.ok) return null;
    return { shipId, bayFree: room.fuelBayUnits, bayCap: room.fuelBayCapUnits, cargoFree: room.cargoUnits };
  }

  function viewForCharacter(characterId) {
    try {
      const g = gate();
      if (g) return g;
      if (!isId(characterId)) return refuse("INVALID_INPUT");
      const pilot = seamCall("readPilotShip", characterId);
      if (!pilot.ok) return pilot;
      const r = read("fuelDepots.view", (db) => repo.listBySystemInTx(db, pilot.systemId, { limit: C.listLimit }));
      if (!r.ok) return r;
      const types = fuelTypeIds();
      const depots = r.depots.map((depot) => {
        const item = seamCall("readDepot", depot.anchorId);
        const stock = stockOf(depot.anchorId, depot.reservedUnits, types);
        const m = seamCall("measureRange", characterId, depot.anchorId);
        const distanceM = m.ok ? Math.round(m.distanceMeters) : null;
        return Object.freeze({ depotId: depot.depotId, itemId: depot.anchorId,
          typeId: item.ok ? item.depot.typeId : null, kind: depot.kind, ownerCharacterId: depot.ownerCharacterId,
          own: depot.ownerCharacterId === characterId, unitPriceIsk: depot.unitPriceIsk,
          stockUnits: stock.ok ? stock.available : null, isotopeTypeId: stock.ok ? stock.typeId : null,
          state: depot.state, distanceM, inRange: m.ok && m.distanceMeters <= C.accessRangeMeters });
      });
      depots.sort((a, b) => (a.distanceM === null) - (b.distanceM === null)
        || (a.distanceM || 0) - (b.distanceM || 0) || a.depotId - b.depotId);
      return { ok: true, systemId: pilot.systemId, rangeM: C.accessRangeMeters,
        ship: shipView(characterId, pilot.shipId, types), depots, truncated: r.truncated,
        price: { min: C.minUnitPriceIsk, max: C.maxUnitPriceIsk, suggested: suggestedPrice() } };
    } catch (err) {
      return refuse("FUEL_DEPOTS_FAILED", { detail: messageOf(err) });
    }
  }

  function ownerView(characterId, opts) {
    try {
      if (stopped) return refuse("FUEL_DEPOTS_STOPPED");
      if (!isId(characterId)) return refuse("INVALID_INPUT");
      const o = opts || {};
      const recentLimit = Number.isSafeInteger(o.recentLimit) ? clampInt(o.recentLimit, 0, C.listLimit) : C.listLimit;
      const limit = C.maxDepotsPerCharacter > 0 ? C.maxDepotsPerCharacter : C.listLimit;
      const r = read("fuelDepots.ownerView", (db) => {
        const own = repo.listByOwnerInTx(db, characterId, { limit });
        if (!own.ok) return own;
        const rows = [];
        for (const depot of own.depots) {
          const recent = recentLimit > 0 ? repo.listRecentDoneByDepotInTx(db, depot.depotId, recentLimit)
            : { ok: true, sales: [] };
          if (!recent.ok) return recent;
          rows.push({ depot, recent: recent.sales });
        }
        return { ok: true, rows, truncated: own.truncated };
      });
      if (!r.ok) return r;
      const rows = r.rows.map(({ depot, recent }) => ({ depot, recent, itemId: depot.anchorId,
        systemId: depot.systemId, item: null, jumps: null }));
      const merged = o.stations ? withStations(characterId, rows, o.stations) : { rows, truncated: false,
        stationsError: null };
      const types = fuelTypeIds();
      return { ok: true, truncated: r.truncated || merged.truncated, stationsError: merged.stationsError,
        depots: merged.rows.map(({ depot, recent, itemId, systemId, item, jumps }) => {
          const stock = types.length > 0 ? stockOf(itemId, depot ? depot.reservedUnits : 0, types) : refuse("FUEL_OFF");
          return Object.freeze({ depotId: depot ? depot.depotId : null, itemId, systemId, jumps,
            active: item ? item.active : null, reinforced: item ? item.reinforced : null,
            kind: depot ? depot.kind : null, unitPriceIsk: depot ? depot.unitPriceIsk : null,
            state: depot ? depot.state : null, stockUnits: stock.ok ? stock.units : null,
            isotopeTypeId: stock.ok ? stock.typeId : null, reservedUnits: depot ? depot.reservedUnits : 0,
            soldUnits: depot ? depot.soldUnitsTotal : 0, soldIsk: depot ? depot.soldIskTotal : 0,
            recent: recent.map((sale) => Object.freeze({ units: settledUnits(sale), isk: settledIsk(sale),
              buyerKind: sale.buyerKind, at: sale.updatedAt })) });
        }) };
    } catch (err) {
      return refuse("FUEL_DEPOTS_FAILED", { detail: messageOf(err) });
    }
  }

  function jumpsMapOf(jumpsOf, systemIds) {
    if (typeof jumpsOf !== "function") return new Map();
    const m = call(() => jumpsOf(systemIds), null);
    return m instanceof Map ? m : new Map();
  }

  function withStations(characterId, rows, spec) {
    const limit = isId(spec.limit) ? spec.limit : rows.length;
    let stationsError = null;
    let truncated = false;
    if (typeof seam.listOwnedDepots !== "function") {
      stationsError = "UNAVAILABLE";
    } else {
      const listed = seamCall("listOwnedDepots", characterId, { maxItems: isId(spec.maxItems) ? spec.maxItems : 0 });
      if (listed.ok !== true) {
        stationsError = String(listed.reason || "NO_RESULT");
      } else {
        truncated = listed.truncated === true;
        const byItem = new Map(rows.map((row) => [row.itemId, row]));
        for (const item of Array.isArray(listed.depots) ? listed.depots : []) {
          const known = byItem.get(item.itemId);
          if (known) known.item = item;
          else rows.push({ depot: null, recent: [], itemId: item.itemId, systemId: item.systemId, item, jumps: null });
        }
      }
    }
    const jumps = jumpsMapOf(spec.jumpsOf, [...new Set(rows.map((row) => row.systemId).filter(isId))]);
    for (const row of rows) {
      const j = jumps.get(row.systemId);
      row.jumps = Number.isSafeInteger(j) && j >= 0 ? j : null;
    }
    rows.sort((a, b) => (a.jumps === null) - (b.jumps === null) || (a.jumps || 0) - (b.jumps || 0)
      || (a.depot === null) - (b.depot === null) || a.systemId - b.systemId || a.itemId - b.itemId);
    const kept = [];
    let free = limit;
    for (const row of rows) {
      if (row.depot !== null) kept.push(row);
      else if (free > 0) {
        kept.push(row);
        free -= 1;
      } else truncated = true;
    }
    return { rows: kept, truncated, stationsError };
  }

  function describeItem(characterId, itemId) {
    try {
      const g = gate();
      if (g) return g;
      if (!isId(characterId) || !isId(itemId)) return refuse("INVALID_INPUT");
      const item = seamCall("readDepot", itemId);
      if (!item.ok) return item;
      const r = read("fuelDepots.describe", (db) => repo.getOpenByAnchorInTx(db, ANCHOR_MOBILE_DEPOT, itemId));
      if (!r.ok) return r;
      const depot = r.depot;
      const stock = stockOf(itemId, depot ? depot.reservedUnits : 0);
      const m = seamCall("measureRange", characterId, itemId);
      return { ok: true, depot: depot ? Object.freeze({ depotId: depot.depotId, kind: depot.kind,
        ownerCharacterId: depot.ownerCharacterId, unitPriceIsk: depot.unitPriceIsk, state: depot.state }) : null,
      own: item.depot.ownerId === characterId, active: item.depot.active && !item.depot.reinforced,
      stockUnits: stock.ok ? stock.available : null, isotopeTypeId: stock.ok ? stock.typeId : null,
      distanceM: m.ok ? Math.round(m.distanceMeters) : null };
    } catch (err) {
      return refuse("FUEL_DEPOTS_FAILED", { detail: messageOf(err) });
    }
  }

  function saleDepot(characterId, depotId) {
    const r = read("fuelDepots.saleDepot", (db) => repo.getDepotInTx(db, depotId));
    if (!r.ok) return r;
    const depot = r.depot;
    if (!depot || depot.state !== S.OPEN) return refuse("DEPOT_NOT_OPEN");
    if (depot.kind !== S.KIND_PLAYER) return refuse("DEPOT_KIND_UNSUPPORTED");
    if (depot.ownerCharacterId === characterId) return refuse("SELF_PURCHASE");
    return r;
  }

  function quote(spec) {
    try {
      const g = gate();
      if (g) return g;
      const s = spec || {};
      if (!isId(s.characterId) || !isId(s.depotId)) return refuse("INVALID_INPUT");
      const fill = s.units === undefined || s.units === null || s.units === 0;
      if (!fill && !isId(s.units)) return refuse("UNITS_INVALID");
      const at = isTime(s.at) ? s.at : now();
      const taken = quoteLimiter.take(s.characterId, at);
      if (!taken.ok) {
        counters.quotesLimited += 1;
        return refuse("RATE_LIMIT", { retryMs: taken.waitMs });
      }
      quotes.prune(at);
      const dr = saleDepot(s.characterId, s.depotId);
      if (!dr.ok) return dr;
      const depot = dr.depot;
      const usable = usableSaleDepot(depot);
      if (!usable.ok) return usable;
      const range = rangeOf(s.characterId, depot.anchorId);
      if (!range.ok) return range;
      const stock = stockOf(depot.anchorId, depot.reservedUnits);
      if (!stock.ok) return stock;
      if (stock.typeId === null || stock.available < 1) return refuse("NO_STOCK");
      const volume = call(() => unitVolumeOf(stock.typeId), null);
      if (!(volume > 0)) return refuse("VOLUME_UNKNOWN", { typeId: stock.typeId });
      const room = seamCall("readShipFuelRoom", s.characterId, range.shipId, volume);
      if (!room.ok) return room;
      const wanted = fill ? room.fuelBayUnits : s.units;
      const units = Math.min(wanted, room.fuelBayUnits + room.cargoUnits, stock.available, C.maxUnitsPerSale);
      if (units < 1) return refuse(wanted < 1 || room.fuelBayUnits + room.cargoUnits < 1 ? "NO_ROOM" : "NO_STOCK");
      if (!Number.isSafeInteger(units * depot.unitPriceIsk)) return refuse("UNITS_INVALID");
      const q = quotes.createQuote({ characterId: s.characterId, depotId: depot.depotId, typeId: stock.typeId, units,
        unitPriceIsk: depot.unitPriceIsk, shipId: range.shipId, at });
      if (!q.ok) return q;
      counters.quotes += 1;
      count("fuelDepots.quotes", 1);
      const v = q.quote;
      return { ok: true, code: v.code, depotId: v.depotId, typeId: v.typeId, units: v.units,
        unitPriceIsk: v.unitPriceIsk, totalIsk: v.iskTotal, expiresAt: v.expiresAt };
    } catch (err) {
      return refuse("FUEL_DEPOTS_FAILED", { detail: messageOf(err) });
    }
  }

  function confirm(spec) {
    try {
      const g = gate();
      if (g) return g;
      const s = spec || {};
      if (!isId(s.characterId)) return refuse("INVALID_INPUT");
      const at = isTime(s.at) ? s.at : now();
      const qr = quotes.readQuote(s.characterId, s.code, at);
      if (!qr.ok) return qr;
      const q = qr.quote;
      if (qr.saleId) {
        const prior = read("fuelDepots.confirmAgain", (db) => repo.getSaleInTx(db, qr.saleId));
        return { ok: true, duplicate: true, saleId: qr.saleId,
          state: prior.ok && prior.sale ? prior.sale.state : null, units: q.units, totalIsk: q.iskTotal };
      }
      const dr = saleDepot(s.characterId, q.depotId);
      if (!dr.ok) return dr;
      const depot = dr.depot;
      if (depot.unitPriceIsk !== q.unitPriceIsk) return refuse("QUOTE_STALE", { unitPriceIsk: depot.unitPriceIsk });
      const usable = usableSaleDepot(depot);
      if (!usable.ok) return usable;
      const range = rangeOf(s.characterId, depot.anchorId);
      if (!range.ok) return range;
      if (range.shipId !== q.shipId) return refuse("QUOTE_STALE", { detail: "ship" });
      const stock = stockOf(depot.anchorId, depot.reservedUnits, [q.typeId]);
      if (!stock.ok) return stock;
      if (stock.available < q.units) return refuse("NO_STOCK");
      const volume = call(() => unitVolumeOf(q.typeId), null);
      if (!(volume > 0)) return refuse("VOLUME_UNKNOWN", { typeId: q.typeId });
      const room = seamCall("readShipFuelRoom", s.characterId, q.shipId, volume);
      if (!room.ok) return room;
      if (room.fuelBayUnits + room.cargoUnits < q.units) return refuse("NO_ROOM");
      const saleId = S.playerSaleId(s.characterId, q.code);
      const r = write("fuelDepots.confirm", (db) => {
        const ins = repo.insertSaleInTx(db, { saleId, depotId: depot.depotId, buyerKind: BUYER_PLAYER,
          buyerId: s.characterId, buyerShipId: q.shipId, typeId: q.typeId, units: q.units,
          unitPriceIsk: q.unitPriceIsk, at, nextStepAt: at }, S.saleInsertKey(saleId));
        if (!ins.ok) return ins;
        if (!ins.sale) return refuse("SALE_LOST");
        if (ins.duplicate) return { ok: true, duplicate: true, sale: ins.sale };
        const e = scheduler.enqueue(S.SALE_EVENT_TYPE, saleId, at, { saleId, version: ins.sale.version },
          S.saleEventKey(saleId, ins.sale.state, ins.sale.version), { tx: db });
        if (!e || e.ok !== true) return refuse(String((e && e.reason) || "ENQUEUE_FAILED"));
        return { ok: true, duplicate: false, sale: ins.sale };
      });
      if (!r.ok) return r;
      quotes.markConfirmed(s.characterId, q.code, saleId);
      if (!r.duplicate) counters.confirmed += 1;
      return { ok: true, duplicate: r.duplicate, saleId, state: r.sale.state, units: q.units, totalIsk: q.iskTotal };
    } catch (err) {
      return refuse("FUEL_DEPOTS_FAILED", { detail: messageOf(err) });
    }
  }

  function pilotSystemOf(characterId) {
    try {
      const g = gate();
      if (g) return g;
      if (!isId(characterId)) return refuse("INVALID_INPUT");
      const pilot = seamCall("readPilotShip", characterId);
      return pilot.ok ? { ok: true, systemId: pilot.systemId } : pilot;
    } catch (err) {
      return refuse("FUEL_DEPOTS_FAILED", { detail: messageOf(err) });
    }
  }

  function listOpenNear(systemIds, opts) {
    try {
      const g = gate();
      if (g) return g;
      const o = opts || {};
      const limit = isId(o.limit) ? Math.min(o.limit, C.listLimit) : C.listLimit;
      if (!Array.isArray(systemIds) || !systemIds.every(isId)) return refuse("INVALID_INPUT");
      const r = read("fuelDepots.nearby", (db) => repo.listOpenInTx(db, { limit: Math.max(1, C.maxOpenDepots) }));
      if (!r.ok) return r;
      const bySystem = new Map();
      for (const depot of r.depots) {
        const list = bySystem.get(depot.systemId);
        if (list) list.push(depot);
        else bySystem.set(depot.systemId, [depot]);
      }
      const types = fuelTypeIds();
      const systems = [];
      let examined = 0;
      let truncated = r.truncated;
      for (const systemId of new Set(systemIds)) {
        const here = bySystem.get(systemId);
        if (!here) continue;
        if (examined >= limit) {
          truncated = true;
          break;
        }
        const depots = [];
        for (const depot of here) {
          if (examined >= limit) {
            truncated = true;
            break;
          }
          examined += 1;
          const stock = types.length > 0 ? stockOf(depot.anchorId, depot.reservedUnits, types) : refuse("FUEL_OFF");
          const stockUnits = stock.ok ? stock.available : 0;
          if (stockUnits > 0) {
            depots.push(Object.freeze({ depotId: depot.depotId, unitPriceIsk: depot.unitPriceIsk, stockUnits }));
          }
        }
        if (depots.length > 0) systems.push(Object.freeze({ systemId, depots }));
      }
      return { ok: true, truncated, systems };
    } catch (err) {
      return refuse("FUEL_DEPOTS_FAILED", { detail: messageOf(err) });
    }
  }

  const fleetsOn = () => Boolean(C.fleets) && C.fleets.enabled === true && worldSeed !== null;

  function validStop(s) {
    return isId(s.factionId) && typeof s.fleetId === "string" && s.fleetId !== "" && Number.isSafeInteger(s.legSeq)
      && s.legSeq >= 0 && Array.isArray(s.systemIds) && s.systemIds.length > 0 && s.systemIds.every(isId)
      && isCount(s.firstIndex) && isId(s.capacity) && isCount(s.tank) && isTime(s.at) && isTime(s.departAt)
      && isId(s.jumpMs) && isCount(s.budgetIsk);
  }

  function stopSaleIdOf(s) {
    const saleId = S.fleetSaleId(s.factionId, s.fleetId, s.legSeq);
    return saleId.length <= S.MAX_SALE_ID_LENGTH && SALE_ID_PATTERN.test(saleId)
      && S.fleetIdOfSale(saleId) === s.fleetId ? saleId : null;
  }

  function friendlyDepot(depot, factionId) {
    if (depot.kind !== S.KIND_PLAYER || !isId(depot.ownerCharacterId)) return false;
    if (readStanding === null) return true;
    const r = call(() => readStanding(depot.ownerCharacterId, factionId), null);
    if (!r || r.ok !== true) return false;
    return !(typeof r.standing === "number" && r.standing < C.fleets.minOwnerStanding);
  }

  function pickStop(s, found) {
    const rng = createRng(deriveSeed(worldSeed, "stream", STOP_STREAM, s.fleetId, s.legSeq));
    return { ok: true, depot: rng.pick(found.depots), index: s.firstIndex + found.k };
  }

  function stopDepotOf(tx, s) {
    const budget = C.listLimit * s.systemIds.length;
    let scanned = 0;
    let after;
    let found = null;
    for (;;) {
      const listed = repo.listOpenInSystemsInTx(tx, s.systemIds, { limit: C.listLimit, after });
      if (!listed.ok) return listed;
      for (let i = 0; i < listed.depots.length; i += 1) {
        const k = listed.routeIndexes[i];
        if (found !== null && k !== found.k) return pickStop(s, found);
        const depot = listed.depots[i];
        if (!friendlyDepot(depot, s.factionId)) continue;
        if (found === null) found = { k, depots: [] };
        found.depots.push(depot);
        if (found.depots.length >= C.listLimit) return pickStop(s, found);
      }
      scanned += listed.depots.length;
      if (!listed.truncated || listed.depots.length === 0) break;
      if (scanned >= budget) {
        count("fuelDepots.stops.truncated", 1);
        break;
      }
      const last = listed.depots.length - 1;
      after = { index: listed.routeIndexes[last], depotId: listed.depots[last].depotId };
    }
    return found === null ? { ok: true, depot: null } : pickStop(s, found);
  }

  const npcBuysOn = () => payers !== null && payers.enabled === true && Boolean(C.npcBuys);

  function capHit(name) {
    counters.npcCapHits += 1;
    count(CAP_COUNTERS[name], 1);
    return { ok: true, iskLeft: 0, cap: name };
  }

  function npcCapInTx(tx, depot, at, saleId) {
    if (!npcBuysOn() || depot.kind !== S.KIND_PLAYER) return NO_CAP;
    if (saleId.length > S.MAX_SALE_ID_LENGTH || !SALE_ID_PATTERN.test(saleId)) return NO_CAP;
    const prior = repo.getSaleInTx(tx, saleId);
    if (!prior.ok) return prior;
    if (prior.sale) return NO_CAP;
    const L = C.npcBuys;
    const unit = call(() => survival.isotopeUnitIsk(), null);
    if (!(unit > 0) || depot.unitPriceIsk * PERMILLE > L.maxUnitPricePermille * unit) return capHit("price");
    const spent = repo.npcSpentSinceInTx(tx, { since: at - (at % DAY_MS), ownerCharacterId: depot.ownerCharacterId });
    if (!spent.ok) return spent;
    const ownerLeft = L.maxDailyIskPerOwner - spent.ownerIsk;
    const galaxyLeft = L.maxDailyIskGalaxy - spent.galaxyIsk;
    if (ownerLeft < depot.unitPriceIsk) return capHit("owner");
    if (galaxyLeft < depot.unitPriceIsk) return capHit("galaxy");
    return { ok: true, iskLeft: Math.min(ownerLeft, galaxyLeft), cap: null };
  }

  function stopPayerInTx(tx, s) {
    const faction = Object.freeze({ kind: BUYER_FACTION, id: s.factionId });
    if (payers === null) return { ok: true, payer: faction, budgetIsk: s.budgetIsk };
    const p = payers.resolveFleetPayerInTx(tx, { fleetId: s.fleetId, factionId: s.factionId });
    if (!p || p.ok !== true) return p || refuse("PAYER_UNKNOWN");
    if (p.payer.kind === PAYER_NONE) return { ok: true, payer: null, budgetIsk: 0 };
    if (p.payer.kind === BUYER_FACTION) return { ok: true, payer: faction, budgetIsk: s.budgetIsk };
    if (!S.BUYER_KINDS.includes(p.payer.kind)) return { ok: true, payer: null, budgetIsk: 0 };
    const b = payers.readInTx(tx, p.payer, s.at);
    if (!b || b.ok !== true) return b || refuse("PAYER_READ_FAILED");
    return { ok: true, payer: p.payer, budgetIsk: Math.floor((b.balance * maxSpendPermille) / PERMILLE) };
  }

  function planStopBuyInTx(tx, spec) {
    try {
      if (stopped || !fuelOn() || !fleetsOn()) return { ok: true, stop: null };
      const s = spec || {};
      if (!validStop(s)) return refuse("INVALID_INPUT");
      const saleId = stopSaleIdOf(s);
      if (saleId === null) return { ok: true, stop: null, reason: "SALE_ID_UNFIT" };
      const payer = stopPayerInTx(tx, s);
      if (!payer.ok || payer.payer === null) return payer.ok ? { ok: true, stop: null } : payer;
      const found = stopDepotOf(tx, s);
      if (!found.ok || found.depot === null) return found.ok ? { ok: true, stop: null } : found;
      const depot = found.depot;
      const dueAt = s.departAt + found.index * s.jumpMs;
      const stop = { depotId: depot.depotId, systemId: depot.systemId, dueAt, saleId: null, units: 0 };
      const cap = npcCapInTx(tx, depot, s.at, saleId);
      if (!cap.ok) return cap;
      if (cap.cap !== null) return { ok: true, stop: Object.freeze(stop) };
      const stock = stockOf(depot.anchorId, depot.reservedUnits);
      const available = stock.ok && stock.typeId !== null ? stock.available : 0;
      const budget = Math.min(payer.budgetIsk, cap.iskLeft);
      const units = Math.min(Math.max(0, s.capacity - s.tank), Math.floor(budget / depot.unitPriceIsk),
        available, C.maxUnitsPerSale);
      if (units < 1) {
        count(available < 1 ? "fuelDepots.stops.noStock" : "fuelDepots.stops.noFunds", 1);
        return { ok: true, stop: Object.freeze(stop) };
      }
      const ins = repo.insertSaleInTx(tx, { saleId, depotId: depot.depotId, buyerKind: payer.payer.kind,
        buyerId: payer.payer.id, buyerShipId: null, typeId: stock.typeId, units, unitPriceIsk: depot.unitPriceIsk,
        at: s.at, nextStepAt: dueAt }, S.saleInsertKey(saleId));
      if (!ins.ok) return ins;
      if (!ins.sale) return refuse("SALE_LOST");
      if (!ins.duplicate) {
        const e = scheduler.enqueue(S.SALE_EVENT_TYPE, saleId, dueAt, { saleId, version: ins.sale.version },
          S.saleEventKey(saleId, ins.sale.state, ins.sale.version), { tx, chained: true });
        if (!e || e.ok !== true) return refuse(String((e && e.reason) || "ENQUEUE_FAILED"));
        count("fuelDepots.stops.planned", 1);
      }
      return { ok: true, stop: Object.freeze({ ...stop, saleId, units: ins.sale.units }) };
    } catch (err) {
      return refuse("FUEL_DEPOTS_FAILED", { detail: messageOf(err) });
    }
  }

  const strandedByFaction = new Map();
  const NO_BUYS = Object.freeze({ ok: true, units: 0, isk: 0, sales: 0, systemIds: Object.freeze([]) });
  const NO_PENDING = Object.freeze({ ok: true, units: 0, isk: 0, sales: 0, truncated: false });

  function noteStranded(factionId, systemId) {
    if (stopped || !fleetsOn() || !isId(factionId) || !isId(systemId)) return;
    const list = (strandedByFaction.get(factionId) || []).filter((id) => id !== systemId);
    list.push(systemId);
    while (list.length > C.fleets.maxSystemsPerFaction) list.shift();
    strandedByFaction.set(factionId, list);
  }

  function friendlyDepotsIn(tx, factionId, systemIds) {
    const budget = C.listLimit * systemIds.length;
    const found = [];
    let scanned = 0;
    let after;
    for (;;) {
      const listed = repo.listOpenInSystemsInTx(tx, systemIds, { limit: C.listLimit, after });
      if (!listed.ok) return listed;
      for (const depot of listed.depots) if (friendlyDepot(depot, factionId)) found.push(depot);
      scanned += listed.depots.length;
      if (!listed.truncated || listed.depots.length === 0) break;
      if (scanned >= budget) {
        count("fuelDepots.purchases.truncated", 1);
        break;
      }
      const last = listed.depots.length - 1;
      after = { index: listed.routeIndexes[last], depotId: listed.depots[last].depotId };
    }
    found.sort((a, b) => a.unitPriceIsk - b.unitPriceIsk || a.depotId - b.depotId);
    return { ok: true, depots: found };
  }

  function insertReserveSaleInTx(tx, s, depot, typeId, units) {
    const saleId = S.reserveSaleId(s.factionId, s.dueAt, depot.depotId);
    if (saleId.length > S.MAX_SALE_ID_LENGTH || !SALE_ID_PATTERN.test(saleId)) return { ok: true, sale: null };
    const ins = repo.insertSaleInTx(tx, { saleId, depotId: depot.depotId, buyerKind: BUYER_FACTION,
      buyerId: s.factionId, buyerShipId: null, typeId, units, unitPriceIsk: depot.unitPriceIsk, at: s.at,
      nextStepAt: s.at }, S.saleInsertKey(saleId));
    if (!ins.ok) return ins;
    if (!ins.sale) return refuse("SALE_LOST");
    if (!ins.duplicate) {
      const e = scheduler.enqueue(S.SALE_EVENT_TYPE, saleId, s.at, { saleId, version: ins.sale.version },
        S.saleEventKey(saleId, ins.sale.state, ins.sale.version), { tx, chained: true });
      if (!e || e.ok !== true) return refuse(String((e && e.reason) || "ENQUEUE_FAILED"));
      count("fuelDepots.purchases.planned", 1);
    }
    return { ok: true, sale: ins.sale };
  }

  const buyRuns = new WeakMap();

  function inSavepoint(tx, fn) {
    let run = buyRuns.get(tx);
    if (!run) {
      run = tx.transaction((body, holder) => {
        const r = body();
        if (!r || r.ok !== true) {
          holder.refusal = r || refuse("NO_RESULT");
          throw ABORT;
        }
        return r;
      });
      buyRuns.set(tx, run);
    }
    const holder = { refusal: null };
    try {
      return run(fn, holder);
    } catch (err) {
      if (err === ABORT && holder.refusal !== null) return holder.refusal;
      throw err;
    }
  }

  function planFactionBuysInTx(tx, spec) {
    try {
      if (stopped || !fuelOn() || !fleetsOn()) return NO_BUYS;
      const s = spec || {};
      if (!isId(s.factionId) || !isCount(s.deficit) || !isCount(s.budgetIsk) || !isTime(s.dueAt) || !isTime(s.at)) {
        return refuse("INVALID_INPUT");
      }
      const systemIds = strandedByFaction.get(s.factionId);
      if (!systemIds || systemIds.length === 0 || s.deficit < 1) return NO_BUYS;
      return inSavepoint(tx, () => insertBuysInTx(tx, s, systemIds));
    } catch (err) {
      return refuse("FUEL_DEPOTS_FAILED", { detail: messageOf(err) });
    }
  }

  function clearStranded(factionId, systemIds) {
    if (!isId(factionId) || !Array.isArray(systemIds) || systemIds.length === 0) return;
    const list = strandedByFaction.get(factionId);
    if (!list) return;
    const left = list.filter((id) => !systemIds.includes(id));
    if (left.length === 0) strandedByFaction.delete(factionId);
    else strandedByFaction.set(factionId, left);
  }

  function pendingReserveBuysInTx(tx, factionId) {
    try {
      if (stopped) return NO_PENDING;
      if (!isId(factionId)) return refuse("INVALID_INPUT");
      const listed = repo.listSalesByPrefixInTx(tx, S.reserveSalePrefix(factionId), S.PENDING_RESERVE_STATES,
        C.listLimit);
      if (!listed.ok) return listed;
      let units = 0;
      let isk = 0;
      for (const sale of listed.sales) {
        units += sale.units;
        isk += sale.iskTotal;
      }
      if (listed.truncated) count("fuelDepots.purchases.pendingTruncated", 1);
      return { ok: true, units, isk, sales: listed.sales.length, truncated: listed.truncated };
    } catch (err) {
      return refuse("FUEL_DEPOTS_FAILED", { detail: messageOf(err) });
    }
  }

  function insertBuysInTx(tx, s, systemIds) {
    const listed = friendlyDepotsIn(tx, s.factionId, systemIds);
    if (!listed.ok) return listed;
    let left = s.deficit;
    let budget = s.budgetIsk;
    let units = 0;
    let isk = 0;
    let sales = 0;
    const bought = new Set();
    for (const depot of listed.depots) {
      if (left < 1 || sales >= C.fleets.maxDepotsPerPurchase) break;
      const stock = stockOf(depot.anchorId, depot.reservedUnits);
      const available = stock.ok && stock.typeId !== null ? stock.available : 0;
      const cap = npcCapInTx(tx, depot, s.at, S.reserveSaleId(s.factionId, s.dueAt, depot.depotId));
      if (!cap.ok) return cap;
      if (cap.cap !== null) continue;
      const take = Math.min(left, Math.floor(Math.min(budget, cap.iskLeft) / depot.unitPriceIsk), available,
        C.maxUnitsPerSale);
      if (take < 1) continue;
      const r = insertReserveSaleInTx(tx, s, depot, stock.typeId, take);
      if (!r.ok) return r;
      if (r.sale === null) continue;
      sales += 1;
      bought.add(depot.systemId);
      units += r.sale.units;
      isk += r.sale.iskTotal;
      left -= r.sale.units;
      budget -= r.sale.iskTotal;
    }
    return { ok: true, units, isk, sales, systemIds: [...bought].sort((a, b) => a - b) };
  }

  function onSaleSettled(fn) {
    if (typeof fn !== "function") return refuse("INVALID_INPUT");
    listeners.add(fn);
    return { ok: true, unsubscribe: () => listeners.delete(fn) };
  }

  function emitSettled(sale, depot) {
    const e = Object.freeze({ saleId: sale.saleId, depotId: sale.depotId,
      buyerCharacterId: sale.buyerKind === BUYER_PLAYER ? sale.buyerId : null,
      ownerCharacterId: depot ? depot.ownerCharacterId : null, systemId: depot ? depot.systemId : null,
      state: sale.state,
      units: sale.state === S.DONE ? settledUnits(sale) : sale.units,
      isk: sale.state === S.DONE ? settledIsk(sale) : sale.iskTotal });
    for (const fn of [...listeners]) {
      try {
        fn(e);
      } catch (err) {
        counters.listenerErrors += 1;
        lastError = messageOf(err);
        log(`fuelDepots: settle listener threw - ${lastError}`);
      }
    }
  }

  function readSaleAndDepot(saleId) {
    return read("fuelDepots.saleRead", (db) => {
      const s = repo.getSaleInTx(db, saleId);
      if (!s.ok) return s;
      if (!s.sale) return { ok: true, sale: null, depot: null };
      const d = repo.getDepotInTx(db, s.sale.depotId);
      if (!d.ok) return d;
      return { ok: true, sale: s.sale, depot: d.depot };
    });
  }

  function wallet(sale, depot, step, characterId, amountIsk, counterpartyId) {
    return seam.adjustWallet({ key: walletKey(sale.saleId, step), characterId, amountIsk,
      counterpartyId, systemId: depot.systemId, description: DESCRIPTIONS[step] });
  }

  function claimedByOthers(db, sale, depot) {
    const r = repo.listSalesByDepotStateInTx(db, depot.depotId, S.CHARGED, C.maxDepotLines);
    if (!r.ok || r.truncated) return null;
    const claimed = new Map();
    for (const other of r.sales) {
      if (other.saleId === sale.saleId || !Array.isArray(other.deliveryPlan)) continue;
      for (const line of other.deliveryPlan) {
        const receipt = seamCall("readReceipt", lineKey(other, line));
        if (!receipt.ok) return null;
        if (!receipt.found) claimed.set(line.stackItemId, (claimed.get(line.stackItemId) || 0) + line.units);
      }
    }
    return claimed;
  }

  function consumePlan(lines, units) {
    let left = units;
    const plan = [];
    for (const line of lines) {
      if (left === 0) break;
      const take = Math.min(left, line.units);
      left -= take;
      plan.push({ stackItemId: line.itemId, units: take });
    }
    return left === 0 && plan.length <= C.maxDepotLines ? plan : null;
  }

  function planDelivery(db, sale, depot) {
    const claimed = claimedByOthers(db, sale, depot);
    if (claimed === null) return null;
    const stock = stockOf(depot.anchorId, 0, [sale.typeId]);
    if (!stock.ok) return null;
    const lines = stock.lines.map((l) => ({ ...l, units: Math.max(0, l.units - (claimed.get(l.itemId) || 0)) }))
      .filter((l) => l.units > 0);
    if (lines.reduce((n, l) => n + l.units, 0) < sale.units) return null;
    if (isNpcSale(sale)) return consumePlan(lines, sale.units);
    const volume = call(() => unitVolumeOf(sale.typeId), null);
    if (!(volume > 0) || !isId(sale.buyerShipId)) return null;
    const room = seamCall("readShipFuelRoom", sale.buyerId, sale.buyerShipId, volume);
    if (!room.ok || room.fuelBayUnits + room.cargoUnits < sale.units) return null;
    let left = sale.units;
    let bay = room.fuelBayUnits;
    const plan = [];
    for (const line of lines) {
      if (left === 0) break;
      let take = Math.min(left, line.units);
      left -= take;
      const toBay = Math.min(take, bay);
      bay -= toBay;
      if (toBay > 0) plan.push({ stackItemId: line.itemId, units: toBay, flagId: S.FLAG_FUEL_BAY });
      take -= toBay;
      if (take > 0) plan.push({ stackItemId: line.itemId, units: take, flagId: S.FLAG_CARGO_HOLD });
    }
    return left === 0 && plan.length <= C.maxDepotLines ? plan : null;
  }

  function syncChanged(sale, depot, changed) {
    const allowed = new Set([sale.buyerId, depot.ownerCharacterId]);
    for (const c of changed) {
      if (allowed.has(c.ownerId)) seamCall("syncItemForCharacter", c.ownerId, c.itemId, c.previousData);
    }
  }

  function consumeLines(sale, pending, already) {
    let delivered = already;
    for (const line of pending) {
      const m = seamCall("consumeUnits", { receiptKey: line.key, itemId: line.stackItemId, units: line.units,
        fingerprint: { saleId: sale.saleId, typeId: sale.typeId } });
      if (!m.ok) {
        const after = seamCall("readReceipt", line.key);
        if (!after.ok) return { ...m, permanent: false, deliveredUnits: null };
        return { ...m, permanent: m.permanent === true, deliveredUnits: delivered + (after.found ? line.units : 0) };
      }
      delivered += line.units;
    }
    return { ok: true, deliveredUnits: delivered };
  }

  function deliver(sale, depot) {
    const plan = sale.deliveryPlan;
    if (!Array.isArray(plan) || plan.length === 0) {
      return refuse("NO_DELIVERY_PLAN", { permanent: true, deliveredUnits: 0 });
    }
    const pending = [];
    let delivered = 0;
    for (const line of plan) {
      const flagId = line.flagId === undefined ? S.FLAG_FUEL_BAY : line.flagId;
      const key = lineKey(sale, line);
      const r = seamCall("readReceipt", key);
      if (!r.ok) return { ...r, permanent: false, deliveredUnits: null };
      if (r.found) delivered += line.units;
      else pending.push({ ...line, flagId, key });
    }
    if (pending.length === 0) return { ok: true, deliveredUnits: delivered };
    const failed = (r, permanent, extra = 0) => ({ ...r, permanent, deliveredUnits: delivered + extra });
    if (goneDepot(depot)) return failed(refuse(DEPOT_GONE), true);
    if (isNpcSale(sale)) return consumeLines(sale, pending, delivered);
    const volume = call(() => unitVolumeOf(sale.typeId), null);
    if (!(volume > 0)) return failed(refuse("VOLUME_UNKNOWN"), false);
    const room = seamCall("readShipFuelRoom", sale.buyerId, sale.buyerShipId, volume);
    if (!room.ok) return failed(room, PERMANENT_ROOM_REASONS.includes(room.reason));
    const need = (flag) => pending.filter((l) => l.flagId === flag).reduce((n, l) => n + l.units, 0);
    if (need(S.FLAG_FUEL_BAY) > room.fuelBayUnits || need(S.FLAG_CARGO_HOLD) > room.cargoUnits) {
      return failed(refuse("NO_ROOM"), true);
    }
    const changed = [];
    for (const line of pending) {
      const m = seamCall("moveUnits", { receiptKey: line.key, depotId: depot.anchorId, fromItemId: line.stackItemId,
        toOwnerId: sale.buyerId, toShipId: sale.buyerShipId, flagId: line.flagId, units: line.units,
        fingerprint: { saleId: sale.saleId, typeId: sale.typeId } });
      if (!m.ok) {
        syncChanged(sale, depot, changed);
        const after = seamCall("readReceipt", line.key);
        if (!after.ok) return { ...m, permanent: false, deliveredUnits: null };
        return failed(m, m.permanent === true, after.found ? line.units : 0);
      }
      delivered += line.units;
      if (Array.isArray(m.changed)) changed.push(...m.changed);
    }
    syncChanged(sale, depot, changed);
    return { ok: true, deliveredUnits: delivered };
  }

  async function settleDelivered(sale, depot) {
    const units = settledUnits(sale);
    const npc = isNpcSale(sale);
    if (units > 0) {
      const payout = await wallet(sale, depot, "payout", depot.ownerCharacterId, units * sale.unitPriceIsk,
        npc ? null : sale.buyerId);
      if (!payout || payout.ok !== true) return payout || refuse("WALLET_NO_RESULT");
    }
    if (units === sale.units) return { ok: true };
    if (npc) return payerRefund(sale, (sale.units - units) * sale.unitPriceIsk);
    const refund = await wallet(sale, depot, "refund", sale.buyerId, (sale.units - units) * sale.unitPriceIsk,
      depot.ownerCharacterId);
    return refund || refuse("WALLET_NO_RESULT");
  }

  const permanentPayerReason = (reason) => PERMANENT_PAYER_REASONS.includes(reason)
    || (reason.startsWith(TREASURY_PREFIX) && reason !== TREASURY_OFF);

  function payerCharge(sale) {
    if (payers === null) return refuse(PAYER_OFF, { permanent: false });
    const r = write("fuelDepots.payer.charge", (db) => payers.debitInTx(db, payerOfSale(sale),
      { isk: sale.iskTotal, at: now(), flow: FLOW_FUEL }, walletKey(sale.saleId, "charge")));
    if (r.ok === true) return { ok: true };
    const reason = String(r.reason || "PAYER_DEBIT_FAILED");
    return refuse(reason, { permanent: permanentPayerReason(reason), detail: r.detail });
  }

  function payerRefund(sale, isk) {
    if (payers === null) return refuse(PAYER_OFF, { permanent: false });
    const r = write("fuelDepots.payer.refund", (db) => payers.refundInTx(db, payerOfSale(sale),
      { isk, at: now(), flow: FLOW_FUEL }, walletKey(sale.saleId, "charge"), walletKey(sale.saleId, "refund")));
    if (r.ok === true) return { ok: true };
    return refuse(String(r.reason || "PAYER_REFUND_FAILED"), { permanent: false, detail: r.detail });
  }

  function npcChargeOf(sale) {
    if (payers === null) return refuse(PAYER_OFF, { permanent: false });
    const r = read("fuelDepots.payer.chargeRead", (db) => payers.readChargeInDb(db, payerOfSale(sale),
      walletKey(sale.saleId, "charge")));
    if (!r.ok) return { ...r, permanent: false };
    if (r.mode !== "ready") return refuse(TREASURY_OFF, { permanent: false });
    return { ok: true, applied: r.found === true };
  }

  function fleetTankOf(sale) {
    const fuel = call(() => getFuel(), null);
    const fleetId = S.fleetIdOfSale(sale.saleId);
    if (!fuel || typeof fuel.readFleetTankInTx !== "function" || fleetId === null) {
      return refuse("FUEL_TANK_UNAVAILABLE", { permanent: fleetId === null });
    }
    const r = read("fuelDepots.tankRead", (db) => fuel.readFleetTankInTx(db, fleetId));
    if (!r.ok) return r;
    return r.tank ? { ok: true } : refuse("FLEET_GONE", { permanent: true });
  }

  function factionStopGone(sale, depot) {
    if (!depot) return refuse("DEPOT_NOT_FOUND", { permanent: true });
    if (depot.kind !== S.KIND_PLAYER) return refuse("DEPOT_KIND_UNSUPPORTED", { permanent: true });
    if (goneDepot(depot)) return refuse(DEPOT_GONE, { permanent: true });
    const route = S.saleRouteOf(sale.saleId);
    if (route === S.ROUTE_RESERVE) return null;
    if (route !== S.ROUTE_TANK) return refuse("SALE_ROUTE_UNKNOWN", { permanent: true });
    const tank = fleetTankOf(sale);
    return tank.ok ? null : tank;
  }

  function chargeNpc(sale, depot) {
    const prior = npcChargeOf(sale);
    if (!prior.ok) return prior;
    const gone = factionStopGone(sale, depot);
    if (gone !== null) return prior.applied ? { ...gone, applied: true } : gone;
    if (prior.applied) return { ok: true, planNeeded: true };
    const charge = payerCharge(sale);
    return charge.ok ? { ok: true, planNeeded: true } : charge;
  }

  function creditTankInTx(db, sale, at) {
    const units = settledUnits(sale);
    if (units < 1) return { ok: true };
    const fuel = call(() => getFuel(), null);
    if (S.saleRouteOf(sale.saleId) === S.ROUTE_RESERVE) {
      if (!fuel || typeof fuel.creditDeliveryInTx !== "function") return refuse("FUEL_RESERVE_UNAVAILABLE");
      return fuel.creditDeliveryInTx(db, { factionId: sale.buyerId, units, at }, walletKey(sale.saleId, "credit"));
    }
    const fleetId = S.fleetIdOfSale(sale.saleId);
    if (!fuel || typeof fuel.creditFleetTankInTx !== "function" || fleetId === null) {
      return refuse("FUEL_TANK_UNAVAILABLE");
    }
    return fuel.creditFleetTankInTx(db, { fleetId, units, at }, walletKey(sale.saleId, "tank"));
  }

  async function act(sale, depot) {
    if (isNpcSale(sale)) {
      if (sale.state === S.RESERVED) return chargeNpc(sale, depot);
      if (sale.state === S.REFUNDING) return payerRefund(sale, sale.iskTotal);
      if (!depot) return refuse("DEPOT_NOT_FOUND", { permanent: true });
      if (sale.state === S.CHARGED) return deliver(sale, depot);
      return settleDelivered(sale, depot);
    }
    if (!depot) return refuse("DEPOT_NOT_FOUND", { permanent: true });
    if (sale.state === S.RESERVED) {
      if (depot.kind !== S.KIND_PLAYER || sale.buyerKind !== BUYER_PLAYER) {
        return refuse("DEPOT_KIND_UNSUPPORTED", { permanent: true });
      }
      const charge = await wallet(sale, depot, "charge", sale.buyerId, -sale.iskTotal, depot.ownerCharacterId);
      if (!charge || charge.ok !== true) return charge || refuse("WALLET_NO_RESULT");
      if (goneDepot(depot)) return refuse(DEPOT_GONE, { permanent: true, applied: true });
      if (sale.failReason === RESERVATION_EXPIRED) {
        return refuse(RESERVATION_EXPIRED, { permanent: true, applied: true });
      }
      return { ok: true, planNeeded: true };
    }
    if (sale.state === S.CHARGED) return deliver(sale, depot);
    if (sale.state === S.DELIVERED) return settleDelivered(sale, depot);
    return wallet(sale, depot, "refund", sale.buyerId, sale.iskTotal, depot.ownerCharacterId);
  }

  function chargedStep(sale, result, next) {
    if (sale.state === S.RESERVED) {
      if (result.ok === true || result.refused === true) return next;
      const applied = result.applied === true || sale.failReason === CHARGE_APPLIED;
      if (!applied && sale.failReason === RESERVATION_EXPIRED && next.to === S.RESERVED) {
        return { ...next, patch: { ...next.patch, failReason: RESERVATION_EXPIRED } };
      }
      if (!applied) return next;
      const patch = { ...next.patch, failReason: CHARGE_APPLIED };
      return { ...next, to: next.to === S.CANCELLED ? S.REFUNDING : next.to, patch };
    }
    if (sale.state !== S.CHARGED) return next;
    if (result.ok === true) return { ...next, patch: { ...next.patch, deliveredUnits: result.deliveredUnits } };
    const unknown = result.deliveredUnits === null || result.deliveredUnits === undefined;
    if (unknown && sale.failReason === DELIVERY_UNKNOWN) {
      const patch = { ...next.patch, failReason: DELIVERY_UNKNOWN };
      if (next.to !== S.REFUNDING) return { ...next, patch };
      return { ...next, to: S.CHARGED, held: true, patch: { ...patch, attempts: sale.attempts } };
    }
    if (next.to !== S.REFUNDING) return next;
    if (unknown) {
      return { ...next, to: S.CHARGED, stuck: "deliveryUnknown", patch: { ...next.patch, attempts: 0,
        failReason: DELIVERY_UNKNOWN, nextStepAt: next.patch.nextStepAt + C.retryBackoffMs } };
    }
    if (result.deliveredUnits > 0) {
      return { ...next, to: S.DELIVERED, patch: { ...next.patch, deliveredUnits: result.deliveredUnits } };
    }
    return next;
  }

  function record(sale, depot, result) {
    const at = now();
    return write("fuelDepots.step", (db) => {
      const base = machine.next(sale, { ...result, ok: result.ok === true, at });
      if (!base.ok) return base;
      const next = chargedStep(sale, result, base);
      const patch = result.ok === true && result.planNeeded && depot
        ? { ...next.patch, deliveryPlan: planDelivery(db, sale, depot) } : next.patch;
      const t = repo.transitionSaleInTx(db, { saleId: sale.saleId, expectedVersion: sale.version, from: sale.state,
        to: next.to, patch, at }, S.saleTransitionKey(sale.saleId, sale.state, sale.version));
      if (!t.ok) return t;
      if (!t.sale) return refuse("SALE_LOST");
      if (t.duplicate) return { ok: true, sale: t.sale, duplicate: true, stuck: null };
      if (isNpcSale(sale) && sale.state === S.CHARGED && t.sale.state === S.DELIVERED) {
        const c = creditTankInTx(db, t.sale, at);
        if (!c || c.ok !== true) return c || refuse("FUEL_TANK_NO_RESULT");
      }
      if (!FINAL_STATES.includes(t.sale.state) && !next.held) {
        const e = scheduler.enqueue(S.SALE_EVENT_TYPE, sale.saleId, t.sale.nextStepAt,
          { saleId: sale.saleId, version: t.sale.version },
          S.saleEventKey(sale.saleId, t.sale.state, t.sale.version), { tx: db });
        if (!e || e.ok !== true) return refuse(String((e && e.reason) || "ENQUEUE_FAILED"));
      }
      return { ok: true, sale: t.sale, duplicate: false, stuck: next.stuck || null, held: next.held === true };
    });
  }

  function afterRecord(before, depot, result, w) {
    if (!w.ok) {
      lastError = String(w.reason);
      log(`fuelDepots: sale ${before.saleId} ${before.state} write refused ${w.reason}; the next step retries`);
      return;
    }
    if (w.duplicate) return;
    const s = w.sale;
    if (result.ok !== true) {
      counters.stepFailures += 1;
      lastError = String(result.reason || "STEP_FAILED");
      if (s.state === before.state) count("fuelDepots.steps.retry", 1);
    }
    if (w.stuck) {
      counters.stuck += 1;
      if (w.stuck === "payoutStuck") count("fuelDepots.payoutStuck", 1);
      else if (w.stuck === "refundStuck") count("fuelDepots.refundStuck", 1);
      log(`fuelDepots: sale ${s.saleId} ${s.state} stuck (${w.stuck}) ${s.failReason || ""}`);
    }
    if (w.held) {
      counters.held += 1;
      log(`fuelDepots: sale ${s.saleId} ${s.state} held (${s.failReason}); the sweep resumes it once its receipts read`);
    }
    if (s.state === S.DONE) {
      counters.done += 1;
      count("fuelDepots.sales.done", 1);
      count("fuelDepots.units", settledUnits(s));
      count("fuelDepots.isk", settledIsk(s));
      log(`fuelDepots: sale ${s.saleId} DONE units=${s.units} isk=${s.iskTotal} depot=${s.depotId}`);
    } else if (s.state === S.CANCELLED) {
      noteCancelled(s);
    }
    if (FINAL_STATES.includes(s.state)) emitSettled(s, depot);
  }

  function noteCancelled(s) {
    counters.cancelled += 1;
    count("fuelDepots.sales.cancelled", 1);
    log(`fuelDepots: sale ${s.saleId} CANCELLED ${s.failReason || ""}`);
  }

  async function runStepInner(saleId) {
    const r = readSaleAndDepot(saleId);
    if (!r.ok) return r;
    const sale = r.sale;
    if (!sale || !STEP_STATES.includes(sale.state)) return { ok: true, state: sale ? sale.state : null };
    let result;
    try {
      result = await act(sale, r.depot);
    } catch (err) {
      result = refuse("STEP_THREW", { detail: messageOf(err), permanent: false });
    }
    if (!result || typeof result !== "object") result = refuse("STEP_NO_RESULT", { permanent: false });
    const w = record(sale, r.depot, result);
    afterRecord(sale, r.depot, result, w);
    return w.ok ? { ok: true, state: w.sale.state } : w;
  }

  function runStep(saleId) {
    if (inFlight.has(saleId)) return inFlight.get(saleId);
    const p = runStepInner(saleId).catch((err) => {
      lastError = messageOf(err);
      log(`fuelDepots: sale ${saleId} step threw - ${lastError}`);
      return refuse("STEP_THREW");
    }).finally(() => inFlight.delete(saleId));
    inFlight.set(saleId, p);
    return p;
  }

  function onSaleStep(ev) {
    try {
      const p = ev && ev.payload;
      if (!p || typeof p.saleId !== "string" || !isId(p.version)) {
        return { ok: false, reason: "FUEL_DEPOT_PAYLOAD_INVALID", permanent: true };
      }
      if (stopped) return { ok: false, reason: "FUEL_DEPOTS_STOPPED" };
      const defer = { ok: false, reason: "FUEL_DEPOT_STEP_RUNNING", deferUntil: now() + C.retryBackoffMs };
      if (inFlight.has(p.saleId)) return defer;
      const r = read("fuelDepots.stepRead", (db) => repo.getSaleInTx(db, p.saleId));
      if (!r.ok) return { ok: false, reason: String(r.reason) };
      const sale = r.sale;
      if (!sale || !STEP_STATES.includes(sale.state) || sale.version !== p.version) {
        return { ok: true, outcome: "STALE" };
      }
      runStep(p.saleId);
      return defer;
    } catch (err) {
      return { ok: false, reason: `FUEL_DEPOT_STEP_FAILED: ${messageOf(err)}` };
    }
  }

  const sweepSlot = (at) => (Math.floor(at / C.sweepIntervalMs) + 1) * C.sweepIntervalMs;

  function sweepSpec(at) {
    const dueAt = sweepSlot(at);
    return { eventType: S.SWEEP_EVENT_TYPE, aggregateId: S.SWEEP_AGGREGATE_ID, dueAt, payload: {},
      idempotencyKey: S.sweepKey(dueAt) };
  }

  function scheduleSweep(at) {
    const n = sweepSpec(at);
    try {
      const r = scheduler.enqueue(n.eventType, n.aggregateId, n.dueAt, n.payload, n.idempotencyKey);
      return r && r.ok === true ? { ok: true, dueAt: n.dueAt, duplicate: r.duplicate === true }
        : refuse(String((r && r.reason) || "ENQUEUE_FAILED"));
    } catch (err) {
      return refuse("ENQUEUE_FAILED", { detail: messageOf(err) });
    }
  }

  function receiptsReadable(sale) {
    if (!Array.isArray(sale.deliveryPlan)) return true;
    for (const line of sale.deliveryPlan) {
      if (seamCall("readReceipt", lineKey(sale, line)).ok !== true) return false;
    }
    return true;
  }

  function stepEventOf(sale) {
    const f = call(() => scheduler.findByKey(S.saleEventKey(sale.saleId, sale.state, sale.version)), null);
    if (!f || f.ok !== true) return EVENT_UNKNOWN;
    if (f.found !== true) return EVENT_MISSING;
    return LIVE_EVENT_STATES.includes(f.event && f.event.state) ? EVENT_LIVE : EVENT_DEAD;
  }

  function sweepCandidate(sale, at) {
    if (inFlight.has(sale.saleId)) return null;
    const event = stepEventOf(sale);
    if (event !== EVENT_MISSING && event !== EVENT_DEAD) return null;
    if (sale.state === S.CHARGED && sale.failReason === DELIVERY_UNKNOWN && !receiptsReadable(sale)) return null;
    const stale = sale.state === S.RESERVED && sale.failReason !== CHARGE_APPLIED
      && at - sale.createdAt > C.quoteTtlMs;
    const npc = isNpcSale(sale);
    const expire = stale && npc && npcChargeOf(sale).applied === false;
    return { sale, revive: event === EVENT_DEAD, expire, markExpired: stale && !npc };
  }

  function expireOneInTx(tx, sale, at) {
    if (inFlight.has(sale.saleId)) return refuse("FUEL_DEPOT_STEP_RUNNING");
    const t = repo.transitionSaleInTx(tx, { saleId: sale.saleId, expectedVersion: sale.version, from: S.RESERVED,
      to: S.CANCELLED, patch: { attempts: 0, nextStepAt: at, failReason: RESERVATION_EXPIRED }, at },
    S.saleExpireKey(sale.saleId, sale.version));
    if (!t.ok) return t;
    if (!t.sale) return refuse("SALE_LOST");
    if (t.duplicate) return { ok: true, resumed: false, expired: null };
    const d = repo.getDepotInTx(tx, sale.depotId);
    return { ok: true, resumed: false, expired: { sale: t.sale, depot: d.ok ? d.depot : null } };
  }

  function resumeOneInTx(tx, c, at) {
    const sale = c.sale;
    if (c.expire) return expireOneInTx(tx, sale, at);
    let version = sale.version;
    if (c.revive || c.markExpired) {
      const patch = c.markExpired ? { nextStepAt: at, failReason: RESERVATION_EXPIRED } : { nextStepAt: at };
      const t = repo.transitionSaleInTx(tx, { saleId: sale.saleId, expectedVersion: version, from: sale.state,
        to: sale.state, patch, at }, S.saleReviveKey(sale.saleId, sale.state, version));
      if (!t.ok || !t.sale || t.duplicate) return t.ok ? refuse("REVIVE_DUPLICATE") : t;
      version = t.sale.version;
    }
    const e = scheduler.enqueue(S.SALE_EVENT_TYPE, sale.saleId, at, { saleId: sale.saleId, version },
      S.saleEventKey(sale.saleId, sale.state, version), { tx, chained: true });
    if (!e || e.ok !== true) return refuse(String((e && e.reason) || "ENQUEUE_FAILED"));
    return { ok: true, resumed: e.duplicate !== true };
  }

  function resumeInTx(tx, candidates, at) {
    const resumed = [];
    const revived = [];
    const expired = [];
    const refused = [];
    for (const c of candidates) {
      let r;
      try {
        r = resumeOneInTx(tx, c, at);
      } catch (err) {
        r = refuse("RESUME_THREW", { detail: messageOf(err) });
      }
      if (r.ok !== true) refused.push(`${c.sale.saleId}:${r.reason}`);
      else if (r.expired) expired.push(r.expired);
      else if (r.resumed) {
        resumed.push(c.sale.saleId);
        if (c.revive) revived.push(c.sale.saleId);
      }
    }
    return { ok: true, resumed, revived, expired, refused };
  }

  function afterSweep(v) {
    if (!v) return;
    if (Array.isArray(v.resumed) && v.resumed.length > 0) {
      const revived = Array.isArray(v.revived) ? v.revived.length : 0;
      counters.resumed += v.resumed.length;
      counters.revived += revived;
      log(`fuelDepots: sweep resumed ${v.resumed.length} sale(s) without a step, ${revived} revived after an ended `
        + `step event (revived since start ${counters.revived}): ${v.resumed.join(",")}`);
    }
    if (Array.isArray(v.expired)) {
      for (const x of v.expired) {
        counters.expired += 1;
        noteCancelled(x.sale);
        emitSettled(x.sale, x.depot);
      }
    }
    if (Array.isArray(v.refused) && v.refused.length > 0) {
      counters.resumeRefused += v.refused.length;
      lastError = v.refused[0];
      log(`fuelDepots: sweep could not resume ${v.refused.length} sale(s): ${v.refused.join(",")}`);
    }
  }

  function sweepDepots(at) {
    const page = read("fuelDepots.sweepDepots", (db) => repo.listLiveDepotsAfterInTx(db, depotCursor,
      C.sweepPageSize));
    if (!page.ok) return page;
    depotCursor = page.truncated && page.depots.length > 0 ? page.depots[page.depots.length - 1].depotId : 0;
    for (const depot of page.depots) {
      if (depot.anchorKind !== ANCHOR_MOBILE_DEPOT) continue;
      const d = depotItem(depot.anchorId);
      if (!d.ok) {
        if (d.reason === DEPOT_GONE) setDepotState(depot, S.CLOSED, CLOSE_GONE, at);
        continue;
      }
      if (d.depot.systemId !== depot.systemId) {
        setDepotState(depot, S.CLOSED, CLOSE_GONE, at);
        continue;
      }
      const usable = d.depot.active === true && d.depot.reinforced !== true;
      if (depot.state === S.OPEN && !usable) setDepotState(depot, S.PAUSED, null, at);
      else if (depot.state === S.PAUSED && usable) setDepotState(depot, S.OPEN, null, at);
    }
    return { ok: true };
  }

  function moveKeysOf(sale) {
    if (!Array.isArray(sale.deliveryPlan)) return [];
    return sale.deliveryPlan.map((line) => lineKey(sale, line));
  }

  function pruneSales(at) {
    const before = at - C.saleRetentionMs;
    if (before <= 0) return { ok: true };
    const page = read("fuelDepots.pruneRead", (db) => repo.listClosedSalesBeforeInTx(db, before, prunePageSize));
    if (!page.ok || page.sales.length === 0) return page;
    const keys = page.sales.flatMap(moveKeysOf);
    if (keys.length > 0) {
      const r = seamCall("retireReceipts", keys);
      if (!r.ok) return r;
      counters.receiptsRetired += r.removed;
    }
    const d = write("fuelDepots.prune", (db) => pruneTrailsInTx(db, page.sales.map((s) => s.saleId), at));
    if (!d.ok) return d;
    counters.salesPruned += d.deleted;
    counters.saleJournalPruned += d.journalDeleted;
    counters.saleEventsPruned += d.eventsDeleted;
    return d;
  }

  function pruneTrailsInTx(tx, saleIds, at) {
    let budget = txRows;
    let deleted = 0;
    let journalDeleted = 0;
    let eventsDeleted = 0;
    for (const saleId of saleIds) {
      if (budget < ROWS_PER_PRUNED_SALE) break;
      const j = repo.purgeSaleJournalInTx(tx, saleId, budget - 2);
      if (!j.ok) return j;
      budget -= j.deleted;
      journalDeleted += j.deleted;
      if (j.more) break;
      const limit = budget - 1;
      const e = scheduler.purgeDone({ eventType: S.SALE_EVENT_TYPE, ...S.saleKeyRange(saleId),
        finishedBefore: at + 1, limit }, { tx });
      if (!e || e.ok !== true) return refuse(String((e && e.reason) || "PURGE_FAILED"));
      budget -= e.deleted;
      eventsDeleted += e.deleted;
      if (e.deleted >= limit) break;
      const r = repo.deleteClosedSalesInTx(tx, [saleId]);
      if (!r.ok) return r;
      budget -= r.deleted;
      deleted += r.deleted;
    }
    return { ok: true, deleted, journalDeleted, eventsDeleted };
  }

  function pruneTanks() {
    const fuel = call(() => getFuel(), null);
    if (!fuel || typeof fuel.pruneOrphanTanksInTx !== "function") return { ok: true };
    const r = write("fuelDepots.pruneTanks", (db) => fuel.pruneOrphanTanksInTx(db, { after: tankCursor,
      limit: prunePageSize }));
    if (!r.ok) return r;
    tankCursor = r.next;
    counters.tanksPruned += r.deleted;
    return r;
  }

  function sweepPart(label, fn) {
    let r;
    try {
      r = fn();
    } catch (err) {
      r = refuse("SWEEP_THREW", { detail: messageOf(err) });
    }
    if (!r || r.ok !== true) {
      lastError = `${label}:${String((r && r.reason) || "NO_RESULT")}`;
      log(`fuelDepots: sweep ${label} skipped (${String((r && r.reason) || "no result")}); the next sweep retries`);
    }
  }

  function onSweep(ev, hctx) {
    try {
      const at = hctx && isTime(hctx.anchorAt) ? hctx.anchorAt : ev.dueAt;
      const reschedule = sweepSpec(at);
      if (stopped) return { ok: true, outcome: "FUEL_DEPOTS_STOPPED", reschedule };
      const stepAt = now();
      sweepPart("depots", () => sweepDepots(stepAt));
      sweepPart("retention", () => pruneSales(stepAt));
      sweepPart("tanks", pruneTanks);
      const page = read("fuelDepots.sweepRead", (db) => repo.listOpenDueSalesAfterInTx(db, stepAt, sweepCursor,
        resumePageSize));
      if (!page.ok) return { ok: false, reason: String(page.reason) };
      sweepCursor = page.truncated && page.sales.length > 0 ? page.sales[page.sales.length - 1].saleId : "";
      const ready = page.sales.map((sale) => sweepCandidate(sale, stepAt)).filter((c) => c !== null);
      if (ready.length === 0) return { ok: true, outcome: "SWEPT", reschedule };
      return { ok: true, outcome: "SWEPT", reschedule, effect: (tx) => resumeInTx(tx, ready, stepAt),
        onCommitted: afterSweep };
    } catch (err) {
      return { ok: false, reason: `FUEL_DEPOT_SWEEP_FAILED: ${messageOf(err)}` };
    }
  }

  function idle() {
    return Promise.all([...inFlight.values()]).then(() => undefined);
  }

  function getStatus() {
    return Object.freeze({ state: stopped ? "stopped" : "running", fuelOn: fuelOn(), quotesOpen: quotes.size(),
      stepsInFlight: inFlight.size, listeners: listeners.size, ...counters, lastError });
  }

  return Object.freeze({ openDepot, setPrice, closeDepot, quote, confirm, viewForCharacter, ownerView,
    describeItem, pilotSystemOf, listOpenNear, planStopBuyInTx, noteStranded, planFactionBuysInTx, clearStranded,
    pendingReserveBuysInTx, onSaleSettled,
    onSaleStep, onSweep, scheduleSweep,
    runStep, idle, getStatus, isStopped: () => stopped,
    stop() {
      stopped = true;
      quotes.clear();
      listeners.clear();
    } });
}

module.exports = { createFuelDepotsService, DESCRIPTIONS };
