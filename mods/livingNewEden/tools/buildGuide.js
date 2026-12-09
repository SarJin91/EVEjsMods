#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { PRESETS, PRESET_NOTES, EXTRA_FEATURES } = require("../lib/presetTable");

const MOD_DIR = path.resolve(__dirname, "..");
const OUT_FILE = path.join(MOD_DIR, "docs", "guide.html");
const MANIFEST_FILE = path.join(MOD_DIR, "evejs-launcher.mod.json");
const ENV_EXAMPLE_FILE = path.join(MOD_DIR, ".env.example");
const NO_INSTALL_ENV = "EVEJS_LNE_NO_INSTALL";
const ENV_NAME_RE = /\bEVEJS_LNE_[A-Z0-9_]+/g;
const MIN_QUERY = 2;
const SEARCH_DEBOUNCE_MS = 180;

const REF = "[DW]\\d{2,}(?:-[DW]?\\d+)?";
const SANITIZE_RULES = [
  [new RegExp(String.fromCharCode(0x2192), "g"), "->"],
  [/\bhypothesis(?:,\s*calibrated)?\s*(?:\(\s*[\d.]+\s*->\s*[\d.]+\s*\))?\s*[:;,]\s*/gi, ""],
  [/\bno X-Eve counterpart,?\s*/g, ""],
  [/\(?\bX-Eve(?: source default| installed profile| source)?\s+[\w.=_()]+(?:\s*=\s*[\w.]+)?(?:\s+(?:maxJobs|min)\b[^;,)]*)?\)?[;,]?\s*/g, ""],
  [/\s*(?:as in )?\bSub\d+\b:?\s*/g, " "],
  [/\s+as in\.(?=\s|$)/g, "."],
  [/\(pattern of [\w-]+\)|\(Redshift pattern\)|\(test [A-Z]+\d+\)|;?\s*in PARAM_KEYS\b|\(pattern(?: [\w.]+)?\)/g, ""],
  [/\boff = (?:the )?(?:[\w-]+ ){0,4}bit for bit\b/gi, "off = unchanged behaviour"],
  [/\(the rows of bit for bit\)|,?\s*bit for bit\b/gi, ""],
  [/\b(?:the )?behaviou?r before\b/gi, "unchanged behaviour"],
  [/\bas before\b/g, "unchanged"],
  [/\bBUG [\w-]+(?:\s+D-prop-\d+)?:\s*/g, ""],
  [/\bD-prop-\d+:?\s*/g, ""],
  [/\bKO\d+\b\s*/g, ""],
  [/\(\s*brief[^)]*\)\s*:?\s*/gi, ""],
  [/\bbrief\b\s*/gi, ""],
  [new RegExp(`\\s*\\b(?:from|by|since|of|see|after|before|in|as in|as of)\\s+${REF}(?:\\s*(?:,|and|-)\\s*${REF})*\\b`, "g"), ""],
  [new RegExp(`\\s*\\(${REF}(?:\\s*,\\s*${REF})*\\)`, "g"), ""],
  [new RegExp(`\\s*[,;]\\s*${REF}(?:\\s*,\\s*${REF})*(?=\\s*[,;)]|\\s*$)`, "g"), ""],
  [new RegExp(`\\b${REF}\\b:?\\s*`, "g"), ""],
  [/\b(?:BUG|FEATURE|TASK|RESEARCH|EPIC|DOCS|PERF|HOTFIX)-[A-Za-z0-9-]+\b:?\s*/g, ""],
  [/\s*\(?\b[\w./-]+\.(?:js|md):\d+\)?/g, ""],
  [/(?:[;,]\s*|\s+)(?:raised|lowered)\s+\d[\d.]*(?:\s*->\s*\d[\d.]*)+/gi, ""],
  [/:\s*\d[\d.]*\s*(?:h|ms|s|%)?(?:\s*->\s*\d[\d.]*\s*(?:h|ms|s|%)?)+(?=[\s,;)]|$)/g, ""],
  [/\s+\d[\d.]*\s*(?:h|ms|s)?(?:\s*->\s*\d[\d.]*\s*(?:h|ms|s)?)+(?=[\s,;)]|$)/g, ""],
  [/\(max\)/g, ""],
  [/\(\s*[,;]?\s*\)/g, ""],
  [/\(\s*[,;]\s*/g, "("],
  [/\s*[,;]\s*\)/g, ")"],
  [/\s{2,}/g, " "],
  [/\s+([,;:.)])/g, "$1"],
  [/^[\s,;:.]+/, ""],
  [/[\s,;:]+$/, ""],
];

function sanitize(text) {
  let s = String(text === undefined || text === null ? "" : text);
  for (const [re, to] of SANITIZE_RULES) s = s.replace(re, to);
  s = s.trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

const ENV_TEXT_RULES = [
  [/([A-Za-z0-9)"])\s+(?:Internal:\s*)?Not in the launcher\./g, "$1."],
  [/\bDefault:\s*(?:[^.()]|\([^)]*\)|\.(?!\s|$))*\.?/g, ""],
  [/\bRanges?:?\s+\S+(?:\s*\/\s*\S+)*(?:\s*\([^)]*\))?\.?(?=\s|$)/g, ""],
  [/\btrue\/false\.?\s*/g, ""],
  [/\b(?:All |Every )?(?:keys? )?[Ii]nternal(?: keys?)?:?\s*(?:not in the launcher)?[.;,]?\s*/g, ""],
  [/\bNot in the launcher\.?\s*/gi, ""],
  [/,?\s*(?:integers |values |numbers )?outside the range (?:are )?clamped\.?/gi, ""],
  [/\(outside: clamped\)|\bOut of range = clamped\.?/g, ""],
  [/\b(?:Compose|Gate profile): \S+\.?/g, ""],
  [/\bValues = config\.js SCHEMA\.?/g, ""],
  [/,?\s*migration \d+/g, ""],
];

function parseEnvExample(text, schema) {
  const keys = new Set(schema.map((row) => row.key));
  const out = new Map();
  let entry = null;
  let afterEnv = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trimEnd();
    const env = /^# (EVEJS_LNE_[A-Z0-9_]+)=/.exec(line);
    if (env) {
      if (entry && !out.has(env[1])) out.set(env[1], entry.join(" "));
      afterEnv = true;
      continue;
    }
    if (afterEnv) { entry = null; afterEnv = false; }
    if (!line.startsWith("#")) { entry = null; continue; }
    const body = line.replace(/^#\s?/, "");
    const head = /^([A-Za-z][\w.]*)(?:\s*\/\s*[\w.]+)*\s+-\s+(.*)$/.exec(body);
    if (head && keys.has(head[1])) entry = [head[2]];
    else if (entry) entry.push(body);
  }
  return out;
}

function envDescription(text) {
  if (!text) return "";
  let s = text;
  for (const [re, to] of ENV_TEXT_RULES) s = s.replace(re, to);
  return sanitize(s);
}

function esc(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function formatMs(ms) {
  if (!Number.isFinite(ms) || ms <= 0 || ms % 1000 !== 0) return null;
  const units = [[86400000, "d"], [3600000, "h"], [60000, "min"], [1000, "s"]];
  for (const [size, unit] of units) if (ms % size === 0) return `${ms / size} ${unit}`;
  return null;
}

function installDefault(row) {
  return require("../config").installDefaultOf(row);
}

function formatDefault(row) {
  if (row.secret === true) return "(not set)";
  const value = installDefault(row);
  if (row.type === "string") return value === "" ? "(empty)" : String(value);
  return String(value);
}

const SECTION_INTROS = Object.freeze({
  enabled: "The main switch of the whole mod. 0 = the mod loads but starts no services.",
  debug: "Extra [debug] lines in the console window. Changes nothing in the game.",
  modules: "The core module switches. A module that is off leaves its tables as they are; switching it on again continues from the stored state. Services that need a disabled module stay off with a reason like `dependency_disabled:<module>` (some services say `disabled_by_dependency`). Events, sites, materialization, virtualCorps, sovProjection and structures put visible objects in the game world. Events, sites and materialization are on with the Recommended preset (the default); the launcher shows materialization in the group NPC ships in space and events and sites in the group Recommended features. virtualCorps, sovProjection and structures are off by default and sit in the Danger group.",
  limits: "Work limits: fleets in the world, events per scheduler pass, live ships per system and in total, new sites per system, sovereignty writes. Every limit is a setting.",
  persistence: "The mod's own SQLite database (`world.sqlite` in the mod data directory) and its write budgets.",
  retention: "Pruning of old rows in the mod database.",
  backup: "Optional online copy of `world.sqlite` while the server runs, in small steps; the newest copies stay in `<data dir>/backups/`. It covers only the mod database.",
  alerts: "Mod events (BOOT, ALARM, SHED, PROBE_DRIFT, SERVICES_REFUSED, SERVICE_FAILED, RESTART_GUARD_TRIPPED) sent to one https webhook. The URL is a secret: put it only in the environment or `.env`.",
  restartGuard: "Crash-loop fuse: starts are recorded in `runtime/boots.json`; after repeated starts without a clean stop the mod services stay off until you clear the file (see the operator runbook).",
  chatterAi: "Local chatter lines written by an OpenAI-compatible chat API. Off by default; needs your own API key, read only from the environment or `.env`.",
  shipAi: "The ship AI companion. Uses an OpenAI-compatible chat API with your own key (environment or `.env` only); the optional voice needs a separate Piper TTS service.",
  graph: "The galaxy map the mod plans on: systems, gates, regions, wormhole pairs.",
  world: "Territory, influence and occupation of the factions, kept in the mod database.",
  scheduler: "The deadline queue: every event has a due time; one pass handles a bounded number of due events in a bounded time.",
  fleets: "Virtual fleets: faction fleets moved on the map as records, without ships in space.",
  battle: "The battle resolver and settlement. One battle is settled once, either virtually or live.",
  strategy: "The faction AI. A periodic review per faction picks targets, fronts, operations, patrols, upkeep and tribute. Alliance factions ([[strategy.allianceFactions.enabled]]): with [[population.alliances.identity.enabled]] a slot uses the EveJS alliance and executor corporation of its population alliance, so its live ships, its headquarters station and the sovereignty of its systems show that owner; a change of the identity queues its systems for a new sovereignty check. Panels, news and mails name the slot after its alliance, or `Alliance faction N` while no alliance holds it. Without the identity the slots fight live without an EveJS owner and project no sovereignty, and the boot log warns about it.",
  occupation: "The occupation machine: how a system changes controller through influence, battles and time in each state.",
  liberation: "Player kills on the NPCs of the system holder lower its influence; a holder that stays too low loses the system. ISK and LP payouts are a separate flag.",
  standings: "Standing gains for fighting pirates in pirate-held or contested systems.",
  trade: "Faction buy contracts and market offers. Jita prices are read over HTTPS from market.fuzzwork.co.uk unless [[trade.externalPriceEnabled]] is off.",
  sites: "Site generation in space for events (Danger group).",
  events: "The Event Director: events near players with sites in space (Danger group).",
  materialization: "Turns virtual fleets in the system of a player into live EveJS ships, within the live ship limits (launcher group NPC ships in space).",
  playerHunt: "Faction fleets hunting a hostile player in their system and pursuit through gates. New hunts need `modules.materialization`.",
  garrisonPatrol: "Garrison fleets as live ships near a player. Needs `modules.materialization`.",
  fleetExposure: "Convoys in flight and miners in the system of a player get live ships; losses are settled once.",
  structures: "Faction Upwell structures in EveJS (Danger group).",
  presence: "Where players are. Read only.",
  telemetry: "Metrics, tick sampling and the metrics file `telemetry/latest.json`. The load governor needs it.",
  governor: "The load governor: when the server tick runs late it moves to a stricter mode and the mod does less work per pass, so the game stays playable.",
  observer: "The read-only status page at http://127.0.0.1:26410/ (no login).",
  population: "NPC pilots as data with the states DOCKED, ACTIVE, TRAVEL, POD and AWAY. Active life, tiers near players, Local presence and groups are separate flags.",
  highsecLife: "Highsec civilians and their traffic near a player (needs `localPilots.enabled` and `modules.virtualCorps`).",
  localPilots: "Pilots of the mod's fleets in the Local member list of the player's system.",
  freeCorps: "Corporations without fleets, with real EveJS identities through `modules.virtualCorps`.",
  virtualCorps: "EveJS characters and corporations for the factions (Danger group module).",
  notices: "EVE mail to players about the war.",
  frontChat: "The `!front` command in Local chat: the war state of the system.",
  news: "Galactic news editions (observer page `news`, optional EVE mail).",
  jobBoard: "The LNE Board window in the client (`!board`). Needs the optional `clientHook.js` preload.",
  inGameMap: "The in-game map: `!map` in Local and the map window. The window needs the optional `clientHook.js` preload.",
  modSettings: "The in-game mod settings panel (`!settings`) for allowed characters.",
  bountyHunters: "Wanted NPC outlaws that move between systems and leave traces on the bounty board. Fresh lead (`bountyHunters.leadEnabled`, off by default): a probe scan up to `bountyHunters.leadScanJumps` jumps (default 2) from the system of a wanted target gives only the scanning pilot a system line `Fresh lead: <name> (L<level>) in <system>, <n> jumps away`. One lead scan per pilot per `bountyHunters.leadScanCooldownMs` (default 1 min); a lead lasts `bountyHunters.leadTtlMs` (default 15 min) or until the target moves. The lead is a `lead` mark on the LNE map with the Bounty layer and a `scan lead` row in the Bounty tab (Route sets a waypoint); a listening post of your corporation adds `post lead` rows for the targets in the systems it watches. A lead names a system, not a position in space, and adds nothing to the directional scanner. The observer layer (`bountyHunters.observerLayerEnabled`) shows blurred traces and lead counts, never the current system of a target. Leads and the scan cooldown live only in memory (a server restart clears them), and the observer layer needs `observer.galaxyEnabled` (on by default).",
});

const OBSERVER_TABS = Object.freeze([
  ["Factions", "faction overview and activity; click a faction for its details."],
  ["Map", "the galaxy map with system control, fronts, fleets and optional layers (players, events, NPC pilots)."],
  ["Economy", "production, mining, logistics, trade, stations, construction, structures."],
  ["War and territory", "fleets, battles, occupation, liberation, control, invasions, native incursions, sieges, hunts, expeditions, capsuleers, materialization, salvage."],
  ["System", "mod status (services, probe, database, load governor), telemetry, module cost, event journal, effective config, scheduler, graph, virtual corps, sov facts."],
  ["Other", "every other panel of a feature you turned on, for example \"NPC pilot population\", news, free corps."],
]);

const FAQ = Object.freeze([
  { q: "Most NPC pilots are docked for hours", a: [
    "This is the default behaviour of the population: pilots draw long station dwells. Turn on [[population.activeLife.enabled]] (needs [[population.enabled]]). Every station dwell is scaled by [[population.activeLife.dockDwellPermille]] (default {{population.activeLife.dockDwellPermille}} per mille) with a floor of [[population.activeLife.dockDwellFloorMs]] (default {{population.activeLife.dockDwellFloorMs}}), and the DOCK intent weight by [[population.activeLife.dockWeightPermille]] (default {{population.activeLife.dockWeightPermille}}).",
    "Check the result under **Other > NPC pilot population** on the status page: the DOCKED share against the target [[population.activeLife.targetDockedPermille]] (default {{population.activeLife.targetDockedPermille}} per mille = 40 %). The target is a gauge, not a regulator: it shows whether you are there, it does not steer the pilots.",
  ] },
  { q: "Factions lose systems and do not expand", a: [
    "Expansion is planned by the faction review every [[strategy.reviewIntervalMs]] (default {{strategy.reviewIntervalMs}} of virtual time). A capture needs battles won, influence over the thresholds of the occupation machine and time in each state ([[occupation.invasionHoldMs]], [[occupation.occupiedSettleMs]], [[occupation.consolidateMs]]). With [[sovStructures.enabled]] (default on) a capture also needs an anchored sovereignty structure.",
    "The main caps: [[limits.maxActiveFrontsPerFaction]], [[strategy.maxFleetsPerFaction]], [[strategy.maxOperationsPerReview]], [[strategy.maxExpansionSystems]], [[strategy.captureRangeFromStationJumps]] (targets only this close to an own station) and [[strategy.captureRequiresAdjacency]]. [[strategy.expansionEnabled]] allows capture targets beyond the theatre for factions whose doctrine expands. [[occupation.maxActiveSystems]] caps systems in transition at once.",
    "Systems are lost when the holder's influence falls: player kills on its NPCs ([[liberation.enabled]]) and lost battles ([[occupation.battleLossPoints]]). The holder gains [[occupation.holdPointsPerHour]] per hour plus [[occupation.stationPointsPerHour]] per own station; rivals of a holder without a station lose [[occupation.decayPointsPerHour]] per hour. [[world.coreProtectionEnabled]] keeps the core system and base station of a faction from capture.",
    "Budgets: [[upkeep.shipCapEnabled]] cuts the mobilization to the ships the income keeps, and [[treasury.pressureEnabled]] charges ISK for captured systems and war spend; both are off by default. If the Strategic AI or a module is off ([[modules.strategy.enabled]], [[strategy.aiEnabled]]), nothing moves. Look at **War and territory > occupation** and **Factions** on the status page.",
  ] },
  { q: "The server is slow", a: [
    "The mod watches the server tick. When it runs late, the load governor ([[governor.signal]], warning at [[governor.latenessWarningPercent]] % late, overload at [[governor.latenessOverloadPercent]] %) moves to a stricter mode and the mod does less work per pass. The mode is on **System > Mod status**; **System > Module cost** shows which module costs the most.",
    "To lower the load: turn off the heavy flags you do not need (live ships: [[modules.materialization.enabled]], [[highsecLife.traffic.enabled]], [[fleetExposure.enabled]]; the pilot population [[population.enabled]]), lower [[limits.maxLiveMaterializationsGlobal]], [[limits.maxLiveMaterializationsPerSystem]], [[population.size]], [[limits.maxVirtualFleets]], or the scheduler budget [[limits.maxSchedulerWorkMs]] and [[limits.maxDueEventsPerPass]]. Change one thing per restart.",
  ] },
  { q: "How do I reset the world?", a: [
    "Stop the server. Run `node mods/livingNewEden/tools/resetWorld.js --dry-run` from the EveJS folder to see what would change, then `--apply`. With `--apply` the tool first copies the database to `world.sqlite.pre-reset-*` (`--backup-dir <dir>` for another folder). Player standings already given stay.",
    "Docker: `docker compose stop server`, then `docker compose run --rm --no-deps --entrypoint node server /app/mods/livingNewEden/tools/resetWorld.js --dry-run` (and again with `--apply`), then `docker compose up -d`. For a full copy of the server data first, see the cold archive in `docs/operator-runbook.md`.",
  ] },
  { q: "Warnings at boot", a: [
    "`config: warning ...`: a value the mod cannot read or an unknown `EVEJS_LNE_*` name (a typo). The lower layer applies; a number out of range is clamped to it. A value from `.env` or the environment that overrides a launcher setting is reported too.",
    "`probe DRIFT` or `probe MISSING`: EveJS changed a function the mod hooks. The services listed in `affects` stay off, the game keeps running. See `docs/evejs-update.md`.",
    "`services not started - <reason>`: the mod world did not start, the game works as without the mod. `crash_loop_guard` is the restart guard (see the runbook).",
    "In the `services: ...` line, `disabled` with `disabled_by_config` is a flag that is off and `dependency_disabled:<module>` (or `disabled_by_dependency`) is a service whose module or required flag is off. That is normal for features you did not turn on.",
  ] },
]);

function rowLink(byKey, key) {
  const row = byKey.get(key);
  if (!row) throw new Error(`guide: unknown setting ${key}`);
  return `<a class="kl" href="#k-${esc(key)}"><code>${esc(key)}</code></a>`;
}

function makeInline(byKey) {
  return function inline(text) {
    const re = /`([^`]+)`|\[\[([^\]]+)\]\]|\{\{([^}]+)\}\}|\*\*([^*]+)\*\*/g;
    let out = "";
    let last = 0;
    for (const m of String(text).matchAll(re)) {
      out += esc(text.slice(last, m.index));
      if (m[1] !== undefined) out += `<code>${esc(m[1])}</code>`;
      else if (m[2] !== undefined) out += rowLink(byKey, m[2]);
      else if (m[3] !== undefined) {
        const row = byKey.get(m[3]);
        if (!row) throw new Error(`guide: unknown setting ${m[3]}`);
        const human = /Ms$/.test(row.key) && typeof row.default === "number" ? formatMs(row.default) : null;
        out += human ? `<b>${esc(human)}</b>` : `<b>${esc(formatDefault(row))}</b>`;
      } else out += `<strong>${esc(m[4])}</strong>`;
      last = m.index + m[0].length;
    }
    return out + esc(String(text).slice(last));
  };
}

function copyBlock(text, label) {
  return `<div class="cb"><div class="cbh"><span>${esc(label)}</span><button type="button" class="copy">Copy</button></div><pre>${esc(text)}</pre></div>`;
}

function badge(text, cls) {
  return `<span class="bd${cls ? ` ${cls}` : ""}">${esc(text)}</span>`;
}

function masterOf(section, byKey) {
  if (byKey.has(`modules.${section}.enabled`)) return { key: `modules.${section}.enabled`, kind: "module switch" };
  if (byKey.has(`${section}.enabled`) && section !== "enabled") return { key: `${section}.enabled`, kind: "master switch" };
  return null;
}

function rowBadges(row, presetKeys) {
  const out = [];
  if (row.key === "enabled") out.push(badge("whole mod", "ms"));
  else if (/^modules\.[^.]+\.enabled$/.test(row.key)) out.push(badge("module switch", "ms"));
  else if (/^[^.]+\.enabled$/.test(row.key)) out.push(badge("master switch", "ms"));
  if (row.launcher) out.push(badge(row.launcher.advanced ? "launcher (advanced)" : "launcher", "ln"));
  if (presetKeys.has(row.key)) out.push(badge("preset", "ln"));
  if (row.secret === true) out.push(badge("secret", "sc"));
  if (row.envOnly === true) out.push(badge("env or .env only", "sc"));
  return out.join("");
}

function descriptionSource(row, envTexts) {
  if (row.launcher && (row.launcher.label || row.launcher.description)) return "launcher";
  if (envDescription(envTexts.get(row.env))) return "envExample";
  return "origin";
}

function codeSpans(text) {
  return String(text).split(/(`[^`]+`)/).map((part) => (/^`[^`]+`$/.test(part)
    ? `<code>${esc(part.slice(1, -1))}</code>` : esc(part))).join("");
}

function rowDescription(row, envTexts) {
  const parts = [];
  const source = descriptionSource(row, envTexts);
  if (source === "launcher") {
    const label = sanitize(row.launcher.label || "");
    const desc = sanitize(row.launcher.description || "");
    if (label) parts.push(`<strong>${esc(label)}.</strong>`);
    if (desc) parts.push(codeSpans(desc));
  } else {
    const desc = source === "envExample" ? envDescription(envTexts.get(row.env)) : sanitize(row.origin);
    parts.push(desc ? codeSpans(desc) : "No description.");
  }
  if (row.secret === true) parts.push("<em>Secret: never printed, read only from the environment or .env.</em>");
  return parts.join(" ");
}

function rowValue(row) {
  const parts = [`<span class="ty">${esc(row.type)}</span>`, `<b class="dv">${esc(formatDefault(row))}</b>`];
  if (/Ms$/.test(row.key) && typeof row.default === "number") {
    const human = formatMs(row.default);
    if (human) parts.push(`<span class="hm">(${esc(human)})</span>`);
  }
  const hasMin = row.min !== undefined;
  const hasMax = row.max !== undefined;
  if (hasMin || hasMax) {
    const range = hasMin && hasMax ? `${row.min}..${row.max}` : (hasMin ? `>= ${row.min}` : `<= ${row.max}`);
    parts.push(`<span class="rg">${esc(range)}${row.outOfRange === "reject" ? " (else ignored)" : ""}</span>`);
  }
  return parts.join(" ");
}

function renderRow(row, envTexts, presetKeys) {
  return `<tr id="k-${esc(row.key)}"><td><code class="k">${esc(row.key)}</code><code class="env">${esc(row.env)}</code>`
    + `${rowBadges(row, presetKeys)}</td><td>${rowValue(row)}</td><td>${rowDescription(row, envTexts)}</td></tr>`;
}

function groupSections(schema) {
  const order = [];
  const bySection = new Map();
  for (const row of schema) {
    const section = row.key.split(".")[0];
    if (!bySection.has(section)) { bySection.set(section, []); order.push(section); }
    bySection.get(section).push(row);
  }
  return order.map((name) => ({ name, rows: bySection.get(name) }));
}

function sectionIntro(section, rows, byKey, inline) {
  const master = masterOf(section, byKey);
  const hand = SECTION_INTROS[section];
  const count = `${rows.length} setting${rows.length === 1 ? "" : "s"}.`;
  let text = hand ? `${inline(hand)} ${count}` : `Settings of <code>${esc(section)}</code>: ${count}`;
  if (master) {
    const row = byKey.get(master.key);
    text += ` The ${master.kind} is ${rowLink(byKey, master.key)} (default ${installDefault(row) === true ? "on" : "off"}).`;
  }
  return `<p class="intro">${text}</p>`;
}

function renderReference(sections, byKey, inline, envTexts, presetKeys) {
  const index = sections.map((s) => `<a href="#s-${esc(s.name)}">${esc(s.name)}</a>`).join(" ");
  const blocks = sections.map((s) => {
    const master = masterOf(s.name, byKey);
    const tag = master ? badge(master.kind === "module switch" ? "module" : "has switch", "ms") : "";
    return `<details class="sec" id="s-${esc(s.name)}"><summary><span class="sn">${esc(s.name)}</span>`
      + `<span class="ct">${s.rows.length}</span>${tag}</summary>${sectionIntro(s.name, s.rows, byKey, inline)}`
      + "<div class=\"tw\"><table><thead><tr><th>Setting and env name</th><th>Type, default, range</th><th>What it does</th>"
      + `</tr></thead><tbody>${s.rows.map((row) => renderRow(row, envTexts, presetKeys)).join("\n")}</tbody></table></div></details>`;
  }).join("\n");
  return `<div class="sidx">${index}</div>\n${blocks}`;
}

function recommendedCells(byKey, inline, item) {
  const row = byKey.get(item.key);
  if (!row) throw new Error(`guide: unknown setting ${item.key}`);
  if (row.type !== "boolean") throw new Error(`guide: recommended ${item.key} is not a switch`);
  for (const n of item.needs || []) if (!byKey.has(n)) throw new Error(`guide: unknown setting ${n}`);
  const needs = (item.needs || []).map((n) => rowLink(byKey, n)).join(" ");
  const load = item.heavy ? `<span class="heavy">Heavy</span> ${inline(item.heavy)}` : "";
  return { setting: `<td>${rowLink(byKey, item.key)}<code class="env">${esc(row.env)}=1</code></td>`,
    dflt: `<td><span class="dflt">default ${installDefault(row) === true ? "on" : "off"}</span></td>`,
    why: `<td>${inline(item.why)}</td>`, needs: `<td>${needs}</td>`, load: `<td>${load}</td>` };
}

function renderRecommended({ presets, notes, extras }, byKey, inline) {
  const keys = Object.keys(presets.recommended);
  const rows = keys.map((key) => {
    if (!notes[key]) throw new Error(`guide: no preset note for ${key}`);
    const c = recommendedCells(byKey, inline, { key, ...notes[key] });
    return `<tr>${c.setting}${c.dflt}${c.why}${c.needs}${c.load}</tr>`;
  }).join("\n");
  const table = "<div class=\"step\"><header><span class=\"num\">1</span><h3>Turned on by Preset = Recommended</h3></header>"
    + "<div class=\"tw\"><table class=\"rec\"><thead><tr><th>Setting</th><th>Default</th>"
    + `<th>What you get</th><th>Needs</th><th>Load</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
  const extraRows = extras.map((item) => {
    const c = recommendedCells(byKey, inline, item);
    return `<tr>${c.setting}${c.why}${c.needs}<td>${inline(`${item.reason.charAt(0).toUpperCase()}${item.reason.slice(1)}.`)}</td>${c.load}</tr>`;
  }).join("\n");
  const extraTable = "<div class=\"tw\"><table class=\"rec\"><thead><tr><th>Setting</th><th>What you get</th><th>Needs</th>"
    + `<th>Why not in the preset</th><th>Load</th></tr></thead><tbody>${extraRows}</tbody></table></div>`;
  const presetEnv = byKey.get("preset").env;
  return { table, extraTable, count: keys.length, envBlock: copyBlock(`${presetEnv}=recommended`, ".env") };
}

function readManifest() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, "utf8"));
  const versions = manifest.compatibility && Array.isArray(manifest.compatibility.evejsVersions)
    ? manifest.compatibility.evejsVersions : [];
  return { version: String(manifest.version || ""), evejsVersions: versions.map(String) };
}

const CSS = `
:root{--bg:#f6f7f9;--surface:#ffffff;--surface2:#f0f2f5;--fg:#0f1420;--muted:#576071;--faint:#8b93a2;--line:#e3e6eb;
--line2:#d4d9e1;--accent:#0b7fc0;--accentfg:#ffffff;--accentsoft:#e5f3fb;--code:#eef1f5;--codefg:#1b2433;
--warn:#9a4a00;--warnsoft:#fff4e6;--ok:#11714a;--oksoft:#e4f5ec;--vio:#5a43c4;--viosoft:#efebfd;--bad:#a1263a;
--badsoft:#fcebee;--shadow:0 1px 2px rgba(16,24,40,.05),0 6px 20px -8px rgba(16,24,40,.12);--top:58px;
--mono:ui-monospace,SFMono-Regular,"Cascadia Code","JetBrains Mono",Menlo,Consolas,monospace;
--sans:"Inter",system-ui,-apple-system,"Segoe UI Variable Text","Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#0a0d13;--surface:#10141c;--surface2:#151a24;
--fg:#e7ebf3;--muted:#9ba4b5;--faint:#6d7688;--line:#1f2532;--line2:#2b3343;--accent:#4cc2ff;--accentfg:#04121c;
--accentsoft:#0d2533;--code:#171d29;--codefg:#dbe3f0;--warn:#ffb46b;--warnsoft:#2a1c0e;--ok:#6fe0a8;--oksoft:#0f2a1e;
--vio:#b8a9ff;--viosoft:#1f1a3d;--bad:#ff97a6;--badsoft:#33161c;--shadow:0 1px 0 rgba(255,255,255,.03),0 10px 30px -12px rgba(0,0,0,.6)}}
:root[data-theme="dark"]{--bg:#0a0d13;--surface:#10141c;--surface2:#151a24;--fg:#e7ebf3;--muted:#9ba4b5;--faint:#6d7688;
--line:#1f2532;--line2:#2b3343;--accent:#4cc2ff;--accentfg:#04121c;--accentsoft:#0d2533;--code:#171d29;--codefg:#dbe3f0;
--warn:#ffb46b;--warnsoft:#2a1c0e;--ok:#6fe0a8;--oksoft:#0f2a1e;--vio:#b8a9ff;--viosoft:#1f1a3d;--bad:#ff97a6;
--badsoft:#33161c;--shadow:0 1px 0 rgba(255,255,255,.03),0 10px 30px -12px rgba(0,0,0,.6)}
*{box-sizing:border-box}
[hidden]{display:none!important}
html{scroll-behavior:smooth;scroll-padding-top:calc(var(--top) + 16px);-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:15.5px/1.65 var(--sans);overflow-wrap:break-word;
-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline;text-underline-offset:3px}
code,pre,kbd{font-family:var(--mono);font-size:.84em}
code{background:var(--code);color:var(--codefg);padding:.12em .4em;border-radius:5px;overflow-wrap:anywhere}
a code{color:inherit}
kbd{border:1px solid var(--line2);border-bottom-width:2px;border-radius:5px;padding:0 5px;color:var(--muted);background:var(--surface)}
strong{font-weight:650}
button,input{font:inherit;color:inherit}
.btn{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line2);background:var(--surface);border-radius:8px;
padding:6px 12px;cursor:pointer;font-size:.86rem;font-weight:550;line-height:1.3;transition:border-color .15s,background .15s}
.btn:hover{border-color:var(--accent);text-decoration:none}
.btn.primary{background:var(--accent);border-color:var(--accent);color:var(--accentfg)}
.btn.primary:hover{filter:brightness(1.08)}
.topbar{position:sticky;top:0;z-index:20;height:var(--top);display:flex;align-items:center;gap:14px;padding:0 20px;
background:color-mix(in srgb,var(--bg) 82%,transparent);backdrop-filter:saturate(1.4) blur(12px);-webkit-backdrop-filter:saturate(1.4) blur(12px);
border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:10px;color:var(--fg);font-weight:700;letter-spacing:-.01em;white-space:nowrap}
.brand:hover{text-decoration:none}
.brand svg{flex:none}
.brand .vp{font:600 .72rem/1 var(--mono);color:var(--muted);border:1px solid var(--line2);border-radius:999px;padding:4px 8px}
.topbar .sp{flex:1}
.toplinks{display:flex;gap:4px;align-items:center}
.toplinks a{color:var(--muted);font-size:.9rem;font-weight:550;padding:6px 10px;border-radius:7px}
.toplinks a:hover{color:var(--fg);background:var(--surface2);text-decoration:none}
.iconbtn{display:inline-grid;place-items:center;width:34px;height:34px;border-radius:8px;border:1px solid var(--line2);background:var(--surface);cursor:pointer;color:var(--muted)}
.iconbtn:hover{color:var(--fg);border-color:var(--accent)}
#menu{display:none}
.hero{position:relative;overflow:hidden;color:#e9eef7;background:#05070c;border-bottom:1px solid #1a2130}
.hero::before{content:"";position:absolute;inset:0;background:
radial-gradient(1px 1px at 12% 22%,#fff9,transparent 60%),radial-gradient(1px 1px at 28% 70%,#fff7,transparent 60%),
radial-gradient(1.5px 1.5px at 44% 34%,#fffb,transparent 60%),radial-gradient(1px 1px at 63% 82%,#fff6,transparent 60%),
radial-gradient(1px 1px at 77% 18%,#fff9,transparent 60%),radial-gradient(1.5px 1.5px at 88% 58%,#fffa,transparent 60%),
radial-gradient(1px 1px at 6% 84%,#fff6,transparent 60%),radial-gradient(1px 1px at 52% 8%,#fff8,transparent 60%),
radial-gradient(1px 1px at 94% 90%,#fff5,transparent 60%),radial-gradient(1px 1px at 36% 50%,#fff5,transparent 60%);opacity:.9}
.hero::after{content:"";position:absolute;inset:-20% -10% auto auto;width:70%;height:140%;pointer-events:none;
background:radial-gradient(closest-side,rgba(64,180,255,.28),transparent 70%),radial-gradient(closest-side at 30% 70%,rgba(130,90,255,.22),transparent 70%)}
.hero .in{position:relative;z-index:1;max-width:1240px;margin:0 auto;padding:72px 24px 56px}
.eyebrow{display:inline-flex;align-items:center;gap:8px;font:600 .76rem/1 var(--mono);letter-spacing:.08em;text-transform:uppercase;
color:#8fd8ff;background:rgba(76,194,255,.1);border:1px solid rgba(76,194,255,.25);padding:6px 10px;border-radius:999px}
.hero h1{margin:18px 0 14px;font-size:clamp(2.1rem,5vw,3.4rem);line-height:1.06;letter-spacing:-.03em;font-weight:750;max-width:820px}
.hero h1 span{background:linear-gradient(92deg,#7fd6ff,#a99bff);-webkit-background-clip:text;background-clip:text;color:transparent}
.hero p.lead{margin:0;max-width:680px;font-size:1.1rem;color:#b5c0d3}
.hero .cta{display:flex;flex-wrap:wrap;gap:10px;margin-top:28px}
.hero .btn{background:rgba(255,255,255,.06);border-color:rgba(255,255,255,.16);color:#e9eef7;padding:9px 16px;font-size:.92rem}
.hero .btn:hover{border-color:rgba(255,255,255,.4)}
.hero .btn.primary{background:#4cc2ff;border-color:#4cc2ff;color:#04121c}
.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:1px;margin-top:44px;max-width:820px;
background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.1);border-radius:14px;overflow:hidden}
.stats div{background:rgba(8,11,18,.7);padding:16px 18px}
.stats b{display:block;font-size:1.5rem;letter-spacing:-.02em;color:#fff;font-weight:700}
.stats span{font-size:.8rem;color:#8e9ab0}
.layout{max-width:1240px;margin:0 auto;padding:0 24px;display:grid;grid-template-columns:250px minmax(0,1fr);gap:48px}
.side{position:sticky;top:var(--top);align-self:start;height:calc(100vh - var(--top));overflow-y:auto;padding:28px 6px 40px 0;
scrollbar-width:thin}
.side h4{margin:0 0 8px;padding-left:10px;font:650 .72rem/1 var(--sans);letter-spacing:.08em;text-transform:uppercase;color:var(--faint)}
.side ol,.side ul{list-style:none;margin:0 0 24px;padding:0}
.side li a{display:flex;align-items:center;gap:10px;padding:6px 10px;border-radius:7px;color:var(--muted);font-size:.9rem;line-height:1.35}
.side li a:hover{background:var(--surface2);color:var(--fg);text-decoration:none}
.side li a.on{background:var(--accentsoft);color:var(--accent);font-weight:600}
.side li a .n{font:600 .7rem/1 var(--mono);color:var(--faint);width:18px}
.side li a.on .n{color:var(--accent)}
.side ul.secs a{font:500 .8rem/1.3 var(--mono);padding:4px 10px}
.side ul.secs a i{margin-left:auto;font-style:normal;color:var(--faint);font-size:.72rem}
main{min-width:0;max-width:860px;padding:8px 0 96px}
section.part{padding:48px 0 8px;border-bottom:1px solid var(--line)}
section.part:last-child{border-bottom:0}
.kicker{display:block;font:650 .74rem/1 var(--mono);letter-spacing:.1em;text-transform:uppercase;color:var(--accent);margin-bottom:10px}
section.part>h2{margin:0 0 14px;font-size:1.85rem;line-height:1.2;letter-spacing:-.025em;font-weight:720}
h3{margin:30px 0 10px;font-size:1.12rem;letter-spacing:-.01em;font-weight:650}
p{margin:0 0 14px}
ul,ol{padding-left:22px;margin:0 0 14px}li{margin:4px 0}li::marker{color:var(--faint)}
.steps{list-style:none;padding:0;display:grid;gap:12px;counter-reset:st}
.steps li{position:relative;margin:0;padding:16px 18px 16px 58px;background:var(--surface);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow)}
.steps li::before{counter-increment:st;content:counter(st);position:absolute;left:16px;top:15px;width:28px;height:28px;border-radius:8px;
display:grid;place-items:center;font:700 .8rem/1 var(--mono);background:var(--accentsoft);color:var(--accent)}
.steps li strong:first-child{display:block;margin-bottom:2px;font-size:1rem}
.cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:18px 0}
.card{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:18px;box-shadow:var(--shadow)}
.card h5{margin:0 0 6px;font-size:.98rem;font-weight:650;display:flex;align-items:center;gap:8px}
.card h5::before{content:"";width:8px;height:8px;border-radius:3px;background:var(--accent);box-shadow:0 0 0 4px var(--accentsoft)}
.card p{margin:0;color:var(--muted);font-size:.93rem}
.callout{display:flex;gap:12px;border:1px solid var(--line);border-left:3px solid var(--accent);background:var(--accentsoft);border-radius:10px;padding:12px 16px;margin:16px 0}
.callout.warn{border-left-color:var(--warn);background:var(--warnsoft)}
.callout>b{flex:none;font:700 .72rem/1.9 var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--accent)}
.callout.warn>b{color:var(--warn)}
.callout>div{min-width:0}
.cb{margin:14px 0;border-radius:12px;overflow:hidden;border:1px solid #1d2432;background:#0b0f17;color:#d7e0ee}
.cbh{display:flex;align-items:center;gap:8px;padding:8px 10px 8px 14px;border-bottom:1px solid #1d2432;background:#0f141e}
.cbh span{font:600 .74rem/1 var(--mono);color:#8a96aa;margin-right:auto}
.cbh span::before{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;background:#3ddc97;margin-right:8px;vertical-align:1px}
.cb pre{margin:0;padding:14px 16px;overflow-x:auto;white-space:pre-wrap;word-break:break-all;font-size:.82rem;line-height:1.7}
.cb .copy{background:#1a2130;border:1px solid #2a3344;color:#d7e0ee;border-radius:7px;padding:3px 10px;font-size:.78rem;cursor:pointer}
.cb .copy:hover{border-color:#4cc2ff}
.step{margin:18px 0;background:var(--surface);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow);overflow:hidden}
.step>header{display:flex;align-items:center;gap:12px;padding:14px 18px;border-bottom:1px solid var(--line);background:var(--surface2)}
.step>header .num{flex:none;width:30px;height:30px;border-radius:9px;display:grid;place-items:center;font:700 .85rem/1 var(--mono);background:var(--accent);color:var(--accentfg)}
.step>header h3{margin:0;font-size:1rem}
table.rec thead{display:none}
table.rec,table.rec tbody{display:block}
table.rec tr{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 16px;padding:16px 18px;border-bottom:1px solid var(--line)}
table.rec tbody tr:last-child{border-bottom:0}
table.rec td{border:0;padding:0;min-width:0}
table.rec td:nth-child(1){grid-column:1;grid-row:1}
table.rec td:nth-child(2){grid-column:2;grid-row:1;text-align:right}
table.rec td:nth-child(3){grid-column:1/-1;grid-row:2;color:var(--fg)}
table.rec td:nth-child(4){grid-column:1/-1;grid-row:3;display:flex;flex-wrap:wrap;gap:6px;align-items:center}
table.rec td:nth-child(4):not(:empty)::before{content:"Needs";font:650 .68rem/1 var(--sans);letter-spacing:.07em;text-transform:uppercase;color:var(--faint);margin-right:2px}
table.rec td:nth-child(4) a code{white-space:nowrap;overflow-wrap:normal}
table.rec td:nth-child(5){grid-column:1/-1;grid-row:4;font-size:.86rem;color:var(--muted)}
table.rec td:empty{display:none}
table.rec td code.k,table.rec td:nth-child(1) a code{font-weight:650}
.dflt{display:inline-block;font:600 .7rem/1 var(--mono);color:var(--muted);background:var(--surface2);border:1px solid var(--line);padding:5px 8px;border-radius:999px;white-space:nowrap}
.tw{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:.9rem}
th,td{text-align:left;vertical-align:top;padding:11px 14px;border-bottom:1px solid var(--line)}
tbody tr:last-child td{border-bottom:0}
th{font:650 .7rem/1.2 var(--sans);text-transform:uppercase;letter-spacing:.07em;color:var(--faint);background:var(--surface)}
.plain{border:1px solid var(--line);border-radius:12px;overflow:hidden;background:var(--surface);margin:14px 0}
td code.env{display:block;width:max-content;max-width:100%;margin-top:5px;background:none;padding:0;color:var(--faint);cursor:copy;font-size:.76rem}
td code.env:hover{color:var(--accent)}
td code.k{font-weight:650;background:none;padding:0;font-size:.84rem;color:var(--fg)}
.bd{display:inline-flex;align-items:center;margin:6px 4px 0 0;padding:2px 8px;border-radius:999px;font:600 .68rem/1.4 var(--sans);letter-spacing:.02em;white-space:nowrap;border:1px solid transparent}
.bd.ms{background:var(--oksoft);color:var(--ok)}.bd.ln{background:var(--viosoft);color:var(--vio)}.bd.sc{background:var(--badsoft);color:var(--bad)}
.heavy{display:inline-flex;align-items:center;gap:5px;background:var(--warnsoft);color:var(--warn);font:650 .74rem/1.5 var(--sans);border-radius:6px;padding:1px 8px;white-space:nowrap}
.heavy::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.light{color:var(--faint);font-size:.82rem}
.ty{display:inline-block;font:600 .68rem/1.5 var(--mono);text-transform:uppercase;letter-spacing:.04em;color:var(--faint);margin-right:6px}
.dv{font-family:var(--mono);font-size:.84rem;font-weight:650;overflow-wrap:anywhere}
.rg,.hm{display:block;color:var(--faint);font:.76rem/1.5 var(--mono);white-space:nowrap}
.faq details{border:1px solid var(--line);border-radius:12px;margin:10px 0;background:var(--surface);box-shadow:var(--shadow)}
.faq summary,.sec summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:10px}
.faq summary::-webkit-details-marker,.sec summary::-webkit-details-marker{display:none}
.faq summary{padding:15px 18px;font-weight:620}
.faq summary::after,.sec summary::after{content:"";margin-left:auto;flex:none;width:8px;height:8px;border-right:2px solid var(--faint);border-bottom:2px solid var(--faint);transform:rotate(45deg) translateY(-2px);transition:transform .2s}
.faq details[open]>summary::after,.sec[open]>summary::after{transform:rotate(225deg) translateY(-2px)}
.faq details>div{padding:0 18px 6px;color:var(--fg)}
.faq details[open]>summary{border-bottom:1px solid var(--line);margin-bottom:12px}
.searchbar{position:sticky;top:var(--top);z-index:10;margin:18px 0 6px;padding:12px 0;background:var(--bg);display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.sbox{position:relative;flex:1 1 280px;min-width:0}
.sbox svg{position:absolute;left:13px;top:50%;transform:translateY(-50%);color:var(--faint);pointer-events:none}
.sbox input{width:100%;padding:11px 44px 11px 40px;border:1px solid var(--line2);border-radius:10px;background:var(--surface);box-shadow:var(--shadow);font-size:.95rem}
.sbox input:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 4px var(--accentsoft)}
.sbox kbd{position:absolute;right:12px;top:50%;transform:translateY(-50%)}
#hits{width:100%;color:var(--muted);font-size:.84rem;min-height:1.2em}
.sidx{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0 20px}
.sidx a{font:500 .76rem/1 var(--mono);color:var(--muted);background:var(--surface);border:1px solid var(--line);padding:6px 9px;border-radius:7px}
.sidx a:hover{color:var(--accent);border-color:var(--accent);text-decoration:none}
.sec{border:1px solid var(--line);border-radius:12px;margin:10px 0;background:var(--surface);box-shadow:var(--shadow);overflow:hidden}
.sec summary{padding:13px 18px}
.sec summary:hover{background:var(--surface2)}
.sec .sn{font:650 .92rem/1.3 var(--mono)}
.sec .ct{font:600 .72rem/1 var(--mono);color:var(--muted);background:var(--surface2);border:1px solid var(--line);padding:4px 8px;border-radius:999px}
.sec summary .bd{margin:0}
.sec[open]>summary{border-bottom:1px solid var(--line)}
.sec>.intro{margin:0;padding:12px 18px;color:var(--muted);font-size:.9rem;background:var(--surface2);border-bottom:1px solid var(--line)}
.sec table{table-layout:fixed}
.sec th:nth-child(1){width:36%}.sec th:nth-child(2){width:20%}
.sec tbody tr:hover td{background:var(--surface2)}
.sec tbody tr:target td{background:var(--accentsoft)}
.sec td:nth-child(3){color:var(--fg);font-size:.88rem}
.toast{position:fixed;bottom:22px;left:50%;transform:translate(-50%,8px);background:var(--fg);color:var(--bg);padding:8px 16px;border-radius:9px;font-size:.85rem;font-weight:600;opacity:0;transition:opacity .2s,transform .2s;pointer-events:none;z-index:40}
.toast.on{opacity:1;transform:translate(-50%,0)}
footer{border-top:1px solid var(--line);color:var(--muted);font-size:.85rem}
footer .in{max-width:1240px;margin:0 auto;padding:28px 24px 48px;display:flex;gap:16px;flex-wrap:wrap;justify-content:space-between}
@media (max-width:1020px){.layout{grid-template-columns:minmax(0,1fr);gap:0}
.side{position:fixed;z-index:30;top:var(--top);left:0;width:min(300px,86vw);height:calc(100vh - var(--top));background:var(--bg);
border-right:1px solid var(--line);padding:20px 12px 40px;transform:translateX(-102%);transition:transform .2s;box-shadow:var(--shadow)}
body.nav .side{transform:none}
#menu{display:inline-grid}
.toplinks a.hide{display:none}}
@media (max-width:720px){body{font-size:15px}.topbar{padding:0 12px;gap:8px}.brand .vp{display:none}.toplinks a{padding:6px}
.layout{padding:0 16px}.hero .in{padding:48px 16px 40px}.stats{grid-template-columns:repeat(2,minmax(0,1fr))}
.cards{grid-template-columns:minmax(0,1fr)}section.part{padding-top:36px}section.part>h2{font-size:1.5rem}
.steps li{padding:14px 14px 14px 52px}.steps li::before{left:12px}
.sec table,.sec tbody,.sec tr,.sec td{display:block;width:100%}
.sec thead{display:none}
.sec tr{border-bottom:1px solid var(--line);padding:10px 14px}.sec td{border:0;padding:2px 0}
.sec tbody tr:last-child{border-bottom:0}
.rg,.hm{display:inline;margin-left:6px}}
@media print{.topbar,.side,.searchbar,.hero::after{display:none}.layout{display:block}.sec{break-inside:avoid}}
`;

const SCRIPT = `
(function(){
  var MIN=${MIN_QUERY},WAIT=${SEARCH_DEBOUNCE_MS};
  var root=document.documentElement,toast=document.getElementById("toast"),tt=0;
  function store(k,v){try{if(v===undefined)return localStorage.getItem(k);localStorage.setItem(k,v);}catch(e){return null;}}
  var saved=store("lne-guide-theme");if(saved==="light"||saved==="dark")root.setAttribute("data-theme",saved);
  document.getElementById("theme").addEventListener("click",function(){
    var dark=root.getAttribute("data-theme")?root.getAttribute("data-theme")==="dark":window.matchMedia("(prefers-color-scheme: dark)").matches;
    var next=dark?"light":"dark";root.setAttribute("data-theme",next);store("lne-guide-theme",next);
  });
  document.getElementById("menu").addEventListener("click",function(){document.body.classList.toggle("nav");});
  document.querySelector(".side").addEventListener("click",function(ev){if(ev.target.closest&&ev.target.closest("a"))document.body.classList.remove("nav");});
  function say(t){toast.textContent=t;toast.classList.add("on");clearTimeout(tt);tt=setTimeout(function(){toast.classList.remove("on");},1200);}
  function copy(text){
    function fallback(){var a=document.createElement("textarea");a.value=text;a.style.position="fixed";a.style.opacity="0";document.body.appendChild(a);a.select();
      try{document.execCommand("copy");say("Copied");}catch(e){say("Copy failed");}document.body.removeChild(a);}
    if(navigator.clipboard&&window.isSecureContext){navigator.clipboard.writeText(text).then(function(){say("Copied");},fallback);}else fallback();
  }
  document.addEventListener("click",function(ev){
    var t=ev.target;
    if(t.classList&&t.classList.contains("copy")){var box=t.closest?t.closest(".cb"):null;var pre=box?box.querySelector("pre"):null;if(pre)copy(pre.textContent);return;}
    if(t.tagName==="CODE"&&t.classList.contains("env")){copy(t.textContent);return;}
    var a=t.closest?t.closest("a[href^='#']"):null;
    if(a){var h=a.getAttribute("href");setTimeout(function(){openFor(h);},0);}
  });
  function openFor(hash){
    if(!hash||hash.length<2)return;
    var el=document.getElementById(decodeURIComponent(hash.slice(1)));if(!el)return;
    var d=el.closest?el.closest("details"):null;
    if(el.hidden||(d&&d.hidden)){input.value="";run();}
    if(d)d.open=true;
    if(el.tagName==="DETAILS")el.open=true;
    el.scrollIntoView();
  }
  window.addEventListener("hashchange",function(){openFor(location.hash);});
  if(location.hash)setTimeout(function(){openFor(location.hash);},0);
  var input=document.getElementById("q"),hits=document.getElementById("hits"),secs=null,timer=0;
  function index(){
    secs=[].map.call(document.querySelectorAll("details.sec"),function(d){
      return {d:d,rows:[].map.call(d.querySelectorAll("tbody tr"),function(r){return {r:r,t:r.textContent.toLowerCase()};})};
    });
  }
  function run(){
    var q=input.value.trim().toLowerCase();
    if(!secs)index();
    var total=0,shown=0;
    secs.forEach(function(s){
      var n=0;
      s.rows.forEach(function(x){var ok=q.length<MIN||x.t.indexOf(q)>=0;if(x.r.hidden===ok)x.r.hidden=!ok;if(ok)n++;});
      s.d.hidden=n===0;
      if(q.length>=MIN){s.d.open=n>0;}else{s.d.open=false;}
      total+=n;if(n>0)shown++;
    });
    hits.textContent=q.length<MIN?"":(total+" setting"+(total===1?"":"s")+" in "+shown+" section"+(shown===1?"":"s"));
  }
  input.addEventListener("input",function(){clearTimeout(timer);timer=setTimeout(run,WAIT);});
  document.addEventListener("keydown",function(ev){
    if(ev.key==="/"&&document.activeElement!==input&&!/input|textarea/i.test((document.activeElement||{}).tagName||"")){ev.preventDefault();input.focus();input.scrollIntoView({block:"center"});}
    else if(ev.key==="Escape"&&document.activeElement===input){input.value="";run();input.blur();}
  });
  document.getElementById("expand").addEventListener("click",function(){document.querySelectorAll("details.sec").forEach(function(d){if(!d.hidden)d.open=true;});});
  document.getElementById("collapse").addEventListener("click",function(){document.querySelectorAll("details.sec").forEach(function(d){d.open=false;});});
  if("IntersectionObserver" in window){
    var links={};[].forEach.call(document.querySelectorAll(".side ol a"),function(a){links[a.getAttribute("href").slice(1)]=a;});
    var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){
      Object.keys(links).forEach(function(k){links[k].classList.toggle("on",k===e.target.id);});}});},{rootMargin:"-30% 0px -60% 0px"});
    [].forEach.call(document.querySelectorAll("section.part"),function(s){io.observe(s);});
  }
})();
`;

const ICON_SEARCH = "<svg width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" aria-hidden=\"true\"><circle cx=\"11\" cy=\"11\" r=\"7\"/><path d=\"m20 20-3.5-3.5\"/></svg>";
const ICON_THEME = "<svg width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" aria-hidden=\"true\"><path d=\"M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z\"/></svg>";
const ICON_MENU = "<svg width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" aria-hidden=\"true\"><path d=\"M4 7h16M4 12h16M4 17h16\"/></svg>";
const LOGO = "<svg width=\"26\" height=\"26\" viewBox=\"0 0 32 32\" aria-hidden=\"true\"><defs><linearGradient id=\"lg\" x1=\"0\" y1=\"0\" x2=\"1\" y2=\"1\"><stop offset=\"0\" stop-color=\"#4cc2ff\"/><stop offset=\"1\" stop-color=\"#9b8cff\"/></linearGradient></defs><circle cx=\"16\" cy=\"16\" r=\"6\" fill=\"url(#lg)\"/><ellipse cx=\"16\" cy=\"16\" rx=\"14\" ry=\"5.5\" fill=\"none\" stroke=\"url(#lg)\" stroke-width=\"1.8\" transform=\"rotate(-24 16 16)\"/></svg>";

function part(id, num, title, body) {
  return `<section class="part" id="${id}"><span class="kicker">${esc(num)}</span><h2>${esc(title)}</h2>\n${body}\n</section>`;
}

function para(inline, text) {
  return `<p>${inline(text)}</p>`;
}

function list(inline, items, ordered) {
  const tag = ordered ? "ol" : "ul";
  return `<${tag}>${items.map((i) => `<li>${inline(i)}</li>`).join("")}</${tag}>`;
}

function titled(item) {
  const m = /^\*\*([^*]+?)\*\*(:?)\s*([\s\S]*)$/.exec(item);
  if (!m) return null;
  const title = m[1].replace(/[.:]$/, "");
  const sentence = m[2] === "" && !/[.:]$/.test(m[1]);
  return { title, body: sentence ? item : m[3] };
}

function steps(inline, items) {
  return `<ol class="steps">${items.map((item) => {
    const t = titled(item);
    return t ? `<li><strong>${esc(t.title)}</strong>${inline(t.body)}</li>` : `<li>${inline(item)}</li>`;
  }).join("")}</ol>`;
}

function cards(inline, items) {
  return `<div class="cards">${items.map((item) => {
    const t = titled(item);
    if (!t) throw new Error(`guide: card without a bold title: ${item.slice(0, 40)}`);
    return `<div class="card"><h5>${esc(t.title)}</h5><p>${inline(t.body)}</p></div>`;
  }).join("")}</div>`;
}

function callout(inline, label, text, kind) {
  return `<div class="callout${kind ? ` ${kind}` : ""}"><b>${esc(label)}</b><div>${inline(text)}</div></div>`;
}

function buildGuide(options = {}) {
  const schema = options.schema || require("../config").SCHEMA;
  const manifest = options.manifest || readManifest();
  const byKey = new Map(schema.map((row) => [row.key, row]));
  const envTexts = parseEnvExample(options.envExample !== undefined ? options.envExample
    : fs.readFileSync(ENV_EXAMPLE_FILE, "utf8"), schema);
  const inline = makeInline(byKey);
  const port = byKey.get("observer.port") ? byKey.get("observer.port").default : 26410;
  const observerUrl = `http://127.0.0.1:${port}/`;
  const sections = groupSections(schema);
  const preset = options.preset || { presets: PRESETS, notes: PRESET_NOTES, extras: EXTRA_FEATURES };
  const rec = renderRecommended(preset, byKey, inline);
  const presetKeys = new Set(Object.keys(preset.presets.recommended));
  const masters = schema.filter((r) => /^(?:modules\.[^.]+|[^.]+)\.enabled$/.test(r.key)).length;

  const start = [
    para(inline, "Living New Eden is a living universe for EveJS. NPC factions hold territory, gain and lose influence, build stations, run an economy, move fleets and fight wars while you play. Most of it is simulated as records in the mod's own SQLite database, and battles far from players are settled by the mod's own resolver. Some effects are visible in the game: belt rats of the faction that holds a pirate system, empire navy fleets on belts in empire-held null-sec, standing for fighting pirates, faction buy contracts at stations."),
    "<h3>Install and enable</h3>",
    steps(inline, [
      "**EveJS Launcher**: install the mod, switch it on in its row and restart the game server. **Configure** opens the main settings (they are saved in `settings.json` next to the mod). The launcher preloads only `loader.js`, so the in-game job board and map windows are not available there.",
      "**Docker**: add `--require /app/mods/livingNewEden/loader.js` to the server command in `docker/entrypoint.sh`, after the other mods. For the job board and map windows add `--require /app/mods/livingNewEden/clientHook.js` before `shipWing` and other mods that patch the client handshake. Then `docker compose build init` and `docker compose up -d`. Keep the data directory on a volume.",
      "**Manual start**: the same `--require <path>/mods/livingNewEden/loader.js` on the node command of the server.",
    ]),
    para(inline, "Check the console (Docker: `docker compose logs server | grep LivingNewEden`). Expected: `ready (world process)`, `probe passed (...)` and a `services: ...` line with the state of every service."),
    "<h3>Launcher-only install: what is on after install</h3>",
    para(inline, "**Preset = Recommended** is the default: without a preset of your own the mod turns on the switches of the Recommended set (see Recommended settings), and the launcher form shows them on. Among them are the three switches of the launcher group **NPC ships in space**, which turn faction fleets near you into ships in space. Fleets far from players stay virtual: a record on the observer map, not a ship in space. To turn a feature off, switch it off in **Configure**; **Preset = None** turns the whole set off. Restart the server after a change. The ships in space come from:"),
    list(inline, [
      "**Live fleets**: [[modules.materialization.enabled]] (env `EVEJS_LNE_MATERIALIZATION_ENABLED`).",
      "**Live convoys and miners**: [[fleetExposure.enabled]] (env `EVEJS_LNE_FLEET_EXPOSURE_ENABLED`): convoys crossing your system and mining fleets STAGED there.",
      "**Live fleets at rest or passing through**: [[fleetExposure.presence.enabled]] (env `EVEJS_LNE_FLEET_EXPOSURE_PRESENCE_ENABLED`): every other fleet in your system, waiting, gathering, refitting or passing through, for example a STAGED mining fleet or a fleet in transit. It also needs [[battle.liveLossImport.enabled]] (on by default).",
    ]),
    para(inline, "While [[modules.materialization.enabled]] or [[fleetExposure.presence.enabled]] is off, the console prints `fleets stay virtual (no ships in space): turn on ...`, or `some fleets stay virtual (...)` when only the presence switch is missing, with the missing keys. Related mods: a Ship Maintenance Bay on every hull (`smbForEveryShip`) also needs `mods/customTypes/client/ApplyClientData.bat apply` with the client closed, and `shipWing` launches its copies from that bay."),
    para(inline, "More features, off by default. Each has its own switch; the reason it is not in the preset follows the colon:"),
    list(inline, preset.extras.map((item) => `[[${item.key}]]: ${item.why} Not in the preset: ${item.reason}.`)),
    "<h3>Where the settings live</h3>",
    para(inline, "Five layers; the higher one wins for each key:"),
    list(inline, [
      "defaults in `config.js`;",
      "the preset: **Preset** in the launcher or `EVEJS_LNE_PRESET`, Recommended when none is set (see Recommended settings);",
      "`settings.json` next to the mod (written by the launcher **Configure** dialog);",
      "`.env` next to the mod (copy `.env.example`; every key is documented there);",
      "environment variables `EVEJS_LNE_*`. With Docker, put them in the root `.env` next to `compose.yaml`; `compose.yaml` passes the names it lists, any other name goes into `environment:` of the `server` service in `compose.override.yaml`.",
    ], true),
    callout(inline, "Note", "A setting changes only after a **server restart**. A bad value logs a `config: warning` line and the lower layer applies. `node mods/livingNewEden/tools/effectiveConfig.js [--compose <file>] [--json]` prints the effective configuration and where each value comes from."),
    list(inline, [
      "Whole mod off: `EVEJS_LNE_ENABLED=0` (services do not start) or `EVEJS_LNE_NO_INSTALL=1` (no hooks at all).",
      "Mod data: `${EVEJS_DATA_ROOT}/mods/livingNewEden` (Docker: `/var/lib/evejs/mods/livingNewEden`), or `<EveJS folder>/_local/mods/livingNewEden` on a native install. Back it up with the rest of the server data, always with `world.sqlite-wal` and `world.sqlite-shm`.",
      "Other mods in the settings panel: the `label`, `description` and `group` of a field in `evejs-launcher.mod.json` can be a text or a map of languages (`{ \"en\": ..., \"pl\": ... }`); the panel shows the `en` text, else the first text. `EVEJS_MODS_LANGUAGE` (`auto` or en, pl, de, fr, ru, zh_CN, ja, ko, nl) sets the language of the messages of the small mods.",
    ]),
  ].join("\n");

  const how = [
    para(inline, "The whole galaxy is simulated, but almost all of it as data. A faction fleet far from players is a row in the database that moves on the map; it is not a ship in space. Only near a player, and only with the switches of the launcher group NPC ships in space on (see Getting started), does a fleet become live EveJS ships you can see and fight. When nobody is around, the fleet stays a record."),
    cards(inline, [
      "**No per-ship tick.** Every event (a fleet arriving, a review, a battle) has a due time in a deadline queue. A scheduler pass handles at most [[limits.maxDueEventsPerPass]] due events (default {{limits.maxDueEventsPerPass}}) in at most [[limits.maxSchedulerWorkMs]] ms (default {{limits.maxSchedulerWorkMs}}). Nothing runs per ship per tick, which keeps the server light even with hundreds of fleets.",
      "**Battles** far from players are settled by the mod's resolver from a snapshot. One battle is settled once, either virtually or live.",
      "**Factions** think in reviews: every [[strategy.reviewIntervalMs]] (default {{strategy.reviewIntervalMs}} of virtual time) a faction picks targets, fronts and operations. Territory changes through the occupation machine (influence, battles, time).",
      "**Load governor.** The mod samples the server tick. When the tick runs late, the governor moves to a stricter mode and the mod does less work per pass.",
      "**Downtime**: after a restart the mod catches up on missed time in bounded steps; a long downtime is not replayed completely.",
      "**Modules**: each core module has a switch (see the `modules` section of the reference). A module that is off keeps its tables; switching it on again continues from the stored state.",
    ]),
  ].join("\n");

  const recommended = [
    para(inline, "These switches make the world feel alive. **Preset = Recommended** is the default: a server without a preset of its own turns them on, and the launcher form shows them on."),
    para(inline, "A value you set yourself, in the launcher, `.env` or the environment, always wins: turn one feature off with its own switch. **Preset = None** in the launcher (or `EVEJS_LNE_PRESET=none`) turns the whole set off, also where a launcher switch still shows on; with None the war runs mostly out of sight. Restart the server after a change."),
    callout(inline, "Heavy", "marks switches that cost CPU: they put live ships in space or simulate many records. Watch **System > Mod status** (governor mode) and **System > Module cost** after turning them on.", "warn"),
    rec.table,
    "<h3>Env line to copy</h3>",
    para(inline, "Native install: paste into `.env` next to the mod. Docker: the root `.env` (or `environment:` of the `server` service in `compose.override.yaml`), then `docker compose up -d server`."),
    rec.envBlock,
    "<h3>More features, not in the preset</h3>",
    para(inline, "These switches stay off with the preset. Turn them on one per restart if you want them; each row says why it is not in the preset. A switch whose dependency is off stays off, with a reason like `dependency_disabled:<module>` or `disabled_by_dependency` in the `services:` line."),
    rec.extraTable,
    para(inline, "More flags that are off by default are in the reference below: every `...enabled` row with default `false`. Faction loot crates, DED complexes, world bosses, seasons, nemesis captains, incursions, bounty hunters and others each have their own switch."),
  ].join("\n");

  const observer = [
    para(inline, `A read-only page in your browser: \`${observerUrl}\`. No login; it only shows data and changes nothing in the game. Docker publishes the port only on \`127.0.0.1\` of the host; keep it that way, because the page has no login. Another port: [[observer.port]]. Off: [[observer.enabled]].`),
    `<div class="plain tw"><table><thead><tr><th>Tab</th><th>What is there</th></tr></thead><tbody>${OBSERVER_TABS.map(([t, d]) => `<tr><td><strong>${esc(t)}</strong></td><td>${inline(d)}</td></tr>`).join("")}</tbody></table></div>`,
    "<h3>What to look at</h3>",
    list(inline, [
      "**System > Mod status**: the services, the probe result, the database state and the load governor mode. Start here after every restart.",
      "**System > Module cost**: which module takes the most time.",
      "**System > Effective config**: every flag and where its value comes from (needs [[observer.effectiveConfigEnabled]]).",
      "**Other > NPC pilot population** (with [[population.enabled]]): pilots by state DOCKED / ACTIVE / TRAVEL / POD, the tiers near players, the event rate and the flush. With [[population.activeLife.enabled]] it also shows the docked share against the target {{population.activeLife.targetDockedPermille}} per mille (40 %).",
      "**Map**: system control, fronts and fleets; extra layers for players, events and NPC pilots when those features are on.",
      "**War and territory > occupation**: systems in transition between controllers.",
    ]),
    para(inline, `Other pages on the same port: \`${observerUrl}killboard.html\` (kill board, with its feature on) and \`${observerUrl}settings.html\` (the mod settings panel opened by \`!settings\`, allowed characters only). API: \`GET /api/views\` and \`GET /api/views/<id>\`.`),
  ].join("\n");

  const faq = `<div class="faq">${FAQ.map((f) => `<details><summary>${esc(f.q)}</summary><div>${f.a.map((p) => para(inline, p)).join("")}</div></details>`).join("\n")}</div>`
    + para(inline, "Chat commands: `!mods` in Local lists the commands of the installed mods. With the matching features on: `!front`, `!jobs`, `!map`, `!board`, `!settings`.");

  const reference = [
    para(inline, `All ${schema.length} settings in ${sections.length} sections, in the order of \`config.js\`. ${masters} rows are module or master switches. Each row shows the key (for \`settings.json\`), the env name (for \`.env\` and the environment; click it to copy), the type, the default and the range. A number outside the range is clamped to it with a warning. Booleans take 1, 0, true or false.`),
    `<div class="searchbar"><div class="sbox">${ICON_SEARCH}<input id="q" type="search" placeholder="Search ${schema.length} settings by key, env name or text" autocomplete="off" aria-label="Search settings"><kbd>/</kbd></div>`
      + "<button type=\"button\" class=\"btn\" id=\"expand\">Expand all</button><button type=\"button\" class=\"btn\" id=\"collapse\">Collapse all</button>"
      + "<span id=\"hits\" aria-live=\"polite\"></span></div>",
    renderReference(sections, byKey, inline, envTexts, presetKeys),
  ].join("\n");

  const toc = [["start", "Getting started"], ["how", "How it works"], ["recommended", "Recommended settings"],
    ["observer", "Observer panel"], ["faq", "FAQ and troubleshooting"], ["reference", "Settings reference"]];
  const versions = manifest.evejsVersions.length ? `EveJS ${manifest.evejsVersions.join(", ")}` : "EveJS";
  const num = (i) => String(i + 1).padStart(2, "0");
  const sideSecs = sections.map((sec) => `<li><a href="#s-${esc(sec.name)}">${esc(sec.name)}<i>${sec.rows.length}</i></a></li>`).join("");
  const stat = (value, label) => `<div><b>${esc(String(value))}</b><span>${esc(label)}</span></div>`;
  const parts = [start, how, recommended, observer, faq, reference];
  const titles = ["Getting started", "How it works", "Recommended settings: make the world feel alive", "Observer panel",
    "FAQ and troubleshooting", "Settings reference"];

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="description" content="Living New Eden for EveJS: tutorial, recommended settings, troubleshooting and the full settings reference.">
<title>Living New Eden Guide</title>
<style>${CSS}</style>
</head>
<body>
<header class="topbar">
<button type="button" class="iconbtn" id="menu" aria-label="Contents">${ICON_MENU}</button>
<a class="brand" href="#top">${LOGO}<span>Living New Eden</span><span class="vp">v${esc(manifest.version)}</span></a>
<span class="sp"></span>
<nav class="toplinks" aria-label="Main"><a class="hide" href="#start">Guide</a><a class="hide" href="#recommended">Setup</a><a href="#reference">Settings</a><a href="https://github.com/SarJin91/EVEjsMods">GitHub</a></nav>
<button type="button" class="iconbtn" id="theme" aria-label="Switch light or dark theme">${ICON_THEME}</button>
</header>
<section class="hero" id="top"><div class="in">
<span class="eyebrow">Mod for ${esc(versions)} &middot; v${esc(manifest.version)}</span>
<h1>A <span>living universe</span> for EveJS</h1>
<p class="lead">NPC factions hold territory, run an economy, move fleets and fight wars while you play. This guide shows how to set it up, what to turn on first and what every setting does.</p>
<div class="cta"><a class="btn primary" href="#start">Get started</a><a class="btn" href="#recommended">Recommended settings</a><a class="btn" href="#reference">Browse all settings</a></div>
<div class="stats">${stat(schema.length, "settings")}${stat(sections.length, "sections")}${stat(masters, "module and master switches")}${stat(rec.count, "recommended switches")}</div>
</div></section>
<div class="layout">
<aside class="side" aria-label="Contents">
<h4>Guide</h4>
<ol>${toc.map(([id, t], i) => `<li><a href="#${id}"><span class="n">${num(i)}</span>${esc(t)}</a></li>`).join("")}</ol>
<h4>Settings sections</h4>
<ul class="secs">${sideSecs}</ul>
</aside>
<main>
${toc.map(([id], i) => part(id, `${num(i)} / ${toc[i][1]}`, titles[i], parts[i])).join("\n")}
</main>
</div>
<footer><div class="in"><span>Living New Eden v${esc(manifest.version)} &middot; generated from <code>config.js</code> by <code>tools/buildGuide.js</code></span>
<span>More: <code>README.md</code>, <code>docs/operator-runbook.md</code>, <code>docs/player-guide.md</code></span></div></footer>
<div class="toast" id="toast" role="status"></div>
<script>${SCRIPT}</script>
</body>
</html>
`;
  const known = new Set(schema.map((row) => row.env));
  known.add(NO_INSTALL_ENV);
  const unknown = [...new Set([...html.matchAll(ENV_NAME_RE)].map((m) => m[0]).filter((n) => !known.has(n)))];
  if (unknown.length > 0) throw new Error(`guide: unknown env names ${unknown.join(", ")}`);
  return html;
}

function main(argv) {
  const html = buildGuide();
  if (argv.includes("--check")) {
    const current = fs.existsSync(OUT_FILE) ? fs.readFileSync(OUT_FILE, "utf8").replace(/\r\n/g, "\n") : null;
    if (current !== html) {
      process.stdout.write("docs/guide.html is stale: run node tools/buildGuide.js\n");
      return 1;
    }
    process.stdout.write("docs/guide.html is up to date\n");
    return 0;
  }
  fs.writeFileSync(OUT_FILE, html);
  const counts = descriptionSources();
  process.stdout.write(`wrote ${path.relative(MOD_DIR, OUT_FILE)} (${Buffer.byteLength(html)} bytes); descriptions: `
    + `launcher ${counts.launcher}, .env.example ${counts.envExample}, origin ${counts.origin}\n`);
  return 0;
}

function descriptionSources(schema = require("../config").SCHEMA, envExample = fs.readFileSync(ENV_EXAMPLE_FILE, "utf8")) {
  const envTexts = parseEnvExample(envExample, schema);
  const counts = { launcher: 0, envExample: 0, origin: 0 };
  for (const row of schema) counts[descriptionSource(row, envTexts)] += 1;
  return counts;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { OUT_FILE, buildGuide, sanitize, parseEnvExample, envDescription, descriptionSources };
