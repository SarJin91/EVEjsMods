"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");
const SG = require("../../lib/adapter/stationGuests");

const MOD_DIR = path.resolve(__dirname, "..", "..");

function classBody(text, name) {
  const at = text.search(new RegExp(`^class ${name}\\b`, "m"));
  if (at < 0) return null;
  const next = text.slice(at + 1).search(/^(class |module\.exports)/m);
  return next < 0 ? text.slice(at) : text.slice(at, at + 1 + next);
}

module.exports = ({ test }) => {
  test("station-guests vendor facts: GetGuests on StationService, inherited by the alias, guest tuples "
    + "destructured, list of [char, corp, alliance, warFaction] lists", () => {
    const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
    assert.ok(found.ok, JSON.stringify(found));
    const read = (...p) => fs.readFileSync(path.join(found.srcDir, ...p), "utf8").replace(/\r\n/g, "\n");

    const station = read(...`${SG.PATHS.station}.js`.split("/"));
    const service = classBody(station, SG.CLASS_EXPORT);
    assert.ok(service, "class StationService");
    assert.match(service, /^ {2}Handle_GetGuests\(args, session\) \{/m, "GetGuests defined on StationService");
    const alias = classBody(station, "StationSvcAlias");
    assert.ok(alias && /^class StationSvcAlias extends StationService \{/m.test(alias), "alias extends the service");
    assert.ok(!alias.includes(SG.METHOD), "alias inherits GetGuests");
    assert.match(station, /^module\.exports = \{\n {2}StationService,\n {2}StationSvcAlias,\n\};/m);

    const body = service.slice(service.indexOf(`${SG.METHOD}(`));
    const method = body.slice(0, body.indexOf("\n  }\n") + 4);
    assert.ok(method.includes("(session && (session.stationid || session.stationID)) || 0"), "station of the session");
    assert.ok(method.includes("const tuples = getStationGuestTuples(stationID);"));
    assert.ok(method.includes("return buildList(tuples.map((tuple) => buildGuestWireList(tuple)));"));
    assert.match(station, /const \{\n {2}buildGuestWireList,\n {2}getStationGuestTuples,\n {2}seedObserverGuestLedger,\n\} = require/,
      "guest tuples destructured at module level - not wrappable");

    const helpers = read("services", "_shared", "serviceHelpers.js");
    assert.match(helpers, /function buildList\(items = \[\]\) \{\n {2}return \{\n {4}type: "list",\n {4}items,\n {2}\};/);
    const guests = read(...`${SG.PATHS.guests}.js`.split("/"));
    assert.match(guests, /function buildGuestWireList\(guestTuple\) \{\n {2}return \{ type: "list", items: guestTuple \};/);
    assert.match(guests, /normalizePositiveInt\(\n {6}session && \(session\.allianceID \|\| session\.allianceid\),\n {6}null,/,
      "no alliance = null");
    const consumers = fs.readdirSync(path.join(found.srcDir, "services"), { recursive: true })
      .filter((f) => String(f).endsWith(".js"))
      .filter((f) => read("services", String(f)).includes("getStationGuestTuples("));
    assert.deepStrictEqual(consumers.map((f) => String(f).replace(/\\/g, "/")).sort(),
      ["_shared/guestLists.js", "station/stationService.js"]);

    const entry = GAME_MODULES.find((e) => e.path === SG.PATHS.station);
    const sym = entry && entry.symbols.find((s) => s.name === SG.METHOD);
    assert.deepStrictEqual(sym && [sym.kind, sym.wrap, sym.classExport], ["classPrototypeMethod", true, SG.CLASS_EXPORT]);
    assert.ok(GAME_MODULES.some((e) => e.path === SG.PATHS.guests
      && e.symbols.some((s) => s.name === "buildGuestWireList")));
  });
};
