"use strict";

const { POP_PREFIX, POP_CORP_PREFIX, POP_ALLY_PREFIX, POP_IDENTITY_PREFIX, popCorpSpec, popAllianceSpec, popPilotSpec,
  popIdentityPilotSpec } = require("./sources");
const { nameKeyOf, MAX_DETAIL_LENGTH } = require("./schema");

const STOPPED = Object.freeze({ ok: false, reason: "STOPPED" });
const NO_STAGE = Object.freeze({ ok: false, reason: "STAGE_CLOSED" });

const isId = (x) => Number.isSafeInteger(x) && x > 0;
const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL_LENGTH);
const listOf = (v) => (Array.isArray(v) ? v : []);

function createPopulationWriter(deps) {
  const registry = deps.registry;
  const reader = registry.keyReader();
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => Date.now();
  const slotKey = new Map();
  const pendingPilots = new Set();
  const pendingCorps = new Set();
  const pendingAlliances = new Set();
  const refRetry = new Map();
  const written = { pilots: 0, corps: 0, alliances: 0, retired: 0 };
  let retireQueue = [];
  let closeQueue = [];
  const knownUnregistered = new Set();
  let reconcileDone = false;
  let released = null;
  let reconcileMs = 0;
  let refused = 0;
  let cur = null;

  const pilotKeyOf = (identityKey) => POP_PREFIX + identityKey;
  const corpKeyOf = (corpId) => POP_CORP_PREFIX + corpId;
  const allianceKeyOf = (allianceId) => POP_ALLY_PREFIX + allianceId;
  const orgKeyWanted = (row) => (isId(row.corpId) ? corpKeyOf(row.corpId) : null);

  function pilotDiffers(row, view) {
    if (!view || view.state !== "ACTIVE") return true;
    if (reader.orgKeyOf(view.orgId) !== orgKeyWanted(row)) return true;
    return isId(row.homeRegionId) && view.homeRegionId !== row.homeRegionId;
  }

  function corpDiffers(row, view) {
    const spec = popCorpSpec(row);
    if (!view) return spec.state === "ACTIVE";
    return view.name !== spec.name || view.ticker !== spec.ticker || view.state !== spec.state
      || (spec.homeRegionId !== undefined && view.homeRegionId !== spec.homeRegionId)
      || (spec.homeSystemId !== undefined && view.homeSystemId !== spec.homeSystemId)
      || (spec.evejsId !== undefined && view.evejsId !== spec.evejsId)
      || spec.allianceOrgKey !== reader.orgKeyOf(view.allianceOrgId);
  }

  function identityPilotsDue(list) {
    const out = [];
    for (const p of listOf(list)) {
      if (!p || !isId(p.characterId)) continue;
      const view = reader.pilot(POP_IDENTITY_PREFIX + p.characterId);
      if (view === null && (typeof p.name !== "string" || p.name === "")) continue;
      const orgKey = isId(p.corpId) ? corpKeyOf(p.corpId) : null;
      if (view !== null && view.state === "ACTIVE" && reader.orgKeyOf(view.orgId) === orgKey
        && view.evejsCharacterId === p.characterId) continue;
      out.push(p);
    }
    return out;
  }

  function allianceDiffers(row, view) {
    const spec = popAllianceSpec(row);
    if (!view) return spec.state === "ACTIVE";
    return view.name !== spec.name || view.ticker !== spec.ticker || view.state !== spec.state
      || (spec.evejsId !== undefined && !(view.evejsId > 0));
  }

  function active() {
    return !registry.isStopped();
  }

  function reconcile(input) {
    if (registry.isStopped()) return STOPPED;
    const t0 = nowMs();
    try {
      const dirtyPilots = [];
      const dirtyCorps = [];
      const dirtyAlliances = [];
      const seenPilots = new Set();
      const seenOrgs = new Set();
      slotKey.clear();
      pendingPilots.clear();
      pendingCorps.clear();
      pendingAlliances.clear();
      refRetry.clear();
      knownUnregistered.clear();
      for (const row of listOf(input && input.alliances)) {
        const key = allianceKeyOf(row.allianceId);
        seenOrgs.add(key);
        if (allianceDiffers(row, reader.org(key))) dirtyAlliances.push(row.allianceId);
      }
      for (const row of listOf(input && input.corps)) {
        const key = corpKeyOf(row.corpId);
        seenOrgs.add(key);
        if (corpDiffers(row, reader.org(key))) dirtyCorps.push(row.corpId);
      }
      if (input && typeof input.forEachPilot === "function") {
        input.forEachPilot((row) => {
          const key = pilotKeyOf(row.identityKey);
          seenPilots.add(key);
          slotKey.set(row.pilotId, row.identityKey);
          const view = reader.pilot(key);
          if (view === null) knownUnregistered.add(key);
          if (pilotDiffers(row, view)) dirtyPilots.push(row.pilotId);
        });
      }
      retireQueue = reader.listKeys({ table: "pilots", prefix: POP_PREFIX }).filter((k) => !seenPilots.has(k));
      closeQueue = reader.listKeys({ table: "orgs", prefix: POP_CORP_PREFIX })
        .concat(reader.listKeys({ table: "orgs", prefix: POP_ALLY_PREFIX })).filter((k) => !seenOrgs.has(k));
      for (const id of dirtyPilots) pendingPilots.add(id);
      for (const id of dirtyCorps) pendingCorps.add(id);
      for (const id of dirtyAlliances) pendingAlliances.add(id);
      reconcileDone = true;
      released = null;
      reconcileMs = Math.max(0, nowMs() - t0);
      return { ok: true, dirtyPilots, dirtyCorps, dirtyAlliances, retireQueued: retireQueue.length,
        closeQueued: closeQueue.length, ms: reconcileMs };
    } catch (err) {
      return { ok: false, reason: "RECONCILE_FAILED", detail: messageOf(err) };
    }
  }

  function pilotCost(row) {
    let n = 1;
    const old = slotKey.get(row.pilotId);
    if (old !== undefined && old !== row.identityKey) {
      const prev = reader.pilot(pilotKeyOf(old));
      if (prev && prev.state === "ACTIVE") n += 1;
    }
    if (pilotDiffers(row, reader.pilot(pilotKeyOf(row.identityKey)))) n += 1;
    return n;
  }

  function costOf(input, rowBudget) {
    const budget = Number.isSafeInteger(rowBudget) ? rowBudget : 0;
    let rows = 0;
    for (const a of listOf(input && input.alliances)) {
      if (allianceDiffers(a, reader.org(allianceKeyOf(a.allianceId)))) rows += 1;
    }
    for (const c of listOf(input && input.corps)) if (corpDiffers(c, reader.org(corpKeyOf(c.corpId)))) rows += 1;
    rows += identityPilotsDue(input && input.identityPilots).length;
    let pilotsFit = 0;
    for (const p of listOf(input && input.pilots)) {
      const c = pilotCost(p);
      if (rows + c > budget) break;
      rows += c;
      pilotsFit += 1;
    }
    return { pilotsFit, rows };
  }

  function settleCorps(rows, failed) {
    for (const row of rows) {
      const view = reader.org(corpKeyOf(row.corpId));
      const want = popCorpSpec(row).allianceOrgKey;
      if (!failed && (row.state === "DISSOLVED" || (view !== null && reader.orgKeyOf(view.allianceOrgId) === want))) {
        pendingCorps.delete(row.corpId);
        refRetry.delete(row.corpId);
      } else if (!failed && view !== null && want !== null) {
        pendingCorps.add(row.corpId);
        refRetry.set(row.corpId, want);
      } else {
        pendingCorps.add(row.corpId);
        refused += 1;
      }
    }
  }

  function settleAlliances(rows, failed) {
    for (const row of rows) {
      const view = reader.org(allianceKeyOf(row.allianceId));
      if (!failed && (view !== null || row.state === "DISSOLVED")) {
        pendingAlliances.delete(row.allianceId);
      } else {
        pendingAlliances.add(row.allianceId);
        refused += 1;
      }
    }
  }

  function takeRefRetry(limit) {
    const out = [];
    const max = Number.isSafeInteger(limit) ? limit : 0;
    for (const [corpId, key] of refRetry) {
      if (out.length >= max) break;
      const view = reader.org(key);
      if (view === null || view.state !== "ACTIVE") continue;
      refRetry.delete(corpId);
      out.push(corpId);
    }
    return out;
  }

  function settlePilots(rows) {
    for (const row of rows) {
      const key = pilotKeyOf(row.identityKey);
      const view = reader.pilot(key);
      if (view !== null) {
        slotKey.set(row.pilotId, row.identityKey);
        knownUnregistered.delete(key);
      }
      if (view !== null && reader.orgKeyOf(view.orgId) === orgKeyWanted(row)) {
        pendingPilots.delete(row.pilotId);
      } else {
        pendingPilots.add(row.pilotId);
        refused += 1;
      }
    }
  }

  function pilotSpecs(rows, st, nameOf) {
    const picked = new Set();
    const isTaken = (nameKey) => picked.has(nameKey) || st.pilotNameTaken(nameKey);
    const firstAttempt = () => false;
    return rows.map((row) => {
      const spec = popPilotSpec({ identityKey: row.identityKey, corpId: row.corpId }, null);
      if (isId(row.homeRegionId)) spec.homeRegionId = row.homeRegionId;
      if (reader.pilot(spec.identityKey) === null && typeof nameOf === "function") {
        const name = nameOf(row.identityKey, knownUnregistered.has(spec.identityKey) ? firstAttempt : isTaken);
        if (typeof name === "string" && name !== "") {
          spec.name = name;
          const key = nameKeyOf(name);
          if (key !== null) picked.add(key);
        }
      }
      return spec;
    });
  }

  function writeInTx(tx, input) {
    if (cur === null) return NO_STAGE;
    if (registry.isStopped()) return STOPPED;
    const st = cur.stage;
    const after = cur.after;
    const alliances = listOf(input && input.alliances);
    const corps = listOf(input && input.corps);
    const pilots = listOf(input && input.pilots);
    let budget = input && Number.isSafeInteger(input.rowBudget) ? Math.max(0, input.rowBudget) : 0;
    const done = { rows: 0, pilots: 0, corps: 0, alliances: 0, retired: 0 };
    if (alliances.length > 0) {
      const r = st.upsertOrgsInTx(tx, alliances.map(popAllianceSpec));
      budget -= r.ok ? r.inserted + r.updated : alliances.length;
      if (r.ok) {
        done.alliances = r.inserted + r.updated;
        done.rows += done.alliances;
      }
      after.push(() => settleAlliances(alliances, r.ok !== true));
    }
    if (corps.length > 0) {
      const r = st.upsertOrgsInTx(tx, corps.map(popCorpSpec));
      budget -= r.ok ? r.inserted + r.updated : corps.length;
      if (r.ok) {
        done.corps = r.inserted + r.updated;
        done.rows += done.corps;
      }
      after.push(() => settleCorps(corps, r.ok !== true));
    }
    const idPilots = identityPilotsDue(input && input.identityPilots);
    if (idPilots.length > 0) {
      const r = st.upsertPilotsInTx(tx, idPilots.map(popIdentityPilotSpec));
      budget -= r.ok ? r.inserted + r.updated : idPilots.length;
      if (r.ok) {
        done.identityPilots = r.inserted + r.updated;
        done.rows += done.identityPilots;
      } else {
        done.identityPilotsRefused = idPilots;
      }
    }
    if (pilots.length > 0) {
      const oldKeys = [];
      for (const row of pilots) {
        const old = slotKey.get(row.pilotId);
        if (old !== undefined && old !== row.identityKey) oldKeys.push(pilotKeyOf(old));
      }
      if (oldKeys.length > 0) {
        const rr = st.retireInTx(tx, { pilotKeys: oldKeys });
        budget -= rr.ok ? rr.retired : oldKeys.length;
        if (rr.ok) {
          done.retired += rr.retired;
          done.rows += rr.retired;
        }
      }
      const r = st.upsertPilotsInTx(tx, pilotSpecs(pilots, st, input.nameOf));
      budget -= r.ok ? r.inserted + r.updated : pilots.length;
      if (r.ok) {
        done.pilots = r.inserted + r.updated;
        done.rows += done.pilots;
      }
      after.push(() => settlePilots(pilots));
    }
    if (budget > 0 && (closeQueue.length > 0 || retireQueue.length > 0)) {
      const orgKeys = closeQueue.slice(0, budget);
      const pilotKeys = retireQueue.slice(0, budget - orgKeys.length);
      const rr = st.retireInTx(tx, { orgKeys, pilotKeys });
      if (rr.ok) {
        done.retired += rr.retired;
        done.rows += rr.closed + rr.retired;
        after.push(() => {
          closeQueue = closeQueue.slice(orgKeys.length);
          retireQueue = retireQueue.slice(pilotKeys.length);
        });
      }
    }
    after.push(() => {
      written.pilots += done.pilots;
      written.corps += done.corps;
      written.alliances += done.alliances;
      written.retired += done.retired;
    });
    return { ok: true, ...done };
  }

  function withStage(run) {
    if (registry.isStopped()) return STOPPED;
    if (cur !== null) return { ok: false, reason: "STAGE_OPEN" };
    const after = [];
    const r = registry.withStage((stage) => {
      cur = { stage, after };
      try {
        return run();
      } finally {
        cur = null;
      }
    });
    if (r && r.ok === true) {
      for (const fn of after) {
        try {
          fn();
        } catch (_err) {
          refused += 1;
        }
      }
    }
    return r;
  }

  function pilotName(identityKey) {
    const view = reader.pilot(pilotKeyOf(identityKey));
    return view && view.state === "ACTIVE" ? view.name : null;
  }

  function reserveCorpName(name, corpId) {
    if (!isId(corpId)) return false;
    const r = registry.reserveOrgName(name, corpKeyOf(corpId));
    return Boolean(r) && r.ok === true;
  }

  function releaseCorpName(corpId) {
    if (isId(corpId)) registry.releaseOrgName(corpKeyOf(corpId));
  }

  function reserveAllianceName(name, allianceId) {
    if (!isId(allianceId)) return false;
    const r = registry.reserveOrgName(name, allianceKeyOf(allianceId));
    return Boolean(r) && r.ok === true;
  }

  function releaseAllianceName(allianceId) {
    if (isId(allianceId)) registry.releaseOrgName(allianceKeyOf(allianceId));
  }

  function markPending(input) {
    let n = 0;
    for (const row of listOf(input && input.alliances)) {
      if (!allianceDiffers(row, reader.org(allianceKeyOf(row.allianceId)))) continue;
      pendingAlliances.add(row.allianceId);
      n += 1;
    }
    for (const row of listOf(input && input.pilots)) {
      if (!pilotDiffers(row, reader.pilot(pilotKeyOf(row.identityKey)))) continue;
      pendingPilots.add(row.pilotId);
      n += 1;
    }
    for (const row of listOf(input && input.corps)) {
      if (!corpDiffers(row, reader.org(corpKeyOf(row.corpId)))) continue;
      pendingCorps.add(row.corpId);
      n += 1;
    }
    return n;
  }

  function release(reason) {
    reconcileDone = false;
    released = typeof reason === "string" && reason !== "" ? reason.slice(0, MAX_DETAIL_LENGTH) : "RELEASED";
  }

  function reconciled() {
    return reconcileDone && pendingPilots.size === 0 && pendingCorps.size === 0 && pendingAlliances.size === 0
      && retireQueue.length === 0 && closeQueue.length === 0;
  }

  function status() {
    return { claimed: true, reconciled: reconciled(), pendingPilots: pendingPilots.size,
      pendingCorps: pendingCorps.size, pendingAlliances: pendingAlliances.size, refRetry: refRetry.size,
      retireQueue: retireQueue.length, closeQueue: closeQueue.length, written: { ...written }, refused, reconcileMs,
      ...(released !== null ? { released } : {}) };
  }

  return Object.freeze({ active, reconcile, costOf, withStage, writeInTx, markPending, release, pilotName,
    reserveCorpName, releaseCorpName, reserveAllianceName, releaseAllianceName, takeRefRetry, reconciled, status,
    owns: () => reconcileDone && !registry.isStopped() });
}

module.exports = { createPopulationWriter };
