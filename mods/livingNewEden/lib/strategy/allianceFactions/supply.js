"use strict";

const { DESTROYED_STATION_STATE } = require("../../stations/schema");
const S = require("./schema");
const { MINERAL_KEYS, splitBasket, basketCostIsk } = require("./minerals");

const MINERAL_KIND = "mineral";
const REASON = "ALLIANCE_MINERAL_BUY";

function qtyWithin(want, cfg) {
  const cost = (q) => basketCostIsk(q, cfg.markupPermille);
  const isk = cost(want);
  if (isk <= cfg.maxIskPerCheck) return { qty: want, isk };
  let lo = 0;
  let hi = Math.min(want, Math.floor((want * cfg.maxIskPerCheck) / isk) + 1);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (cost(mid) <= cfg.maxIskPerCheck) lo = mid;
    else hi = mid - 1;
  }
  return { qty: lo, isk: cost(lo) };
}

function createMineralSupply(deps) {
  const { journal, runTx, cfg } = deps;
  const stationRepo = typeof deps.stationRepo === "function" ? deps.stationRepo : () => null;
  const treasury = typeof deps.treasury === "function" ? deps.treasury : () => null;
  const bump = typeof deps.bump === "function" ? deps.bump : () => {};

  function haveOf(repo, db, stationId) {
    const st = repo.getStock(db, stationId);
    if (!st || st.ok !== true) return st || { ok: false, reason: "NO_RESULT" };
    let have = 0;
    for (const item of st.items) {
      if (item.itemKind === MINERAL_KIND && MINERAL_KEYS.includes(item.itemKey)) have += item.quantity;
    }
    return { ok: true, have };
  }

  function buyTx(db, b, now, repo, t) {
    const stationId = S.hqStationId(b.factionId, b.homeSystemId, b.gen);
    const got = repo.getStation(db, stationId);
    if (!got || got.ok !== true) return got || { ok: false, reason: "NO_RESULT" };
    if (!got.record || got.record.state === DESTROYED_STATION_STATE) return { ok: true, reason: "NO_HQ" };
    const key = S.KEY.buy(b.factionId, b.gen, Math.floor(now / cfg.intervalMs));
    const seen = journal.findByKey(db, `${key}:isk`);
    if (!seen.ok) return seen;
    if (seen.found) return { ok: true, reason: "DUPLICATE" };
    const h = haveOf(repo, db, stationId);
    if (!h.ok) return h;
    if (h.have >= cfg.targetUnits) return { ok: true, reason: "STOCKED" };
    const { qty, isk } = qtyWithin(Math.min(cfg.targetUnits - h.have, cfg.maxUnitsPerCheck), cfg);
    if (!(qty > 0) || !(isk > 0)) return { ok: true, reason: "ISK_CAP" };
    const acc = t.readMercAccountInDb(db, b.factionId);
    if (!acc || acc.ok !== true) return acc || { ok: false, reason: "NO_RESULT" };
    if (acc.mode !== "ready") return { ok: false, reason: "TREASURY_OFF" };
    if (acc.balanceIsk - isk < cfg.minTreasuryIsk) return { ok: true, reason: "TREASURY_FLOOR" };
    const paid = t.chargeTradeOutInTx(db, { factionId: b.factionId, isk, at: now }, `${key}:isk`);
    if (!paid || paid.ok !== true) return paid || { ok: false, reason: "NO_RESULT" };
    const split = splitBasket(qty);
    const deltas = MINERAL_KEYS.filter((k) => split[k] > 0)
      .map((k) => ({ itemKind: MINERAL_KIND, itemKey: k, delta: split[k] }));
    const s = repo.applyStockChange(db, { stationId, key: `${key}:stock`, reason: REASON, at: now, deltas });
    if (!s || s.ok !== true) return s || { ok: false, reason: "NO_RESULT" };
    return { ok: true, bought: qty, isk };
  }

  function step(b, now) {
    if (cfg.enabled !== true || !(cfg.targetUnits > 0)) return { ok: true, reason: "OFF" };
    if (!b || !(b.homeSystemId > 0) || !(b.gen > 0)) return { ok: true, reason: "NO_HQ" };
    const repo = stationRepo();
    const t = treasury();
    if (!repo || typeof repo.getStock !== "function" || !t || typeof t.chargeTradeOutInTx !== "function"
      || typeof t.readMercAccountInDb !== "function") {
      return { ok: true, reason: "UNAVAILABLE" };
    }
    const r = runTx("mineralBuy", (db) => buyTx(db, b, now, repo, t));
    if (!r || r.ok !== true) {
      bump("mineralBuyRefused");
      return r || { ok: false, reason: "NO_RESULT" };
    }
    if (r.bought > 0) {
      bump("mineralBuys");
      bump("mineralBuyIsk", r.isk);
    }
    return r;
  }

  return Object.freeze({ step });
}

module.exports = { createMineralSupply, qtyWithin };
