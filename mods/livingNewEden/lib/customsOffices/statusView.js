"use strict";

const STATUS_VIEW_ID = "customs-offices";
const VIEW_ORDER = 80;
const MAX_TRANSITION_ROWS = 50;
const MAX_CONTEST_ROWS = 50;
const PHASE_ORDER = Object.freeze(["REINFORCED", "VULNERABLE", "LOST"]);

function safeCall(fn) {
  try {
    return fn();
  } catch (_err) {
    return undefined;
  }
}

function countOwnersByFaction(owners, factionName) {
  const byFaction = new Map();
  if (!owners || typeof owners[Symbol.iterator] !== "function") return [];
  for (const owner of owners) {
    if (!owner || !Number.isSafeInteger(owner.factionId)) continue;
    const row = byFaction.get(owner.factionId) || { factionId: owner.factionId, corporationId: owner.corporationId,
      ownerKind: owner.ownerKind || null, systems: 0, worldRow: 0, ownSpace: 0 };
    row.systems += 1;
    if (owner.source === "WORLD_ROW") row.worldRow += 1;
    else if (owner.source === "OWN_SPACE") row.ownSpace += 1;
    byFaction.set(owner.factionId, row);
  }
  const rows = [...byFaction.values()].sort((a, b) => b.systems - a.systems || a.factionId - b.factionId);
  for (const row of rows) {
    const name = typeof factionName === "function" ? safeCall(() => factionName(row.factionId)) : null;
    row.name = typeof name === "string" && name !== "" ? name : null;
  }
  return rows;
}

function listTransitions(owners, factionName, claims) {
  const rows = [];
  for (const source of [owners, claims]) {
    if (!source || typeof source[Symbol.iterator] !== "function") continue;
    for (const owner of source) {
      const p = owner && owner.pending;
      if (!p || !Number.isSafeInteger(p.switchAt)) continue;
      rows.push({ systemId: owner.systemId, factionId: owner.factionId, toFactionId: p.factionId,
        toCorporationId: p.corporationId, switchAt: p.switchAt });
    }
  }
  rows.sort((a, b) => a.switchAt - b.switchAt || a.systemId - b.systemId);
  const shown = rows.slice(0, MAX_TRANSITION_ROWS);
  for (const row of shown) {
    const name = typeof factionName === "function" && row.toFactionId > 0
      ? safeCall(() => factionName(row.toFactionId)) : null;
    row.toName = typeof name === "string" && name !== "" ? name : null;
  }
  return shown;
}

function listContestOffices(offices, factionName) {
  if (!offices || typeof offices[Symbol.iterator] !== "function") return [];
  const rows = [];
  for (const st of offices) {
    if (!st || !Number.isSafeInteger(st.officeId)) continue;
    rows.push({ officeId: st.officeId, planetId: st.planetId, systemId: st.systemId, factionId: st.ownerFactionId,
      phase: st.phase, phaseStartedAt: st.phaseStartedAt, phaseEndsAt: st.phaseEndsAt ?? null,
      lastDamageAt: st.lastDamageAt ?? null });
  }
  const rank = (row) => PHASE_ORDER.indexOf(row.phase);
  rows.sort((a, b) => rank(a) - rank(b) || (a.phaseEndsAt ?? a.phaseStartedAt) - (b.phaseEndsAt ?? b.phaseStartedAt)
    || a.officeId - b.officeId);
  const shown = rows.slice(0, MAX_CONTEST_ROWS);
  for (const row of shown) {
    const name = typeof factionName === "function" ? safeCall(() => factionName(row.factionId)) : null;
    row.name = typeof name === "string" && name !== "" ? name : null;
  }
  return shown;
}

function incomeView(income, factionName) {
  if (!income || typeof income !== "object") return null;
  const rows = Array.isArray(income.iskByFaction) ? income.iskByFaction : [];
  return {
    ...income,
    iskByFaction: rows.filter((row) => row && Number.isSafeInteger(row.factionId)).map((row) => {
      const name = typeof factionName === "function" ? safeCall(() => factionName(row.factionId)) : null;
      return { factionId: row.factionId, isk: row.isk, name: typeof name === "string" && name !== "" ? name : null };
    }),
  };
}

function buildCustomsOfficesStatusView(deps) {
  const d = deps || {};
  const getStatus = typeof d.getStatus === "function" ? d.getStatus : null;
  const listOwners = typeof d.listOwners === "function" ? d.listOwners : null;
  const getPresentation = typeof d.getPresentation === "function" ? d.getPresentation : null;
  const listClaims = typeof d.listClaims === "function" ? d.listClaims : null;
  const listOffices = typeof d.listContestOffices === "function" ? d.listContestOffices : null;

  function getData() {
    const st = getStatus ? safeCall(getStatus) : null;
    if (!st || typeof st !== "object") return { available: false, reason: "CUSTOMS_OFFICES_STATUS_UNAVAILABLE" };
    const owned = listOwners ? safeCall(listOwners) : null;
    const owners = owned && typeof owned[Symbol.iterator] === "function" ? [...owned] : null;
    const presentation = getPresentation ? safeCall(getPresentation) : null;
    const capture = st.capture && typeof st.capture === "object" ? st.capture : null;
    const contest = st.contest && typeof st.contest === "object" ? st.contest : null;
    const claims = capture && capture.enabled === true && listClaims ? safeCall(listClaims) : null;
    return {
      available: true,
      active: st.active === true,
      ownedSystems: Number.isSafeInteger(st.ownedSystems) ? st.ownedSystems : 0,
      lastRebuildAt: st.lastRebuildAt ?? null,
      lastError: st.lastError ?? null,
      counts: st.counts ?? null,
      overlayInstalled: st.overlayInstalled === true,
      overlayReason: st.overlayReason ?? null,
      factions: countOwnersByFaction(owners, d.factionName),
      presentation: presentation && typeof presentation === "object" ? presentation : null,
      capture,
      transitions: capture && capture.enabled === true ? listTransitions(owners, d.factionName, claims) : [],
      contest,
      contestOffices: contest && contest.enabled === true && listOffices
        ? listContestOffices(safeCall(listOffices), d.factionName) : [],
      skyhook: st.skyhook && typeof st.skyhook === "object" ? st.skyhook : null,
      income: incomeView(st.income, d.factionName),
    };
  }

  return {
    title: "Customs offices",
    order: VIEW_ORDER,
    getData,
    cacheKey: () => null,
  };
}

module.exports = { buildCustomsOfficesStatusView, countOwnersByFaction, listTransitions, listContestOffices,
  incomeView, STATUS_VIEW_ID, VIEW_ORDER };
