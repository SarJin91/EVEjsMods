"use strict";

const { EARN } = require("./earnings");
const { hullClassOf, isRookieHull } = require("./data/hullPools");
const { ECON_HULL_CLASSES } = require("./corps/schema");

const SOURCE = Object.freeze({ NONE: "NONE", WALLET: "WALLET", CORP: "CORP", WALLET_DOWNGRADE: "WALLET_DOWNGRADE",
  ROOKIE: "ROOKIE" });
const CORP_UNPAID = Object.freeze(["NONE", "UNPAID"]);

const iskOf = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);

function costOf(costs, typeId) {
  const cls = hullClassOf(typeId);
  return cls >= 1 && cls <= ECON_HULL_CLASSES ? { k: cls - 1, cost: iskOf(costs[cls - 1]) } : null;
}

function walletIncome({ kind, bandIdx, economy, taxPermille, incomePermille, mine, mineIncomePermille, isk, maxIsk }) {
  const base = iskOf(isk);
  const gross = kind === EARN.ACTIVITY ? iskOf(economy.iskPerActivity[bandIdx])
    : kind === EARN.TRADE ? iskOf(economy.iskPerTrade) : 0;
  if (gross === 0) return { isk: base, income: 0, capped: 0 };
  const net = gross - Math.floor((gross * iskOf(taxPermille)) / 1000);
  const kept = Math.floor((net * iskOf(incomePermille)) / 1000);
  const share = mine === true && kind === EARN.ACTIVITY
    ? Math.floor((kept * iskOf(mineIncomePermille)) / 1000)
    : kept;
  const income = Math.min(share, Math.max(0, iskOf(maxIsk) - base));
  return { isk: base + income, income, capped: share - income };
}

function walletReship({ wallet, wantedTypeId, pool, hullIskCost, corpPick }) {
  const isk = iskOf(wallet);
  const want = costOf(hullIskCost, wantedTypeId);
  if (!want) return { typeId: wantedTypeId, walletPaid: 0, source: SOURCE.NONE, corp: null };
  if (isk >= want.cost) return { typeId: wantedTypeId, walletPaid: want.cost, source: SOURCE.WALLET, corp: null };
  const corp = typeof corpPick === "function" ? corpPick() : null;
  if (corp && !CORP_UNPAID.includes(corp.source)) {
    return { typeId: corp.typeId, walletPaid: 0, source: SOURCE.CORP, corp };
  }
  let best = null;
  for (const typeId of Array.isArray(pool) ? pool : []) {
    const c = costOf(hullIskCost, typeId);
    if (!c || c.cost >= want.cost || c.cost > isk) continue;
    if (best === null || c.cost > best.cost) best = { typeId, cost: c.cost };
  }
  if (best) return { typeId: best.typeId, walletPaid: best.cost, source: SOURCE.WALLET_DOWNGRADE, corp };
  return { typeId: 0, walletPaid: 0, source: SOURCE.ROOKIE, corp };
}

function brokeFloorOf(hullIskCost) {
  let min = 0;
  for (const c of Array.isArray(hullIskCost) ? hullIskCost : []) if (iskOf(c) > 0 && (min === 0 || c < min)) min = c;
  return min;
}

const isBroke = (isk, shipTypeId, floor) => floor > 0 && isRookieHull(shipTypeId) && iskOf(isk) < floor;

module.exports = { SOURCE, walletIncome, walletReship, brokeFloorOf, isBroke };
