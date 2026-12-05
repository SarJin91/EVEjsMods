"use strict";

const HULL_LADDER = Object.freeze(["frigate", "destroyer", "cruiser", "battlecruiser", "battleship"]);
const MAX_ESCORTS = 10;
const HULL_BOSS_KIND = "hull";

const SIZE_BY_GROUP = new Map([
  [831, "frigate"], [893, "frigate"], [1527, "frigate"], [1283, "frigate"],
  [541, "destroyer"],
  [894, "cruiser"], [833, "cruiser"], [906, "cruiser"], [832, "cruiser"], [28, "cruiser"], [380, "cruiser"],
  [1202, "cruiser"],
  [463, "battlecruiser"], [543, "battlecruiser"],
]);
const UNCAPPED_GROUPS = new Set([513, 902, 941, 883, 30, 485, 547, 659, 1538, 4594, 5120]);
const OFF_CATALOG_SIZE_BY_GROUP = new Map([[963, "cruiser"], [237, "frigate"], [31, "frigate"]]);

const rankOf = (hullClass) => HULL_LADDER.indexOf(hullClass);
const refuse = (detail) => ({ ok: false, detail });

function ladderClassOf(hullClass, groupId) {
  if (typeof hullClass === "string" && rankOf(hullClass) >= 0) return hullClass;
  if (hullClass === null || hullClass === undefined) return OFF_CATALOG_SIZE_BY_GROUP.get(groupId) || null;
  if (hullClass === "capsule") return null;
  return SIZE_BY_GROUP.get(groupId) || null;
}

function widestLadderClass(activeKey, storedKeys) {
  const active = typeof activeKey === "string" && rankOf(activeKey) >= 0 ? activeKey : null;
  if (active === null) return { key: null, raised: false };
  let key = active;
  for (const stored of Array.isArray(storedKeys) ? storedKeys : []) {
    if (typeof stored !== "string" || rankOf(stored) < 0) return { key: null, raised: true };
    if (rankOf(stored) > rankOf(key)) key = stored;
  }
  return { key, raised: rankOf(key) > rankOf(active) };
}

function parseHullCaps(text) {
  if (typeof text !== "string") return refuse("not a string");
  const caps = new Map();
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, caps };
  for (const raw of trimmed.split(",")) {
    const part = raw.trim();
    const bits = part.split(":").map((b) => b.trim());
    if (bits.length !== 3) return refuse(`entry "${part}" is not class:escorts:maxHull`);
    const [cls, countText, maxHull] = bits;
    if (rankOf(cls) < 0) return refuse(`unknown class "${cls}"`);
    if (rankOf(maxHull) < 0) return refuse(`unknown maxHull "${maxHull}"`);
    if (!/^\d+$/.test(countText)) return refuse(`escorts "${countText}" of ${cls}`);
    const maxEscorts = Number(countText);
    if (maxEscorts > MAX_ESCORTS) return refuse(`escorts ${maxEscorts} of ${cls} above ${MAX_ESCORTS}`);
    if (caps.has(cls)) return refuse(`duplicate class "${cls}"`);
    caps.set(cls, Object.freeze({ maxEscorts, maxHull }));
  }
  return { ok: true, caps };
}

function applyHullCap(boss, escorts, cap) {
  const list = Array.isArray(escorts) ? escorts : [];
  if (!cap || rankOf(cap.maxHull) < 0 || !Number.isSafeInteger(cap.maxEscorts) || cap.maxEscorts < 0) {
    return { boss, escorts: list, capped: false };
  }
  const top = rankOf(cap.maxHull);
  let capped = list.length > cap.maxEscorts;
  const outEscorts = list.slice(0, cap.maxEscorts).map((e) => {
    if (!e || rankOf(e.hullClass) <= top) return e;
    capped = true;
    const { profileId: _profileId, ...rest } = e;
    return { ...rest, hullClass: cap.maxHull };
  });
  let outBoss = boss;
  if (boss && rankOf(boss.hullClass) > top) {
    outBoss = { kind: HULL_BOSS_KIND, hullClass: cap.maxHull };
    capped = true;
  }
  return { boss: outBoss, escorts: outEscorts, capped };
}

module.exports = { parseHullCaps, applyHullCap, ladderClassOf, widestLadderClass, MAX_ESCORTS, HULL_LADDER, SIZE_BY_GROUP,
  UNCAPPED_GROUPS, OFF_CATALOG_SIZE_BY_GROUP };
