"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { sha256Of } = require("./galaxyDocument");

const WIZARD = ["mods", "createNewEden", "lib", "wizard", "index.js"];
const API_VERSIONS = [1];
const SEED = /^[^\p{Cc}]{1,40}$/u;
/** More than the generator has; a wrong name or value of a setting is refused by the generator itself. */
const MAX_PARAMS = 40;

function refuse(reason, detail = null) {
  return { ok: false, reason, detail };
}

const isSeed = (value) => typeof value === "string" && SEED.test(value) && value.trim() !== "";
const isParams = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).length <= MAX_PARAMS && Object.values(value).every(Number.isFinite);

/** @returns {{wizard:object, files:object}|null} null unless the mod lies beside and this program knows its wizard */
function loadWizard(root) {
  const file = path.join(root, ...WIZARD);
  try {
    if (!fs.existsSync(file)) return null;
    const wizard = require(file);
    return API_VERSIONS.includes(wizard.apiVersion) ? { wizard, files: wizard.pageFiles() } : null;
  } catch (_err) {
    return null;
  }
}

/**
 * The galaxies that the player was shown since the window was opened, the newest ones only. A new world gets one of
 * these, never one that is made again: another version of Node may calculate another last digit.
 */
function createGalaxies({ root, kept, now = Date.now }) {
  const loaded = loadWizard(root);
  const proposals = new Map();
  let turn = Promise.resolve();

  const shownAs = ([id, { galaxy, widthLightYears }]) => ({ id, galaxy: { ...galaxy, widthLightYears } });

  const make = async ({ seed, params }) => {
    const made = await loaded.wizard.generate({ seed, params });
    if (!made.ok) return refuse(made.reason, made.detail);
    const id = crypto.randomUUID();
    proposals.set(id, made);
    for (const old of [...proposals.keys()].slice(0, -kept)) proposals.delete(old);
    return { ok: true, ...shownAs([id, made]), ids: [...proposals.keys()] };
  };

  return {
    files: loaded && loaded.files,

    propose(request) {
      if (!loaded) return refuse("GALAXY_UNAVAILABLE");
      turn = turn.then(() => make(request)).catch((err) => refuse("GENERATOR_FAILED", String(err.message || err)));
      return turn;
    },

    list: () => (loaded ? { ok: true, proposals: [...proposals].map(shownAs) } : refuse("GALAXY_UNAVAILABLE")),

    /** @returns {{ok:true, text:string, sha256:string}|{ok:false, reason:string}} the season file of a proposal */
    documentOf(id) {
      if (!loaded) return refuse("GALAXY_UNAVAILABLE");
      const proposal = proposals.get(id);
      if (!proposal) return refuse("GALAXY_UNKNOWN", `${id} is not one of the last ${kept} proposals`);
      const text = loaded.wizard.sealSeason(proposal.galaxy, new Date(now()).toISOString());
      if (JSON.parse(text).contentHash !== proposal.contentHash) return refuse("GALAXY_DAMAGED", `proposal ${id}`);
      return { ok: true, text, sha256: sha256Of(text) };
    },
  };
}

module.exports = { createGalaxies, isSeed, isParams };
