"use strict";

const { performance } = require("node:perf_hooks");
const { createKnowledge } = require("./knowledge");
const { ruleFor, recordRuleFor, filterRowset, filterDict, filterRecords } = require("./filters");
const { currentScope } = require("../adapter/mapScope");
const { loadMapSeams, mapSeamDrift, installMapScope, mapServiceTextReader } = require("../adapter/mapScopeWrap");

const MAX_DETAIL = 120;

function emptyState() {
  return { scopes: 0, filtered: 0, rowsRemoved: 0, entriesRemoved: 0, recordsRemoved: 0, incursionsRemoved: 0,
    unmatched: 0, knowledgeReads: 0, knowledgeErrors: 0, errors: 0, maxKnowledgeMs: 0 };
}

const REMOVED_KEY_OF_KIND = Object.freeze({ sovRows: "recordsRemoved", incursions: "incursionsRemoved" });

function inactive(reason, detail) {
  return Object.freeze({
    ok: false,
    active: false,
    reason,
    detail: detail || null,
    rowsetFilter: (_header, rows) => rows,
    dictFilter: (entries) => entries,
    recordFilter: (_sourceName, records) => records,
    getState: emptyState,
    release() {},
  });
}

function messageOf(err) {
  return String((err && err.message) || err).slice(0, MAX_DETAIL);
}

function keepGroupsOf(settings) {
  const ids = Array.isArray(settings.fogOfWarSystemItemsKeepGroupIds) ? settings.fogOfWarSystemItemsKeepGroupIds : [];
  return new Set(ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0));
}

function startFogOfWar(deps) {
  const settings = deps && deps.settings;
  const logger = deps && deps.logger;
  if (!settings || settings.fogOfWarEnabled !== true) return inactive("disabled");
  const adapter = deps.adapter || {};
  const readText = typeof deps.readMapServiceText === "function" ? deps.readMapServiceText
    : mapServiceTextReader(adapter.getServerSrc);
  const now = typeof deps.now === "function" ? deps.now : () => performance.now();
  const loaded = loadMapSeams(adapter.requireGame, readText);
  if (!loaded.ok) return inactive(loaded.reason, loaded.detail);
  const drift = mapSeamDrift(loaded.seams.mapServiceText);
  if (!drift.ok) return inactive(drift.reason, drift.detail);

  const keepGroupIds = keepGroupsOf(settings);
  const knowledge = createKnowledge({ readVisitRows: loaded.seams.readVisitRows });
  const counters = emptyState();
  let active = true;

  function log(line) {
    try {
      if (logger && typeof logger.log === "function") logger.log(line);
    } catch (_err) {
    }
  }

  function noteKnowledgeError(reason) {
    counters.knowledgeErrors += 1;
    if (counters.knowledgeErrors === 1) log(`fog of war: visits unreadable - ${reason}; map passed unchanged`);
  }

  function noteError(err) {
    counters.errors += 1;
    if (counters.errors === 1) log(`fog of war: filter failed, map passed unchanged - ${messageOf(err)}`);
  }

  function knownFor(characterID, currentSystemID) {
    counters.knowledgeReads += 1;
    const started = now();
    let result;
    try {
      result = knowledge.knownSystems(characterID, currentSystemID);
    } catch (_err) {
      result = { ok: false, reason: "READ_FAILED" };
    }
    const spent = now() - started;
    if (spent > counters.maxKnowledgeMs) counters.maxKnowledgeMs = spent;
    if (!result || result.ok !== true) noteKnowledgeError((result && result.reason) || "READ_FAILED");
    return result;
  }

  function scopedRule(find = ruleFor) {
    if (!active) return null;
    const scope = currentScope();
    if (!scope) return null;
    const rule = find(scope.method);
    return rule ? { scope, rule } : null;
  }

  function knownOf(scope) {
    const result = scope.known();
    return result && result.ok === true ? result.known : null;
  }

  function note(result, removedKey) {
    if (result.unmatched) counters.unmatched += 1;
    if (result.removed > 0) {
      counters.filtered += 1;
      counters[removedKey] += result.removed;
    }
  }

  function rowsetFilter(header, rows) {
    try {
      const hit = scopedRule();
      if (hit === null) return rows;
      const known = knownOf(hit.scope);
      if (known === null) return rows;
      const result = filterRowset(hit.rule, header, rows, { known, args: hit.scope.args, keepGroupIds });
      note(result, "rowsRemoved");
      return result.rows;
    } catch (err) {
      noteError(err);
      return rows;
    }
  }

  function dictFilter(entries) {
    try {
      const hit = scopedRule();
      if (hit === null) return entries;
      const known = knownOf(hit.scope);
      if (known === null) return entries;
      const result = filterDict(hit.rule, entries, { known, args: hit.scope.args, keepGroupIds });
      note(result, "entriesRemoved");
      return result.entries;
    } catch (err) {
      noteError(err);
      return entries;
    }
  }

  function recordFilter(sourceName, records) {
    try {
      const hit = scopedRule(recordRuleFor);
      if (hit === null || !hit.rule.sources.includes(sourceName)) return records;
      const known = knownOf(hit.scope);
      if (known === null) return records;
      const result = filterRecords(hit.rule, records, { known });
      note(result, REMOVED_KEY_OF_KIND[hit.rule.kind]);
      return result.records;
    } catch (err) {
      noteError(err);
      return records;
    }
  }

  const wrap = installMapScope(loaded.seams, {
    scoped: (method) => ruleFor(method) !== null || recordRuleFor(method) !== null,
    knownFor,
    onScope: () => { counters.scopes += 1; },
    onNoCharacter: () => noteKnowledgeError("NO_CHARACTER"),
  });
  if (!wrap.ok) return inactive("SEAM_UNAVAILABLE", `MapService.callMethod ${wrap.reason}`);

  function release() {
    if (!active) return;
    active = false;
    wrap.restore();
  }

  return Object.freeze({
    ok: true,
    active: true,
    reason: null,
    detail: null,
    keepGroupIds: Object.freeze([...keepGroupIds]),
    rowsetFilter,
    dictFilter,
    recordFilter,
    getState: () => ({ ...counters, active }),
    release,
  });
}

function describeFogOfWar(controller) {
  if (controller && controller.ok === true) {
    const groups = controller.keepGroupIds.length > 0 ? controller.keepGroupIds.join(", ") : "none";
    return `fog of war: on - map data of visited systems only (system objects kept: groups ${groups})`;
  }
  const reason = (controller && controller.reason) || "NOT_STARTED";
  const detail = controller && controller.detail ? ` ${controller.detail}` : "";
  return `fog of war: off - ${reason}${detail}`;
}

module.exports = { startFogOfWar, describeFogOfWar };
