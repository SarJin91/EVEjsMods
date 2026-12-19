"use strict";

const REDEEM_MODULE = "services/newEdenStore/rewardRedeemTokens";
const QUEUE_NOTIFICATION = "OnRedeemingQueueUpdated";

const ERROR_PREFIXES = Object.freeze([
  ["REWARD_TOKEN_NO_ACCOUNT", "NO_ACCOUNT"],
  ["REWARD_TOKEN_RECEIPT_CONFLICT", "RECEIPT_CONFLICT"],
  ["REWARD_TOKEN_INVALID", "GRANT_INVALID"],
]);

function messageOf(err) {
  return String((err && err.message) || err);
}

function reasonOf(message) {
  for (const [prefix, reason] of ERROR_PREFIXES) {
    if (message.startsWith(prefix)) return reason;
  }
  return "GRANT_FAILED";
}

function grantBpo(characterId, reward, deps = {}) {
  if (!deps || typeof deps.grantOnce !== "function") {
    return { ok: false, reason: "GRANT_FAILED", detail: "grantOnce unavailable" };
  }
  const r = reward || {};
  let granted;
  try {
    granted = deps.grantOnce(characterId, {
      receiptKey: r.receiptKey,
      typeID: r.blueprintTypeId,
      quantity: 1,
      label: String(r.label || ""),
      description: String(r.description || ""),
    });
  } catch (err) {
    const message = messageOf(err);
    return { ok: false, reason: reasonOf(message), detail: message };
  }
  const tokenId = Number(granted && granted.tokenID);
  if (!Number.isSafeInteger(tokenId) || tokenId <= 0) {
    return { ok: false, reason: "GRANT_FAILED", detail: "grantOnce returned no tokenID" };
  }
  return { ok: true, tokenId, duplicate: granted.duplicate === true };
}

function notifyRedeemQueue(session) {
  if (!session || typeof session.sendNotification !== "function") return { ok: false, reason: "NO_SESSION" };
  try {
    session.sendNotification(QUEUE_NOTIFICATION, "clientID", []);
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: "NOTIFY_FAILED", detail: messageOf(err) };
  }
}

function createRedeem(deps) {
  const loadGrantOnce = deps && typeof deps.loadGrantOnce === "function" ? deps.loadGrantOnce : () => null;
  return Object.freeze({
    grantBpo(characterId, reward) {
      let grantOnce = null;
      try {
        grantOnce = loadGrantOnce();
      } catch (_err) {
        grantOnce = null;
      }
      return grantBpo(characterId, reward, { grantOnce });
    },
    notifyRedeemQueue,
  });
}

function createRedeemFromGame(adapter) {
  return createRedeem({
    loadGrantOnce() {
      const loaded = adapter.requireGame(REDEEM_MODULE);
      return loaded && loaded.ok && loaded.exports && typeof loaded.exports.grantOnce === "function"
        ? loaded.exports.grantOnce : null;
    },
  });
}

module.exports = { REDEEM_MODULE, QUEUE_NOTIFICATION, grantBpo, notifyRedeemQueue, createRedeem,
  createRedeemFromGame };
