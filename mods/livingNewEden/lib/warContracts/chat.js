"use strict";

const { createRateLimiter } = require("../frontChat/rateLimit");
const { COMMAND_RE, matchWarCommand, formatWarReply, formatWarRefusal } = require("./format");
const { textsFor } = require("../i18n/index");

const COMMAND_NAME = "war";
const MAX_DETAIL = 120;
const MS_DECIMALS = 10;

function createWarChat(deps) {
  const { settings, listForChat, regionOf, names, clock, nowMs, isRunning, bump, observe, log } = deps;
  const i18n = deps.i18n || null;
  const fc = deps.frontChatSettings || {};
  const limiter = createRateLimiter({ cooldownMs: settings.chatMinIntervalMs, maxPerMinute: fc.maxRepliesPerMinute,
    maxTracked: fc.maxTrackedCharacters });
  const lineBreak = fc.lineBreak === "\\n" ? "\n" : String(fc.lineBreak ?? "\n");

  function governorAdmits() {
    try {
      const g = deps.getGovernor();
      return !g || typeof g.admits !== "function" || g.admits("MAINTENANCE") !== false;
    } catch (_err) {
      return true;
    }
  }

  function handle(rec, _text, ctx) {
    const tx = textsFor(i18n, ctx);
    try {
      if (!isRunning()) return formatWarRefusal("UNAVAILABLE", { detail: "STOPPED", tx });
      if (!rec || !Number.isSafeInteger(rec.characterId) || rec.characterId <= 0) {
        return formatWarRefusal("UNAVAILABLE", { detail: "NO_CHARACTER", tx });
      }
      const taken = limiter.take(rec.characterId, clock.now());
      if (!taken.ok) {
        bump("chatRateLimited");
        return formatWarRefusal("RATE_LIMITED", { waitMs: taken.waitMs, tx });
      }
      if (!governorAdmits()) return formatWarRefusal("BUSY", { tx });
      const t0 = nowMs();
      const read = listForChat();
      if (!read || read.ok !== true) {
        bump("chatErrors");
        log(`chat read ${(read && read.reason) || "no result"}${read && read.detail ? ` - ${read.detail}` : ""}`);
        return formatWarRefusal("UNAVAILABLE", { detail: (read && read.reason) || "NO_RESULT", tx });
      }
      const fronts = read.fronts instanceof Map ? read.fronts : new Map();
      const playerRegionId = Number.isSafeInteger(rec.systemId) && rec.systemId > 0 ? regionOf(rec.systemId) : null;
      const text = formatWarReply({ rows: read.rows, playerRegionId, regionOf, names,
        frontOf: (factionId) => (fronts.has(factionId) ? fronts.get(factionId) : null), now: clock.now(),
        maxLines: settings.chatMaxLines, maxChars: settings.chatMaxChars, lineBreak, tx });
      bump("chatReplies");
      observe("chatReplyMs", Math.round((nowMs() - t0) * MS_DECIMALS) / MS_DECIMALS);
      return text;
    } catch (err) {
      bump("chatErrors");
      log(`chat reply failed - ${String((err && err.message) || err).slice(0, MAX_DETAIL)}`);
      return formatWarRefusal("UNAVAILABLE", { detail: "HANDLER_FAILED", tx });
    }
  }

  return Object.freeze({ handle, failReply: (ctx) => textsFor(i18n, ctx).t("chat.war.failed") });
}

module.exports = { COMMAND_RE, COMMAND_NAME, matchWarCommand, createWarChat };
