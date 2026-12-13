"use strict";

const path = require("path");

process.env.HOTPATH_NO_INSTALL = "1";
const loader = require("../../loader");
const { DROPPED_FIELDS } = require("../../lib/packFactsDrop");

const serverSrc = process.argv[2];
const logs = [];
const mode = process.argv[3];
const drop = mode === "installed" ? null
  : loader.installPackFactsDropHook({ packFactsDrop: mode === "on" }, { log: (line) => logs.push(line) });
const authority = require(path.join(serverSrc, "services", "dungeon", "dungeonAuthority.js"));
const manager = require(path.join(serverSrc, "contentPacks", "contentPackManager.js"));
const { readCoreDungeonAuthorityPayload } = require(path.join(serverSrc, "services", "dungeon", "dungeonAuthorityPayload.js"));

const view = () => ({
  payload: authority.getPayload(),
  clientTemplate: authority.getClientDungeonTemplate(1),
  combat: authority.listTemplatesByFamily("combat"),
  bySource: authority.listTemplatesBySource("client"),
});
const first = view();
authority.clearCache();
const rebuilt = view();
const base = readCoreDungeonAuthorityPayload();
manager.applyDungeonContentPacks(base, []);

process.stdout.write(`${JSON.stringify({
  first, rebuilt, logs,
  factsReadAgain: DROPPED_FIELDS.filter((field) => Object.keys(base[field] || {}).length > 0),
  state: loader.packFactsDropStateText(drop),
})}\n`, () => process.exit(0));
