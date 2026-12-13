"use strict";

const { hullsOf, paidOf } = require("./hulls");
const GP = require("./guardPostSpec");

const POSTED = "POSTED";
const IDLE = "IDLE";
const READY = "ready";
const AUSTERITY = "AUSTERITY";
const FORMING = GP.FORMING;
const GUARD_ROLE = "garrison";
const PATROL_KIND = "patrol";
const GUARD_POST_PURPOSE = "GUARD_POST";
const BATTLESHIP = "battleship";

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
const byStation = (a, b) => (a.stationId < b.stationId ? -1 : a.stationId > b.stationId ? 1 : 0);

function postsOf(snapshot) {
  const g = snapshot && snapshot.guardPosts;
  return g && g.mode === READY && Array.isArray(g.posts) ? g.posts : [];
}

function markPostHolders(snapshot, params, pseudo) {
  if (!params || !params.guardPosts) return [];
  const ids = new Set(postsOf(snapshot).map((p) => p.fleetId).filter((id) => typeof id === "string"));
  if (ids.size === 0) return [];
  let held = 0;
  for (const x of Array.isArray(snapshot.fleets) ? snapshot.fleets : []) {
    if (!ids.has(x.fleetId) || pseudo.has(x.fleetId) || x.state !== IDLE) continue;
    pseudo.set(x.fleetId, POSTED);
    held += 1;
  }
  return held > 0 ? ["GPOST_HOLD"] : [];
}

function balanceOf(snapshot) {
  const t = snapshot.treasury;
  if (!t || t.mode !== READY || t.accountMode === AUSTERITY) return null;
  const b = Number(t.balanceIsk);
  return Number.isFinite(b) ? b : null;
}

function pickStation(post, stations, ledger) {
  const spec = post.spec;
  const first = post.state === FORMING;
  const ordered = [...stations.filter((s) => s.systemId === post.systemId).sort(byStation),
    ...stations.filter((s) => s.systemId !== post.systemId).sort(byStation)];
  for (const st of ordered) {
    const groups = Object.keys(spec.template);
    if (!groups.every((g) => ledger.available(st.stationId, g) >= spec.template[g])) continue;
    const missing = spec.capitals.filter((g) => ledger.available(st.stationId, g) < 1);
    const credit = first ? spec.capitals.filter((g) => spec.prepaid.includes(g) || missing.includes(g)) : missing;
    return { station: st, credit, buy: buyOf(post, credit) };
  }
  return null;
}

function buyOf(post, credit) {
  return post.state === FORMING ? credit.filter((g) => !post.spec.prepaid.includes(g)) : [...credit];
}

function planGuardPosts(snapshot, params, opts) {
  const intents = [];
  const notes = [];
  const cost = { resourceUnits: 0, reserveUnits: 0 };
  const out = () => ({ intents, notes: [...new Set(notes)], cost });
  const G = params && params.guardPosts;
  if (!G) return out();
  const posts = postsOf(snapshot).filter((p) => p && isId(p.postId) && p.spec);
  if (posts.length === 0) return out();
  const o = opts || {};
  const ledger = o.ledger;
  const at = count(snapshot.at);
  let mobRoom = Math.min(count(G.maxMobilizationsPerReview), count(o.mobilizations));
  let launchRoom = count(o.launches);
  const budget = { resourceUnits: count(o.budget && o.budget.resourceUnits),
    reserveUnits: count(o.budget && o.budget.reserveUnits) };
  let balance = balanceOf(snapshot);
  const stations = snapshot.production && Array.isArray(snapshot.production.stations)
    ? snapshot.production.stations.filter((s) => s && typeof s.stationId === "string" && isId(s.systemId)) : [];
  const free = params.production && Array.isArray(params.production.freeHullGroups)
    ? params.production.freeHullGroups : [];
  const used = o.used instanceof Set ? o.used : new Set();
  const kind = (params.kinds || []).find((k) => k.kind === PATROL_KIND) || null;
  const valueByGroup = snapshot.treasury && snapshot.treasury.valueByGroup;
  let slot = count(o.slotBase);
  for (const post of [...posts].sort((a, b) => a.postId - b.postId)) {
    if (GP.needsFleet(post, at)) {
      if (mobRoom <= 0) {
        notes.push("GPOST_WAIT_SLOT");
        continue;
      }
      if (!ledger || typeof ledger.needs !== "function" || !ledger.needs(GUARD_ROLE)) {
        notes.push("GPOST_NO_HULL_LEDGER");
        continue;
      }
      const composition = GP.compositionOf(post.spec, snapshot.capitalClasses);
      if (composition === null) {
        notes.push("GPOST_NO_CAPITAL_TYPE");
        continue;
      }
      const picked = pickStation(post, stations, ledger);
      if (picked === null) {
        notes.push("GPOST_NO_HULLS");
        continue;
      }
      const buyIsk = GP.priceOfGroups(picked.buy, valueByGroup, G.escortCapitalCostIsk);
      if (buyIsk > 0 && (balance === null || balance < buyIsk)) {
        notes.push("GPOST_BROKE");
        continue;
      }
      const ships = GP.shipsOf(post.spec);
      const need = { resourceUnits: params.mobilizeResourcePerShip * ships,
        reserveUnits: params.mobilizeReservePerShip * ships };
      if (need.resourceUnits > budget.resourceUnits || need.reserveUnits > budget.reserveUnits) {
        notes.push("GPOST_RESOURCES");
        continue;
      }
      const hulls = hullsOf(paidOf(composition, free));
      const credited = new Set(picked.credit.map((g) => `group:${g}`));
      ledger.take(picked.station.stationId, hulls.filter((h) => !credited.has(h.itemKey)));
      budget.resourceUnits -= need.resourceUnits;
      budget.reserveUnits -= need.reserveUnits;
      cost.resourceUnits += need.resourceUnits;
      cost.reserveUnits += need.reserveUnits;
      if (buyIsk > 0) balance -= buyIsk;
      mobRoom -= 1;
      intents.push({ type: "MOBILIZE", slot: slot++, role: GUARD_ROLE, systemId: picked.station.systemId,
        homeSystemId: post.systemId, composition, cost: need, stationId: picked.station.stationId, hulls,
        purpose: GUARD_POST_PURPOSE, guardPost: { postId: post.postId, expectedVersion: post.version,
          credit: [...picked.credit], buyIsk } });
      notes.push("GPOST_MOBILIZE");
      continue;
    }
    if (typeof post.fleetId !== "string") continue;
    const fleet = (Array.isArray(snapshot.fleets) ? snapshot.fleets : []).find((x) => x.fleetId === post.fleetId);
    if (!fleet || fleet.state !== IDLE || fleet.systemId === post.systemId || fleet.refitPending === true
      || (fleet.operationId !== null && fleet.operationId !== undefined) || used.has(fleet.fleetId)) continue;
    if (!kind || launchRoom <= 0) {
      notes.push("GPOST_MOVE_WAIT");
      continue;
    }
    intents.push({ type: "LAUNCH", kind: kind.kind, target: { kind: "system", systemId: post.systemId, ref: null },
      originSystemId: fleet.systemId, fleets: [{ fleetId: fleet.fleetId, expectedVersion: fleet.version }],
      mobilize: [], dueAt: at + count(G.moveWindowMs), purpose: GUARD_POST_PURPOSE });
    used.add(fleet.fleetId);
    launchRoom -= 1;
    notes.push("GPOST_MOVE");
  }
  return out();
}

function capitalsToBuy(nullsec, P, ledger, stationsList) {
  if (!nullsec || !P || !Array.isArray(P.escortNullCapitals)) return [];
  if (!ledger || typeof ledger.needs !== "function" || !ledger.needs(GUARD_ROLE)) return [];
  const stations = Array.isArray(stationsList) ? stationsList : [];
  return P.escortNullCapitals.filter((g) => !stations.some((s) => ledger.available(s.stationId, g) >= 1));
}

function guardTemplateOf(G, elite) {
  const t = { ...G.escortTemplate };
  if (elite && count(G.escortEliteBattleships) > 0) t[BATTLESHIP] = (t[BATTLESHIP] || 0) + G.escortEliteBattleships;
  return t;
}

function towerGuardOf(snapshot, params, ledger, nullsec, elite) {
  const G = params && params.guardPosts;
  if (!G) return null;
  const stations = snapshot.production && Array.isArray(snapshot.production.stations)
    ? snapshot.production.stations : [];
  const prepaid = capitalsToBuy(nullsec, G, ledger, stations);
  return { template: guardTemplateOf(G, elite), capitals: nullsec ? [...G.escortNullCapitals] : [], prepaid,
    prepaidIsk: GP.priceOfGroups(prepaid, snapshot.treasury && snapshot.treasury.valueByGroup,
      G.escortCapitalCostIsk) };
}

module.exports = { markPostHolders, planGuardPosts, capitalsToBuy, guardTemplateOf, towerGuardOf, buyOf, POSTED,
  GUARD_POST_PURPOSE, GUARD_ROLE };
