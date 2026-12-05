"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { readSdeHeader, streamLines } = require("../strength/sdeReader");
const { readGroups, readJsonl } = require("./sde");
const { CHARACTER_TYPE_ID } = require("./reference");

const SKILL_CATEGORY_ID = 16;
const SDE_FILES = Object.freeze(["_sde.jsonl", "groups.jsonl", "types.jsonl", "typeDogma.jsonl", "dogmaEffects.jsonl",
  "dogmaAttributes.jsonl"]);

const KEY_RE = /^\{"_key": (\d+),/;
const GROUP_RE = /"groupID": (\d+)/;

const finiteOrNull = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const intOrNull = (v) => (Number.isSafeInteger(v) ? v : null);

function attributeRow(row) {
  return Object.freeze({
    attributeID: Number(row._key),
    name: typeof row.name === "string" ? row.name : "",
    defaultValue: finiteOrNull(row.defaultValue) ?? 0,
    stackable: row.stackable !== false,
    highIsGood: row.highIsGood !== false,
    dataType: intOrNull(row.dataType),
    maxAttributeID: intOrNull(row.maxAttributeID),
  });
}

function effectRow(row) {
  return Object.freeze({
    effectID: Number(row._key),
    name: typeof row.name === "string" ? row.name : "",
    effectCategoryID: intOrNull(row.effectCategoryID) ?? 0,
    durationAttributeID: intOrNull(row.durationAttributeID),
    modifierInfo: Object.freeze((Array.isArray(row.modifierInfo) ? row.modifierInfo : [])
      .map((m) => Object.freeze({ ...m }))),
  });
}

/**
 * @param {string} sdeDir
 * @param {Iterable<number>} typeIds types of the fits; published skills and the character are added
 * @returns {Promise<{ok:true, build:number, groups:Map, types:Map, typeDogma:Map, effects:Map, attributes:Map,
 *   attributeIdsByName:Map<string,number>, skillTypeIds:number[]}
 *   | {ok:false, reason:"SDE_FILE_MISSING", detail:string}>}
 */
async function readDogmaSde(sdeDir, typeIds) {
  for (const file of SDE_FILES) {
    if (!fs.existsSync(path.join(sdeDir, file))) {
      return { ok: false, reason: "SDE_FILE_MISSING", detail: path.join(sdeDir, file) };
    }
  }
  const header = readSdeHeader(sdeDir);
  const groups = readGroups(sdeDir);
  const skillGroups = new Set([...groups.entries()].filter(([, g]) => g.categoryId === SKILL_CATEGORY_ID)
    .map(([id]) => id));
  const wanted = new Set([...typeIds].map(Number));
  wanted.add(CHARACTER_TYPE_ID);

  const types = new Map();
  await streamLines(path.join(sdeDir, "types.jsonl"), (line) => {
    const key = KEY_RE.exec(line);
    if (!key) return;
    const typeId = Number(key[1]);
    const group = GROUP_RE.exec(line);
    if (!wanted.has(typeId) && !(group && skillGroups.has(Number(group[1])))) return;
    const row = JSON.parse(line);
    const groupId = intOrNull(row.groupID) ?? 0;
    const groupRow = groups.get(groupId);
    types.set(typeId, Object.freeze({ typeId, groupId, categoryId: groupRow ? groupRow.categoryId ?? 0 : 0,
      published: row.published === true, mass: finiteOrNull(row.mass), capacity: finiteOrNull(row.capacity),
      volume: finiteOrNull(row.volume), radius: finiteOrNull(row.radius) }));
  });

  const typeDogma = new Map();
  await streamLines(path.join(sdeDir, "typeDogma.jsonl"), (line) => {
    const key = KEY_RE.exec(line);
    if (!key || !types.has(Number(key[1]))) return;
    const row = JSON.parse(line);
    const attrs = {};
    for (const a of row.dogmaAttributes || []) attrs[a.attributeID] = a.value;
    typeDogma.set(Number(key[1]), Object.freeze({ attrs: Object.freeze(attrs),
      effectIds: Object.freeze((row.dogmaEffects || []).map((e) => Number(e.effectID))) }));
  });

  const usedEffects = new Set();
  for (const row of typeDogma.values()) for (const id of row.effectIds) usedEffects.add(id);
  const effects = new Map();
  for (const row of readJsonl(path.join(sdeDir, "dogmaEffects.jsonl"))) {
    if (usedEffects.has(Number(row._key))) effects.set(Number(row._key), effectRow(row));
  }
  const attributes = new Map();
  const attributeIdsByName = new Map();
  for (const row of readJsonl(path.join(sdeDir, "dogmaAttributes.jsonl"))) {
    const def = attributeRow(row);
    attributes.set(def.attributeID, def);
    if (def.name && !attributeIdsByName.has(def.name)) attributeIdsByName.set(def.name, def.attributeID);
  }
  const skillTypeIds = [...types.values()]
    .filter((t) => t.published && skillGroups.has(t.groupId)).map((t) => t.typeId).sort((a, b) => a - b);
  return { ok: true, build: header.buildNumber, groups, types, typeDogma, effects, attributes, attributeIdsByName,
    skillTypeIds };
}

module.exports = { SKILL_CATEGORY_ID, readDogmaSde };
