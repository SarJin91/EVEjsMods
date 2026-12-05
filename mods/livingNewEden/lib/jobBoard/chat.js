"use strict";

const { createRateLimiter } = require("../frontChat/rateLimit");
const { textsFor, textsOfLang } = require("../i18n/index");

const COMMAND_NAME = "board";
const COMMAND_RE = /^!\s*(board|tablica)(?:\s[\s\S]*)?$/i;
const AUTO_RE = /^!\s*(?:board|tablica)\s+auto(?:\s+(\S+))?\s*$/i;
const EN = textsOfLang(null, "en");
const FAIL_REPLY = EN.t("chat.board.unavailable", { reason: "HANDLER_FAILED" });
const OPENING_REPLY = EN.t("chat.board.opening");
const MS_PER_SECOND = 1000;
const MAX_DETAIL = 120;
const MAX_REASON = 40;
const SWITCH_KEY = Object.freeze({ on: "chat.board.on", off: "chat.board.off" });

function matchBoardCommand(text) {
  return COMMAND_RE.test(String(text));
}

function unavailableReply(reason, tx = EN) {
  const code = String(reason || "UNAVAILABLE").replace(/[^\w:.-]/g, "_").slice(0, MAX_REASON);
  return tx.t("chat.board.unavailable", { reason: code });
}

function switchFailedReply(reason, tx) {
  const code = String(reason || "UNAVAILABLE").replace(/[^\w:.-]/g, "_").slice(0, MAX_REASON);
  return tx.t("chat.board.switchFailed", { reason: code });
}

function createBoardChat(deps) {
  const { settings, open, prefsOf, applySwitch, clock, isRunning, log } = deps;
  const i18n = deps.i18n || null;

  function switchText(value, tx) {
    const key = SWITCH_KEY[String(value)];
    return key ? tx.t(key) : String(value);
  }

  function auto(characterId, value, tx) {
    const serverOff = settings.openAtLoginEnabled === true ? "" : tx.t("chat.board.serverOff");
    if (value !== undefined) {
      const r = typeof applySwitch === "function" ? applySwitch(characterId, "openAtLogin", value.toLowerCase())
        : { ok: false, reason: "JOB_BOARD_UNAVAILABLE" };
      return r && r.ok === true ? tx.t("chat.board.atLogin", { value: switchText(r.value, tx), serverOff })
        : switchFailedReply(r && r.reason, tx);
    }
    const p = typeof prefsOf === "function" ? prefsOf(characterId) : { ok: false, reason: "JOB_BOARD_UNAVAILABLE" };
    return p && p.ok === true
      ? tx.t("chat.board.atLogin", { value: switchText(p.openAtLogin ? "on" : "off", tx), serverOff })
      : switchFailedReply(p && p.reason, tx);
  }
  const fc = deps.frontChatSettings || {};
  const limiter = createRateLimiter({ cooldownMs: settings.openMinIntervalMs, maxPerMinute: fc.maxRepliesPerMinute,
    maxTracked: fc.maxTrackedCharacters });

  function handle(rec, text, ctx) {
    const tx = textsFor(i18n, ctx);
    try {
      if (!isRunning()) return unavailableReply("STOPPED", tx);
      if (!rec || !Number.isSafeInteger(rec.characterId) || rec.characterId <= 0) {
        return unavailableReply("NO_CHARACTER", tx);
      }
      const taken = limiter.take(rec.characterId, clock.now());
      if (!taken.ok) {
        return tx.t("chat.board.rateLimited", {
          seconds: Math.max(1, Math.ceil((Number(taken.waitMs) || 0) / MS_PER_SECOND)) });
      }
      const m = AUTO_RE.exec(String(text ?? "").trim());
      if (m) return auto(rec.characterId, m[1], tx);
      const r = open(rec.characterId);
      return r && r.ok === true ? tx.t("chat.board.opening") : unavailableReply(r && r.reason, tx);
    } catch (err) {
      log(`chat reply failed - ${String((err && err.message) || err).slice(0, MAX_DETAIL)}`);
      return unavailableReply("HANDLER_FAILED", tx);
    }
  }

  return Object.freeze({ handle,
    failReply: (ctx) => unavailableReply("HANDLER_FAILED", textsFor(i18n, ctx)) });
}

module.exports = { COMMAND_NAME, COMMAND_RE, AUTO_RE, FAIL_REPLY, OPENING_REPLY, matchBoardCommand, unavailableReply,
  createBoardChat };
