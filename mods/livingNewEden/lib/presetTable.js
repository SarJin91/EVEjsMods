"use strict";

const RECOMMENDED_KEYS = Object.freeze([
  "modules.materialization.enabled",
  "materialization.industryProfilesEnabled",
  "materialization.industryFactionIdentityEnabled",
  "fleetExposure.enabled",
  "fleetExposure.presence.enabled",
  "materialization.relationColorsEnabled",
  "playerHunt.pursuitEnabled",
  "playerHunt.approachEnabled",
  "garrisonPatrol.enabled",
  "modules.events.enabled",
  "modules.sites.enabled",
  "notices.enabled",
  "news.enabled",
  "frontChat.enabled",
  "trade.buyOrdersEnabled",
  "warContracts.enabled",
  "world.essCollapse.enabled",
  "invaderEconomy.deathlessEmpowered",
  "civilStructures.enabled",
  "civilStructures.pirate.enabled",
]);

const PRESETS = Object.freeze({
  recommended: Object.freeze(Object.fromEntries(RECOMMENDED_KEYS.map((key) => [key, true]))),
});

function note(why, needs, heavy) {
  const out = { why };
  if (needs) out.needs = Object.freeze(needs);
  if (heavy) out.heavy = heavy;
  return Object.freeze(out);
}

const PRESET_NOTES = Object.freeze({
  "modules.materialization.enabled": note(
    "Faction fleets in your system become real ships; live combat with them.", null,
    "Live ships in space, capped by `limits.maxLiveMaterializationsPerSystem` and "
      + "`limits.maxLiveMaterializationsGlobal`."),
  "materialization.industryProfilesEnabled": note(
    "Haulers and miners near a player go live with industrial ship profiles (needed by fleet exposure).",
    ["modules.materialization.enabled"]),
  "materialization.industryFactionIdentityEnabled": note(
    "Live miners and haulers fly for the corporation of their own faction instead of ORE.",
    ["materialization.industryProfilesEnabled"]),
  "fleetExposure.enabled": note(
    "Convoys and miners in your system as ships you can attack.",
    ["modules.materialization.enabled", "materialization.industryProfilesEnabled", "battle.liveLossImport.enabled"],
    "Live ships for convoys and miners."),
  "fleetExposure.presence.enabled": note(
    "Fleets at rest and in transit in your system are visible as ships.",
    ["modules.materialization.enabled", "battle.liveLossImport.enabled"],
    "Live ships for resting and passing fleets in systems with a player."),
  "materialization.relationColorsEnabled": note(
    "Mod ships show red, white or blue by your standing with their faction.",
    ["modules.materialization.enabled"]),
  "playerHunt.pursuitEnabled": note(
    "Hostile fleets chase a player in the system.", ["playerHunt.enabled"]),
  "playerHunt.approachEnabled": note(
    "The chasing fleet flies up to the player.", ["playerHunt.pursuitEnabled"]),
  "garrisonPatrol.enabled": note(
    "A garrison fleet patrols or camps a gate as live ships while a player is there.",
    ["modules.materialization.enabled", "battle.liveLossImport.enabled"],
    "Live garrison ships in systems with a player."),
  "modules.events.enabled": note("The Event Director creates events near players."),
  "modules.sites.enabled": note("Event sites and wreck fields to salvage appear in space."),
  "notices.enabled": note("EVE mail about war events (needed by the news)."),
  "news.enabled": note("Galactic news editions, without AI text.", ["notices.enabled"]),
  "frontChat.enabled": note("`!front` in Local: the war state of the system."),
  "trade.buyOrdersEnabled": note("NPC buy orders on the market."),
  "warContracts.enabled": note("Faction war contracts a player can see and take."),
  "world.essCollapse.enabled": note("Faster start after a long downtime (one ESS sync per system)."),
  "invaderEconomy.deathlessEmpowered": note(
    "The Deathless Circle raids and defends from its Zarzakh HQ once the invader economy is on.",
    ["invaderEconomy.enabled", "invaderEconomy.raidsEnabled", "invasions.homeBaseEnabled",
      "invasions.reviewFootholdsEnabled", "invasions.refitAtHomeEnabled"]),
  "civilStructures.enabled": note(
    "The empires keep civil Upwell structures in their own highsec and lowsec (mod data, upkeep included)."),
  "civilStructures.pirate.enabled": note(
    "The pirate factions keep civil structures in their stable nullsec home systems.", ["civilStructures.enabled"]),
});

const PERMANENT_WRITES = "writes identities, sovereignty or structures into the EveJS database for good";
const OPEN_TRIAL = "still on trial on the reference server";
const ECONOMY = "pays ISK to players and changes the player economy";

function extra(key, why, reason, needs, heavy) {
  const out = { key, why, reason };
  if (needs) out.needs = Object.freeze(needs);
  if (heavy) out.heavy = heavy;
  return Object.freeze(out);
}

const EXTRA_FEATURES = Object.freeze([
  extra("modules.virtualCorps.enabled",
    "Factions get EveJS characters and corporations (needed by highsec civilians and free corporations).",
    PERMANENT_WRITES),
  extra("modules.sovProjection.enabled", "Faction territory written as sovereignty into EveJS.", PERMANENT_WRITES),
  extra("modules.structures.enabled", "Faction Upwell structures in EveJS.", PERMANENT_WRITES),
  extra("population.enabled", "Individual NPC pilots as data: they travel, jump gates and dock.", OPEN_TRIAL, null,
    "`population.size` pilots (default {{population.size}}) handled in budgeted passes (`population.maxPassMs`)."),
  extra("population.activeLife.enabled",
    "Fewer pilots in stations: shorter station dwells and a smaller DOCK weight. Turn this on if most pilots sit "
      + "docked.", OPEN_TRIAL, ["population.enabled"]),
  extra("population.near.enabled", "Pilots near players get the NEAR and LIVE tiers.", OPEN_TRIAL,
    ["population.enabled", "modules.presence.enabled"]),
  extra("population.context.enabled",
    "Pilots use the world context: hostile routes, danger, open battles and events.", OPEN_TRIAL,
    ["population.enabled", "modules.world.enabled"]),
  extra("localPilots.enabled", "Pilots of the mod's fleets in the Local member list.", PERMANENT_WRITES,
    ["modules.virtualCorps.enabled"]),
  extra("ambientRats.enabled", "Groups of the controller faction at gates, stations and planets near a player.",
    OPEN_TRIAL),
  extra("highsecLife.enabled", "Highsec civilians.", PERMANENT_WRITES,
    ["localPilots.enabled", "modules.virtualCorps.enabled"]),
  extra("highsecLife.civilians.enabled", "Civilian identities, shown in Local.", PERMANENT_WRITES,
    ["highsecLife.enabled"]),
  extra("highsecLife.traffic.enabled", "Civilian ships travelling near a player.", PERMANENT_WRITES,
    ["highsecLife.civilians.enabled"], "Live ships near every player in space."),
  extra("frontJobs.enabled", "Daily front jobs (`!jobs`).", ECONOMY, ["occupation.enabled"]),
  extra("heavyEvents.enabled", "Heavy PvE events in lowsec and nullsec.", OPEN_TRIAL, ["modules.sites.enabled"]),
  extra("civilStructures.projection.enabled", "Civil structures of the empires and pirates as Upwell structures "
    + "in EveJS.", PERMANENT_WRITES, ["civilStructures.enabled"],
  "Up to `civilStructures.projection.maxProjected` (default {{civilStructures.projection.maxProjected}}) structures "
    + "in the vendor structure tick."),
  extra("freeCorps.structures.enabled", "Free corporations anchor Upwell structures in EveJS.", PERMANENT_WRITES,
    ["freeCorps.enabled", "modules.virtualCorps.enabled"]),
]);

module.exports = { PRESETS, PRESET_NOTES, EXTRA_FEATURES };
