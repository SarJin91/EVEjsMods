"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { resolveConfig } = require("../config");
const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../lib/adapter/locator");
const { readStaticMapFrom } = require("../lib/adapter/staticMap");
const { buildUniverseGraph } = require("../lib/graph/universeGraph");
const { HULL_GROUPS, FLEET_ROLES, OPERATION_TYPES } = require("../lib/fleets/schema");
const { createHostility } = require("../lib/battle/data/hostility");
const { REGISTRY_DATA_V1, createFactionRegistry } = require("../lib/strategy/registry");
const { civilSettingsOf, EMPIRE_KIND } = require("../lib/stations/civil/schema");
const { siteCandidates } = require("../lib/stations/civil/sites");
const { buildSdeWorld, loadSecurityBand } = require("./campaign/sdeWorld");

const MOD_DIR = path.resolve(__dirname, "..");
const DEFAULT_SDE_DIR = path.resolve(MOD_DIR, "..", "..", "_local", "sde", "eve-online-static-data-3396210-jsonl");

function parseArgs(argv) {
  const opts = { sde: DEFAULT_SDE_DIR, json: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${a} needs a value`);
      return argv[i];
    };
    if (a === "--sde") opts.sde = next();
    else if (a === "--json") opts.json = next();
    else throw new Error(`unknown argument ${a}`);
  }
  return opts;
}

function buildRegistry(config) {
  const S = config.strategy;
  return createFactionRegistry(REGISTRY_DATA_V1, { hullGroups: HULL_GROUPS, fleetRoles: FLEET_ROLES,
    operationTypes: OPERATION_TYPES, hostility: createHostility(), maxFactions: S.maxRegistryFactions,
    maxCampaignSystems: S.maxCampaignSystems, maxShipsPerFleet: config.fleets.maxShipsPerFleet,
    maxCompositionEntries: config.fleets.maxCompositionEntries, maxResourceUnits: S.maxResourceUnits });
}

function computeSiteTable({ graph, registry, settings }) {
  const rows = [];
  for (const entry of registry.listFactions()) {
    if (entry.kind !== EMPIRE_KIND) continue;
    const r = siteCandidates({ factionId: entry.factionId, kind: entry.kind, bands: settings.bands, graph,
      excludeSystemIds: settings.excludeSystemIds });
    const bands = {};
    for (const band of settings.bands) {
      const n = r.ok ? r.candidates.filter((c) => c.band === band).length : 0;
      bands[band] = { candidates: n, target: settings.targets[band], fits: n >= settings.targets[band] };
    }
    rows.push({ factionId: entry.factionId, mode: r.ok ? "ready" : r.reason, bands });
  }
  return rows.sort((a, b) => a.factionId - b.factionId);
}

function formatTable(rows, bands) {
  const lines = ["| faction | mode | " + bands.map((b) => `${b} candidates / target`).join(" | ") + " |",
    "|---|---|" + bands.map(() => "---|").join("")];
  for (const r of rows) {
    const cells = bands.map((b) => `${r.bands[b].candidates} / ${r.bands[b].target}${r.bands[b].fits ? "" : " SHORT"}`);
    lines.push(`| ${r.factionId} | ${r.mode} | ${cells.join(" | ")} |`);
  }
  return `${lines.join("\n")}\n`;
}

function measure(opts) {
  const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
  if (!found.ok) return { ok: false, reason: "SERVER_SRC_NOT_FOUND" };
  const sde = buildSdeWorld(opts.sde);
  if (!sde.ok) return sde;
  const band = loadSecurityBand(found.srcDir);
  if (!band.ok) return band;
  const map = readStaticMapFrom(sde.world.worldData, band.band, {});
  if (!map.ok) return map;
  const built = buildUniverseGraph(map.map);
  if (!built.ok) return { ok: false, reason: "GRAPH_INVALID", detail: built.reason };
  const resolved = resolveConfig({ modDir: MOD_DIR, env: {} });
  if (!resolved.ok) return { ok: false, reason: "CONFIG_INVALID" };
  const civil = civilSettingsOf(resolved.config);
  if (!civil.ok) return { ok: false, reason: civil.reason, detail: civil.detail };
  const reg = buildRegistry(resolved.config);
  if (!reg.ok) return { ok: false, reason: "REGISTRY_INVALID", detail: reg.detail };
  const rows = computeSiteTable({ graph: built.graph, registry: reg.registry, settings: civil.settings });
  return { ok: true, sdeBuild: sde.world.sdeBuild, bands: [...civil.settings.bands], rows };
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stdout.write(`civilSites: FAIL ${err.message}\n`);
    process.exitCode = 1;
    return;
  }
  const r = measure(opts);
  if (!r.ok) {
    process.stdout.write(`civilSites: FAIL ${r.reason}${r.detail ? ` ${r.detail}` : ""}\n`);
    process.exitCode = 1;
    return;
  }
  if (opts.json) fs.writeFileSync(opts.json, JSON.stringify(r, null, 2));
  process.stdout.write(`civilSites: SDE build ${r.sdeBuild === null ? "unknown" : r.sdeBuild}; cell = candidate `
    + "systems of the empire in the band (excluded systems skipped) / configured target\n");
  process.stdout.write(formatTable(r.rows, r.bands));
}

if (require.main === module) main();

module.exports = { parseArgs, computeSiteTable, formatTable, measure };
