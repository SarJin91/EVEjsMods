"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { isModuleEnabled } = require("../../config");
const { createPoller } = require("../presence/poller");
const killObservation = require("../adapter/killObservation");
const scanObservation = require("../adapter/scanObservation");
const { LEVELS } = require("./data/levels");
const { createBountyService, COUNTER_NAMES } = require("./service");
const { loadPool } = require("./portraits");
const { isAllianceSlot } = require("../util/allianceSlots");
const { LAYER_ID, MIN_REFRESH_MS, layerSettingsOf, buildBountyLayer } = require("./observerLayer");

const BOUNTY_METHODS = Object.freeze(["getStatus", "stop", "runPassNow", "residentsFor", "listBoardRows",
  "postFameBounty", "listMapSightings", "listWantedTab", "gangFactionOf", "leadsFor"]);
const FAME_DISABLED = Object.freeze({ outcome: "disabled" });
const MAX_FACTION_IDS_TEXT = 200;

const messageOf = (err) => String((err && err.message) || err);

function parseFactionIds(text) {
  if (typeof text !== "string" || text.length > MAX_FACTION_IDS_TEXT) return null;
  const out = [];
  for (const part of text.split(",")) {
    const s = part.trim();
    if (s === "") continue;
    if (!/^[0-9]+$/.test(s)) return null;
    const id = Number(s);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    if (!out.includes(id)) out.push(id);
  }
  return out.length > 0 ? out : null;
}

function dropAllianceSlots(ids) {
  const kept = [];
  const dropped = [];
  for (const id of Array.isArray(ids) ? ids : []) (isAllianceSlot(id) ? dropped : kept).push(id);
  return { kept, dropped };
}

function portraitDirOf(dir, dataDir) {
  const text = typeof dir === "string" ? dir.trim() : "";
  if (text === "" || path.isAbsolute(text)) return text;
  if (typeof dataDir !== "string" || dataDir === "") return null;
  return path.resolve(dataDir, "..", "..", text);
}

function createUnavailableBounty(reason, detail) {
  const why = String(reason || "BOUNTY_UNAVAILABLE");
  const status = Object.freeze({ state: "unavailable", reason: why, ...(detail ? { detail: String(detail) } : {}) });
  const refusal = Object.freeze({ ok: false, reason: why === "BOUNTY_DISABLED" ? "BOUNTY_DISABLED" : "NOT_READY" });
  return Object.freeze({ getStatus: () => status, stop() {}, runPassNow: () => refusal, residentsFor: () => refusal,
    listBoardRows: () => refusal, postFameBounty: () => FAME_DISABLED, listMapSightings: () => refusal,
    listWantedTab: () => refusal, gangFactionOf: () => refusal, leadsFor: () => refusal });
}

function registerObserverLayer({ deps, config, P, service, clock, logger }) {
  const views = deps.views;
  const observer = config.observer || {};
  const L = layerSettingsOf(P);
  if (!L.enabled || observer.galaxyEnabled !== true || !views || typeof views.registerView !== "function") return null;
  const inGameMap = config.inGameMap || {};
  try {
    const r = views.registerView(LAYER_ID, buildBountyLayer({ clock, getGovernor: deps.getGovernor,
      listSightings: (q) => service.listMapSightings(q),
      leadCounts: (now) => service.leadCountsBySystem(now),
      regionNameOf: (regionId) => service.regionNameOf(regionId),
      settings: { areaMax: inGameMap.windowBountyAreaMaxSystems, maxSystems: L.maxSystems,
        refreshMs: Math.max(MIN_REFRESH_MS, P.passMs) } }));
    if (r && r.ok === true && typeof r.unregister === "function") return r;
    logger.log(`bounty: view ${LAYER_ID} not registered - ${(r && r.reason) || "no result"}`);
  } catch (err) {
    logger.log(`bounty: view ${LAYER_ID} not registered - ${messageOf(err)}`);
  }
  return null;
}

function startBounty(deps) {
  try {
    const { config, persistence, clock } = deps || {};
    const P = config && config.bountyHunters;
    if (!P || P.enabled !== true || !isModuleEnabled(config, "world")) return { ok: false, reason: "disabled_by_config" };
    if (!isModuleEnabled(config, "virtualCorps")) return { ok: false, reason: "dependency_disabled:virtualCorps" };
    if (!persistence || persistence.ok !== true || !persistence.store) {
      return { ok: false, reason: "dependency_disabled:persistence" };
    }
    if (!clock || typeof clock.now !== "function") return { ok: false, reason: "BOUNTY_START_FAILED", detail: "clock" };
    const parsed = parseFactionIds(P.factionIds);
    if (!parsed) return { ok: false, reason: "BOUNTY_START_FAILED", detail: "factionIds" };
    const slotFilter = dropAllianceSlots(parsed);
    const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    if (slotFilter.dropped.length > 0) {
      logger.log(`bounty: alliance faction slots ignored in factionIds (${slotFilter.dropped.join(",")})`);
    }
    if (slotFilter.kept.length === 0) return { ok: false, reason: "BOUNTY_START_FAILED", detail: "factionIds" };
    const factionIds = slotFilter.kept;
    if (typeof deps.homeStationOf !== "function" || typeof deps.bloodlinesOf !== "function") {
      return { ok: false, reason: "BOUNTY_START_FAILED", detail: "homeStationOf/bloodlinesOf" };
    }
    const worldSeed = Number.isSafeInteger(persistence.worldSeed) ? persistence.worldSeed
      : (typeof persistence.store.getWorldSeed === "function" ? persistence.store.getWorldSeed() : undefined);
    if (!Number.isSafeInteger(worldSeed)) return { ok: false, reason: "BOUNTY_START_FAILED", detail: "worldSeed" };
    const liveWanted = P.liveEnabled === true;
    const liveState = !liveWanted ? null : killObservation.killWrapMounted() === true ? "on" : "no_wrap";
    const settings = liveState === "no_wrap" ? Object.freeze({ ...P, liveEnabled: false }) : P;

    const portraitDir = portraitDirOf(P.portraitPoolDir, config.dataDir);
    const pool = portraitDir === "" ? { ok: true, off: true, files: [] }
      : portraitDir === null ? { ok: false, reason: "POOL_DIR_UNRESOLVED" }
        : loadPool({ dir: portraitDir, maxFiles: P.portraitPoolMaxFiles, maxBytes: P.portraitMaxFileBytes,
          fs: deps.fs || fs });
    const portraitSeams = pool.ok && !pool.off && typeof deps.getPortraitSeams === "function"
      ? deps.getPortraitSeams() : null;
    if (portraitDir !== "") {
      logger.log(!pool.ok ? `bounty: portraits off - ${pool.reason}${pool.detail ? ` ${pool.detail}` : ""}`
        : `bounty: portraits pool=${pool.files.length} skipped=${pool.skipped}`
          + (portraitSeams ? "" : " seam=unavailable"));
    }
    const service = createBountyService({ store: persistence.store, worldSeed, settings, factionIds,
      portraitPool: pool.ok && portraitSeams ? pool.files : null, portraitSeams,
      readPortraitFile: (file) => (deps.fs || fs).readFileSync(file),
      levels: LEVELS, getGraph: deps.getGraph, getVirtualCorps: deps.getVirtualCorps,
      homeStationOf: deps.homeStationOf, bloodlinesOf: deps.bloodlinesOf, excludedRegionIds: deps.excludedRegionIds,
      systemFactionsOf: deps.systemFactionsOf,
      ownerCharacterBudget: config.virtualCorps ? config.virtualCorps.ownerCharacterBudget : 0,
      telemetry: deps.telemetry || null, logger, nowMs: deps.nowMs,
      getPresence: deps.getPresence, getBountyScene: deps.getBountyScene, characterNameOf: deps.characterNameOf,
      onResidentsChanged: typeof deps.onResidentsChanged === "function" ? deps.onResidentsChanged : null,
      admitScene: typeof deps.admitScene === "function" ? deps.admitScene : null,
      rewardCreditIsk: deps.rewardCreditIsk, sendCharacterSystemLine: deps.sendCharacterSystemLine,
      rollOfficerLoot: deps.rollOfficerLoot,
      getHuntScene: deps.getHuntScene, getHuntParams: deps.getHuntParams,
      createNemesisStep: typeof deps.createNemesisStep === "function" ? deps.createNemesisStep : null,
      nemesisSettings: config.nemesis || null,
      fameSettings: config.fame || null,
      typesKnown: typeof deps.typesKnown === "function" ? deps.typesKnown : null,
      ewarProfilesOf: typeof deps.ewarProfilesOf === "function" ? deps.ewarProfilesOf : null,
      getNotices: typeof deps.getNotices === "function" ? deps.getNotices : null,
      getChatterAi: typeof deps.getChatterAi === "function" ? deps.getChatterAi : null,
      readFactionNames: typeof deps.readFactionNames === "function" ? deps.readFactionNames : null,
      fameHighsec: deps.fameHighsec && typeof deps.fameHighsec === "object" ? deps.fameHighsec : null,
      getConcord: typeof deps.getConcord === "function" ? deps.getConcord : null,
      getNpcHostility: typeof deps.getNpcHostility === "function" ? deps.getNpcHostility : null,
      getAffiliation: typeof deps.getAffiliation === "function" ? deps.getAffiliation : null,
      defer: typeof deps.defer === "function" ? deps.defer : (fn) => setImmediate(fn),
      journal: persistence.journal || null });
    const booted = service.boot(clock.now());
    if (!booted.ok) {
      service.stop();
      return { ok: false, reason: "BOUNTY_START_FAILED", detail: `${booted.reason}:${booted.detail || ""}` };
    }
    const poller = createPoller({
      runPass: () => service.runPass(clock.now()),
      intervalMs: P.passMs,
      now: () => clock.now(),
      setTimer: deps.setTimer,
      onError: (err) => logger.log(`bounty: pass threw - ${messageOf(err)}`),
    });
    const started = poller.start();
    if (!started.ok) {
      service.stop();
      return { ok: false, reason: "BOUNTY_START_FAILED", detail: `poller ${started.reason}` };
    }
    let payInFlight = false;
    const payPoller = P.payoutEnabled === true ? createPoller({
      runPass: () => {
        if (payInFlight) return;
        payInFlight = true;
        service.runPayoutPass(clock.now()).then(() => { payInFlight = false; }, (err) => {
          payInFlight = false;
          logger.log(`bounty: payout pass threw - ${messageOf(err)}`);
        });
      },
      intervalMs: P.payoutPassMs,
      now: () => clock.now(),
      setTimer: deps.setTimer,
      onError: (err) => logger.log(`bounty: payout pass threw - ${messageOf(err)}`),
    }) : null;
    const payStarted = payPoller ? payPoller.start() : { ok: true };
    if (!payStarted.ok) {
      poller.stop();
      service.stop();
      return { ok: false, reason: "BOUNTY_START_FAILED", detail: `payout poller ${payStarted.reason}` };
    }
    const st = service.getStatus();
    const leadState = P.leadEnabled !== true ? "off" : scanObservation.isScanWrapMounted() === true ? "on" : "no_wrap";
    logger.log(`bounty: running gangs=${P.maxGangs} slots=${st.slots} maxActive=${P.maxActive}`
      + ` factions=${factionIds.join(",")}`
      + ` active=${st.active} recovered=${st.counters.recovered} lead=${leadState}`
      + (liveState === "on" ? ` live=on maxLive=${P.maxLive}` : liveState === "no_wrap" ? " live=no_wrap" : "")
      + (P.payoutEnabled === true ? ` payouts=on pending=${st.payouts ? st.payouts.pending : 0}` : ""));
    if (liveState === "no_wrap") {
      logger.log("bounty: LIVE not started - the NPC kill wrap (factionKillStandingRuntime) is not mounted");
    }
    const killListener = liveState === "on"
      ? Object.freeze({ onNpcKill: (obs) => service.onNpcKill(obs, clock.now()) }) : null;
    if (killListener) killObservation.setBounty(killListener);
    const leadListener = P.leadEnabled === true ? Object.freeze({ onProbeScan: (scan) => {
      try {
        return service.onProbeScan(scan);
      } catch (err) {
        return { ok: false, reason: "LEAD_FAILED", detail: messageOf(err) };
      }
    } }) : null;
    if (leadListener) scanObservation.setBountyLeadScan(leadListener);
    const layer = registerObserverLayer({ deps, config, P, service, clock, logger });
    const facade = {
      getStatus: () => (liveState ? Object.freeze({ ...service.getStatus(), liveState }) : service.getStatus()),
      runPassNow: () => service.runPass(clock.now()),
      residentsFor: (systemIds, now) => service.residentsFor(systemIds, now),
      gangFactionOf: (gangId) => service.gangFactionOf(gangId),
      listBoardRows: (q) => {
        try {
          return service.listBoardRows(q);
        } catch (_err) {
          return { ok: false, reason: "BOARD_FAILED" };
        }
      },
      listMapSightings: (q) => {
        try {
          return service.listMapSightings(q);
        } catch (_err) {
          return { ok: false, reason: "MAP_FAILED" };
        }
      },
      listWantedTab: (q) => {
        try {
          return service.listWantedTab(q);
        } catch (_err) {
          return { ok: false, reason: "TAB_FAILED" };
        }
      },
      leadsFor: (q) => {
        try {
          return service.leadsFor(q);
        } catch (_err) {
          return { ok: false, reason: "LEADS_FAILED" };
        }
      },
      postFameBounty: (spec) => {
        try {
          return service.postFameBounty(spec);
        } catch (err) {
          return { outcome: "failed", reason: messageOf(err) };
        }
      },
      stop() {
        if (service.isStopped()) return;
        if (killListener && killObservation.getBounty() === killListener) killObservation.setBounty(null);
        if (leadListener && scanObservation.getBountyLeadScan() === leadListener) {
          scanObservation.setBountyLeadScan(null);
        }
        poller.stop();
        if (payPoller) payPoller.stop();
        if (layer) {
          try {
            layer.unregister();
          } catch (err) {
            logger.log(`bounty: view ${LAYER_ID} unregister failed - ${messageOf(err)}`);
          }
        }
        service.stop();
      },
    };
    return { ok: true, bounty: Object.freeze(facade) };
  } catch (err) {
    return { ok: false, reason: "BOUNTY_START_FAILED", detail: messageOf(err) };
  }
}

module.exports = { startBounty, createUnavailableBounty, parseFactionIds, dropAllianceSlots, portraitDirOf,
  BOUNTY_METHODS,
  COUNTER_NAMES };
