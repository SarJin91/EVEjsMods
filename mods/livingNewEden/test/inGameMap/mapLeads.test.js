"use strict";

const assert = require("node:assert");
const path = require("node:path");

const config = require("../../config");
const { createMapWindow } = require("../../lib/inGameMap/window/service");
const { leadCountsOf, mergeBountyMarks } = require("../../lib/inGameMap/window/bountyMarks");
const { withLeads } = require("../../lib/inGameMap/window/wanted");
const { RESERVED_KINDS, LEAD_MARK } = require("../../lib/inGameMap/window/marks");
const { createListeningPostService } = require("../../lib/listeningPosts/service");
const { createUnavailableListeningPosts, FACADE_METHODS } = require("../../lib/listeningPosts");
const LS = require("../../lib/listeningPosts/schema");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const T0 = 1760000000000;
const MIN = 60000;
const CHAR_A = 90000001;
const CHAR_B = 90000002;
const CORP = 98000001;
const CORP_B = 98000002;
const R1 = 10000001;
const R2 = 10000002;
const MAP_ON = { EVEJS_LNE_INGAME_MAP_ENABLED: "1", EVEJS_LNE_INGAME_MAP_WINDOW_ENABLED: "1" };
const BOUNTY_ON = { ...MAP_ON, EVEJS_LNE_INGAME_MAP_WINDOW_BOUNTY_ENABLED: "1" };

function resolve(env) {
  const r = config.resolveConfig({ modDir: MOD_DIR, env });
  assert.ok(r.ok, JSON.stringify(r.errors));
  return r.config;
}

function deepFreeze(v) {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

const STATIC = { available: true, key: "g1",
  systems: { count: 8, id: [30000001, 30000002, 30000003, 30000004, 30000005, 30000006, 30000007, 30000008],
    x: [0, 10, 20, 30, 60, 70, 80, 90], y: [0, 5, 0, 5, 0, 5, 0, 5], sec: [5, 4, 3, 2, -1, -2, -3, -4],
    cls: [0, 1, 1, 1, 2, 2, 2, 2], region: [0, 0, 0, 0, 1, 1, 1, 1], name: ["A", "B", "C", "D", "E", "F", "G", "H"] },
  regions: [[R1, "The Forge"], [R2, "Lonetrek"]], edges: [0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7] };

function fakeViews() {
  const defs = new Map();
  const add = (id, data, key) => defs.set(id, { data, key });
  add("galaxy-static", STATIC, "g1");
  add("galaxy-state", { available: true, key: "s1", systems: [[30000001, 500001, "STABLE", []]], names: [],
    bastions: [] }, "s1");
  add("layer-fleets", { available: true, items: [[[30000001, 30000002, 30000003], 0, 0.5, "5", [], 500001]] }, "f1");
  add("layer-battles-open", { available: true, items: [] }, "b1");
  add("layer-events", { available: true, items: [] }, "e1");
  add("layer-invasions", { available: true, items: [] }, "i1");
  return { getView: (id) => {
    const d = defs.get(id);
    return d ? { cacheKey: () => d.key, getData: () => d.data } : null;
  } };
}

function lead(characterId, systemId, over = {}) {
  return { wantedId: `bnt:${characterId}:1`, nick: `Nick ${characterId}`, level: 2, rewardIsk: 3000000,
    smuggler: false, characterId, systemId, systemName: STATIC.systems.name[STATIC.systems.id.indexOf(systemId)],
    regionId: systemId >= 30000005 ? R2 : R1, constellationId: null, source: "scan", at: T0 - 5 * MIN,
    expiresAt: T0 + 10 * MIN, jumps: 1, ...over };
}

function fakeBounty(leadsByChar, tab) {
  const calls = { leads: [], tab: 0 };
  return { calls, listMapSightings: () => ({ ok: true, rows: [] }),
    listWantedTab: (q) => {
      calls.tab += 1;
      return tab ? tab(q) : { ok: true, summary: { total: 0, byLevel: [] }, near: [], top: [], more: 0 };
    },
    leadsFor: (q) => {
      calls.leads.push(q);
      return { ok: true, rows: leadsByChar[q.characterId] || [] };
    } };
}

function fakePosts(systemIds) {
  const calls = [];
  return { calls, watchedSystemsOf: (corpId) => {
    calls.push(corpId);
    return { ok: true, systemIds };
  } };
}

function rig(cfg, ctxExtra) {
  const now = { t: T0 };
  const counts = {};
  const adapter = { handlers: null, registerMapClientService(world, spec) {
    adapter.handlers = spec.handlers;
    return { ok: true, unregister() {} };
  }, boardHookState: () => ({ status: "ABSENT" }), publishClientPart: () => ({ ok: false, reason: "BAD_PART" }),
  sendMapNotification: () => ({ ok: false, reason: "NO_SESSION" }) };
  const ctx = { views: fakeViews(), ...ctxExtra };
  const w = createMapWindow({ config: cfg, ctx, adapter, world: {}, clock: { now: () => now.t },
    telemetry: { count: (name, n) => {
      counts[name] = (counts[name] || 0) + n;
    }, observe: () => {} }, log: () => {}, nowMs: () => 0 });
  assert.strictEqual(w.ok, true, JSON.stringify(w));
  const req = (characterId, args, corporationId) => ({ characterId, systemId: 30000001,
    corporationId: corporationId || 0, args, badArgs: false });
  const call = (characterId, args, corporationId) => adapter.handlers.GetMap(req(characterId, args, corporationId));
  const wanted = (characterId, args, corporationId) => adapter.handlers.GetWanted(req(characterId, args,
    corporationId));
  const tick = () => {
    now.t += cfg.inGameMap.windowMinIntervalMs;
  };
  return { now, counts, call, wanted, tick, ctx };
}

const count = (r, name) => r.counts[`inGameMap.window.${name}`] || 0;

module.exports = ({ test }) => {
  test("ML1 leadCountsOf + mergeBountyMarks: kind 9 per scope, ext node, region node, legend, reserve priority", () => {
    assert.deepStrictEqual([RESERVED_KINDS, LEAD_MARK.kind, LEAD_MARK.name], [[6, 7, 8, 9], 9, "LEAD"]);
    const rows = deepFreeze([lead(1, 30000003), lead(2, 30000005), lead(3, 30000003), lead(4, 30000099),
      { systemId: 0 }, null]);
    const nodeOf = (sid) => ({ 30000003: 2, 30000005: 4 })[sid] ?? -1;
    const region = leadCountsOf(rows, { scope: "region", id: R1, ids: [], nodeOf });
    assert.deepStrictEqual([...region], [["9:2", 2], ["9:4", 1]], "the ext node 4 is marked too");
    const galaxy = leadCountsOf([lead(1, 30000006), lead(2, 30000002, { regionId: null })],
      { scope: "galaxy", id: 0, ids: [R1, R2], nodeOf: (sid) => (sid >= 30000005 ? 1 : 0) });
    assert.deepStrictEqual([...galaxy], [["9:1", 1], ["9:0", 1]]);

    const view = deepFreeze({ static: { ids: [] }, state: { own: [], mk: [[1, 0, 1], [4, 2, 1]],
      mkl: [[1, "fleets", 1, 2, 3], [4, "invasion", 1, 2, 3]] }, trunc: { sys: 0, mk: 0 } });
    const counts = new Map([["7:1", 1], ["8:3", 1], ["9:5", 2]]);
    const m = mergeBountyMarks(view, { counts, bz: 0 }, { maxMarkers: 200, bountyMaxMarkers: 2 });
    assert.deepStrictEqual(m.state.mk, [[1, 0, 1], [4, 2, 1], [7, 1, 1], [9, 5, 2]], "kind 9 first into the reserve");
    assert.deepStrictEqual(m.state.mkl.slice(-2), [[7, "wanted", 0xff, 0x50, 0x30], [9, "lead", 0xff, 0xe0, 0x40]]);
    assert.strictEqual(m.truncMk, 1);
    const full = mergeBountyMarks(view, { counts, bz: 0 }, { maxMarkers: 200, bountyMaxMarkers: 60 });
    assert.deepStrictEqual(full.state.mk.slice(2), [[7, 1, 1], [8, 3, 1], [9, 5, 2]], "mk order stays (kind, idx)");
    assert.deepStrictEqual(view.state.mk, [[1, 0, 1], [4, 2, 1]]);
  });

  test("ML2 GetMap leads: off / mask 0 untouched without calls, kind 9 per character, session ids, refusals", () => {
    const leadsByChar = { [CHAR_A]: [lead(CHAR_A + 10, 30000003), lead(CHAR_A + 11, 30000005, { source: "post" })] };
    const off = rig(resolve(MAP_ON), {});
    const offPlain = off.call(CHAR_A, [1, "region", R1, "", ""]);
    const offBounty = fakeBounty(leadsByChar);
    const offPosts = fakePosts([30000005]);
    const offLeads = rig(resolve(MAP_ON), { bounty: offBounty, listeningPosts: offPosts });
    assert.deepStrictEqual(offLeads.call(CHAR_A, [1, "region", R1, "", "", 1], CORP), offPlain);
    assert.deepStrictEqual(offLeads.wanted(CHAR_A, [1, ""], CORP).reason, "DISABLED");
    assert.deepStrictEqual([offBounty.calls.leads.length, offPosts.calls.length], [0, 0]);

    const on = resolve(BOUNTY_ON);
    const bounty = fakeBounty(leadsByChar);
    const posts = fakePosts([30000005, 30000006]);
    const r = rig(on, { bounty, listeningPosts: posts });
    const zero = r.call(CHAR_A, [1, "region", R1, "", "", 0], CORP);
    assert.deepStrictEqual([bounty.calls.leads.length, posts.calls.length], [0, 0], "mask 0 reads nothing");
    const plainB = r.call(CHAR_B, [1, "region", R1, "", "", 1], CORP_B);
    assert.deepStrictEqual([plainB.state.mk, plainB.st], [zero.state.mk, zero.st], "B gets none of the leads of A");
    r.tick();
    const a = r.call(CHAR_A, [1, "region", R1, "", "", 1, CHAR_B, CORP_B], CORP);
    assert.deepStrictEqual(a.state.mk.filter((x) => x[0] === 9), [[9, 2, 1], [9, 4, 1]]);
    assert.deepStrictEqual(a.state.mkl[a.state.mkl.length - 1], [9, "lead", 0xff, 0xe0, 0x40]);
    assert.notStrictEqual(a.st, zero.st);
    assert.deepStrictEqual(bounty.calls.leads[1], { characterId: CHAR_A, now: r.now.t,
      postSystemIds: [30000005, 30000006] }, "ids from the session, never from args");
    assert.deepStrictEqual(posts.calls, [CORP_B, CORP]);
    const b = r.call(CHAR_B, [1, "region", R1, "", "", 1], CORP_B);
    assert.deepStrictEqual([b.state.mk, b.st], [zero.state.mk, zero.st], "the shared cache entry is not mutated");
    r.tick();
    const g = r.call(CHAR_A, [1, "galaxy", 0, "", "", 1], CORP);
    assert.deepStrictEqual(g.state.mk.filter((x) => x[0] === 9), [[9, 0, 1], [9, 1, 1]]);
    assert.strictEqual(count(r, "mapLeadMerged"), 2);
    assert.strictEqual(count(r, "mapBountyMerged"), 0);

    const variants = [
      ["no leadsFor", { listMapSightings: () => ({ ok: true, rows: [] }) }],
      ["LEAD_OFF", { listMapSightings: () => ({ ok: true, rows: [] }), leadsFor: () => ({ ok: false, reason: "LEAD_OFF" }) }],
      ["NOT_READY", { listMapSightings: () => ({ ok: true, rows: [] }), leadsFor: () => ({ ok: false, reason: "NOT_READY" }) }],
      ["throws", { listMapSightings: () => ({ ok: true, rows: [] }), leadsFor: () => {
        throw new Error("boom");
      } }],
    ];
    for (const [name, fb] of variants) {
      const q = rig(on, { bounty: fb, listeningPosts: { watchedSystemsOf: () => {
        throw new Error("boom");
      } } });
      const got = q.call(CHAR_A, [1, "region", R1, "", "", 1], CORP);
      assert.deepStrictEqual([got.state.mk, got.st], [zero.state.mk, zero.st], name);
      const off = name === "LEAD_OFF";
      assert.strictEqual(count(q, "leadRefused"), off ? 0 : 1, name);
      assert.strictEqual(count(q, "leadOff"), off ? 1 : 0, name);
    }
  });

  test("ML3 GetWanted leads: overlay kind / seen / sid / j, missing target first in n, nameless lead skipped, k", () => {
    const row = (nick, characterId, systemId) => ({ nick, level: 2, rewardIsk: 3000000, smuggler: false, characterId,
      seen: { kind: "system", name: "B" }, ageS: 600, jumps: null, systemId, seenAt: T0 - 60 * MIN, regionId: R1 });
    const tab = () => ({ ok: true, summary: { total: 2, byLevel: [0, 2, 0, 0, 0, 0] },
      near: [row("Near One", 3019001, 30000002)], top: [row("Top One", 3019002, 30000002)], more: 0 });
    const leadsByChar = {};
    const bounty = fakeBounty(leadsByChar, tab);
    const r = rig(resolve(BOUNTY_ON), { bounty });
    const before = r.wanted(CHAR_A, [1, ""]);
    assert.strictEqual(before.ok, true, JSON.stringify(before));
    leadsByChar[CHAR_A] = [lead(3019002, 30000003, { nick: "Top One", wantedId: undefined }),
      lead(3019009, 30000008, { source: "post", jumps: null, at: T0 - 90 * MIN }),
      lead(3019003, 30000004, { systemName: null })];
    r.tick();
    const got = r.wanted(CHAR_A, [1, before.k]);
    assert.notStrictEqual(got.k, before.k);
    assert.deepStrictEqual(got.t, [{ nick: "Top One", lv: 2, rw: "3.0M ISK", sm: false, seen: "C", kind: "scan lead",
      ts: Math.floor((T0 - 5 * MIN) / 1000), j: 2, sid: 30000003, rid: R1, cid: 3019002 }]);
    assert.deepStrictEqual(got.n.map((x) => [x.nick, x.kind, x.seen, x.j, x.sid, x.rid, x.ts]), [
      ["Nick 3019009", "post lead", "H", 7, 30000008, R2, Math.floor((T0 - 90 * MIN) / 1000)],
      ["Near One", "system", "B", -1, 30000002, R1, Math.floor((T0 - 60 * MIN) / 1000)]]);
    assert.strictEqual(count(r, "wantedLeadRows"), 2);
    delete leadsByChar[CHAR_A];
    r.tick();
    assert.strictEqual(r.wanted(CHAR_A, [1, got.k]).k, before.k, "the lead is gone");
    assert.strictEqual(r.wanted(CHAR_B, [1, ""]).k, before.k, "B never sees the leads of A");

    const facade = deepFreeze(tab());
    const out = withLeads(facade, [lead(9, 30000003, { jumps: 4 })], null);
    assert.deepStrictEqual([out.near[0].jumps, out.near.length, facade.near.length], [4, 2, 1]);
  });

  test("ML4 watchedSystemsOf: armed posts only, own corporation, memo per watch refresh, stop / stub OFF", () => {
    const list = [{ itemId: 71, systemId: 30000003, ownerCorpId: CORP }, { itemId: 72, systemId: 30000001,
      ownerCorpId: CORP }, { itemId: 73, systemId: 30000006, ownerCorpId: CORP_B }, { itemId: 74, systemId: 30000008,
      ownerCorpId: CORP }];
    const armed = new Set([71, 72, 73]);
    const sentries = { listLiveOfKind: () => list, isArmed: (id) => armed.has(id) };
    const graph = { getNeighbors: (id) => [id - 1, id + 1] };
    const svc = createListeningPostService({ store: {}, scheduler: {}, fleetRepository: {}, repo: {},
      settings: { rangeJumps: 1 }, getSentries: () => sentries,
      getGraph: () => ({ getGraph: () => ({ ok: true, graph }) }), clock: { now: () => T0 } });
    svc.refreshWatch();
    assert.deepStrictEqual(svc.watchedSystemsOf(CORP), { ok: true, systemIds: [30000000, 30000001, 30000002,
      30000003, 30000004] });
    assert.deepStrictEqual(svc.watchedSystemsOf(CORP_B).systemIds, [30000005, 30000006, 30000007]);
    assert.deepStrictEqual(svc.watchedSystemsOf(98000009), { ok: true, systemIds: [] });
    assert.deepStrictEqual(svc.watchedSystemsOf(0), { ok: false, reason: "INVALID_INPUT", detail: "corpId" });
    const first = svc.watchedSystemsOf(CORP);
    first.systemIds.push(1);
    assert.strictEqual(svc.watchedSystemsOf(CORP).systemIds.length, 5, "a copy per call");
    armed.add(74);
    assert.strictEqual(svc.watchedSystemsOf(CORP).systemIds.length, 5, "no change before a watch refresh");
    svc.refreshWatch();
    assert.deepStrictEqual(svc.watchedSystemsOf(CORP).systemIds.slice(-3), [30000007, 30000008, 30000009]);
    assert.ok(LS.MAX_QUERY_SYSTEMS >= 1);
    svc.stop();
    assert.deepStrictEqual(svc.watchedSystemsOf(CORP), { ok: false, reason: "LISTENING_POST_OFF" });
    const stub = createUnavailableListeningPosts("LISTENING_POST_DISABLED", "disabled_by_config");
    assert.deepStrictEqual(stub.watchedSystemsOf(CORP), { ok: false, reason: "LISTENING_POST_OFF" });
    assert.deepStrictEqual(Object.keys(stub).sort(), [...FACADE_METHODS].sort());
    assert.ok(FACADE_METHODS.includes("watchedSystemsOf"));
  });
};
