"use strict";

const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { DEFAULTS } = require("../config");
const { CLIENT_SOURCE_REL, buildClientPayload } = require("../loader");
const { MAX_SIGNED_FUNC_BYTES, createClientDelivery } = require("../lib/adapter/clientDelivery");
const { createGalaxyClient } = require("../lib/galaxyClient");
const { METERS_PER_LIGHT_YEAR } = require("../lib/generator");
const { MOD_DIR, REPO_ROOT, findPython27, removeDir, serverTables, smallGalaxy, tempDir } = require("./helpers");

const LOGIN = "(lambda: 'login')";
const OUTLANDS_CLIENT = path.join(REPO_ROOT, "mods", "outlands", "client", "outlands.py");
const UNREACHABLE = 2147483647;
const OUTSIDE_SYSTEMS = 40;
const OUTSIDE_REGION = 10000099;
const OUTSIDE_CONSTELLATION = 20000999;
const POCHVEN_REGION = 10000070;
const POCHVEN_GATE = 51000000;
const WORMHOLE_SYSTEMS = [31000001, 31000002];
const WORMHOLE_REGION = 11000001;
const WORMHOLE_CONSTELLATION = 21000001;
const ZARZAKH_REGION = 10001000;
const ZARZAKH_CONSTELLATION = 20010000;
const ZARZAKH_PARTNER_GATE = 53000000;

const clientSource = () => fs.readFileSync(path.join(MOD_DIR, CLIENT_SOURCE_REL), "utf8");
const inRange = (value, expected, tolerance) => Math.abs(value - expected) <= tolerance;

function signedLogin() {
  const payload = buildClientPayload(clientSource(), DEFAULTS);
  assert.equal(payload.ok, true, `${payload.reason} ${payload.bytes}`);
  const delivery = createClientDelivery({ encoded: payload.encoded });
  delivery.setReady(true);
  const original = Buffer.concat([Buffer.from([0x74, LOGIN.length, 0, 0, 0]), Buffer.from(LOGIN)]);
  return delivery.compose(original, 1).toString("ascii", 5);
}

// The client data of the game: the galaxy, Pochven, Zarzakh with its real stargates and a few systems that must disappear.
function clientWorld() {
  const { universe, galaxy } = smallGalaxy();
  assert.ok(galaxy.zarzakh, "the small galaxy has Zarzakh");
  const tables = serverTables(universe);
  const inside = new Set(galaxy.systems.map((system) => system.id));
  const pochven = galaxy.pochven.map((system) => system.id);
  const zarzakh = galaxy.zarzakh.id;
  const outside = universe.systems.filter((system) => !inside.has(system.id)).slice(0, OUTSIDE_SYSTEMS)
    .map((system) => system.id);
  const groupOf = (id) => {
    if (id === zarzakh) return [ZARZAKH_REGION, ZARZAKH_CONSTELLATION];
    if (outside.includes(id)) return [OUTSIDE_REGION, OUTSIDE_CONSTELLATION];
    if (pochven.includes(id)) return [POCHVEN_REGION, POCHVEN_REGION * 2];
    return [10000001 + (id % 5), 20000000 + (id % 5) * 10 + (id % 3)];
  };
  const wanted = new Set([...inside, ...pochven, ...outside, zarzakh]);
  const systems = tables.solarSystems.solarSystems.filter((row) => wanted.has(row.solarSystemID))
    .map((row) => [row.solarSystemID, row.solarSystemName, [row.position.x, row.position.y, row.position.z], row.security,
      row.factionID, ...groupOf(row.solarSystemID)]);
  const ring = pochven.flatMap((id, index) => {
    const next = pochven[(index + 1) % pochven.length];
    const gate = POCHVEN_GATE + index * 2;
    return [[gate, id, next, gate + 1], [gate + 1, next, id, gate]];
  });
  const realZarzakh = universe.zarzakh.gates.flatMap((gate, index) => [
    [gate, zarzakh, outside[index], ZARZAKH_PARTNER_GATE + index], [ZARZAKH_PARTNER_GATE + index, outside[index], zarzakh, gate]]);
  const jumps = tables.stargates.stargates.filter((row) => wanted.has(row.solarSystemID) && row.solarSystemID !== zarzakh)
    .map((row) => [row.itemID, row.solarSystemID, row.destinationSolarSystemID, row.destinationID])
    .concat(ring, realZarzakh, [[52000000, ...WORMHOLE_SYSTEMS, 52000001]]);
  const links = galaxy.links.slice(0, 5);
  return { galaxy, systems, jumps, outside, pochven, wormholes: WORMHOLE_SYSTEMS, login: signedLogin(), lostGate: links[0].gateA,
    routes: [...links.flatMap(({ a, b }) => [[a, b], [b, a]]), [pochven[0], pochven[1]], WORMHOLE_SYSTEMS,
      ...galaxy.zarzakh.links.flatMap(({ system }) => [[system, zarzakh], [zarzakh, system]]),
      [galaxy.systems[0].id, outside[0]], [outside[0], galaxy.systems[0].id], [zarzakh, outside[0]]] };
}

function runHarness(python) {
  const world = clientWorld();
  const client = createGalaxyClient({ season: { ...world.galaxy, contentHash: "a1b2" }, settings: DEFAULTS,
    logger: { log() {} } });
  assert.equal(client.ok, true, client.reason);
  const reply = client.getGalaxy({ characterID: 1 }, "");
  const oldSeason = { ...world.galaxy, contentHash: "c3d4" };
  delete oldSeason.zarzakh;
  const oldClient = createGalaxyClient({ season: oldSeason, settings: DEFAULTS, logger: { log() {} } });
  assert.equal(oldClient.ok, true, oldClient.reason);
  const oldReply = oldClient.getGalaxy({ characterID: 1 }, "");
  const dir = tempDir("client");
  try {
    const file = path.join(dir, "input.json");
    fs.writeFileSync(file, JSON.stringify({ ...world, galaxy: undefined, reply, oldReply }));
    const run = childProcess.spawnSync(python, ["-B", path.join(__dirname, "clientHarness.py"), file],
      { encoding: "utf8", timeout: 60000, maxBuffer: 64 * 1024 * 1024 });
    const line = String(run.stdout).split(/\r?\n/).find((text) => text.startsWith("RESULT:"));
    assert.ok(line, `no result (exit ${run.status})\n${run.stdout}\n${run.stderr}`);
    return { ...JSON.parse(line.slice("RESULT:".length)), world, reply };
  } finally {
    removeDir(dir);
  }
}

const stepsOf = (reports) => Object.fromEntries(reports.map((line) => [line.slice(0, line.indexOf(":")),
  line.slice(line.indexOf(":") + 1).replace(/, \d+ ms$/, "")]));
const failedSteps = (reports) => Object.entries(stepsOf(reports)).filter(([, result]) => !result.startsWith("ok"))
  .map(([step]) => step);

module.exports = ({ test }) => {
  test("delivery-warns-once-when-too-large", () => {
    const lines = { warn: [], debug: [] };
    const delivery = createClientDelivery({ encoded: "AAAA",
      log: { warn: (line) => lines.warn.push(line), debug: (line) => lines.debug.push(line) } });
    delivery.setReady(true);
    const big = Buffer.alloc(5 + MAX_SIGNED_FUNC_BYTES, 0x31);
    big[0] = 0x74;
    big.writeUInt32LE(MAX_SIGNED_FUNC_BYTES, 1);
    assert.equal(delivery.compose(big), big);
    assert.equal(lines.warn.length, 1);
    assert.ok(lines.warn[0].includes("signedFunc would be")
      && lines.warn[0].includes("further skips are logged at debug level"), lines.warn[0]);
    assert.equal(delivery.compose(big), big);
    assert.equal(lines.warn.length, 1);
    assert.equal(lines.debug.length, 1);
    assert.equal(delivery.stats().counters["skipped.tooLarge"], 2);
    const debugOnly = [];
    const plain = createClientDelivery({ encoded: "AAAA", log: { debug: (line) => debugOnly.push(line) } });
    plain.setReady(true);
    assert.equal(plain.compose(big), big);
    assert.ok(debugOnly.length === 1 && debugOnly[0].includes("signedFunc would be"));
    const throwing = createClientDelivery({ encoded: "AAAA", log: { warn: () => { throw new Error("x"); } } });
    throwing.setReady(true);
    assert.equal(throwing.compose(big), big);
    assert.equal(throwing.stats().counters["skipped.tooLarge"], 1);
  });

  const python = findPython27();
  let cached = null;
  const harness = () => {
    if (cached === null) cached = runHarness(python);
    return cached;
  };
  const clientTest = (name, fn) => test(name, () => (python ? fn(harness()) : { skip: "Python 2.7 not found" }));

  clientTest("the client reads the same numbers as the server has, and a full galaxy fits into the limit", ({ full, world, reply }) => {
    const { galaxy } = world;
    const { owner } = full;
    for (const system of galaxy.systems) {
      assert.deepEqual([owner.security[system.id], owner.faction[system.id]], [system.security, system.factionId || null]);
    }
    for (const system of [...galaxy.systems, ...galaxy.pochven, galaxy.zarzakh]) {
      const place = owner.places[system.id];
      assert.ok(["x", "y", "z"].every((axis, index) => inRange(place[index], system[axis], METERS_PER_LIGHT_YEAR * 1e-6)));
    }
    assert.deepEqual(owner.links, [...galaxy.links.map(({ a, b, gateA, gateB }) => [a, b, gateA, gateB]),
      ...galaxy.zarzakh.links.map(({ system, gate, systemGate }) => [galaxy.zarzakh.id, system, gate, systemGate])]);
    assert.ok(reply.data.length * 2 < DEFAULTS.maxClientDataBytes, `${reply.data.length} bytes for half a galaxy`);
  });

  clientTest("the client gets security, factions, places, gate names and routes of the galaxy, and all of it goes away", (run) => {
    const { full, world } = run;
    const { galaxy, systems, jumps, routes, outside } = world;
    const { before, during } = full;
    assert.equal(full.login, "login", "the original login code still runs");
    assert.deepEqual(failedSteps(full.reports), [], full.reports.join("\n"));
    assert.equal(full.reports.length, 12);
    const names = new Map(systems.map((row) => [row[0], row[1]]));
    for (const system of galaxy.systems) {
      assert.deepEqual([during.security[system.id], during.faction[system.id]], [system.security, system.factionId || null]);
      for (const places of [during.places, during.cached, during.map.centers, during.star.centers]) {
        assert.ok(inRange(places[system.id][0], system.x, METERS_PER_LIGHT_YEAR * 1e-6));
      }
    }
    const zarzakhLinks = galaxy.zarzakh.links.map(({ system, gate, systemGate }) => ({ a: system, b: galaxy.zarzakh.id,
      gateA: systemGate, gateB: gate }));
    for (const { a, b, gateA, gateB } of [...galaxy.links, ...zarzakhLinks]) {
      assert.deepEqual([during.names[gateA], during.names[gateB]], [`Stargate (${names.get(b)})`, `Stargate (${names.get(a)})`]);
      assert.deepEqual([during.targets[gateA], during.targets[gateB]], [gateB, gateA]);
    }
    assert.equal(names.get(galaxy.zarzakh.id), "Zarzakh");
    const zarzakh = galaxy.zarzakh.id;
    assert.deepEqual([during.security[zarzakh], during.faction[zarzakh]], [before.security[zarzakh], before.faction[zarzakh]]);
    assert.match(stepsOf(full.reports).data, / and Zarzakh$/);
    assert.equal(stepsOf(full.reports).autopilot, `ok ${(galaxy.links.length + zarzakhLinks.length) * 2} gates`);
    const shift = (during.places[outside[0]][0] - before.places[outside[0]][0]) / METERS_PER_LIGHT_YEAR;
    assert.ok(inRange(shift, DEFAULTS.outsideShiftLy, 0.001), `moved by ${shift} ly`);
    assert.deepEqual(during.jumps, [...routes.slice(0, -3).map(() => 1), UNREACHABLE, UNREACHABLE, UNREACHABLE]);
    const kept = jumps.filter((jump) => jump[0] >= POCHVEN_GATE);
    for (const jump of kept) assert.equal(during.targets[jump[0]], before.targets[jump[0]]);
    assert.deepEqual([full.opened, full.events],
      [["close 2D", "open 2D", "close", "open"], ["OnCurrentSystemSecurityChanged", "On2dMapLayoutChange"]]);

    assert.deepEqual([full.after, full.listeners, full.distances], [true, 0, 0]);
  });

  clientTest("regions and constellations are in the middle of their systems of the galaxy", ({ full, world }) => {
    const { before, during } = full;
    const shown = new Set([...world.galaxy.systems, ...world.galaxy.pochven, world.galaxy.zarzakh].map((system) => system.id));
    assert.deepEqual([during.groups[ZARZAKH_REGION], during.groups[ZARZAKH_CONSTELLATION]],
      [during.places[world.galaxy.zarzakh.id], during.places[world.galaxy.zarzakh.id]]);
    for (const group of Object.keys(before.groups).map(Number)) {
      const places = world.systems.filter((row) => shown.has(row[0]) && row.slice(5, 7).includes(group))
        .map((row) => during.places[row[0]]);
      const expected = places.length === 0 ? before.groups[group][0] + DEFAULTS.outsideShiftLy * METERS_PER_LIGHT_YEAR
        : places.reduce((sum, place) => sum + place[0], 0) / places.length;
      assert.ok(inRange(during.groups[group][0], expected, METERS_PER_LIGHT_YEAR * 1e-6), `group ${group}`);
    }
  });

  clientTest("the same character gets the galaxy again after a logout", ({ full, sameCharacter }) => {
    assert.deepEqual([sameCharacter.results, sameCharacter.asked, sameCharacter.end.after],
      [[true, true, true, true], ["a1b2", "a1b2", "a1b2"], true], "the next login uses the data that the client already has");
    assert.equal(sameCharacter.reports.length, full.reports.length * 3);
    assert.deepEqual(failedSteps(sameCharacter.reports), []);
  });

  clientTest("another character and another server get the right map", ({ otherCharacter, otherServer }) => {
    assert.deepEqual([otherCharacter.results, otherCharacter.end.after], [[true, true, true, true], true]);
    assert.deepEqual(otherServer, [true, true]);
  });

  clientTest("a logout during the login changes nothing and the next login works", (run) => {
    assert.deepEqual(run.fetchLogout, [true, [], [], true]);
    assert.deepEqual(run.lateChange, [[true, [], true], [true, [], true]], "a late session change starts nothing");
    assert.deepEqual(run.interrupted, [true, true, true], "a logout between two steps leaves nothing behind");
  });

  clientTest("both star maps have only the galaxy, Pochven and Zarzakh", ({ full, world }) => {
    const { galaxy, pochven, systems } = world;
    const zarzakh = galaxy.zarzakh.id;
    const shown = [...galaxy.systems.map((system) => system.id), ...pochven, zarzakh].sort((a, b) => a - b);
    const groups = (index) => [...new Set(systems.filter((row) => shown.includes(row[0])).map((row) => row[index]))]
      .sort((a, b) => a - b);
    const pairs = (list) => list.map(([a, b]) => `${Math.min(a, b)}-${Math.max(a, b)}`).sort();
    const lines = pairs([...galaxy.links.map(({ a, b }) => [a, b]),
      ...pochven.map((id, index) => [id, pochven[(index + 1) % pochven.length]]),
      ...galaxy.zarzakh.links.map(({ system }) => [zarzakh, system])]);
    assert.ok(groups(5).includes(ZARZAKH_REGION) && groups(6).includes(ZARZAKH_CONSTELLATION));
    assert.ok(full.before.map.jumps.some(([a, b]) => a === zarzakh && world.outside.includes(b)), "real jumps of Zarzakh");
    for (const map of [full.during.map, full.during.star]) {
      assert.deepEqual([map.systems, map.members, map.neighbours], [shown, shown, shown]);
      assert.deepEqual([map.regions, map.constellations, map.inRegions], [groups(5), groups(6), groups(6)]);
      assert.deepEqual(pairs(map.jumps), lines);
    }
    assert.ok(full.before.map.regions.includes(OUTSIDE_REGION));
    assert.deepEqual([full.during.flat, full.during.landmarks], [[shown.length, groups(5)], 0]);
    assert.equal(full.during.owners.includes(500099), false);
  });

  clientTest("the 2D map window shows only the galaxy, Pochven and Zarzakh, and the old rows come back", ({ full, world }) => {
    const shown = new Set([...world.galaxy.systems.map((system) => system.id), ...world.pochven, world.galaxy.zarzakh.id]);
    const inside = world.systems.filter((row) => shown.has(row[0]));
    const groups = (index) => [...new Set(inside.map((row) => row[index]))].sort((a, b) => a - b);
    const ids = (places) => Object.keys(places).map(Number).sort((a, b) => a - b);
    const { atlas, places, groups: middles } = full.during;
    assert.deepEqual(ids(atlas.universe), groups(5));
    assert.deepEqual(atlas.lines.filter((id) => !groups(5).includes(id)), []);
    assert.deepEqual(ids(atlas.regions), [...groups(5), ...groups(6)]);
    assert.deepEqual(ids(atlas.constellations), [...groups(6), ...shown].sort((a, b) => a - b));
    for (const panel of [atlas.universe, atlas.regions, atlas.constellations]) {
      for (const id of ids(panel)) assert.deepEqual(panel[id], places[id] || middles[id], `place of ${id}`);
    }

    assert.deepEqual(atlas.listed, [[...groups(5), WORMHOLE_REGION], [...groups(6), WORMHOLE_CONSTELLATION]]);
    assert.deepEqual(atlas.counts, atlas.listed.map((list) => list.length));
    assert.deepEqual(atlas.found, full.before.atlas.found, "a hidden region is still found by its ID");
    assert.ok(atlas.found[0].includes(OUTSIDE_REGION) && atlas.found[1].includes(OUTSIDE_CONSTELLATION));
    assert.deepEqual(full.during.factionRegions, atlas.listed[0]);
    assert.deepEqual(full.stale, [[false, false, false, false], [false, false, false, false]],
      "the client lists are made again");

    const { before } = full;
    assert.ok(before.atlas.listed[0].includes(OUTSIDE_REGION) && before.atlas.listed[1].includes(OUTSIDE_CONSTELLATION));
    assert.deepEqual([before.atlas.native, atlas.native, full.after], [[true, true], [false, false], true]);
  });

  clientTest("systems outside the galaxy are in no list, but every reader still finds them by their ID", (run) => {
    const { full: { before, during }, world, namesReload, namesReloadLogout, oldData } = run;
    const zarzakh = world.galaxy.zarzakh.id;
    const shown = [...world.galaxy.systems.map((system) => system.id), ...world.pochven, ...world.wormholes, zarzakh]
      .sort((a, b) => a - b);
    assert.ok(before.listed[0].includes(world.outside[0]));
    assert.deepEqual([during.listed, during.factionSystems], [[shown, shown.length], shown]);
    const oldShown = shown.filter((id) => id !== zarzakh);
    assert.deepEqual([failedSteps(oldData.reports), oldData.reports.length, oldData.after], [[], 12, true]);
    assert.doesNotMatch(stepsOf(oldData.reports).data, /Zarzakh/);
    assert.deepEqual([oldData.during.listed, oldData.during.factionSystems], [[oldShown, oldShown.length], oldShown]);
    for (const map of [oldData.during.map, oldData.during.star]) assert.equal(map.systems.includes(zarzakh), false);
    assert.equal(oldData.during.jumps.at(-4), UNREACHABLE, "without Zarzakh in the data no route leads there");
    for (const id of world.outside) {
      assert.deepEqual([during.security[id], during.mapSecurity[id]], [before.security[id], before.mapSecurity[id]], `${id}`);
    }
    const core = Object.fromEntries(during.core);
    assert.deepEqual(Object.keys(core), Object.keys(Object.fromEntries(before.core)), "the pathfinder gets every system");
    for (const system of world.galaxy.systems) assert.equal(core[system.id], system.security);
    assert.equal(before.skyBox, null);
    assert.deepEqual([during.skyBox[0], during.skyBox[1][1]], [before.listed[1], before.cached[world.outside[0]]]);
    assert.deepEqual(namesReload, { changed: [], after: true }, "a new table of names keeps the galaxy and every name");
    assert.deepEqual(namesReloadLogout, [true, true, true],
      "a logout while a new table of names waits for the server leaves the game data as it was");
  });

  clientTest("a client step that fails is reported and the other steps still work", (run) => {
    const { full, noMap, lostGate, refused, oldBuild } = run;
    assert.deepEqual(failedSteps(noMap.reports), ["map", "flat"]);
    assert.equal(stepsOf(noMap.reports).map, "UNSUPPORTED no WorldPosToMapPos");
    assert.deepEqual(failedSteps(lostGate.reports), ["names", "content", "autopilot"]);
    assert.match(stepsOf(lostGate.reports).names, /^fail err:KeyError \d+$/);
    for (const part of [noMap, lostGate]) {
      assert.deepEqual([part.reports.length, part.changed, part.after], [full.reports.length, true, true]);
    }
    for (const part of [refused, oldBuild]) assert.deepEqual([part.changed, part.after, part.listeners], [false, true, 0]);
    assert.deepEqual([failedSteps(refused.reports), oldBuild.reports], [["data"], []]);
  });

  test("the client wraps no method that the map fog of outlands checks", () => {
    if (!fs.existsSync(OUTLANDS_CLIENT)) return { skip: "outlands is not here" };
    const listOf = (text, name) => text.slice(text.indexOf(`${name} = (`)).split(/\r?\n {4}\)|\r?\n\r?\n| {4}\w+ = \w/)[0];
    const fog = [...listOf(fs.readFileSync(OUTLANDS_CLIENT, "utf8"), "_OL_MAP_FPS")
      .matchAll(/\('\w+', '[\w.]+', '(\w+)', '(\w+)'/g)].map((match) => match[2]);
    assert.ok(fog.includes("UpdateLineColorAndWidth") && fog.length >= 7, fog.join());
    const source = clientSource();
    const wrapped = [...source.match(/_CNE_WRAPPED = \(([\s\S]*?)\)\r?\n/)[1].matchAll(/\(\w+, '(\w+)'\)/g)].map((match) => match[1]);
    assert.deepEqual(wrapped, ["GetJumpGateTuple", "CreatePathfinderCore", "LoadEveLocations"]);
    assert.equal([...source.matchAll(/self\.override\(/g)].length, wrapped.length, "every wrapped method is on the list");
    assert.deepEqual(wrapped.filter((method) => fog.includes(method)), []);
    return undefined;
  });
};
