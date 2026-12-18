"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { findServerSrcOnDisk, GAMESTORE_SEARCH_MAX_DEPTH } = require("../../lib/adapter/locator");
const { buildVirtualCharacterRecord, genderCode, pickGender } = require("../../lib/virtualCorps/characterRecord");
const { buildAiRecord } = require("../../lib/shipAi/identity");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const KIND_OF_HELPER = Object.freeze({ int: "int", text: "text", real: "real", bool: "bool", ticks: "filetimeWithLegacy",
  cents: "cents" });

function characterRecordFields(source) {
  const helpers = Object.keys(KIND_OF_HELPER).join("|");
  const consts = new Map();
  const constRe = new RegExp(`^const (\\w+) = (${helpers})\\("(\\w+)"`, "gm");
  for (let m = constRe.exec(source); m; m = constRe.exec(source)) consts.set(m[1], [m[3], KIND_OF_HELPER[m[2]]]);
  const start = source.indexOf("table: \"character_records\"");
  const open = source.indexOf("fields: [", start);
  const close = source.indexOf("children: [", open);
  assert.ok(start > 0 && open > start && close > open, "character_records field block");
  const block = source.slice(open + "fields: [".length, close);
  const fields = new Map();
  const tokenRe = new RegExp(`(${helpers})\\("(\\w+)"|\\["(\\w+)",\\s*"\\w+",\\s*"(\\w+)"\\]|\\b([A-Za-z]\\w*)\\b`, "g");
  for (let m = tokenRe.exec(block); m; m = tokenRe.exec(block)) {
    if (m[1]) fields.set(m[2], KIND_OF_HELPER[m[1]]);
    else if (m[3]) fields.set(m[3], m[4]);
    else if (consts.has(m[5])) fields.set(consts.get(m[5])[0], consts.get(m[5])[1]);
  }
  return fields;
}

function acceptedBySchema(kind, value) {
  if (value === null || value === undefined) return true;
  if (kind === "int") return Number.isSafeInteger(value);
  if (kind === "text") return typeof value === "string";
  if (kind === "real") return typeof value === "number" && Number.isFinite(value);
  if (kind === "bool") return typeof value === "boolean";
  if (kind === "cents") return typeof value === "number" && Math.round(value * 100) / 100 === value;
  if (kind === "filetimeWithLegacy") {
    return (Number.isSafeInteger(value) && value >= 0) || (typeof value === "string" && /^[0-9]+$/.test(value));
  }
  if (kind === "entityID") return Number.isSafeInteger(value) || (typeof value === "string" && /^[0-9]+$/.test(value));
  return true;
}

const SPEC = Object.freeze({ identityKey: "f:500019:corp:0:char:0", name: "Aveline Bardot", bloodlineId: 1, raceId: 1,
  typeId: 1373, corporationId: 98000001, stationId: 60003760, systemId: 30000142, constellationId: 20000020,
  regionId: 10000002, securityRating: 0.5, nowMs: 1700000123456 });

module.exports = ({ test }) => {
  test("virtual character records: accountId null, integer gender, every typed character_records field matches "
    + "the EveJS schema", () => {
    const found = findServerSrcOnDisk(MOD_DIR, GAMESTORE_SEARCH_MAX_DEPTH, fs.existsSync);
    assert.ok(found.ok, JSON.stringify(found));
    const source = fs.readFileSync(path.join(found.srcDir, "gameStore", "shared-schema", "characterSchema.js"), "utf8")
      .replace(/\r\n/g, "\n");
    const fields = characterRecordFields(source);
    assert.ok(fields.size >= 60, `parsed ${fields.size} character_records fields`);
    assert.deepStrictEqual([fields.get("gender"), fields.get("accountId"), fields.get("characterID")],
      ["int", "int", "int"]);

    const records = [
      buildVirtualCharacterRecord({ ...SPEC, gender: "Female" }),
      buildVirtualCharacterRecord({ ...SPEC, gender: "Male" }),
      buildAiRecord({ aiId: 91000001, name: "Jin", corporationId: 1000169, bio: "bio", identityKey: "shipai:9001" }),
    ];
    for (const rec of records) {
      assert.strictEqual(rec.accountId, null, "accountId null keeps EveJS from provisioning a starter ship");
      assert.ok(Number.isInteger(rec.gender), `gender ${rec.gender}`);
      const wrong = [...fields].filter(([prop, kind]) => !acceptedBySchema(kind, rec[prop]))
        .map(([prop, kind]) => `${prop}:${kind}=${JSON.stringify(rec[prop])}`);
      assert.deepStrictEqual(wrong, []);
    }
    assert.deepStrictEqual([records[0].gender, records[1].gender], [0, 1]);
    assert.deepStrictEqual([genderCode("Female"), genderCode(0), genderCode("Male"), genderCode(1), genderCode(undefined)],
      [0, 0, 1, 1, 1]);
    assert.deepStrictEqual([pickGender(2), pickGender(3)], ["Female", "Male"], "name generator still gets a string");
  });
};
