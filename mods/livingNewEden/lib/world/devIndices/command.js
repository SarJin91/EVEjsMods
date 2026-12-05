"use strict";

const R = require("./rules");
const { textsFor, textsOfLang } = require("../../i18n/index");

const COMMAND_NAME = "dev";
const COMMAND_RE = /^!\s*dev(?:\s+([\s\S]*))?$/i;
const MAX_LINES = 3;
const LIMITER_PRUNE_SIZE = 256;
const TEXT_KEY = Object.freeze({ usage: "chat.dev.usage", warming: "chat.dev.warming", noSystem: "chat.dev.noSystem",
  unavailable: "chat.dev.unavailable", busy: "chat.dev.busy" });
const EN = textsOfLang(null, "en");
const TEXT = Object.freeze(Object.fromEntries(Object.entries(TEXT_KEY).map(([k, key]) => [k, EN.t(key)])));
const LABEL_KEY = Object.freeze({ mil: "chat.dev.label.mil", ind: "chat.dev.label.ind", trade: "chat.dev.label.trade" });

const trendMark = (t) => (t > 0 ? "+" : t < 0 ? "-" : "");

function matchDevCommand(text) {
  return COMMAND_RE.test(String(text).trim());
}

function partOf(levels, kind, tx) {
  const points = levels[`${kind}Points`];
  return `${tx.t(LABEL_KEY[kind])} ${levels[kind]}${trendMark(levels.trend[kind])}${points > 0 ? ` (${points})` : ""}`;
}

function formatDevLine(name, levels, tx = EN) {
  return tx.t("chat.dev.line", { name, parts: ["mil", "ind", "trade"].map((k) => partOf(levels, k, tx)).join(" | ") });
}

const percentOf = (permille) => (permille % 10 === 0 ? `${permille / 10}%` : `${(permille / 10).toFixed(1)}%`);

function formatEffectsLine(levels, P, tx = EN) {
  const e = R.effectsOf(levels, P);
  const parts = [];
  if (P.garrisonEnabled === true) parts.push(tx.t("chat.dev.effect.garrison", { points: e.garrisonPoints }));
  if (P.tradeDiscountEnabled === true) {
    parts.push(tx.t("chat.dev.effect.market", { percent: percentOf(e.wtsDiscountPermille) }));
  }
  if (e.sites) parts.push(tx.t("chat.dev.effect.sites"));
  return parts.length > 0 ? tx.t("chat.dev.effects", { parts: parts.join(", ") }) : null;
}

function cut(text, max) {
  return text.length <= max ? text : text.slice(0, Math.max(0, max));
}

function createDevChat(deps) {
  const { levelsOf, settings: P, clock, isRunning, bump } = deps;
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const i18n = deps.i18n || null;
  const max = Number.isSafeInteger(P.maxReplyChars) ? P.maxReplyChars : 1000;
  const lastAt = new Map();

  function admitted() {
    try {
      const g = typeof deps.getGovernor === "function" ? deps.getGovernor() : null;
      return !g || typeof g.admits !== "function" || g.admits("MAINTENANCE") !== false;
    } catch (_err) {
      return true;
    }
  }

  function take(characterId, now) {
    if (!Number.isSafeInteger(characterId) || characterId <= 0) return 0;
    const at = lastAt.get(characterId);
    if (at !== undefined && now - at < P.commandCooldownMs) return P.commandCooldownMs - (now - at);
    if (lastAt.size >= LIMITER_PRUNE_SIZE) {
      for (const [id, t] of lastAt) if (now - t >= P.commandCooldownMs) lastAt.delete(id);
    }
    lastAt.set(characterId, now);
    return 0;
  }

  function nameOf(systemId) {
    try {
      const n = typeof deps.systemNameOf === "function" ? deps.systemNameOf(systemId) : null;
      return typeof n === "string" && /^[\x20-\x7e]+$/.test(n) ? n : String(systemId);
    } catch (_err) {
      return String(systemId);
    }
  }

  function reply(rec, text, tx) {
    const m = COMMAND_RE.exec(String(text === undefined ? "!dev" : text).trim());
    if (m && m[1] && m[1].trim() !== "") return tx.t(TEXT_KEY.usage);
    if (!isRunning()) {
      bump("command.unavailable");
      return tx.t(TEXT_KEY.unavailable);
    }
    if (!rec || !Number.isSafeInteger(rec.systemId) || rec.systemId <= 0) return tx.t(TEXT_KEY.noSystem);
    const wait = take(rec.characterId, clock.now());
    if (wait > 0) {
      bump("command.rateLimited");
      return tx.t("chat.dev.wait", { seconds: Math.ceil(wait / 1000) });
    }
    if (!admitted()) {
      bump("command.unavailable");
      return tx.t(TEXT_KEY.busy);
    }
    const levels = levelsOf(rec.systemId);
    if (!levels) {
      bump("command.unavailable");
      return tx.t(TEXT_KEY.warming);
    }
    bump("command.replies");
    const effects = formatEffectsLine(levels, P, tx);
    return `${formatDevLine(nameOf(rec.systemId), levels, tx)}${effects ? `\n${effects}` : ""}`;
  }

  function handle(rec, text, ctx) {
    const tx = textsFor(i18n, ctx);
    try {
      return cut(String(reply(rec, text, tx)).split("\n").slice(0, MAX_LINES).join("\n"), max);
    } catch (err) {
      log(`!dev failed - ${String((err && err.message) || err).slice(0, 120)}`);
      return tx.t(TEXT_KEY.unavailable);
    }
  }

  return Object.freeze({ handle, failReply: (ctx) => textsFor(i18n, ctx).t(TEXT_KEY.unavailable) });
}

function installDevCommand(adapter, chat) {
  if (!adapter || typeof adapter.installChatCommand !== "function") return { ok: false, reason: "NO_CHAT_SEAM" };
  let r;
  try {
    r = adapter.installChatCommand({ name: COMMAND_NAME, match: matchDevCommand, handle: chat.handle,
      failReply: chat.failReply });
  } catch (err) {
    return { ok: false, reason: "INSTALL_THREW", detail: String((err && err.message) || err) };
  }
  if (!r || !r.ok) return { ok: false, reason: String((r && r.reason) || "NO_RESULT") };
  return { ok: true, uninstall: () => {
    if (typeof adapter.uninstallChatCommand === "function") adapter.uninstallChatCommand(COMMAND_NAME);
  } };
}

module.exports = { COMMAND_NAME, COMMAND_RE, TEXT, matchDevCommand, formatDevLine, formatEffectsLine, createDevChat,
  installDevCommand };
