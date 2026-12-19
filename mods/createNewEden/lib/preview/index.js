"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { METERS_PER_LIGHT_YEAR } = require("../generator");
const { TEXTS } = require("./texts");

const DENSITY_FILE = path.join(__dirname, "..", "generator", "density.js");

const readPart = (file) => fs.readFileSync(file, "utf8");
const toScript = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

function widthOf(galaxy) {
  const farthest = Math.max(...galaxy.systems.map((system) => Math.hypot(system.x, system.z)));
  return Math.round((2 * farthest) / METERS_PER_LIGHT_YEAR);
}

const systemFacts = (systems) => Object.fromEntries(systems
  .map((system) => [system.id, [system.name, system.regionName, system.stations]]));
const factionNames = (universe) => Object.fromEntries(universe.factions.map((faction) => [faction.id, faction.name]));
/** Gives the page the function createDensity. */
const densityScript = () => `const module={exports:{}};${readPart(DENSITY_FILE)}`;

/** One page without outside files. It only shows the given galaxies and never changes them. */
function renderPreview({ galaxies, universe, language = "en" }) {
  const text = TEXTS[language];
  const used = new Set(galaxies.flatMap((galaxy) => galaxy.systems.map((system) => system.id)));
  const systems = systemFacts(universe.systems.filter((system) => used.has(system.id)));
  if (Object.keys(systems).length !== used.size) throw new Error("a galaxy has a system that is not in the game data");
  const shown = galaxies.map((galaxy) => ({ ...galaxy, title: `${galaxy.seed} · ${galaxy.params.arms} ${text.armsShort}`,
    widthLightYears: widthOf(galaxy) }));
  const section = (title, id, tag = "div") => `<h2>${title}</h2><${tag} id="${id}"></${tag}>`;
  return `<!doctype html>
<html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Create New Eden</title><style>${readPart(path.join(__dirname, "page.css"))}</style></head><body>
<aside><h1>Create New Eden</h1><p>${text.intro}</p>
${section(text.maps, "maps")}${section(text.colorsTitle, "colors")}${section(text.layersTitle, "layers")}
${section(text.factionsTitle, "factions")}${section(text.zonesTitle, "zones")}${section(text.factsTitle, "facts", "dl")}</aside>
<main><canvas id="map"></canvas></main><div id="tip" hidden></div>
<script>const GALAXIES=${toScript(shown)};const SYSTEMS=${toScript(systems)};
const FACTION_NAMES=${toScript(factionNames(universe))};const TEXT=${toScript(text)};
${densityScript()}
</script><script>${readPart(path.join(__dirname, "page.js"))}</script></body></html>
`;
}

module.exports = { densityScript, factionNames, renderPreview, systemFacts, toScript, widthOf };
