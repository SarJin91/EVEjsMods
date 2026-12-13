"use strict";

const { TIER } = require("./schema");

const MIN_TIERS = Object.freeze([TIER.WARY, TIER.HOSTILE, TIER.VENDETTA]);
const OPERATOR_KIND_TOKEN = /^[A-Za-z][A-Za-z0-9-]{0,31}$/;
const CONCORD = "concord";

const INT_KEYS = Object.freeze([
  ["everyMs", "aggroEveryMs", 1],
  ["maxPlayersPerPass", "aggroMaxPlayersPerPass", 1],
  ["maxOwnersPerPlayer", "aggroMaxOwnersPerPlayer", 1],
  ["maxOrdersPerPass", "aggroMaxOrdersPerPass", 1],
  ["maxScan", "aggroMaxScan", 1],
  ["rangeMeters", "aggroRangeMeters", 0],
  ["yieldMs", "aggroYieldMs", 0],
  ["maxTracked", "aggroMaxTracked", 1],
]);

const SKIP_KEYS = Object.freeze(["excluded", "concord", "paused", "foreign", "busy", "yielded", "noTarget", "budget"]);

function parseOperatorKinds(text) {
  if (typeof text !== "string") return { ok: false, detail: "aggroExcludeOperatorKinds is not a string" };
  const kinds = new Set();
  for (const part of text.split(",")) {
    const token = part.trim();
    if (token === "") continue;
    if (!OPERATOR_KIND_TOKEN.test(token)) return { ok: false, detail: `aggroExcludeOperatorKinds token ${token}` };
    kinds.add(token);
  }
  return { ok: true, kinds };
}

function aggroSettingsOf(config) {
  const c = config && config.corpMemory;
  if (!c || typeof c !== "object") return { ok: false, detail: "corpMemory section missing" };
  if (typeof c.aggroEnabled !== "boolean" || typeof c.aggroHighsecEnabled !== "boolean") {
    return { ok: false, detail: "aggroEnabled or aggroHighsecEnabled is not a boolean" };
  }
  if (!MIN_TIERS.includes(c.aggroMinTier)) return { ok: false, detail: "aggroMinTier is not WARY, HOSTILE or VENDETTA" };
  const s = { enabled: c.aggroEnabled, highsecEnabled: c.aggroHighsecEnabled, minTier: c.aggroMinTier };
  for (const [name, key, min] of INT_KEYS) {
    if (!Number.isSafeInteger(c[key]) || c[key] < min) return { ok: false, detail: `${key} is not an integer >= ${min}` };
    s[name] = c[key];
  }
  const kinds = parseOperatorKinds(c.aggroExcludeOperatorKinds);
  if (!kinds.ok) return { ok: false, detail: kinds.detail };
  s.excludeOperatorKinds = kinds.kinds;
  return { ok: true, settings: Object.freeze(s) };
}

function eligiblePlayers(players, grudges) {
  const list = Array.isArray(players) ? players : [];
  return list.filter((p) => p && p.capsule !== true && p.cloaked !== true && grudges.has(p.characterId));
}

function distance(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function candidatesOf(npc, eligible, grudges, rangeMeters) {
  const out = [];
  for (const p of eligible) {
    const heat = grudges.get(p.characterId).get(npc.ownerId);
    if (heat === undefined) continue;
    const dist = distance(npc.position, p.position);
    if (rangeMeters > 0 && dist > rangeMeters) continue;
    out.push({ player: p, heat, dist });
  }
  out.sort((a, b) => b.heat - a.heat || a.dist - b.dist || a.player.characterId - b.player.characterId);
  return out.map((c) => c.player);
}

function exclusionOf(npc, settings) {
  if (npc.npcEntityType === CONCORD) return "concord";
  if (npc.noncombat === true) return "excluded";
  if (npc.operatorKind !== null && settings.excludeOperatorKinds.has(npc.operatorKind)) return "excluded";
  if (npc.paused === true) return "paused";
  return null;
}

function attackOf(npc, player) {
  return { entityId: npc.entityId, targetShipId: player.entityId, characterId: player.characterId,
    ownerId: npc.ownerId };
}

function planScene(input) {
  const { npcs, players, grudges, tracked, yieldedUntil, now, settings } = input;
  const ordersLeft = Number.isSafeInteger(input.ordersLeft) && input.ordersLeft > 0 ? input.ordersLeft : 0;
  const skipped = Object.fromEntries(SKIP_KEYS.map((k) => [k, 0]));
  const releases = [];
  const attacks = [];
  const yields = [];
  const handoffs = [];
  const keep = [];
  const eligible = eligiblePlayers(players, grudges);
  const shipsInScene = new Set((Array.isArray(players) ? players : []).map((p) => p && p.entityId));
  for (const npc of Array.isArray(npcs) ? npcs : []) {
    const entry = tracked.get(npc.entityId) || null;
    const exclusion = exclusionOf(npc, settings);
    if (exclusion !== null) {
      skipped[exclusion] += 1;
      const target = npc.grudgeTargetId > 0 ? npc.grudgeTargetId : (entry ? entry.targetShipId : 0);
      if (entry || npc.grudgeTargetId > 0) releases.push({ entityId: npc.entityId, targetShipId: target });
      continue;
    }
    if (entry) {
      if (npc.foreignOrder) {
        yields.push(npc.entityId);
        continue;
      }
      if (npc.grudgeTargetId === 0) {
        const pair = { entityId: npc.entityId, targetShipId: entry.targetShipId };
        (shipsInScene.has(entry.targetShipId) ? handoffs : releases).push(pair);
        continue;
      }
    } else {
      if ((yieldedUntil.get(npc.entityId) || 0) > now) {
        skipped.yielded += 1;
        continue;
      }
      if (npc.foreignOrder) {
        skipped.foreign += 1;
        continue;
      }
    }
    const candidates = candidatesOf(npc, eligible, grudges, settings.rangeMeters);
    if (npc.grudgeTargetId > 0) {
      if (candidates.some((p) => p.entityId === npc.grudgeTargetId)) {
        if (entry) keep.push(npc.entityId);
        else attacks.push(attackOf(npc, candidates.find((p) => p.entityId === npc.grudgeTargetId)));
      } else if (candidates.length > 0) {
        attacks.push(attackOf(npc, candidates[0]));
      } else {
        releases.push({ entityId: npc.entityId, targetShipId: npc.grudgeTargetId });
      }
      continue;
    }
    if (npc.currentTargetId > 0 && !candidates.some((p) => p.entityId === npc.currentTargetId)) {
      skipped.busy += 1;
      continue;
    }
    if (candidates.length === 0) {
      skipped.noTarget += 1;
      continue;
    }
    attacks.push(attackOf(npc, candidates[0]));
  }
  const allReleases = [...handoffs, ...releases];
  const releaseTake = Math.min(allReleases.length, ordersLeft);
  const attackTake = Math.min(attacks.length, ordersLeft - releaseTake);
  skipped.budget += allReleases.length - releaseTake + attacks.length - attackTake;
  for (const h of handoffs.slice(0, releaseTake)) yields.push(h.entityId);
  return { attacks: attacks.slice(0, attackTake), releases: allReleases.slice(0, releaseTake), yields, keep, skipped };
}

module.exports = { SKIP_KEYS, MIN_TIERS, aggroSettingsOf, parseOperatorKinds, eligiblePlayers, planScene };
