"use strict";

const { FREE_ORG_PREFIX, freeOrgKey, freeCorpIdOfKey } = require("./sources");

const STOPPED = Object.freeze({ ok: false, reason: "STOPPED" });
const NO_STAGE = Object.freeze({ ok: false, reason: "STAGE_CLOSED" });
const RETRY_REASONS = new Set(["TX_FAILED", "DUPLICATE_IN_STAGE", "ORG_NOT_FOUND"]);

const isId = (x) => Number.isSafeInteger(x) && x > 0;
const listOf = (v) => (Array.isArray(v) ? v : []);
const nonNeg = (x) => (Number.isSafeInteger(x) && x >= 0 ? x : 0);

function createFreeCorpsWriter(deps) {
  const registry = deps.registry;
  const reader = registry.keyReader();
  const written = { created: 0, bound: 0, closed: 0, assigned: 0 };
  let lastDeferred = 0;
  let lastUnknown = 0;
  let refused = 0;
  let cur = null;

  function active() {
    return !registry.isStopped();
  }

  function pilotOf(characterId) {
    const ch = isId(characterId) ? registry.chainOf({ characterId }) : null;
    return ch && ch.ok === true && ch.found === true ? ch.pilot : null;
  }

  function knowsCharacter(characterId) {
    return pilotOf(characterId) !== null;
  }

  function withStage(run) {
    if (registry.isStopped()) return { ...STOPPED, notRun: true };
    if (cur !== null) return { ok: false, reason: "STAGE_OPEN", notRun: true };
    const after = [];
    let ran = false;
    const r = registry.withStage((stage) => {
      ran = true;
      cur = { stage, after };
      try {
        return run(stage);
      } finally {
        cur = null;
      }
    });
    if (!ran) return { ok: false, reason: String((r && r.reason) || "STAGE_REFUSED"), notRun: true };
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

  function corpSpec(row, withEveId) {
    const spec = { orgKey: freeOrgKey(row.corpId), kind: "corporation", origin: "free", name: row.name,
      ticker: typeof row.ticker === "string" && row.ticker !== "" ? row.ticker : null, allianceOrgKey: null,
      durable: true, homeSystemId: nonNeg(row.homeSystemId), homeRegionId: nonNeg(row.homeRegionId) };
    if (withEveId && isId(row.corporationId)) spec.evejsId = row.corporationId;
    return spec;
  }

  function createCorp(tx, stage, row) {
    let withEveId = true;
    let allowNameClash = false;
    let r = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      r = stage.createOrgInTx(tx, { ...corpSpec(row, withEveId), ...(allowNameClash ? { allowNameClash } : {}) });
      if (r.ok || (r.reason === "EVE_ID_TAKEN" && !withEveId) || (r.reason === "NAME_TAKEN" && allowNameClash)) break;
      if (r.reason === "EVE_ID_TAKEN") withEveId = false;
      else if (r.reason === "NAME_TAKEN") allowNameClash = true;
      else break;
    }
    return r;
  }

  function settle(r, out, budget) {
    if (!r.ok) return RETRY_REASONS.has(r.reason) ? "deferred" : "refused";
    if (r.created === true || r.changed === true || r.closed > 0) {
      budget.left -= 1;
      out.rows += 1;
    }
    return "done";
  }

  function corpStep(tx, stage, row, budget, out) {
    const key = freeOrgKey(row.corpId);
    const view = reader.org(key);
    let op = null;
    if (row.open === true && view === null) op = "create";
    else if (row.open === true && view.state !== "ACTIVE") registry.note("free.closedOpen");
    else if (row.open === true && isId(row.corporationId) && !(view.evejsId > 0)) op = "bind";
    else if (row.open !== true && view !== null && view.state === "ACTIVE") op = "close";
    if (op === null) return "done";
    if (budget.left <= 0) return "deferred";
    let r;
    if (op === "create") {
      r = createCorp(tx, stage, row);
      if (r.ok && r.created) out.written.created += 1;
    } else if (op === "bind") {
      r = stage.bindEveInTx(tx, { orgKey: key }, row.corporationId);
      if (r.ok && r.changed) out.written.bound += 1;
    } else {
      r = stage.closeOrgInTx(tx, [key]);
      if (r.ok) out.written.closed += r.closed;
    }
    return settle(r, out, budget);
  }

  function assignStep(tx, stage, characterId, corpId, budget, out) {
    const pilot = pilotOf(characterId);
    if (pilot === null) return "unknown";
    const wantKey = isId(corpId) ? freeOrgKey(corpId) : null;
    if (reader.orgKeyOf(pilot.orgId) === wantKey) return "done";
    if (budget.left <= 0) return "deferred";
    const r = stage.assignInTx(tx, { pilotId: pilot.pilotId }, wantKey === null ? 0 : { orgKey: wantKey });
    if (r.ok && r.changed) out.written.assigned += 1;
    return settle(r, out, budget);
  }

  function writeInTx(tx, stage, input) {
    if (cur === null || cur.stage !== stage) return NO_STAGE;
    if (registry.isStopped()) return STOPPED;
    const corps = listOf(input && input.corps);
    const members = listOf(input && input.members);
    const budget = { left: input && Number.isSafeInteger(input.rowBudget) ? Math.max(0, input.rowBudget) : 0 };
    const out = { rows: 0, written: { created: 0, bound: 0, closed: 0, assigned: 0 },
      deferred: { corps: [], members: [] }, unknown: [], refused: 0 };
    const deferredCorps = new Set();
    const unknownCeo = [];
    for (const row of corps) {
      if (!row || !isId(row.corpId)) continue;
      const s = corpStep(tx, stage, row, budget, out);
      if (s === "deferred") deferredCorps.add(row.corpId);
      else if (s === "refused") out.refused += 1;
    }
    const memberIds = new Set(members.filter((m) => m && isId(m.characterId)).map((m) => m.characterId));
    for (const row of corps) {
      if (!row || row.open !== true || !isId(row.ceoCharacterId) || memberIds.has(row.ceoCharacterId)) continue;
      const s = assignStep(tx, stage, row.ceoCharacterId, row.corpId, budget, out);
      if (s === "deferred") deferredCorps.add(row.corpId);
      else if (s === "unknown") unknownCeo.push({ corpId: row.corpId, characterId: row.ceoCharacterId });
      else if (s === "refused") out.refused += 1;
    }
    for (const m of members) {
      if (!m || !isId(m.characterId)) continue;
      const s = assignStep(tx, stage, m.characterId, m.corpId, budget, out);
      if (s === "deferred") out.deferred.members.push(m.characterId);
      else if (s === "unknown") out.unknown.push(m.characterId);
      else if (s === "refused") out.refused += 1;
    }
    out.deferred.corps = [...deferredCorps];
    const done = out;
    cur.after.push(() => {
      for (const k of Object.keys(written)) written[k] += done.written[k];
      lastDeferred = done.deferred.corps.length + done.deferred.members.length;
      lastUnknown = done.unknown.length;
      refused += done.refused;
    });
    return { ok: true, rows: out.rows, written: out.written, deferred: out.deferred, unknown: out.unknown,
      unknownCeo };
  }

  function corpNameTaken(stage, name) {
    if (stage && typeof stage.orgNameTaken === "function") return stage.orgNameTaken(name) === true;
    return registry.orgNameTaken(name) === true;
  }

  function openOrgCorpIds() {
    return reader.listKeys({ table: "orgs", prefix: FREE_ORG_PREFIX }).map(freeCorpIdOfKey).filter(isId)
      .sort((a, b) => a - b);
  }

  function status() {
    return { claimed: true, written: { ...written }, deferred: lastDeferred, unknown: lastUnknown, refused };
  }

  return Object.freeze({ active, withStage, writeInTx, knowsCharacter, corpNameTaken, openOrgCorpIds, status });
}

module.exports = { createFreeCorpsWriter };
