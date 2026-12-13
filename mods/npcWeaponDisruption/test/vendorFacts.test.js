"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { MISSILE_ATTRIBUTES } = require("../lib/disruption");
const { DEPENDENCIES } = require("../lib/hook");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "server", "src");

const source = (relative) => fs.readFileSync(path.join(SERVER_SRC, relative), "utf8").replace(/\r\n/gu, "\n");

function block(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.ok(start >= 0, `marker not found: ${startMarker}`);
  const end = text.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `end marker not found after: ${startMarker}`);
  return text.slice(start, end);
}

const exportsBlock = (text) => block(text, "module.exports = {", "\n};");
const exportsSymbol = (text, symbol) => new RegExp(`^\\s*${symbol},$`, "mu").test(exportsBlock(text));

module.exports = ({ test }) => {
  test("seams of the npc weapon disruption fix exist", () => {
    const loop = source("space/npc/npcBehaviorLoop.js");
    assert.equal(loop.split("npcEquipment").length - 1, 1);
    const destructured = block(loop, "const {\n  getNpcWeaponModules,",
      "} = require(path.join(__dirname, \"./npcEquipment\"));");
    for (const symbol of ["estimateNpcWeaponEffectiveRange", "getNpcEntityMissileWeaponSource"]) {
      assert.ok(new RegExp(`^\\s*${symbol},$`, "mu").test(destructured), symbol);
    }
    const sync = block(loop, "function syncNpcWeapons(", "\nfunction ");
    assert.ok(sync.includes("const entityMissileSource = getNpcEntityMissileWeaponSource(entity);"));
    assert.ok(sync.includes("const effectiveRange = estimateNpcWeaponEffectiveRange(entity, moduleItem);"));

    const equipment = source("space/npc/npcEquipment.js");
    for (const symbol of ["buildNpcWeaponModuleSnapshot", "estimateNpcWeaponEffectiveRange",
      "getNpcEntityMissileWeaponSource"]) {
      assert.ok(exportsSymbol(equipment, symbol), symbol);
    }
    const missile = block(equipment, "function getNpcEntityMissileWeaponSource(", "\nfunction ");
    for (const field of ["maxVelocity", "flightTimeMs", "explosionRadius:", "explosionVelocity:", "approxRange:"]) {
      assert.ok(missile.includes(`    ${field}`), field);
    }
    assert.equal(missile.includes("hostileModuleState"), false);
    assert.equal(missile.includes("collectWeaponModifierEntries"), false);
    const snapshot = block(equipment, "function buildNpcWeaponModuleSnapshot(", "\nfunction ");
    assert.ok(snapshot.includes("directChargeModifierEntries: options.directChargeModifierEntries"));
    const range = block(equipment, "function computeNpcWeaponEffectiveRange(", "\nfunction ");
    assert.ok(range.includes("buildNpcWeaponModuleSnapshot(entity, moduleItem);"));
    for (const [name, body] of [["computeNpcWeaponEffectiveRange", range], ["buildNpcWeaponModuleSnapshot", snapshot]]) {
      for (const token of ["collectWeaponModifierEntries", "hostileModuleState"]) {
        assert.equal(body.includes(token), false, `${name} applies disruptor entries itself: ${token}`);
      }
    }

    for (const dep of DEPENDENCIES) {
      assert.ok(exportsSymbol(source(`${dep.tail}.js`), dep.symbol), `${dep.tail}.${dep.symbol}`);
    }

    const hostile = source("space/modules/hostileModuleRuntime.js");
    const guidance = block(hostile, "  guidanceDisrupt: Object.freeze({", "\n  }),");
    assert.ok(guidance.includes("stackingPenalized: true,"));
    const names = { maxVelocity: "ATTRIBUTE_MAX_VELOCITY", flightTimeMs: "ATTRIBUTE_EXPLOSION_DELAY",
      explosionVelocity: "ATTRIBUTE_AOE_VELOCITY", explosionRadius: "ATTRIBUTE_AOE_CLOUD_SIZE" };
    for (const [field, constant] of Object.entries(names)) {
      assert.equal(guidance.split(`modifiedAttributeID: ${constant},`).length - 1, 1, constant);
      const fallback = MISSILE_ATTRIBUTES[field];
      assert.ok(new RegExp(`^const ${constant} = getAttributeIDByNames\\("\\w+"\\) \\|\\| ${fallback};$`, "mu")
        .test(hostile), constant);
    }
  });
};
