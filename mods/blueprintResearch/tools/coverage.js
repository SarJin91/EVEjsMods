"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DEFAULTS } = require("../config");
const { formatCoverageLine } = require("../lib/service/coverageService");
const facts = require("./coverageFacts");

const USAGE = "usage: node mods/blueprintResearch/tools/coverage.js [--sde <dir>] [--packs <dir>] [--json] "
  + "[--write-facts] [--gating]";
const GATING_EXAMPLES = 20;

function parseArgs(argv) {
  const args = { sde: facts.DEFAULT_SDE, sdeGiven: false, packs: facts.DEFAULT_PACKS, json: false, writeFacts: false,
    gating: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--sde") {
      args.sde = path.resolve(String(argv[++index] || ""));
      args.sdeGiven = true;
    } else if (arg === "--packs") {
      args.packs = path.resolve(String(argv[++index] || ""));
    } else if (arg === "--json") {
      args.json = true;
    } else if (arg === "--write-facts") {
      args.writeFacts = true;
    } else if (arg === "--gating") {
      args.gating = true;
    } else {
      return { error: `unknown argument ${arg}` };
    }
  }
  return args;
}

async function loadFacts(args) {
  const sdeThere = fs.existsSync(path.join(args.sde, "blueprints.jsonl"));
  if (!sdeThere && (args.sdeGiven || args.writeFacts)) throw new Error(`SDE not found in ${args.sde}`);
  if (!sdeThere) return { data: facts.readJson(facts.FACTS_FILE), from: facts.FACTS_FILE };
  return { data: await facts.buildFacts(args.sde, facts.readPacks(args.packs) || []), from: args.sde };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) {
    console.log(`${args.error}\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  const loaded = await loadFacts(args);
  if (args.writeFacts) {
    fs.writeFileSync(facts.FACTS_FILE, `${JSON.stringify(loaded.data)}\n`);
    console.log(`facts written: ${facts.FACTS_FILE} (${fs.statSync(facts.FACTS_FILE).size} bytes, `
      + `${loaded.data.blueprints.length} blueprints)`);
  }
  const packs = facts.readPacks(args.packs) || [];
  const started = Date.now();
  const cfg = args.gating ? { ...DEFAULTS, gatingEnabled: true } : { ...DEFAULTS };
  const starterIds = [...cfg.starterTypeIds, ...(args.gating ? facts.outlandsStarterIds() || [] : [])];
  const run = facts.runCoverage({ facts: loaded.data, packs, packPathsDoc: facts.readJson(facts.PACK_PATHS_FILE),
    cfg, starterIds, gating: args.gating });
  const ms = Date.now() - started;
  const problems = [...run.problems, ...facts.checkPackDeclarations(packs, run.packPaths)];
  const fresh = facts.newOrphans(run.result, facts.readJson(facts.EXCEPTIONS_FILE));
  const freshIds = new Set(fresh.map((orphan) => orphan.typeId));
  const gating = args.gating ? gatingSummary(run) : null;
  if (args.json) {
    const { total, covered, byPath, labOnly, excluded, orphans } = run.result;
    console.log(JSON.stringify({ source: loaded.from, total, covered, byPath, labOnly, excluded, orphans,
      newOrphans: fresh, problems, ...(gating ? { gating } : {}) }, null, 2));
  } else {
    console.log(`source: ${loaded.from}`);
    console.log(formatCoverageLine(run.result, 0, ms));
    console.log(`paths: ${Object.entries(run.result.byPath).map(([key, n]) => `${key}=${n}`).join(" ")}`);
    for (const problem of problems) console.log(`problem: ${problem}`);
    for (const orphan of run.result.orphans) {
      console.log(`${freshIds.has(orphan.typeId) ? "NEW " : ""}${orphan.typeId} ${orphan.name}`);
    }
    console.log(`orphans=${run.result.orphans.length} new=${fresh.length}`);
    if (gating) printGating(gating);
  }
  if (problems.length > 0 || fresh.length > 0 || (gating && gating.deadEnds.length > 0)) process.exitCode = 1;
}

function pairText(run, pair) {
  const name = (typeId) => {
    const entry = run.catalog.byProduct(typeId);
    return entry ? entry.productName : `type ${typeId}`;
  };
  return `${name(pair.typeId)} (${pair.typeId}) requires ${name(pair.componentTypeId)} (${pair.componentTypeId})`;
}

function gatingSummary(run) {
  const examples = (list) => list.slice(0, GATING_EXAMPLES).map((pair) => pairText(run, pair));
  return { ...run.gate.size, deadEnds: run.deadEnds.map((pair) => pairText(run, pair)),
    droppedExamples: examples(run.gate.dropped) };
}

function printGating(gating) {
  console.log(`gating: gated=${gating.gated} edges=${gating.edges} invention=${gating.invention} `
    + `droppedUncovered=${gating.droppedUncovered} deadEnds=${gating.deadEnds.length}`);
  for (const text of gating.droppedExamples) console.log(`dropped: ${text}`);
  for (const text of gating.deadEnds.slice(0, GATING_EXAMPLES)) console.log(`dead end: ${text}`);
}

main().catch((err) => {
  console.log(`coverage failed - ${(err && err.stack) || err}`);
  process.exitCode = 1;
});
