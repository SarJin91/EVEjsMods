"use strict";

const R = require("./rules");
const S = require("./schema");
const { textsFor, textsOfLang } = require("../../i18n/index");

const COMMAND_NAME = "invest";
const COMMAND_RE = /^!\s*invest(?:\s+([\s\S]*))?$/i;
const REQUEST_RE = /^(mil|ind|trade)\s+(\S+)$/i;
const MAX_LINES = 3;
const CONFIRM_PRUNE_SIZE = 256;
const TEXT_KEY = Object.freeze({ usage: "chat.invest.usage", unsafe: "chat.invest.unsafe",
  unavailable: "chat.invest.unavailable", noSystem: "chat.invest.noSystem", noRequest: "chat.invest.noRequest",
  moved: "chat.invest.moved", secClass: "chat.invest.secClass" });
const EN = textsOfLang(null, "en");
const TEXT = Object.freeze(Object.fromEntries(Object.entries(TEXT_KEY).map(([k, key]) => [k, EN.t(key)])));

function matchInvestCommand(text) {
  return COMMAND_RE.test(String(text).trim());
}

function cut(text, max) {
  return text.length <= max ? text : text.slice(0, Math.max(0, max));
}

function createInvestChat(deps) {
  const { invest, settings: P, clock, ids, isRunning, bump } = deps;
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const i18n = deps.i18n || null;
  const max = Number.isSafeInteger(P.maxReplyChars) ? P.maxReplyChars : 1000;
  const confirms = new Map();

  function safe(fn, fallback) {
    try {
      return fn();
    } catch (_err) {
      return fallback;
    }
  }

  const nameOf = (systemId) => {
    const n = safe(() => (typeof deps.systemNameOf === "function" ? deps.systemNameOf(systemId) : null), null);
    return typeof n === "string" && /^[\x20-\x7e]+$/.test(n) ? n : String(systemId);
  };
  const controllerOf = (systemId, tx) => {
    const n = safe(() => (typeof deps.controllerNameOf === "function" ? deps.controllerNameOf(systemId) : null), null);
    return typeof n === "string" && /^[\x20-\x7e]+$/.test(n) ? n : tx.t("chat.invest.unknownController");
  };
  const secClassOf = (systemId) => safe(() => (typeof deps.secClassOf === "function" ? deps.secClassOf(systemId)
    : null), null);
  const levelsOf = (systemId) => {
    const lv = safe(() => (typeof deps.levelsOf === "function" ? deps.levelsOf(systemId) : null), null);
    return lv && typeof lv === "object" ? lv : null;
  };

  function prune(now) {
    if (confirms.size < CONFIRM_PRUNE_SIZE) return;
    for (const [id, c] of confirms) if (now > c.expiresAt) confirms.delete(id);
  }

  function ask(rec, kind, amountText, now, tx) {
    const asked = R.parseInvestAmount(amountText);
    if (asked === null) return tx.t(TEXT_KEY.usage);
    if (!P.secClasses.includes(secClassOf(rec.systemId))) return tx.t(TEXT_KEY.secClass);
    let amount = asked;
    let points = R.investPoints(amount, P);
    if (amount < P.investMinIsk || points < 1) {
      bump("invest.limit");
      return tx.t("chat.invest.atLeast", { isk: invest.iskText(Math.max(P.investMinIsk, P.investIskPerPoint)) });
    }
    if (amount > P.investMaxIskPerCommand) {
      bump("invest.limit");
      return tx.t("chat.invest.atMost", { isk: invest.iskText(P.investMaxIskPerCommand) });
    }
    let capped = false;
    const lv = levelsOf(rec.systemId);
    const atMax = () => tx.t("chat.invest.atMax", { kind: kind.toUpperCase(), system: nameOf(rec.systemId) });
    if (lv) {
      const have = lv[`${kind}Points`];
      const headroom = P.maxPoints - (Number.isSafeInteger(have) ? have : 0);
      if (headroom < 1) {
        bump("invest.atMax");
        return atMax();
      }
      if (points > headroom) {
        amount = headroom * P.investIskPerPoint;
        points = headroom;
        if (amount < P.investMinIsk) {
          bump("invest.atMax");
          return atMax();
        }
        capped = true;
        bump("invest.capped");
      }
    }
    prune(now);
    confirms.set(rec.characterId, Object.freeze({ systemId: rec.systemId, kind, amount, points,
      nonce: ids.next(S.INVEST_ID_PREFIX), expiresAt: now + P.investConfirmMs }));
    bump("invest.requested");
    return tx.t("chat.invest.ask", { isk: invest.iskText(amount), system: nameOf(rec.systemId),
      controller: controllerOf(rec.systemId, tx), kind: kind.toUpperCase(), points,
      capped: capped ? tx.t("chat.invest.capped") : "", seconds: Math.ceil(P.investConfirmMs / 1000) });
  }

  function confirm(rec, now, tx) {
    const c = confirms.get(rec.characterId);
    if (!c || now > c.expiresAt) {
      if (c) confirms.delete(rec.characterId);
      return tx.t(TEXT_KEY.noRequest);
    }
    if (c.systemId !== rec.systemId) return tx.t(TEXT_KEY.moved);
    const r = invest.request({ characterId: rec.characterId, systemId: c.systemId, kind: c.kind, amount: c.amount,
      nonce: c.nonce, now });
    if (!r.ok) return tx.t("chat.invest.refused", { reason: r.reason });
    invest.runSaga(r.investId, now).catch((err) => log(`invest saga rejected - ${String((err && err.message) || err)}`));
    return tx.t("chat.invest.processing", { isk: invest.iskText(c.amount), kind: c.kind.toUpperCase(),
      system: nameOf(c.systemId) });
  }

  function reply(rec, text, ctx, tx) {
    const m = COMMAND_RE.exec(String(text === undefined ? "!invest" : text).trim());
    const arg = m && m[1] ? m[1].trim() : "";
    if (arg === "" || /^help$/i.test(arg)) return tx.t(TEXT_KEY.usage);
    if (!ctx || ctx.transport !== "xmpp") {
      bump("invest.unsafeTransport");
      return tx.t(TEXT_KEY.unsafe);
    }
    if (!isRunning()) return tx.t(TEXT_KEY.unavailable);
    if (!rec || !Number.isSafeInteger(rec.systemId) || rec.systemId <= 0 || !Number.isSafeInteger(rec.characterId)
      || rec.characterId <= 0) {
      return tx.t(TEXT_KEY.noSystem);
    }
    const now = clock.now();
    if (/^yes$/i.test(arg)) return confirm(rec, now, tx);
    const q = REQUEST_RE.exec(arg);
    if (!q) return tx.t(TEXT_KEY.usage);
    return ask(rec, q[1].toLowerCase(), q[2], now, tx);
  }

  function handle(rec, text, ctx) {
    const tx = textsFor(i18n, ctx);
    try {
      return cut(String(reply(rec, text, ctx, tx)).split("\n").slice(0, MAX_LINES).join("\n"), max);
    } catch (err) {
      log(`!invest failed - ${String((err && err.message) || err).slice(0, 120)}`);
      return tx.t(TEXT_KEY.unavailable);
    }
  }

  return Object.freeze({ handle, failReply: (ctx) => textsFor(i18n, ctx).t(TEXT_KEY.unavailable),
    pendingCount: () => confirms.size });
}

function installInvestCommand(adapter, chat) {
  if (!adapter || typeof adapter.installChatCommand !== "function") return { ok: false, reason: "NO_CHAT_SEAM" };
  let r;
  try {
    r = adapter.installChatCommand({ name: COMMAND_NAME, match: matchInvestCommand, handle: chat.handle,
      failReply: chat.failReply });
  } catch (err) {
    return { ok: false, reason: "INSTALL_THREW", detail: String((err && err.message) || err) };
  }
  if (!r || !r.ok) return { ok: false, reason: String((r && r.reason) || "NO_RESULT") };
  return { ok: true, uninstall: () => {
    if (typeof adapter.uninstallChatCommand === "function") adapter.uninstallChatCommand(COMMAND_NAME);
  } };
}

module.exports = { COMMAND_NAME, COMMAND_RE, TEXT, matchInvestCommand, createInvestChat, installInvestCommand };
