"use strict";

const { unknownOverrideTypeIDs } = require("./catalog");
const { assignIssuers, issuerLimitOf, MAX_SKILL_LEVEL, requiredIssuerCount } = require("./issuers");
const { planPass, targetOf } = require("./plan");
const { tagOf } = require("./vendor");

const FILETIME_UNIX_EPOCH_OFFSET = 116444736000000000n;
const FILETIME_TICKS_PER_MS = 10000n;
const FILETIME_TICKS_PER_HOUR = 3600n * 10000000n;

function fileTimeOfMs(ms) {
  return BigInt(Math.trunc(ms)) * FILETIME_TICKS_PER_MS + FILETIME_UNIX_EPOCH_OFFSET;
}

function countOf(map, key) {
  const value = map instanceof Map ? Number(map.get(key)) : 0;
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function defaultSetTimer(fn, ms) {
  const handle = setTimeout(fn, ms);
  if (handle && typeof handle.unref === "function") handle.unref();
  return handle;
}

function createShopRunner(options) {
  const { cfg, vendor, catalogOf } = options;
  const log = options.log;
  const logError = options.logError || log;
  const now = options.now || Date.now;
  const setTimer = options.setTimer || defaultSetTimer;
  const yieldTurn = options.yieldTurn || (() => new Promise((resolve) => setImmediate(resolve)));
  const baseIntervalMs = cfg.passSeconds * 1000;
  const maxIntervalMs = cfg.backoffMaxMinutes * 60 * 1000;

  const state = {
    started: false, active: false, running: false, passes: 0, intervalMs: baseIntervalMs,
    issuerName: null, ceoID: 0, stations: [], issuers: [], capacity: 0, target: 0,
  };
  const stats = { passes: 0, created: 0, deleted: 0, granted: 0, failed: 0 };

  function arm(ms) {
    try {
      setTimer(() => {
        runPass().catch(() => {}).then(() => arm(state.intervalMs));
      }, ms);
    } catch (error) {
      logError("shop: timer failed - shop stopped", error);
    }
  }

  function prepare() {
    const issuer = vendor.validateIssuer(cfg.issuerCorporationID);
    if (!issuer.ok) return { ok: false, reason: `issuer ${cfg.issuerCorporationID}: ${issuer.reason}` };
    const stations = [];
    for (const stationID of cfg.stations) {
      const station = vendor.validateStation(stationID);
      if (station.ok) stations.push(stationID);
      else logError(`shop: hub ${stationID} skipped - ${station.reason}`);
    }
    if (stations.length === 0) return { ok: false, reason: "no valid hub" };
    const catalog = catalogOf();
    if (!Array.isArray(catalog) || catalog.length === 0) return { ok: false, reason: "no blueprints in accepted packs" };
    for (const typeID of unknownOverrideTypeIDs(catalog, cfg)) {
      logError(`shop: price override for ${typeID} ignored - not a blueprint of an accepted pack`);
    }
    const officerCount = catalog.filter((entry) => entry.priceClass === "officer").length;
    const officerHubs = officerCount > 0 && Array.isArray(cfg.officerStations) ? cfg.officerStations : [];
    for (const stationID of officerHubs) {
      if (!stations.includes(stationID)) logError(`shop: officer hub ${stationID} skipped - not a shop hub`);
    }
    const validOfficerHubs = officerHubs.filter((stationID) => stations.includes(stationID)).length;
    const target = cfg.delist ? 0 : targetOf({ stations, catalog, perType: cfg.contractsPerType });
    const pool = preparePool(issuer, target);
    if (!pool.ok) return pool;
    if (!cfg.delist && pool.capacity === 0) {
      return { ok: false, reason: `no issuer capacity (${pool.issuers.length} issuers${pool.detail ? `, ${pool.detail}` : ""})` };
    }
    vendor.setShopIssuers(cfg.issuerCorporationID, pool.issuers.map((entry) => entry.characterID));
    const authority = vendor.ensureAuthority();
    if (!authority.ok) return { ok: false, reason: `authority wrap - ${authority.reason}` };
    state.issuerName = issuer.name;
    state.ceoID = issuer.ceoID;
    state.stations = stations;
    state.issuers = pool.issuers;
    state.capacity = pool.capacity;
    state.target = target;
    log(`shop ${cfg.delist ? "DELIST" : "active"} - issuer ${issuer.name} (${cfg.issuerCorporationID}), `
      + `${stations.length} hubs, ${catalog.length} blueprints, ${cfg.contractsPerType} per type`
      + (officerCount > 0 ? `, officer ${officerCount} blueprints at ${validOfficerHubs} hub(s), `
        + `${cfg.officerContractsPerType} per type` : "")
      + `, ${pool.issuers.length} issuers (capacity ${pool.capacity}, target ${target})`
      + (pool.created > 0 ? `, created ${pool.created}` : "")
      + (pool.orphans > 0 ? `, orphan ${pool.orphans}` : ""));
    if (!cfg.delist && pool.capacity < target) {
      logError(`shop: issuer capacity ${pool.capacity} < target ${target} - raise MAX_ISSUERS or ISSUER_CREATES_PER_START`);
    }
    return { ok: true };
  }

  function preparePool(issuer, target) {
    const corporationID = cfg.issuerCorporationID;
    const listed = vendor.listShopIssuers(corporationID);
    if (!listed.ok) return { ok: false, reason: `issuer pool - ${listed.reason}${listed.detail ? ` (${listed.detail})` : ""}` };
    for (const characterID of listed.orphans) {
      logError(`shop: issuer ${characterID} ignored - orphan (duplicate slot)`);
    }
    const members = listed.issuers.map((entry) => ({ slot: entry.slot, characterID: entry.characterID }));
    const need = requiredIssuerCount(target, issuerLimitOf(MAX_SKILL_LEVEL), cfg.maxIssuers);
    const taken = new Set(members.map((entry) => entry.slot));
    const missing = [];
    for (let slot = 0; slot < need; slot += 1) if (!taken.has(slot)) missing.push(slot);
    const hub = issuer.stationID && vendor.validateStation(issuer.stationID).ok ? issuer.stationID : 0;
    let created = 0;
    for (const slot of missing.slice(0, cfg.issuerCreatesPerStart)) {
      const result = vendor.createShopIssuer({ corporationID, slot, stationID: hub, nowMs: now() });
      if (result.ok) {
        members.push({ slot, characterID: result.characterID });
        created += 1;
        continue;
      }
      if (result.characterID) members.push({ slot, characterID: result.characterID });
      logError(`shop: issuer slot ${slot} not created - ${result.step}: ${result.detail}`);
      if (result.step !== "skills") break;
    }
    for (const member of members) {
      const granted = vendor.grantIssuerSkills(member.characterID, MAX_SKILL_LEVEL);
      if (!granted.ok) logError(`shop: issuer ${member.characterID} skills - ${granted.detail}`);
    }
    const issuers = [];
    let capacity = 0;
    let detail = null;
    for (const member of members.sort((left, right) => left.slot - right.slot)) {
      const limit = vendor.issuerContractLimit(member.characterID);
      if (!limit.ok) {
        detail = detail || `limit ${limit.reason}`;
        continue;
      }
      issuers.push({ ...member, limit: limit.limit });
      capacity += limit.limit;
    }
    return { ok: true, issuers, capacity, created, orphans: listed.orphans.length, detail };
  }

  function start() {
    if (state.started) return { ok: false, reason: "already-started" };
    state.started = true;
    let prepared;
    try {
      prepared = prepare();
    } catch (error) {
      prepared = { ok: false, reason: `exception ${error && error.message}` };
    }
    if (!prepared.ok) {
      log(`shop off - ${prepared.reason}`);
      return prepared;
    }
    state.active = true;
    arm(cfg.firstPassSeconds * 1000);
    return { ok: true };
  }

  async function execute(plan, catalogByType, report, firstErrors, typeByContract, counts, issuerByContract) {
    const noteError = (key, line) => {
      if (firstErrors.has(key)) return;
      firstErrors.add(key);
      logError(line);
    };
    const causes = { EXPIRING: 0, STALE: 0, EXCESS: 0, DELIST: 0, delistUnknown: 0 };
    for (const action of plan.deletes) {
      const result = await vendor.deleteListing({ issuer: cfg.issuerCorporationID, ceoID: state.ceoID,
        contractID: action.contractID });
      await yieldTurn();
      if (result.ok) {
        const issuerID = issuerByContract.get(action.contractID);
        if (counts.has(issuerID)) counts.set(issuerID, Math.max(0, counts.get(issuerID) - 1));
        report.deleted += 1;
        const bucket = action.cause.startsWith("STALE_") ? "STALE" : action.cause;
        causes[bucket] += 1;
        if (bucket === "DELIST" && !catalogByType.has(typeByContract.get(action.contractID))) causes.delistUnknown += 1;
      } else {
        report.failed += 1;
        noteError(`delete:${result.detail}`, `shop: delete failed for contract ${action.contractID}: ${result.detail}`);
      }
    }
    const limitOf = new Map(state.issuers.map((issuer) => [issuer.characterID, issuer.limit]));
    let remaining = plan.creates;
    let unaffordablePrice = Infinity;
    while (remaining.length > 0) {
      const round = remaining;
      const { assigned, noCapacity } = assignIssuers(round, state.issuers, counts);
      remaining = [];
      for (let index = 0; index < assigned.length; index += 1) {
        const { action, characterID } = assigned[index];
        // The broker fee only grows with the price, and a refused create leaves the wallet unchanged.
        if (action.price >= unaffordablePrice) {
          report.noFunds += 1;
          continue;
        }
        const outcome = await createOne(action, characterID, catalogByType, report, noteError);
        await yieldTurn();
        if (outcome === "funds") {
          unaffordablePrice = action.price;
        } else if (outcome === "created") {
          counts.set(characterID, (counts.get(characterID) || 0) + 1);
        } else if (outcome === "limit") {
          counts.set(characterID, limitOf.get(characterID));
          remaining = round.slice(index);
          break;
        }
      }
      if (remaining.length === 0) report.noCapacity += noCapacity;
    }
    return causes;
  }

  async function createOne(action, characterID, catalogByType, report, noteError) {
    const entry = catalogByType.get(action.typeID);
    const runs = entry ? entry.runs : null;
    const where = `${action.stationID}/${action.typeID}`;
    const common = { issuer: cfg.issuerCorporationID, stationID: action.stationID, typeID: action.typeID, runs };
    const stock = vendor.takeStock(common);
    if (!stock.ok) {
      report.failed += 1;
      noteError(`stock:${stock.detail}`, `shop: create failed at ${where}: ${stock.detail}`);
      return "failed";
    }
    report.stockStale += stock.stale;
    let itemID = stock.itemID;
    if (itemID === null) {
      const granted = vendor.grantBlueprint(common);
      if (!granted.ok) {
        report.failed += 1;
        noteError(`grant:${granted.detail}`, `shop: create failed at ${where}: ${granted.detail}`);
        return "failed";
      }
      report.granted += 1;
      itemID = granted.itemID;
    }
    const listing = {
      issuer: cfg.issuerCorporationID,
      issuerCharacterID: characterID,
      accountKey: cfg.issuerAccountKey,
      stationID: action.stationID,
      itemID,
      price: action.price,
      minutesExpire: cfg.contractDays * 1440,
      title: action.title,
      description: `Blueprint sold by ${state.issuerName}. ${tagOf(entry ? entry.kindTag : "o")}`,
    };
    let created = await vendor.createListing(listing);
    if (!created.ok && created.fundsShort === true && created.requiredIsk > 0) {
      const funded = await vendor.fundBrokerFee({ issuer: cfg.issuerCorporationID, accountKey: cfg.issuerAccountKey,
        requiredIsk: created.requiredIsk,
        commandID: `customTypes:shop:fee:${cfg.issuerCorporationID}:${itemID}:${now()}` });
      if (funded.ok) {
        report.feeFundedIsk += funded.fundedIsk;
        created = await vendor.createListing(listing);
      } else {
        noteError(`fee:${funded.detail}`, `shop: broker fee not funded at ${where}: ${funded.reason} (${funded.detail})`);
      }
    }
    if (created.ok) {
      report.created += 1;
      return "created";
    }
    report.failed += 1;
    noteError(created.fundsShort === true ? "create:funds" : `create:${created.detail}`,
      `shop: create failed at ${where}: ${created.detail}`);
    if (created.fundsShort === true) return "funds";
    return created.limitReached === true ? "limit" : "failed";
  }

  async function runPass() {
    const report = { ok: false, created: 0, deleted: 0, granted: 0, failed: 0, live: 0, target: 0, ms: 0, stockStale: 0,
      noCapacity: 0, noFunds: 0, feeFundedIsk: 0 };
    if (!state.active || state.running) return { ...report, reason: state.running ? "RUNNING" : "INACTIVE" };
    state.running = true;
    const startedAt = now();
    let causes = { EXPIRING: 0, STALE: 0, EXCESS: 0, DELIST: 0 };
    let busy = 0;
    try {
      const authority = vendor.ensureAuthority();
      const ours = authority.ok ? vendor.readOurs(cfg.issuerCorporationID) : authority;
      if (!ours.ok) {
        report.failed += 1;
        logError(`shop: pass failed - ${ours.reason}${ours.detail ? ` (${ours.detail})` : ""}`);
      } else {
        const catalog = catalogOf();
        const plan = planPass({
          nowFt: fileTimeOfMs(now()),
          renewLeadFt: BigInt(cfg.renewHours) * FILETIME_TICKS_PER_HOUR,
          stations: state.stations,
          catalog,
          perType: cfg.contractsPerType,
          kindTag: catalog.length > 0 ? catalog[0].kindTag : "o",
          ours: ours.ours,
          busyStations: ours.busyStations,
          delist: cfg.delist,
          maxActions: cfg.maxActionsPerPass,
          outstandingStatus: ours.outstandingStatus,
        });
        report.target = cfg.delist ? 0 : plan.stats.target;
        busy = plan.stats.skippedBusy;
        const typeByContract = new Map((ours.ours || []).map((contract) => [contract.contractID, contract.typeID]));
        const issuerByContract = new Map((ours.ours || []).map((contract) => [contract.contractID, contract.issuerID]));
        const counts = new Map(state.issuers.map((issuer) => [issuer.characterID,
          countOf(ours.openByIssuer, issuer.characterID) + countOf(ours.pendingByIssuer, issuer.characterID)]));
        causes = await execute(plan, new Map(catalog.map((entry) => [entry.typeID, entry])), report, new Set(), typeByContract,
          counts, issuerByContract);
        report.live = Math.max(0, plan.stats.live + report.created - causes.EXCESS - (causes.DELIST - causes.delistUnknown));
        report.ok = report.failed === 0;
      }
    } catch (error) {
      report.failed += 1;
      logError("shop: pass failed - ignored", error);
    } finally {
      state.running = false;
    }
    report.ms = Math.max(0, now() - startedAt);
    const successes = report.created + report.deleted;
    state.intervalMs = report.failed > 0 && successes === 0
      ? Math.min(maxIntervalMs, Math.max(baseIntervalMs, state.intervalMs * 2))
      : baseIntervalMs;
    state.passes += 1;
    stats.passes += 1;
    stats.created += report.created;
    stats.deleted += report.deleted;
    stats.granted += report.granted;
    stats.failed += report.failed;
    if (state.passes === 1 || successes > 0 || report.failed > 0) {
      log(`shop pass: created ${report.created}, deleted ${report.deleted} (expiring ${causes.EXPIRING}, `
        + `stale ${causes.STALE}, excess ${causes.EXCESS}${cfg.delist ? `, delist ${causes.DELIST}` : ""}), `
        + `granted ${report.granted}, failed ${report.failed}, live ${report.live}/${report.target}, `
        + `stock-stale ${report.stockStale}, busy ${busy}`
        + `${report.noCapacity > 0 ? `, no-capacity ${report.noCapacity}` : ""}`
        + `${report.noFunds > 0 ? `, no-funds ${report.noFunds}` : ""}`
        + `${report.feeFundedIsk > 0 ? `, fee-funded ${report.feeFundedIsk.toFixed(2)} ISK` : ""}, ${report.ms} ms`);
    }
    return report;
  }

  return { start, runPass, state, stats };
}

module.exports = {
  createShopRunner,
  fileTimeOfMs,
};
