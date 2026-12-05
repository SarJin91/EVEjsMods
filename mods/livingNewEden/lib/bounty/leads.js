"use strict";

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const byLead = (a, b) => a.jumps - b.jumps || b.rewardIsk - a.rewardIsk
  || (a.wantedId < b.wantedId ? -1 : a.wantedId > b.wantedId ? 1 : 0);

function safeList(fn, id) {
  try {
    const out = fn(id);
    return Array.isArray(out) ? out : [];
  } catch (_err) {
    return [];
  }
}

function findLeads(q) {
  const s = q || {};
  if (!isId(s.systemId) || !Number.isSafeInteger(s.maxJumps) || s.maxJumps < 0) return [];
  if (!Number.isSafeInteger(s.maxLeads) || s.maxLeads <= 0) return [];
  if (typeof s.neighborsOf !== "function" || typeof s.targetsIn !== "function") return [];
  const found = [];
  const seen = new Set([s.systemId]);
  let frontier = [s.systemId];
  for (let jumps = 0; frontier.length > 0 && jumps <= s.maxJumps; jumps += 1) {
    const next = [];
    for (const id of frontier) {
      for (const t of safeList(s.targetsIn, id)) {
        if (!t || typeof t.wantedId !== "string" || t.wantedId === "") continue;
        found.push({ wantedId: t.wantedId, systemId: id, stayIndex: t.stayIndex, jumps,
          rewardIsk: Number.isFinite(t.rewardIsk) ? t.rewardIsk : 0 });
      }
      if (jumps === s.maxJumps) continue;
      for (const n of safeList(s.neighborsOf, id)) {
        if (isId(n) && !seen.has(n)) {
          seen.add(n);
          next.push(n);
        }
      }
    }
    frontier = next;
  }
  return found.sort(byLead).slice(0, s.maxLeads);
}

function createLeadStore(o) {
  const maxCharacters = Math.max(1, Number.isSafeInteger(o && o.maxCharacters) ? o.maxCharacters : 1);
  const ttlMs = Math.max(0, Number.isSafeInteger(o && o.ttlMs) ? o.ttlMs : 0);
  let byCharacter = new Map();

  function touch(characterId, entry) {
    byCharacter.delete(characterId);
    byCharacter.set(characterId, entry);
    while (byCharacter.size > maxCharacters) byCharacter.delete(byCharacter.keys().next().value);
  }

  return {
    put(characterId, leads, atMs) {
      if (!isId(characterId) || !Number.isSafeInteger(atMs)) return;
      const prev = byCharacter.get(characterId);
      const list = (Array.isArray(leads) ? leads : []).map((l) => Object.freeze({ ...l, at: atMs,
        expiresAt: atMs + ttlMs }));
      touch(characterId, { scanAt: prev ? prev.scanAt : null, leads: list });
    },
    get(characterId, now) {
      const entry = byCharacter.get(characterId);
      if (!entry) return [];
      return entry.leads.filter((l) => Number.isFinite(now) && now >= l.at && now < l.expiresAt);
    },
    cooling(characterId, now, cooldownMs) {
      const entry = byCharacter.get(characterId);
      if (!entry || entry.scanAt === null || !(cooldownMs > 0)) return false;
      return now >= entry.scanAt && now - entry.scanAt < cooldownMs;
    },
    markScan(characterId, now) {
      if (!isId(characterId) || !Number.isSafeInteger(now)) return;
      const prev = byCharacter.get(characterId);
      touch(characterId, { scanAt: now, leads: prev ? prev.leads : [] });
    },
    characterIds: () => [...byCharacter.keys()],
    size: () => byCharacter.size,
    clear() {
      byCharacter = new Map();
    },
  };
}

module.exports = { findLeads, createLeadStore };
