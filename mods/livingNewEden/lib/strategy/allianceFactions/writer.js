"use strict";

const S = require("./schema");
const { createBindingRepository } = require("./repository");
const { MINERAL_KEYS, splitBasket } = require("./minerals");

const COUNTER_NAMES = Object.freeze(["sweepIsk", "sweepRu", "levyHulls", "refundIsk", "returnedEscrowIsk",
  "forfeitEscrowIsk", "forfeitEscrowHulls", "forfeitHulls", "deliveredMinerals", "lostMinerals"]);

const OUTCOME = Object.freeze({ CREDITED: "CREDITED", RETURNED: "RETURNED", FORFEIT: "FORFEIT" });
const OUTCOMES = Object.freeze(Object.values(OUTCOME));
const ESCROW_GROUPS = Object.freeze(["frigate", "destroyer", "cruiser", "battlecruiser", "battleship"]);
const ITEM_ROWS = 28;
const PERMILLE = 1000;
const HQ_REFUSALS = Object.freeze(["STATION_DESTROYED", "ROW_NOT_FOUND", "STOCK_CAP", "STOCK_ITEMS_LIMIT"]);
const ACTIVE = "ACTIVE";

const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isHulls = (h) => Array.isArray(h) && h.length === ESCROW_GROUPS.length && h.every(isCount);
const sumOf = (h) => h.reduce((s, n) => s + n, 0);
const mineralsOf = (v) => (isCount(v) ? v : 0);
const refusalOf = (r) => (r && r.reason === "APPLY_REFUSED" && r.refusal ? r.refusal : r);
const permilleOf = (v, p) => Math.floor(v / PERMILLE) * p + Math.floor(((v % PERMILLE) * p) / PERMILLE);

function call(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function validRow(r) {
  return r && Number.isSafeInteger(r.allianceId) && r.allianceId > 0 && typeof r.state === "string"
    && isCount(r.isk) && isCount(r.factionId) && isCount(r.factionGen) && isCount(r.escrowIsk)
    && isHulls(r.escrowHulls) && isCount(r.escrowSeq) && isCount(r.refundGen)
    && (r.escrowMinerals === undefined || isCount(r.escrowMinerals));
}

function createFactionWriter(deps) {
  const { journal, strategy, config } = deps;
  const cfg = config.strategy.allianceFactions;
  const bindings = createBindingRepository({ journal });
  const telemetry = deps.telemetry || null;
  const counters = Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]));
  let stopped = false;
  let writes = 0;
  let lastRows = 0;

  const getter = (fn) => (typeof fn === "function" ? call(fn, null) : null);
  const treasury = () => getter(deps.getTreasury);
  const stationRepo = () => {
    const st = getter(deps.getStations);
    return st && st.repository && typeof st.repository.applyStockChange === "function" ? st.repository : null;
  };

  function metric(kind, name, v) {
    if (!telemetry || typeof telemetry[kind] !== "function") return;
    call(() => telemetry[kind](name, v), null);
  }

  function bump(name, n) {
    if (!(n > 0) || !Object.prototype.hasOwnProperty.call(counters, name)) return;
    counters[name] += n;
    metric("count", `strategy.allianceFactions.${name}`, n);
  }

  function treasuryOn() {
    const t = treasury();
    return Boolean(t) && call(() => t.getMode(), "off") === "run";
  }

  const changesOf = (tx) => Number(tx.prepare("SELECT total_changes()").pluck().get());

  function hqLive(tx, b) {
    const repo = stationRepo();
    if (!repo || !(b.homeSystemId > 0)) return null;
    const stationId = S.hqStationId(b.factionId, b.homeSystemId, b.gen);
    const got = repo.getStation(tx, stationId);
    if (!got || got.ok !== true || !got.record || got.record.state === "DESTROYED") return null;
    return stationId;
  }

  function plan(tx, row, at) {
    const hulls = row.escrowHulls.slice();
    const minerals = mineralsOf(row.escrowMinerals);
    const base = { allianceId: row.allianceId, seq: row.escrowSeq, isk: row.escrowIsk, hulls, minerals };
    if (row.state !== ACTIVE) return { ok: true, payload: { ...base, outcome: OUTCOME.FORFEIT } };
    const got = row.factionId > 0 ? bindings.getInTx(tx, row.factionId) : null;
    const b = got && got.ok ? got.binding : null;
    if (!b || b.state !== S.STATE.ACTIVE || b.allianceId !== row.allianceId || b.gen !== row.factionGen
      || !(b.gen > 0)) {
      return { ok: true, payload: { ...base, outcome: OUTCOME.RETURNED } };
    }
    const fr = strategy.repository.getFaction(tx, b.factionId);
    if (!fr.ok) return fr;
    const max = strategy.repository.limits.maxResourceUnits;
    const room = fr.record ? Math.max(0, max - fr.record.resourceUnits) : 0;
    const ru = Math.min(room, Math.floor(permilleOf(row.escrowIsk, cfg.ruPermille) / cfg.iskPerResourceUnit));
    const stationId = sumOf(hulls) + minerals > 0 ? hqLive(tx, b) : null;
    return { ok: true, binding: b, faction: fr.record, payload: { ...base, outcome: OUTCOME.CREDITED,
      factionId: b.factionId, gen: b.gen, ru, treasuryIsk: row.escrowIsk - ru * cfg.iskPerResourceUnit,
      hq: stationId, at } };
  }

  function credit(inner, p, b, faction, key) {
    if (p.ru > 0) {
      const f = strategy.repository.applyFactionChange(inner, { factionId: p.factionId,
        expectedVersion: faction.version, key: `${key}:faction`, reason: "ALLIANCE_SWEEP", at: p.at,
        deltas: { resourceUnits: p.ru } });
      if (!f.ok) return f;
    }
    if (p.treasuryIsk > 0) {
      const t = treasury();
      const sd = t.seedAllianceInTx(inner, p.factionId, p.at);
      if (!sd.ok) return sd;
      const c = t.creditIncomeInTx(inner, { factionId: p.factionId, isk: p.treasuryIsk, at: p.at }, `${key}:treasury`);
      if (!c.ok) return c;
      const u = bindings.applyInTx(inner, { factionId: p.factionId, expectedVersion: b.version,
        patch: { sweptIsk: Math.min(S.ISK_MAX, b.sweptIsk + p.treasuryIsk) } }, `${key}:binding`);
      if (!u.ok) return u;
    }
    const n = sumOf(p.hulls);
    const m = mineralsOf(p.minerals);
    const lost = { ok: true, delivered: 0, lost: n, deliveredMinerals: 0, lostMinerals: m };
    if (n + m === 0) return { ok: true, delivered: 0, lost: 0, deliveredMinerals: 0, lostMinerals: 0 };
    if (p.hq === null) return lost;
    const deltas = [];
    for (let k = 0; k < ESCROW_GROUPS.length; k += 1) {
      if (p.hulls[k] > 0) deltas.push({ itemKind: "hull", itemKey: `group:${ESCROW_GROUPS[k]}`, delta: p.hulls[k] });
    }
    const split = splitBasket(m);
    for (const k of MINERAL_KEYS) if (split[k] > 0) deltas.push({ itemKind: "mineral", itemKey: k, delta: split[k] });
    const s = stationRepo().applyStockChange(inner, { stationId: p.hq, key: `${key}:hq`, reason: "ALLIANCE_LEVY",
      at: p.at, deltas });
    if (s.ok) return { ok: true, delivered: n, lost: 0, deliveredMinerals: m, lostMinerals: 0 };
    if (HQ_REFUSALS.includes(s.reason)) return lost;
    return s;
  }

  function settleEscrow(tx, row, at, stats) {
    const key = S.KEY.sweep(row.allianceId, row.escrowSeq);
    const found = journal.findByKey(tx, key);
    if (!found.ok) return found;
    if (found.found) {
      const p = found.entry.payload || {};
      if (!OUTCOMES.includes(p.outcome) || !isCount(p.isk) || !isHulls(p.hulls)
        || (p.minerals !== undefined && !isCount(p.minerals))) {
        return { ok: false, reason: "SWEEP_PAYLOAD_INVALID", detail: key };
      }
      return { ok: true, entry: { allianceId: row.allianceId, seq: row.escrowSeq, isk: p.isk, hulls: p.hulls,
        minerals: mineralsOf(p.minerals), outcome: p.outcome } };
    }
    const pl = plan(tx, row, at);
    if (!pl.ok) return pl;
    const p = pl.payload;
    let moved = { delivered: 0, lost: 0, deliveredMinerals: 0, lostMinerals: 0 };
    const r = journal.applyOnce(tx, { key, aggregate: { type: "alliance_escrow", id: row.allianceId },
      eventType: "ALLIANCE_ESCROW_SETTLED", payload: p }, (inner) => {
      if (p.outcome !== OUTCOME.CREDITED) return { ok: true };
      const c = credit(inner, p, pl.binding, pl.faction, key);
      if (c.ok) moved = c;
      return c;
    });
    if (!r.ok) return refusalOf(r);
    const n = sumOf(p.hulls);
    if (!r.duplicate) {
      if (p.outcome === OUTCOME.CREDITED) {
        stats.sweepIsk += p.isk;
        stats.sweepRu += p.ru;
        stats.levyHulls += moved.delivered;
        stats.forfeitHulls += moved.lost;
        stats.deliveredMinerals += moved.deliveredMinerals;
        stats.lostMinerals += moved.lostMinerals;
      } else {
        if (p.outcome === OUTCOME.RETURNED) stats.returnedEscrowIsk += p.isk;
        else stats.forfeitEscrowIsk += p.isk;
        stats.forfeitEscrowHulls += n;
        stats.lostMinerals += p.minerals;
      }
    }
    return { ok: true, entry: { allianceId: row.allianceId, seq: row.escrowSeq, isk: p.isk, hulls: p.hulls,
      minerals: p.minerals, outcome: p.outcome } };
  }

  function confirmRefund(tx, row, stats) {
    const got = bindings.getInTx(tx, row.factionId);
    const b = got && got.ok ? got.binding : null;
    if (!b || b.refundState !== S.REFUND.PENDING || b.gen !== row.refundGen || b.allianceId !== row.allianceId
      || row.state !== ACTIVE) {
      return { ok: true, done: false };
    }
    const u = bindings.applyInTx(tx, { factionId: b.factionId, expectedVersion: b.version,
      patch: { refundState: S.REFUND.DONE } }, S.KEY.refund(b.factionId, b.gen));
    if (!u.ok) return u;
    if (!u.duplicate) stats.refundIsk += b.refundIsk;
    return { ok: true, done: !u.duplicate };
  }

  function writeInTx(tx, input) {
    if (stopped) return { ok: false, reason: "WRITER_STOPPED" };
    if (!treasuryOn()) return { ok: false, reason: "TREASURY_OFF" };
    if (!input || !Array.isArray(input.alliances) || !isCount(input.at) || !isCount(input.rowBudget)) {
      return { ok: false, reason: "INVALID_INPUT" };
    }
    const start = changesOf(tx);
    const stats = Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]));
    const settled = [];
    const refundsDone = [];
    const deferred = [];
    for (const row of input.alliances) {
      if (!validRow(row)) return { ok: false, reason: "INVALID_INPUT", detail: "alliances" };
      const escrow = row.escrowIsk > 0 || sumOf(row.escrowHulls) > 0 || mineralsOf(row.escrowMinerals) > 0;
      const refund = row.factionId > 0 && row.refundGen > 0 && row.refundGen === row.factionGen;
      if (!escrow && !refund) continue;
      if (changesOf(tx) - start + ITEM_ROWS > input.rowBudget) {
        deferred.push(row.allianceId);
        continue;
      }
      if (escrow) {
        const e = settleEscrow(tx, row, input.at, stats);
        if (!e.ok) return e;
        settled.push(Object.freeze(e.entry));
      }
      if (refund) {
        const d = confirmRefund(tx, row, stats);
        if (!d.ok) return d;
        if (d.done) refundsDone.push(row.factionId);
      }
    }
    return { ok: true, settled, refundsDone, deferred, rows: changesOf(tx) - start, stats };
  }

  function committed(result) {
    if (!result || result.ok !== true) return;
    writes += 1;
    lastRows = result.rows;
    for (const n of COUNTER_NAMES) bump(n, result.stats[n]);
    metric("observe", "strategy.allianceFactions.writerRows", result.rows);
  }

  return Object.freeze({
    writeInTx,
    committed,
    status: () => Object.freeze({ active: !stopped && treasuryOn(), itemRows: ITEM_ROWS, writes, lastRows,
      counters: Object.freeze({ ...counters }) }),
    stop() {
      stopped = true;
    },
  });
}

module.exports = { createFactionWriter, COUNTER_NAMES, OUTCOME, ESCROW_GROUPS, ITEM_ROWS };
