"use strict";

const SLOT = Object.freeze({ BOOST: "BOOST", BARGE: "BARGE", ESCORT: "ESCORT" });
const ROLE = Object.freeze({ BOOST: "FLEET_BOOST", MINER: "MINER", ESCORT: "FLEET_ESCORT" });
const PRIORITY = Object.freeze([SLOT.BOOST, SLOT.BARGE, SLOT.ESCORT]);

function rowOf(rows, shipTypeId, role) {
  return rows.find((r) => r && r.shipTypeId === shipTypeId && Array.isArray(r.roles) && r.roles.includes(role))
    || null;
}

function planGroupFleet(input) {
  const rows = input && Array.isArray(input.rows) ? input.rows : [];
  const members = input && Array.isArray(input.members) ? input.members : [];
  const escort = input && input.escort && Number.isSafeInteger(input.escort.max) ? input.escort : null;
  const bargesMin = input && Number.isSafeInteger(input.bargesMin) && input.bargesMin > 0 ? input.bargesMin : 1;
  const room = input && Number.isSafeInteger(input.room) && input.room > 0 ? input.room : 0;
  const leaderType = input && input.leader ? input.leader.shipTypeId : null;
  const leaderSlot = rowOf(rows, leaderType, ROLE.BOOST) ? SLOT.BOOST
    : rowOf(rows, leaderType, ROLE.MINER) ? SLOT.BARGE : null;
  if (leaderSlot === null) return { ok: false, reason: "LEADER_NO_SLOT", barges: 0 };
  const dropped = { otherOrg: 0, noSlot: 0, capped: 0 };
  let hasBoost = leaderSlot === SLOT.BOOST;
  let escorts = 0;
  const placed = [];
  for (const m of members) {
    if (!m || !Number.isSafeInteger(m.pilotId)) {
      dropped.noSlot += 1;
      continue;
    }
    if (m.sameOrg !== true) {
      dropped.otherOrg += 1;
      continue;
    }
    if (!hasBoost && rowOf(rows, m.shipTypeId, ROLE.BOOST)) {
      hasBoost = true;
      placed.push({ pilotId: m.pilotId, slot: SLOT.BOOST, escortProfileId: null });
      continue;
    }
    if (rowOf(rows, m.shipTypeId, ROLE.MINER)) {
      placed.push({ pilotId: m.pilotId, slot: SLOT.BARGE, escortProfileId: null });
      continue;
    }
    const guard = escort && escorts < escort.max ? rowOf(rows, m.shipTypeId, ROLE.ESCORT) : null;
    if (guard) {
      escorts += 1;
      placed.push({ pilotId: m.pilotId, slot: SLOT.ESCORT, escortProfileId: guard.profileId });
      continue;
    }
    dropped.noSlot += 1;
  }
  const order = PRIORITY.flatMap((slot) => placed.filter((p) => p.slot === slot));
  const keep = new Set(order.slice(0, room));
  dropped.capped = placed.length - keep.size;
  const kept = placed.filter((p) => keep.has(p)).map((p) => Object.freeze(p));
  const barges = (leaderSlot === SLOT.BARGE ? 1 : 0) + kept.filter((p) => p.slot === SLOT.BARGE).length;
  if (barges < bargesMin) return { ok: false, reason: "TOO_FEW", barges };
  return { ok: true, leaderSlot, members: kept, dropped: Object.freeze(dropped) };
}

module.exports = { planGroupFleet, GROUP_FLEET_SLOT: SLOT };
