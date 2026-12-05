"use strict";

const { TIER, TIER_ORDER, MAIL_KEY_PREFIX, MAIL_TEMPLATES, CORP_NAME_FALLBACK, FAVOR_TIER, FAVOR_MAIL_KEY_PREFIX,
  FAVOR_NOTICE_KIND, FACTION_NAME_FALLBACK } = require("./schema");
const { MIN_TIERS } = require("./aggroRules");
const { BOUNTY_SEC_CLASSES } = require("../fame/bounty");

const MAIL_MAX_LINE = 400;
const SPACE = "space";
const HIGHSEC = "highsec";
const LNE_CORP = "lne_corp";
const NPC_CORP = "npc_corp";

const FLAG_KEYS = Object.freeze(["mailEnabled", "localEnabled", "bountyEnabled", "huntEnabled", "favorMailEnabled",
  "inviteEnabled", "newsEnabled"]);
const INT_KEYS = Object.freeze(["mailPeriodMs", "localMaxPerCharacter", "bountyEveryMs", "bountyLevel",
  "bountyMaxPlayersPerPass", "bountyChecksPerPass", "bountyMaxTracked", "viewTop"]);
const TIER_KEYS = Object.freeze(["localMinTier", "huntMinTier"]);
const FAME_KEYS = Object.freeze([["cooldownMs", "bountyCooldownMs", 1], ["delayMs", "bountyDelayMs", 0],
  ["windowMs", "bountyWindowMs", 1]]);

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const rankOf = (tier) => TIER_ORDER.indexOf(tier);
const wait = (reason) => ({ post: false, wait: reason });

function mailTierOf(from, to) {
  const r = rankOf(to);
  if (r < 0 || r <= rankOf(from) || r < rankOf(TIER.HOSTILE)) return null;
  return to;
}

function mailKeyOf(ownerId, characterId, tier, period) {
  return `${MAIL_KEY_PREFIX}${ownerId}:${characterId}:${tier}:${period}`;
}

function mailLineOf(tier, name) {
  const template = Object.prototype.hasOwnProperty.call(MAIL_TEMPLATES, tier) ? MAIL_TEMPLATES[tier] : null;
  if (template === null) return "";
  const corp = typeof name === "string" && name.trim() !== "" ? name.trim() : CORP_NAME_FALLBACK;
  return template.replace("{corp}", corp).slice(0, MAIL_MAX_LINE);
}

function favorTemplateOf(toTier, s) {
  if (toTier === FAVOR_TIER.TRUSTED) return s.favorMailEnabled === true ? "favorTrusted" : null;
  if (s.inviteEnabled === true) return "invite";
  return s.favorMailEnabled === true ? "favorHonored" : null;
}

function planFavorMail(input) {
  const i = input && typeof input === "object" ? input : {};
  const s = i.settings && typeof i.settings === "object" ? i.settings : {};
  if (!isId(i.ownerId) || !isId(i.characterId) || !Number.isSafeInteger(i.atMs) || i.atMs < 0
    || !Number.isSafeInteger(i.periodMs) || i.periodMs < 1) return { send: false, skip: "INVALID" };
  if (i.toTier !== FAVOR_TIER.TRUSTED && i.toTier !== FAVOR_TIER.HONORED) return { send: false, skip: "TIER" };
  const template = favorTemplateOf(i.toTier, s);
  if (template === null) return { send: false, skip: "DISABLED" };
  const faction = typeof i.factionName === "string" && i.factionName.trim() !== "" ? i.factionName.trim()
    : FACTION_NAME_FALLBACK;
  const period = Math.floor(i.atMs / i.periodMs);
  return { send: true, key: `${FAVOR_MAIL_KEY_PREFIX}${i.ownerId}:${i.characterId}:${i.toTier}:${period}`,
    kind: FAVOR_NOTICE_KIND, body: MAIL_TEMPLATES[template].replace("{faction}", faction).slice(0, MAIL_MAX_LINE) };
}

function grudgeContactsOf(grudges, layoutFactionOf, opts) {
  const max = opts && Number.isSafeInteger(opts.maxPerCharacter) && opts.maxPerCharacter > 0
    ? opts.maxPerCharacter : 0;
  const resolve = typeof layoutFactionOf === "function" ? layoutFactionOf : null;
  const out = [];
  const seen = new Set();
  for (const g of Array.isArray(grudges) ? grudges : []) {
    if (out.length >= max) break;
    if (!g || g.ownerKind !== LNE_CORP || !isId(g.ownerId) || seen.has(g.ownerId)) continue;
    let factionId = isId(g.factionId) ? g.factionId : null;
    if (factionId === null && resolve !== null) {
      const f = resolve(g.ownerId);
      factionId = isId(f) ? f : null;
      if (factionId === null) continue;
    }
    seen.add(g.ownerId);
    out.push({ contactId: g.ownerId, factionId });
  }
  return out;
}

function huntGrudgeOf(grudges, fleet) {
  if (!fleet || !Array.isArray(grudges)) return false;
  const corps = [fleet.corporationId, fleet.roleCorporationId].filter(isId);
  for (const g of grudges) {
    if (!g) continue;
    if (corps.includes(g.ownerId)) return true;
    if (g.ownerKind === NPC_CORP && isId(g.factionId) && g.factionId === fleet.factionId) return true;
  }
  return false;
}

function planGrudgeBounty(grudge, facts, p) {
  if (!grudge || !isId(grudge.factionId)) return wait("NO_FACTION");
  const located = facts ? facts.located : null;
  if (!located || !isId(located.systemId) || located.state !== SPACE) return wait("NOT_IN_SPACE");
  if (!BOUNTY_SEC_CLASSES.includes(facts.secClass)
    && !(p.highsecEnabled === true && facts.secClass === HIGHSEC)) return wait("SEC_CLASS");
  const period = Math.floor(facts.now / p.cooldownMs);
  if (facts.doneFor === period) return wait("DONE");
  return { post: true, period, level: p.level, systemId: located.systemId };
}

function offSettings() {
  const s = { viewTop: 0, fame: null };
  for (const k of FLAG_KEYS) s[k] = false;
  return Object.freeze(s);
}

function reactionSettingsOf(config) {
  const c = config && config.corpMemory;
  const r = c && typeof c === "object" ? c.reactions : null;
  if (!r || typeof r !== "object") return { ok: true, settings: offSettings() };
  const s = {};
  for (const k of FLAG_KEYS) {
    if (typeof r[k] !== "boolean") return { ok: false, detail: `reactions.${k} is not a boolean` };
    s[k] = r[k];
  }
  for (const k of INT_KEYS) {
    if (!Number.isSafeInteger(r[k]) || r[k] < 1) return { ok: false, detail: `reactions.${k} is not an integer >= 1` };
    s[k] = r[k];
  }
  for (const k of TIER_KEYS) {
    if (!MIN_TIERS.includes(r[k])) return { ok: false, detail: `reactions.${k} is not WARY, HOSTILE or VENDETTA` };
    s[k] = r[k];
  }
  s.fame = null;
  if (s.bountyEnabled) {
    const f = config.fame && typeof config.fame === "object" ? config.fame : {};
    const fame = { highsecEnabled: f.bountyHighsecEnabled === true };
    for (const [name, key, min] of FAME_KEYS) {
      if (!Number.isSafeInteger(f[key]) || f[key] < min) return { ok: false, detail: `fame.${key} is not an integer` };
      fame[name] = f[key];
    }
    s.fame = Object.freeze(fame);
  }
  return { ok: true, settings: Object.freeze(s) };
}

module.exports = { mailTierOf, mailKeyOf, mailLineOf, grudgeContactsOf, huntGrudgeOf, planGrudgeBounty,
  planFavorMail, reactionSettingsOf, MAIL_MAX_LINE };
