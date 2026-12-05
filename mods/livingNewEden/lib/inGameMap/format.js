"use strict";

const { textsOfLang } = require("../i18n/index");

const COMMAND = "!map";
const DEFAULT_HOST = "127.0.0.1";
const MS_PER_SECOND = 1000;
const ENTITIES = Object.freeze({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" });
const EN = textsOfLang(null, "en");

const txOf = (opts) => (opts && opts.tx && typeof opts.tx.t === "function" ? opts.tx : EN);

function escapeChatText(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => ENTITIES[c]);
}

function resolveObserverUrl(settings, observer) {
  if (!observer || observer.enabled !== true) return { ok: false, reason: "OBSERVER_OFF" };
  const configured = String((settings && settings.observerUrl) || "");
  const base = configured || `http://${DEFAULT_HOST}:${observer.port}/`;
  return { ok: true, url: base.endsWith("/") ? base : `${base}/` };
}

function formatMapReply(input) {
  const i = input || {};
  const tx = txOf(i);
  const id = Number.isSafeInteger(i.systemId) && i.systemId > 0 ? i.systemId : null;
  const href = `${String(i.url || "")}#map${id === null ? "" : `/${id}`}`;
  const name = id !== null && i.systemName ? ` - ${escapeChatText(i.systemName)}` : "";
  const lineBreak = String(i.lineBreak ?? "\n");
  return tx.t("chat.map.reply", { href, name, lineBreak });
}

function formatMapRefusal(reason, opts = {}) {
  const tx = txOf(opts);
  switch (reason) {
    case "RATE_LIMITED":
      return tx.t("chat.map.rateLimited", { seconds: Math.max(1, Math.ceil((Number(opts.waitMs) || 0) / MS_PER_SECOND)),
        command: COMMAND });
    case "OBSERVER_OFF":
      return tx.t("chat.map.observerOff");
    default:
      return tx.t("chat.map.unavailable", { reason: String(opts.detail || reason) });
  }
}

function formatProbeReply(spec, opts = {}) {
  const s = spec || {};
  return txOf(opts).t("chat.map.probeSent", { mode: String(s.mode || "nodes"),
    n: Number.isSafeInteger(s.n) ? s.n : 0 });
}

function formatProbeRefusal(reason, opts = {}) {
  const tx = txOf(opts);
  const r = String(reason || "UNAVAILABLE").replace(/[^A-Z0-9_:]/gi, "_").slice(0, 60);
  return tx.t("chat.map.probeUnavailable", { reason: r,
    hint: r === "NOT_DELIVERED" ? tx.t("chat.map.probeRelog") : "" });
}

const WINDOW_OPENED_REPLY = EN.t("chat.map.windowOpened");

module.exports = { COMMAND, WINDOW_OPENED_REPLY, escapeChatText, resolveObserverUrl, formatMapReply, formatMapRefusal,
  formatProbeReply, formatProbeRefusal };
