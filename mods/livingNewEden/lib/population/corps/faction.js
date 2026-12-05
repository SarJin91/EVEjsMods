"use strict";

const { BANDS } = require("../schema");
const { hullClassOf } = require("../data/hullPools");
const { GOAL, ECON_HULL_CLASSES } = require("./schema");

const ORE_FIELDS = Object.freeze(["oreHs", "oreLs", "oreNs"]);

function goalOf(code) {
  return Number.isSafeInteger(code) && code >= GOAL.GROW && code <= GOAL.WAR ? code : GOAL.GROW;
}

function hullsTotal(hulls) {
  let n = 0;
  for (let k = 0; k < ECON_HULL_CLASSES; k += 1) n += hulls[k];
  return n;
}

function hullsPerMemberPermille(hulls, members) {
  return members > 0 ? Math.floor((hullsTotal(hulls) * 1000) / members) : 0;
}

function nextGoal(goal, isk, hulls, members, F, atWar) {
  if (atWar === true) return GOAL.WAR;
  if (goal === GOAL.WAR) return nextGoal(GOAL.GROW, isk, hulls, members, F, false);
  if (!(members > 0)) return goal;
  const hpm = hullsPerMemberPermille(hulls, members);
  if (goal === GOAL.GROW) {
    if (hpm < F.rearmBelowPermille) return GOAL.REARM;
    if (isk > F.stockpileAboveIsk && hpm >= F.rearmDonePermille) return GOAL.STOCKPILE;
    return goal;
  }
  if (goal === GOAL.REARM) return hpm >= F.rearmDonePermille ? GOAL.GROW : goal;
  if (goal === GOAL.STOCKPILE) {
    return isk < Math.floor((F.stockpileAboveIsk * F.stockpileExitPermille) / 1000) ? GOAL.GROW : goal;
  }
  return goal;
}

function levyOf(hulls, members, goal, terms, F, classes) {
  const take = new Array(classes).fill(0);
  if (!terms || goal === GOAL.REARM || goal === GOAL.WAR || !(members > 0)) return null;
  const floorPermille = Math.max(F.rearmBelowPermille, F.rearmDonePermille);
  let room = hullsTotal(hulls) - Math.ceil((members * floorPermille) / 1000);
  let total = 0;
  for (let k = 0; k < classes && room > 0; k += 1) {
    const n = Math.min(room, Math.floor((Math.max(0, hulls[k] - terms.keep) * terms.permille) / 1000));
    if (!(n > 0)) continue;
    take[k] = n;
    room -= n;
    total += n;
  }
  return total > 0 ? take : null;
}

function emptyLedger() {
  return { oreRefined: 0, refineLoss: 0, mineralsRefined: 0, built: 0, mineralsBuilt: 0, oreSold: 0,
    mineralsSold: 0, saleIsk: 0, marketTax: 0, mineralsLevied: 0 };
}

function levyMinerals(rec, mineralLevy, ledger) {
  if (!mineralLevy || !(mineralLevy.permille > 0) || !(rec.minerals > 0)) return;
  const levied = Math.floor((rec.minerals * Math.min(1000, mineralLevy.permille)) / 1000);
  if (!(levied > 0)) return;
  rec.minerals -= levied;
  ledger.mineralsLevied += levied;
}

function sell(rec, gross, F, ledger) {
  if (!(gross > 0)) return;
  const tax = Math.floor((gross * F.marketTaxPermille) / 1000);
  rec.isk += gross - tax;
  rec.iskEarned += gross;
  rec.iskSpent += tax;
  ledger.saleIsk += gross;
  ledger.marketTax += tax;
}

function sellMinerals(rec, F, ledger) {
  if (!(F.mineralSellIsk > 0) || !(rec.minerals > 0)) return;
  const q = rec.minerals;
  rec.minerals = 0;
  ledger.mineralsSold += q;
  sell(rec, q * F.mineralSellIsk, F, ledger);
}

function deficitsOf(rec, classCounts, F, mask, war) {
  const out = new Array(ECON_HULL_CLASSES).fill(0);
  for (let k = 0; k < ECON_HULL_CLASSES; k += 1) {
    const target = war && mask !== null && mask[k] === true ? F.warStockPermille : F.rearmDonePermille;
    out[k] = Math.ceil((classCounts[k] * target) / 1000) - rec.hulls[k];
  }
  return out;
}

function pickHull(rec, deficit, F, mask) {
  let pick = -1;
  for (let k = 0; k < ECON_HULL_CLASSES; k += 1) {
    if (mask !== null && mask[k] !== true) continue;
    const cost = F.hullMineralCost[k];
    if (deficit[k] > 0 && cost > 0 && cost <= rec.minerals && (pick < 0 || deficit[k] > deficit[pick])) pick = k;
  }
  return pick;
}

function build(rec, deficit, F, ledger, mask) {
  for (let i = 0; i < F.buildsPerReview; i += 1) {
    let pick = mask !== null ? pickHull(rec, deficit, F, mask) : -1;
    if (pick < 0) pick = pickHull(rec, deficit, F, null);
    if (pick < 0) return;
    rec.minerals -= F.hullMineralCost[pick];
    rec.hulls[pick] += 1;
    deficit[pick] -= 1;
    ledger.built += 1;
    ledger.mineralsBuilt += F.hullMineralCost[pick];
  }
}

function refine(rec, F, ledger) {
  if (!(F.refineYieldPermille > 0)) return;
  for (let b = 0; b < BANDS.length; b += 1) {
    const q = rec[ORE_FIELDS[b]];
    if (!(q > 0)) continue;
    const out = Math.floor((q * F.refineYieldPermille) / 1000);
    rec[ORE_FIELDS[b]] = 0;
    rec.minerals += out;
    ledger.oreRefined += q;
    ledger.mineralsRefined += out;
    ledger.refineLoss += q - out;
  }
}

function convert(rec, goal, classCounts, F, mineralLevy) {
  const ledger = emptyLedger();
  if (goal === GOAL.STOCKPILE && F.mineralBuyer === true) {
    refine(rec, F, ledger);
    levyMinerals(rec, mineralLevy, ledger);
    return ledger;
  }
  if (goal === GOAL.STOCKPILE) {
    for (let b = 0; b < BANDS.length; b += 1) {
      const q = rec[ORE_FIELDS[b]];
      if (!(q > 0) || !(F.oreSellIsk[b] > 0)) continue;
      rec[ORE_FIELDS[b]] = 0;
      ledger.oreSold += q;
      sell(rec, q * F.oreSellIsk[b], F, ledger);
    }
    levyMinerals(rec, mineralLevy, ledger);
    sellMinerals(rec, F, ledger);
    return ledger;
  }
  refine(rec, F, ledger);
  const war = goal === GOAL.WAR;
  const mask = (war || goal === GOAL.REARM) && Array.isArray(F.combatMask) && F.combatMask.includes(true)
    ? F.combatMask : null;
  const deficit = deficitsOf(rec, classCounts, F, mask, war);
  build(rec, deficit, F, ledger, mask);
  if (goal === GOAL.GROW && deficit.every((d) => d <= 0)) {
    levyMinerals(rec, mineralLevy, ledger);
    sellMinerals(rec, F, ledger);
  }
  return ledger;
}

function costOf(costs, typeId) {
  const cls = hullClassOf(typeId);
  return cls >= 1 && cls <= ECON_HULL_CLASSES ? { k: cls - 1, cost: costs[cls - 1] } : null;
}

function pickReshipHull(rec, wantedTypeId, pool, hullIskCost) {
  const want = costOf(hullIskCost, wantedTypeId);
  if (!want) return { typeId: wantedTypeId, source: "NONE", k: -1, paid: 0 };
  if (rec.hulls[want.k] > 0) return { typeId: wantedTypeId, source: "STOCK", k: want.k, paid: 0 };
  if (rec.isk >= want.cost) return { typeId: wantedTypeId, source: "ISK", k: want.k, paid: want.cost };
  let stock = null;
  let bought = null;
  let cheapest = null;
  for (const typeId of Array.isArray(pool) ? pool : []) {
    const c = costOf(hullIskCost, typeId);
    if (!c || c.cost >= want.cost) continue;
    if (cheapest === null || c.cost < cheapest.cost) cheapest = { typeId, ...c };
    if (rec.hulls[c.k] > 0 && (stock === null || c.cost > stock.cost)) stock = { typeId, ...c };
    if (rec.isk >= c.cost && (bought === null || c.cost > bought.cost)) bought = { typeId, ...c };
  }
  if (stock) return { typeId: stock.typeId, source: "DOWNGRADE_STOCK", k: stock.k, paid: 0 };
  if (bought) return { typeId: bought.typeId, source: "DOWNGRADE_ISK", k: bought.k, paid: bought.cost };
  if (cheapest) return { typeId: cheapest.typeId, source: "UNPAID", k: cheapest.k, paid: 0 };
  return { typeId: wantedTypeId, source: "UNPAID", k: want.k, paid: 0 };
}

module.exports = { goalOf, hullsPerMemberPermille, nextGoal, convert, pickReshipHull, levyOf };
