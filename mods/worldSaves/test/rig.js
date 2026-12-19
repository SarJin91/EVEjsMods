"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const agent = require("../lib/volumeAgent");
const { createDockerStore, AGENT_CONTAINER } = require("../lib/dockerStore");
const { run } = require("../worldSaves");

const NOW = Date.UTC(2026, 11, 17, 10, 20, 30);
const STAMP = "20261217102030";
const CONFIG = {
  image: "evejs-local", worldVolume: "evejs-data", services: ["server", "market"], freeSpaceReserveBytes: 0,
  startedServices: ["init", "server", "market"], renameRetryMs: 1000, dockerReadTimeoutMs: 1000, agentWaitMs: 5000,
  serverStartTimeoutMs: 60000,
  newWorldBytes: { jita: 400, tranquility: 300, npc: 200, none: 100 },
};
/** What init makes in an empty world. */
const NEW_GAME = {
  "gameStore/data/tables.json": "tables", "gameStore/manifest.json": "manifest",
  "gameStore/gamestore.sqlite": "new world",
};
const QUESTIONS = new Set(["ps", "container inspect", "volume ls", "volume inspect", "compose ps"]);
const roots = [];

function write(root, rel, text) {
  const file = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.utimesSync(file, 1700000000, 1700000000);
}

function contentOf(root) {
  const out = {};
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const abs = path.join(entry.parentPath, entry.name);
    out[path.relative(root, abs).replace(/\\/g, "/")] = fs.readFileSync(abs, "utf8");
  }
  return out;
}

function copyTree(from, to) {
  fs.cpSync(from, to, { recursive: true, preserveTimestamps: true });
}

/** A folder that is removed after the tests. */
function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "world-saves-test-"));
  roots.push(root);
  return root;
}

/** Fake Docker: volumes are directories, `docker run` calls the agent operation on them in this process. */
function rig({ io = {}, states = "init exited\nmarket exited\nserver exited", users = "", onRun = null, host } = {}) {
  const root = tempRoot();
  const dirOf = (volume) => path.join(root, "volumes", volume);
  const calls = [];
  const logs = [];
  const app = path.join(root, "app");
  write(root, "server/index.js", "");
  write(app, "docker/build-inputs.json", JSON.stringify({ contextCommit: "c1" }));
  write(app, "server/package.json", JSON.stringify({ version: "1.0" }));
  write(app, "mods/outlands/evejs-launcher.mod.json", JSON.stringify({ version: "0.8.6" }));
  write(dirOf("evejs-data"), "gameStore/gamestore.sqlite", "old world");
  write(dirOf("evejs-data"), "market/market.sqlite", "old market");
  write(dirOf("evejs-data"), "mods/livingNewEden/world.sqlite", "old mod data");
  const self = {
    root, app, calls, logs, dirOf, states, users, io, onRun, time: NOW, container: null, killed: null, onKill: null,
    commands: [], commandStatus: 0, waits: 0, onWait: null, silent: () => false, labels: {}, saveUsers: "", onBuild: null,
    host: () => host || { applies: false },
  };

  /** Like ensure_gamestore of docker/entrypoint.sh: a database that has begun is only checked, never built again. */
  const init = (world) => {
    const has = (name) => fs.existsSync(path.join(world, "gameStore", name));
    if (has("data") && !has("manifest.json")) return { status: 3, stdout: "", stderr: "the static data is not complete" };
    const files = has("manifest.json") ? ["gameStore/gamestore.sqlite"] : Object.keys(NEW_GAME);
    for (const rel of files) write(world, rel, NEW_GAME[rel]);
    return null;
  };

  /** What init and market-tools do with the world. */
  const build = async (args, onLine) => {
    const [command] = args.slice(3);
    if (command !== "up" && command !== "run") return null;
    if (command === "up" && args.includes("-d")) return null;
    const forced = self.onBuild && await self.onBuild(command, onLine, dirOf("evejs-data"));
    if (forced) return forced;
    if (command === "up") return init(dirOf("evejs-data"));
    write(dirOf("evejs-data"), "market/market.sqlite", `market ${args.slice(args.indexOf("rebuild") + 1).join(" ")}`);
    return null;
  };

  const runAgent = async (args, onLine) => {
    const at = args.indexOf("/season/volumeAgent.js");
    const operation = args[at + 1];
    const input = JSON.parse(args[at + 2]);
    const named = args.includes("--name");
    if (named) {
      assert.strictEqual(args[args.indexOf("--name") + 1], AGENT_CONTAINER);
      if (self.container) {
        calls.push("run refused");
        return { status: 125, stdout: "", stderr: "Conflict. The container name is already in use" };
      }
      const owner = args[args.indexOf("--label") + 1].split("=")[1];
      self.container = { id: `id-${calls.length}`, state: "running", owner };
    }
    const mounts = {};
    const before = [];
    for (const mount of args.filter((a) => a.startsWith("type=volume,"))) {
      const [, source, target] = /source=([^,]+),target=([^,]+)/.exec(mount);
      fs.mkdirSync(dirOf(source), { recursive: true });
      mounts[target] = dirOf(source);
      if (mount.endsWith(",readonly")) before.push([dirOf(source), agent.measure(dirOf(source)).digest]);
    }
    calls.push(`run ${operation}`);
    try {
      if (self.onRun) {
        const forced = self.onRun(operation, mounts);
        if (forced) return forced;
      }
      const real = { ...input, appRoot: app };
      for (const key of ["world", "archive", "backup"]) if (input[key]) real[key] = mounts[input[key]];
      if (input.document) {
        const mount = args.map((arg) => /^type=bind,source=([^,]+),target=([^,]+),readonly$/.exec(arg))
          .find((found) => found && found[2] === input.document);
        real.document = mount[1];
      }
      if (input.archives) {
        real.archives = fs.mkdtempSync(path.join(root, "archives-"));
        for (const [target, dir] of Object.entries(mounts)) {
          fs.symlinkSync(dir, path.join(real.archives, path.posix.basename(target)), "junction");
        }
      }
      let stdout = "";
      const report = (progress) => {
        const line = JSON.stringify({ progress });
        stdout += `${line}\n`;
        if (onLine) onLine(line);
      };
      const result = await agent[operation](real, { copyTree, sync: () => {}, report, ...self.io });
      if (self.killed) return { status: 137, stdout, stderr: "" };
      if (!self.writesReadonly) {
        for (const [dir, digest] of before) {
          assert.strictEqual(agent.measure(dir).digest, digest, "readonly mount changed");
        }
      }
      return { status: result.ok ? 0 : 1, stdout: `${stdout}${JSON.stringify(result)}\n`, stderr: "" };
    } finally {
      self.killed = null;
      if (named) self.container = null;
    }
  };
  const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
  const failed = { status: 1, stdout: "", stderr: "x" };
  const exec = async (cmd, args, { onLine, signal } = {}) => {
    assert.strictEqual(cmd, "docker");
    const question = [args[0], `${args[0]} ${args[0] === "compose" ? args[3] : args[1]}`].some((q) => QUESTIONS.has(q));
    assert.strictEqual(signal instanceof AbortSignal, question, `time limit of docker ${args.join(" ")}`);
    if (self.silent(args)) return { status: null, stdout: "", stderr: "" };
    if (args[0] === "run") return runAgent(args, onLine);
    const { container } = self;
    if (args[0] === "ps" && args.some((a) => a.startsWith("label="))) {
      calls.push("ps label");
      const token = args.find((a) => a.startsWith("label=")).split("=")[2];
      return ok(container && container.owner === token ? container.id : "");
    }
    if (args[0] === "kill") {
      calls.push(`kill ${args[1]}`);
      assert.strictEqual(args[1], container.id);
      self.killed = args[1];
      if (self.onKill) self.onKill();
      return ok("");
    }
    if (args[0] === "container") {
      calls.push("container inspect");
      return container ? ok(`${container.id} ${container.state} ${container.owner}`) : failed;
    }
    if (args[0] === "rm") {
      calls.push(`rm ${args[1]}`);
      assert.deepStrictEqual([args.length, args[1]], [2, container.id]);
      self.container = null;
      return ok("");
    }
    calls.push(args[0] === "compose" ? `compose ${args[3]}` : args.slice(0, 2).join(" ").replace("ps --filter", "ps"));
    if (args[0] === "compose" && args[3] === "ps") {
      if (self.states === null) return failed;
      return ok(args.at(-1) === "{{.Service}}" ? self.states.replace(/ .*$/gm, "") : self.states);
    }
    if (args[0] === "compose") {
      self.commands.push(args);
      if (self.commandStatus) return failed;
      return await build(args, onLine) || ok("");
    }
    if (args[0] === "ps" && args.includes("-a")) return ok(self.saveUsers);
    if (args[0] === "volume" && args[1] === "inspect") {
      const volume = args.at(-1);
      return ok(`${Object.hasOwn(self.labels, volume) ? self.labels[volume] : volume.replace("evejs-season-", "")}\n`);
    }
    if (args[0] === "volume" && args[1] === "rm") {
      assert.strictEqual(args.length, 3);
      self.removed = [...(self.removed || []), args[2]];
      fs.rmSync(dirOf(args[2]), { recursive: true });
      return ok("");
    }
    if (args[0] === "ps") return self.users === null ? failed : ok(self.users);
    if (args[0] === "volume" && args[1] === "ls") return ok(fs.readdirSync(path.join(root, "volumes")).join("\n"));
    if (args[0] === "volume" && args[1] === "create") {
      fs.mkdirSync(dirOf(args[args.length - 1]));
      return ok("");
    }
    throw new Error(`unexpected docker ${args.join(" ")}`);
  };
  const sleep = async () => {
    self.waits += 1;
    if (self.onWait) self.onWait();
  };
  const deps = { exec, now: () => self.time, hostDisk: () => self.host(), sleep };
  self.options = { root, config: CONFIG, write: (line) => logs.push(line), deps };
  self.cli = (...argv) => run(argv, { ...self.options, signal: self.signal || null });
  /** A window opened anew, in the same EveJS folder or in another one. */
  self.open = (options = {}) => createDockerStore({ root, config: CONFIG, ...deps, ...options });
  self.store = self.open();
  self.world = () => contentOf(dirOf("evejs-data"));
  self.volumes = () => fs.readdirSync(path.join(root, "volumes")).sort();
  self.archived = (name) => contentOf(path.join(dirOf(`evejs-season-${name}`), "world"));
  self.logged = (text) => logs.some((line) => line.includes(text));
  return self;
}

/** A rig with archive "one" of the old world and a different current world. */
async function twoWorlds(options) {
  const r = rig(options);
  assert.strictEqual((await r.cli("save", "one")).exitCode, 0);
  r.one = r.archived("one");
  fs.rmSync(path.join(r.dirOf("evejs-data"), "market"), { recursive: true });
  write(r.dirOf("evejs-data"), "gameStore/gamestore.sqlite", "second world");
  write(r.dirOf("evejs-data"), "outlands/season.json", "galaxy");
  r.two = r.world();
  r.calls.length = 0;
  r.logs.length = 0;
  return r;
}

async function runTests(label, tests) {
  let passed = 0;
  for (const [name, test] of Object.entries(tests)) {
    try {
      await test();
      passed += 1;
    } catch (err) {
      process.stdout.write(`FAIL ${name}\n${err.stack}\n`);
    }
  }
  await Promise.all(roots.map((root) => fs.promises.rm(root, { recursive: true, force: true })));
  const total = Object.keys(tests).length;
  process.stdout.write(`${label}: ${passed}/${total} PASS\n`);
  process.exitCode = passed === total ? 0 : 1;
}

module.exports = { NOW, STAMP, CONFIG, NEW_GAME, write, contentOf, copyTree, tempRoot, rig, twoWorlds, runTests };
