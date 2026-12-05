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
const { ownSpaceBelt, borderCandidates } = require("../lib/strategy/ai/border");
const { buildSdeWorld, loadSecurityBand } = require("./campaign/sdeWorld");

const MOD_DIR = path.resolve(__dirname, "..");
const DEFAULT_SDE_DIR = path.resolve(MOD_DIR, "..", "..", "_local", "sde", "eve-online-static-data-3396210-jsonl");
const EMPIRE_REACH_KEY = "empireMaxReachJumps";
const MAX_DEPTH = 15;
const DEFAULT_DEPTHS = Object.freeze(Array.from({ length: MAX_DEPTH }, (_, i) => i + 1));

function parseArgs(argv) {
  const opts = { sde: DEFAULT_SDE_DIR, depths: DEFAULT_DEPTHS, json: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${a} needs a value`);
      return argv[i];
    };
    if (a === "--sde") opts.sde = next();
    else if (a === "--json") opts.json = next();
    else if (a === "--depths") {
      const list = next().split(",").map((v) => Number(v.trim()));
      if (list.length === 0 || !list.every((v) => Number.isSafeInteger(v) && v >= 0 && v <= MAX_DEPTH)) {
        throw new Error(`--depths needs integers 0..${MAX_DEPTH}`);
      }
      opts.depths = [...new Set(list)].sort((x, y) => x - y);
    } else throw new Error(`unknown argument ${a}`);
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

function computeBeltTable(input) {
  const { graph, registry, hostility, depths, maxBfsSystems } = input;
  const rows = [];
  for (const entry of registry.listFactions()) {
    const doctrine = registry.getDoctrine(entry.doctrineId);
    if (!doctrine || doctrine.borderReachKey !== EMPIRE_REACH_KEY) continue;
    const f = entry.factionId;
    const cells = [];
    for (const depth of depths) {
      const jumps = Math.max(0, Math.min(depth, input.routeMaxJumps));
      const r = ownSpaceBelt({ factionId: f, ownSpace: doctrine.ownSpace, homeRegionIds: entry.homeRegionIds,
        systemsOfClass: (c) => graph.getSystemsBySecClass(c), getSystem: (id) => graph.getSystem(id),
        neighbors: (id) => graph.getNeighbors(id), maxJumps: jumps, maxSystems: maxBfsSystems,
        isFriendly: (o) => hostility(f, o) === false });
      if (r.mode !== "ready") {
        cells.push({ depth, mode: r.mode, reason: r.reason, beltSystems: 0, nullsecTargets: 0 });
        continue;
      }
      const targets = borderCandidates({ reach: r.reach, theatre: [], expansion: [],
        secClasses: doctrine.targetSecClasses || [], getSystem: (id) => graph.getSystem(id), limit: r.reach.size });
      cells.push({ depth, mode: "ready", beltSystems: r.reach.size, nullsecTargets: targets.length,
        sources: r.sources });
    }
    rows.push({ factionId: f, doctrineId: doctrine.doctrineId, active: registry.isActive(f), cells });
  }
  return rows.sort((a, b) => a.factionId - b.factionId);
}

function formatTable(rows, depths) {
  const lines = ["| faction | doctrine | active | " + depths.map((d) => `${d}j belt / null`).join(" | ") + " |",
    "|---|---|---|" + depths.map(() => "---|").join("")];
  for (const r of rows) {
    const cells = r.cells.map((c) => (c.mode === "ready" ? `${c.beltSystems} / ${c.nullsecTargets}`
      : `off (${c.reason})`));
    lines.push(`| ${r.factionId} | ${r.doctrineId} | ${r.active ? "yes" : "no"} | ${cells.join(" | ")} |`);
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
  const config = resolved.config;
  const reg = buildRegistry(config);
  if (!reg.ok) return { ok: false, reason: "REGISTRY_INVALID", detail: reg.detail };
  const rows = computeBeltTable({ graph: built.graph, registry: reg.registry, hostility: createHostility(),
    depths: opts.depths, routeMaxJumps: config.graph.routeMaxJumps, maxBfsSystems: config.strategy.maxBfsSystems });
  return { ok: true, sdeBuild: sde.world.sdeBuild, depths: opts.depths, rows };
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stdout.write(`beltReach: FAIL ${err.message}\n`);
    process.exitCode = 1;
    return;
  }
  const r = measure(opts);
  if (!r.ok) {
    process.stdout.write(`beltReach: FAIL ${r.reason}${r.detail ? ` ${r.detail}` : ""}\n`);
    process.exitCode = 1;
    return;
  }
  if (opts.json) fs.writeFileSync(opts.json, JSON.stringify(r, null, 2));
  process.stdout.write(`beltReach: SDE build ${r.sdeBuild === null ? "unknown" : r.sdeBuild}; cell = belt systems / `
    + "capturable systems of the doctrine target classes in the belt (excluded regions skipped)\n");
  process.stdout.write(formatTable(r.rows, r.depths));
}

if (require.main === module) main();

module.exports = { parseArgs, computeBeltTable, formatTable, measure };
