"use strict";

const { CONTRACT_KEY, createContract } = require("./contract");
const { TABLES, changeTables } = require("./galaxyRows");
const { readSeason } = require("./season");
const { validateGalaxy } = require("./generator/validate");
const { readUniverse } = require("./universe");

const messageOf = (err) => String((err && err.message) || err);

/** @returns {{ok:true, season:object}|{ok:false, reason:string}} */
function loadSeason(file) {
  const read = readSeason(file);
  if (!read.ok) return { ok: false, reason: read.reason === "MISSING" ? "NO_SEASON" : `SEASON_${read.reason}` };
  const real = readUniverse();
  if (!real.ok) return { ok: false, reason: `UNIVERSE_${real.reason}` };
  const { ok, problems } = validateGalaxy(read.season, real.universe, { ownCapitalStations: false,
    requireZarzakh: false });
  if (ok) return read;
  return { ok: false, reason: `SEASON_INVALID: ${problems.map(({ code, message }) => `${code} (${message})`).join(", ")}` };
}

/** Changes all tables of the season or none of them. The first read of any table decides. */
function createGalaxy({ season, settings, globalObj, logger }) {
  let state = { ok: false, reason: "STATIC_DATA_NOT_LOADED" };
  let decided = false;
  let announced = false;

  function zarzakhNote() {
    if (!season.zarzakh) return "Zarzakh stays outside the galaxy (the season was made without it)";
    const names = new Map(state.tables.solarSystems.solarSystems.map((row) => [row.solarSystemID, row.solarSystemName]));
    return `Zarzakh is linked to ${season.zarzakh.links.map(({ system }) => names.get(system)).join(", ")}`;
  }

  function announce() {
    if (announced) return;
    announced = true;
    logger.log(`create new eden: ${state.ok ? `on (seed ${season.seed}, ${season.systems.length} systems, `
      + `${season.links.length} links, new characters start in ${state.start.solarSystemName}, `
      + `all other systems are at least ${state.gapLy} ly away, ${zarzakhNote()})` : `off - ${state.reason}`}`);
  }

  function change(read) {
    const sources = Object.fromEntries(TABLES.map((name) => [name, read(name)]));
    return { ok: true, sources, ...changeTables(sources, season, settings) };
  }

  function decide(read) {
    decided = true;
    try {
      state = change(read);
    } catch (err) {
      state = { ok: false, reason: `ROWS_FAILED: ${messageOf(err)}` };
      announce();
      return;
    }
    const status = Object.freeze({ ok: true, seed: season.seed, systems: season.systems.length, links: season.links.length,
      gapLy: state.gapLy, approvedAt: season.approvedAt, contentHash: season.contentHash });
    globalObj[CONTRACT_KEY] = createContract(season, status);
  }

  function patchTable(name, source, read) {
    if (!decided) decide(read);
    if (!state.ok) return source;
    if (state.sources[name] !== source) {
      try {
        state = change(read);
      } catch (err) {
        logger.log(`create new eden: reloaded ${name} do not fit, the rows from the start stay - ${messageOf(err)}`);
      }
    }
    return state.tables[name];
  }

  return {
    patches: Object.fromEntries(TABLES.map((name) => [name, (source, { read }) => patchTable(name, source, read)])),
    start: () => (state.ok ? state.start : null),
    announce,
  };
}

module.exports = { createGalaxy, loadSeason };
