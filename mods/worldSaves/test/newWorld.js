"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { openLock } = require("../lib/localWorld");
const agent = require("../lib/volumeAgent");
const {
  STAMP, CONFIG, NEW_GAME, write, contentOf, copyTree, tempRoot, rig, twoWorlds: dockerWorlds,
} = require("./rig");
const { MARKET, localRig, twoWorlds, snapshotsDuring } = require("./local");

const MARKET_ARGS = {
  jita: ["v1", "--preset", "jita_new_caldari"],
  tranquility: ["v2", "--order-filter", "market-scope-with-npc", "--market-solar-system-id", "30000142"],
  npc: ["v4"],
  none: null,
};
const SCRIPTS = {
  jita: ["market-seed", "BuildMarketSeed.bat jita"],
  tranquility: ["market-seederv2", "BuildMarketSeedV2.bat yes"],
  npc: ["market-seederv2", "BuildMarketSeedV2.bat iron-man yes"],
  none: null,
};
const AUTO_SAVE = `before-new-${STAMP}`;
const UNFINISHED = `unfinished-${STAMP}`;
const SETTINGS = "mods/outlands/settings.override.json";
const CREATED = "mods/livingNewEden/settings.override.json";
const failed = (stderr = "boom") => ({ status: 1, stdout: "", stderr });

async function dockerRig(options) {
  const r = await dockerWorlds(options);
  const world = r.dirOf("evejs-data");
  for (const rel of [SETTINGS, CREATED]) write(world, rel, "old settings");
  write(world, "mods/outlands/season.json", "old galaxy");
  r.two = r.world();
  r.note = path.join(r.root, "_backup", "world-saves", "operation-docker.json");
  return r;
}

const DIED = "the window died";
const PART_BYTES = 100000;
const NPC = { market: "npc", keepSettings: true };

/** A new world whose market was not built to its end. */
async function halfBuilt() {
  const r = await dockerRig();
  r.onBuild = (command) => {
    if (command !== "run") return null;
    write(r.dirOf("evejs-data"), "market/market.sqlite", "x".repeat(PART_BYTES));
    return failed();
  };
  const result = await r.store.startNew(NPC);
  assert.deepStrictEqual([result.reason, result.step], ["BUILD_FAILED", "market"], result.detail);
  Object.assign(r, { onBuild: null, time: r.time + 60000 });
  r.commands.length = 0;
  return r;
}

/** A window that dies just before its docker command number dieAt, or right after the last change of the world. */
function dyingWindow(r, dieAt) {
  const seen = { count: 0 };
  const exec = async (cmd, args, options) => {
    seen.count += 1;
    if (seen.count === dieAt) throw new Error(DIED);
    const result = await r.options.deps.exec(cmd, args, options);
    if (dieAt === 0 && ["replace", "undoNew"].some((operation) => args.includes(operation))) throw new Error(DIED);
    return result;
  };
  return { seen, store: r.open({ exec }) };
}

/** Whatever the dead window left, the next one goes back, and never builds in the old world. */
async function goBackAfter(r, when) {
  const store = r.open();
  const { phase } = (await store.status()).unfinished;
  if (phase === "BUILDING") assert.notDeepStrictEqual(r.world(), r.two, when);
  else {
    const before = r.world();
    assert.deepStrictEqual([(await store.recover("retry")).reason, r.world()], ["RECOVERY_UNAVAILABLE", before], when);
  }
  assert.deepStrictEqual(r.commands, [], when);
  r.time += 60000;
  const back = await store.recover("back");
  assert.strictEqual(back.ok, true, `${when}: ${back.detail}`);
  assert.deepStrictEqual([r.world(), fs.existsSync(r.note), (await store.status()).unfinished], [r.two, false, null], when);
}

async function dieAtEveryCommand(prepare) {
  for (let dieAt = 0; ; dieAt += 1) {
    const r = await halfBuilt();
    prepare(r);
    const { seen, store } = dyingWindow(r, dieAt);
    const done = await store.recover("back").catch((err) => {
      assert.strictEqual(err.message, DIED);
      return null;
    });
    if (done) {
      assert.deepStrictEqual([done.ok, r.world()], [true, r.two], done.detail);
      assert.ok(seen.count > 10, `${seen.count}`);
      return;
    }
    if (dieAt === 0) {
      assert.deepStrictEqual([r.world(), JSON.parse(fs.readFileSync(r.note, "utf8")).phase], [r.two, "RETURNING"]);
    }
    await goBackAfter(r, `command ${dieAt}`);
  }
}

const usedBy = (r) => agent.measure(path.join(r.root, "volumes")).diskBytes;

/** A disk that holds what it has now, and nothing more. */
function noRoom(r) {
  const limit = usedBy(r);
  r.host = () => ({ applies: true, known: true, free: limit - usedBy(r), imageBytes: 0 });
}

const quietIo = { copyTree, sync: () => {} };
const FOREIGN_MARKERS = {
  "without a marker": [],
  "with the marker of another new world": [".season-new-20261216000000"],
  "with a swap left open": [`.season-new-${STAMP}`, `.season-out-${STAMP}`],
};
const worldState = (world) => ({ files: contentOf(world), entries: fs.readdirSync(world).sort() });

/** A world whose database was not built to its end, with the given markers, and a save that has other settings. */
async function agentWorld(markers) {
  const root = tempRoot();
  const world = path.join(root, "world");
  const source = path.join(root, "source");
  const backup = path.join(root, "backup");
  write(world, "gameStore/data/tables.json", "tables");
  write(world, "market/market.sqlite", "market");
  for (const name of markers) fs.mkdirSync(path.join(world, name));
  write(source, "gameStore/gamestore.sqlite", "saved world");
  write(source, SETTINGS, "saved settings");
  fs.mkdirSync(backup);
  const saved = await agent.save({ world: source, archive: backup, appRoot: root, meta: {} }, quietIo);
  assert.strictEqual(saved.ok, true, saved.detail);
  return { world, backup, before: worldState(world) };
}

const toolsIn = (root) => ({
  USERPROFILE: path.join(root, "user"), ProgramFiles: path.join(root, "programs"), PATH: "",
});

/** The files that a build without Docker looks for. */
function equip(root) {
  write(root, "tools/DatabaseCreator/CreateDatabase.bat", "@echo off\r\nset \"CLIENT_BUILD=77\"\r\n");
  write(root, "_local/client-records/77/records.json", "{}");
  write(root, "tools/market-seed/BuildMarketSeed.bat", "");
  write(root, "tools/market-seederv2/BuildMarketSeedV2.bat", "");
  write(root, "externalservices/market-server/crates/market-common/Cargo.toml", "");
  write(root, "user/.cargo/bin/cargo.exe", "");
  write(root, "programs/Microsoft Visual Studio/2022/Community/VC/Auxiliary/Build/vcvars64.bat", "");
}

/** Stand-ins for the scripts. onScript may write something else and answer with another result. */
function scriptsOf(root, seen, onScript = () => null) {
  return async (shell, args, options) => {
    const line = args.at(-1).replace(/^"\.\\|"$/g, "");
    const step = line.startsWith("CreateDatabase") ? "database" : "market";
    seen.push([path.basename(options.cwd), line]);
    assert.deepStrictEqual([path.basename(shell).toLowerCase(), args.slice(0, 3)], ["cmd.exe", ["/d", "/s", "/c"]]);
    assert.ok(options.timeoutMs > 0 && options.verbatim && options.endWithTool && options.heldFile > 0);
    options.onLine(`${step} line`);
    const forced = onScript(step);
    if (forced) return forced;
    if (step === "database") {
      write(root, "_local/gameStore/gamestore.sqlite", "new game");
      write(root, `_local/${CREATED}`, "new settings");
    } else write(root, MARKET, "new market");
    return { status: 0, stdout: "", stderr: "" };
  };
}

async function newLocalRig({ onScript, ...options } = {}) {
  const seen = [];
  const r = await twoWorlds({
    env: toolsIn, execBuild: (...args) => scriptsOf(r.root, seen, onScript)(...args), ...options,
  });
  equip(r.root);
  r.put(`_local/${SETTINGS}`, "old settings");
  r.put(`_local/${CREATED}`, "old settings");
  r.put("_local/mods/outlands/season.json", "old galaxy");
  r.two = r.world();
  r.seen = seen;
  return r;
}

const withoutSharedMemory = (world) => Object.fromEntries(
  Object.entries(world).filter(([rel]) => !rel.endsWith("-shm")));

function newLocalWorld(market) {
  return {
    "_local/gameStore/gamestore.sqlite": "new game", [`_local/${CREATED}`]: "new settings",
    [`_local/${SETTINGS}`]: "old settings", ...(market === "none" ? {} : { [MARKET]: "new market" }),
  };
}

const tests = {
  "new world in Docker: exact commands for every market, the old world in a save, only settings carried": async () => {
    for (const [market, marketArgs] of Object.entries(MARKET_ARGS)) {
      const r = await dockerRig();
      r.onBuild = (command, onLine) => {
        assert.strictEqual(JSON.parse(fs.readFileSync(r.note, "utf8")).phase, "BUILDING");
        if (command !== "up") return;
        onLine("init-1  | creating the database");
        write(r.dirOf("evejs-data"), CREATED, "new settings");
      };
      const seen = [];
      const done = await r.store.startNew({ market, keepSettings: true }, (p) => seen.push(p));
      assert.deepStrictEqual([done.ok, done.save, done.warnings.map(({ code }) => code)],
        [true, AUTO_SAVE, marketArgs ? [] : ["MARKET_MISSING"]], done.detail);
      const compose = ["compose", "-f", path.join(r.root, "compose.yaml")];
      assert.deepStrictEqual(r.commands, [
        [...compose, "up", "--no-build", "--exit-code-from", "init", "init"],
        ...(marketArgs ? [[...compose, "run", "--rm", "--no-deps", "market-tools", "rebuild", ...marketArgs]] : []),
      ]);
      assert.deepStrictEqual(r.world(), {
        ...NEW_GAME, [CREATED]: "new settings", [SETTINGS]: "old settings",
        ...(marketArgs ? { "market/market.sqlite": `market ${marketArgs.join(" ")}` } : {}),
      });
      assert.deepStrictEqual(r.archived(AUTO_SAVE), r.two);
      const steps = seen.filter((p) => p.phase === "building");
      assert.ok(steps.some((p) => p.line === "creating the database" && p.step === "database" && p.stepNumber === 1));
      assert.deepStrictEqual([...new Set(steps.map((p) => `${p.step} ${p.stepNumber}/${p.stepCount}`))],
        marketArgs ? ["database 1/3", "market 2/3", "settings 3/3"] : ["database 1/2", "settings 2/2"]);
      assert.ok(!fs.existsSync(r.note));
      assert.strictEqual((await r.store.status()).unfinished, null);
      assert.ok(!fs.readdirSync(r.dirOf("evejs-data")).some((name) => name.startsWith(".")));
      r.commands.length = 0;
      assert.strictEqual((await r.store.startServer()).reason, marketArgs ? undefined : "MARKET_MISSING");
    }
    const without = await dockerRig();
    assert.strictEqual((await without.store.startNew({ market: "none", keepSettings: false })).ok, true);
    assert.deepStrictEqual(without.world(), NEW_GAME);
  },

  "new world in Docker: a failure of any step blocks the server and can be repeated or undone": async () => {
    const steps = {
      database: { reason: "BUILD_FAILED", builds: ["up", "up", "run"], onBuild: (command) => command === "up" && failed() },
      "database begun": {
        step: "database", reason: "BUILD_FAILED", builds: ["up", "up", "run"],
        onBuild: (command, _onLine, world) => {
          if (command !== "up") return null;
          write(world, "sde/types.json", "static data");
          write(world, "gameStore/data/tables.json", "half");
          return { status: 137, stdout: "", stderr: "killed" };
        },
      },
      "database without a file": {
        step: "database", reason: "DATABASE_MISSING", builds: ["up", "up", "run"],
        onBuild: (command) => command === "up" && { status: 0, stdout: "", stderr: "" },
      },
      market: { reason: "BUILD_FAILED", builds: ["up", "run", "run"], onBuild: (command) => command === "run" && failed() },
      settings: {
        reason: "AGENT_ERROR", builds: ["up", "run"],
        onRun: (operation) => (operation === "carrySettings"
          ? { status: 1, stdout: '{"ok":false,"reason":"AGENT_ERROR"}', stderr: "" } : null),
      },
    };
    for (const [name, { step = name, reason, builds, onBuild = null, onRun = null }] of Object.entries(steps)) {
      for (const direction of ["back", "retry"]) {
        const r = await dockerRig();
        Object.assign(r, { onBuild, onRun });
        const result = await r.store.startNew({ market: "npc", keepSettings: true });
        assert.deepStrictEqual([result.reason, result.step, result.worldIntact, result.save],
          [reason, step, false, AUTO_SAVE], name);
        const { unfinished } = await r.store.status();
        assert.deepStrictEqual([unfinished.type, unfinished.phase, unfinished.step, unfinished.save],
          ["new", "BUILDING", step, AUTO_SAVE]);
        r.time += 60000;
        const before = r.commands.length;
        for (const refused of [await r.store.startServer(), await r.store.save({ name: "two" }), await r.store.planNew(),
          await r.store.startNew({ market: "npc", keepSettings: true })]) {
          assert.strictEqual(refused.reason, "UNFINISHED_OPERATION");
        }
        assert.strictEqual((await r.store.remove({ name: AUTO_SAVE })).reason, "SAVE_NEEDED");
        assert.strictEqual((await r.store.remove({ name: "one" })).ok, true);
        r.users = "a-database-tool";
        assert.strictEqual((await r.store.recover(direction)).reason, "WORLD_IN_USE");
        r.users = "";
        assert.strictEqual(r.commands.length, before);
        Object.assign(r, { onBuild: null, onRun: null, time: r.time + 60000 });
        const done = await r.store.recover(direction);
        assert.strictEqual(done.ok, true, `${name} ${direction}: ${done.detail}`);
        assert.ok(!fs.existsSync(r.note));
        assert.strictEqual((await r.store.status()).unfinished, null);
        if (direction === "back") {
          assert.deepStrictEqual(r.world(), r.two);
          const half = (await r.store.list()).saves.find((save) => save.name === done.save);
          assert.deepStrictEqual([half.usable, half.interrupted], [true, true]);
        } else {
          assert.deepStrictEqual(r.commands.map((args) => args[3]), builds, name);
          assert.strictEqual(r.world()["market/market.sqlite"], "market v4");
          assert.strictEqual(r.world()[SETTINGS], "old settings");
          assert.strictEqual(r.world()["gameStore/data/tables.json"], "tables");
          if (name === "database begun") assert.strictEqual(r.world()["sde/types.json"], "static data");
        }
      }
    }
  },

  "new world in Docker: a window that dies while going back never builds in the old world": () => dieAtEveryCommand(() => {}),

  "new world in Docker: the same when the half-made world must make room first": () => dieAtEveryCommand(noRoom),

  "new world in Docker: a failure at any change while it makes room can be repeated": async () => {
    let failures = 0;
    for (let failAt = 1; ; failAt += 1) {
      const r = await halfBuilt();
      noRoom(r);
      let count = 0;
      const failing = (work) => (...args) => {
        count += 1;
        if (count === failAt) throw new Error("no space left on device");
        return work(...args);
      };
      r.io = {
        copyTree: failing(copyTree), rename: failing(fs.renameSync),
        remove: failing((target) => fs.rmSync(target, { recursive: true, force: true })),
      };
      const done = await r.store.recover("back");
      r.io = {};
      if (done.ok) {
        assert.deepStrictEqual(done.warnings.map(({ code }) => code), ["NEW_WORLD_DELETED"]);
        break;
      }
      failures += 1;
      assert.deepStrictEqual([done.reason, done.worldIntact, done.save], ["COPY_FAILED", false, AUTO_SAVE]);
      await goBackAfter(r, `change ${failAt}`);
    }
    assert.ok(failures >= 8, `${failures}`);
  },

  "new world in Docker: the room that the plan asks for is enough to go back": async () => {
    const r = await halfBuilt();
    const used = () => usedBy(r);
    const half = agent.measure(r.dirOf("evejs-data")).diskBytes;
    assert.strictEqual((await r.store.recover("back")).ok, true);
    for (const name of r.volumes()) if (/^evejs-season-before/.test(name)) fs.rmSync(r.dirOf(name), { recursive: true });
    r.time += 60000;
    const store = r.open({ config: { ...CONFIG, newWorldBytes: { ...CONFIG.newWorldBytes, npc: half } } });
    let limit = Infinity;
    r.host = () => ({ applies: true, known: true, free: limit - used(), imageBytes: 0 });
    limit = used() + (await store.planNew()).needs.npc;
    r.io = { copyTree: (from, to) => {
      copyTree(from, to);
      assert.ok(used() <= limit, `${used()} of ${limit}`);
    } };
    r.onBuild = (command) => {
      if (command !== "run") return null;
      write(r.dirOf("evejs-data"), "market/market.sqlite", "x".repeat(PART_BYTES));
      return failed();
    };
    assert.strictEqual((await store.startNew(NPC)).reason, "BUILD_FAILED");
    r.time += 60000;
    const back = await store.recover("back");
    assert.deepStrictEqual([back.ok, r.world()], [true, r.two], back.detail);
  },

  "new world in Docker: another EveJS folder sees it, and a replaced one is never built further": async () => {
    const r = await halfBuilt();
    const other = r.open({ root: tempRoot() });
    const { unfinished } = await other.status();
    assert.deepStrictEqual([unfinished.type, unfinished.phase, unfinished.save], ["new", "ELSEWHERE", AUTO_SAVE]);
    assert.strictEqual((await other.startServer()).reason, "UNFINISHED_OPERATION");
    assert.strictEqual((await other.recover("retry")).reason, "RECOVERY_UNAVAILABLE");
    assert.strictEqual((await other.recover("back")).ok, true);
    assert.deepStrictEqual([r.world(), (await other.status()).unfinished], [r.two, null]);
    write(r.dirOf("evejs-data"), "mods/outlands/season.json", "played since");
    const played = r.world();
    await goBackAfter(r, "replaced elsewhere");
    assert.ok((await r.store.list()).saves.some(({ name, kind }) => kind === "before-restore"
      && r.archived(name)["mods/outlands/season.json"] === played["mods/outlands/season.json"]));

    const changed = await dockerRig();
    changed.onBuild = (command, _onLine, world) => {
      if (command === "up") fs.rmdirSync(path.join(world, `.season-new-${STAMP}`));
    };
    const stopped = await changed.store.startNew(NPC);
    assert.deepStrictEqual([stopped.reason, stopped.step, changed.commands.length], ["WORLD_CHANGED", "market", 1]);
  },

  "new world in Docker: the end of the build can be repeated, and a failed emptying leaves no note": async () => {
    const r = await dockerRig();
    r.onRun = (operation) => (operation === "finishNew" ? { status: 137, stdout: "", stderr: "killed" } : null);
    assert.strictEqual((await r.store.startNew(NPC)).worldIntact, false);
    const built = r.commands.length;
    r.onRun = null;
    assert.strictEqual((await r.open().recover("retry")).ok, true);
    assert.deepStrictEqual([r.commands.length, fs.existsSync(r.note), (await r.store.status()).unfinished],
      [built, false, null]);

    const whole = await dockerRig();
    whole.io = { rename: () => { throw new Error("rename failed"); } };
    const refused = await whole.store.startNew(NPC);
    assert.deepStrictEqual([refused.reason, refused.worldIntact, whole.world()], ["SWAP_FAILED", true, whole.two]);
    assert.deepStrictEqual([fs.existsSync(whole.note), (await whole.store.status()).unfinished], [false, null]);
    whole.time += 60000;
    whole.io = { rename: (from, to) => {
      if (path.basename(to).startsWith(".season-old-")) throw new Error("the last rename failed");
      fs.renameSync(from, to);
    } };
    assert.strictEqual((await whole.store.startNew(NPC)).worldIntact, true);
    assert.deepStrictEqual([whole.world(), (await whole.store.status()).unfinished], [whole.two, null]);

    const kept = await halfBuilt();
    kept.io = { rename: () => { throw new Error("rename failed"); } };
    assert.strictEqual((await kept.store.recover("back")).worldIntact, true);
    kept.io = {};
    assert.strictEqual((await kept.store.status()).unfinished.phase, "BUILDING");
    assert.strictEqual((await kept.store.recover("retry")).ok, true);
  },

  "new world in Docker: a settings file that is a link is not carried": async () => {
    const r = await halfBuilt();
    const backup = r.dirOf(`evejs-season-${AUTO_SAVE}`);
    const linked = path.join(backup, "world", ...SETTINGS.split("/"));
    const real = fs.lstatSync;
    // A test may not be allowed to make links on Windows.
    fs.lstatSync = (file, options) => (file === linked
      ? { isFile: () => false, isDirectory: () => false, isSymbolicLink: () => true } : real(file, options));
    let carried;
    try {
      carried = agent.carrySettings({ world: r.dirOf("evejs-data"), backup, stamp: STAMP });
    } finally {
      fs.lstatSync = real;
    }
    assert.deepStrictEqual(carried, { ok: true, copied: ["livingNewEden"], failed: [] });
  },

  "new world in Docker: what is refused before the world changes, and a lost emptying": async () => {
    const r = await dockerRig();
    const plan = await r.store.planNew();
    assert.deepStrictEqual([plan.ok, plan.markets, plan.missing], [true, Object.keys(MARKET_ARGS), []]);
    assert.strictEqual(plan.needs.jita - plan.needs.none, 300);
    const controller = new AbortController();
    const stopped = await r.store.startNew({ market: "none", keepSettings: true }, (p) => {
      if (p.phase === "planned") controller.abort();
    }, controller.signal);
    assert.deepStrictEqual([stopped.reason, stopped.worldIntact], ["CANCELLED", true]);
    r.states = "server running";
    assert.strictEqual((await r.store.startNew({ market: "none", keepSettings: true })).reason, "SERVER_RUNNING");
    r.states = "init exited\nserver exited\nmarket exited";
    assert.deepStrictEqual([r.world(), r.commands, fs.existsSync(r.note)], [r.two, [], false]);

    r.onRun = (operation) => (operation === "replace" ? { status: 137, stdout: "", stderr: "killed" } : null);
    const lost = await r.store.startNew({ market: "none", keepSettings: true });
    assert.deepStrictEqual([lost.worldIntact, r.commands], [false, []]);
    r.onRun = null;
    assert.strictEqual((await r.store.status()).unfinished.phase, "EMPTYING");
    assert.strictEqual((await r.store.recover("retry")).reason, "RECOVERY_UNAVAILABLE");
    r.time += 60000;
    assert.strictEqual((await r.store.recover("back")).ok, true);
    assert.deepStrictEqual([r.world(), (await r.store.status()).unfinished], [r.two, null]);

    write(r.root, "_backup/world-saves/operation-docker.json", "{broken");
    assert.ok((await r.store.status()).unfinished.problem.includes("before-new-"));
    assert.strictEqual((await r.store.startServer()).reason, "UNFINISHED_OPERATION");
    assert.strictEqual((await r.store.recover("back")).reason, "OPERATION_UNREADABLE");
    r.time += 60000;
    assert.strictEqual((await r.store.restore({ name: "one" })).ok, true);
    assert.deepStrictEqual([r.world(), fs.existsSync(r.note)], [r.one, false]);
    const small = rig({ host: { applies: true, known: true, free: 100, imageBytes: 0 } });
    assert.strictEqual((await small.store.startNew({ market: "jita", keepSettings: true })).reason, "NO_SPACE");
  },

  "Docker that does not answer ends every question, and a measurement of another window is waited out": async () => {
    for (const command of ["volume", "compose", "ps"]) {
      const r = await dockerWorlds();
      r.silent = (args) => args[0] === command;
      const results = [await r.store.save({ name: "two" }), await r.store.restore({ name: "one" }),
        await r.store.startNew({ market: "none", keepSettings: true })];
      assert.deepStrictEqual(results.map((result) => result.reason), Array(3).fill("DOCKER_UNAVAILABLE"), command);
      const status = await r.store.status({ quick: true });
      assert.strictEqual(command === "volume" ? status.reason : status.runningReason, "DOCKER_UNAVAILABLE");
      assert.deepStrictEqual(r.world(), r.two);
    }
    const r = await dockerWorlds();
    r.users = "evejs-world-saves-agent";
    const during = await r.store.status();
    assert.deepStrictEqual([during.ok, during.runningReason, during.bytes], [true, "OPERATION_RUNNING", null]);
    assert.ok(!r.calls.some((call) => call.startsWith("run ")), "a measurement would take the name of the container");
    r.users = "";
    const other = { id: "other", state: "running", owner: "another window" };
    r.onWait = () => { if (r.waits >= 2) r.container = null; };
    r.container = other;
    const done = await r.store.restore({ name: "one" });
    assert.deepStrictEqual([done.ok, r.waits, r.world()], [true, 2, r.one], done.detail);
    r.onWait = null;
    r.container = other;
    r.time += 60000;
    assert.strictEqual((await r.store.save({ name: "two" })).reason, "OPERATION_RUNNING");
  },

  "new world in Docker: the agent changes no world that is not the unfinished new one": async () => {
    for (const [label, markers] of Object.entries(FOREIGN_MARKERS)) {
      for (const operation of ["resetDatabase", "undoNew", "carrySettings"]) {
        const { world, backup, before } = await agentWorld(markers);
        const done = await agent[operation]({ world, backup, archive: backup, stamp: STAMP }, quietIo);
        assert.deepStrictEqual([done.reason, done.worldIntact], ["WORLD_CHANGED", true], `${operation} ${label}`);
        assert.deepStrictEqual(worldState(world), before, `${operation} ${label}`);
      }
    }
    const own = await agentWorld([`.season-new-${STAMP}`]);
    assert.deepStrictEqual(agent.resetDatabase({ world: own.world, stamp: STAMP }), { ok: true, removed: true });
  },

  "new world in Docker: undoing a new world with a damaged save deletes nothing": async () => {
    const { world, backup, before } = await agentWorld([`.season-new-${STAMP}`]);
    write(path.join(backup, "world"), "gameStore/gamestore.sqlite", "changed after the save");
    const done = await agent.undoNew({ world, archive: backup, stamp: STAMP }, quietIo);
    assert.deepStrictEqual([done.reason, done.worldIntact], ["ARCHIVE_DAMAGED", true]);
    assert.deepStrictEqual(worldState(world), before);
  },

  "new world in Docker: a note that cannot say the world is going back stops the way back": async () => {
    for (const prepare of [() => {}, noRoom]) {
      const r = await halfBuilt();
      prepare(r);
      const before = r.world();
      r.calls.length = 0;
      const real = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (to === r.note) throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
        return real(from, to);
      };
      let done;
      try {
        done = await r.store.recover("back");
      } finally {
        fs.renameSync = real;
      }
      assert.deepStrictEqual([done.reason, done.worldIntact], ["JOURNAL_NOT_SAVED", true], prepare.name);
      assert.deepStrictEqual(r.world(), before, prepare.name);
      assert.ok(!r.calls.some((call) => call === "run replace" || call === "run undoNew"), `${r.calls}`);
      assert.strictEqual(JSON.parse(fs.readFileSync(r.note, "utf8")).phase, "BUILDING");
    }
  },

  "new local world: exact scripts for every market, the old world in a save, only settings carried": async () => {
    for (const [market, script] of Object.entries(SCRIPTS)) {
      const r = await newLocalRig();
      const seen = [];
      const done = await r.store.startNew({ market, keepSettings: true }, (p) => seen.push(p));
      assert.deepStrictEqual([done.ok, done.save, done.warnings], [true, AUTO_SAVE, []], done.detail);
      assert.deepStrictEqual(r.seen, [["DatabaseCreator", "CreateDatabase.bat"], ...(script ? [script] : [])]);
      assert.deepStrictEqual(r.world(), newLocalWorld(market));
      assert.deepStrictEqual(r.saved(AUTO_SAVE), r.two);
      assert.ok(seen.some((p) => p.phase === "building" && p.step === "database" && p.line === "database line"));
      const { unfinished, running } = await r.store.status();
      assert.deepStrictEqual([unfinished, running], [null, "no"]);
      assert.ok((await r.store.list()).saves.find((save) => save.name === AUTO_SAVE).usable);
      r.time += 60000;
      assert.strictEqual((await r.store.restore({ name: AUTO_SAVE })).ok, true);
      assert.deepStrictEqual(r.world(), withoutSharedMemory(r.two));
    }
    const without = await newLocalRig();
    assert.strictEqual((await without.store.startNew({ market: "none", keepSettings: false })).ok, true);
    assert.deepStrictEqual(without.world(), {
      "_local/gameStore/gamestore.sqlite": "new game", [`_local/${CREATED}`]: "new settings",
    });
  },

  "new local world: a failure of any step can be repeated or undone, and its files are kept": async () => {
    const partial = { database: "_local/gameStore/gamestore.sqlite", market: MARKET };
    for (const step of ["database", "market"]) {
      for (const [reason, answer] of [["BUILD_FAILED", failed()], ["DATABASE_MISSING", { status: 0, stdout: "", stderr: "" }],
        ["BUILD_TIMED_OUT", { ...failed(), status: null, timedOut: true }]]) {
        for (const direction of reason === "BUILD_FAILED" ? ["back", "retry"] : ["retry"]) {
          let broken = true;
          const r = await newLocalRig({ onScript: (current) => {
            if (!broken || current !== step) return null;
            write(r.root, partial[step], reason === "DATABASE_MISSING" ? "" : "half");
            return answer;
          } });
          const result = await r.store.startNew({ market: "npc", keepSettings: true });
          assert.deepStrictEqual([result.reason, result.step, result.worldIntact], [reason, step, false]);
          for (const refused of [await r.store.save({ name: "two" }), await r.store.planNew(),
            await r.store.remove({ name: "one" }), await r.store.restore({ name: "one" })]) {
            assert.strictEqual(refused.reason, "UNFINISHED_OPERATION");
          }
          const { unfinished } = await r.store.status();
          assert.deepStrictEqual([unfinished.type, unfinished.phase, unfinished.step], ["new", "BUILDING", step]);
          broken = false;
          r.seen.length = 0;
          const done = await r.store.recover(direction);
          assert.strictEqual(done.ok, true, `${step} ${reason} ${direction}: ${done.detail}`);
          assert.deepStrictEqual(r.world(), direction === "back" ? r.two : newLocalWorld("npc"));
          const kept = Object.values(contentOf(path.join(r.saves, UNFINISHED)));
          assert.ok(kept.includes(reason === "DATABASE_MISSING" ? "" : "half"), `${step} ${reason} ${direction}`);
          assert.strictEqual(r.seen.length, direction === "back" ? 0 : step === "database" ? 2 : 1);
          const shown = (await r.store.list()).saves.find((save) => save.name === UNFINISHED);
          assert.deepStrictEqual([shown.kind, shown.usable], ["unfinished", false]);
          assert.strictEqual((await r.store.status()).unfinished, null);
        }
      }
    }
  },

  "new local world: a process that dies at any change can go back or finish": async () => {
    const start = await newLocalRig();
    const seen = [];
    const copies = await snapshotsDuring(start.root, (r) => {
      const { store } = localRig(start.root, {
        env: toolsIn, io: r.io, execBuild: scriptsOf(start.root, seen),
      });
      return store.startNew({ market: "npc", keepSettings: true });
    });
    let open = 0;
    for (const [i, root] of copies.entries()) {
      if (!fs.existsSync(path.join(root, "_backup", "world-saves", "operation.json"))) continue;
      open += 1;
      const again = tempRoot();
      fs.cpSync(root, again, { recursive: true, preserveTimestamps: true });
      const note = path.join(again, "_backup", "world-saves", "operation.json");
      const quoted = (text) => JSON.stringify(text).slice(1, -1);
      fs.writeFileSync(note, fs.readFileSync(note, "utf8").replaceAll(quoted(root), quoted(again)));
      const undone = await localRig(root).store.recover("back");
      assert.strictEqual(undone.ok, true, `change ${i}: ${undone.detail}`);
      assert.deepStrictEqual(localRig(root).world(), start.two, `change ${i}`);
      const finished = await localRig(again, { execBuild: scriptsOf(again, []) }).store.recover("retry");
      assert.strictEqual(finished.ok, true, `change ${i}: ${finished.detail}`);
      assert.deepStrictEqual(localRig(again).world(), newLocalWorld("npc"), `change ${i}`);
      assert.deepStrictEqual(localRig(again).saved(AUTO_SAVE), start.two, `change ${i}`);
    }
    assert.ok(open > 10, `${open}`);
  },

  "new local world: missing tools, files and places are found before anything changes": async () => {
    const none = { market: "none", keepSettings: true };
    const jita = { market: "jita", keepSettings: true };
    const full = await newLocalRig();
    const plan = await full.store.planNew();
    assert.deepStrictEqual([plan.ok, plan.markets, plan.missing], [true, Object.keys(SCRIPTS), []]);
    const cases = [
      ["MARKET_UNAVAILABLE", ["rust"], jita, (root) => fs.rmSync(path.join(root, "user"), { recursive: true })],
      ["MARKET_UNAVAILABLE", ["compiler"], jita, (root) => fs.rmSync(path.join(root, "programs"), { recursive: true })],
      ["MARKET_UNAVAILABLE", ["sources"], jita,
        (root) => fs.rmSync(path.join(root, "externalservices", "market-server", "crates"), { recursive: true })],
      ["MARKET_UNAVAILABLE", ["place"], jita, (root) => write(root,
        "externalservices/market-server/config/market-server.local.toml", "[storage]\ndatabase_path = 'other/m.sqlite'\n")],
      ["CLIENT_DATA_MISSING", null, none,
        (root) => fs.rmSync(path.join(root, "_local", "client-records"), { recursive: true })],
      ["EVEJS_FILE_MISSING", null, none,
        (root) => fs.rmSync(path.join(root, "tools", "DatabaseCreator"), { recursive: true })],
    ];
    for (const [reason, missing, request, damage] of cases) {
      const r = await newLocalRig();
      damage(r.root);
      const before = r.world();
      const refused = await r.store.startNew(request);
      assert.deepStrictEqual([refused.reason, r.worldRenames(), r.world(), r.seen], [reason, [], before, []]);
      const found = await r.store.planNew();
      if (missing) assert.deepStrictEqual([found.ok, found.markets, found.missing], [true, ["none"], missing]);
      else assert.strictEqual(found.reason, reason);
    }
    const client = await newLocalRig();
    fs.rmSync(path.join(client.root, "_local", "client-records"), { recursive: true });
    write(client.root, "tools/ClientSETUP/scripts/EvEJSConfig.bat", 'set "EVEJS_CLIENT_PATH=%EVEJS_REPO_ROOT%\\client"\r\n');
    fs.mkdirSync(path.join(client.root, "client"));
    assert.strictEqual((await client.store.planNew()).ok, true);
    const small = await newLocalRig({ io: { freeBytes: () => 350 } });
    assert.strictEqual((await small.store.startNew(jita)).reason, "NO_SPACE");
    assert.strictEqual((await small.store.planNew()).ok, true);
    const elsewhere = await newLocalRig({ env: (root) => ({ ...toolsIn(root), EVEJS_DATA_ROOT: path.join(root, "data") }) });
    fs.renameSync(path.join(elsewhere.root, "_local"), path.join(elsewhere.root, "data"));
    assert.strictEqual((await elsewhere.store.startNew(none)).reason, "NEW_WORLD_ELSEWHERE");
  },
};

if (process.platform === "win32") {
  tests["new world in Docker: between two steps another window can change nothing"] = async () => {
    const r = await dockerRig();
    const refused = [];
    r.onBuild = async (command) => {
      if (command !== "run") return;
      const other = r.open();
      refused.push(await other.recover("back"), await other.recover("retry"), await other.restore({ name: "one" }),
        await other.remove({ name: "one" }), await other.startServer());
    };
    assert.strictEqual((await r.store.startNew(NPC)).ok, true);
    assert.deepStrictEqual(refused.map(({ reason }) => reason), Array(5).fill("OPERATION_RUNNING"));
    assert.strictEqual((await r.open().startServer()).ok, true);
  };

  /** An EveJS folder whose scripts are run by the real cmd.exe. */
  const realRig = async (options = {}) => {
    const root = path.join(tempRoot(), "x & (y) 100% !z");
    fs.mkdirSync(root);
    equip(root);
    write(root, "server/index.js", "");
    write(root, "_local/gameStore/gamestore.sqlite", "old game");
    write(root, MARKET, "old market");
    write(root, "make.js", "const fs = require('fs'); const path = require('path'); const [, , to, ...args] = process.argv;"
      + "const file = path.join(__dirname, to); fs.mkdirSync(path.dirname(file), { recursive: true });"
      + "fs.writeFileSync(file, args.join(' ')); console.log('made ' + args.join(' '));");
    const system = { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec };
    return { root, r: localRig(root, { env: { ...toolsIn(root), ...system }, ...options }) };
  };
  const script = (root, rel, ...lines) => write(root, rel, ["@echo off", ...lines, ""].join("\r\n"));
  const CLIENT = 'set "CLIENT_BUILD=77"';

  tests["new local world: real scripts run in a folder with special characters, and their pause does not wait"] = async () => {
    const { root, r } = await realRig();
    script(root, "tools/DatabaseCreator/CreateDatabase.bat", CLIENT,
      'node "%~dp0..\\..\\make.js" _local\\gameStore\\gamestore.sqlite game', "exit /b %errorlevel%");
    const market = "tools/market-seederv2/BuildMarketSeedV2.bat";
    script(root, market, "echo no compiler 1>&2", "pause", "exit /b 7");
    const lines = [];
    const broken = await r.store.startNew({ market: "npc", keepSettings: true }, (p) => lines.push(p.line));
    assert.deepStrictEqual([broken.reason, broken.step], ["BUILD_FAILED", "market"], broken.detail);
    assert.ok(/^exit 7\n/.test(broken.detail) && broken.detail.includes("no compiler"), broken.detail);
    assert.ok(lines.includes("made game"), `${lines}`);
    script(root, market, "set \"FIRST=%1\"", "shift",
      `node "%~dp0..\\..\\make.js" ${MARKET} %FIRST% %1`, "exit /b %errorlevel%");
    assert.strictEqual((await r.store.recover("retry")).ok, true);
    assert.deepStrictEqual([r.world()["_local/gameStore/gamestore.sqlite"], r.world()[MARKET]], ["game", "iron-man yes"]);
  };

  tests["new local world: a script that takes too long is ended with everything that it started"] = async () => {
    const { root, r } = await realRig({ config: { buildTimeoutMs: { database: 1500, market: 1500 } } });
    script(root, "tools/DatabaseCreator/CreateDatabase.bat", CLIENT, "node -e \"setTimeout(() => {}, 60000)\"");
    const slow = await r.store.startNew({ market: "none", keepSettings: true });
    assert.deepStrictEqual([slow.reason, slow.step], ["BUILD_TIMED_OUT", "database"], slow.detail);
    const held = openLock(path.join(r.saves, "build.lock"));
    assert.ok(held !== null, "a program of the build still runs");
    const refused = await r.store.recover("back");
    fs.closeSync(held);
    assert.strictEqual(refused.reason, "BUILD_RUNNING");
    assert.strictEqual((await r.store.recover("back")).ok, true);
    assert.deepStrictEqual(r.world(), { "_local/gameStore/gamestore.sqlite": "old game", [MARKET]: "old market" });
  };
}

module.exports = { tests, dockerRig, newLocalRig, scriptsOf };
