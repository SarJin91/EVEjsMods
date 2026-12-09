"use strict";

const PRICE_TOLERANCE = 0.005;
const SEED_ORDER_ID_MIN = 4000000000000000000n;
const CANCEL_RANK = Object.freeze({ stray: 0, untargeted: 0, price: 1, excess: 2 });

function compareOrderIDs(left, right) {
  const a = BigInt(left);
  const b = BigInt(right);
  return a < b ? -1 : (a > b ? 1 : 0);
}

function compareRows(left, right) {
  return left.stationID - right.stationID || left.typeID - right.typeID || compareOrderIDs(left.orderID, right.orderID);
}

function pairKey(stationID, typeID) {
  return `${stationID}:${typeID}`;
}

function samePrice(left, right) {
  return Math.abs(Number(left) - Number(right)) <= PRICE_TOLERANCE;
}

function cancelOf(row, reason) {
  return { kind: "CANCEL", orderID: row.orderID, typeID: row.typeID, reason, stationID: row.stationID };
}

function placeOf(target) {
  return { kind: "PLACE", stationID: target.stationID, regionID: target.regionID, typeID: target.typeID,
    price: target.price, quantity: target.quantity };
}

function bestOf(rows) {
  let best = null;
  for (const row of rows) {
    if (best === null || row.volRemaining > best.volRemaining
      || (row.volRemaining === best.volRemaining && compareOrderIDs(row.orderID, best.orderID) < 0)) {
      best = row;
    }
  }
  return best;
}

function planMarket(input) {
  const targets = [...(input && Array.isArray(input.targets) ? input.targets : [])]
    .sort((left, right) => left.stationID - right.stationID || left.typeID - right.typeID);
  const rows = [...(input && Array.isArray(input.rows) ? input.rows : [])].sort(compareRows);
  const maxActions = Number.isSafeInteger(input && input.maxActions) && input.maxActions > 0 ? input.maxActions : 0;

  const rowsByPair = new Map();
  for (const row of rows) {
    const key = pairKey(row.stationID, row.typeID);
    if (!rowsByPair.has(key)) rowsByPair.set(key, []);
    rowsByPair.get(key).push(row);
  }

  const places = [];
  const cancels = [];
  const refills = [];
  const targeted = new Set();
  for (const target of targets) {
    const key = pairKey(target.stationID, target.typeID);
    if (targeted.has(key)) continue;
    targeted.add(key);
    const pairRows = rowsByPair.get(key) || [];
    const atPrice = pairRows.filter((row) => samePrice(row.price, target.price));
    for (const row of pairRows) if (!atPrice.includes(row)) cancels.push(cancelOf(row, "price"));
    if (atPrice.length === 0) {
      places.push(placeOf(target));
      continue;
    }
    const best = bestOf(atPrice);
    for (const row of atPrice) if (row !== best) cancels.push(cancelOf(row, "excess"));
    if (best.volRemaining < target.quantity) refills.push([placeOf(target), cancelOf(best, "low")]);
  }
  for (const row of rows) {
    if (!targeted.has(pairKey(row.stationID, row.typeID))) cancels.push(cancelOf(row, "untargeted"));
  }
  for (const row of (input && Array.isArray(input.strays) ? input.strays : [])) cancels.push(cancelOf(row, "stray"));
  cancels.sort((left, right) => CANCEL_RANK[left.reason] - CANCEL_RANK[right.reason] || compareRows(left, right));

  const ordered = [...places, ...cancels, ...refills.flat()];
  const actions = ordered.slice(0, maxActions).map(({ stationID, ...rest }) => (rest.kind === "PLACE"
    ? { ...rest, stationID } : rest));
  return { actions, deferred: ordered.length - actions.length };
}

function buildMarketTargets(catalog, cfg, regionOfStation) {
  if (cfg && cfg.blueprintKind === "copy") {
    return { ok: false, reason: "BLUEPRINT_COPY", targets: [], skippedStations: [] };
  }
  const quantity = cfg && cfg.market ? cfg.market.quantity : 0;
  const shopStations = cfg && Array.isArray(cfg.stations) ? cfg.stations : [];
  const regions = new Map();
  const skipped = new Set();
  const regionOf = (stationID) => {
    if (!regions.has(stationID)) {
      let regionID = null;
      try {
        regionID = regionOfStation(stationID);
      } catch (_error) {
        regionID = null;
      }
      regions.set(stationID, Number.isSafeInteger(regionID) && regionID > 0 ? regionID : null);
    }
    return regions.get(stationID);
  };
  const targets = [];
  const seen = new Set();
  for (const entry of (Array.isArray(catalog) ? catalog : [])) {
    if (!entry || entry.marketGroupID === null || entry.marketGroupID === undefined) continue;
    const stations = Array.isArray(entry.stations) ? entry.stations : shopStations;
    for (const stationID of stations) {
      const key = pairKey(stationID, entry.typeID);
      if (seen.has(key)) continue;
      seen.add(key);
      const regionID = regionOf(stationID);
      if (regionID === null) {
        skipped.add(stationID);
        continue;
      }
      targets.push({ stationID, regionID, typeID: entry.typeID, price: entry.price, quantity });
    }
  }
  targets.sort((left, right) => left.stationID - right.stationID || left.typeID - right.typeID);
  return { ok: true, reason: null, targets, skippedStations: [...skipped].sort((left, right) => left - right) };
}

module.exports = {
  PRICE_TOLERANCE,
  SEED_ORDER_ID_MIN,
  buildMarketTargets,
  compareOrderIDs,
  planMarket,
};
