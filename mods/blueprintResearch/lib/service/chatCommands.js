"use strict";

const { blockersText } = require("../core/codexView");

const COMMAND = /^!bpr(?:\s|$)/i;
const TYPE_ID = /^\d{1,10}$/;
const LINE_SEPARATOR = " | ";

const TEXT = Object.freeze({
  noCharacter: "No character.",
  empty: "No research yet. Scan NPCs with a Ship Scanner and destroy them.",
  unknownType: "Unknown or non-researchable type.",
  unknownCommand: "Unknown command.",
  claimUsage: "Usage: !bpr claim <typeID>.",
  pointsUsage: "Usage: !bpr points <typeID> <n>.",
  claimOff: "Claiming is off.",
  alreadyClaimed: "Already claimed.",
  storeFailed: "Research data cannot be read right now.",
  probeOff: "The client probe is off.",
  probeNoClient: "Client code not loaded, relog.",
  probeOpened: "Probe window opened.",
  probeFailed: "The probe window cannot be opened right now.",
  codexOpened: "Codex window opened.",
  codexFailed: "The Codex window cannot be opened right now.",
  analysisOpened: "Analysis window opened.",
  analysisOff: "Analysis is off.",
  analysisFailed: "The analysis window cannot be opened right now.",
  labOpened: "Lab window opened.",
  labOff: "The lab is off.",
  labFailed: "The lab window cannot be opened right now.",
  starterSent: "Starter blueprint sent to Redeem Items. You can claim it again any time.",
});

const STATE_SUFFIX = Object.freeze({ READY: " ready", LOCKED: " locked", CLAIMED: " claimed" });

function characterOf(session) {
  const id = Number(session && (session.characterID || session.charid));
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

function typeIdOf(word) {
  return typeof word === "string" && TYPE_ID.test(word) ? Number(word) : 0;
}

function lineOf(item, cfg) {
  if (item.entry.starter === true) {
    return `${item.entry.productName}: starter - claim any time (!bpr claim ${item.entry.productTypeId})`;
  }
  const s = item.status;
  const locked = Boolean(item.lock && item.lock.locked === true) && s.state !== "CLAIMED";
  return `${item.entry.productName} (${item.entry.productTypeId}): ${s.percent}% (${s.points}/${s.target}) `
    + `BPC ${s.bpcDropped}/${cfg.bpcLimitPerType}${locked ? STATE_SUFFIX.LOCKED : STATE_SUFFIX[s.state] || ""}`;
}

function starterSummary(count) {
  return `Starter types: ${count} - claim any time (!bpr claim <typeID>, list in the Starter tab of !bpr codex)`;
}

function claimReply(result) {
  if (result.ok) return result.starter === true ? TEXT.starterSent : null;
  switch (result.reason) {
    case "CLAIM_DISABLED":
      return TEXT.claimOff;
    case "STARTER_COOLDOWN": {
      const seconds = Math.ceil((Number(result.waitMs) || 0) / 1000);
      return `Starter blueprint already claimed recently - try again in ${seconds} s.`;
    }
    case "NOT_READY":
      return `Not ready: ${result.points}/${result.target}.`;
    case "LOCKED":
      return `Locked - research first: ${blockersText(result.blockers)}.`;
    case "ALREADY_CLAIMED":
      return TEXT.alreadyClaimed;
    case "NOT_DISCOVERABLE":
      return TEXT.unknownType;
    case "CATALOG_UNAVAILABLE":
      return TEXT.storeFailed;
    default:
      return `Claim failed: ${result.reason}.`;
  }
}

function createChatCommands(deps) {
  const { claimService, cfg } = deps;
  const onClaim = typeof deps.onClaim === "function" ? deps.onClaim : () => {};
  const blueprintName = (typeId) => {
    const entry = deps.catalog ? deps.catalog.resolve(typeId) : null;
    return entry ? entry.blueprintName : `type ${typeId}`;
  };

  function status(characterId, words) {
    if (words.length === 0) {
      const result = claimService.status(characterId);
      if (!result.ok) return TEXT.storeFailed;
      const lines = result.items.length === 0 ? [TEXT.empty] : result.items.map((item) => lineOf(item, cfg));
      if (result.starters > 0) lines.push(starterSummary(result.starters));
      return lines.join(LINE_SEPARATOR);
    }
    const typeId = typeIdOf(words[0]);
    if (!typeId) return TEXT.unknownType;
    const result = claimService.status(characterId, typeId);
    if (!result.ok) return result.reason === "NOT_DISCOVERABLE" ? TEXT.unknownType : TEXT.storeFailed;
    return lineOf(result.items[0], cfg);
  }

  function claim(characterId, words, session) {
    const typeId = typeIdOf(words[0]);
    if (!typeId) return TEXT.claimUsage;
    const result = claimService.claim(characterId, typeId, session);
    try {
      onClaim(characterId, typeId, result);
    } catch (_err) {
    }
    const refused = claimReply(result);
    if (refused !== null) return refused;
    return `BPO ${blueprintName(result.blueprintTypeId)} is in Redeem Items: open it in your station inventory and redeem it to your hangar.`;
  }

  function points(characterId, words) {
    if (cfg.debugCommands !== true) return TEXT.unknownCommand;
    const typeId = typeIdOf(words[0]);
    const amount = typeIdOf(words[1]);
    if (!typeId || !amount) return TEXT.pointsUsage;
    const result = claimService.addDebugPoints(characterId, typeId, amount);
    if (!result.ok) {
      if (result.reason === "NOT_DISCOVERABLE") return TEXT.unknownType;
      if (result.reason === "CATALOG_UNAVAILABLE") return TEXT.storeFailed;
      return `Points refused: ${result.reason}.`;
    }
    return status(characterId, [String(typeId)]);
  }

  function probe(session) {
    if (typeof deps.probe !== "function") return TEXT.probeOff;
    const result = deps.probe(session);
    if (result && result.ok) return TEXT.probeOpened;
    const reason = result && result.reason;
    if (reason === "PROBE_OFF") return TEXT.probeOff;
    if (reason === "CLIENT_NOT_LOADED") return TEXT.probeNoClient;
    return TEXT.probeFailed;
  }

  function codex(session) {
    if (typeof deps.codex !== "function") return TEXT.codexFailed;
    const result = deps.codex(session);
    if (result && result.ok) return TEXT.codexOpened;
    if (result && result.reason === "CLIENT_NOT_LOADED") return TEXT.probeNoClient;
    return TEXT.codexFailed;
  }

  function analyze(session) {
    if (typeof deps.analysis !== "function") return TEXT.analysisOff;
    const result = deps.analysis(session);
    if (result && result.ok) return TEXT.analysisOpened;
    const reason = result && result.reason;
    if (reason === "DISABLED") return TEXT.analysisOff;
    if (reason === "CLIENT_NOT_LOADED") return TEXT.probeNoClient;
    return TEXT.analysisFailed;
  }

  function lab(session, words) {
    if (typeof deps.lab !== "function") return TEXT.labOff;
    const typeId = words.length > 0 ? typeIdOf(words[0]) : 0;
    if (words.length > 0 && !typeId) return TEXT.unknownType;
    const result = deps.lab(session, typeId);
    if (result && result.ok) return TEXT.labOpened;
    const reason = result && result.reason;
    if (reason === "DISABLED") return TEXT.labOff;
    if (reason === "CLIENT_NOT_LOADED") return TEXT.probeNoClient;
    return TEXT.labFailed;
  }

  function handle(session, message) {
    const characterId = characterOf(session);
    if (!characterId) return TEXT.noCharacter;
    const words = String(message).trim().split(/\s+/).slice(1);
    const verb = (words.shift() || "status").toLowerCase();
    switch (verb) {
      case "status":
        return status(characterId, words);
      case "claim":
        return claim(characterId, words, session);
      case "points":
        return points(characterId, words);
      case "probe":
        return probe(session);
      case "codex":
        return codex(session);
      case "analyze":
        return analyze(session);
      case "lab":
        return lab(session, words);
      default:
        return TEXT.unknownCommand;
    }
  }

  return Object.freeze({ match: (message) => COMMAND.test(String(message)), handle });
}

module.exports = { COMMAND, TEXT, createChatCommands };
