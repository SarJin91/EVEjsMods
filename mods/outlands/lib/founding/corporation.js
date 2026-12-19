"use strict";

const { wrapClassMethod } = require("../adapter/methodWrap");
const { loadSeams, positiveInt, sessionCharacterId, sessionCorporationId, messageOf, isThenable } = require("./seams");

const METHOD = "Handle_AddCorporation";
const REFUND_KEY_PREFIX = "outlands:corp-founding-refund:";
const REFUND_SOURCE = "outlands-corporation-refund";

function refundKeyOf(corporationId) {
  return `${REFUND_KEY_PREFIX}${corporationId}`;
}

function installCorporationRefund({ requireGame, logger }) {
  const loaded = loadSeams(requireGame, ["registry", "corporationFounding", "corporations", "characters", "wallet"]);
  if (!loaded.ok) return loaded;
  const { registry, corporationFounding, corporations, characters, wallet } = loaded.seams;
  const fee = Number(corporationFounding.CORPORATION_FOUNDING_COST);
  const entryTypeID = wallet.JOURNAL_ENTRY_TYPE && wallet.JOURNAL_ENTRY_TYPE.CORPORATION_REGISTRATION_FEE;
  if (!(fee > 0) || !positiveInt(entryTypeID)) {
    return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "founding cost or journal entry type" };
  }

  function safeLog(message) {
    try {
      logger.log(message);
    } catch (_ignored) {
    }
  }

  function corporationOf(characterId) {
    const record = characters.getCharacterRecord(characterId);
    return positiveInt(record && record.corporationID);
  }

  function refund(characterId, previousCorporationId) {
    const corporationId = corporationOf(characterId);
    if (!corporationId || corporationId === previousCorporationId) {
      safeLog(`founding: corporation refund skipped - no new corporation for ${characterId}`);
      return Promise.resolve();
    }
    const corporation = corporations.getCorporationRecord(corporationId);
    if (!corporation || positiveInt(corporation.ceoID) !== characterId) {
      safeLog(`founding: corporation refund skipped - ${characterId} is not the CEO of ${corporationId}`);
      return Promise.resolve();
    }
    const key = refundKeyOf(corporationId);
    return Promise.resolve(wallet.adjustCharacterBalanceAsync(characterId, fee, {
      idempotencyKey: key,
      entryTypeID,
      ownerID1: characterId,
      ownerID2: characterId,
      referenceID: corporationId,
      description: "Corporation registration fee refund",
    }, { commandID: key, source: REFUND_SOURCE })).then((result) => {
      if (!result || result.success !== true) {
        safeLog(`founding: corporation ${corporationId} refund failed - ${(result && result.errorMsg) || "no result"}`);
      } else if (result.duplicate !== true) {
        safeLog(`founding: corporation ${corporationId} fee refunded`);
      }
    });
  }

  function refundSafely(characterId, previousCorporationId) {
    try {
      return refund(characterId, previousCorporationId)
        .catch((err) => safeLog(`founding: corporation refund failed - ${messageOf(err)}`));
    } catch (err) {
      safeLog(`founding: corporation refund failed - ${messageOf(err)}`);
      return Promise.resolve();
    }
  }

  const wrapped = wrapClassMethod(registry, METHOD, (original) => function outlandsAddCorporation(args, session) {
    let characterId = 0;
    let previousCorporationId = 0;
    try {
      characterId = sessionCharacterId(session);
      previousCorporationId = sessionCorporationId(session) || (characterId ? corporationOf(characterId) : 0);
    } catch (err) {
      safeLog(`founding: corporation refund failed - ${messageOf(err)}`);
    }
    const result = original.apply(this, arguments);
    if (!isThenable(result) || !characterId) return result;
    return result.then((value) => {
      if (value === null || value === undefined) {
        safeLog("founding: corporation founding deferred - no refund");
        return value;
      }
      refundSafely(characterId, previousCorporationId);
      return value;
    });
  });
  if (!wrapped.ok) {
    return { ok: false, reason: wrapped.reason === "already_wrapped" ? "already_wrapped" : "SEAM_UNAVAILABLE",
      detail: wrapped.reason };
  }
  return { ok: true, restore: wrapped.restore };
}

module.exports = { REFUND_KEY_PREFIX, refundKeyOf, installCorporationRefund };
