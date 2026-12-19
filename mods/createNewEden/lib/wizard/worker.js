"use strict";

const { parentPort } = require("node:worker_threads");
const { generateGalaxy } = require("../generator");
const { PARAM_SPEC } = require("../generator/params");
const { validateGalaxy } = require("../generator/validate");
const { widthOf } = require("../preview");
const { contentHashOf } = require("../season");
const { readUniverse } = require("../universe");

const refuse = (reason, detail) => ({ ok: false, reason, detail });
const read = readUniverse();

function propose(seed, params) {
  if (!read.ok) return refuse("GENERATOR_FAILED", `the data of the stars: ${read.reason}`);
  const hidden = Object.keys(params).find((key) => Object.hasOwn(PARAM_SPEC, key) && PARAM_SPEC[key].advanced);
  if (hidden) return refuse("PARAM_RANGE", `${hidden} cannot be set here`);
  const made = generateGalaxy({ seed, params, universe: read.universe });
  if (!made.ok) return made;
  const { ok, problems } = validateGalaxy(made.galaxy, read.universe);
  if (!ok) return refuse("INVALID", problems.map(({ message }) => message).join("\n"));
  const galaxy = { ...made.galaxy, generatedAt: new Date().toISOString() };
  return { ok: true, galaxy, contentHash: contentHashOf(galaxy), widthLightYears: widthOf(galaxy) };
}

parentPort.on("message", ({ id, seed, params }) => {
  let result;
  try {
    result = propose(seed, params);
  } catch (err) {
    result = refuse("GENERATOR_FAILED", String((err && err.message) || err));
  }
  parentPort.postMessage({ id, result });
});
