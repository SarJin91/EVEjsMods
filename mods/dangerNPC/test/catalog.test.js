"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const catalog = require("../lib/roles/catalog");
const { ROLE_FITS, RACES, SIZE_CLASSES } = require("../lib/roles/data/fits");

const ALL_ON = Object.freeze({ dpsEnabled: true, roles: { tackle: true, neut: true, logistics: true } });

const IDENTITY = Object.freeze({
  profileId: "client_profile_1", factionId: 500010, corporationId: 1000127, label: "Guristas Augoror",
  securityStatus: -5, behaviorProfileId: "npc_default", lootTableId: "loot_none", bounty: 0,
  spawnDistanceMeters: 15000, preferredTargetMode: "nearest", entityType: "npc",
});

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const SHIP_CATEGORY = 6;
const ENTITY_CATEGORY = 11;
const KEY_RE = /^\{"_key":\s*(\d+),/u;

function sdeTypes(wanted) {
  const entrypoint = path.join(REPO_ROOT, "docker", "entrypoint.sh");
  if (!fs.existsSync(entrypoint)) return null;
  const build = /SDE_BUILD="(\d+)"/u.exec(fs.readFileSync(entrypoint, "utf8"));
  const dir = build && path.join(REPO_ROOT, "_local", "sde", `eve-online-static-data-${build[1]}-jsonl`);
  if (!dir || !fs.existsSync(path.join(dir, "types.jsonl")) || !fs.existsSync(path.join(dir, "groups.jsonl"))) return null;
  const types = new Map();
  for (const line of fs.readFileSync(path.join(dir, "types.jsonl"), "utf8").split("\n")) {
    const key = KEY_RE.exec(line);
    if (key && wanted.has(Number(key[1]))) types.set(Number(key[1]), JSON.parse(line));
  }
  const groups = new Map();
  for (const line of fs.readFileSync(path.join(dir, "groups.jsonl"), "utf8").split("\n")) {
    if (line.trim()) {
      const group = JSON.parse(line);
      groups.set(group._key, group.categoryID);
    }
  }
  return { types, categoryOf: (type) => groups.get(type.groupID) };
}

module.exports = ({ test }) => {
  test("built-in catalog is valid", () => {
    assert.deepEqual(catalog.validateCatalog(ROLE_FITS), { ok: true });
  });

  test("catalog covers the required roles", () => {
    const logi = ROLE_FITS.filter((fit) => fit.role === "logistics" && fit.sizeClass === "cruiser");
    for (const race of Object.values(RACES)) {
      assert.ok(logi.some((fit) => fit.race === race), `logistics race ${race}`);
      assert.ok(ROLE_FITS.some((fit) => fit.role === "tackle" && fit.sizeClass === "frigate" && fit.race === race));
    }
    assert.equal(logi.filter((fit) => fit.tank === "armor").length, 2);
    assert.equal(logi.filter((fit) => fit.tank === "shield").length, 2);
    assert.ok(ROLE_FITS.some((fit) => fit.role === "neut" && fit.sizeClass === "frigate"));
    assert.ok(ROLE_FITS.some((fit) => fit.role === "neut" && fit.sizeClass === "cruiser"));
    for (const sizeClass of SIZE_CLASSES) {
      assert.ok(ROLE_FITS.some((fit) => fit.role === "dps" && fit.sizeClass === sizeClass), `dps ${sizeClass}`);
    }
    for (const sizeClass of ["battlecruiser", "battleship"]) {
      const fit = ROLE_FITS.find((entry) => entry.role === "dps" && entry.sizeClass === sizeClass);
      assert.ok(fit.modules.some((m) => m.family === "energyNeutralizer" || m.family === "energyNosferatu"));
    }
  });

  test("validateCatalog rejects a duplicate fitId and a logi without remote reps", () => {
    const duplicate = catalog.validateCatalog([...ROLE_FITS, ROLE_FITS[0]]);
    assert.equal(duplicate.reason, "CATALOG_INVALID");
    assert.match(duplicate.detail, /duplicate fitId/u);
    const broken = ROLE_FITS.map((fit) => (fit.fitId === "logi_cruiser_amarr"
      ? { ...fit, modules: fit.modules.map((m) => ({ ...m, family: m.family === "remoteArmor" ? "other" : m.family })) }
      : fit));
    assert.match(catalog.validateCatalog(broken).detail, /logi_cruiser_amarr: role logistics needs/u);
  });

  test("fitFor picks the Amarr armor logistics cruiser for race 4", () => {
    const result = catalog.fitFor({ role: "logistics", sizeClass: "cruiser", race: RACES.amarr }, ALL_ON);
    assert.equal(result.ok, true);
    assert.equal(result.fit.fitId, "logi_cruiser_amarr");
    assert.equal(result.fit.tank, "armor");
    assert.equal(result.loadoutId, "dangernpc_logi_cruiser_amarr");
  });

  test("fitFor with an unknown race is deterministic and honours the tank", () => {
    const first = catalog.fitFor({ role: "logistics", sizeClass: "cruiser", race: 999 }, ALL_ON);
    const second = catalog.fitFor({ role: "logistics", sizeClass: "cruiser", race: 999 }, ALL_ON);
    assert.equal(first.fit.fitId, second.fit.fitId);
    const shield = catalog.fitFor({ role: "logistics", sizeClass: "cruiser", race: 999, tank: "shield" }, ALL_ON);
    assert.equal(shield.fit.tank, "shield");
  });

  test("fitFor refuses dps while player weapon fits are off", () => {
    const query = { role: "dps", sizeClass: "cruiser" };
    assert.deepEqual(catalog.fitFor(query, { dpsEnabled: false }), { ok: false, reason: "ROLE_DISABLED" });
    assert.equal(catalog.fitFor(query, ALL_ON).ok, true);
    assert.equal(catalog.fitFor({ role: "tackle", sizeClass: "frigate" }, { roles: { tackle: false } }).reason, "ROLE_DISABLED");
    assert.equal(catalog.fitFor({ role: "neut", sizeClass: "battleship" }, ALL_ON).reason, "NO_FIT");
    assert.equal(catalog.fitFor({ role: "sniper", sizeClass: "cruiser" }, ALL_ON).reason, "BAD_INPUT");
  });

  test("profileRowOf and loadoutRowOf build sdeEntityNpc rows", () => {
    const fit = catalog.fitById("logi_cruiser_amarr");
    const result = catalog.profileRowOf(fit, IDENTITY);
    assert.equal(result.ok, true);
    assert.equal(result.row.hardwareFamily, "sdeEntityNpc");
    assert.equal(result.row.loadoutID, "dangernpc_logi_cruiser_amarr");
    assert.equal(result.row.shipTypeID, fit.hullTypeId);
    assert.equal(result.row.presentationTypeID, fit.presentationTypeId);
    assert.equal(result.row.presentationName, IDENTITY.label);
    assert.equal(result.row.profileID, "client_profile_1");
    const loadout = catalog.loadoutRowOf(fit);
    assert.equal(loadout.loadoutID, "dangernpc_logi_cruiser_amarr");
    assert.equal(loadout.modules.length, fit.modules.length);
    assert.deepEqual(Object.keys(loadout.modules[0]), ["typeID", "flagID", "quantity"]);
    assert.deepEqual(catalog.profileRowOf(fit, { ...IDENTITY, corporationId: 0 }), { ok: false, reason: "BAD_INPUT" });
  });

  test("profile rows present an NPC entity, never the player hull", () => {
    const hulls = new Set(ROLE_FITS.map((fit) => fit.hullTypeId));
    const rows = ROLE_FITS.map((fit) => [fit, catalog.profileRowOf(fit, IDENTITY).row]);
    for (const [fit, row] of rows) {
      assert.ok(Number.isSafeInteger(row.presentationTypeID) && row.presentationTypeID > 0, fit.fitId);
      assert.ok(!hulls.has(row.presentationTypeID), `${fit.fitId} presents hull ${row.presentationTypeID}`);
      assert.equal(row.shipTypeID, fit.hullTypeId, fit.fitId);
    }
    const selfPresented = { ...ROLE_FITS[0], presentationTypeId: ROLE_FITS[0].hullTypeId };
    assert.deepEqual(catalog.profileRowOf(selfPresented, IDENTITY), { ok: false, reason: "BAD_INPUT" });
    assert.match(catalog.validateCatalog([selfPresented, ...ROLE_FITS.slice(1)]).detail, /bad presentationTypeId/u);
    const presentation = fs.readFileSync(path.join(REPO_ROOT, "server", "src", "space", "npc", "npcPresentation.js"),
      "utf8");
    assert.ok(presentation.includes("toPositiveInt(profile.presentationTypeID, 0)"), "vendor slim type source");
    assert.ok(presentation.includes("presentationType.categoryID"), "vendor slim category source");
    const sde = sdeTypes(new Set([...hulls, ...rows.map(([, row]) => row.presentationTypeID)]));
    if (sde === null) return;
    for (const [fit, row] of rows) {
      const hull = sde.types.get(fit.hullTypeId);
      const entity = sde.types.get(row.presentationTypeID);
      assert.ok(hull && entity, `${fit.fitId} types in SDE`);
      assert.equal(sde.categoryOf(hull), SHIP_CATEGORY, `${fit.fitId} hull category`);
      assert.equal(sde.categoryOf(entity), ENTITY_CATEGORY, `${fit.fitId} presentation ${row.presentationTypeID}`);
      assert.equal(entity.graphicID, hull.graphicID, `${fit.fitId} presentation graphic`);
    }
  });
};
