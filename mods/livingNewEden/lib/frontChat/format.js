"use strict";

const { UNKNOWN } = require("../names/fallback");
const { textsOfLang } = require("../i18n/index");

const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
const PERCENT_PER_MILLE = 10;
const STABLE = "STABLE";
const ELLIPSIS = "...";
const EN = textsOfLang(null, "en");

const txOf = (opts) => (opts && opts.tx && typeof opts.tx.t === "function" ? opts.tx : EN);

function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.ceil((Number(ms) || 0) / MS_PER_SECOND));
  if (totalSeconds < SECONDS_PER_MINUTE) return `~${totalSeconds} s`;
  const totalMinutes = Math.round(totalSeconds / SECONDS_PER_MINUTE);
  if (totalMinutes < MINUTES_PER_HOUR) return `~${totalMinutes} min`;
  const totalHours = Math.floor(totalMinutes / MINUTES_PER_HOUR);
  if (totalHours < HOURS_PER_DAY) {
    const minutes = totalMinutes % MINUTES_PER_HOUR;
    return minutes > 0 ? `~${totalHours} h ${minutes} min` : `~${totalHours} h`;
  }
  const days = Math.floor(totalHours / HOURS_PER_DAY);
  const hours = totalHours % HOURS_PER_DAY;
  return hours > 0 ? `~${days} d ${hours} h` : `~${days} d`;
}

function formatRefusal(reason, opts = {}) {
  const tx = txOf(opts);
  switch (reason) {
    case "RATE_LIMITED":
      return tx.t("chat.front.rateLimited", { wait: formatDuration(opts.waitMs) });
    case "BUSY":
      return tx.t("chat.front.busy");
    case "NO_SYSTEM":
      return tx.t("chat.front.noSystem");
    case "UNAVAILABLE":
      return tx.t("chat.front.unavailable", { reason: opts.detail ? String(opts.detail) : "UNKNOWN" });
    default:
      return tx.t("chat.front.unavailable", { reason: String(reason) });
  }
}

function nameOf(names, factionId, tx) {
  if (!Number.isSafeInteger(factionId) || factionId <= 0) return tx.t("chat.front.nobody");
  const n = names instanceof Map ? names.get(factionId) : null;
  return n ? String(n) : UNKNOWN.faction;
}

const percentOf = (ratioPerMille) => Math.round((Number(ratioPerMille) || 0) / PERCENT_PER_MILLE);

function systemLines(card, fleets, names, tx) {
  if (!card || card.inWorld !== true || !card.system) return [tx.t("chat.front.noFrontHere")];
  const sys = card.system;
  const progress = card.progress || null;
  const attacker = progress ? progress.attacker : null;
  let head = tx.t("chat.front.systemHead", { state: sys.state, holder: nameOf(names, sys.controller, tx) });
  if (Number.isSafeInteger(attacker) && attacker > 0) {
    head += tx.t("chat.front.attacker", { attacker: nameOf(names, attacker, tx) });
  }
  const lines = [head];
  if (progress) {
    let line = tx.t("chat.front.progress", { percent: percentOf(progress.ratio), status: progress.status });
    if (progress.etaMs !== null && progress.etaMs !== undefined) {
      line += tx.t("chat.front.nextPhase", { eta: formatDuration(progress.etaMs) });
    }
    lines.push(line);
  }
  const notes = [];
  if (progress && (progress.etaMs === null || progress.etaMs === undefined)) {
    const blockers = Array.isArray(progress.blockers) ? progress.blockers : [];
    if (blockers.length > 0) notes.push(`${progress.status}: ${blockers[0]}`);
    else if (progress.fallback) {
      const fb = progress.fallback;
      const eta = fb.etaMs === null || fb.etaMs === undefined ? ""
        : tx.t("chat.front.inEta", { eta: formatDuration(fb.etaMs) });
      notes.push(tx.t("chat.front.fallsBack", { status: progress.status, to: fb.to, eta }));
    }
  }
  const inv = card.attackerInvasion;
  if (inv) {
    if (inv.state === "WITHDRAWING") notes.push(tx.t("chat.front.invasionWithdrawing"));
    else if (inv.withdrawMs !== null && inv.withdrawMs !== undefined) {
      notes.push(tx.t("chat.front.invasionWithdrawsIn", { eta: formatDuration(inv.withdrawMs) }));
    }
  }
  if (notes.length > 0) lines.push(notes.join(" | "));
  const present = presentLine(card, fleets, names, tx);
  if (present) lines.push(present);
  return lines;
}

function presentFleets(card, fleets, tx) {
  if (fleets && Array.isArray(fleets.factions)) {
    return { rows: fleets.factions, more: fleets.truncated === true ? tx.t("chat.front.more") : "" };
  }
  if (!card.fleets || !Array.isArray(card.fleets.groups)) return null;
  const byFaction = new Map();
  for (const g of card.fleets.groups) {
    const row = byFaction.get(g.factionId) || { factionId: g.factionId, fleets: 0, ships: 0 };
    row.fleets += g.fleets;
    row.ships += g.ships;
    byFaction.set(g.factionId, row);
  }
  const rows = [...byFaction.values()].sort((a, b) => b.ships - a.ships || a.factionId - b.factionId);
  const more = card.fleets.truncated === true
    ? tx.t("chat.front.moreTotal", { fleets: card.fleets.fleetsTotal, ships: card.fleets.shipsTotal }) : "";
  return { rows, more };
}

function presentLine(card, fleets, names, tx) {
  const parts = [];
  const present = presentFleets(card, fleets, tx);
  if (present) {
    const { rows, more } = present;
    parts.push(rows.length === 0 ? tx.t("chat.front.presentNone")
      : tx.t("chat.front.present", { rows: rows.map((r, i) => (i === 0
        ? tx.t("chat.front.presentFirst", { name: nameOf(names, r.factionId, tx), fleets: r.fleets, ships: r.ships })
        : `${nameOf(names, r.factionId, tx)} ${r.fleets}/${r.ships}`)).join(", "), more }));
  }
  if (Array.isArray(card.sieges)) parts.push(tx.t("chat.front.sieges", { count: card.sieges.length }));
  if (Array.isArray(card.battles)) {
    parts.push(tx.t("chat.front.openBattles", { count: card.battles.filter((b) => b.open).length }));
  }
  return parts.length > 0 ? parts.join(" | ") : null;
}

function regionLines(snapshot, names, tx) {
  const region = snapshot.region;
  if (!region) return [];
  const label = tx.t("chat.front.region", { region: snapshot.regionName || tx.t("chat.front.unknownRegion") });
  if (region.tooLarge) return [tx.t("chat.front.regionTooLarge", { label, systems: region.systems })];
  if (region.tracked === 0) return [tx.t("chat.front.regionNoTerritory", { label })];
  const contested = region.byState.filter(([state]) => state !== STABLE).reduce((sum, [, n]) => sum + n, 0);
  const holders = region.controllers.map((c) => `${nameOf(names, c.factionId, tx)} ${c.systems}`).join(", ");
  const lines = [tx.t("chat.front.regionSummary", { label, systems: region.systems, tracked: region.tracked,
    holders: holders ? ` - ${holders}` : "", contested })];
  for (const row of region.contested) {
    let line = ` - ${row.name} ${row.state}`;
    if (Number.isSafeInteger(row.attacker) && row.attacker > 0) line += ` ${nameOf(names, row.attacker, tx)}`;
    if (row.progress) {
      line += ` ${percentOf(row.progress.ratio)}%`;
      line += row.progress.etaMs === null || row.progress.etaMs === undefined ? ` ${row.progress.status}`
        : ` ${formatDuration(row.progress.etaMs)}`;
    }
    lines.push(line);
  }
  return lines;
}

function cut(lines, maxLines, maxReplyChars, lineBreak) {
  const kept = lines.slice(0, Math.max(1, maxLines));
  const out = [];
  let used = 0;
  for (const line of kept) {
    const sep = out.length > 0 ? lineBreak.length : 0;
    if (used + sep + line.length <= maxReplyChars) {
      out.push(line);
      used += sep + line.length;
      continue;
    }
    const room = maxReplyChars - used - sep - ELLIPSIS.length;
    if (room > 0) out.push(`${line.slice(0, room)}${ELLIPSIS}`);
    else if (out.length > 0) {
      const last = out[out.length - 1];
      out[out.length - 1] = `${last.slice(0, Math.max(0, last.length - ELLIPSIS.length))}${ELLIPSIS}`;
    }
    break;
  }
  return out;
}

function formatFrontReply(snapshot, opts) {
  const tx = txOf(opts);
  const names = snapshot.names instanceof Map ? snapshot.names : new Map();
  const lines = [tx.t("chat.front.head", { system: snapshot.systemName || UNKNOWN.system,
    region: snapshot.regionName || tx.t("chat.front.unknownRegion") })];
  lines.push(...systemLines(snapshot.card, snapshot.fleets || null, names, tx));
  lines.push(...regionLines(snapshot, names, tx));
  return cut(lines, opts.maxLines, opts.maxReplyChars, String(opts.lineBreak));
}

module.exports = { formatFrontReply, formatRefusal, formatDuration };
