"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const slim = require("../../lib/adapter/npcPilotSlim");
const { createPilotBook } = require("../../lib/realFits/pilotBook");
const leases = require("../../lib/adapter/pilotLeases");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");
const { symbolPresent } = require("../../lib/adapter/probe");
const { buildHooks } = require("../../loader");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const GURISTAS = 500010;
const ANGELS = 500011;
const CALDARI_NAVY = 500001;
const PIRATES = Object.freeze([GURISTAS, ANGELS, 500012, 500019, 500020]);
const CORP = 98000555;
const ALLIANCE = 99000777;
const NPC_CORP = 1000127;
const SYSTEMS = Object.freeze({ highsec: 30000142, lowsec: 30002510, nullsec: 30001161 });
const OUTLAW = -10;
const T0 = 1_700_000_000_000;
const LIMITS = Object.freeze({ enabled: true, maxLeases: 400, maxProbe: 16, cooldownMs: 900_000, reserveTtlMs: 30_000,
  sweepEveryMs: 15_000, sweepBatch: 64, maxFittedEntities: 4096 });

const readSource = (rel) => fs.readFileSync(path.join(SERVER_SRC, rel), "utf8").replace(/\r\n/g, "\n");
const entryOf = (entries, key) => entries.find((pair) => pair[0] === key);
const valueOf = (dict, key) => (entryOf(dict.entries, key) || [])[1];

function vendorSlimDict(entity) {
  return { type: "dict", entries: [
    ["itemID", entity.itemID], ["typeID", entity.typeID], ["ownerID", entity.ownerID || 0],
    ["name", { type: "wstring", value: entity.slimName || "" }],
    ["corpID", entity.corporationID || 0], ["allianceID", entity.allianceID || null],
    ["warFactionID", entity.warFactionID || null], ["charID", entity.characterID || null],
    ["modules", { type: "list", items: [] }], ["securityStatus", entity.securityStatus || 0],
    ["bounty", entity.bounty || 0],
  ] };
}

const vendorSlimObject = (entity) => ({ type: "object", name: "foo.SlimItem", args: vendorSlimDict(entity) });

function pilot(characterId, factionId = GURISTAS) {
  return { characterId, ownerKind: "faction", ownerId: factionId, name: `Pilot ${characterId}`, corporationId: CORP,
    allianceId: ALLIANCE };
}

function makeBook(candidates) {
  const book = createPilotBook({ candidates: () => ({ ok: true, version: 1, candidates }), describe: () => null,
    shownIn: () => null, limits: LIMITS, clock: { now: () => T0 } });
  book.sweep(() => ({ ok: true, live: [], dormant: [], gone: [] }), 64);
  return book;
}

function fittedShip(over = {}) {
  return { kind: "ship", itemID: 980000001, typeID: 17715, ownerID: NPC_CORP, corporationID: NPC_CORP,
    allianceID: 0, warFactionID: GURISTAS, characterID: 0, pilotCharacterID: 0, securityStatus: 0, bounty: 18750,
    slimName: "Guristas Pilot", systemID: SYSTEMS.nullsec, ...over };
}

function makeResolver(book, counts = {}, noPilot = []) {
  return slim.createPilotResolver({ getBook: () => book, factions: PIRATES, securityStatus: OUTLAW,
    count: (name) => { counts[name] = (counts[name] || 0) + 1; }, onNoPilot: (id) => noPilot.push(id) });
}

function leased(book, entityId) {
  const r = book.reserve({ factionId: GURISTAS, seedKey: "s:1", systemId: SYSTEMS.nullsec, worldSeed: 7 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(book.bind(r.lease.leaseId, entityId).ok);
  return r.lease;
}

module.exports = ({ test }) => {
  test("NPS1 a leased fitted ship shows its character, corporation, alliance and outlaw status", () => {
    const book = makeBook([pilot(90000001)]);
    const ship = fittedShip();
    const lease = leased(book, ship.itemID);
    ship.lneFitPilot = { leaseId: lease.leaseId };
    const before = structuredClone(ship);
    const build = slim.wrapSlimBuilder(vendorSlimDict, makeResolver(book), () => assert.fail("no error expected"));
    const out = build(ship);
    const plain = vendorSlimDict(ship);
    for (const [key, value] of [["charID", 90000001], ["ownerID", 90000001], ["corpID", CORP],
      ["allianceID", ALLIANCE], ["securityStatus", OUTLAW]]) {
      assert.strictEqual(valueOf(out, key), value, key);
    }
    const changed = new Set(["charID", "ownerID", "corpID", "allianceID", "securityStatus"]);
    assert.deepStrictEqual(out.entries.filter(([key]) => !changed.has(key)),
      plain.entries.filter(([key]) => !changed.has(key)));
    assert.deepStrictEqual(out.entries.map(([key]) => key), plain.entries.map(([key]) => key));
    assert.deepStrictEqual(ship, before, "the entity is not touched");
    const object = slim.wrapSlimBuilder(vendorSlimObject, makeResolver(book), () => {})(ship);
    assert.deepStrictEqual([object.type, object.name, valueOf(object.args, "charID")],
      ["object", "foo.SlimItem", 90000001]);
    const missing = slim.patchSlim({ type: "dict", entries: [["itemID", 1]] }, lease, { securityStatus: OUTLAW });
    assert.deepStrictEqual(missing.entries.map(([key]) => key),
      ["itemID", "ownerID", "corpID", "allianceID", "charID", "securityStatus"]);
  });

  test("NPS2 AddBalls2, SetState and OnSlimItemChange carry charID on the EveJS builders; hooks and probe", () => {
    const real = require(path.join(SERVER_SRC, "space", "destiny", "stream", "statePayloads.js"));
    const payloads = { ...real };
    const book = makeBook([pilot(90000001)]);
    const ship = fittedShip();
    ship.lneFitPilot = { leaseId: leased(book, ship.itemID).leaseId };
    const errors = [];
    assert.deepStrictEqual(slim.installPayloadWrap(payloads, makeResolver(book), (e) => errors.push(e)),
      { ok: true, alreadyInstalled: false });
    assert.deepStrictEqual(slim.installPayloadWrap(payloads, makeResolver(book), () => {}),
      { ok: true, alreadyInstalled: true });
    const encodeEntityBall = () => Buffer.alloc(0);
    const added = payloads.buildAddBalls2Payload(1, [ship], 0n, { encodeEntityBall, buildSlimItemDict: vendorSlimDict });
    assert.strictEqual(added[0], "AddBalls2");
    assert.strictEqual(valueOf(added[1][0][1].items[0], "charID"), 90000001);
    const deps = { encodeEntityBall, buildSlimItemObject: vendorSlimObject, buildDroneState: () => null,
      buildSolItem: () => null };
    const system = { solarSystemID: SYSTEMS.nullsec, constellationID: 20000001 };
    for (const set of [payloads.buildSetStatePayload(1, system, 9, [ship], 0n, [], [], deps),
      payloads.buildSetStatePayload(1, system, 9, [ship], 0n, [], deps)]) {
      const slims = valueOf(set[1][0].args, "slims").items;
      assert.deepStrictEqual([set[0], slims[0].name, valueOf(slims[0].args, "charID")],
        ["SetState", "foo.SlimItem", 90000001]);
    }
    const destiny = { buildSlimItemDict: vendorSlimDict, buildSlimItemObject: vendorSlimObject };
    assert.ok(slim.installBuilderWrap(destiny, makeResolver(book), () => {}).ok);
    const changed = destiny.buildSlimItemObject(ship);
    assert.strictEqual(valueOf(changed.args, "charID"), 90000001);
    const twice = slim.patchSlim(changed, book.ofEntity(ship), { securityStatus: OUTLAW });
    assert.deepStrictEqual(twice, changed, "a second patch of a patched slim changes nothing");
    const viaWrapped = payloads.buildAddBalls2Payload(1, [ship], 0n,
      { encodeEntityBall, buildSlimItemDict: destiny.buildSlimItemDict });
    assert.deepStrictEqual(viaWrapped[1][0][1].items[0], destiny.buildSlimItemDict(ship));
    assert.deepStrictEqual(errors, []);

    const index = readSource("space/destiny/index.js");
    assert.match(index, /return statePayloads\.buildAddBalls2Payload\(\n[^]*?\n {6}buildSlimItemDict,\n/);
    assert.match(index, /return statePayloads\.buildSetStatePayload\(\n[^]*?\n {6}buildSlimItemObject,\n/);
    assert.match(readSource("space/runtime/scene/presentation.js"),
      /destiny\.buildOnSlimItemChangePayload\(ship\.itemID, destiny\.buildSlimItemObject\(ship\)\)/);
    for (const [rel, names] of [["space/destiny/stream/statePayloads", slim.PAYLOAD_EXPORTS],
      ["space/destiny/index", slim.BUILDER_EXPORTS]]) {
      const entry = GAME_MODULES.find((m) => m.path === rel);
      for (const name of names) {
        const symbol = entry.symbols.find((s) => s.name === name);
        assert.deepStrictEqual([symbol.consumers, symbol.firstLoad, symbol.wrap], [["realFits.pilotSlim"], true, true]);
      }
    }
    assert.ok(slim.PAYLOAD_EXPORTS.every((name) => symbolPresent(real, { name, kind: "export" })));

    for (const on of [true, false]) {
      const ctx = { logger: { log() {}, debug() {}, logError() {} }, state: {},
        loadConfig: () => ({ ok: true, config: { enabled: true, realFits: { pilots: { enabled: on } } } }) };
      const hooks = buildHooks(ctx);
      const ex = { ...real };
      const hook = hooks.find((h) => h.name === "npcPilotSlimPayloads");
      assert.strictEqual(hook.match(path.join(SERVER_SRC, "space", "destiny", "stream", "statePayloads"), ex), true);
      assert.strictEqual(hook.match(path.join(SERVER_SRC, "space", "destiny", "stream", "actions"), ex), false);
      hook.run(ex);
      const builders = hooks.find((h) => h.name === "npcPilotSlimBuilders");
      const dex = { buildSlimItemDict: vendorSlimDict, buildSlimItemObject: vendorSlimObject };
      assert.strictEqual(builders.match(path.join(SERVER_SRC, "space", "destiny", "index.js"), dex), true);
      assert.strictEqual(builders.match(path.join(SERVER_SRC, "space", "destiny"), dex), true);
      builders.run(dex);
      assert.deepStrictEqual([ctx.state.npcPilotSlimPayloads, ctx.state.npcPilotSlimBuilders, ex.buildSetStatePayload
        === real.buildSetStatePayload, dex.buildSlimItemDict === vendorSlimDict],
      on ? ["wrapped", "wrapped", false, false] : ["disabled", "disabled", true, true]);
      assert.deepStrictEqual(dex.buildSlimItemDict(ship), vendorSlimDict(ship), "no pilot book = the EveJS slim");
    }
  });

  test("NPS3 player ships and plain NPC ships keep the builder object; a failing patch returns it too", () => {
    const book = makeBook([pilot(90000001)]);
    const counts = {};
    const build = slim.wrapSlimBuilder(vendorSlimDict, makeResolver(book, counts), () => assert.fail("no error"));
    const seen = [];
    const spy = (entity) => { const out = vendorSlimDict(entity); seen.push(out); return out; };
    const spied = slim.wrapSlimBuilder(spy, makeResolver(book, counts), () => {});
    const player = fittedShip({ characterID: 90000099, ownerID: 90000099, lneFitPilot: undefined });
    const plainNpc = fittedShip({ itemID: 980000002 });
    delete plainNpc.lneFitPilot;
    const station = { kind: "station", itemID: 60003760, lneFitPilot: { leaseId: 0 } };
    for (const entity of [player, plainNpc, station]) {
      assert.strictEqual(spied(entity), seen[seen.length - 1]);
    }
    assert.deepStrictEqual(build(plainNpc), vendorSlimDict(plainNpc));
    assert.deepStrictEqual(counts, {});
    const errors = [];
    const broken = slim.wrapSlimBuilder(spy, () => { throw new Error("boom"); }, (e) => errors.push(e.message));
    assert.strictEqual(broken(fittedShip({ lneFitPilot: { leaseId: 0 } })), seen[seen.length - 1]);
    assert.deepStrictEqual(errors, ["boom"]);
  });

  test("NPS4 a pirate fit without a lease flies the faction stand-in in highsec, lowsec and nullsec", () => {
    const book = makeBook([pilot(90000003), pilot(90000001), pilot(90000002)]);
    const build = slim.wrapSlimBuilder(vendorSlimDict, makeResolver(book), () => assert.fail("no error"));
    for (const systemID of Object.values(SYSTEMS)) {
      const ship = fittedShip({ systemID, lneFitPilot: { leaseId: 0 } });
      const out = build(ship);
      assert.strictEqual(valueOf(out, "charID"), 90000001, String(systemID));
      assert.strictEqual(valueOf(out, "ownerID"), valueOf(out, "charID"));
      assert.ok(valueOf(out, "securityStatus") <= -5);
      assert.deepStrictEqual([valueOf(out, "corpID"), valueOf(out, "allianceID")], [CORP, ALLIANCE]);
      assert.deepStrictEqual([ship.characterID, ship.pilotCharacterID], [0, 0]);
    }
    assert.strictEqual(book.getStatus().leases, 0);
  });

  test("NPS5 a ship restored from dormancy without its metadata still shows the leased pilot", () => {
    const book = makeBook([pilot(90000001)]);
    const ship = fittedShip();
    leased(book, ship.itemID);
    const restored = fittedShip();
    assert.strictEqual(restored.lneFitPilot, undefined);
    const out = slim.wrapSlimBuilder(vendorSlimObject, makeResolver(book), () => {})(restored);
    assert.deepStrictEqual([valueOf(out.args, "charID"), valueOf(out.args, "securityStatus")], [90000001, OUTLAW]);
  });

  test("NPS8 a fitted ship without a lease restored from dormancy without its metadata keeps the stand-in", () => {
    const book = makeBook([pilot(90000001)]);
    const ship = fittedShip({ lneFitPilot: { leaseId: 0 } });
    leases.setPilotBook(book);
    try {
      leases.bindLease(0, ship.itemID, SYSTEMS.nullsec);
    } finally {
      leases.setPilotBook(null);
    }
    const restored = fittedShip();
    assert.strictEqual(restored.lneFitPilot, undefined);
    const build = slim.wrapSlimBuilder(vendorSlimDict, makeResolver(book), () => assert.fail("no error expected"));
    assert.deepStrictEqual([valueOf(build(restored), "charID"), valueOf(build(restored), "securityStatus")],
      [90000001, OUTLAW]);
    const plain = fittedShip({ itemID: 980000002 });
    assert.strictEqual(valueOf(build(plain), "charID"), null);
  });

  test("NPS6 a faction without characters keeps the builder object and counts slimNoPilot", () => {
    const book = makeBook([pilot(90000001)]);
    const counts = {};
    const noPilot = [];
    const seen = [];
    const spy = (entity) => { const out = vendorSlimDict(entity); seen.push(out); return out; };
    const build = slim.wrapSlimBuilder(spy, makeResolver(book, counts, noPilot), () => assert.fail("no error"));
    const ship = fittedShip({ warFactionID: ANGELS, lneFitPilot: { leaseId: 0 } });
    assert.strictEqual(build(ship), seen[0]);
    assert.deepStrictEqual([counts, noPilot], [{ "realFits.pilots.slimNoPilot": 1 }, [ANGELS]]);
  });

  test("NPS7 a fitted empire navy ship keeps the builder object", () => {
    const book = makeBook([pilot(90000001), pilot(90000010, CALDARI_NAVY)]);
    const counts = {};
    const seen = [];
    const spy = (entity) => { const out = vendorSlimDict(entity); seen.push(out); return out; };
    const build = slim.wrapSlimBuilder(spy, makeResolver(book, counts), () => assert.fail("no error"));
    const navy = fittedShip({ warFactionID: CALDARI_NAVY, ownerID: 1000035, lneFitPilot: { leaseId: 0 } });
    assert.strictEqual(build(navy), seen[0]);
    assert.deepStrictEqual(counts, {});
  });
};
