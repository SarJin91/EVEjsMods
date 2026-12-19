"use strict";

const { formatProbeLog } = require("./adapter/index");
const { applyIndustrySpeed, describeIndustrySpeed } = require("./adapter/industrySpeed");
const { registerStationTypes, describeStationTypes } = require("./adapter/structureTypes");
const { PILLARS } = require("./adapter/gameModules");
const { createRpcGuards } = require("./adapter/rpcGuards");
const { startFounding } = require("./founding/index");
const { createSkillGrant, installSkillGrant } = require("./founding/skills");
const { starterSkillLevels } = require("./starter/pack");
const { startStations: startStationRules, describeStations, startHangarLimits,
  describeHangarLimits } = require("./stations/index");
const { startStationsWindow } = require("./window/index");
const { describeIceAnomalies } = require("./adapter/iceAuthorityWrap");
const { loadIceMarket } = require("./adapter/marketOrders");
const { startIceBuyOrders } = require("./ice/buyOrderPump");
const { loadGateTravelSeams, installGateTravel } = require("./adapter/gateTravelWrap");
const { formatIsk } = require("./travel/gateToll");
const { describeRepairCost } = require("./adapter/repairPriceHook");
const { fuelBayWanted, describeFuelBay } = require("./adapter/fuelBayHook");
const { loadFuelBaySeams, createFuelBayPlanner } = require("./adapter/fuelBayPlanner");
const { loadEmpireMarketSeams, installEmpireMarket } = require("./adapter/empireMarketWrap");
const { loadSellTypeSeams, installSellTypeGuard } = require("./adapter/sellTypeGuard");
const { startFogOfWar, describeFogOfWar } = require("./fogOfWar/index");
const { loadInsuranceSeams, installInsuranceBlock } = require("./adapter/insuranceWrap");
const { MODULE: FULL_LOOT_MODULE, wrapModuleResolve, describeFullLoot } = require("./adapter/fullLootHook");
const { loadMedicalCloneSeams, loadCloneBaySeams, installMedicalCloneRule } = require("./adapter/medicalCloneWrap");
const { startMapFog, describeMapFog } = require("./mapFog/index");
const { starterKitLine } = require("./adapter/starterKit");
const { startClientProbe } = require("./galaxy/clientProbe");

const PILLAR_OK = "ok";

function createRuntime(deps) {
  const settings = deps.settings;
  const logger = deps.logger;
  const setStationPolicy = typeof deps.setStationPolicy === "function" ? deps.setStationPolicy : () => {};
  const runtime = { ready: false, probe: null, industrySpeed: null, stations: null, stationRules: null,
    founding: null, skillGrants: null, hangar: null, window: null, iceBuyOrders: null, gateTravel: null, fuelBay: null,
    empireMarket: null,
    sellTypeGuard: null, fogOfWar: null, insuranceBlock: null, fullLoot: null,
    medicalClone: null, mapFog: null, ringGalaxyProbe: null, repairCost: null };
  let rpcGuards = null;

  function rpcGuardsFor(adapter) {
    if (!rpcGuards) rpcGuards = createRpcGuards({ requireGame: adapter.requireGame, logger });
    return rpcGuards;
  }

  function startStationRulesPillar(adapter) {
    setStationPolicy(null);
    if (!runtime.stations || runtime.stations.ok !== true) return;
    try {
      runtime.stationRules = startStationRules(adapter, settings, logger, setStationPolicy, deps.timers,
        rpcGuardsFor(adapter));
    } catch (err) {
      setStationPolicy(null);
      runtime.stationRules = { ok: false, reason: "INTERNAL", detail: String((err && err.message) || err) };
    }
    logger.log(describeStations(runtime.stationRules));
    startHangarPillar(adapter);
  }

  function windowRefusal(adapter) {
    const client = deps.clientDelivery;
    if (!client || !client.delivery) return { delivery: true, reason: (client && client.hook && client.hook.reason) || "NOT_INSTALLED" };
    if (client.hook && client.hook.state && client.hook.state.status === "CONFLICT") {
      return { delivery: true, reason: "CONFLICTING_SOURCE" };
    }
    if (!runtime.stationRules || runtime.stationRules.ok !== true) return { delivery: false, reason: "STATION_RULES_OFF" };
    if (typeof adapter.pillarState !== "function" || adapter.pillarState(PILLARS.WINDOW) !== PILLAR_OK) {
      return { delivery: false, reason: "SEAM_UNAVAILABLE: probe" };
    }
    return null;
  }

  function startMapFogPillar(adapter) {
    try {
      runtime.mapFog = startMapFog({ adapter, settings, logger });
    } catch (err) {
      runtime.mapFog = { ok: false, reason: "INTERNAL", detail: String((err && err.message) || err) };
    }
    return typeof runtime.mapFog.getKnownSystems === "function" ? runtime.mapFog.getKnownSystems : null;
  }

  function logMapFog() {
    if (settings.mapVisitedOnlyEnabled !== true) {
      logger.log("map fog: off - disabled");
      return;
    }
    logger.log(describeMapFog(runtime.mapFog, Boolean(runtime.window && runtime.window.ok === true)));
  }

  function startRingGalaxyProbe(adapter) {
    if (settings.ringGalaxyClientProbe !== true) return {};
    try {
      runtime.ringGalaxyProbe = startClientProbe({ adapter, logger });
    } catch (err) {
      runtime.ringGalaxyProbe = { ok: false, reason: `INTERNAL: ${String((err && err.message) || err)}` };
    }
    const probe = runtime.ringGalaxyProbe;
    return probe.ok ? { getRingGalaxyProbe: probe.getSlice, reportRingGalaxyProbe: probe.report } : {};
  }

  function logRingGalaxyProbe() {
    if (settings.ringGalaxyClientProbe !== true) return;
    const probe = runtime.ringGalaxyProbe;
    if (!runtime.window || runtime.window.ok !== true) logger.log("ring galaxy client probe: off - STATIONS_WINDOW_OFF");
    else if (!probe || !probe.ok) logger.log(`ring galaxy client probe: off - ${(probe && probe.reason) || "NOT_STARTED"}`);
    else logger.log("ring galaxy client probe: on - client map test, the server world is not changed");
  }

  function startWindowPillar(adapter, world) {
    if (settings.stationsWindowEnabled !== true) return;
    const client = deps.clientDelivery;
    const delivery = client && client.delivery ? client.delivery : null;
    try {
      const refused = windowRefusal(adapter);
      const getKnownSystems = startMapFogPillar(adapter);
      runtime.window = startStationsWindow({ adapter, world, settings, logger, delivery, getKnownSystems,
        ...startRingGalaxyProbe(adapter), unavailable: refused ? refused.reason : null });
      if (refused && refused.delivery) logger.log(`window: client delivery refused reason=${refused.reason}`);
      else if (!runtime.window.ok) logger.log(`window: off - ${runtime.window.reason}`);
      else logger.log("window: client delivery ready");
    } catch (err) {
      if (delivery) delivery.setReady(false);
      runtime.window = { ok: false, reason: "INTERNAL" };
      logger.log(`window: off - INTERNAL: ${String((err && err.message) || err)}`);
    }
  }

  function startHangarPillar(adapter) {
    if (settings.hangarLimitsEnabled !== true) return;
    if (!runtime.stationRules || runtime.stationRules.ok !== true) {
      runtime.hangar = { ok: false, reason: "STATION_RULES_OFF" };
    } else if (typeof adapter.pillarState !== "function" || adapter.pillarState(PILLARS.HANGAR) !== PILLAR_OK) {
      runtime.hangar = { ok: false, reason: "SEAM_UNAVAILABLE", detail: "probe" };
    } else {
      try {
        runtime.hangar = startHangarLimits(adapter, settings, logger, runtime.stationRules.vendor,
          rpcGuardsFor(adapter));
      } catch (err) {
        runtime.hangar = { ok: false, reason: "INTERNAL", detail: String((err && err.message) || err) };
      }
    }
    logger.log(describeHangarLimits(runtime.hangar));
  }

  function startStations(adapter, world) {
    if (settings.stationsEnabled !== true) return;
    if (typeof adapter.pillarState !== "function" || adapter.pillarState(PILLARS.STATIONS) !== PILLAR_OK) {
      runtime.stations = { ok: false, reason: "SEAM_UNAVAILABLE", detail: "probe" };
    } else {
      try {
        runtime.stations = registerStationTypes(adapter);
      } catch (err) {
        runtime.stations = { ok: false, reason: "INTERNAL", detail: String((err && err.message) || err) };
      }
    }
    logger.log(describeStationTypes(runtime.stations));
    startStationRulesPillar(adapter);
    startFoundingPillar(adapter);
    startWindowPillar(adapter, world);
  }

  function startFoundingPillar(adapter) {
    if (!runtime.stations || runtime.stations.ok !== true) {
      runtime.founding = { ok: false, reason: "STATIONS_OFF" };
      logger.log("founding: off - station types not registered");
      return;
    }
    if (typeof adapter.pillarState !== "function" || adapter.pillarState(PILLARS.FOUNDING) !== PILLAR_OK) {
      runtime.founding = { ok: false, reason: "SEAM_UNAVAILABLE", detail: "probe" };
      logger.log("founding: off - SEAM_UNAVAILABLE: probe");
      return;
    }
    try {
      runtime.founding = { ok: true, parts: startFounding(adapter, settings, logger) };
    } catch (err) {
      runtime.founding = { ok: false, reason: "INTERNAL", detail: String((err && err.message) || err) };
      logger.log(`founding: off - INTERNAL: ${runtime.founding.detail}`);
    }
  }

  function skillGrantList(adapter, foundingWanted, starterLevels) {
    const grants = [];
    if (foundingWanted) grants.push({ name: "founding", grant: createSkillGrant({ requireGame: adapter.requireGame }) });
    if (starterLevels.length > 0) {
      grants.push({ name: "starter", grant: createSkillGrant({ requireGame: adapter.requireGame,
        levels: starterLevels }) });
    }
    return grants;
  }

  function startSkillGrants(adapter) {
    const foundingWanted = settings.stationGrantSkills === true && Boolean(runtime.founding)
      && runtime.founding.ok === true;
    const starterLevels = starterSkillLevels(settings);
    if (!foundingWanted && starterLevels.length === 0) {
      runtime.skillGrants = { ok: false, reason: "DISABLED" };
      logger.log("skills: off");
      return;
    }
    if (typeof adapter.pillarState !== "function" || adapter.pillarState(PILLARS.SKILL_GRANTS) !== PILLAR_OK) {
      runtime.skillGrants = { ok: false, reason: "SEAM_UNAVAILABLE", detail: "probe" };
      logger.log("skills: failed (SEAM_UNAVAILABLE: probe)");
      return;
    }
    try {
      const grants = skillGrantList(adapter, foundingWanted, starterLevels);
      const installed = installSkillGrant({ requireGame: adapter.requireGame, logger, grants });
      runtime.skillGrants = installed;
      if (!installed.ok) {
        logger.log(`skills: failed (${installed.reason}${installed.detail ? `: ${installed.detail}` : ""})`);
        return;
      }
      const starter = grants.find((entry) => entry.name === "starter");
      const known = starter ? starter.grant.knownLevels() : { levels: [], unknown: [] };
      logger.log(`skills: founding ${foundingWanted ? "on" : "off"}, starter `
        + `${starter ? `on (${known.levels.length} skill${known.levels.length === 1 ? "" : "s"})` : "off"}`);
      for (const typeID of known.unknown) {
        logger.log(`skills: type ${typeID} is not a skill - skipped`);
      }
    } catch (err) {
      runtime.skillGrants = { ok: false, reason: "INTERNAL", detail: String((err && err.message) || err) };
      logger.log(`skills: failed (INTERNAL: ${runtime.skillGrants.detail})`);
    }
  }

  function startIndustrySpeed(adapter) {
    try {
      runtime.industrySpeed = applyIndustrySpeed(adapter, settings);
    } catch (err) {
      runtime.industrySpeed = { ok: false, reason: "INTERNAL", detail: String((err && err.message) || err) };
    }
    const line = describeIndustrySpeed(runtime.industrySpeed);
    if (line !== null) logger.log(line);
  }

  function logIceAnomalies(adapter) {
    let status = null;
    try {
      status = typeof deps.iceAnomalies === "function" ? deps.iceAnomalies() : null;
    } catch (_err) {
      status = null;
    }
    const pillarOk = typeof adapter.pillarState === "function"
      && adapter.pillarState(PILLARS.ICE_ANOMALIES) === PILLAR_OK;
    logger.log(describeIceAnomalies(settings, status, pillarOk));
  }

  function iceBuyOrdersLine(result) {
    if (result.ok && result.mode === "cleanup") return "ice buy orders: off - disabled, cancelling own orders";
    if (result.ok) return `ice buy orders: on (${result.types} types, ${result.stations} stations)`;
    return `ice buy orders: off - ${result.reason}${result.detail ? `: ${result.detail}` : ""}`;
  }

  function startIceBuyOrdersPillar(adapter) {
    if (typeof adapter.pillarState !== "function" || adapter.pillarState(PILLARS.ICE_BUY_ORDERS) !== PILLAR_OK) {
      runtime.iceBuyOrders = { ok: false, reason: "SEAM_UNAVAILABLE", detail: "probe" };
    } else {
      try {
        const loaded = loadIceMarket(adapter.requireGame);
        runtime.iceBuyOrders = loaded.ok
          ? startIceBuyOrders({ market: loaded.market, stations: loaded.stations, rangeValue: loaded.rangeValue,
            settings, logger, timers: deps.timers })
          : loaded;
      } catch (err) {
        runtime.iceBuyOrders = { ok: false, reason: "INTERNAL", detail: String((err && err.message) || err) };
      }
    }
    logger.log(iceBuyOrdersLine(runtime.iceBuyOrders));
  }

  function offReason(result) {
    return `${result.reason}${result.detail ? `: ${result.detail}` : ""}`;
  }

  function gateFuelLine(result) {
    if (settings.gateFuelEnabled !== true) return "gate fuel: off - disabled";
    if (!result.ok) return `gate fuel: off - ${offReason(result)}`;
    if (result.fuel !== "on") return `gate fuel: off - ${result.fuel}`;
    return `gate fuel: on (1 isotope per ${settings.gateFuelTonnesPerUnit} t, ${settings.gateFuelMinUnits} - `
      + `${settings.gateFuelMaxUnits} per jump)`;
  }

  function gateTollLine(result) {
    if (settings.gateTollEnabled !== true) return "gate toll: off - disabled";
    if (!result.ok) return `gate toll: off - ${offReason(result)}`;
    return `gate toll: on (${settings.gateTollIskPerTonne} ISK per tonne, ${formatIsk(settings.gateTollMinIsk)} - `
      + `${formatIsk(settings.gateTollMaxIsk)} ISK)`;
  }

  function startGateTravelPillar(adapter) {
    if (settings.gateFuelEnabled !== true && settings.gateTollEnabled !== true) {
      runtime.gateTravel = { ok: false, reason: "disabled" };
    } else if (typeof adapter.pillarState !== "function" || adapter.pillarState(PILLARS.GATE_TRAVEL) !== PILLAR_OK) {
      runtime.gateTravel = { ok: false, reason: "SEAM_UNAVAILABLE", detail: "probe" };
    } else {
      try {
        const loaded = loadGateTravelSeams(adapter.requireGame);
        runtime.gateTravel = loaded.ok
          ? installGateTravel(loaded.BeyonceService, { game: loaded.game, settings, logger })
          : loaded;
      } catch (err) {
        runtime.gateTravel = { ok: false, reason: "INTERNAL", detail: String((err && err.message) || err) };
      }
    }
    logger.log(gateFuelLine(runtime.gateTravel));
    logger.log(gateTollLine(runtime.gateTravel));
  }

  function fuelBaySeam() {
    try {
      return typeof deps.fuelBay === "function" ? deps.fuelBay() : null;
    } catch (_err) {
      return null;
    }
  }

  function fuelBayRefusal(adapter, seam) {
    const preload = seam && seam.preload;
    if (preload && preload.ok === false && preload.reason) return { ok: false, reason: preload.reason };
    const hook = seam && seam.hook;
    if (!hook || typeof hook.setPlanner !== "function") return { ok: false, reason: "NOT_INSTALLED" };
    const hookState = hook.state();
    if (hookState.applied !== true) return { ok: false, reason: hookState.reason || "NOT_LOADED" };
    if (typeof adapter.pillarState !== "function" || adapter.pillarState(PILLARS.FUEL_BAY) !== PILLAR_OK) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "probe" };
    }
    return null;
  }

  function startFuelBayPillar(adapter) {
    if (!fuelBayWanted(settings)) {
      runtime.fuelBay = { ok: false, reason: "disabled" };
    } else {
      const seam = fuelBaySeam();
      try {
        const refused = fuelBayRefusal(adapter, seam);
        const loaded = refused === null ? loadFuelBaySeams(adapter.requireGame) : refused;
        const planner = loaded.ok ? createFuelBayPlanner({ ...loaded.seams, settings }) : loaded;
        if (planner.ok) seam.hook.setPlanner(planner);
        runtime.fuelBay = planner.ok ? { ok: true, unitVolumeM3: planner.unitVolumeM3 } : planner;
      } catch (err) {
        runtime.fuelBay = { ok: false, reason: "INTERNAL", detail: String((err && err.message) || err) };
      }
    }
    logger.log(describeFuelBay(settings, runtime.fuelBay));
  }

  function empireMarketLine(result) {
    if (result.ok) {
      const listings = result.listingsRefused === true ? ", listings refused" : "";
      return `empire market: on (${result.counts.restricted} restricted stations, ${result.counts.free} free stations`
        + `${listings})`;
    }
    if (result.reason === "disabled") return "empire market: off";
    return `empire market: off - ${result.reason}${result.detail ? `: ${result.detail}` : ""}`;
  }

  function startEmpireMarketPillar(adapter) {
    if (settings.empireMarketEnabled !== true) {
      runtime.empireMarket = { ok: false, reason: "disabled" };
    } else if (typeof adapter.pillarState !== "function"
      || adapter.pillarState(PILLARS.EMPIRE_MARKET) !== PILLAR_OK) {
      runtime.empireMarket = { ok: false, reason: "SEAM_UNAVAILABLE", detail: "probe" };
    } else {
      try {
        const loaded = loadEmpireMarketSeams(adapter.requireGame);
        runtime.empireMarket = loaded.ok ? installEmpireMarket(loaded.seams, { settings, logger }) : loaded;
      } catch (err) {
        runtime.empireMarket = { ok: false, reason: "INTERNAL", detail: String((err && err.message) || err) };
      }
    }
    logger.log(empireMarketLine(runtime.empireMarket));
    const free = runtime.empireMarket.ok ? runtime.empireMarket.counts.free : null;
    if (free === 0 && Array.isArray(settings.empireMarketFreeFactionIds)
      && settings.empireMarketFreeFactionIds.length > 0) {
      logger.log("empire market: warning - no NPC station belongs to a free faction, every NPC station is restricted");
    }
  }

  function startSellTypeGuardPillar(adapter) {
    if (settings.sellTypeGuardEnabled !== true) {
      runtime.sellTypeGuard = { ok: false, reason: "disabled" };
    } else if (typeof adapter.pillarState !== "function"
      || adapter.pillarState(PILLARS.SELL_TYPE_GUARD) !== PILLAR_OK) {
      runtime.sellTypeGuard = { ok: false, reason: "SEAM_UNAVAILABLE", detail: "probe" };
    } else {
      try {
        const loaded = loadSellTypeSeams(adapter.requireGame);
        runtime.sellTypeGuard = loaded.ok ? installSellTypeGuard(loaded.seams, { logger }) : loaded;
      } catch (err) {
        runtime.sellTypeGuard = { ok: false, reason: "INTERNAL", detail: String((err && err.message) || err) };
      }
    }
    const result = runtime.sellTypeGuard;
    if (result.ok) logger.log("sell type guard: on");
    else if (result.reason === "disabled") logger.log("sell type guard: off");
    else logger.log(`sell type guard: off - ${result.reason}${result.detail ? `: ${result.detail}` : ""}`);
  }

  function fogOfWarRefusal(adapter) {
    let seam = null;
    try {
      seam = typeof deps.fogOfWar === "function" ? deps.fogOfWar() : null;
    } catch (_err) {
      seam = null;
    }
    const preload = seam && seam.preload;
    if (preload && preload.ok === false && preload.reason) return preload.reason;
    if (!seam || !seam.hook) return "NOT_INSTALLED";
    if (typeof adapter.pillarState !== "function" || adapter.pillarState(PILLARS.FOG_OF_WAR) !== PILLAR_OK) {
      return "SEAM_UNAVAILABLE: probe";
    }
    if (seam.hook.replaced !== true) return `HELPERS_NOT_HOOKED${seam.hook.reason ? `: ${seam.hook.reason}` : ""}`;
    return null;
  }

  function startFogOfWarPillar(adapter) {
    const setFogOfWar = typeof deps.setFogOfWar === "function" ? deps.setFogOfWar : () => {};
    if (settings.fogOfWarEnabled !== true) {
      runtime.fogOfWar = { ok: false, reason: "disabled", active: false };
    } else {
      try {
        const refused = fogOfWarRefusal(adapter);
        runtime.fogOfWar = refused === null ? startFogOfWar({ adapter, settings, logger })
          : { ok: false, reason: refused, active: false };
      } catch (err) {
        runtime.fogOfWar = { ok: false, reason: `INTERNAL: ${String((err && err.message) || err)}`, active: false };
      }
    }
    if (runtime.fogOfWar.active === true) setFogOfWar(runtime.fogOfWar);
    logger.log(describeFogOfWar(runtime.fogOfWar));
    if (runtime.fogOfWar.active === true) {
      logger.debug(`fog of war: state ${JSON.stringify(runtime.fogOfWar.getState())}`);
    }
  }

  function insurancePayoutHook() {
    try {
      return typeof deps.insurancePayout === "function" ? deps.insurancePayout() : null;
    } catch (_err) {
      return null;
    }
  }

  function startInsuranceBlockPillar(adapter) {
    const payout = insurancePayoutHook();
    if (settings.insuranceBlockEnabled !== true) {
      runtime.insuranceBlock = { ok: false, reason: "disabled" };
    } else if (typeof adapter.pillarState !== "function"
      || adapter.pillarState(PILLARS.INSURANCE_BLOCK) !== PILLAR_OK) {
      runtime.insuranceBlock = { ok: false, reason: "SEAM_UNAVAILABLE", detail: "probe" };
    } else {
      try {
        const loaded = loadInsuranceSeams(adapter.requireGame);
        runtime.insuranceBlock = loaded.ok ? installInsuranceBlock(loaded.seams, { logger, payout }) : loaded;
      } catch (err) {
        runtime.insuranceBlock = { ok: false, reason: "INTERNAL", detail: String((err && err.message) || err) };
      }
    }
    const result = runtime.insuranceBlock;
    if (!result.ok && payout) {
      try {
        payout.release();
      } catch (err) {
        logger.logError("insurance: payout guard not released", err);
      }
    }
    if (result.ok) logger.log("insurance: off for ship losses, purchase refused");
    else logger.log(`insurance: vendor - ${result.reason}${result.detail ? `: ${result.detail}` : ""}`);
    if (result.ok && result.payoutAtLoad !== true && payout) {
      const reason = payout.state().reason;
      logger.log(`insurance: payout guard installed at start, losses before it paid - ${reason || "NOT_LOADED"}`);
    }
  }

  function fullLootHook() {
    try {
      return typeof deps.fullLoot === "function" ? deps.fullLoot() : null;
    } catch (_err) {
      return null;
    }
  }

  function fullLootRefusal(adapter, hook) {
    const status = hook ? hook.state() : null;
    if (!status || status.applied !== true) return { ok: false, reason: (status && status.reason) || "NOT_LOADED" };
    if (typeof adapter.pillarState !== "function" || adapter.pillarState(PILLARS.FULL_LOOT) !== PILLAR_OK) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "probe" };
    }
    return null;
  }

  function wrapResolverExport(adapter) {
    const loaded = adapter.requireGame(FULL_LOOT_MODULE);
    if (!loaded || loaded.ok !== true) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: (loaded && loaded.reason) || "not_loaded" };
    }
    return wrapModuleResolve(loaded.exports);
  }

  function startFullLootPillar(adapter) {
    const hook = fullLootHook();
    if (settings.fullLootEnabled !== true) {
      runtime.fullLoot = { ok: false, reason: "DISABLED" };
    } else {
      try {
        runtime.fullLoot = fullLootRefusal(adapter, hook) || wrapResolverExport(adapter);
      } catch (err) {
        runtime.fullLoot = { ok: false, reason: "INTERNAL", detail: String((err && err.message) || err) };
      }
    }
    if (!runtime.fullLoot.ok && hook) {
      try {
        hook.release();
      } catch (err) {
        logger.logError("full loot: wreck guard not released", err);
      }
    }
    logger.log(describeFullLoot(runtime.fullLoot));
  }

  function loadCloneBay(adapter) {
    if (settings.medicalCloneNeedsCloneBay !== true) return { ok: false, reason: "disabled" };
    if (adapter.pillarState(PILLARS.MEDICAL_CLONE_BAY) !== PILLAR_OK) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "probe" };
    }
    return loadCloneBaySeams(adapter.requireGame);
  }

  function describeCloneBay(result) {
    if (result.cloneBay === "on") return "clone bay required";
    const bay = result.cloneBayResult || { reason: "disabled" };
    return `clone bay check off - ${bay.reason}${bay.detail ? `: ${bay.detail}` : ""}`;
  }

  function startMedicalClonePillar(adapter) {
    if (settings.medicalCloneRuleEnabled !== true) {
      runtime.medicalClone = { ok: false, reason: "disabled" };
    } else if (typeof adapter.pillarState !== "function"
      || adapter.pillarState(PILLARS.MEDICAL_CLONE) !== PILLAR_OK) {
      runtime.medicalClone = { ok: false, reason: "SEAM_UNAVAILABLE", detail: "probe" };
    } else {
      try {
        const loaded = loadMedicalCloneSeams(adapter.requireGame);
        const bay = loaded.ok ? loadCloneBay(adapter) : null;
        const installed = loaded.ok
          ? installMedicalCloneRule({ ...loaded.seams, structures: bay.ok ? bay.structures : null },
            { settings, logger })
          : loaded;
        runtime.medicalClone = installed.ok ? { ...installed, cloneBayResult: bay } : installed;
      } catch (err) {
        runtime.medicalClone = { ok: false, reason: "INTERNAL", detail: String((err && err.message) || err) };
      }
    }
    const result = runtime.medicalClone;
    if (result.ok) {
      logger.log(`medical clone: player structures and ${result.pirateStations} pirate stations only, `
        + describeCloneBay(result));
      if (result.pirateStations === 0 && Array.isArray(settings.empireMarketFreeFactionIds)
        && settings.empireMarketFreeFactionIds.length > 0) {
        logger.log("medical clone: warning - no NPC station belongs to a free faction, homes only in player structures"
          + (result.cloneBay === "on" ? " with an online clone bay" : ""));
      }
    } else {
      logger.log(`medical clone: off - ${result.reason}${result.detail ? `: ${result.detail}` : ""}`);
    }
  }

  function logRepairCost() {
    let status = null;
    try {
      status = typeof deps.repairCost === "function" ? deps.repairCost() : null;
    } catch (_err) {
      status = null;
    }
    runtime.repairCost = status;
    logger.log(describeRepairCost(settings, status));
  }

  function logStarterKit() {
    let status = null;
    try {
      status = typeof deps.starterKit === "function" ? deps.starterKit() : null;
    } catch (_err) {
      status = null;
    }
    if (!status) return;
    logger.log(starterKitLine(status.offer, status.consumer));
  }

  function start(adapter, world) {
    runtime.probe = adapter.runProbe();
    for (const line of formatProbeLog(runtime.probe, adapter.moduleCount)) logger.log(line);
    startIndustrySpeed(adapter);
    startStations(adapter, world);
    startSkillGrants(adapter);
    logMapFog();
    logRingGalaxyProbe();
    logIceAnomalies(adapter);
    startIceBuyOrdersPillar(adapter);
    startGateTravelPillar(adapter);
    startFuelBayPillar(adapter);
    startEmpireMarketPillar(adapter);
    startSellTypeGuardPillar(adapter);
    startFogOfWarPillar(adapter);
    startInsuranceBlockPillar(adapter);
    startFullLootPillar(adapter);
    startMedicalClonePillar(adapter);
    logRepairCost();
    logStarterKit();
    runtime.ready = true;
    const speed = runtime.industrySpeed;
    logger.log(`active - industrySpeed=${speed.ok ? speed.action : "failed"}`);
    return { ok: true };
  }

  runtime.start = start;
  return runtime;
}

module.exports = { createRuntime };
