"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const vm = require("node:vm");
const { METERS_PER_LIGHT_YEAR, generateGalaxy } = require("../../lib/generator");
const { validateGalaxy } = require("../../lib/generator/validate");
const { renderPreview } = require("../../lib/preview");
const { TEXTS } = require("../../lib/preview/texts");
const { ZONE_CLASS } = require("../../lib/generator/skins");
const { parseUniverse, readUniverse } = require("../../lib/universe");
const { buildUniverse } = require("../../tools/buildUniverse");

const ZARZAKH_ID = 30100000;
const PINNED = Object.freeze({
  alpha: "8ec9200eb7b051be4c381678104d4622f8d205c346285840e95b000e5c8a5f0e",
  charlie: "aa4fbdf8c92339cd2b23c8045220b0a1ce36fdc1b9ac6d1973d7a8ed6c757e0e",
});

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const clone = (value) => JSON.parse(JSON.stringify(value));
const keyPaths = (value, prefix = "") => (value !== null && typeof value === "object"
  ? Object.entries(value).flatMap(([key, inner]) => keyPaths(inner, `${prefix}.${key}`)) : [prefix]);

const noop = () => undefined;
const stub = (fields) => new Proxy(fields, { get: (target, key) => (key in target ? target[key] : noop) });

/**
 * Runs the map of the preview on canvases that draw nothing and keeps the texts it writes. The map runs outside vm,
 * because globals inside a vm context make its pixel loops many times slower.
 */
function runMap([dataScript, mapScript]) {
  const texts = [];
  const paint = stub({ fillText: (text) => texts.push(text),
    createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    createRadialGradient: () => stub({}) });
  const element = () => stub({ style: {}, classList: stub({}), clientWidth: 800, clientHeight: 600,
    getContext: () => paint, getBoundingClientRect: () => ({ left: 0, top: 0 }) });
  const data = vm.runInNewContext(`${dataScript}\n({ GALAXIES, SYSTEMS, FACTION_NAMES, TEXT })`);
  const window = stub({ devicePixelRatio: 1 });
  const globals = { ...data, document: { getElementById: element, createElement: element, body: element() }, window,
    location: { hash: "" }, innerWidth: 800, innerHeight: 600,
    createDensity: () => ({ at: () => ({ core: 0, arm: 0, offset: 0, total: 0 }) }) };
  new Function(...Object.keys(globals), mapScript)(...Object.values(globals));
  return { texts, window, galaxies: data.GALAXIES };
}

module.exports = ({ test }) => {
  const { universe } = readUniverse();
  const made = new Map();
  const galaxyOf = (seed, params) => {
    const key = JSON.stringify([seed, params]);
    if (!made.has(key)) {
      const result = generateGalaxy({ seed, params, universe });
      assert.equal(result.ok, true, result.detail);
      made.set(key, result.galaxy);
    }
    return made.get(key);
  };
  const codesOf = (galaxy) => validateGalaxy(galaxy, universe).problems.map((problem) => problem.code);

  test("generator: the same seed gives the same galaxy and another seed a different one", () => {
    const before = digest(universe);
    const first = galaxyOf("alpha");
    const again = generateGalaxy({ seed: "alpha", universe }).galaxy;
    assert.equal(digest(again), digest(first));
    assert.notEqual(digest(galaxyOf("bravo").systems), digest(first.systems));
    assert.equal(digest(universe), before);
    assert.deepEqual(again.zarzakh, first.zarzakh);
  });

  test("generator: existing seeds keep their systems and stargates", () => {
    const pinned = ({ systems, links, pochven, factions, metrics }) => digest({ systems, links, pochven, factions, metrics });
    assert.equal(pinned(galaxyOf("alpha")), PINNED.alpha);
    assert.equal(pinned(galaxyOf("charlie", { arms: 2, systemsPerFaction: 40 })), PINNED.charlie);
  });

  test("generator: every galaxy is valid, whole and fair for all factions", () => {
    for (const [seed, params] of [["alpha"], ["bravo"], ["e1", { innerLowShare: 0.6 }], ["h5", { innerLowShare: 0.6 }],
      ["h7", { innerLowShare: 0.6 }], ["charlie", { arms: 2, systemsPerFaction: 40 }]]) {
      const galaxy = galaxyOf(seed, params);
      const { ok, problems } = validateGalaxy(galaxy, universe);
      assert.deepEqual([ok, problems], [true, []]);
      const size = galaxy.params.systemsPerFaction;
      assert.equal(galaxy.systems.length, size * 10);
      for (const count of Object.values(galaxy.metrics.factions)) assert.ok(Math.abs(count - size) <= size / 10);
      const securityOf = new Map(galaxy.systems.map((system) => [system.id, system.security]));
      for (const { group, capitalId } of galaxy.factions) {
        assert.equal(securityOf.get(capitalId), group === "empire" ? 1 : -1);
      }
      for (const { zone, security } of galaxy.systems) {
        const kind = security >= 0.45 ? "high" : security > 0 ? "low" : "null";
        assert.ok(zone.toLowerCase().includes(kind), `${zone} ${security}`);
      }
      const { links } = galaxy.zarzakh;
      const shown = new Map(galaxy.systems.map((system) => [system.id, system]));
      const taken = new Set(galaxy.links.flatMap(({ gateA, gateB }) => [gateA, gateB]));
      assert.equal(links.length, 4);
      assert.deepEqual(links.map(({ system }) => ZONE_CLASS[shown.get(system).zone]), ["low", "low", "null", "null"]);
      assert.ok(links.every(({ system }) => shown.get(system).capital === false), seed);
      assert.equal(new Set(links.map(({ system }) => system)).size, 4);
      assert.ok(links.every(({ systemGate }) => !taken.has(systemGate)), seed);
    }
  });

  test("universe: version 3 has Zarzakh, versions 1 and 2 do not", () => {
    const row = [30000001, "A", 0, 0, 0, 0.9, 500001, 0, 2, [50000001], []];
    const doc = (version, extra) => ({ version, sdeBuild: 1, regions: ["R"], factions: [],
      pochven: { systems: [], links: [] }, systems: [row], ...extra });
    assert.equal(parseUniverse(doc(2)).universe.zarzakh, null);
    assert.deepEqual(parseUniverse(doc(3)), { ok: false, reason: "INVALID" });
    assert.deepEqual(parseUniverse(doc(3, { zarzakh: { ...universe.zarzakh, gates: [1, 2, 3] } })),
      { ok: false, reason: "INVALID" });
    assert.deepEqual(universe.zarzakh, { id: ZARZAKH_ID, name: "Zarzakh", security: -1, factionId: 500029,
      gates: [50016566, 50016567, 50016568, 50016569] });
  });

  test("tool: the universe file takes Zarzakh and its stargates from the game data", () => {
    const system = (solarSystemID, regionID) => ({ solarSystemID, solarSystemName: `S${solarSystemID}`, regionID,
      regionName: `R${regionID}`, position: { x: 0, y: 0, z: 0 }, security: -1, factionID: 500029 });
    const gate = (itemID, from, to) => ({ itemID, solarSystemID: from, destinationSolarSystemID: to });
    const tables = (withZarzakh) => ({
      solarSystems: { source: { buildNumber: 1 }, solarSystems: [system(30000001, 1), system(30000002, 1),
        ...(withZarzakh ? [system(ZARZAKH_ID, 2)] : [])] },
      stargates: { stargates: [gate(50000001, 30000001, 30000002), gate(50000002, 30000002, 30000001),
        ...[50000014, 50000012, 50000013, 50000011].map((id) => gate(id, ZARZAKH_ID, 30000001))] },
      stations: { stations: [] }, factions: { records: {} }, corporations: { records: {} },
    });
    const built = buildUniverse(tables(true));
    assert.deepEqual(built.zarzakh, { id: ZARZAKH_ID, name: `S${ZARZAKH_ID}`, security: -1, factionId: 500029,
      gates: [50000011, 50000012, 50000013, 50000014] });
    assert.deepEqual(built.systems.map(([id, , , , , , , , , gates]) => [id, gates]),
      [[30000001, [50000001]], [30000002, [50000002]]]);
    assert.equal(parseUniverse(built).ok, true);
    assert.throws(() => buildUniverse(tables(false)), /no Zarzakh with four stargates/);
  });

  test("generator: wrong settings and too few real systems give a reason", () => {
    const refused = (params, reason, detail) => {
      const result = generateGalaxy({ seed: "x", params, universe });
      assert.deepEqual([result.ok, result.reason], [false, reason]);
      assert.match(result.detail, detail);
    };
    refused({ arms: 99 }, "PARAM_RANGE", /^arms must be a whole number from 2 to 6$/);
    refused({ arms: NaN }, "PARAM_RANGE", /^arms /);
    refused({ armz: 4 }, "PARAM_RANGE", /^armz is not a setting$/);
    refused({ coreFactionIds: [1] }, "PARAM_RANGE", /^faction 1 does not exist$/);
    refused({ coreFactionIds: [500001] }, "PARAM_RANGE", /one group only/);
    const small = { ...universe, systems: universe.systems.filter((system) => system.id % 10 === 0) };
    const result = generateGalaxy({ seed: "x", universe: small });
    assert.deepEqual([result.ok, result.reason], [false, "NOT_ENOUGH_SYSTEMS"]);
  });

  test("generator: no jump drive reaches Pochven or Zarzakh, also in a small galaxy", () => {
    const galaxy = galaxyOf("bravo", { laneLightYears: 0.5 });
    const gaps = [...galaxy.pochven, galaxy.zarzakh].flatMap((far) => galaxy.systems.map((near) =>
      Math.hypot(far.x - near.x, far.y - near.y, far.z - near.z) / METERS_PER_LIGHT_YEAR));
    assert.ok(Math.min(...gaps) >= galaxy.params.pochvenDepthLy);
  });

  test("validator: damaged galaxies are refused with the right reason", () => {
    const damage = (change) => {
      const galaxy = clone(galaxyOf("alpha"));
      change(galaxy);
      return codesOf(galaxy);
    };
    const leaf = (galaxy) => {
      const counts = new Map();
      for (const { a, b } of galaxy.links) for (const id of [a, b]) counts.set(id, (counts.get(id) || 0) + 1);
      return [...counts].find(([, count]) => count === 1)[0];
    };
    assert.deepEqual(damage((galaxy) => {
      const id = leaf(galaxy);
      galaxy.links = galaxy.links.filter((link) => link.a !== id && link.b !== id);
    }), ["DISCONNECTED", "FACTION_SPLIT"]);
    assert.ok(damage((galaxy) => { galaxy.links[0].gateA = galaxy.links[1].gateB; }).includes("LINK_BROKEN"));
    assert.ok(damage((galaxy) => { for (let i = 0; i < 9; i += 1) galaxy.links.push(galaxy.links[0]); })
      .includes("GATES_MISSING"));
    assert.deepEqual(damage((galaxy) => { galaxy.factions[0].capitalId = galaxy.factions[1].capitalId; }),
      ["CAPITAL_WITHOUT_STATION"]);
    assert.ok(damage((galaxy) => { galaxy.systems.find((system) => system.zone === "coreNull").zone = "outerNull"; })
      .includes("ZONE_SKIPPED"));
    const first = (galaxy, zone) => galaxy.systems.find((system) => system.zone === zone && !system.capital);
    for (const [code, change] of [
      ["SYSTEMS_INVALID", (galaxy) => { galaxy.systems = []; }],
      ["SYSTEMS_INVALID", (galaxy) => { galaxy.systems.push(galaxy.systems[0]); }],
      ["FACTIONS_INVALID", (galaxy) => { galaxy.factions = []; }],
      ["FACTION_EMPTY", (galaxy) => { galaxy.factions.push({ factionId: 500005, group: "pirate", capitalId: 1 }); }],
      ["POSITION_INVALID", (galaxy) => { galaxy.systems[0].x = null; }],
      ["SECURITY_MIXED", (galaxy) => { first(galaxy, "outerNull").security = 0.9; }],
      ["SECURITY_MIXED", (galaxy) => { Object.assign(first(galaxy, "outerNull"), { zone: "high", security: 0.9 }); }],
      ["HIGH_SPLIT", (galaxy) => { Object.assign(first(galaxy, "outerNull"), { zone: "high" }); }],
      ["FACTION_SPLIT", (galaxy) => { first(galaxy, "outerNull").factionId = 500001; }],
      ["CAPITAL_ZONE", (galaxy) => { galaxy.factions.at(-1).group = "empire"; }],
      ["LINK_BROKEN", (galaxy) => { galaxy.links.push({ ...galaxy.links[0] }); }],
      ["VERSION", (galaxy) => { galaxy.schemaVersion = 99; }],
    ]) assert.ok(damage(change).includes(code), code);
    assert.deepEqual(damage((galaxy) => { galaxy.sdeBuild += 1; }), ["SDE_MISMATCH"]);
    assert.deepEqual(damage((galaxy) => { galaxy.systems[0].id = 1; }), ["SYSTEMS_INVALID"]);
  });

  test("validator: a missing or damaged Zarzakh is refused with the right reason", () => {
    const real = new Map(universe.systems.map((system) => [system.id, system]));
    const damage = (change) => {
      const galaxy = clone(galaxyOf("alpha"));
      change(galaxy);
      return codesOf(galaxy);
    };
    assert.deepEqual(damage((galaxy) => { delete galaxy.zarzakh; }), ["ZARZAKH_MISSING"]);
    assert.deepEqual(damage((galaxy) => { galaxy.zarzakh.links[0].system = galaxy.factions[0].capitalId; }),
      ["ZARZAKH_LINKS"]);
    assert.deepEqual(damage((galaxy) => { galaxy.zarzakh.links[0].systemGate = galaxy.links[0].gateA; }),
      ["ZARZAKH_LINKS"]);
    assert.deepEqual(damage((galaxy) => {
      const taken = new Set(galaxy.links.flatMap(({ gateA, gateB }) => [gateA, gateB]));
      const linked = new Set(galaxy.zarzakh.links.map(({ system }) => system));
      const third = galaxy.systems.filter((system) => ZONE_CLASS[system.zone] === "low" && !system.capital
        && !linked.has(system.id)).map(({ id }) => ({ id, spare: real.get(id).gates.find((gate) => !taken.has(gate)) }))
        .find(({ spare }) => spare !== undefined);
      Object.assign(galaxy.zarzakh.links[2], { system: third.id, systemGate: third.spare });
    }), ["ZARZAKH_LINKS"]);
    const [near] = galaxyOf("alpha").systems;
    assert.deepEqual(damage((galaxy) => { Object.assign(galaxy.zarzakh, { x: near.x, y: near.y + METERS_PER_LIGHT_YEAR,
      z: near.z }); }), ["ZARZAKH_INVALID"]);
    assert.deepEqual(damage((galaxy) => { Object.assign(galaxy.zarzakh, { x: near.x, y: near.y, z: near.z }); }),
      ["POSITION_SHARED", "ZARZAKH_INVALID"]);
    assert.deepEqual(damage((galaxy) => { galaxy.zarzakh.id = 30000001; }), ["ZARZAKH_INVALID"]);
    assert.deepEqual(damage((galaxy) => { galaxy.zarzakh = null; }), ["INCOMPLETE"]);
    const without = clone(galaxyOf("alpha"));
    delete without.zarzakh;
    assert.deepEqual(validateGalaxy(without, universe, { requireZarzakh: false }), { ok: true, problems: [] });
    assert.deepEqual(codesOf(galaxyOf("alpha")), []);
  });

  test("preview: one page with working scripts, safe texts and both languages", () => {
    const galaxy = { ...galaxyOf("alpha"), seed: "</script><b>" };
    const without = clone(galaxy);
    delete without.zarzakh;
    const page = renderPreview({ galaxies: [galaxy, without], universe, language: "pl" });
    const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
    assert.equal(scripts.length, 2);
    for (const script of scripts) assert.ok(new vm.Script(script));
    assert.equal(page.includes("</script><b>"), false);
    assert.equal(/(src|href)=/.test(page), false);
    assert.deepEqual(keyPaths(TEXTS.pl), keyPaths(TEXTS.en));

    const map = runMap(scripts);
    const drawn = map.texts.splice(0);
    map.window.MAP.show(map.galaxies[1]);
    assert.deepEqual([drawn.includes("Zarzakh"), drawn.includes("Pochven")], [true, true]);
    assert.deepEqual([map.texts.includes("Zarzakh"), map.texts.includes("Pochven")], [false, true]);
  });
};
