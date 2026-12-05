"use strict";

const { isModuleEnabled } = require("../../config");
const { createPoller } = require("../presence/poller");
const killObservation = require("../adapter/killObservation");
const { TIER, FAVOR_TIER, CORP_MEMORY_METHODS, COUNTER_NAMES, settingsOf } = require("./schema");
const { createCorpMemoryService } = require("./service");
const repo = require("./repository");
const { startTheftSource } = require("./theft");
const { startCorpMemoryAggro, createUnavailableCorpMemoryAggro } = require("./aggro");
const { startCorpMemoryReactions, createUnavailableCorpMemoryReactions,
  CORP_MEMORY_REACTIONS_METHODS } = require("./reactions");
const { marketSettingsOf, createMarketSlot } = require("./market");
const { tradeSettingsOf, tradeStanceOf, bonusOf, NEUTRAL } = require("./trade");

const FEATURE_OFF = Object.freeze({ enabled: false });

const messageOf = (err) => String((err && err.message) || err).slice(0, 160);

function createUnavailableCorpMemory(reason, detail) {
  const why = String(reason || "CORP_MEMORY_UNAVAILABLE");
  const refusal = Object.freeze({ ok: false, reason: why });
  const status = Object.freeze({ state: "unavailable", reason: why, ...(detail ? { detail: String(detail) } : {}),
    kills: "no_wrap", theft: "off", rows: 0, characters: 0, owners: 0,
    counters: Object.freeze(Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]))), lastRefusal: null });
  const none = Object.freeze({ heat: 0, tier: TIER.NONE, kills: 0, lastKillAt: null, lastSystemId: null,
    ownerKind: null, factionId: null });
  const noFavor = Object.freeze({ favor: 0, tier: FAVOR_TIER.NONE, helps: 0, lastHelpAt: null });
  const noRegard = Object.freeze({ grudgeTier: TIER.NONE, favorTier: FAVOR_TIER.NONE, favor: 0 });
  const stopped = Object.freeze({ ok: false, reason: "STOPPED" });
  return Object.freeze({
    addListener: () => refusal,
    favorOf: () => noFavor,
    favoredOf: () => [],
    favoredSuppliersOf: () => [],
    getStatus: () => status,
    grudgesOf: () => [],
    haters: () => [],
    heatOf: () => none,
    onHelp: () => stopped,
    onNpcKill: () => stopped,
    onOffense: () => stopped,
    pruneNow: () => refusal,
    regardOf: () => noRegard,
    stop() {},
    topFavor: () => [],
    topGrudges: () => [],
    tradeStanceOf: () => NEUTRAL,
  });
}

function featureSettingsOf(parse, config, name, logger) {
  const parsed = parse(config);
  if (parsed.ok) return parsed.settings;
  if (!/ missing$/.test(String(parsed.detail))) logger.log(`corpMemory: ${name} off - invalid settings (${parsed.detail})`);
  return FEATURE_OFF;
}

function mountMarketSlot(adapter, slot) {
  if (!adapter || typeof adapter.setCorpMemoryMarketSlot !== "function") return "unavailable:no_adapter";
  try {
    const r = adapter.setCorpMemoryMarketSlot(slot);
    return r && r.ok === true ? "on" : `unavailable:${(r && r.reason) || "no_result"}`;
  } catch (err) {
    return `unavailable:${messageOf(err).slice(0, 80)}`;
  }
}

function helpSinkOf(config, corpMemory) {
  const C = config && config.corpMemory;
  if (!C || C.enabled !== true || C.favorEnabled !== true) return null;
  return corpMemory && typeof corpMemory.onHelp === "function" ? corpMemory : null;
}

function startCorpMemory(deps) {
  try {
    const { config, clock, persistence } = deps || {};
    const logger = deps && deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const C = config && config.corpMemory;
    if (!C || C.enabled !== true) return { ok: false, reason: "disabled_by_config" };
    if (!isModuleEnabled(config, "world")) return { ok: false, reason: "dependency_disabled:world" };
    if (!persistence || persistence.ok !== true || !persistence.store
      || typeof persistence.store.transaction !== "function") {
      return { ok: false, reason: "dependency_disabled:persistence" };
    }
    if (!clock || typeof clock.now !== "function") {
      return { ok: false, reason: "CORP_MEMORY_START_FAILED", detail: "clock" };
    }
    const parsed = settingsOf(config);
    if (!parsed.ok) return { ok: false, reason: "INVALID_SETTINGS", detail: parsed.detail };
    const S = parsed.settings;
    const loaded = persistence.store.transaction("corpMemory.load", (db) => repo.loadAll(db, S.maxRows + 1));
    if (!loaded.ok) return { ok: false, reason: "CORP_MEMORY_LOAD_FAILED", detail: loaded.reason };
    const kills = killObservation.killWrapMounted() === true ? "on" : "no_wrap";
    const service = createCorpMemoryService({ store: persistence.store, settings: S, clock,
      telemetry: deps.telemetry || null, classifyOwner: deps.classifyOwner, nowMs: deps.nowMs, kills,
      readers: S.registryEnabled === true && deps.readers ? deps.readers : null });
    const rows = loaded.value;
    const truncated = rows.length > S.maxRows;
    service.load(truncated ? rows.slice(0, S.maxRows) : rows);
    if (truncated) service.bump("loadTruncated");
    const poller = createPoller({ label: "corpMemory:prune", runPass: () => {
      service.pruneNow();
    }, intervalMs: S.pruneEveryMs, now: () => clock.now(), setTimer: deps.setTimer,
    onError: (err) => logger.log(`corpMemory: prune pass threw - ${messageOf(err)}`) });
    const started = poller.start();
    if (!started.ok) {
      service.stop("start_failed");
      return { ok: false, reason: "CORP_MEMORY_START_FAILED", detail: `prune poller ${started.reason}` };
    }
    const listener = kills === "on" ? Object.freeze({ onNpcKill: (k) => service.onNpcKill(k) }) : null;
    if (listener) killObservation.setCorpMemory(listener);
    let theftSource = null;
    let theft = "off";
    if (S.theftEnabled === true) {
      const t = startTheftSource({ adapter: deps.adapter || null, getEvents: deps.getEvents, config, clock,
        onOffense: (o) => service.onOffense(o), bump: (name) => service.bump(name) });
      if (t.ok) {
        theftSource = t;
        theft = "on";
      } else {
        theft = `unavailable:${String(t.detail || t.reason).slice(0, 80)}`;
      }
    }
    let stopped = false;
    const T = featureSettingsOf(tradeSettingsOf, config, "trade", logger);
    const M = featureSettingsOf(marketSettingsOf, config, "market", logger);
    let market = "off";
    if (M.enabled === true) {
      market = mountMarketSlot(deps.adapter, createMarketSlot({ settings: M, bump: (name) => service.bump(name),
        heatOf: (characterId, ownerId) => (stopped ? null : service.heatOf(characterId, ownerId)) }));
    }
    const marketMounted = market === "on";
    logger.log(`corpMemory: running rows=${service.getStatus().rows}${truncated ? " (truncated)" : ""} kills=${kills}`
      + ` theft=${theft} trade=${T.enabled === true ? "on" : "off"} market=${market}`);
    const stanceOf = (factionId, characterId) => {
      if (stopped || T.enabled !== true) return NEUTRAL;
      const stance = tradeStanceOf(service.regardOf(characterId, factionId), T);
      if (stance.refuse) service.bump("suppliersRefusedGrudge");
      return stance;
    };
    const favoredSuppliersOf = (factionId, limit) => {
      if (stopped || T.enabled !== true || T.maxFavoredPerReview < 1) return [];
      const max = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, T.maxFavoredPerReview)
        : T.maxFavoredPerReview;
      const out = service.favoredOf(factionId, { minTier: T.favoredMinTier, limit: max })
        .map((f) => Object.freeze({ characterId: f.characterId, favor: f.favor, tier: f.tier,
          bonusPermille: bonusOf(f.tier, T) }));
      if (out.length > 0) service.bump("suppliersFavored", out.length);
      return out;
    };
    const facade = {
      addListener: (l) => service.addListener(l),
      favorOf: (characterId, ownerId) => service.favorOf(characterId, ownerId),
      favoredOf: (ownerId, opts) => service.favoredOf(ownerId, opts),
      favoredSuppliersOf,
      getStatus: () => Object.freeze({ ...service.getStatus(), theft: theftSource ? theftSource.getStatus() : theft,
        trade: T.enabled === true ? "on" : "off", market }),
      grudgesOf: (characterId, opts) => service.grudgesOf(characterId, opts),
      haters: (ownerId, opts) => service.haters(ownerId, opts),
      heatOf: (characterId, ownerId) => service.heatOf(characterId, ownerId),
      onHelp: (h) => service.onHelp(h),
      onNpcKill: (k) => service.onNpcKill(k),
      onOffense: (o) => service.onOffense(o),
      pruneNow: () => service.pruneNow(),
      regardOf: (characterId, factionId) => service.regardOf(characterId, factionId),
      stop(reason) {
        if (stopped) return;
        stopped = true;
        if (listener && killObservation.getCorpMemory() === listener) killObservation.setCorpMemory(null);
        if (theftSource) theftSource.unsubscribe();
        if (marketMounted) mountMarketSlot(deps.adapter, null);
        poller.stop();
        service.stop(reason);
      },
      topFavor: (limit) => service.topFavor(limit),
      topGrudges: (limit) => service.topGrudges(limit),
      tradeStanceOf: stanceOf,
    };
    return { ok: true, corpMemory: Object.freeze(facade) };
  } catch (err) {
    return { ok: false, reason: "CORP_MEMORY_START_FAILED", detail: messageOf(err) };
  }
}

module.exports = { startCorpMemory, createUnavailableCorpMemory, helpSinkOf, CORP_MEMORY_METHODS, startCorpMemoryAggro,
  createUnavailableCorpMemoryAggro, startCorpMemoryReactions, createUnavailableCorpMemoryReactions,
  CORP_MEMORY_REACTIONS_METHODS };
