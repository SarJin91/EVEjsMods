"use strict";

const CLS_PLAYER = "player";
const CLS_NPC = "npc";
const CLS_NONE = "none";
const PRIORITY_LAST = "last";

function distanceBetween(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function isTargetable(player) {
  return player.capsule !== true && player.cloaked !== true;
}

function planGroup(group, scene, standingOf, p, at, grudgeOf) {
  const { ships, players } = scene;
  const byEntity = new Map(players.map((player) => [player.entityId, player]));
  const attacks = [];
  const seen = [];
  for (const ship of ships) {
    if (!(ship.aggressedAtMs > 0) || ship.aggressedAtMs === group.seenAggressedAt.get(ship.entityId)) continue;
    const aggressor = byEntity.get(ship.aggressorEntityId);
    if (!aggressor) continue;
    if (!attacks.includes(aggressor.characterId)) attacks.push(aggressor.characterId);
    seen.push([ship.entityId, ship.aggressedAtMs]);
  }

  const center = ships.length > 0 ? ships[0].position : null;
  const inRange = center === null ? [] : players
    .map((player) => ({ player, distance: distanceBetween(center, player.position) }))
    .filter((row) => row.distance <= p.aggroRangeMeters);
  const byDistance = (a, b) => a.distance - b.distance || a.player.characterId - b.player.characterId;
  const isAggressor = ({ player }) => group.provoked.has(player.characterId) || attacks.includes(player.characterId);
  const isBadStanding = ({ player }) => standingOf(player.characterId) < p.hostileBelowStanding;
  const isGrudge = typeof grudgeOf === "function" ? ({ player }) => grudgeOf(player.characterId) === true
    : () => false;
  const isHostile = (row) => isBadStanding(row) || isGrudge(row);
  const targetable = inRange.filter(({ player }) => isTargetable(player));
  const idsOf = (rows) => rows.sort(byDistance).map((row) => row.player.entityId);
  const merged = { cls: CLS_PLAYER, ids: idsOf(targetable.filter((row) => isAggressor(row) || isHostile(row))) };
  const npcIds = (Array.isArray(scene.npcs) ? scene.npcs : []).map((npc) => npc.entityId);
  const npcLayer = { cls: CLS_NPC, ids: npcIds };
  let layers;
  if (npcIds.length === 0 || p.npcPriority === PRIORITY_LAST) {
    layers = [merged, npcLayer];
  } else {
    const aggressors = { cls: CLS_PLAYER, ids: idsOf(targetable.filter(isAggressor)) };
    const others = targetable.filter((row) => !isAggressor(row) && isHostile(row));
    const badStanding = { cls: CLS_PLAYER, ids: idsOf(others) };
    layers = [aggressors, npcLayer, badStanding];
  }
  const layer = layers.find((l) => l.ids.length > 0) || null;

  const orders = [];
  const assign = [];
  ships.forEach((ship, i) => {
    if (layer !== null) {
      const keep = layer.ids.includes(ship.manualTargetId);
      const targetId = keep ? ship.manualTargetId : layer.ids[i % layer.ids.length];
      if (!keep) orders.push({ entityId: ship.entityId, targetId });
      assign.push({ entityId: ship.entityId, targetId, cls: layer.cls });
      return;
    }
    if (ship.manualTargetId > 0) orders.push({ entityId: ship.entityId, targetId: 0 });
    assign.push({ entityId: ship.entityId, targetId: 0, cls: CLS_NONE });
  });

  return { attacks, orders, assign, expire: at - group.spawnedAt >= p.groupTtlMs && inRange.length === 0, seen };
}

function relationOfPlan(ships, orders) {
  const ordered = new Set(orders.map((o) => o.entityId));
  const engaged = orders.some((o) => o.targetId > 0)
    || ships.some((ship) => ship.manualTargetId > 0 && !ordered.has(ship.entityId));
  return engaged ? "hostile" : "neutral";
}

module.exports = { planGroup, relationOfPlan, CLS_NPC };
