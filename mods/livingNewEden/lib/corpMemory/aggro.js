"use strict";

const { performance } = require("node:perf_hooks");
const { createPoller } = require("../presence/poller");
const { aggroSettingsOf, planScene } = require("./aggroRules");

const CORP_MEMORY_AGGRO_METHODS = Object.freeze(["getStatus", "runPass", "stop"]);
const COUNTER_NAMES = Object.freeze(["passes", "playersSeen", "systemsRead", "npcsScanned", "attacks", "releases",
  "yields", "foreign", "busy", "excluded", "truncated", "budget", "registryFull", "readFailed", "orderFailed",
  "passFailed"]);
const SEAM_METHODS = Object.freeze(["checkGrudgeScene", "getGrudgeScene", "checkHuntScene", "getHuntScene"]);

const METRIC_ATTACKS = "corpMemory.aggroAttacks";
const METRIC_RELEASES = "corpMemory.aggroReleases";
const METRIC_YIELDS = "corpMemory.aggroYields";
const METRIC_FAILED = "corpMemory.aggroFailed";
const METRIC_BUDGET = "corpMemory.aggroBudget";
const METRIC_PASS_MS = "corpMemory.aggroPassMs";
const METRIC_TRACKED = "corpMemory.aggroTracked";

const SPACE = "space";
const HIGHSEC = "highsec";
const SCENE_NOT_LOADED = "SCENE_NOT_LOADED";
const MAX_DETAIL = 160;

const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL);

function createUnavailableCorpMemoryAggro(reason, detail) {
  const why = String(reason || "CORP_MEMORY_AGGRO_UNAVAILABLE");
  const status = Object.freeze({ state: "unavailable", reason: why, ...(detail ? { detail: String(detail) } : {}),
    tracked: 0, yielded: 0, counters: Object.freeze(Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]))),
    lastRefusal: null });
  return Object.freeze({ getStatus: () => status, runPass() {}, stop() {} });
}

function createAggroLoop(deps) {
  const { settings: S, corpMemory, presence, grudgeScene, hunt, clock } = deps;
  const getGraph = typeof deps.getGraph === "function" ? deps.getGraph : () => null;
  const telemetry = deps.telemetry || null;
  const logger = deps.logger;
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => performance.now();
  const counters = Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]));
  const tracked = new Map();
  const yielded = new Map();
  const scanOffset = new Map();
  const logged = new Set();
  let playerCursor = 0;
  let lastRefusal = null;
  let stopped = false;

  function metric(kind, name, value) {
    if (!telemetry || typeof telemetry[kind] !== "function") return;
    try {
      telemetry[kind](name, value);
    } catch (_err) {
    }
  }

  function bump(name, metricName, n) {
    if (!(n > 0)) return;
    counters[name] += n;
    if (metricName) metric("count", metricName, n);
  }

  function refuse(where, detail) {
    lastRefusal = `${where}:${String(detail || "NO_RESULT").slice(0, MAX_DETAIL)}`;
    metric("count", METRIC_FAILED, 1);
    if (logged.has(where)) return;
    logged.add(where);
    try {
      logger.log(`corpMemory: aggro ${where} failed (${detail || "NO_RESULT"}); further failures only counted`);
    } catch (_err) {
    }
  }

  function dropSystem(systemId) {
    for (const [entityId, entry] of tracked) if (entry.systemId === systemId) tracked.delete(entityId);
  }

  function trackedOf(systemId) {
    const out = new Map();
    for (const [entityId, entry] of tracked) if (entry.systemId === systemId) out.set(entityId, entry);
    return out;
  }

  function release(systemId, list) {
    if (list.length === 0) return 0;
    const done = grudgeScene.orderRelease(systemId, list);
    if (!done || done.ok !== true) {
      if (done && done.reason === SCENE_NOT_LOADED) {
        for (const r of list) tracked.delete(r.entityId);
        return list.length;
      }
      bump("orderFailed", null, 1);
      refuse("release", done && done.reason);
      return list.length;
    }
    for (const id of [...done.released, ...done.untouched, ...done.failed]) tracked.delete(id);
    bump("releases", METRIC_RELEASES, done.released.length);
    if (done.failed.length > 0) {
      bump("orderFailed", null, done.failed.length);
      refuse("release", done.detail);
    }
    return list.length;
  }

  function attack(systemId, list, now) {
    const admitted = [];
    let room = S.maxTracked - tracked.size;
    for (const a of list) {
      if (tracked.has(a.entityId)) admitted.push(a);
      else if (room > 0) {
        admitted.push(a);
        room -= 1;
      } else bump("registryFull", null, 1);
    }
    if (admitted.length === 0) return 0;
    const done = grudgeScene.orderAttack(systemId,
      admitted.map((a) => ({ entityId: a.entityId, targetShipId: a.targetShipId })));
    if (!done || done.ok !== true) {
      if (done && done.reason === SCENE_NOT_LOADED) dropSystem(systemId);
      else {
        bump("orderFailed", null, 1);
        refuse("attack", done && done.reason);
      }
      return admitted.length;
    }
    const byId = new Map(admitted.map((a) => [a.entityId, a]));
    for (const id of done.issued) {
      const a = byId.get(id);
      tracked.set(id, { systemId, characterId: a.characterId, ownerId: a.ownerId, targetShipId: a.targetShipId,
        orderedAt: now });
    }
    for (const id of done.foreign) {
      tracked.delete(id);
      yieldNpc(id, now);
    }
    for (const id of done.failed) tracked.delete(id);
    bump("attacks", METRIC_ATTACKS, done.issued.length);
    bump("foreign", null, done.foreign.length);
    if (done.failed.length > 0) {
      bump("orderFailed", null, done.failed.length);
      refuse("attack", done.detail);
    }
    return admitted.length;
  }

  function yieldNpc(entityId, now) {
    tracked.delete(entityId);
    if (!yielded.has(entityId) && yielded.size >= S.maxTracked) {
      bump("registryFull", null, 1);
      return;
    }
    yielded.set(entityId, now + S.yieldMs);
    bump("yields", METRIC_YIELDS, 1);
  }

  function spacePlayers() {
    const list = [];
    for (const sys of presence.listPresence() || []) {
      if (!sys || !Array.isArray(sys.characters)) continue;
      for (const ch of sys.characters) {
        if (ch && ch.state === SPACE) list.push({ systemId: sys.systemId, characterId: ch.characterId });
      }
    }
    list.sort((a, b) => a.systemId - b.systemId || a.characterId - b.characterId);
    return list;
  }

  function pickPlayers(list) {
    const trackedChars = new Set([...tracked.values()].map((e) => e.characterId));
    const picked = list.filter((p) => trackedChars.has(p.characterId)).slice(0, S.maxPlayersPerPass);
    const taken = new Set(picked.map((p) => p.characterId));
    const rest = list.filter((p) => !taken.has(p.characterId));
    const room = Math.min(S.maxPlayersPerPass - picked.length, rest.length);
    const start = rest.length > 0 ? playerCursor % rest.length : 0;
    const window = [];
    for (let k = 0; k < room; k += 1) window.push(rest[(start + k) % rest.length]);
    return { picked: [...picked, ...window], window, total: rest.length };
  }

  function advanceCursor(total, served) {
    playerCursor = total > 0 ? ((playerCursor % total) + served) % total : 0;
  }

  function systemOrder(picked, wanted) {
    const order = [];
    for (const p of picked) if (wanted.has(p.systemId) && !order.includes(p.systemId)) order.push(p.systemId);
    return order;
  }

  function servedPrefix(window, wanted, ran) {
    let served = 0;
    for (const p of window) {
      if (wanted.has(p.systemId) && !ran.has(p.systemId)) break;
      served += 1;
    }
    return served;
  }

  function isHighsec(systemId) {
    const graph = getGraph();
    if (!graph || typeof graph.getSystem !== "function") return false;
    const sys = graph.getSystem(systemId);
    return Boolean(sys) && sys.secClass === HIGHSEC;
  }

  function readGrudges(picked) {
    const bySystem = new Map();
    for (const p of picked) {
      bump("playersSeen", null, 1);
      let list = null;
      try {
        list = corpMemory.grudgesOf(p.characterId, { minTier: S.minTier, limit: S.maxOwnersPerPlayer });
      } catch (err) {
        bump("readFailed", null, 1);
        refuse("grudges", messageOf(err));
        continue;
      }
      if (!Array.isArray(list) || list.length === 0) continue;
      if (S.highsecEnabled === false && isHighsec(p.systemId)) continue;
      const owners = new Map(list.map((g) => [g.ownerId, g.heat]));
      if (!bySystem.has(p.systemId)) bySystem.set(p.systemId, new Map());
      bySystem.get(p.systemId).set(p.characterId, owners);
    }
    return bySystem;
  }

  function runSystem(systemId, grudges, ordersLeft, now) {
    const players = hunt.readPlayerShips(systemId);
    if (!players || players.ok !== true) {
      if (players && players.reason === SCENE_NOT_LOADED) dropSystem(systemId);
      else {
        bump("readFailed", null, 1);
        refuse("players", players && players.reason);
      }
      return 0;
    }
    const here = trackedOf(systemId);
    const owners = new Set();
    for (const map of grudges.values()) for (const ownerId of map.keys()) owners.add(ownerId);
    for (const entry of here.values()) owners.add(entry.ownerId);
    const read = grudgeScene.readOwnedNpcs(systemId, owners, { maxScan: S.maxScan,
      offset: scanOffset.get(systemId) || 0 });
    if (!read || read.ok !== true) {
      if (read && read.reason === SCENE_NOT_LOADED) dropSystem(systemId);
      else {
        bump("readFailed", null, 1);
        refuse("scene", read && read.reason);
      }
      return 0;
    }
    bump("systemsRead", null, 1);
    bump("npcsScanned", null, read.npcs.length);
    if (read.truncated) bump("truncated", null, 1);
    scanOffset.set(systemId, read.nextOffset);
    let used = 0;
    if (!read.truncated) {
      const seen = new Set(read.npcs.map((n) => n.entityId));
      const gone = [...here].filter(([id]) => !seen.has(id)).map(([entityId, e]) => ({ entityId,
        targetShipId: e.targetShipId }));
      const take = gone.slice(0, ordersLeft);
      bump("budget", METRIC_BUDGET, gone.length - take.length);
      used += release(systemId, take);
      for (const g of take) here.delete(g.entityId);
    }
    const plan = planScene({ npcs: read.npcs, players: players.ships, grudges, tracked: here,
      yieldedUntil: yielded, now, settings: S, ordersLeft: ordersLeft - used });
    for (const id of plan.yields) yieldNpc(id, now);
    bump("busy", null, plan.skipped.busy);
    bump("excluded", null, plan.skipped.excluded + plan.skipped.concord + plan.skipped.paused);
    bump("budget", METRIC_BUDGET, plan.skipped.budget);
    used += release(systemId, plan.releases);
    used += attack(systemId, plan.attacks, now);
    return used;
  }

  function releaseLeft(wanted, examined, inSpace, ordersLeft) {
    const bySystem = new Map();
    for (const [entityId, e] of tracked) {
      if (wanted.has(e.systemId)) continue;
      if (!examined.has(e.characterId) && inSpace.has(`${e.systemId}:${e.characterId}`)) continue;
      if (!bySystem.has(e.systemId)) bySystem.set(e.systemId, []);
      bySystem.get(e.systemId).push({ entityId, targetShipId: e.targetShipId });
    }
    let left = ordersLeft;
    for (const systemId of [...bySystem.keys()].sort((a, b) => a - b)) {
      const list = bySystem.get(systemId);
      const take = list.slice(0, Math.max(0, left));
      bump("budget", METRIC_BUDGET, list.length - take.length);
      left -= release(systemId, take);
    }
  }

  function pass() {
    const now = clock.now();
    bump("passes", null, 1);
    const players = spacePlayers();
    const { picked, window, total } = pickPlayers(players);
    const examined = new Set(picked.map((p) => p.characterId));
    const inSpace = new Set(players.map((p) => `${p.systemId}:${p.characterId}`));
    const grudgesBySystem = readGrudges(picked);
    const wanted = new Set(grudgesBySystem.keys());
    const ran = new Set();
    let ordersLeft = S.maxOrdersPerPass;
    for (const systemId of systemOrder(picked, wanted)) {
      if (ordersLeft <= 0) break;
      ran.add(systemId);
      try {
        ordersLeft -= runSystem(systemId, grudgesBySystem.get(systemId), ordersLeft, now);
      } catch (err) {
        bump("readFailed", null, 1);
        refuse("system", messageOf(err));
      }
    }
    advanceCursor(total, servedPrefix(window, wanted, ran));
    releaseLeft(wanted, examined, inSpace, ordersLeft);
    for (const [entityId, until] of yielded) if (until <= now) yielded.delete(entityId);
    for (const systemId of [...scanOffset.keys()]) if (!wanted.has(systemId)) scanOffset.delete(systemId);
  }

  function runPass() {
    if (stopped) return;
    const t0 = nowMs();
    try {
      pass();
    } catch (err) {
      bump("passFailed", null, 1);
      refuse("pass", messageOf(err));
    }
    metric("gauge", METRIC_TRACKED, tracked.size);
    metric("observe", METRIC_PASS_MS, Math.round((nowMs() - t0) * 100) / 100);
  }

  function releaseAll() {
    const bySystem = new Map();
    for (const [entityId, e] of tracked) {
      if (!bySystem.has(e.systemId)) bySystem.set(e.systemId, []);
      bySystem.get(e.systemId).push({ entityId, targetShipId: e.targetShipId });
    }
    for (const [systemId, list] of bySystem) {
      try {
        release(systemId, list);
      } catch (err) {
        refuse("stop", messageOf(err));
      }
    }
  }

  function getStatus() {
    return Object.freeze({ state: stopped ? "stopped" : "running", tracked: tracked.size, yielded: yielded.size,
      counters: Object.freeze({ ...counters }), lastRefusal });
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    releaseAll();
    tracked.clear();
    yielded.clear();
    scanOffset.clear();
  }

  return { runPass, getStatus, stop };
}

function startCorpMemoryAggro(deps) {
  try {
    const { config, corpMemory, presence, adapter, clock } = deps || {};
    const logger = deps && deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const C = config && config.corpMemory;
    if (!C || C.enabled !== true || C.aggroEnabled !== true) return { ok: false, reason: "disabled_by_config" };
    if (!corpMemory || typeof corpMemory.grudgesOf !== "function") {
      return { ok: false, reason: "dependency_disabled:corpMemory" };
    }
    if (!presence || typeof presence.listPresence !== "function") {
      return { ok: false, reason: "dependency_disabled:presence" };
    }
    const absent = adapter ? SEAM_METHODS.filter((name) => typeof adapter[name] !== "function") : SEAM_METHODS;
    if (absent.length > 0) return { ok: false, reason: "GRUDGE_SEAM_UNAVAILABLE", detail: absent.join(",") };
    for (const check of [adapter.checkGrudgeScene(), adapter.checkHuntScene()]) {
      if (!check || check.ok !== true) {
        return { ok: false, reason: "GRUDGE_SEAM_UNAVAILABLE",
          detail: check && (check.missing ? check.missing.join(",") : check.reason) };
      }
    }
    if (!clock || typeof clock.now !== "function") {
      return { ok: false, reason: "CORP_MEMORY_AGGRO_START_FAILED", detail: "clock" };
    }
    const parsed = aggroSettingsOf(config);
    if (!parsed.ok) return { ok: false, reason: "INVALID_SETTINGS", detail: parsed.detail };
    const S = parsed.settings;
    const loop = createAggroLoop({ settings: S, corpMemory, presence, grudgeScene: adapter.getGrudgeScene(),
      hunt: adapter.getHuntScene(), clock, getGraph: deps.getGraph, telemetry: deps.telemetry || null, logger,
      nowMs: deps.nowMs });
    const poller = createPoller({ label: "corpMemory:aggro", runPass: () => loop.runPass(), intervalMs: S.everyMs,
      now: () => clock.now(), setTimer: deps.setTimer,
      onError: (err) => logger.log(`corpMemory: aggro pass threw - ${messageOf(err)}`) });
    const started = poller.start();
    if (!started.ok) {
      loop.stop();
      return { ok: false, reason: "CORP_MEMORY_AGGRO_START_FAILED", detail: `poller ${started.reason}` };
    }
    logger.log(`corpMemory: aggro running every=${S.everyMs}ms minTier=${S.minTier} range=${S.rangeMeters}m`);
    let stopped = false;
    const facade = {
      getStatus: () => loop.getStatus(),
      runPass: () => loop.runPass(),
      stop() {
        if (stopped) return;
        stopped = true;
        poller.stop();
        loop.stop();
      },
    };
    return { ok: true, corpMemoryAggro: Object.freeze(facade) };
  } catch (err) {
    return { ok: false, reason: "CORP_MEMORY_AGGRO_START_FAILED", detail: messageOf(err) };
  }
}

module.exports = { startCorpMemoryAggro, createUnavailableCorpMemoryAggro, CORP_MEMORY_AGGRO_METHODS };
