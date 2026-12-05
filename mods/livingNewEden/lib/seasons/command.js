"use strict";

const { STATE, TIER } = require("./schema");
const { kindLabelOf, asciiCut, daysUntil, isRunningSeason, namerOf } = require("./hint");
const { textsFor } = require("../i18n/index");

const COMMAND_NAME = "season";
const COMMAND_RE = /^!\s*(?:season|sezon)(?:\s+[\s\S]*)?$/i;
const MAX_TITLES = 3;
const TIER_KEY = Object.freeze({ [TIER.CHAMPION]: "chat.season.tier.champion", [TIER.HERO]: "chat.season.tier.hero",
  [TIER.VETERAN]: "chat.season.tier.veteran", [TIER.PARTICIPANT]: "chat.season.tier.participant" });

function matchSeasonCommand(text) {
  return COMMAND_RE.test(String(text).trim());
}

function cutFor(tx, text, max) {
  if (tx.lang === "en") return asciiCut(text, max);
  const s = String(text);
  return s.length <= max ? s : s.slice(0, Math.max(0, max));
}

function createSeasonChat(deps) {
  const { seasons, clock, isRunning, bump } = deps;
  const P = deps.settings || {};
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const i18n = deps.i18n || null;
  const max = Number.isSafeInteger(P.maxReplyChars) ? P.maxReplyChars : 1000;
  const br = typeof P.lineBreak === "string" ? (P.lineBreak === "\\n" ? "\n" : P.lineBreak) : "<br>";
  const n = namerOf(deps.names || null);

  function reply(rec, tx) {
    const cur = seasons.current();
    if (!cur || cur.ok !== true) return null;
    const s = cur.season;
    const now = clock.now();
    if (s && s.state === STATE.PLANNED) return tx.t("chat.season.planned", { days: daysUntil(s.startsAt, now) });
    if (!isRunningSeason(s)) return tx.t("chat.season.none");
    const head = tx.t("chat.season.head", { seasonNo: s.seasonNo, faction: n.faction(s.factionId),
      kind: kindLabelOf(s.crisisKind), stage: s.stage + 1, stageCount: s.stageCount,
      days: daysUntil(s.endsAt, now), defense: s.meterDefense, crisis: s.meterCrisis });
    if (!rec || !Number.isSafeInteger(rec.characterId) || rec.characterId <= 0) return head;
    const score = seasons.scoreOf(rec.characterId);
    if (!score || score.ok !== true) return null;
    const titles = (Array.isArray(score.titles) ? score.titles : []).slice(0, MAX_TITLES)
      .map((x) => `S${x.seasonNo} ${TIER_KEY[x.tier] ? tx.t(TIER_KEY[x.tier]) : x.tier}`);
    const you = score.points > 0
      ? tx.t("chat.season.youRanked", { points: score.points,
        rank: score.rank === null ? tx.t("chat.season.unranked") : score.rank })
      : tx.t("chat.season.youZero");
    const tail = titles.length > 0 ? tx.t("chat.season.titles", { titles: titles.join(", ") }) : "";
    return `${head}${br}${you}${tail}`;
  }

  function handle(rec, _text, ctx) {
    const tx = textsFor(i18n, ctx);
    try {
      if (!isRunning()) return tx.t("chat.season.failed");
      const r = reply(rec, tx);
      if (r === null) {
        bump("commandErrors");
        return tx.t("chat.season.failed");
      }
      bump("commandReplies");
      return cutFor(tx, r, max);
    } catch (err) {
      bump("commandErrors");
      log(`!season failed - ${String((err && err.message) || err).slice(0, 120)}`);
      return tx.t("chat.season.failed");
    }
  }

  return Object.freeze({ handle, failReply: (ctx) => textsFor(i18n, ctx).t("chat.season.failed") });
}

function installSeasonCommand(adapter, chat) {
  if (!adapter || typeof adapter.installChatCommand !== "function") return { ok: false, reason: "NO_CHAT_SEAM" };
  let r;
  try {
    r = adapter.installChatCommand({ name: COMMAND_NAME, match: matchSeasonCommand, handle: chat.handle,
      failReply: chat.failReply });
  } catch (err) {
    return { ok: false, reason: "INSTALL_THREW", detail: String((err && err.message) || err) };
  }
  if (!r || !r.ok) return { ok: false, reason: String((r && r.reason) || "NO_RESULT") };
  return { ok: true, uninstall: () => {
    if (typeof adapter.uninstallChatCommand === "function") adapter.uninstallChatCommand(COMMAND_NAME);
  } };
}

module.exports = { COMMAND_NAME, COMMAND_RE, matchSeasonCommand, createSeasonChat, installSeasonCommand };
