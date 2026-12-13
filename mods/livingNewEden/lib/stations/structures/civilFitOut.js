"use strict";

const C = require("../civil/schema");
const { CIVIL_ROLES, LARGE_FAMILY } = require("../civil/data/roles");
const RIGS = require("../civil/data/rigs");
const { createPoller } = require("../../presence/poller");
const { isThenable } = require("../../adapter/maybeAsync");
const { MAX_PROJECTED_CAP: MAX_SCAN_ROWS } = require("./civilSource");
const { SCHEMA } = require("../../../config");

const T = C.TABLE_NAME;
const FIT_PREFIX = "civilStructures.fitOut";
const ONLINE_SERVICE = "ONLINE";
const NO_ACCESS = Object.freeze({ access: false });

const RANGE_KEYS = Object.freeze({ rigs: ["maxFitsPerPass", "perStructure"], services: ["maxPatchesPerPass"] });

function schemaRangeOf(group, key) {
  const row = SCHEMA.find((r) => r.key === `civilStructures.${group}.${key}`);
  if (!row || !Number.isSafeInteger(row.min) || !Number.isSafeInteger(row.max)) {
    throw new Error(`config row civilStructures.${group}.${key} missing`);
  }
  return Object.freeze([row.min, row.max]);
}

const RANGES = Object.freeze(Object.fromEntries(Object.entries(RANGE_KEYS).map(([group, keys]) =>
  [group, Object.freeze(Object.fromEntries(keys.map((key) => [key, schemaRangeOf(group, key)])))])));

const SQL = Object.freeze({
  pendingRigs: "SELECT civil_id, role, structure_family, owner_corporation_id, evejs_item_id "
    + `FROM ${T} WHERE evejs_item_id IS NOT NULL AND state = '${C.ONLINE}' AND rigs_fitted_at IS NULL `
    + "AND civil_id NOT IN (SELECT value FROM json_each(?)) ORDER BY civil_id LIMIT ?",
  markRigs: `UPDATE ${T} SET rigs_fitted_at = ? WHERE civil_id = ? AND evejs_item_id = ? AND state = '${C.ONLINE}' `
    + "AND rigs_fitted_at IS NULL",
  online: `SELECT civil_id, role, evejs_item_id FROM ${T} WHERE evejs_item_id IS NOT NULL AND state = '${C.ONLINE}' `
    + "ORDER BY civil_id LIMIT ?",
});

const detailOf = (err) => String((err && err.message) || err).slice(0, 120);
const reasonOf = (r) => String((r && (r.reason || r.errorMsg)) || "UNKNOWN");
const RETRY_REASONS = new Set(["STRUCTURES_SEAM_UNAVAILABLE", "GRANT_AMBIGUOUS", "SEAM_ERROR"]);
const retryable = (r) => Boolean(r) && RETRY_REASONS.has(r.reason);
const RECEIPT_MISMATCH = "RECEIPT_MISMATCH";
const LARGE_FAMILIES = new Set(Object.values(LARGE_FAMILY));
const SERVICES_BY_ROLE = new Map(CIVIL_ROLES.map((r) => [r.role, r.services]));

function fitOutSettingsOf(config) {
  const civil = (config && config.civilStructures) || {};
  const out = {};
  for (const group of Object.keys(RANGES)) {
    const given = civil[group] && typeof civil[group] === "object" ? civil[group] : {};
    const value = (key) => given[key];
    const g = { enabled: value("enabled") === true };
    for (const key of Object.keys(RANGES[group])) {
      const v = value(key);
      const [min, max] = RANGES[group][key];
      if (!Number.isSafeInteger(v) || v < min || v > max) {
        return { ok: false, reason: "CIVIL_FIT_OUT_SETTINGS_INVALID", detail: `civilStructures.${group}.${key}` };
      }
      g[key] = v;
    }
    out[group] = Object.freeze(g);
  }
  return { ok: true, settings: Object.freeze(out) };
}

function serviceStatesOfRole(role) {
  const ids = SERVICES_BY_ROLE.get(role);
  if (!ids || ids.length === 0) return null;
  const out = {};
  for (const id of ids) out[String(id)] = ONLINE_SERVICE;
  return out;
}

function rigTypesFor(role, family, perStructure) {
  const byRole = Object.prototype.hasOwnProperty.call(RIGS.CIVIL_RIGS, role) ? RIGS.CIVIL_RIGS[role] : null;
  if (byRole === null || perStructure <= 0) return null;
  const list = byRole[LARGE_FAMILIES.has(family) ? "large" : "medium"];
  const picked = list.slice(0, Math.min(perStructure, RIGS.RIG_SLOT_FLAGS.length));
  return picked.length > 0 ? picked : null;
}

function rigReceiptPrefix(civilId, structureId) {
  return `civil-rig:${civilId}:${structureId}`;
}

function missingServices(wanted, onlineIds) {
  if (wanted === null) return false;
  if (!Array.isArray(onlineIds)) return false;
  return Object.keys(wanted).some((id) => !onlineIds.includes(Number(id)));
}

function createCivilFitOut(deps) {
  const { store, seam, clock, worldSeed, settings } = deps;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
  const refusedRigs = new Set();
  const servicesDone = new Set();
  const status = { passes: 0, rigsFitted: 0, rigsRefused: 0, rigsReceiptMismatch: 0, servicesPatched: 0,
    servicesRefused: 0, lastError: null };
  let poller = null;
  let running = false;

  const log = (line) => {
    try {
      logger.log(`${FIT_PREFIX}: ${line}`);
    } catch (_err) {
    }
  };
  const tagOf = (civilId) => ({ civilId, world: worldSeed });

  function read(name, fn) {
    const tx = store.transaction(`${FIT_PREFIX}.${name}`, fn);
    if (!tx || !tx.ok) {
      status.lastError = `${name}:${reasonOf(tx)}`;
      return null;
    }
    return tx.value;
  }

  function rigsStep(now) {
    const S = settings.rigs;
    if (!S.enabled || S.perStructure <= 0) return;
    if (typeof seam.fitCivilStructureRigs !== "function") {
      status.lastError = "RIGS:STRUCTURES_SEAM_UNAVAILABLE";
      return;
    }
    const rows = read("rigsRead", (db) => db.prepare(SQL.pendingRigs)
      .all(JSON.stringify([...refusedRigs].sort()), S.maxFitsPerPass));
    if (rows === null) return;
    const done = [];
    for (const row of rows) {
      const structureId = Number(row.evejs_item_id);
      const rigTypeIds = rigTypesFor(row.role, row.structure_family, S.perStructure);
      if (rigTypeIds === null) {
        done.push([row.civil_id, structureId]);
        continue;
      }
      const r = seam.fitCivilStructureRigs({ structureId, tag: tagOf(row.civil_id),
        ownerCorpId: Number(row.owner_corporation_id), rigTypeIds,
        receiptKeyPrefix: rigReceiptPrefix(row.civil_id, structureId), dataVersion: RIGS.RIGS_DATA_VERSION, at: now });
      if (r && r.ok === true) {
        status.rigsFitted += 1;
        done.push([row.civil_id, structureId]);
        continue;
      }
      status.rigsRefused += 1;
      status.lastError = `RIGS:${reasonOf(r)}`;
      if (!retryable(r)) refusedRigs.add(row.civil_id);
      if (r && r.reason === RECEIPT_MISMATCH) {
        status.rigsReceiptMismatch += 1;
        log(`rigs ${row.civil_id} receipt mismatch (${String(r.detail || "")})`);
        continue;
      }
      log(`rigs ${row.civil_id} refused (${reasonOf(r)}${r && r.detail ? ` ${r.detail}` : ""})`);
    }
    if (done.length === 0) return;
    read("rigsMark", (db) => {
      const s = db.prepare(SQL.markRigs);
      for (const [civilId, structureId] of done) s.run(now, civilId, structureId);
      return true;
    });
  }

  function servicesStep(now) {
    const S = settings.services;
    if (!S.enabled) return 0;
    const rows = read("servicesRead", (db) => db.prepare(SQL.online).all(MAX_SCAN_ROWS));
    if (rows === null) return 0;
    let patched = 0;
    for (const row of rows) {
      if (patched >= S.maxPatchesPerPass) break;
      const structureId = Number(row.evejs_item_id);
      if (servicesDone.has(structureId)) continue;
      const wanted = serviceStatesOfRole(row.role);
      if (wanted === null) {
        servicesDone.add(structureId);
        continue;
      }
      const got = seam.getCivilStructure(structureId, NO_ACCESS);
      if (!got || got.ok !== true) {
        status.lastError = `SERVICES:${reasonOf(got)}`;
        return patched;
      }
      const view = got.row;
      if (!view || view.destroyedAt !== null || !view.tag || view.tag.civilId !== row.civil_id) continue;
      if (!missingServices(wanted, view.onlineServiceIds)) {
        servicesDone.add(structureId);
        continue;
      }
      const r = seam.updateCivilTaggedStructure(structureId, tagOf(row.civil_id), { serviceStates: wanted, at: now });
      patched += 1;
      if (r && r.ok === true) {
        status.servicesPatched += 1;
        servicesDone.add(structureId);
      } else {
        status.servicesRefused += 1;
        status.lastError = `SERVICES:${reasonOf(r)}`;
        if (!retryable(r)) servicesDone.add(structureId);
        log(`services ${row.civil_id} refused (${reasonOf(r)})`);
      }
    }
    return patched;
  }

  function runPass() {
    if (!running) return undefined;
    status.passes += 1;
    try {
      const now = clock.now();
      rigsStep(now);
      if (servicesStep(now) > 0) {
        const flushed = seam.flushStructures();
        if (isThenable(flushed)) {
          return Promise.resolve(flushed).then((f) => {
            if (!f || f.ok !== true) log(`flush refused (${reasonOf(f)})`);
          }, (err) => log(`flush failed - ${detailOf(err)}`));
        }
        if (!flushed || flushed.ok !== true) log(`flush refused (${reasonOf(flushed)})`);
      }
    } catch (err) {
      status.lastError = `PASS:${detailOf(err)}`;
      log(`pass failed - ${detailOf(err)}`);
    }
    return undefined;
  }

  function start() {
    if (running) return { ok: true };
    running = true;
    poller = createPoller({ runPass, intervalMs: deps.passMs, now: () => clock.now(), setTimer: deps.setTimer,
      onError: (err) => log(`timer error - ${detailOf(err)}`) });
    const started = poller.start();
    if (started && started.ok === false) {
      running = false;
      return { ok: false, reason: `poller ${reasonOf(started)}` };
    }
    return { ok: true };
  }

  function stop() {
    running = false;
    if (poller) poller.stop();
  }

  const getStatus = () => Object.freeze({ ...status, refusedRigs: refusedRigs.size, servicesDone: servicesDone.size });

  return Object.freeze({ start, stop, runPass, getStatus });
}

module.exports = { createCivilFitOut, fitOutSettingsOf, serviceStatesOfRole, rigTypesFor, rigReceiptPrefix,
  RANGES, FIT_PREFIX };
