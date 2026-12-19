"use strict";

const assert = require("node:assert");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { createController } = require("../lib/controller");
const { createGalaxies } = require("../lib/galaxies");
const { startServer } = require("../lib/server");
const { write, tempRoot } = require("./rig");
const { localRig } = require("./local");
const { dockerRig, newLocalRig, scriptsOf } = require("./newWorld");
const { send, settled, windowRig } = require("./window");

const GALAXY_MOD = path.join(__dirname, "..", "..", "createNewEden");
const SETTINGS = "mods/createNewEden/settings.override.json";
const SEASON = "mods/createNewEden/galaxy.json";
const OLD_SETTINGS = { schemaVersion: 1, revision: 3, values: { enabled: false, outsideShiftLy: 900 } };
/** Written by an editor that puts a byte order mark first, as the mod reads it too. */
const OLD_TEXT = `${String.fromCharCode(0xfeff)}${JSON.stringify(OLD_SETTINGS)}`;
const NEW_SETTINGS = {
  schemaVersion: 1, revision: 4, values: { enabled: true, outsideShiftLy: 900, galaxyEnabled: true },
};
const WANTED = { market: "npc", keepSettings: true };
const KEPT = 2;

/** Create New Eden in an EveJS folder: its real code from this repository. */
function installMod(root) {
  write(root, "mods/createNewEden/loader.js", "// on\n");
  for (const name of ["lib/season.js", "lib/wizard/index.js"]) {
    write(root, `mods/createNewEden/${name}`, `module.exports = require(${JSON.stringify(path.join(GALAXY_MOD, name))});\n`);
  }
}

async function propose() {
  const root = tempRoot();
  installMod(root);
  const galaxies = createGalaxies({ root, kept: KEPT });
  const shown = await galaxies.propose({ seed: "alpha", params: {} });
  assert.strictEqual(shown.ok, true, shown.detail);
  return { galaxies, shown, galaxy: galaxies.documentOf(shown.id) };
}

let shared = null;
/** One galaxy for all builds, because making it takes the longest. */
const proposed = () => (shared ??= propose());

/** The same for both stores: where the world and the notes are, and a window opened anew after the old one died. */
const RIGS = {
  async docker() {
    const r = await dockerRig();
    installMod(r.app);
    const put = (rel, text) => write(r.dirOf("evejs-data"), rel, text);
    put(SETTINGS, OLD_TEXT);
    const old = r.world();
    return { r, old, put, data: r.dirOf("evejs-data"), prefix: "", notes: path.dirname(r.note), reopen: () => r.open(), app: r.app,
      failMarket: (on) => { r.onBuild = (step) => (on && step === "run" ? { status: 1, stdout: "", stderr: "x" } : null); } };
  },
  async local() {
    let fail = false;
    const onScript = (step) => (fail && step === "market" ? { status: 1, stdout: "", stderr: "x" } : null);
    const r = await newLocalRig({ onScript });
    installMod(r.root);
    const put = (rel, text) => r.put(`_local/${rel}`, text);
    put(SETTINGS, OLD_TEXT);
    const old = r.world();
    return { r, old, put, prefix: "_local/", notes: r.saves, app: r.root, failMarket: (on) => { fail = on; },
      reopen: () => localRig(r.root, { execBuild: scriptsOf(r.root, []) }).store };
  },
};
const documentsIn = (notes) => (fs.existsSync(notes) ? fs.readdirSync(notes) : []).filter((name) => name.includes(".galaxy-"));

function assertGalaxy({ r, prefix, notes }, { shown, galaxy }) {
  const world = r.world();
  assert.ok(world[`${prefix}${SEASON}`] === galaxy.text, "the season file is the document that was shown");
  const { approvedAt, contentHash, ...season } = JSON.parse(world[`${prefix}${SEASON}`]);
  const { widthLightYears, ...seen } = shown.galaxy;
  assert.ok(approvedAt && widthLightYears > 0);
  assert.deepStrictEqual(season, seen);
  const { generatedAt, ...content } = season;
  assert.strictEqual(createHash("sha256").update(JSON.stringify(content)).digest("hex"), contentHash);
  assert.deepStrictEqual(JSON.parse(world[`${prefix}${SETTINGS}`]), NEW_SETTINGS);
  assert.deepStrictEqual(documentsIn(notes), []);
}

async function builtWith(kind) {
  const it = await RIGS[kind]();
  const chosen = await proposed();
  const { r } = it;
  if (kind === "docker") {
    r.onBuild = (step, _onLine, world) => {
      if (step === "up") write(world, "gameStore/manifest.json", JSON.stringify({ build: 1 }));
    };
  }
  const steps = new Set();
  const done = await r.store.startNew({ ...WANTED, galaxy: chosen.galaxy }, ({ phase, step, stepNumber, stepCount }) => {
    if (phase === "building") steps.add(`${step} ${stepNumber}/${stepCount}`);
  });
  assert.strictEqual(done.ok, true, done.detail);
  assert.deepStrictEqual([...steps], ["database 1/4", "market 2/4", "settings 3/4", "galaxy 4/4"]);
  assertGalaxy(it, chosen);
  return done;
}

const tests = {
  "galaxy in Docker: the season file of the new world is the galaxy that was shown, other settings stay": async () => {
    const done = await builtWith("docker");
    assert.deepStrictEqual(done.warnings.map(({ code }) => code), ["GALAXY_OTHER_DATA"]);
  },

  "galaxy without Docker: the season file of the new world is the galaxy that was shown, other settings stay": async () => {
    assert.deepStrictEqual((await builtWith("local")).warnings, []);
  },

  "galaxy: an interrupted build is finished by another window with the same galaxy, a changed file stops it": async () => {
    const chosen = await proposed();
    for (const [kind, make] of Object.entries(RIGS)) {
      const it = await make();
      it.failMarket(true);
      const broken = await it.r.store.startNew({ ...WANTED, galaxy: chosen.galaxy });
      assert.deepStrictEqual([broken.reason, broken.step], ["BUILD_FAILED", "market"], `${kind}: ${broken.detail}`);
      it.failMarket(false);
      const [name] = documentsIn(it.notes);
      const file = path.join(it.notes, name);
      fs.writeFileSync(file, `${chosen.galaxy.text} `);
      const half = it.r.world();
      const refused = await it.reopen().recover("retry");
      assert.deepStrictEqual([refused.reason, refused.worldIntact], ["GALAXY_DAMAGED", false], kind);
      assert.deepStrictEqual(it.r.world(), half);
      fs.writeFileSync(file, chosen.galaxy.text);
      const finished = await it.reopen().recover("retry");
      assert.strictEqual(finished.ok, true, `${kind}: ${finished.detail}`);
      assertGalaxy(it, chosen);
    }
  },

  "galaxy: a failed galaxy step leaves the way back without a season file, a normal map turns the galaxy off": async () => {
    const chosen = await proposed();
    for (const [kind, make] of Object.entries(RIGS)) {
      const it = await make();
      const step = ({ phase, step: name }) => {
        if (phase !== "building" || name !== "galaxy") return;
        fs.appendFileSync(path.join(it.notes, documentsIn(it.notes)[0]), " ");
        // The copy of Node.js on Windows, unlike cp in a container, cuts the nanoseconds of the carried settings.
        for (const [rel, text] of Object.entries(it.r.world())) if (kind === "docker") write(it.data, rel, text);
      };
      const broken = await it.r.store.startNew({ ...WANTED, galaxy: chosen.galaxy }, step);
      assert.deepStrictEqual([broken.reason, broken.step, broken.worldIntact], ["GALAXY_DAMAGED", "galaxy", false], kind);
      assert.strictEqual(Object.keys(it.r.world()).some((rel) => rel.endsWith(SEASON)), false, kind);
      it.r.time += 60000;
      const back = await it.r.store.recover("back");
      assert.strictEqual(back.ok, true, `${kind}: ${back.detail}`);
      assert.deepStrictEqual(it.r.world(), it.old, kind);

      it.put(SETTINGS, JSON.stringify(NEW_SETTINGS));
      it.r.time += 60000;
      const normal = await it.r.store.startNew(WANTED);
      assert.strictEqual(normal.ok, true, `${kind}: ${normal.detail}`);
      const world = it.r.world();
      assert.deepStrictEqual([JSON.parse(world[`${it.prefix}${SETTINGS}`]), world[`${it.prefix}${SEASON}`]], [{
        ...NEW_SETTINGS, revision: 5, values: { ...NEW_SETTINGS.values, galaxyEnabled: false } }, undefined], kind);
    }
  },

  "galaxy: an EveJS without the mod, an unknown proposal and a changed document are refused before any change": async () => {
    const { galaxies, shown, galaxy } = await propose();
    for (const [kind, make] of Object.entries(RIGS)) {
      const it = await make();
      const refusal = async (reason, wanted) => {
        const planned = await it.r.store.planNew({ galaxy: wanted });
        assert.strictEqual(planned.ok ? planned.galaxyProblem.reason : planned.reason, reason, kind);
        const refused = await it.r.store.startNew({ ...WANTED, galaxy: wanted });
        assert.deepStrictEqual([refused.ok, refused.reason], [false, reason], `${kind}: ${refused.detail}`);
        assert.ok(refused.worldIntact !== false);
        assert.deepStrictEqual([it.r.world(), documentsIn(it.notes)], [it.old, []]);
        assert.deepStrictEqual((await it.r.store.list()).saves.map(({ name }) => name), ["one"]);
      };
      await refusal("GALAXY_DAMAGED", { ...galaxy, text: `${galaxy.text} ` });
      for (const rel of ["lib/season.js", "loader.js"]) {
        fs.rmSync(path.join(it.app, "mods", "createNewEden", rel));
        await refusal("GALAXY_UNSUPPORTED", galaxy);
        installMod(it.app);
      }
    }

    const without = createGalaxies({ root: tempRoot(), kept: KEPT });
    assert.deepStrictEqual([without.files, (await without.propose({ seed: "a", params: {} })).reason],
      [null, "GALAXY_UNAVAILABLE"]);
    const r = await windowRig();
    const create = { mode: "docker", market: "none", confirm: true };
    assert.strictEqual((await r.controller.handle("create", { ...create, galaxy: shown.id })).reason, "GALAXY_UNAVAILABLE");
    const controller = createController({ ...r.options, galaxies });
    controller.state();
    await settled();
    r.docker.calls.length = 0;
    for (const id of ["none", "__proto__", "../../galaxy"]) {
      assert.strictEqual((await controller.handle("create", { ...create, galaxy: id })).reason, "GALAXY_UNKNOWN");
      const plan = await controller.handle("plan", { mode: "docker", command: "new", galaxy: id });
      assert.deepStrictEqual([plan.ok, plan.galaxyProblem.reason], [true, "GALAXY_UNKNOWN"]);
    }
    for (const wrong of [{ seed: "", params: {} }, { seed: "a\n", params: {} }, { seed: "x".repeat(41), params: {} },
      { seed: "a", params: [] }, { seed: "a", params: { arms: "2" } }, { seed: "a", params: { arms: 2 }, x: 1 }, { seed: 1 }]) {
      assert.strictEqual((await controller.handle("galaxy", wrong)).reason, "BAD_REQUEST", JSON.stringify(wrong));
    }
    assert.strictEqual((await controller.handle("galaxy", { seed: "a", params: { arms: 99 } })).reason, "PARAM_RANGE");
    assert.strictEqual((await controller.handle("galaxy", { seed: "a", params: { unknown: 1 } })).reason, "PARAM_RANGE");
    assert.deepStrictEqual(r.docker.calls.filter((call) => Array.isArray(call)), []);
    for (const seed of ["beta", "gamma"]) await controller.handle("galaxy", { seed, params: {} });
    const listed = await controller.handle("galaxies", {});
    assert.deepStrictEqual(listed.proposals.map((each) => each.galaxy.seed), ["beta", "gamma"]);
    assert.strictEqual((await controller.handle("create", { ...create, galaxy: shown.id })).reason, "GALAXY_UNKNOWN");
  },

  "galaxy: the page of the wizard and its requests need the keys of this window": async () => {
    const { galaxies } = await proposed();
    const r = await windowRig();
    const server = await startServer({ controller: createController({ ...r.options, galaxies }), galaxyPage: galaxies.files });
    const plain = await startServer({ controller: r.controller });
    try {
      const headers = { "X-World-Saves-Token": server.url.split("#t=")[1], Origin: server.origin,
        "Content-Type": "application/json" };
      const get = async (target, options = {}) => send(server.origin, { target, ...options });
      const { galaxyPage } = JSON.parse((await get("/api/state", { headers })).text);
      for (const name of Object.keys(galaxies.files).concat("host.js")) {
        assert.strictEqual((await get(`${galaxyPage}${name}`)).status, 200, name);
        assert.strictEqual((await get(`${galaxyPage.replace(/.\/$/, "/")}${name}`)).status, 403, name);
      }
      for (const target of ["/galaxy", "/galaxy/", "/galaxy/wizard.js", "/galaxy//wizard.js", `${galaxyPage.slice(0, -1)}`]) {
        assert.strictEqual((await get(target)).status, 403, target);
      }
      assert.strictEqual((await get(`${galaxyPage}../app.js`)).status, 404);
      assert.strictEqual((await get(`${galaxyPage}constructor`)).status, 404);
      assert.strictEqual((await get(galaxyPage, { headers: { Host: "evil.example" } })).status, 403);
      const { "X-World-Saves-Token": token, ...without } = headers;
      const key = galaxyPage.split("/")[2];
      assert.notStrictEqual(key, token);
      for (const action of ["galaxy", "galaxies"]) {
        for (const wrong of [without, { ...without, "X-World-Saves-Token": key }]) {
          const refused = await get(`/api/${action}`, { method: "POST", headers: wrong, body: "{}" });
          assert.strictEqual(refused.status, 403, action);
        }
      }
      const state = JSON.parse((await send(plain.origin, { headers: {
        "X-World-Saves-Token": plain.url.split("#t=")[1] } })).text);
      assert.deepStrictEqual([state.ok, "galaxyPage" in state], [true, false]);
      assert.strictEqual((await send(plain.origin, { target: "/galaxy/" })).status, 403);
    } finally {
      await Promise.all([server.close(), plain.close()]);
    }
  },
};

module.exports = tests;
