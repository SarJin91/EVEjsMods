"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { readSdeHeader, streamLines } = require("../strength/sdeReader");
const { resolveWeaponGroups } = require("./weaponGroups");

const ATTR = Object.freeze({
  capacity: 38,
  lowSlots: 12,
  medSlots: 13,
  hiSlots: 14,
  rigSlots: 1137,
  chargeSize: 128,
  chargeGroup1: 604,
  chargeGroup2: 605,
  chargeGroup3: 606,
  chargeGroup4: 609,
  chargeGroup5: 610,
  metaGroupID: 1692,
});
const CHARGE_GROUP_ATTRS = Object.freeze([ATTR.chargeGroup1, ATTR.chargeGroup2, ATTR.chargeGroup3,
  ATTR.chargeGroup4, ATTR.chargeGroup5]);
const KEPT_ATTRS = new Set(Object.values(ATTR));

const EFFECT_NAMES = Object.freeze(["moduleBonusAfterburner", "moduleBonusMicrowarpdrive"]);
const META_TECH2 = 2;

const KEY_RE = /^\{"_key": (\d+),/;
const META_T2_RE = /"metaGroupID": 2[,}]/;
const PARENT_RE = /"variationParentTypeID": \d+/;

const intOrNull = (v) => (Number.isSafeInteger(v) ? v : null);
const numberOrNull = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

function readJsonl(file) {
  const rows = [];
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (line.trim() !== "") rows.push(JSON.parse(line));
  }
  return rows;
}

function readGroups(sdeDir) {
  const out = new Map();
  for (const row of readJsonl(path.join(sdeDir, "groups.jsonl"))) {
    const name = row.name && typeof row.name.en === "string" ? row.name.en : "";
    out.set(Number(row._key), { categoryId: intOrNull(row.categoryID), name });
  }
  return out;
}

function readEffectNames(sdeDir) {
  const out = new Map();
  const wanted = new Set(EFFECT_NAMES);
  for (const row of readJsonl(path.join(sdeDir, "dogmaEffects.jsonl"))) {
    if (wanted.has(row.name)) out.set(Number(row._key), row.name);
  }
  const missing = EFFECT_NAMES.filter((name) => ![...out.values()].includes(name));
  return { effectNames: out, missing };
}

function typeRow(row, typeId, groups) {
  const group = groups.get(row.groupID) || { categoryId: null, name: "" };
  return {
    typeId,
    groupId: intOrNull(row.groupID),
    groupName: group.name,
    categoryId: group.categoryId,
    published: row.published === true,
    name: row.name && typeof row.name.en === "string" ? row.name.en : "",
    volume: numberOrNull(row.volume),
    capacity: numberOrNull(row.capacity),
    raceId: intOrNull(row.raceID),
    factionId: intOrNull(row.factionID),
    metaGroupId: intOrNull(row.metaGroupID),
    variationParentTypeId: intOrNull(row.variationParentTypeID),
    attrs: {},
    effects: [],
  };
}

function createSdeModel({ build, releaseDate, types }) {
  const byId = new Map();
  for (const row of types) byId.set(row.typeId, row);
  const t2ByParent = new Map();
  for (const row of byId.values()) {
    if (row.metaGroupId !== META_TECH2 || row.variationParentTypeId === null || !row.published) continue;
    if (!t2ByParent.has(row.variationParentTypeId)) t2ByParent.set(row.variationParentTypeId, []);
    t2ByParent.get(row.variationParentTypeId).push(row.typeId);
  }
  for (const list of t2ByParent.values()) list.sort((a, b) => a - b);
  return { build, releaseDate, types: byId, t2ByParent };
}

async function readFitSde(sdeDir, typeIds) {
  for (const file of ["_sde.jsonl", "groups.jsonl", "dogmaEffects.jsonl", "types.jsonl", "typeDogma.jsonl"]) {
    if (!fs.existsSync(path.join(sdeDir, file))) {
      return { ok: false, reason: "SDE_FILE_MISSING", detail: path.join(sdeDir, file) };
    }
  }
  const header = readSdeHeader(sdeDir);
  const groups = readGroups(sdeDir);
  const weaponGroups = resolveWeaponGroups(groups);
  if (!weaponGroups.ok) return weaponGroups;
  const { effectNames, missing } = readEffectNames(sdeDir);
  if (missing.length > 0) return { ok: false, reason: "SDE_EFFECT_MISSING", detail: missing.join(",") };

  const wanted = new Set([...typeIds].map(Number));
  const rows = new Map();
  await streamLines(path.join(sdeDir, "types.jsonl"), (line) => {
    const key = KEY_RE.exec(line);
    if (!key) return;
    const typeId = Number(key[1]);
    const variant = META_T2_RE.test(line) && PARENT_RE.test(line);
    if (!wanted.has(typeId) && !variant) return;
    rows.set(typeId, typeRow(JSON.parse(line), typeId, groups));
  });
  await streamLines(path.join(sdeDir, "typeDogma.jsonl"), (line) => {
    const key = KEY_RE.exec(line);
    if (!key) return;
    const row = rows.get(Number(key[1]));
    if (!row) return;
    const parsed = JSON.parse(line);
    for (const a of parsed.dogmaAttributes || []) {
      if (KEPT_ATTRS.has(a.attributeID)) row.attrs[a.attributeID] = a.value;
    }
    for (const e of parsed.dogmaEffects || []) {
      const name = effectNames.get(e.effectID);
      if (name) row.effects.push(name);
    }
    row.effects.sort();
  });
  for (const row of rows.values()) {
    const metaGroup = row.attrs[ATTR.metaGroupID];
    if (row.metaGroupId === null && Number.isSafeInteger(metaGroup) && metaGroup > 0) {
      row.metaGroupId = metaGroup;
    }
  }
  const model = createSdeModel({ build: header.buildNumber, releaseDate: header.releaseDate,
    types: [...rows.values()] });
  return { ok: true, sde: model, weaponGroups: { turret: weaponGroups.turret, missile: weaponGroups.missile } };
}

module.exports = { ATTR, CHARGE_GROUP_ATTRS, EFFECT_NAMES, readFitSde, createSdeModel, readGroups, readJsonl };
