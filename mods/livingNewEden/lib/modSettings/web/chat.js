"use strict";

const { createRateLimiter } = require("../../frontChat/rateLimit");
const { resolveObserverUrl } = require("../../inGameMap/format");
const { parseValueText } = require("../providers/rowKit");
const { MAX_FIND_KEYS, parseSettingsCommand, formatGetReply, formatFindReply, formatWriteReply,
  formatCommandRefusal } = require("./chatCommands");
const { textsFor, textsOfLang } = require("../../i18n/index");

const COMMAND = "!settings";
const COMMAND_RE = /^!\s*settings(?:\s[\s\S]*)?$/i;
const EN = textsOfLang(null, "en");
const FAIL_REPLY = EN.t("chat.settings.unavailable", { reason: "HANDLER_FAILED" });
const PAGE = "settings.html";
const MS_PER_MINUTE = 60000;
const MS_PER_SECOND = 1000;
const MAX_DETAIL = 120;
const TRANSPORT_PRIVATE = "xmpp";
const CHANNEL = "chat";

function matchSettingsCommand(text) {
  return COMMAND_RE.test(String(text));
}

function allowedIdsOf(csv) {
  const ids = new Set();
  for (const part of String(csv || "").split(",")) {
    const n = Number(part.trim());
    if (part.trim() !== "" && Number.isSafeInteger(n) && n > 0) ids.add(n);
  }
  return ids;
}

function txOf(tx) {
  return tx && typeof tx.t === "function" ? tx : EN;
}

function formatSettingsReply(input, tx) {
  const href = `${String(input.url)}${PAGE}#t=${String(input.token)}`;
  const minutes = Math.max(1, Math.round(Number(input.ttlMs) / MS_PER_MINUTE));
  return txOf(tx).t("chat.settings.reply", { href, lineBreak: input.lineBreak, minutes });
}

function formatSettingsRefusal(reason, opts = {}, tx) {
  const x = txOf(tx);
  switch (reason) {
    case "NOT_ALLOWED":
      return x.t("chat.settings.notAllowed");
    case "NOT_PRIVATE":
      return x.t("chat.settings.notPrivate");
    case "RATE_LIMITED":
      return x.t("chat.settings.rateLimited", {
        seconds: Math.max(1, Math.ceil((Number(opts.waitMs) || 0) / MS_PER_SECOND)), command: COMMAND });
    case "OBSERVER_OFF":
      return x.t("chat.settings.observerOff");
    default:
      return x.t("chat.settings.unavailable", { reason: String(opts.detail || reason) });
  }
}

function failReplyOf(i18n) {
  return (ctx) => textsFor(i18n, ctx).t("chat.settings.unavailable", { reason: "HANDLER_FAILED" });
}

function createSettingsChat(deps) {
  const { settings, sessions, clock, isRunning, bump, log } = deps;
  const i18n = deps.i18n || null;
  const fc = deps.frontChatSettings || {};
  const allowed = allowedIdsOf(settings.allowedCharacterIds);
  const limiter = createRateLimiter({ cooldownMs: settings.cooldownMs, maxPerMinute: fc.maxRepliesPerMinute,
    maxTracked: fc.maxTrackedCharacters });
  const lineBreak = fc.lineBreak === "\\n" ? "\n" : String(fc.lineBreak ?? "\n");
  const baseOpts = Object.freeze({ maxReplyChars: settings.maxReplyChars, lineBreak });

  function isAllowed(characterId) {
    return allowed.has(characterId);
  }

  function runCommand(command, rec, tx) {
    const replyOpts = Object.freeze({ ...baseOpts, tx });
    const ms = typeof deps.getModSettings === "function" ? deps.getModSettings() : null;
    if (!ms) return formatSettingsRefusal("UNAVAILABLE", { detail: "STOPPED" }, tx);
    const refused = (page) => formatCommandRefusal(command, (page && page.reason) || "DESCRIBE_FAILED", replyOpts);
    if (command.cmd === "find") {
      const page = ms.describe(command.mod, { q: command.key, limit: MAX_FIND_KEYS, lang: tx.lang });
      return page && page.ok === true ? formatFindReply(page, command.key, replyOpts) : refused(page);
    }
    const page = ms.describe(command.mod, { key: command.key, limit: 1, lang: tx.lang });
    if (!page || page.ok !== true) return refused(page);
    const row = page.rows.find((r) => r.key === command.key) || null;
    if (command.cmd === "get") {
      return row ? formatGetReply(row, replyOpts) : formatCommandRefusal(command, "UNKNOWN_KEY", replyOpts);
    }
    const actor = { characterId: rec.characterId, characterName: typeof rec.name === "string" ? rec.name : null,
      channel: CHANNEL };
    const expectedRevision = page.overrideFile ? page.overrideFile.revision : null;
    if (command.cmd === "reset") {
      return formatWriteReply(command.key, ms.reset({ modId: command.mod, key: command.key, expectedRevision, actor }),
        replyOpts);
    }
    const parsed = parseValueText(row ? row.type : "string", command.value);
    const value = parsed.ok ? parsed.value : command.value;
    return formatWriteReply(command.key, ms.set({ modId: command.mod, key: command.key, value, expectedRevision,
      actor }), replyOpts);
  }

  function handle(rec, text, ctx) {
    const tx = textsFor(i18n, ctx);
    const refuse = (reason, opts) => formatSettingsRefusal(reason, opts, tx);
    try {
      if (!isRunning()) return refuse("UNAVAILABLE", { detail: "STOPPED" });
      if (!rec || !Number.isSafeInteger(rec.characterId) || rec.characterId <= 0) {
        return refuse("UNAVAILABLE", { detail: "NO_CHARACTER" });
      }
      if (!isAllowed(rec.characterId)) {
        bump("denied");
        log(`!settings denied for character ${rec.characterId}`);
        return refuse("NOT_ALLOWED");
      }
      const command = parseSettingsCommand(text);
      if (command.cmd === "help") return tx.t("chat.settings.help");
      if (command.cmd !== "link") {
        const taken = limiter.take(rec.characterId, clock.now());
        if (!taken.ok) return refuse("RATE_LIMITED", { waitMs: taken.waitMs });
        return runCommand(command, rec, tx);
      }
      if (!ctx || ctx.transport !== TRANSPORT_PRIVATE) {
        log(`!settings refused for character ${rec.characterId} - transport ${String((ctx && ctx.transport)
          || "none").slice(0, MAX_DETAIL)} is not private`);
        return refuse("NOT_PRIVATE");
      }
      const taken = limiter.take(rec.characterId, clock.now());
      if (!taken.ok) return refuse("RATE_LIMITED", { waitMs: taken.waitMs });
      const url = resolveObserverUrl(deps.inGameMapSettings, deps.observerSettings);
      if (!url.ok) return refuse(url.reason);
      const issued = sessions.issueToken({ characterId: rec.characterId,
        characterName: typeof rec.name === "string" ? rec.name : null });
      bump("links");
      return formatSettingsReply({ url: url.url, token: issued.token, ttlMs: settings.linkTtlMs, lineBreak }, tx);
    } catch (err) {
      log(`chat reply failed - ${String((err && err.message) || err).slice(0, MAX_DETAIL)}`);
      return tx.t("chat.settings.unavailable", { reason: "HANDLER_FAILED" });
    }
  }

  return Object.freeze({ handle, isAllowed, failReply: failReplyOf(i18n) });
}

module.exports = { COMMAND, COMMAND_RE, FAIL_REPLY, PAGE, matchSettingsCommand, allowedIdsOf, formatSettingsReply,
  formatSettingsRefusal, createSettingsChat };
