"use strict";

const path = require("node:path");

const { markShopIssuer, wrapShopIssuerAuthority } = require("./issuer");
const {
  CORPORATION_CONTRACTING, ISSUER_RACE_ID, ISSUER_SKILL_TYPE_IDS, buildIssuerRecord, clampLevel, issuerLimitOf,
  issuerMarkerOf,
} = require("./issuers");

const NAME_ATTEMPTS = 8;
const CONTRACT_LIMIT_ERROR = "ConTooManyContractsMax";
const FUNDS_SHORT_PATTERN =
  /^Contract reward escrow and broker fee requires (\d+(?:\.\d+)?) ISK, but the wallet does not have enough funds\.$/u;
const FUNDS_HINT_PATTERN = /\benough funds\b/iu;
const FEE_FUND_DESCRIPTION = "customTypes shop broker fee";

const TAG_PREFIX = "[customTypes:shop:v1:";
const TAG_PATTERN = /\[customTypes:shop:v1:(o|c[1-9]\d*)\]/u;
const CORP_DELIVERIES_FALLBACK = 62;
const ITEM_EXCHANGE = 1;
const BPO_SINGLETON = 1;
const BPC_SINGLETON = 2;

const MODULES = Object.freeze({
  contracts: "services/contracts/contractRuntimeState",
  settlements: "services/contracts/contractSettlementState",
  authority: "services/corporation/corporationAuthority",
  corporations: "services/corporation/corporationState",
  industry: "services/industry/industryRuntimeState",
  items: "services/inventory/itemStore",
  world: "space/worldData",
  store: "gameStore/index",
  skills: "services/skills/skillState",
  characters: "services/character/characterState",
  identity: "services/_shared/identityAllocator",
  names: "services/character/characterNameRuntime",
  wallet: "services/corporation/corpWalletState",
});

function requiredIskOf(info) {
  const match = FUNDS_SHORT_PATTERN.exec(info || "");
  if (!match) return 0;
  const amount = Number(match[1]);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

function shortfallOf(requiredIsk, balance) {
  const have = Number.isFinite(balance) && balance > 0 ? balance : 0;
  return Math.max(0, Math.ceil(Math.round((requiredIsk - have) * 10000) / 100) / 100);
}

function tagOf(kindTag) {
  return `${TAG_PREFIX}${kindTag}]`;
}

function messageOf(error) {
  return String((error && error.message) || error || "unknown error").slice(0, 300);
}

function userErrorOf(error) {
  try {
    const payload = error && error.machoErrorResponse && error.machoErrorResponse.payload;
    const args = payload && Array.isArray(payload.header) ? payload.header[1] : null;
    if (!Array.isArray(args) || typeof args[0] !== "string") return null;
    const entries = args[1] && Array.isArray(args[1].entries) ? args[1].entries : [];
    const info = entries.find((entry) => Array.isArray(entry) && entry[0] === "info");
    return { name: args[0], info: info && typeof info[1] === "string" ? info[1].slice(0, 300) : "" };
  } catch (_error) {
    return null;
  }
}

function skillLevelOf(record) {
  if (!record) return 0;
  return clampLevel(record.effectiveSkillLevel ?? record.trainedSkillLevel ?? record.skillLevel);
}

const toId = (value) => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
};

function serverModuleRequire(runtimeRoot) {
  return (relative) => require(path.join(runtimeRoot, "server", "src", ...relative.split("/")));
}

function createShopVendor(options = {}) {
  const runtimeRoot = options.runtimeRoot;
  const liveContractRead = options.liveContractRead === true;
  const requireModule = options.requireModule || serverModuleRequire(runtimeRoot);
  const cache = new Map();
  const pool = new Set();
  const poolKey = (characterID, corporationID) => `${corporationID}:${characterID}`;
  const isShopIssuer = (characterID, corporationID) => pool.has(poolKey(characterID, corporationID));

  function setShopIssuers(corporationID, characterIDs) {
    pool.clear();
    for (const characterID of characterIDs || []) pool.add(poolKey(characterID, corporationID));
    return { ok: true, size: pool.size };
  }

  function mod(kind) {
    if (!cache.has(kind)) cache.set(kind, requireModule(MODULES[kind]));
    return cache.get(kind);
  }

  function corpDeliveries() {
    const flags = mod("items").ITEM_FLAGS;
    return flags && Number.isSafeInteger(flags.CORP_DELIVERIES) ? flags.CORP_DELIVERIES : CORP_DELIVERIES_FALLBACK;
  }

  function ensureAuthority() {
    try {
      return wrapShopIssuerAuthority(mod("authority"), mod("corporations"), isShopIssuer);
    } catch (error) {
      return { ok: false, reason: "AUTHORITY_SEAM_UNAVAILABLE", detail: messageOf(error) };
    }
  }

  function contractStatusOf(contracts, names) {
    const source = (contracts && contracts.CONTRACT_STATUS) || {};
    const status = {};
    for (const name of names) {
      const value = source[name];
      if (!Number.isSafeInteger(value)) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "CONTRACT_STATUS" };
      status[name] = value;
    }
    return { ok: true, status };
  }

  function firstItemRow(record) {
    const rows = Array.isArray(record.items) ? record.items : [];
    return rows.find((row) => row && row.inCrate !== false) || rows[0] || null;
  }

  function isOurRecord(record, issuerCorpID) {
    return Boolean(record) && record.forCorp === true && toId(record.issuerCorpID) === issuerCorpID
      && typeof record.description === "string" && TAG_PATTERN.test(record.description);
  }

  function liveContractRows(contracts) {
    if (!liveContractRead) return null;
    try {
      const table = contracts.TABLE;
      const store = mod("store");
      if (typeof table !== "string" || table === "" || !store || typeof store.read !== "function") return null;
      const res = store.read(table, "/");
      const root = res && res.success === true ? res.data : null;
      if (!root || typeof root !== "object" || Array.isArray(root)) return null;
      const rows = [];
      for (const key of Object.keys(root)) {
        const value = root[key];
        if (key !== "_meta" && value && typeof value === "object") rows.push(value);
      }
      return rows;
    } catch (_error) {
      return null;
    }
  }

  function readOurs(issuerCorpID) {
    try {
      const contracts = mod("contracts");
      const st = contractStatusOf(contracts, ["OUTSTANDING"]);
      if (!st.ok) return st;
      const inProgress = contracts.CONTRACT_STATUS.IN_PROGRESS;
      const records = liveContractRows(contracts) || contracts.listContractRecords();
      const ours = [];
      const byID = new Map();
      const openByIssuer = new Map();
      const pendingByIssuer = new Map();
      const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1);
      for (const record of Array.isArray(records) ? records : []) {
        if (!isOurRecord(record, issuerCorpID)) continue;
        const row = firstItemRow(record);
        const contract = {
          contractID: toId(record.contractID),
          stationID: toId(record.startStationID),
          typeID: toId(row && row.typeID),
          issuerID: toId(record.issuerID),
          price: Number(record.price),
          kindTag: TAG_PATTERN.exec(record.description)[1],
          status: Number(record.status),
          dateExpiredFt: contracts.toFileTimeBigInt(record.dateExpired),
          pending: false,
        };
        ours.push(contract);
        byID.set(contract.contractID, contract);
        if (contract.issuerID && (contract.status === st.status.OUTSTANDING
            || (Number.isSafeInteger(inProgress) && contract.status === inProgress))) {
          bump(openByIssuer, contract.issuerID);
        }
      }
      const busyStations = new Set();
      const pending = mod("settlements").listPendingContractSettlements();
      for (const settlement of Array.isArray(pending) ? pending : []) {
        if (!settlement) continue;
        const own = byID.get(toId(settlement.contractID));
        if (own) {
          own.pending = true;
          if (own.stationID) busyStations.add(own.stationID);
          continue;
        }
        const base = settlement.payload && settlement.payload.baseRecord;
        if (base && isOurRecord(base, issuerCorpID) && toId(base.startStationID)) {
          busyStations.add(toId(base.startStationID));
        }
        if (base && isOurRecord(base, issuerCorpID) && settlement.kind === "create" && toId(base.issuerID)) {
          bump(pendingByIssuer, toId(base.issuerID));
        }
      }
      return { ok: true, ours, busyStations, outstandingStatus: st.status.OUTSTANDING, openByIssuer, pendingByIssuer };
    } catch (error) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: messageOf(error) };
    }
  }

  function validateIssuer(corporationID) {
    try {
      const record = mod("corporations").getCorporationRecord(corporationID);
      if (!record || record.deleted) return { ok: false, reason: "ISSUER_NOT_FOUND" };
      const ceoID = toId(record.ceoID ?? record.ceoId);
      if (!ceoID) return { ok: false, reason: "ISSUER_NO_CEO" };
      return { ok: true, ceoID, name: String(record.corporationName || `Corporation ${corporationID}`),
        stationID: toId(record.stationID) };
    } catch (error) {
      return { ok: false, reason: "ISSUER_NOT_FOUND", detail: messageOf(error) };
    }
  }

  function validateStation(stationID) {
    try {
      const station = mod("world").getStationByID(stationID);
      if (!station) return { ok: false, reason: "STATION_NOT_FOUND" };
      if (station.isStructure === true) return { ok: false, reason: "STATION_IS_STRUCTURE" };
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: "STATION_NOT_FOUND", detail: messageOf(error) };
    }
  }

  function matchesKind(item, state, runs) {
    if (!state) return false;
    if (runs === null || runs === undefined) {
      return Number(item.singleton) === BPO_SINGLETON && state.original === true;
    }
    return Number(item.singleton) === BPC_SINGLETON && state.original === false && Number(state.runsRemaining) === runs;
  }

  function takeStock({ issuer, stationID, typeID, runs = null }) {
    try {
      const items = mod("items").listContainerItems(issuer, stationID, corpDeliveries(), [typeID]) || [];
      const industry = mod("industry");
      let best = null;
      let stale = 0;
      for (const item of items) {
        const itemID = toId(item && item.itemID);
        if (!itemID) continue;
        if (matchesKind(item, industry.getBlueprintState(itemID), runs)) {
          if (best === null || itemID < best) best = itemID;
        } else {
          stale += 1;
        }
      }
      return { ok: true, itemID: best, stale };
    } catch (error) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: messageOf(error) };
    }
  }

  function grantBlueprint({ issuer, stationID, typeID, runs = null }) {
    try {
      const original = runs === null || runs === undefined;
      const result = mod("industry").seedBlueprintForOwner(issuer, stationID, {
        blueprintTypeID: typeID,
        original,
        runsRemaining: original ? -1 : runs,
        isCorporation: true,
        flagID: corpDeliveries(),
      });
      const itemID = toId(result && result.data && result.data.item && result.data.item.itemID);
      if (result && result.success === true && itemID) return { ok: true, itemID };
      return { ok: false, reason: "GRANT_FAILED", detail: String((result && result.errorMsg) || "no_item") };
    } catch (error) {
      return { ok: false, reason: "GRANT_FAILED", detail: messageOf(error) };
    }
  }

  async function createListing({ issuer, issuerCharacterID, accountKey, stationID, itemID, price, minutesExpire, title,
    description }) {
    try {
      const contracts = mod("contracts");
      const session = markShopIssuer(
        { characterID: issuerCharacterID, corporationID: issuer, corpAccountKey: accountKey },
        contracts.CORP_ROLE_CONTRACT_MANAGER,
      );
      const info = {
        contractType: ITEM_EXCHANGE,
        isPrivate: false,
        assignedToID: 0,
        minutesExpire,
        numDays: 0,
        startStationID: stationID,
        destinationID: 0,
        price,
        reward: 0,
        collateral: 0,
        title,
        description,
        itemList: [[itemID, 1]],
        startStationDivision: corpDeliveries(),
        requestItemTypeList: [],
        forCorp: true,
        multiContract: false,
      };
      const result = await contracts.createContract(info, session);
      if (!result) return { ok: false, reason: "CONTRACT_CREATE_FAILED", detail: "no_result" };
      if (result.success === true) {
        if (result.rejected === true) {
          return { ok: false, reason: "CONTRACT_CREATE_FAILED", rejected: true,
            detail: String(result.errorMsg || "CONTRACT_CREATION_REJECTED") };
        }
        const contractID = Array.isArray(result.contractIDs) ? result.contractIDs[0] : undefined;
        if (Number.isSafeInteger(contractID) && contractID > 0) return { ok: true, contractID };
        return { ok: false, reason: "CONTRACT_CREATE_FAILED", detail: "no_contract_id" };
      }
      return { ok: false, reason: "CONTRACT_CREATE_FAILED", detail: String(result.errorMsg || "create_failed") };
    } catch (error) {
      const userError = userErrorOf(error);
      if (userError) {
        const requiredIsk = requiredIskOf(userError.info);
        return { ok: false, reason: "CONTRACT_CREATE_FAILED", limitReached: userError.name === CONTRACT_LIMIT_ERROR,
          fundsShort: requiredIsk > 0 || FUNDS_HINT_PATTERN.test(userError.info),
          ...(requiredIsk > 0 ? { requiredIsk } : {}),
          detail: userError.info ? `${userError.name}: ${userError.info}` : userError.name };
      }
      return { ok: false, reason: "CONTRACT_CREATE_FAILED", detail: messageOf(error) };
    }
  }

  async function fundBrokerFee({ issuer, accountKey, requiredIsk, commandID }) {
    const fail = (detail) => ({ ok: false, reason: "FEE_FUND_FAILED", detail });
    if (!(Number(requiredIsk) > 0)) return fail("no_amount");
    if (typeof commandID !== "string" || commandID === "") return fail("no_command_id");
    try {
      const wallet = mod("wallet");
      if (typeof wallet.getCorporationWalletBalance !== "function"
          || typeof wallet.adjustCorporationWalletDivisionBalanceAsync !== "function") {
        return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "corpWalletState" };
      }
      const delta = shortfallOf(Number(requiredIsk), Number(wallet.getCorporationWalletBalance(issuer, accountKey)));
      if (!(delta > 0)) return { ok: true, fundedIsk: 0 };
      const result = await wallet.adjustCorporationWalletDivisionBalanceAsync(issuer, accountKey, delta,
        { ownerID1: issuer, description: FEE_FUND_DESCRIPTION },
        { commandID, source: "customTypes-shop" });
      if (result && result.success === true) return { ok: true, fundedIsk: result.duplicate === true ? 0 : delta };
      return fail(String((result && result.errorMsg) || "no_result"));
    } catch (error) {
      return fail(messageOf(error));
    }
  }

  async function deleteListing({ issuer, ceoID, contractID }) {
    try {
      const contracts = mod("contracts");
      const session = markShopIssuer({ characterID: ceoID, corporationID: issuer }, contracts.CORP_ROLE_CONTRACT_MANAGER);
      const result = await contracts.deleteContract(contractID, session);
      if (result === true) return { ok: true };
      return { ok: false, reason: "CONTRACT_DELETE_FAILED", pending: true, detail: "not_settled" };
    } catch (error) {
      const detail = messageOf(error);
      return { ok: false, reason: "CONTRACT_DELETE_FAILED", pending: detail.includes("already pending"), detail };
    }
  }

  function countOutstandingHolding(typeIDs) {
    try {
      const contracts = mod("contracts");
      const st = contractStatusOf(contracts, ["OUTSTANDING", "IN_PROGRESS"]);
      if (!st.ok) return st;
      const S = st.status;
      let outstanding = 0;
      let inProgress = 0;
      for (const record of contracts.listContractRecords() || []) {
        if (!record) continue;
        const status = Number(record.status);
        if (status !== S.OUTSTANDING && status !== S.IN_PROGRESS) continue;
        const rows = Array.isArray(record.items) ? record.items : [];
        if (!rows.some((row) => row && row.inCrate !== false && typeIDs.has(Number(row.typeID)))) continue;
        if (status === S.OUTSTANDING) outstanding += 1;
        else inProgress += 1;
      }
      return { ok: true, count: outstanding + inProgress, outstanding, inProgress };
    } catch (error) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: messageOf(error) };
    }
  }

  function listShopIssuers(corporationID) {
    try {
      const res = mod("store").read("characters", "/");
      const root = res && res.success === true ? res.data : null;
      if (!root || typeof root !== "object" || Array.isArray(root)) {
        return { ok: false, reason: "SEAM_UNAVAILABLE", detail: String((res && res.errorMsg) || "characters") };
      }
      const bySlot = new Map();
      for (const key of Object.keys(root)) {
        const characterID = toId(key);
        const marker = characterID ? issuerMarkerOf(root[key], corporationID) : null;
        if (!marker) continue;
        if (!bySlot.has(marker.slot)) bySlot.set(marker.slot, []);
        bySlot.get(marker.slot).push({ slot: marker.slot, characterID, name: String(root[key].characterName || "") });
      }
      const issuers = [];
      const orphans = [];
      for (const slot of [...bySlot.keys()].sort((left, right) => left - right)) {
        const members = bySlot.get(slot).sort((left, right) => left.characterID - right.characterID);
        issuers.push(members[0]);
        for (const extra of members.slice(1)) orphans.push(extra.characterID);
      }
      return { ok: true, issuers, orphans: orphans.sort((left, right) => left - right) };
    } catch (error) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: messageOf(error) };
    }
  }

  function issuerLocationOf(stationID) {
    if (!stationID) return {};
    try {
      const station = mod("world").getStationByID(stationID);
      if (!station || station.isStructure === true) return {};
      return { stationID, solarSystemID: toId(station.solarSystemID), constellationID: toId(station.constellationID),
        regionID: toId(station.regionID) };
    } catch (_error) {
      return {};
    }
  }

  function pickIssuerName() {
    const names = mod("names");
    const valid = names.VALIDATION_CODE && names.VALIDATION_CODE.VALID;
    for (let attempt = 0; attempt < NAME_ATTEMPTS; attempt += 1) {
      const name = names.getValidRandomName(ISSUER_RACE_ID);
      if (typeof name === "string" && name !== "" && names.validateCharacterName(name) === valid) return name;
    }
    return null;
  }

  function grantIssuerSkills(characterID, level) {
    try {
      const skills = mod("skills");
      const wanted = clampLevel(level);
      const current = skills.getCharacterSkillMap(characterID, { skipBootstrap: true, readOnly: true });
      const missing = ISSUER_SKILL_TYPE_IDS.filter((typeID) => skillLevelOf(current && current.get(typeID)) < wanted);
      if (missing.length === 0) return { ok: true, changed: 0 };
      skills.grantCharacterSkillLevels(characterID, missing.map((typeID) => ({ typeID, level: wanted })));
      const after = skills.getCharacterSkillMap(characterID, { skipBootstrap: true, readOnly: true });
      const short = missing.filter((typeID) => skillLevelOf(after && after.get(typeID)) < wanted);
      if (short.length > 0) return { ok: false, reason: "SKILL_GRANT_FAILED", detail: `not granted ${short.join(",")}` };
      return { ok: true, changed: missing.length };
    } catch (error) {
      return { ok: false, reason: "SKILL_GRANT_FAILED", detail: messageOf(error) };
    }
  }

  function createShopIssuer({ corporationID, slot, stationID, nowMs }) {
    const fail = (step, detail) => ({ ok: false, reason: "ISSUER_CREATE_FAILED", step, detail });
    let characterID;
    try {
      characterID = toId(mod("identity").reserveCharacterID());
      if (!characterID) return fail("reserve", "no_character_id");
    } catch (error) {
      return fail("reserve", messageOf(error));
    }
    let name;
    try {
      name = pickIssuerName();
      if (!name) return fail("name", "no_valid_name");
    } catch (error) {
      return fail("name", messageOf(error));
    }
    try {
      const record = buildIssuerRecord({ characterID, name, corporationID, slot, location: issuerLocationOf(stationID),
        nowMs });
      const written = mod("characters").writeCharacterRecord(characterID, record);
      if (!written || written.success !== true) {
        return fail("write", String((written && written.errorMsg) || "write_failed"));
      }
    } catch (error) {
      return fail("write", messageOf(error));
    }
    const skills = grantIssuerSkills(characterID, 5);
    if (!skills.ok) return { ...fail("skills", skills.detail), characterID };
    return { ok: true, characterID, name };
  }

  function issuerContractLimit(characterID) {
    try {
      const map = mod("skills").getCharacterSkillMap(characterID, { skipBootstrap: true, readOnly: true });
      if (!(map instanceof Map)) return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "skill map" };
      const level = skillLevelOf(map.get(CORPORATION_CONTRACTING));
      return { ok: true, level, limit: issuerLimitOf(level) };
    } catch (error) {
      return { ok: false, reason: "SEAM_UNAVAILABLE", detail: messageOf(error) };
    }
  }

  return {
    countOutstandingHolding,
    createListing,
    createShopIssuer,
    deleteListing,
    ensureAuthority,
    fundBrokerFee,
    grantBlueprint,
    grantIssuerSkills,
    isShopIssuer,
    issuerContractLimit,
    listShopIssuers,
    readOurs,
    setShopIssuers,
    takeStock,
    validateIssuer,
    validateStation,
  };
}

module.exports = {
  MODULES,
  TAG_PATTERN,
  createShopVendor,
  serverModuleRequire,
  tagOf,
};
