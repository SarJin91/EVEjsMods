"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { findServerSrcOnDisk } = require("../../lib/adapter/locator");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SERVER_SEARCH_MAX_DEPTH = 5;

function srcDir() {
  const found = findServerSrcOnDisk(MOD_DIR, SERVER_SEARCH_MAX_DEPTH, fs.existsSync);
  assert.ok(found.ok, "EveJS server/src not found above the mod");
  return found.srcDir;
}

function vendorText(rel) {
  return fs.readFileSync(path.join(srcDir(), ...rel.split("/")), "utf8").replace(/\r\n/g, "\n");
}

function listJs(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJs(full));
    else if (entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

function bodyOf(text, head) {
  const start = text.indexOf(head);
  assert.ok(start >= 0, `${head} not found`);
  const end = text.indexOf("\n}\n", start);
  return text.slice(start, end < 0 ? text.length : end);
}

module.exports = ({ test }) => {
  test("NH5 vendor facts: friendly NPC targets need both flags and one live kind, dormancy, standings, crimes", () => {
    const loop = vendorText("space/npc/npcBehaviorLoop.js");
    const at = loop.indexOf("sourceAllowsFriendlyNpcTargets &&");
    assert.ok(at > 0, "friendly NPC target guard");
    const guard = loop.slice(loop.lastIndexOf("const sourceAllowsFriendlyNpcTargets", at), at + 200);
    for (const piece of ["behaviorOverrides.allowFriendlyNpcTargets === true",
      "targetController.behaviorOverrides.allowFriendlyNpcTargets === true",
      "String(sourceController && sourceController.operatorKind || \"\").trim()",
      "String(targetController && targetController.operatorKind || \"\").trim()",
      "sourceOperatorKind === targetOperatorKind"]) {
      assert.ok(guard.includes(piece), piece);
    }

    const dormancy = vendorText("space/npc/npcCombatDormancy.js");
    assert.ok(dormancy.includes("for (const controller of listControllersBySystem(scene.systemID))"),
      "dormancy walks the live controllers");
    const qualifies = bodyOf(dormancy, "function isCombatDormantControllerRecord(");
    assert.ok(qualifies.includes("String(controllerRecord.operatorKind || \"\").trim()"),
      "dormancy qualifies by the live operator kind");
    const gate = bodyOf(dormancy, "function canDematerializeDormantCombatController(");
    assert.ok(gate.includes("if (controller.manualOrder) {\n    return false;"),
      "an attacker with a manual order never goes dormant on an empty scene");
    assert.ok(gate.includes("if (hasRecentAggression(controller, nowMs)) {"), "a recently shot target stays");

    const standing = vendorText("services/character/standingRuntime.js");
    assert.ok(/^function listNpcStandings\(\)/m.test(standing), "listNpcStandings");
    assert.ok(/^ {2}listNpcStandings,$/m.test(standing), "listNpcStandings export");

    const crime = vendorText("services/security/crimewatchState.js");
    assert.ok(crime.includes("if (getEntityActorKind(attackerEntity) !== \"player\")"), "an NPC attacker is no crime");

    const bounty = bodyOf(vendorText("services/bounty/bountyRuntime.js"), "function recordNpcBountyKill(");
    const noKiller = new RegExp("const characterID = resolveAttackerCharacterID\\(finalAttacker, context\\);\\n"
      + " {2}if \\(!characterID\\) \\{\\n {4}return null;");
    assert.ok(noKiller.test(bounty), "no bounty without a character killer");

    const order = bodyOf(loop, "function normalizeManualOrder(order)");
    assert.ok(order.includes("...order,"), "a manual order keeps its extra marker keys");
  });

  test("NH8 vendor facts: the dormancy loop is taken at load, controller records go through the store export", () => {
    for (const rel of ["space/runtime/spaceRuntime/sessions.js", "space/runtime/spaceRuntime/tick.js"]) {
      const text = vendorText(rel);
      assert.ok(/^ {2}dematerializeDormantCombatControllersForScene,\n\} = require\(/m.test(text),
        `${rel} destructures the dormancy loop at load`);
    }
    const native = vendorText("space/npc/nativeNpcService.js");
    assert.ok(/^const nativeNpcStore = require\(/m.test(native), "the store is used through its module object");
    assert.ok(!/upsertNativeController,\n\} = require/.test(native), "no destructured store upsert");
    const record = bodyOf(native, "function buildStoredControllerRecordFromRuntimeController(");
    assert.ok(record.includes("(runtimeController && runtimeController.behaviorOverrides)"),
      "the stored record takes the runtime overrides");
    assert.ok(native.includes("nativeNpcStore.upsertNativeController(\n        buildStoredControllerRecordFromRuntimeController("),
      "dematerialize persists the runtime controller through the store export");

    const name = "dematerializeDormantCombatControllersForScene";
    const own = vendorText("space/npc/npcCombatDormancy.js").split("\n").filter((line) => line.includes(name))
      .map((line) => line.trim());
    assert.strictEqual(own.length, 2, "the dormancy module names its loop only in the definition and the export");
    assert.ok(own[0].startsWith(`function ${name}(`), "definition");
    assert.strictEqual(own[1], `${name},`, "export");
    const space = path.join(srcDir(), "space");
    const call = new RegExp(`(?<!function )\\b${name}\\(`);
    const callers = listJs(space).filter((file) => call.test(fs.readFileSync(file, "utf8")))
      .map((file) => path.basename(file)).sort();
    assert.deepStrictEqual(callers, ["sessions.js", "tick.js"], "only the session and tick paths call the loop");
  });

  test("NH12 vendor facts: rats aggro only players, a manual attack order bypasses classes and is persisted", () => {
    const loop = vendorText("space/npc/npcBehaviorLoop.js");
    const classes = bodyOf(loop, "function resolveAutoAggroTargetClasses(");
    assert.ok(classes.includes("\"preferredTargetThenNearestPlayer\""), "default target preference");
    assert.ok(/case "preferredtargetthennearestplayer":\n {4}default:\n {6}return \["player"\];/.test(classes),
      "the default classes are players only");
    const desired = bodyOf(loop, "function resolveDesiredTarget(");
    assert.ok(desired.includes("if (!manualTarget) {\n      controller.manualOrder = null;"),
      "an attack order on a missing target is cleared by the vendor");
    assert.ok(desired.includes("return isValidCombatTarget(entity, manualTarget, { allowPodKill }) ? manualTarget : null;"),
      "an attack order on a present target checks only friendliness");
    const order = bodyOf(loop, "function issueManualOrder(");
    assert.ok(order.includes("if (String(controller.runtimeKind || \"\").trim() === \"nativeAmbient\") {\n"
      + "      controller.runtimeKind = \"nativeCombat\";"), "a manual order turns an ambient controller into combat");
    const record = bodyOf(vendorText("space/npc/nativeNpcService.js"),
      "function buildStoredControllerRecordFromRuntimeController(");
    assert.ok(record.includes("manualOrder:\n      runtimeController && runtimeController.manualOrder\n"
      + "        ? cloneValue(runtimeController.manualOrder)"), "the stored record copies the manual order");
  });

  test("NH25 vendor fact: the stored controller record keeps the spawn kind, so a borrowed traffic kind is not "
    + "listed as traffic", () => {
    const native = vendorText("space/npc/nativeNpcService.js");
    const head = "\nfunction buildStoredControllerRecordFromRuntimeController(";
    const start = native.indexOf(head);
    assert.ok(start >= 0, "record builder");
    const end = native.indexOf("\nfunction ", start + 1);
    const body = native.slice(start, end < 0 ? native.length : end);
    assert.ok(body.includes("...cloneValue(controllerRecord || {})"), "the record starts from the stored copy");
    assert.ok(!body.includes("operatorKind"), "the live operator kind is not copied");

    const SA = require("../highsecLife/standingAggro.test").rig;
    const g = SA.fakeGame();
    g.controllers.get(7001).operatorKind = "lneTraffic";
    g.mods["space/npc/nativeNpcStore"].listNativeControllersForSystem = () => [{ entityID: 7001, operatorKind: "lne" },
      { entityID: 9001, operatorKind: "lneTraffic" }];
    const listed = SA.adapterSeam(g).listTrafficIds(30000144);
    assert.deepStrictEqual(listed, { ok: true, ids: [9001] }, "a pirate with a borrowed traffic kind is not traffic");
  });
};
