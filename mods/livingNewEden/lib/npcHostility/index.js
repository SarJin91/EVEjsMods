"use strict";

const { COUNTER_KEYS, MAX_DETAIL_LENGTH, NPC_HOSTILITY_METHODS, settingsOf } = require("./schema");
const { buildStandingHostility, countPairs } = require("./rules");
const { createNpcHostility } = require("./service");

const SEAM_UNAVAILABLE = "NPC_HOSTILITY_SEAM_UNAVAILABLE";
const ADAPTER_METHODS = Object.freeze(["getNpcHostilityScene", "checkNpcHostilityScene", "readNpcStandingRows"]);

const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL_LENGTH);

function createUnavailableNpcHostility(reason, detail) {
  const why = String(reason || "NPC_HOSTILITY_UNAVAILABLE");
  const refusal = Object.freeze({ ok: false, reason: why });
  const status = Object.freeze({ state: why === "disabled_by_config" ? "disabled_by_config" : "unavailable",
    reason: why, ...(detail ? { detail: String(detail) } : {}), attackers: 0, targets: 0, owners: 0, responders: 0, countering: 0,
    counters: Object.freeze({ ...Object.fromEntries(COUNTER_KEYS.map((key) => [key, 0])),
      refusedBy: Object.freeze({}) }) });
  return Object.freeze({
    scan: () => refusal,
    sync: () => refusal,
    releaseOwner: () => Object.freeze({ ok: true, released: 0 }),
    releaseSystem: () => Object.freeze({ ok: true, released: 0 }),
    ownsFlag: () => false,
    isHostile: () => false,
    getStatus: () => status,
    stop() {},
    ownerOf: () => null,
  });
}

function startNpcHostility(deps) {
  try {
    const { config, adapter, clock } = deps || {};
    const section = config && config.npcHostility;
    if (!section || section.enabled !== true) return { ok: false, reason: "disabled_by_config" };
    const parsed = settingsOf(config);
    if (!parsed.ok) return { ok: false, reason: "INVALID_SETTINGS", detail: parsed.detail };
    if (!clock || typeof clock.now !== "function") {
      return { ok: false, reason: "NPC_HOSTILITY_START_FAILED", detail: "clock" };
    }
    const absent = adapter ? ADAPTER_METHODS.filter((name) => typeof adapter[name] !== "function") : ADAPTER_METHODS;
    if (absent.length > 0) return { ok: false, reason: SEAM_UNAVAILABLE, detail: absent.join(",") };
    const check = adapter.checkNpcHostilityScene();
    if (!check || check.ok !== true) {
      const detail = check && Array.isArray(check.missing) ? check.missing.join(",")
        : (check && check.reason) || "NO_RESULT";
      return { ok: false, reason: SEAM_UNAVAILABLE, detail };
    }
    const read = adapter.readNpcStandingRows();
    if (!read || read.ok !== true) {
      return { ok: false, reason: SEAM_UNAVAILABLE, detail: (read && read.reason) || "NO_RESULT" };
    }
    if (!Array.isArray(read.rows) || read.rows.length === 0) return { ok: false, reason: "NPC_STANDINGS_EMPTY" };
    const settings = parsed.settings;
    const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const service = createNpcHostility({ scene: adapter.getNpcHostilityScene(), standingRows: read.rows,
      friendly: deps.friendly, getAffiliation: deps.getAffiliation, getTrafficPresented: deps.getTrafficPresented, settings, clock, telemetry: deps.telemetry || null,
      logger, nowMs: deps.nowMs });
    const stats = countPairs(read.rows, buildStandingHostility(read.rows, deps.friendly, settings));
    logger.log(`npcHostility: running pairs=${stats.pairs} hostilePairs=${stats.hostilePairs}`);
    return { ok: true, npcHostility: service };
  } catch (err) {
    return { ok: false, reason: "NPC_HOSTILITY_START_FAILED", detail: messageOf(err) };
  }
}

module.exports = { startNpcHostility, createUnavailableNpcHostility, NPC_HOSTILITY_METHODS, ADAPTER_METHODS };
