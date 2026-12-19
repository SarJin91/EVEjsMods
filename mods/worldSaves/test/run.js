"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const worldSaves = require("../worldSaves");
const { parseArgs, spaceProblem } = require("../lib/rules");
const { dockerDesktopDisk, AGENT_CONTAINER } = require("../lib/dockerStore");
const { run: execProgram, lastResult } = require("../lib/exec");
const agent = require("../lib/volumeAgent");
const { STAMP, write, contentOf, copyTree, tempRoot, rig,twoWorlds, runTests } = require("./rig");

const GIB = 1024 ** 3;
const SWAPS = [["restore", "one", "--yes"], ["new", "--yes"]];
const quiet = { copyTree, sync: () => {} };
const entries = (r) => fs.readdirSync(r.dirOf("evejs-data")).sort();

/** Moves part of the world aside, as a swap killed in the middle does. */
function interruptSwap(r, stamp) {
  const world = r.dirOf("evejs-data");
  const out = path.join(world, `.season-out-${stamp}`);
  fs.mkdirSync(out);
  fs.renameSync(path.join(world, "gameStore"), path.join(out, "gameStore"));
}

const tests = {
  "save copies the world, then writes the metadata; the world stays": async () => {
    const r = rig();
    const world = r.world();
    assert.strictEqual((await r.cli("save", "one")).exitCode, 0);
    assert.deepStrictEqual(r.calls,
      ["volume ls", "compose ps", "ps", "run inspect", "volume create", "run save"]);
    assert.deepStrictEqual(r.archived("one"), world);
    assert.deepStrictEqual(r.world(), world);
    const meta = JSON.parse(fs.readFileSync(path.join(r.dirOf("evejs-season-one"), "season.json"), "utf8"));
    assert.strictEqual(meta.createdAt, "2026-12-17T10:20:30.000Z");
    assert.deepStrictEqual(meta.image, { commit: "c1", evejs: "1.0", mods: { outlands: "0.8.6" } });
    assert.strictEqual(meta.content.files, 3);
  },

  "save refuses an existing archive and leaves it alone": async () => {
    const r = await twoWorlds();
    assert.strictEqual((await r.cli("save", "one")).exitCode, 2);
    assert.deepStrictEqual(r.archived("one"), r.one);
    assert.deepStrictEqual(r.calls, ["volume ls"]);
  },

  "every data command refuses a running server, another user of the volume and an unknown state": async () => {
    const blocked = [{ states: "server running\nmarket exited" }, { states: "server exited\nmarket running" },
      { states: "server restarting" }, { states: "server paused" }, { users: "evejs-maintenance-run-1" },
      { users: AGENT_CONTAINER }, { states: null }, { users: null }];
    const r = await twoWorlds();
    const free = { states: r.states, users: r.users };
    for (const change of blocked) {
      for (const argv of [["save", "two"], ...SWAPS]) {
        Object.assign(r, free, change);
        assert.strictEqual((await r.cli(...argv)).exitCode, 2, JSON.stringify(change));
        assert.ok(!r.calls.some((c) => c.startsWith("run") || c === "volume create"));
        assert.deepStrictEqual(r.world(), r.two);
      }
    }
  },

  "restore saves the current world first, then swaps; the archive stays": async () => {
    const r = await twoWorlds();
    assert.strictEqual((await r.cli("restore", "one", "--yes")).exitCode, 0);
    assert.deepStrictEqual(r.calls, ["volume ls", "compose ps", "ps", "run inspect", "volume create", "run save",
      "compose ps", "ps", "run replace"]);
    assert.deepStrictEqual(r.world(), r.one);
    assert.deepStrictEqual(entries(r), ["gameStore", "market", "mods"]);
    assert.deepStrictEqual(r.archived("one"), r.one);
    assert.deepStrictEqual(r.archived(`before-restore-${STAMP}`), r.two);
    r.time += 60000;
    assert.strictEqual((await r.cli("restore", `before-restore-${STAMP}`, "--yes")).exitCode, 0);
    assert.deepStrictEqual(r.world(), r.two);
  },

  "new saves the current world, then leaves an empty volume": async () => {
    const r = rig();
    const world = r.world();
    assert.strictEqual((await r.cli("new", "--yes")).exitCode, 0);
    assert.deepStrictEqual(entries(r), []);
    assert.deepStrictEqual(r.archived(`before-new-${STAMP}`), world);
    assert.ok(r.logged("market-tools rebuild"));
  },

  "restore and new need --yes; a dry run changes nothing": async () => {
    const r = await twoWorlds();
    const volumes = r.volumes();
    for (const argv of [["restore", "one"], ["new"]]) assert.strictEqual((await r.cli(...argv)).exitCode, 2);
    for (const argv of [["save", "two"], ["restore", "one"], ["new"], ["new", "--yes"]]) {
      assert.strictEqual((await r.cli(...argv, "--dry-run")).exitCode, 0);
    }
    assert.deepStrictEqual([r.volumes(), r.world()], [volumes, r.two]);
    assert.ok(!r.calls.includes("volume create") && !r.calls.includes("run save") && !r.calls.includes("run replace"));
  },

  "a failed or incomplete backup stops before anything is deleted": async () => {
    const broken = [
      () => { throw new Error("No space left on device"); },
      (from, to) => { copyTree(from, to); fs.rmSync(path.join(to, "gameStore", "gamestore.sqlite")); },
      (from, to) => { copyTree(from, to); write(to, "gameStore/gamestore.sqlite", "short"); },
    ];
    for (const copy of broken) {
      for (const argv of SWAPS) {
        const r = await twoWorlds();
        r.io = { copyTree: copy };
        assert.strictEqual((await r.cli(...argv)).exitCode, 3);
        assert.ok(!r.calls.includes("run replace"));
        assert.deepStrictEqual(r.world(), r.two);
      }
    }
  },

  "a partial archive is shown as not usable and cannot be restored": async () => {
    const r = await twoWorlds();
    r.io = { copyTree: () => { throw new Error("broken"); } };
    assert.strictEqual((await r.cli("save", "two")).exitCode, 3);
    assert.ok(r.logged("docker volume rm evejs-season-two"));
    r.io = {};
    const listed = await r.cli("list");
    assert.deepStrictEqual(listed.saves.map((s) => [s.name, s.usable]), [["one", true], ["two", false]]);
    assert.ok(r.logged("outlands 0.8.6") && r.logged("commit c1") && r.logged("2026-12-17T10:20:30"));
    assert.strictEqual((await r.cli("restore", "two", "--yes")).exitCode, 2);
    assert.deepStrictEqual(r.world(), r.two);
  },

  "a damaged archive is refused before the backup": async () => {
    const r = await twoWorlds();
    fs.rmSync(path.join(r.dirOf("evejs-season-one"), "world", "market", "market.sqlite"));
    assert.strictEqual((await r.cli("restore", "one", "--yes")).exitCode, 2);
    assert.ok(!r.calls.includes("volume create"));
  },

  "a server started during the backup stops the replacement": async () => {
    for (const argv of SWAPS) {
      const r = await twoWorlds();
      r.onRun = (operation) => { if (operation === "save") r.states = "server running"; };
      assert.strictEqual((await r.cli(...argv)).exitCode, 3);
      assert.ok(!r.calls.includes("run replace"));
      assert.deepStrictEqual(r.world(), r.two);
    }
  },

  "a world changed during its backup is not accepted as a copy": async () => {
    const r = await twoWorlds();
    r.writesReadonly = true;
    r.io = { copyTree: (from, to) => { copyTree(from, to); write(from, "late.txt", "late"); } };
    assert.strictEqual((await r.cli("new", "--yes")).exitCode, 3);
    assert.ok(r.logged("WORLD_CHANGED") && !r.calls.includes("run replace"));
  },

  "a world changed after its backup is not deleted": async () => {
    for (const argv of SWAPS) {
      const r = await twoWorlds();
      r.onRun = (operation, mounts) => { if (operation === "replace") write(mounts["/world"], "late.txt", "late"); };
      assert.strictEqual((await r.cli(...argv)).exitCode, 3);
      assert.deepStrictEqual(r.world(), { ...r.two, "late.txt": "late" });
    }
    const r = await twoWorlds();
    r.onRun = (operation) => {
      if (operation !== "replace") return;
      r.io = { copyTree: (from, to) => { copyTree(from, to); write(r.dirOf("evejs-data"), "late.txt", "late"); } };
    };
    assert.strictEqual((await r.cli("restore", "one", "--yes")).exitCode, 3);
    assert.deepStrictEqual(r.world(), { ...r.two, "late.txt": "late" });
  },

  "a failed copy of the archive keeps the current world": async () => {
    for (const copy of [() => { throw new Error("disk full"); },
      (from, to) => { copyTree(from, to); fs.rmSync(path.join(to, "market"), { recursive: true }); }]) {
      const r = await twoWorlds();
      r.onRun = (operation) => { if (operation === "replace") r.io = { copyTree: copy }; };
      assert.strictEqual((await r.cli("restore", "one", "--yes")).exitCode, 3);
      assert.deepStrictEqual(r.world(), r.two);
      assert.deepStrictEqual(entries(r), ["gameStore", "mods", "outlands"]);
    }
  },

  "an error at any step of the swap puts the current world back": async () => {
    for (const argv of SWAPS) {
      let failures = 0;
      for (let failAt = 1; failAt < 20; failAt += 1) {
        const r = await twoWorlds();
        let count = 0;
        r.io = { rename: (from, to) => {
          count += 1;
          if (count === failAt) throw new Error("rename failed");
          fs.renameSync(from, to);
        } };
        const result = await r.cli(...argv);
        if (result.ok) break;
        failures += 1;
        assert.strictEqual(result.exitCode, 3);
        assert.deepStrictEqual(r.world(), r.two);
        assert.deepStrictEqual(entries(r), ["gameStore", "mods", "outlands"]);
      }
      assert.strictEqual(failures, argv[0] === "new" ? 4 : 7);
    }
  },

  "an error reported after the last rename still puts the current world back": async () => {
    for (const argv of SWAPS) {
      const r = await twoWorlds();
      r.io = { rename: (from, to) => {
        fs.renameSync(from, to);
        if (path.basename(to).startsWith(".season-old-")) throw new Error("late error");
      } };
      assert.strictEqual((await r.cli(...argv)).exitCode, 3);
      assert.deepStrictEqual(r.world(), r.two);
      assert.deepStrictEqual(entries(r), ["gameStore", "mods", "outlands"]);
    }
  },

  "a killed replacement names the backup, and restoring it repairs the world": async () => {
    for (const repair of ["cli", "recover"]) {
      const r = await twoWorlds();
      r.onRun = (operation) => {
        if (operation !== "replace") return null;
        interruptSwap(r, STAMP);
        return { status: 137, stdout: "", stderr: "killed" };
      };
      const backup = `before-restore-${STAMP}`;
      const result = await r.cli("restore", "one", "--yes");
      assert.deepStrictEqual([result.exitCode, result.save], [4, backup]);
      assert.ok(r.logged(`restore ${backup} --yes`));
      r.onRun = null;
      r.time += 60000;
      if (repair === "cli") assert.strictEqual((await r.cli("restore", backup, "--yes")).exitCode, 0);
      else assert.strictEqual((await r.store.recover("back")).ok, true);
      assert.deepStrictEqual(r.world(), r.two);
      assert.deepStrictEqual(entries(r), ["gameStore", "mods", "outlands"]);
      assert.strictEqual((await r.store.recover("back")).reason, "NOTHING_TO_RECOVER");
    }
  },

  "an unfinished swap blocks save, and status names the save made before it": async () => {
    const r = await twoWorlds();
    assert.strictEqual((await r.store.status()).unfinished, null);
    assert.strictEqual((await r.cli("new", "--yes")).exitCode, 0);
    write(r.dirOf("evejs-data"), "gameStore/gamestore.sqlite", "half");
    interruptSwap(r, STAMP);
    const { unfinished } = await r.store.status();
    assert.deepStrictEqual([unfinished.stamp, unfinished.save], [STAMP, `before-new-${STAMP}`]);
    assert.strictEqual((await r.cli("save", "broken")).exitCode, 2);
    assert.ok(r.logged(`restore before-new-${STAMP} --yes`));
    assert.ok(!r.volumes().includes("evejs-season-broken"));
  },

  "leftovers of a finished or never started swap neither block a save nor enter it": async () => {
    for (const name of [".season-in-20261201000000", ".season-old-20261201000000"]) {
      const r = await twoWorlds();
      write(r.dirOf("evejs-data"), `${name}/gameStore/gamestore.sqlite`, "rubbish");
      assert.strictEqual((await r.store.status()).unfinished, null);
      assert.strictEqual((await r.cli("save", "two")).exitCode, 0);
      assert.ok(r.logged(name));
      assert.deepStrictEqual(r.archived("two"), r.two);
      const two = (await r.store.list()).saves.find((s) => s.name === "two");
      assert.deepStrictEqual([two.usable, two.interrupted], [true, false]);
      assert.strictEqual((await r.cli("restore", "one", "--yes")).exitCode, 0);
      assert.deepStrictEqual(r.archived(`before-restore-${STAMP}`), r.two);
      assert.deepStrictEqual(r.world(), r.one);
      assert.deepStrictEqual(entries(r), ["gameStore", "market", "mods"]);
      r.time += 60000;
      assert.strictEqual((await r.cli("restore", "two", "--yes")).exitCode, 0);
      assert.deepStrictEqual(r.world(), r.two);
    }
  },

  "a swap that fails with leftovers present keeps the world and can be repeated": async () => {
    const r = await twoWorlds();
    write(r.dirOf("evejs-data"), ".season-in-20261201000000/rubbish.txt", "rubbish");
    const before = r.world();
    let count = 0;
    r.io = { rename: (from, to) => {
      count += 1;
      if (count === 6) throw new Error("rename failed");
      fs.renameSync(from, to);
    } };
    assert.strictEqual((await r.cli("restore", "one", "--yes")).exitCode, 3);
    assert.deepStrictEqual(r.world(), before);
    r.io = {};
    r.time += 60000;
    assert.strictEqual((await r.cli("restore", "one", "--yes")).exitCode, 0);
    assert.deepStrictEqual(r.world(), r.one);
  },

  "old files that cannot be removed leave a world that can be saved": async () => {
    for (const argv of SWAPS) {
      const r = await twoWorlds();
      r.io = { remove: () => { throw new Error("busy"); } };
      const done = await r.cli(...argv);
      assert.deepStrictEqual([done.exitCode, done.warnings[0].code], [0, "OLD_FILES_LEFT"]);
      assert.ok(entries(r).includes(`.season-old-${STAMP}`));
      r.io = {};
      assert.strictEqual((await r.store.status()).unfinished, null);
      assert.strictEqual((await r.cli("save", "after")).exitCode, 0);
      assert.deepStrictEqual(r.archived("after"), argv[0] === "new" ? {} : r.one);
    }
  },

  "a copy that cannot be removed after an undone swap does not make the world incomplete": async () => {
    const r = await twoWorlds();
    r.io = {
      remove: () => { throw new Error("busy"); },
      rename: (from, to) => {
        if (path.basename(to).startsWith(".season-old-")) throw new Error("rename failed");
        fs.renameSync(from, to);
      },
    };
    assert.strictEqual((await r.cli("restore", "one", "--yes")).exitCode, 3);
    r.io = {};
    assert.strictEqual((await r.cli("save", "after")).exitCode, 0);
    assert.deepStrictEqual(r.archived("after"), r.two);
  },

  "the agent refuses a backup that is not a copy of the world": async () => {
    const r = await twoWorlds();
    const dir = r.dirOf("evejs-season-one");
    const result = await agent.replace({ world: r.dirOf("evejs-data"), backup: dir, archive: null, stamp: "x" }, quiet);
    assert.strictEqual(result.reason, "BACKUP_DIFFERS");
    assert.deepStrictEqual(r.world(), r.two);
    assert.strictEqual((await agent.save({ world: r.dirOf("evejs-data"), archive: dir, appRoot: r.app, meta: {} },
      quiet)).reason, "ARCHIVE_NOT_EMPTY");
    assert.deepStrictEqual(r.archived("one"), r.one);
  },

  "an archive written by the first version is verified and restored": async () => {
    const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "archive-v1.json"), "utf8"));
    const r = await twoWorlds();
    const dir = r.dirOf("evejs-season-fixture");
    for (const [rel, text] of Object.entries(fixture.files)) write(dir, `world/${rel}`, text);
    write(dir, "season.json", JSON.stringify(fixture.season));
    const real = fs.lstatSync;
    // The digest covers owner, mode and time, which a checkout does not keep.
    fs.lstatSync = (file, options) => {
      const st = real(file, options);
      if (!st || !options || !options.bigint) return st;
      return Object.assign(st, {
        mode: st.isDirectory() ? 0o40755n : 0o100644n, uid: 1000n, gid: 1000n, mtimeNs: 1700000000123456789n,
      });
    };
    try {
      assert.strictEqual(agent.verifyArchive(dir).ok, true);
      assert.ok((await r.cli("list")).saves.some((s) => s.name === "fixture" && s.usable));
      assert.strictEqual((await r.cli("restore", "fixture", "--yes")).exitCode, 0);
    } finally {
      fs.lstatSync = real;
    }
    assert.deepStrictEqual(r.world(), fixture.files);
  },

  "a progress line is never taken for a result": async () => {
    const progress = '{"progress":{"phase":"cleaning","doneBytes":1,"totalBytes":1}}';
    assert.strictEqual(lastResult(`${progress}\n`), null);
    assert.deepStrictEqual(lastResult(`{"ok":false,"reason":"X"}\n${progress}\n`), { ok: false, reason: "X" });
    const r = await twoWorlds();
    r.onRun = (operation) => (operation === "save" ? { status: 0, stdout: `${progress}\n`, stderr: "" } : null);
    const saved = await r.cli("save", "two");
    assert.deepStrictEqual([saved.exitCode, saved.reason], [3, "NO_RESULT"]);
    r.onRun = (operation) => (operation === "replace" ? { status: 0, stdout: `${progress}\n`, stderr: "" } : null);
    const restored = await r.cli("restore", "one", "--yes");
    assert.deepStrictEqual([restored.exitCode, restored.reason], [4, "NO_RESULT"]);
  },

  "a copy reports its progress within the size of the world": async () => {
    const r = await twoWorlds();
    const seen = [];
    r.io = {
      intervalMs: 2,
      copyTree: async (from, to) => {
        await new Promise((resolve) => { setTimeout(resolve, 20); });
        copyTree(from, to);
      },
    };
    assert.strictEqual((await r.store.save({ name: "two" }, (p) => seen.push(p))).ok, true);
    const copying = seen.filter((p) => p.phase === "copying");
    assert.ok(copying.length > 1 && copying.every((p) => p.doneBytes >= 0 && p.doneBytes <= p.totalBytes));
    assert.strictEqual(seen.at(-1).phase, "saved");
  },

  "cancelling a copy kills exactly the agent container and keeps the world": async () => {
    for (const argv of [["save", "two"], ...SWAPS]) {
      const r = await twoWorlds();
      const controller = new AbortController();
      r.signal = controller.signal;
      r.io = { copyTree: () => new Promise((_resolve, reject) => {
        r.onKill = () => reject(new Error("killed"));
        controller.abort();
      }) };
      const result = await r.cli(...argv);
      assert.deepStrictEqual([result.exitCode, result.reason], [3, "CANCELLED"]);
      assert.strictEqual(r.calls.filter((c) => c.startsWith("kill")).length, 1);
      assert.ok(!r.calls.includes("run replace"));
      assert.deepStrictEqual(r.world(), r.two);
      const name = argv[0] === "save" ? "two" : `before-${argv[0]}-${STAMP}`;
      assert.strictEqual((await r.store.list()).saves.find((s) => s.name === name).usable, false);
    }
  },

  "a cancel outside the copy phase stops before the next step, never inside one": async () => {
    for (const [phase, reason, saved] of [["planned", "CANCELLED", false], ["verifying", "CANCELLED", true]]) {
      const r = await twoWorlds();
      const controller = new AbortController();
      const result = await r.store.restore({ name: "one" }, (p) => {
        if (p.phase === phase) controller.abort();
      }, controller.signal);
      assert.deepStrictEqual([result.reason, result.worldIntact], [reason, true]);
      assert.ok(!r.calls.some((c) => c.startsWith("kill") || c === "run replace"));
      assert.strictEqual(r.volumes().includes(`evejs-season-before-restore-${STAMP}`), saved);
      assert.deepStrictEqual(r.world(), r.two);
    }
  },

  "a cancel during the replacement is ignored": async () => {
    for (const phase of ["checking", "staging", "swapping", "cleaning"]) {
      const r = await twoWorlds();
      const controller = new AbortController();
      let replacing = false;
      r.onRun = (operation) => { replacing = operation === "replace"; };
      const result = await r.store.restore({ name: "one" }, (p) => {
        if (replacing && p.phase === phase) controller.abort();
      }, controller.signal);
      assert.strictEqual(controller.signal.aborted, true);
      assert.strictEqual(result.ok, true);
      assert.ok(!r.calls.some((c) => c.startsWith("kill")));
      assert.deepStrictEqual(r.world(), r.one);
    }
  },

  "a second operation is refused while the agent container runs": async () => {
    const r = await twoWorlds();
    r.container = { id: "other", state: "running", owner: "someone" };
    const refused = await r.cli("save", "two");
    assert.deepStrictEqual([refused.exitCode, refused.reason], [2, "OPERATION_RUNNING"]);
    assert.ok(!r.calls.some((c) => c.startsWith("rm") || c === "volume create"));
    assert.strictEqual((await r.cli("list")).exitCode, 0);

    const late = await twoWorlds();
    late.users = "";
    const exec = late.options.deps.exec;
    late.options.deps.exec = async (cmd, args, options) => {
      if (args.includes("replace")) late.container = { id: "other", state: "running", owner: "someone" };
      return exec(cmd, args, options);
    };
    assert.strictEqual((await late.cli("restore", "one", "--yes")).exitCode, 3);
    assert.deepStrictEqual(late.world(), late.two);
  },

  "a stopped agent container left by a crash is removed by its id": async () => {
    const r = await twoWorlds();
    r.container = { id: "stale", state: "exited", owner: "someone" };
    assert.strictEqual((await r.cli("save", "two")).exitCode, 0);
    assert.deepStrictEqual(r.calls.slice(3, 7), ["run refused", "container inspect", "rm stale", "run inspect"]);
  },

  "a replacement that lost its connection is not reported as harmless": async () => {
    for (const state of ["running", "exited"]) {
      const r = await twoWorlds();
      const exec = r.options.deps.exec;
      r.options.deps.exec = async (cmd, args, options) => {
        if (!args.includes("replace")) return exec(cmd, args, options);
        r.container = { id: "own", state, owner: args[args.indexOf("--label") + 1].split("=")[1] };
        return { status: 125, stdout: "", stderr: "error waiting for container" };
      };
      assert.strictEqual((await r.cli("restore", "one", "--yes")).exitCode, 4);
      assert.ok(!r.calls.some((c) => c.startsWith("rm")));
    }
  },

  "status describes the world and an unknown server state": async () => {
    const r = await twoWorlds();
    const idle = await r.store.status();
    assert.deepStrictEqual([idle.exists, idle.running, idle.versions.evejs], [true, "no", "1.0"]);
    assert.strictEqual(idle.bytes, Object.values(r.two).join("").length);
    r.states = "server running";
    assert.strictEqual((await r.store.status()).running, "yes");
    r.states = null;
    assert.strictEqual((await r.store.status()).running, "unknown");
    fs.rmSync(r.dirOf("evejs-data"), { recursive: true });
    r.calls.length = 0;
    assert.strictEqual((await r.store.status()).exists, false);
    assert.deepStrictEqual(r.calls, ["volume ls"]);
  },

  "labels are kept beside the saves and losing them harms nothing": async () => {
    const r = await twoWorlds();
    const file = path.join(r.root, "_backup", "world-saves", "labels.json");
    const labelOf = async (name) => (await r.store.list()).saves.find((s) => s.name === name).label;
    assert.strictEqual(await labelOf("one"), "");
    assert.strictEqual(fs.existsSync(file), false);
    assert.strictEqual((await r.store.save({ name: "constructor", label: "Before the galaxy" })).ok, true);
    assert.strictEqual((await r.store.describe({ name: "one", label: "First" })).ok, true);
    assert.deepStrictEqual([await labelOf("constructor"), await labelOf("one")], ["Before the galaxy", "First"]);
    assert.strictEqual((await r.store.describe({ name: "none", label: "x" })).reason, "SAVE_MISSING");
    assert.strictEqual((await r.store.describe({ name: "one", label: "x".repeat(121) })).reason, "INVALID_LABEL");
    fs.writeFileSync(file, "{broken");
    assert.strictEqual(await labelOf("one"), "");
    assert.strictEqual((await r.cli("restore", "one", "--yes")).exitCode, 0);
    assert.strictEqual(fs.readFileSync(file, "utf8"), "{broken");
  },

  "a damaged list of labels is kept under another name before a new one is written": async () => {
    const r = await twoWorlds();
    const dir = path.join(r.root, "_backup", "world-saves");
    const damaged = ["{broken", "[]", JSON.stringify({ schema: "newer", labels: { one: "First" } })];
    for (const text of damaged) {
      write(dir, "labels.json", text);
      const described = await r.store.describe({ name: "one", label: "Again" });
      assert.deepStrictEqual([described.ok, described.warnings[0].code], [true, "LABELS_SET_ASIDE"]);
      assert.strictEqual((await r.store.list()).saves[0].label, "Again");
    }
    const kept = fs.readdirSync(dir).filter((name) => name.startsWith("labels.json.damaged-")).sort();
    assert.deepStrictEqual(kept.map((name) => fs.readFileSync(path.join(dir, name), "utf8")), damaged);
    assert.deepStrictEqual((await r.store.describe({ name: "one", label: "" })).warnings, []);
  },

  "a label that cannot be written does not fail the save": async () => {
    const r = await twoWorlds();
    fs.rmSync(path.join(r.root, "_backup"), { recursive: true });
    write(r.root, "_backup", "a file in place of the folder");
    const saved = await r.store.save({ name: "two", label: "text" });
    assert.deepStrictEqual([saved.ok, saved.warnings[0].code], [true, "LABEL_NOT_SAVED"]);
  },

  "restore warns about other versions": async () => {
    const r = await twoWorlds();
    write(r.app, "mods/outlands/evejs-launcher.mod.json", JSON.stringify({ version: "0.9.0" }));
    write(r.app, "docker/build-inputs.json", JSON.stringify({ contextCommit: "c2" }));
    await r.cli("restore", "one", "--dry-run");
    assert.ok(r.logged("mod outlands 0.8.6 -> 0.9.0") && r.logged("commit c1 -> c2"));
  },

  "a missing world, archive, Docker or EveJS folder is refused without a docker run": async () => {
    const r = await twoWorlds();
    assert.strictEqual((await r.cli("restore", "none", "--yes")).exitCode, 2);
    fs.rmSync(r.dirOf("evejs-data"), { recursive: true });
    assert.strictEqual((await r.cli("restore", "one", "--yes")).exitCode, 2);
    assert.ok(!r.calls.some((c) => c.startsWith("run")));
    const noDocker = { ...r.options, deps: { exec: async () => ({ status: 1, stdout: "", stderr: "" }) } };
    assert.strictEqual((await worldSaves.run(["new", "--yes"], noDocker)).exitCode, 1);
    const elsewhere = await worldSaves.run(["list"], { ...r.options, root: r.app });
    assert.deepStrictEqual([elsewhere.exitCode, elsewhere.reason], [2, "NOT_IN_EVEJS"]);
  },

  "free space is checked in the Docker disk and on the Windows drive": async () => {
    const disk = { free: 100 * GIB, used: 50 * GIB };
    const args = { needBytes: 40 * GIB, reserveBytes: 10 * GIB, disk, host: { applies: false } };
    assert.strictEqual(spaceProblem(args), null);
    assert.ok(spaceProblem({ ...args, disk: { ...disk, free: 49 * GIB } }));
    const host = { applies: true, known: true, free: 20 * GIB, imageBytes: 60 * GIB };
    assert.ok(spaceProblem({ ...args, host }));
    assert.strictEqual(spaceProblem({ ...args, host: { ...host, imageBytes: 80 * GIB } }), null);
    const r = rig({ host: { applies: true, known: true, free: 0, imageBytes: 0 } });
    assert.strictEqual((await r.cli("new", "--yes")).exitCode, 2);
    assert.ok(!r.calls.includes("volume create"));
  },

  "the Docker Desktop disk is found through its settings": () => {
    const seen = [];
    const fsApi = {
      readFileSync: () => JSON.stringify({ CustomWslDistroDir: "X:\\wsl" }),
      statfsSync: (p) => { seen.push(p); return { bavail: 2, bsize: 10 }; },
      statSync: () => ({ size: 7 }),
    };
    assert.deepStrictEqual(dockerDesktopDisk({ env: {}, platform: "win32", fsApi }),
      { applies: true, known: true, free: 20, imageBytes: 7 });
    assert.ok(seen[0].startsWith("X:"));
    assert.deepStrictEqual(dockerDesktopDisk({ platform: "linux" }), { applies: false });
  },

  "arguments are strict": () => {
    for (const argv of [[], ["drop"], ["save"], ["save", "A"], ["save", "a,b"], ["save", "../x"], ["save", "a", "b"],
      ["new", "x"], ["save", "before-new-1"], ["restore", "a", "--force"]]) {
      assert.strictEqual(parseArgs(argv).ok, false, argv.join(" "));
    }
    assert.strictEqual(parseArgs(["restore", "before-new-1", "--yes"]).ok, true);
  },

  "a program is run with its lines, exit code and abort; a missing one does not throw": async () => {
    const seen = [];
    const script = "process.stdout.write('a\\r\\nb'); process.stderr.write('e'); process.exitCode = 3";
    const res = await execProgram(process.execPath, ["-e", script], { onLine: (line) => {
      seen.push(line);
      throw new Error("listener");
    } });
    assert.deepStrictEqual([res, seen], [{ status: 3, stdout: "a\r\nb", stderr: "e" }, ["a", "b"]]);
    assert.strictEqual((await execProgram("no-such-program-here", [])).status, null);
    const controller = new AbortController();
    const waiting = execProgram(process.execPath, ["-e", "console.log(1); setTimeout(() => {}, 60000)"],
      { signal: controller.signal, onLine: () => controller.abort() });
    assert.strictEqual((await waiting).status, null);
  },

  "a program that must not outlive the tool ends with it": async () => {
    const dir = tempRoot();
    write(dir, "script.js", "console.log(process.pid); setTimeout(() => {}, 20000);");
    // Windows ends the direct children of Node by itself, but not what cmd.exe started.
    const command = process.platform === "win32" ? ["cmd.exe", ["/d", "/s", "/c", "node script.js"]]
      : [process.execPath, ["script.js"]];
    write(dir, "tool.js", `const { run } = require(${JSON.stringify(path.join(__dirname, "..", "lib", "exec.js"))});
      const onLine = (pid) => { console.log(pid); process.exit(0); };
      run(...${JSON.stringify(command)}, { endWithTool: true, cwd: __dirname, onLine });`);
    const { stdout } = await execProgram(process.execPath, [path.join(dir, "tool.js")]);
    const pid = Number(stdout);
    assert.ok(pid > 0, stdout);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  },

  "the agent alone prints progress lines, then the result": async () => {
    const r = await twoWorlds();
    const archive = path.join(r.root, "agent-archive");
    fs.mkdirSync(archive);
    write(archive, "taken.txt", "x");
    const file = path.join(r.root, "volumeAgent.js");
    fs.copyFileSync(path.join(__dirname, "..", "lib", "volumeAgent.js"), file);
    const call = (operation, input) => execProgram(process.execPath, [file, operation, JSON.stringify(input)]);
    const world = r.dirOf("evejs-data");
    const inspected = await call("inspect", { world, archive: null, appRoot: r.app });
    assert.deepStrictEqual([inspected.status, lastResult(inspected.stdout).content.files], [0, 3]);
    const refused = await call("replace", { world, backup: archive, archive: null, stamp: "x" });
    const printed = refused.stdout.trim().split("\n").map((line) => JSON.parse(line));
    assert.strictEqual(printed[0].progress.phase, "checking");
    assert.deepStrictEqual([refused.status, printed.at(-1).reason], [1, "BACKUP_NOT_VERIFIED"]);
    assert.deepStrictEqual(contentOf(world), r.two);
  },
};

const SHARDS = 8;

/** The tests mostly wait for the disk, so they run in a few processes at once. */
async function runShards(total) {
  const results = await Promise.all(Array.from({ length: SHARDS },
    (_, shard) => execProgram(process.execPath, [__filename, String(shard)])));
  let passed = 0;
  for (const { stdout, stderr } of results) {
    passed += Number((/^shard: (\d+)\//m.exec(stdout) || [0, 0])[1]);
    process.stdout.write(`${stdout.replace(/^shard: .*\r?\n/m, "")}${stderr}`);
  }
  const ok = passed === total && results.every((result) => result.status === 0);
  process.stdout.write(`worldSaves: ${passed}/${total} PASS\n`);
  process.exitCode = ok ? 0 : 1;
}

const all = Object.entries({
  ...tests, ...require("./local").tests, ...require("./window").tests, ...require("./newWorld").tests,
  ...require("./remove"), ...require("./galaxy"),
});
if (process.argv[2] === undefined) {
  runShards(all.length);
} else {
  runTests("shard", Object.fromEntries(all.filter((_, i) => i % SHARDS === Number(process.argv[2]))));
}
