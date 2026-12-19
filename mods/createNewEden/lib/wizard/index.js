"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { PARAM_SPEC } = require("../generator/params");
const { densityScript, factionNames, systemFacts, toScript } = require("../preview");
const { TEXTS: MAP_TEXTS } = require("../preview/texts");
const { sealSeason } = require("../season");
const { readUniverse } = require("../universe");
const { TEXTS } = require("./texts");

/** Goes up when a program that shows the wizard must change with it. */
const API_VERSION = 1;
const PREVIEW_DIR = path.join(__dirname, "..", "preview");
const CSS = "text/css; charset=utf-8";
const SCRIPT = "text/javascript; charset=utf-8";

const readPart = (dir, name) => fs.readFileSync(path.join(dir, name), "utf8");

function dataScript() {
  const read = readUniverse();
  if (!read.ok) throw new Error(`the data of the stars: ${read.reason}`);
  const { universe } = read;
  const spec = Object.fromEntries(Object.entries(PARAM_SPEC).filter(([, { advanced }]) => !advanced));
  return `const GALAXIES=[];const SYSTEMS=${toScript(systemFacts(universe.systems))};
const FACTION_NAMES=${toScript(factionNames(universe))};const SPEC=${toScript(spec)};
const MAP_TEXTS=${toScript(MAP_TEXTS)};const WIZARD_TEXTS=${toScript(TEXTS)};let TEXT=MAP_TEXTS.en;
${densityScript()}
`;
}

/**
 * The page, for a program that serves it with no outside files and without scripts or styles in its HTML. That program
 * adds the file host.js, which gives the page one object:
 * HOST = {
 *   language: "en"|"pl",
 *   start(): Promise<{proposals:{id,galaxy}[], chosen:string|null}>   earlier proposals, the oldest first
 *   propose({seed, params}): Promise<{ok:true, id, galaxy, ids}|{ok:false, reason, message?}>   ids: all that are kept
 *   choose({id, galaxy, picture}|null): void   the player took this galaxy, or the normal map
 *   leave(): void
 * }
 * A galaxy for the page is a proposal of generate with its widthLightYears inside.
 * @returns {Object<string, {type:string, content:string}>} by name; "" is the page itself
 */
function pageFiles() {
  return {
    "": { type: "text/html; charset=utf-8", content: readPart(__dirname, "page.html") },
    "style.css": { type: CSS, content: readPart(PREVIEW_DIR, "page.css") + readPart(__dirname, "wizard.css") },
    "data.js": { type: SCRIPT, content: dataScript() },
    "map.js": { type: SCRIPT, content: readPart(PREVIEW_DIR, "page.js") },
    "wizard.js": { type: SCRIPT, content: readPart(__dirname, "wizard.js") },
  };
}

let worker = null;
let lastId = 0;
const waiting = new Map();

function settle(id, result) {
  const resolve = waiting.get(id);
  waiting.delete(id);
  if (waiting.size === 0 && worker) worker.unref();
  if (resolve) resolve(result);
}

function startWorker() {
  const started = new Worker(path.join(__dirname, "worker.js"));
  const fail = (detail) => {
    if (worker !== started) return;
    worker = null;
    for (const id of [...waiting.keys()]) settle(id, { ok: false, reason: "GENERATOR_FAILED", detail });
  };
  started.on("message", ({ id, result }) => settle(id, result));
  started.on("error", (err) => fail(String((err && err.message) || err)));
  started.on("exit", (code) => fail(`the generator ended with ${code}`));
  return started;
}

/**
 * Makes a galaxy in another thread and checks it. Only the settings that the page shows may be given.
 * @param {{seed:string, params:object}} input
 * @returns {Promise<{ok:true, galaxy:object, contentHash:string, widthLightYears:number}
 *   |{ok:false, reason:"PARAM_RANGE"|"PLACEMENT_FAILED"|"NOT_ENOUGH_SYSTEMS"|"INVALID"|"GENERATOR_FAILED", detail:string}>}
 */
function generate({ seed, params = {} }) {
  return new Promise((resolve) => {
    worker = worker || startWorker();
    lastId += 1;
    waiting.set(lastId, resolve);
    worker.ref();
    worker.postMessage({ id: lastId, seed: String(seed), params });
  });
}

module.exports = { apiVersion: API_VERSION, generate, pageFiles, sealSeason };
