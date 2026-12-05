"use strict";

const { STRUCTURE_TYPE_IDS } = require("../stations/data/structureTypes");
const { UNKNOWN } = require("../names/fallback");
const { textsOfLang } = require("../i18n/index");

const EN = textsOfLang(null, "en");
const TITLE_PREFIX = "LNE: ";
const ELLIPSIS = "...";
const FOOTER = EN.t("notice.mail.footer");
const DEFAULTS = Object.freeze({ lineBreak: "<br>", maxBodyChars: 8000, maxTitleChars: 150 });

function txOf(opts) {
  return opts && opts.tx && typeof opts.tx.t === "function" ? opts.tx : EN;
}

function escapeHtml(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function oneLine(text) {
  return String(text).replace(/\s+/g, " ").trim();
}

function cut(text, max) {
  if (text.length <= max) return text;
  if (max <= ELLIPSIS.length) return text.slice(0, Math.max(0, max));
  return `${text.slice(0, max - ELLIPSIS.length)}${ELLIPSIS}`;
}

function titleOf(lines, maxTitleChars, tx) {
  if (lines.length === 1) {
    const one = oneLine(lines[0]);
    return cut(one ? tx.t("notice.mail.titleOne", { line: one }) : tx.t("notice.mail.titleEmpty"), maxTitleChars);
  }
  return cut(tx.tn("notice.mail.titleMany", lines.length), maxTitleChars);
}

function formatMail(lines, opts) {
  const o = { ...DEFAULTS, ...(opts || {}) };
  const tx = txOf(opts);
  const list = (Array.isArray(lines) ? lines : []).map((l) => oneLine(l)).filter((l) => l.length > 0);
  const title = titleOf(list.length > 0 ? list : [""], o.maxTitleChars, tx);
  const br = String(o.lineBreak);
  const tail = `${br}${br}${tx.t("notice.mail.footer")}`;
  const body = list.map(escapeHtml);
  let kept = body.length;
  const build = (n) => {
    const head = body.slice(0, n).join(br);
    const more = n < body.length ? `${n > 0 ? br : ""}${tx.t("notice.mail.more", { count: body.length - n })}` : "";
    return `${head}${more}${tail}`;
  };
  let text = build(kept);
  while (text.length > o.maxBodyChars && kept > 0) {
    kept -= 1;
    text = build(kept);
  }
  return { title, body: cut(text, o.maxBodyChars) };
}

const MAX_NOTICE_LINE = 400;
const END_REASON_NATIVE = "NATIVE_DESTROYED";

function factionOf(names, id) {
  if (id === null || id === undefined) return null;
  const name = names && typeof names.get === "function" ? names.get(id) : undefined;
  return name ? oneLine(name) : UNKNOWN.faction;
}

function possessive(name, tx) {
  return tx.t(/s$/i.test(name) ? "notice.possessiveS" : "notice.possessive", { name });
}

function clockOf(at) {
  const d = new Date(Number.isFinite(at) ? at : 0);
  return Number.isNaN(d.getTime()) ? "--:--" : d.toISOString().slice(11, 16);
}

const SIEGE_END_KEY = Object.freeze({
  REPELLED: "notice.siegeEnd.repelled",
  DESTROYED: "notice.siegeEnd.destroyed",
  CAPTURED: "notice.siegeEnd.captured",
  SACKED: "notice.siegeEnd.sacked",
  ABORTED: "notice.siegeEnd.aborted",
});

const STRUCTURE_NAMES = new Map(Object.entries(STRUCTURE_TYPE_IDS)
  .map(([name, typeId]) => [typeId, `${name.charAt(0).toUpperCase()}${name.slice(1)}`]));
const STRUCTURE_SIEGE_END_KEY = Object.freeze({
  DESTROYED: "notice.structureEnd.destroyed",
  REPELLED: "notice.structureEnd.repelled",
  HALTED: "notice.structureEnd.halted",
  ABORTED: "notice.structureEnd.aborted",
});
const STRUCTURE_SIEGE_REASON_KEY = Object.freeze({
  DESTROYED: null,
  REPAIRED: "notice.structureReason.repaired",
  ATTACKER_GONE: "notice.structureReason.attackerGone",
  INSUFFICIENT_FORCE: "notice.structureReason.insufficientForce",
  CONTESTED_TIMEOUT: "notice.structureReason.contestedTimeout",
  OWNER_OFFLINE: "notice.structureReason.ownerOffline",
  OWNER_UNKNOWN: "notice.structureReason.ownerUnknown",
  FINAL_DISABLED: "notice.structureReason.finalDisabled",
  NO_ASSET_SAFETY: "notice.structureReason.noAssetSafety",
  STRUCTURE_GONE: "notice.structureReason.structureGone",
  OWNER_CHANGED: "notice.structureReason.ownerChanged",
  STATE_CHANGED: "notice.structureReason.stateChanged",
  VENDOR_STUCK: "notice.structureReason.vendorStuck",
  VENDOR_REFUSED: "notice.structureReason.vendorRefused",
  HIT_NO_EFFECT: "notice.structureReason.hitNoEffect",
  STEP_LOST: "notice.structureReason.stepLost",
});

function own(table, key) {
  return Object.prototype.hasOwnProperty.call(table, key);
}

function structureOf(typeId, tx) {
  const name = STRUCTURE_NAMES.get(typeId);
  if (name) return name;
  return tx.t("notice.structure");
}

function structureSiegeEnd(event, a, tx) {
  const head = own(STRUCTURE_SIEGE_END_KEY, event.outcome)
    ? tx.t(STRUCTURE_SIEGE_END_KEY[event.outcome], { a: a || tx.t("notice.theAttackers") }) : String(event.outcome);
  const code = typeof event.endReason === "string" ? event.endReason : null;
  let why = code;
  if (code !== null && own(STRUCTURE_SIEGE_REASON_KEY, code)) {
    why = STRUCTURE_SIEGE_REASON_KEY[code] === null ? null : tx.t(STRUCTURE_SIEGE_REASON_KEY[code]);
  }
  return why ? `${head} (${why}).` : `${head}.`;
}

function allianceOf(event) {
  if (typeof event.allianceName === "string" && event.allianceName !== "") return oneLine(event.allianceName);
  return UNKNOWN.alliance;
}

const MS_PER_HOUR = 3600000;

const HEAVY_EVENT_KEY = Object.freeze({ redoubt: "notice.heavy.redoubt", foundry: "notice.heavy.foundry",
  defense: "notice.heavy.defense" });
const HEAVY_TIER_LABEL = Object.freeze(["I", "II", "III"]);

const MS_PER_MINUTE = 60000;
const MAX_LOSS_ITEMS_IN_LINE = 6;
const HARVEST_TARGET_NAME = Object.freeze({ metenox: "Metenox Moon Drill", skyhook: "Orbital Skyhook" });
const HARVEST_RAID_END_KEY = Object.freeze({
  REPELLED: "notice.harvestEnd.repelled",
  EXPIRED: "notice.harvestEnd.expired",
});
const HARVEST_RAID_REASON_KEY = Object.freeze({
  TARGET_GONE: "notice.harvestReason.targetGone",
  TARGET_DESTROYED: "notice.harvestReason.targetDestroyed",
  OWNER_CHANGED: "notice.harvestReason.ownerChanged",
  SIEGE_OPEN: "notice.harvestReason.siegeOpen",
  STEP_LOST: "notice.harvestReason.stepLost",
  NOTHING_TAKEN: "notice.harvestReason.nothingTaken",
  WALL_DEADLINE: null,
  NO_HOLD: null,
  TAKEN: null,
});

function harvestTargetOf(event, tx) {
  return own(HARVEST_TARGET_NAME, event.targetKind) ? HARVEST_TARGET_NAME[event.targetKind] : tx.t("notice.structure");
}

function harvestReasonOf(event, tx) {
  const code = typeof event.endReason === "string" ? event.endReason : null;
  if (code === null) return null;
  if (!own(HARVEST_RAID_REASON_KEY, code)) return code;
  return HARVEST_RAID_REASON_KEY[code] === null ? null : tx.t(HARVEST_RAID_REASON_KEY[code]);
}

function lossText(loss, tx) {
  const list = (Array.isArray(loss) ? loss : []).slice()
    .sort((x, y) => y.units - x.units || x.typeId - y.typeId);
  const shown = list.slice(0, MAX_LOSS_ITEMS_IN_LINE).map((l) => `${typeof l.name === "string" && l.name !== ""
    ? oneLine(l.name) : tx.t("notice.moonMaterial")} x ${l.units}`);
  const rest = list.length - shown.length;
  return rest > 0 ? tx.t("notice.lossMore", { shown: shown.join(", "), rest }) : shown.join(", ");
}

function harvestRaidWarned(event, a, place, tx) {
  const minutes = Number.isSafeInteger(event.leadMs) && event.leadMs >= 0
    ? Math.round(event.leadMs / MS_PER_MINUTE) : null;
  const when = minutes === null ? tx.t("notice.harvestWhenSoon") : tx.t("notice.harvestWhenMinutes", { minutes });
  return tx.t("notice.harvestWarned", { a: a || tx.t("notice.hostile"), target: harvestTargetOf(event, tx), place,
    when });
}

function harvestRaidEnded(event, a, place, tx) {
  const why = harvestReasonOf(event, tx);
  const whyText = why ? tx.t("notice.why", { why }) : "";
  let end;
  if (own(HARVEST_RAID_END_KEY, event.outcome)) {
    end = tx.t(HARVEST_RAID_END_KEY[event.outcome], { a: a || tx.t("notice.hostile") });
  } else if (event.outcome === "ABORTED") {
    end = tx.t("notice.harvestAborted", { why: whyText });
  } else if (event.outcome === "SETTLED") {
    const loss = Array.isArray(event.loss) ? event.loss : [];
    end = loss.length > 0 ? tx.t("notice.harvestTook", { a: a || tx.t("notice.theRaiders"), loss: lossText(loss, tx) })
      : tx.t("notice.harvestNothing", { why: whyText });
  } else {
    end = `${String(event.outcome)}.`;
  }
  return tx.t("notice.harvestEnded", { place, target: harvestTargetOf(event, tx), end });
}

function reinforceSentence(event, tx) {
  const hours = Number.isSafeInteger(event.reinforceMs) ? Math.round((event.reinforceMs / MS_PER_HOUR) * 10) / 10
    : null;
  const until = Number.isSafeInteger(event.reinforcedUntil) ? new Date(event.reinforcedUntil) : null;
  const end = until && !Number.isNaN(until.getTime())
    ? `${until.toISOString().slice(0, 10)} ${until.toISOString().slice(11, 16)} UTC` : tx.t("notice.unknown");
  return tx.t("notice.reinforce", { hours: hours === null ? "?" : hours, end });
}

const GANK_VICTIM_KEY = Object.freeze({
  VICTIM_KILLED: "notice.gank.killed",
  VICTIM_SURVIVED: "notice.gank.survived",
  VICTIM_ESCAPED: "notice.gank.escaped",
});

function noticeText(event, o, place, tx) {
  const a = factionOf(o.names, event.attacker);
  const d = factionOf(o.names, event.defender);
  const forces = a || tx.t("notice.unknownForces");
  const holder = d || tx.t("notice.theHolder");
  switch (event.kind) {
    case "ATTACK_STARTED":
      return d ? tx.t("notice.attackStarted", { a: forces, d, place })
        : tx.t("notice.attackStartedNoDefender", { a: forces, place });
    case "SYSTEM_CAPTURED":
      return tx.t("notice.captured", { place, a: forces, was: d ? tx.t("notice.capturedWas", { d }) : "" });
    case "SYSTEM_RELEASED":
      return tx.t("notice.released", { d: holder, place, helped: o.personal ? tx.t("notice.releasedHelped") : "" });
    case "ATTACK_REPELLED":
      return a ? tx.t("notice.repelled", { d: holder, place, a }) : tx.t("notice.repelledNoAttacker", { d: holder, place });
    case "SIEGE_STARTED":
      return d === UNKNOWN.faction ? tx.t("notice.siegeStartedUnknown", { a: forces, d, place })
        : tx.t("notice.siegeStarted", { a: forces, d: d || tx.t("notice.local"), place });
    case "SIEGE_ENDED": {
      let end;
      if (event.endReason === END_REASON_NATIVE) end = tx.t("notice.siegeEnd.native");
      else if (own(SIEGE_END_KEY, event.outcome)) {
        end = tx.t(SIEGE_END_KEY[event.outcome], { a: a || tx.t("notice.theAttackers"), d: d || tx.t("notice.theOwner") });
      } else end = `${String(event.outcome)}.`;
      return tx.t("notice.siegeEnded", { place, end });
    }
    case "PLAYER_IMPACT":
      return d ? tx.t("notice.playerImpact", { holder: possessive(d, tx), place })
        : tx.t("notice.playerImpactNoHolder", { place });
    case "STRUCTURE_SIEGE_STARTED":
      return tx.t("notice.structureSiegeStarted", { a: forces, structure: structureOf(event.structureTypeId, tx), place });
    case "STRUCTURE_SIEGE_ENDED":
      return tx.t("notice.structureSiegeEnded", { place, structure: structureOf(event.structureTypeId, tx),
        end: structureSiegeEnd(event, a, tx) });
    case "PLAYER_SOV_SIEGE":
      return tx.t("notice.sovSiege", { a: forces, alliance: allianceOf(event), place });
    case "PLAYER_SOV_REINFORCED":
      return tx.t("notice.sovReinforced", { a: forces, alliance: allianceOf(event), place,
        reinforce: reinforceSentence(event, tx) });
    case "PLAYER_SOV_LOST":
      return tx.t("notice.sovLost", { a: forces, place, alliance: allianceOf(event) });
    case "HEAVY_EVENT_STARTED": {
      const label = tx.t(HEAVY_EVENT_KEY[event.eventType] || "notice.heavy.generic");
      const tier = HEAVY_TIER_LABEL[event.tier - 1] || "?";
      const hostile = a || tx.t("notice.hostileForces");
      if (event.eventType !== "defense") return tx.t("notice.heavySetUp", { label, tier, a: hostile, place });
      if (d === UNKNOWN.faction) return tx.t("notice.heavyDefenseUnknown", { label, tier, a: hostile, d, place });
      return d ? tx.t("notice.heavyDefense", { label, tier, a: hostile, d, place })
        : tx.t("notice.heavyDefenseNoDefender", { label, tier, a: hostile, place });
    }
    case "HUNT_WARNING":
      return a === UNKNOWN.faction ? tx.t("notice.huntWarningUnknown", { a, place })
        : tx.t("notice.huntWarning", { a: a || tx.t("notice.hostile"), place });
    case "HARVEST_RAID_WARNED":
      return harvestRaidWarned(event, a, place, tx);
    case "HARVEST_RAID_ENDED":
      return harvestRaidEnded(event, a, place, tx);
    case "NATIVE_INCURSION_STARTED":
      return tx.t("notice.nativeStarted", { place });
    case "NATIVE_INCURSION_ENDED":
      return tx.t(event.outcome === "defeated" ? "notice.nativeDefeated" : "notice.nativeEnded", { place });
    case "GANK_VICTIM":
      return tx.t(own(GANK_VICTIM_KEY, event.outcome) ? GANK_VICTIM_KEY[event.outcome] : "notice.gank.generic",
        { place });
    default:
      return tx.t("notice.event", { place });
  }
}

function formatNoticeLine(event, opts) {
  const o = opts || {};
  const tx = txOf(o);
  const sys = o.systemName ? oneLine(o.systemName) : UNKNOWN.system;
  const place = o.regionName ? `${sys} (${oneLine(o.regionName)})` : sys;
  return cut(oneLine(`[${clockOf(event.at)} UTC] ${noticeText(event, o, place, tx)}`), MAX_NOTICE_LINE);
}

module.exports = { formatMail, formatNoticeLine, FOOTER, TITLE_PREFIX, MAX_LOSS_ITEMS_IN_LINE };
