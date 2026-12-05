"use strict";

function line(usage, summaryKey, access = "all") {
  return Object.freeze({ usage, summaryKey, access });
}

function entry(fields) {
  return Object.freeze({ ...fields, aliases: Object.freeze(fields.aliases), lines: Object.freeze(fields.lines),
    details: fields.details ? Object.freeze(fields.details) : undefined });
}

const CATALOG = Object.freeze([
  entry({ mod: "livingNewEden", title: "LNE", aliases: ["lne", "livingneweden"], owner: "lne", registryName: "front",
    lines: [line("!front", "chat.mods.summary.front")] }),
  entry({ mod: "livingNewEden", title: "LNE", aliases: ["lne", "livingneweden"], owner: "lne", registryName: "jobs",
    lines: [line("!zlecenia (alias !jobs)", "chat.mods.summary.jobs")] }),
  entry({ mod: "livingNewEden", title: "LNE", aliases: ["lne", "livingneweden"], owner: "lne", registryName: "war",
    lines: [line("!kontrakty (alias !war)", "chat.mods.summary.war")] }),
  entry({ mod: "livingNewEden", title: "LNE", aliases: ["lne", "livingneweden"], owner: "lne", registryName: "board",
    lines: [line("!board", "chat.mods.summary.board")], details: ["!board (alias !tablica)",
      line("!board auto on|off", "chat.mods.summary.boardAuto")] }),
  entry({ mod: "livingNewEden", title: "LNE", aliases: ["lne", "livingneweden"], owner: "lne", registryName: "map",
    lines: [line("!map (alias !mapa)", "chat.mods.summary.map")] }),
  entry({ mod: "livingNewEden", title: "LNE", aliases: ["lne", "livingneweden"], owner: "lne", registryName: "settings",
    lines: [line("!settings", "chat.mods.summary.settings", "gm")],
    details: [
      line("!settings get <mod> <key>", "", "gm"),
      line("!settings set <mod> <key> <value>", "", "gm"),
      line("!settings reset <mod> <key>", "", "gm"),
      line("!settings find <mod> <text>", "", "gm"),
    ] }),
  entry({ mod: "livingNewEden", title: "LNE", aliases: ["lne", "livingneweden"], owner: "lne", registryName: "npcvoices",
    lines: [line("!npcvoices", "chat.mods.summary.npcvoices")] }),
  entry({ mod: "livingNewEden", title: "LNE", aliases: ["lne", "livingneweden"], owner: "lne", registryName: "ai",
    lines: [line("!ai", "chat.mods.summary.ai")],
    details: ["!ai help", "!ai <text>", "!ai auto [on|off|room on|off|voice on|off]", "!ai wing"] }),
  entry({ mod: "livingNewEden", title: "LNE", aliases: ["lne", "livingneweden"], owner: "lne", registryName: "news",
    lines: [line("!news [off|on]", "chat.mods.summary.news")] }),
  entry({ mod: "livingNewEden", title: "LNE", aliases: ["lne", "livingneweden"], owner: "lne", registryName: "dev",
    hideWhenOff: true, lines: [line("!dev", "chat.mods.summary.dev")] }),
  entry({ mod: "livingNewEden", title: "LNE", aliases: ["lne", "livingneweden"], owner: "lne", registryName: "invest",
    hideWhenOff: true, lines: [line("!invest <mil|ind|trade> <amount>", "chat.mods.summary.invest")],
    details: [line("!invest yes", "chat.mods.summary.investYes")] }),
  entry({ mod: "livingNewEden", title: "LNE", aliases: ["lne", "livingneweden"], owner: "lne", registryName: "trigbridge",
    hideWhenOff: true, lines: [line("!trigbridge status", "chat.mods.summary.trigbridge", "gm")] }),
  entry({ mod: "livingNewEden", title: "LNE", aliases: ["lne", "livingneweden"], owner: "lne", registryName: "relic",
    hideWhenOff: true, lines: [line("!relic", "chat.mods.summary.relic")] }),
  entry({ mod: "livingNewEden", title: "LNE", aliases: ["lne", "livingneweden"], owner: "lne", registryName: "season",
    hideWhenOff: true, lines: [line("!season", "chat.mods.summary.season")] }),
  entry({ mod: "livingNewEden", title: "LNE", aliases: ["lne", "livingneweden"], owner: "lne", registryName: "mods",
    lines: [line("!mods [mod]", "chat.mods.summary.mods")] }),
  entry({ mod: "shipWing", title: "Wing", aliases: ["wing", "shipwing"], owner: "external", dirRe: /^shipWing$/,
    lines: [line("!wing launch|return|status|...", "chat.mods.summary.wing")],
    details: [
      "!wing launch|return|hold|mine|attack [name]",
      "!wing drones auto|off [name]",
      "!wing formation [name]",
      "!wing status",
      "!wing ui [auto on|off]",
      "!wing store [name|off]",
      "!wing cargo [name|host]",
      "!wing move <from> to <to|host> [type]",
    ] }),
  entry({ mod: "EveJS-AdvancedUtilityDrones", title: "AUD", aliases: ["aud", "drones"], owner: "external",
    dirRe: /^EveJS-AdvancedUtilityDrones-/,
    lines: [
      line("!aud mi|sa|cp|cl|h", "chat.mods.summary.aud"),
      line("/aud ...", "chat.mods.summary.audSlash", "gm"),
    ],
    details: [
      "!aud mi [command]",
      "!aud sa [command]",
      "!aud cp <name|id>",
      "!aud cl",
      "!aud h",
    ] }),
]);

function resolveCatalog(state) {
  const registered = state && Array.isArray(state.registered) ? state.registered : [];
  const loadedDirs = state && Array.isArray(state.loadedDirs) ? state.loadedDirs : null;
  return CATALOG.map((e) => {
    if (e.owner === "lne") {
      const active = registered.includes(e.registryName);
      return { entry: e, active, shown: e.hideWhenOff === true ? active : true, unknown: false };
    }
    const unknown = loadedDirs === null;
    const shown = unknown || loadedDirs.some((dir) => e.dirRe.test(String(dir)));
    return { entry: e, active: shown, shown, unknown };
  });
}

function findMod(key) {
  const k = String(key ?? "").trim().toLowerCase();
  if (!k) return [];
  return CATALOG.filter((e) => e.aliases.includes(k));
}

function modKeys() {
  return [...new Set(CATALOG.map((e) => e.aliases[0]))];
}

module.exports = { CATALOG, resolveCatalog, findMod, modKeys };
