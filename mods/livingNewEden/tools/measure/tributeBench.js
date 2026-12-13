#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");

const { SCHEMA } = require("../../config");
const { parseComposeEnv } = require("../liveSim/compose");
const { FACTIONS_V1 } = require("../../lib/strategy/data/factions");
const { rowBoundsOfConfig, rowBoundOverflow } = require("../../lib/strategy/reviewBound");
const { TRIBUTE_MARKER_ROWS } = require("../../lib/strategy/reviewRows");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const DEFAULT_COMPOSE = path.resolve(MOD_DIR, "..", "..", "compose.yaml");
const REVIEW_PERMILLE = 1100;
const REVIEW_SLACK_MS = 0.5;
const WALL_PERMILLE = 1150;
const OFF_WALL_PERMILLE = 1200;
const PERMILLE = 1000;
const MS_PER_S = 1000;
const TRIBUTE_READ = "strategy.tributeReadMs";
const TRIBUTE_STATION_READ = "strategy.tributeStationReadMs";
const REVIEW_NAMES = Object.freeze(["strategy.reviewReadMs", "strategy.decideMs"]);
const READ_FAILED = "TRIBUTE_READ_FAILED";
const THREW_RE = /THREW/i;
const PREFIX = "tribute-bench:";
const CAMPAIGN_REFUSED = "CAMPAIGN_REFUSED";

const RECIPIENTS = Object.freeze([...new Set(FACTIONS_V1.map((f) => f.tributeTo)
  .filter((r) => Number.isSafeInteger(r)))].sort((a, b) => a - b));
const PAYERS = Object.freeze(FACTIONS_V1.filter((f) => Number.isSafeInteger(f.tributeTo)).map((f) => f.factionId)
  .sort((a, b) => a - b));

const DEFAULTS = Object.freeze({ days: 1, seed: 1, factions: Object.freeze([...PAYERS, ...RECIPIENTS]), sde: null,
  compose: DEFAULT_COMPOSE, maxWallS: 300, json: null, budget: "real", dryRun: false, help: false });

const USAGE = "usage: node mods/livingNewEden/tools/measure/tributeBench.js [--days 1] [--seed 1] "
  + "[--factions a,b,...] [--sde <dir>] [--compose compose.yaml] [--max-wall-s 300] [--budget real|fixed] "
  + "[--json <file>] [--dry-run] [--help]";

class UsageError extends Error {}

const fmt = (v) => (typeof v === "number" && Number.isFinite(v) ? String(Math.round(v * 100) / 100) : "-");

function statOf(run, name) {
  const s = run && run.observe ? run.observe[name] : null;
  return s && Number.isFinite(s.n) ? s : { n: 0, p50: 0, p95: 0, max: 0 };
}

function lastSample(run) {
  const list = run && Array.isArray(run.samples) ? run.samples : [];
  return list.length > 0 ? list[list.length - 1] : null;
}

function tributeConvoys(run) {
  const s = lastSample(run);
  return (s && s.global && s.global.tribute && s.global.tribute.convoys) || {};
}

function convoyTotal(convoys) {
  let n = 0;
  for (const row of Object.values(convoys)) for (const v of Object.values(row || {})) n += Number(v) || 0;
  return n;
}

function readFailures(run) {
  let n = 0;
  for (const s of (run && run.samples) || []) {
    for (const m of Object.values(s.perFaction || {})) {
      const notes = (m && m.reviewNotes) || {};
      if (Number(notes[READ_FAILED]) > 0) n += Number(notes[READ_FAILED]);
    }
  }
  for (const [k, v] of Object.entries((run && run.counts) || {})) if (k.includes(READ_FAILED) && v > 0) n += v;
  for (const f of (run && run.failures) || []) if (String(f).includes(READ_FAILED)) n += 1;
  return n;
}

function threwOf(run) {
  const out = Object.entries((run && run.counts) || {}).filter(([k, v]) => THREW_RE.test(k) && v > 0)
    .map(([k, v]) => `${k}=${v}`);
  for (const f of (run && run.failures) || []) if (THREW_RE.test(String(f))) out.push(String(f));
  return out.sort();
}

function recipientInfo(run) {
  const s = lastSample(run);
  const rec = (s && s.global && s.global.tribute && s.global.tribute.recipient) || {};
  const out = {};
  for (const [f, r] of Object.entries(rec)) out[f] = { liveFleets: r.liveFleets, liveShips: r.liveShips };
  return out;
}

function checkT1(on, limits) {
  const s = statOf(on, TRIBUTE_READ);
  const st = statOf(on, TRIBUTE_STATION_READ);
  const missing = s.n === 0 ? TRIBUTE_READ : st.n === 0 ? TRIBUTE_STATION_READ : null;
  if (missing !== null) return { id: "T1", ok: false, line: `T1 FAIL TRIBUTE_NOT_EXERCISED (0 samples of ${missing})` };
  const part = (label, value) => `${label}=${fmt(value)} ms ${value <= limits.sliceMs ? "<=" : ">"} slice`;
  const ok = [s.p95, st.p95, st.max].every((v) => v <= limits.sliceMs);
  return { id: "T1", ok, line: `T1 ${ok ? "PASS" : "FAIL"} scheduler.sliceMs=${fmt(limits.sliceMs)}: `
    + `${part("p95 tributeReadMs", s.p95)} (n=${s.n}); ${part("p95 tributeStationReadMs", st.p95)}, `
    + `${part("max", st.max)} (n=${st.n})` };
}

function checkT2(off, on, limits) {
  const parts = [];
  let ok = true;
  for (const name of REVIEW_NAMES) {
    const a = statOf(off, name);
    const b = statOf(on, name);
    const cap = (a.p95 * limits.reviewPermille) / PERMILLE + limits.reviewSlackMs;
    const fine = a.n > 0 && b.n > 0 && b.p95 <= cap;
    if (!fine) ok = false;
    const short = name.slice(name.indexOf(".") + 1);
    parts.push(a.n === 0 || b.n === 0 ? `${short} NO_SAMPLES (off n=${a.n}, on n=${b.n})`
      : `${short} on=${fmt(b.p95)} ${fine ? "<=" : ">"} ${fmt(cap)} (off=${fmt(a.p95)})`);
  }
  return { id: "T2", ok, line: `T2 ${ok ? "PASS" : "FAIL"} p95 ${parts.join("; ")}` };
}

function checkT3(off) {
  const n = statOf(off, TRIBUTE_READ).n;
  const convoys = convoyTotal(tributeConvoys(off));
  const ok = n === 0 && convoys === 0;
  return { id: "T3", ok, line: `T3 ${ok ? "PASS" : "FAIL"} off: ${TRIBUTE_READ} samples=${n}, TRIBUTE convoys=${convoys}` };
}

function checkT4(off, on) {
  if (!off || !off.config || !on || !on.config) return { id: "T4", ok: false, line: "T4 FAIL NO_CONFIG" };
  const a = rowBoundsOfConfig(off.config).review;
  const b = rowBoundsOfConfig(on.config).review;
  const delta = Number.isFinite(a) && Number.isFinite(b) ? b - a : null;
  const limit = on.config.persistence ? on.config.persistence.maxRowsPerTransaction : null;
  const overflow = rowBoundOverflow(rowBoundsOfConfig(on.config), limit);
  const offWarnings = new Set(off.configWarnings || []);
  const extra = (on.configWarnings || []).filter((w) => !offWarnings.has(w));
  const ok = delta === TRIBUTE_MARKER_ROWS && overflow === null && extra.length === 0;
  return { id: "T4", ok, line: `T4 ${ok ? "PASS" : "FAIL"} review rows on-off=${delta === null ? "-" : delta} `
    + `(expected ${TRIBUTE_MARKER_ROWS}), overflow=${overflow === null ? "none" : overflow}, `
    + `new config warnings=${extra.length === 0 ? "none" : extra.join(" | ")}` };
}

function checkT5(off, on, limits) {
  const cap = ((off && off.wallMs) || 0) * limits.wallPermille / PERMILLE;
  const wallOk = Number.isFinite(on && on.wallMs) && on.wallMs <= cap;
  const threw = threwOf(on);
  const failed = readFailures(on);
  const ok = wallOk && threw.length === 0 && failed === 0;
  return { id: "T5", ok, line: `T5 ${ok ? "PASS" : "FAIL"} wall on=${fmt(on && on.wallMs)} ms ${wallOk ? "<=" : ">"} `
    + `${fmt(cap)} (off=${fmt(off && off.wallMs)}), THREW=${threw.length === 0 ? "none" : threw.join(",")}, `
    + `${READ_FAILED}=${failed}` };
}

function refusedOf(run) {
  if (!run) return "NO_RUN";
  const samples = Array.isArray(run.samples) ? run.samples.length : 0;
  if (samples > 0) return null;
  const failures = Array.isArray(run.failures) && run.failures.length > 0 ? run.failures.join("; ") : "no sample";
  return failures;
}

function evaluateTributeBench(off, on, limits) {
  const refused = [["off", refusedOf(off)], ["on", refusedOf(on)]].filter(([, why]) => why !== null);
  if (refused.length > 0) {
    const line = `${CAMPAIGN_REFUSED} ${refused.map(([side, why]) => `${side}: ${why}`).join(" | ")}`;
    return { ok: false, rows: [{ id: CAMPAIGN_REFUSED, ok: false, line }], info: {} };
  }
  const rows = [checkT1(on, limits), checkT2(off, on, limits), checkT3(off), checkT4(off, on),
    checkT5(off, on, limits)];
  const counts = (on && on.counts) || {};
  const info = {
    convoys: tributeConvoys(on),
    tributeDispatched: Number.isFinite(counts["logistics.tributeDispatched"]) ? counts["logistics.tributeDispatched"]
      : null,
    recipient: { off: recipientInfo(off), on: recipientInfo(on) },
    samples: { off: statOf(off, TRIBUTE_READ).n, on: statOf(on, TRIBUTE_READ).n,
      reviewOff: statOf(off, REVIEW_NAMES[0]).n, reviewOn: statOf(on, REVIEW_NAMES[0]).n },
  };
  return { ok: rows.every((r) => r.ok), rows, info };
}

function summaryLine(result) {
  const failed = result.rows.filter((r) => !r.ok).map((r) => r.id);
  return `${PREFIX} ${failed.length === 0 ? "PASS" : `FAIL ${failed.join(",")}`}`;
}

function parseArgs(argv) {
  const out = { ...DEFAULTS, factions: [...DEFAULTS.factions] };
  const num = (a, v) => {
    const n = Number(v);
    if (v === undefined || !Number.isFinite(n)) throw new UsageError(`${a} needs a number`);
    return n;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === "--help" || a === "-h") {
      out.help = true;
      continue;
    }
    if (a === "--dry-run") {
      out.dryRun = true;
      continue;
    }
    if (typeof v !== "string" || v.startsWith("--")) throw new UsageError(`${a} needs a value`);
    if (a === "--days") out.days = num(a, v);
    else if (a === "--seed") out.seed = num(a, v);
    else if (a === "--max-wall-s") out.maxWallS = num(a, v);
    else if (a === "--factions") out.factions = v.split(",").map((x) => Number(x.trim())).filter(Number.isSafeInteger);
    else if (a === "--sde") out.sde = path.resolve(v);
    else if (a === "--compose") out.compose = path.resolve(v);
    else if (a === "--json") out.json = path.resolve(v);
    else if (a === "--budget") {
      if (v !== "real" && v !== "fixed") throw new UsageError("--budget needs real|fixed");
      out.budget = v;
    } else throw new UsageError(`unknown argument ${a}`);
    i += 1;
  }
  if (!(Number.isSafeInteger(out.days) && out.days >= 1)) throw new UsageError("--days needs an integer >= 1");
  if (out.factions.length === 0) throw new UsageError("--factions needs faction ids");
  return out;
}

function tributeSetsOf(composeText) {
  const parsed = parseComposeEnv(composeText);
  if (!parsed.ok) return { ok: false, reason: "COMPOSE_INVALID", detail: parsed.detail || parsed.reason };
  const set = {};
  for (const row of SCHEMA) {
    if (!row.key.startsWith("tribute.") || row.key === "tribute.enabled" || !row.env) continue;
    const value = parsed.values[row.env];
    if (typeof value === "string" && value !== "") set[row.key] = value;
  }
  return { ok: true, set };
}

function campaignOpts(args, set, enabled, dbDir) {
  return { days: args.days, seed: args.seed, restart: "none", budget: args.budget, factions: [...args.factions],
    set: { ...set, "tribute.enabled": enabled ? "1" : "0" }, dbDir,
    ...(args.sde ? { sde: args.sde } : {}) };
}

function wallOf(report) {
  let ms = 0;
  for (const s of report.samples || []) ms += (s.global && Number(s.global.wallMs)) || 0;
  return ms;
}

async function runOne(bench, args, set, enabled, out) {
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "lne-tribute-bench-"));
  try {
    const opts = campaignOpts(args, set, enabled, dbDir);
    const cfg = bench.benchConfig(opts, dbDir);
    const report = await bench.runCampaign({ ...opts, logger: { log: (l) => out(`  ${l}`),
      logError: (m, e) => out(`  ${m}: ${String((e && e.message) || e)}`) } });
    return { samples: report.samples || [], wallMs: wallOf(report), totalMs: report.wall,
      configWarnings: (report.header && report.header.configWarnings) || [], counts: report.counts || {},
      observe: report.observe || null, failures: report.failures || [], config: cfg.ok ? cfg.config : null };
  } finally {
    fs.rmSync(dbDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

async function main(argv, io = {}) {
  const out = io.out || ((s) => process.stdout.write(`${s}\n`));
  let args;
  let sets;
  try {
    args = parseArgs(argv);
    if (args.help) {
      out(USAGE);
      return 0;
    }
    if (!fs.existsSync(args.compose)) throw new UsageError(`missing compose file: ${args.compose}`);
    sets = tributeSetsOf(fs.readFileSync(args.compose, "utf8"));
    if (!sets.ok) throw new UsageError(`compose: ${sets.detail}`);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    out(`${PREFIX} ${e.message} (${USAGE})`);
    return 2;
  }
  const plan = `days=${args.days} seed=${args.seed} budget=${args.budget} factions=${args.factions.join(",")} `
    + `set=${JSON.stringify(sets.set)} maxWallS=${args.maxWallS}`;
  out(`${PREFIX} plan ${plan}`);
  if (args.dryRun) return 0;
  const bench = require("../benchCampaign");
  const t0 = performance.now();
  const off = await runOne(bench, args, sets.set, false, out);
  out(`${PREFIX} off wall=${fmt(off.totalMs / MS_PER_S)} s failures=${off.failures.join("; ") || "none"}`);
  const offRefused = refusedOf(off);
  if (offRefused !== null) {
    out(`${PREFIX} ${CAMPAIGN_REFUSED} off: ${offRefused}`);
    out(`${PREFIX} FAIL ${CAMPAIGN_REFUSED}`);
    return 1;
  }
  const elapsed = performance.now() - t0;
  if (elapsed + (off.totalMs * OFF_WALL_PERMILLE) / PERMILLE > args.maxWallS * MS_PER_S) {
    out(`${PREFIX} FAIL OVER_TIME (off took ${fmt(off.totalMs / MS_PER_S)}s; use --factions <payer>,`
      + `${RECIPIENTS.join(",")})`);
    return 1;
  }
  const on = await runOne(bench, args, sets.set, true, out);
  out(`${PREFIX} on wall=${fmt(on.totalMs / MS_PER_S)} s failures=${on.failures.join("; ") || "none"}`);
  const sliceMs = on.config && on.config.scheduler ? on.config.scheduler.sliceMs : null;
  const result = evaluateTributeBench(off, on, { sliceMs, reviewSlackMs: REVIEW_SLACK_MS,
    reviewPermille: REVIEW_PERMILLE, wallPermille: WALL_PERMILLE });
  for (const r of result.rows) out(`${PREFIX} ${r.line}`);
  out(`${PREFIX} info ${JSON.stringify(result.info)}`);
  out(`${PREFIX} total wall=${fmt((performance.now() - t0) / MS_PER_S)} s`);
  out(summaryLine(result));
  if (args.json) {
    fs.mkdirSync(path.dirname(args.json), { recursive: true });
    fs.writeFileSync(args.json, `${JSON.stringify({ tool: "tributeBench", plan, ok: result.ok, rows: result.rows,
      info: result.info, off: { wallMs: off.wallMs, totalMs: off.totalMs, observe: off.observe, failures: off.failures },
      on: { wallMs: on.wallMs, totalMs: on.totalMs, observe: on.observe, failures: on.failures } }, null, 2)}\n`);
  }
  return result.ok ? 0 : 1;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  }, (err) => {
    process.stdout.write(`${PREFIX} FAIL THREW ${String((err && err.message) || err)}\n`);
    process.exitCode = 1;
  });
}

module.exports = { evaluateTributeBench, summaryLine, CAMPAIGN_REFUSED, parseArgs, tributeSetsOf, main, REVIEW_PERMILLE,
  REVIEW_SLACK_MS, WALL_PERMILLE, PAYERS, RECIPIENTS };
