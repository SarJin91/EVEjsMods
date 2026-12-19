"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const { DEFAULTS } = require("../../config");
const facts = require("../../tools/coverageFacts");

const EXPECTED = Object.freeze({
  443: "Ship Scanner I",
  597: "Punisher",
  603: "Merlin",
  594: "Incursus",
  587: "Rifter",
  450: "Gatling Pulse Laser I",
  562: "Light Electron Blaster I",
  484: "125mm Gatling AutoCannon I",
  10629: "Rocket Launcher I",
  499: "Light Missile Launcher I",
  246: "Multifrequency S",
  222: "Antimatter Charge S",
  185: "EMP S",
  2512: "Mjolnir Rocket",
  212: "Mjolnir Light Missile",
});

module.exports = ({ test }) => {
  test("default starter list: four racial frigates, small weapons and their ammunition", () => {
    assert.deepEqual([...DEFAULTS.starterTypeIds].sort((a, b) => a - b),
      Object.keys(EXPECTED).map(Number).sort((a, b) => a - b));
    assert.ok(DEFAULTS.starterTypeIds.length <= DEFAULTS.starterMaxTypes);
  });

  test("default starter types exist in game data and have a manufacturing blueprint", () => {
    if (!fs.existsSync(facts.FACTS_FILE)) return { skip: "test/coverage/vanilla-facts.json not found" };
    const rows = facts.readJson(facts.FACTS_FILE).blueprints;
    for (const typeId of DEFAULTS.starterTypeIds) {
      const row = rows.find((r) => r[1] === typeId && r[2] === "manufacturing");
      assert.ok(row, `starter ${typeId} has no manufacturing blueprint`);
      assert.equal(row[8], EXPECTED[typeId], `starter ${typeId} name`);
    }
  });
};
