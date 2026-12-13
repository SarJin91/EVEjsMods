"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { EFFECTS_BY_FAMILY } = require("../lib/adapter/rows");

const SERVER_SRC = path.join(__dirname, "..", "..", "..", "server", "src");

const source = (relative) => fs.readFileSync(path.join(SERVER_SRC, relative), "utf8").replace(/\r\n/gu, "\n");

function block(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.ok(start >= 0, `marker not found: ${startMarker}`);
  const end = text.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `end marker not found after: ${startMarker}`);
  return text.slice(start, end);
}

const destructures = (text, symbol) => new RegExp(`const\\s*\\{[^}]*\\b${symbol}\\b[^}]*\\}\\s*=\\s*require\\(`, "u").test(text);

module.exports = ({ test }) => {
  test("first-load consumers destructure the wrapped exports", () => {
    assert.ok(destructures(source("space/npc/npcData.js"), "getCapitalNpcGeneratedRows"));
    assert.ok(destructures(source("space/npc/npcBehaviorLoop.js"), "getNpcAssistanceModules"));
  });

  test("brain reads npcEquipment only through its top-level destructuring", () => {
    const loop = source("space/npc/npcBehaviorLoop.js");
    assert.equal(loop.split("npcEquipment").length - 1, 1);
    const service = block(source("space/npc/npcService.js"), "module.exports = {", "\n};");
    assert.ok(/\bgetControllerByEntityID,/u.test(service));
    assert.ok(source("space/npc/npcBehaviorLoop.js").includes("controller.manualOrder = normalizedOrder;"));
  });

  test("friendly assistance target compares operatorKind", () => {
    const body = block(source("space/npc/npcBehaviorLoop.js"), "function isFriendlyNpcAssistanceTarget(", "\nfunction ");
    assert.ok(body.includes("sourceOperatorKind === targetOperatorKind"));
  });

  test("vendor effect tables hold the effect names used for fit validation", () => {
    const assistance = block(source("space/modules/assistanceModuleRuntime.js"), "const ASSISTANCE_EFFECTS = ", "\n});");
    const hostile = block(source("space/modules/hostileModuleRuntime.js"), "const HOSTILE_EFFECT_DEFINITIONS_BY_NAME = ",
      "\n});");
    assert.ok(assistance.includes("  shipmoduleremotearmorrepairer:"));
    assert.ok(hostile.includes("  energynosferatufalloff:"));
    for (const [family, name] of Object.entries(EFFECTS_BY_FAMILY)) {
      const table = family.startsWith("remote") ? assistance : hostile;
      assert.ok(table.includes(`  ${name}:`), `${family}: ${name}`);
    }
  });

  test("sdeEntityNpc hardware passes validation before the family policy", () => {
    const body = block(source("space/npc/npcHardwareCatalog.js"), "function validateNpcHardwareDefinition(", "\n}\n");
    const early = body.indexOf("if (family === HARDWARE_FAMILY_SDE_ENTITY_NPC) {");
    const policy = body.indexOf("NPC_HARDWARE_POLICY_BY_FAMILY[family]");
    assert.ok(early > 0 && policy > early);
    assert.ok(body.slice(early, policy).includes("success: true"));
  });
};
