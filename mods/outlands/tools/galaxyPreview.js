"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { loadConfig } = require("../config");
const { generateGalaxy, ZONES } = require("../lib/galaxy/generate");
const { generatorParamsOf } = require("../lib/galaxy/season");

const POCHVEN_REGION = 10000070;
const JSPACE_MIN = 31000000;
const JSPACE_MAX = 31999999;
const WH_CLASS_HIGH = 7;
const WH_CLASS_LOW = 8;
const WH_CLASS_NULL = 9;

const ZONE_COLORS = Object.freeze({ coreNull: "#b0202a", innerLow: "#e08a1e", high: "#2f8f3a", outerLow: "#e0b81e",
  outerNull: "#7a1f60", pochven: "#d0306f", wormhole: "#3a6fd0" });
const PALETTE = Object.freeze(["#e6194b", "#3cb44b", "#ffe119", "#4363d8", "#f58231", "#911eb4", "#46f0f0",
  "#f032e6", "#bcf60c", "#fabebe", "#008080", "#e6beff"]);

function usage() {
  console.log("usage: node galaxyPreview.js <gameStoreDataDir> <outDir> <seed[,seed...]>");
  process.exitCode = 2;
}

function readTable(dataDir, name) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, name, "data.json"), "utf8"));
}

function esc(text) {
  return String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function loadWorld(dataDir) {
  const solar = readTable(dataDir, "solarSystems").solarSystems;
  const systems = solar.map((s) => ({
    id: s.solarSystemID, name: s.solarSystemName, regionId: s.regionID, regionName: s.regionName,
    constellationId: s.constellationID, security: s.security, position: s.position,
  }));
  const gates = readTable(dataDir, "stargates").stargates
    .map((g) => ({ from: g.solarSystemID, to: g.destinationSolarSystemID }));
  const stationCounts = new Map();
  for (const st of readTable(dataDir, "stations").stations) {
    stationCounts.set(st.solarSystemID, (stationCounts.get(st.solarSystemID) || 0) + 1);
  }
  const factionNames = new Map();
  for (const f of Object.values(readTable(dataDir, "factions").records || {})) {
    factionNames.set(f.factionID, typeof f.name === "string" ? f.name : (f.name && f.name.en) || String(f.factionID));
  }
  const wh = readTable(dataDir, "explorationAuthority").wormholeAuthority || {};
  const staticTargets = {};
  for (const s of wh.systems || []) {
    if (s.solarSystemID < JSPACE_MIN || s.solarSystemID > JSPACE_MAX) continue;
    for (const slot of s.staticSlots || []) staticTargets[slot.targetClassID] = (staticTargets[slot.targetClassID] || 0) + 1;
  }
  const classCounts = Object.fromEntries(Object.entries(wh.systemsByClass || {}).map(([k, v]) => [k, v.length]));
  return {
    systems, gates, stationCounts, factionNames, staticTargets, classCounts,
    byId: new Map(systems.map((s) => [s.id, s])),
    pochven: systems.filter((s) => s.regionId === POCHVEN_REGION).length,
    jspace: systems.filter((s) => s.id >= JSPACE_MIN && s.id <= JSPACE_MAX).length,
  };
}

function projectReal(world, list) {
  const xs = list.map((s) => world.byId.get(s.id).position.x);
  const zs = list.map((s) => -world.byId.get(s.id).position.z);
  const [minX, maxX, minZ, maxZ] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const span = Math.max(maxX - minX, maxZ - minZ) || 1;
  const pos = new Map();
  list.forEach((s, i) => pos.set(s.id, [20 + ((xs[i] - minX) / span) * 520, 20 + ((zs[i] - minZ) / span) * 520]));
  return pos;
}

function projectRings(world, galaxy) {
  const list = galaxy.systems;
  const cx = list.reduce((a, s) => a + world.byId.get(s.id).position.x, 0) / list.length;
  const cz = list.reduce((a, s) => a - world.byId.get(s.id).position.z, 0) / list.length;
  const maxD = Math.max(...list.map((s) => s.distCenter)) + 1;
  const pos = new Map();
  for (const s of list) {
    const p = world.byId.get(s.id).position;
    const angle = Math.atan2(-p.z - cz, p.x - cx);
    const r = 30 + ((s.distCenter + 0.5) / maxD) * 230;
    pos.set(s.id, [280 + r * Math.cos(angle), 280 + r * Math.sin(angle)]);
  }
  return { pos, maxD };
}

function svgPanel(world, title, galaxy, pos, colorOf, extra = "") {
  const lines = galaxy.edges.map(([a, b]) => {
    const [x1, y1] = pos.get(a);
    const [x2, y2] = pos.get(b);
    return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" `
      + "stroke=\"#555\" stroke-width=\"0.6\"/>";
  }).join("");
  const dots = galaxy.systems.map((s) => {
    const [x, y] = pos.get(s.id);
    const sys = world.byId.get(s.id);
    const stations = world.stationCounts.get(s.id) || 0;
    const r = s.capital ? 7 : 2 + s.strength * 2;
    const ring = s.capital ? " stroke=\"#fff\" stroke-width=\"2\"" : (stations ? " stroke=\"#000\" stroke-width=\"0.8\"" : "");
    const tip = `${sys.name} (${sys.regionName}) | zone ${s.zone} | ${world.factionNames.get(s.factionId) || "-"} `
      + `| sec ${s.security} (real ${sys.security.toFixed(2)}) | tier ${s.tier} | d(cap) ${s.distCapital} `
      + `| stations ${stations}`;
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="${colorOf(s)}"${ring}>`
      + `<title>${esc(tip)}</title></circle>`;
  }).join("");
  return `<div class="panel"><h3>${esc(title)}</h3><svg width="560" height="560" style="background:#111">`
    + `${extra}${lines}${dots}</svg></div>`;
}

function outsideBoxes(world, galaxy, pos) {
  const anchors = galaxy.systems.filter((s) => s.zone === "coreNull").slice(0, 3);
  const px = 520;
  const py = 40;
  let out = `<rect x="${px - 30}" y="${py - 25}" width="60" height="50" rx="8" fill="${ZONE_COLORS.pochven}" `
    + `opacity="0.8"/><text x="${px}" y="${py + 4}" fill="#fff" font-size="10" text-anchor="middle">`
    + `Pochven ${world.pochven}</text>`;
  for (const a of anchors) {
    const [x, y] = pos.get(a.id);
    out += `<line x1="${x}" y1="${y}" x2="${px}" y2="${py}" stroke="${ZONE_COLORS.pochven}" stroke-dasharray="4 3"/>`;
  }
  out += `<rect x="10" y="500" width="120" height="44" rx="8" fill="${ZONE_COLORS.wormhole}" opacity="0.8"/>`
    + `<text x="70" y="526" fill="#fff" font-size="10" text-anchor="middle">J-space ${world.jspace}</text>`;
  return out;
}

function ringCircles(maxD, cuts) {
  return cuts.map((c) => {
    const r = 30 + ((c + 1) / maxD) * 230;
    return `<circle cx="280" cy="280" r="${r.toFixed(1)}" fill="none" stroke="#888" stroke-dasharray="3 3"/>`;
  }).join("");
}

function zoneCounts(galaxy) {
  const out = Object.fromEntries(ZONES.map((z) => [z, 0]));
  for (const s of galaxy.systems) out[s.zone] += 1;
  return out;
}

function wormholeDensity(world, zones) {
  const per = (targets, count) => Math.round((targets / Math.max(1, count)) * 100) / 100;
  const t = world.staticTargets;
  return {
    high: per(t[WH_CLASS_HIGH] || 0, zones.high),
    low: per(t[WH_CLASS_LOW] || 0, zones.innerLow + zones.outerLow),
    null: per(t[WH_CLASS_NULL] || 0, zones.coreNull + zones.outerNull),
    todayHigh: per(t[WH_CLASS_HIGH] || 0, world.classCounts[WH_CLASS_HIGH]),
    todayLow: per(t[WH_CLASS_LOW] || 0, world.classCounts[WH_CLASS_LOW]),
    todayNull: per(t[WH_CLASS_NULL] || 0, world.classCounts[WH_CLASS_NULL]),
  };
}

function factionTable(world, galaxy) {
  const rows = new Map();
  for (const s of galaxy.systems) {
    const r = rows.get(s.factionId) || { systems: 0, stationSystems: 0, zones: {}, minSec: 9, maxSec: -9 };
    r.systems += 1;
    if (world.stationCounts.get(s.id)) r.stationSystems += 1;
    r.zones[s.zone] = (r.zones[s.zone] || 0) + 1;
    r.minSec = Math.min(r.minSec, s.security);
    r.maxSec = Math.max(r.maxSec, s.security);
    rows.set(s.factionId, r);
  }
  const body = [...rows.entries()].map(([f, r]) => {
    const cap = world.byId.get(galaxy.capitals[f]);
    return `<tr><td>${esc(world.factionNames.get(f) || f)}</td><td>${r.systems}</td>`
      + `<td>${galaxy.factionComponents[f] || 0}</td><td>${r.stationSystems}</td>`
      + `<td>${esc(Object.entries(r.zones).map(([z, n]) => `${z}:${n}`).join(" "))}</td>`
      + `<td>${r.minSec} .. ${r.maxSec}</td>`
      + `<td>${esc(cap ? `${cap.name} (${world.stationCounts.get(cap.id) || 0} st.)` : "-")}</td></tr>`;
  }).join("");
  return "<table><tr><th>Faction</th><th>Systems</th><th>Pieces</th><th>With stations</th><th>Zones</th>"
    + `<th>Security</th><th>Capital</th></tr>${body}</table>`;
}

function renderHtml(world, galaxy, ms) {
  const real = projectReal(world, galaxy.systems);
  const rings = projectRings(world, galaxy);
  const factionIndex = new Map(Object.keys(galaxy.capitals).map((f, i) => [Number(f), i]));
  const factionColor = (s) => (s.factionId === null ? "#666" : PALETTE[factionIndex.get(s.factionId) % PALETTE.length]);
  const zoneColor = (s) => ZONE_COLORS[s.zone];
  const zones = zoneCounts(galaxy);
  const density = wormholeDensity(world, zones);
  const center = world.byId.get(galaxy.systems.find((s) => s.distCenter === 0).id);
  const kspace = galaxy.systems.length;
  const legend = Object.entries(ZONE_COLORS).map(([z, c]) => `<span style="background:${c}" class="sw"></span>${z}`)
    .join(" ") + "<br>" + [...factionIndex.entries()].map(([f, i]) => `<span style="background:${PALETTE[i]}" `
      + `class="sw"></span>${esc(world.factionNames.get(f) || f)}`).join(" ");
  const seed = galaxy.seed;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Ring galaxy ${esc(seed)}</title>
<style>body{font-family:sans-serif;background:#1b1b1b;color:#ddd;margin:16px}.panel{display:inline-block;
vertical-align:top;margin:6px}table{border-collapse:collapse;margin-top:8px}td,th{border:1px solid #444;
padding:3px 8px;font-size:13px}.sw{display:inline-block;width:12px;height:12px;margin:0 4px 0 10px}</style></head><body>
<h2>Ring galaxy, seed "${esc(seed)}"</h2>
<p>Centre: constellation ${galaxy.centerConstellation} (${esc(center.regionName)}). Known space in rings:
<b>${kspace}</b> systems (${galaxy.params.systemsPerFaction} per faction); zones ${esc(JSON.stringify(zones))}.
Ring width in jumps: ${esc(JSON.stringify(galaxy.zoneWidths))} (at least ${galaxy.params.zoneMinJumps}).
BFS layers from centre: ${galaxy.layers.length}. Enclaves ${galaxy.params.allowEnclaves ? "allowed" : "not allowed"}.
Stargates leaving the galaxy: <b>${galaxy.borderGates}</b>. Plus Pochven ${world.pochven} and J-space ${world.jspace}.
Total systems reachable: <b>${kspace + world.pochven + world.jspace}</b>.</p>
<p>J-space statics per known-space system: high ${density.high}, low ${density.low}, null ${density.null}
(today ${density.todayHigh}, ${density.todayLow}, ${density.todayNull}). Generated in ${ms} ms.</p>
<p>${legend}</p>
<p>Dot size = strength (distance to own capital), white ring = capital, black outline = NPC stations. Hover for details.</p>
${svgPanel(world, "Zones, real map positions (x / -z)", galaxy, real, zoneColor, outsideBoxes(world, galaxy, real))}
${svgPanel(world, "Factions, real map positions", galaxy, real, factionColor)}
${svgPanel(world, "Factions, ring view (radius = jumps from centre)", galaxy, rings.pos, factionColor,
    ringCircles(rings.maxD, galaxy.cuts))}
${svgPanel(world, "Zones, ring view", galaxy, rings.pos, zoneColor, ringCircles(rings.maxD, galaxy.cuts))}
${factionTable(world, galaxy)}
</body></html>
`;
}

function main(argv) {
  const [dataDir, outDir, seedList] = argv;
  if (!dataDir || !outDir || !seedList) return usage();
  const { settings, warnings } = loadConfig();
  for (const line of warnings) console.log(`config: ${line}`);
  const params = generatorParamsOf(settings);
  const world = loadWorld(dataDir);
  fs.mkdirSync(outDir, { recursive: true });
  for (const seed of seedList.split(",").map((s) => s.trim()).filter(Boolean)) {
    const started = Date.now();
    const galaxy = generateGalaxy({ seed, systems: world.systems, gates: world.gates,
      stationCounts: world.stationCounts, params });
    const ms = Date.now() - started;
    if (!galaxy.ok) {
      console.log(`seed ${seed}: ${galaxy.reason}`);
      continue;
    }
    const file = path.join(outDir, `galaxy-${seed}.html`);
    fs.writeFileSync(file, renderHtml(world, galaxy, ms));
    const sizes = Object.values(galaxy.factionSizes);
    console.log(JSON.stringify({
      seed, file, ms, kspace: galaxy.systems.length, zones: zoneCounts(galaxy), zoneWidths: galaxy.zoneWidths,
      factionSizes: Object.fromEntries(Object.entries(galaxy.factionSizes)
        .map(([f, n]) => [world.factionNames.get(Number(f)) || f, n])),
      sizeRange: [Math.min(...sizes), Math.max(...sizes)],
      factionPieces: galaxy.factionComponents, borderGates: galaxy.borderGates,
      wormholeStaticsPerSystem: wormholeDensity(world, zoneCounts(galaxy)),
    }));
  }
  return undefined;
}

main(process.argv.slice(2));
