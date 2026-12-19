"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { createLocalStore } = require("../lib/localStore");
const { copyFile, marketPathIn, probeLocked, probePort } = require("../lib/localWorld");
const { NOW, STAMP, write, contentOf, tempRoot } = require("./rig");

const CONFIG = {
  freeSpaceReserveBytes: 0, localPorts: { server: 26000, market: 40110 }, renameRetryMs: 1000,
  newWorldBytes: { jita: 400, tranquility: 300, npc: 200, none: 100 }, buildTimeoutMs: { database: 60000, market: 60000 },
};
const MARKET = "externalservices/market-server/data/generated/market.sqlite";
const AUTO_SAVE = `before-restore-${STAMP}`;
const REAL = {
  rename: fs.renameSync, unlink: fs.unlinkSync, rmdir: fs.rmdirSync,
  mkdir: (dir) => fs.mkdirSync(dir, { recursive: true }),
};
const CHANGES = Object.keys(REAL);
const flushed = { copies: 0, texts: 0 };
let template = null;

/** A flush waits for the disk, which would take most of the time of these tests, so it is only counted. */
async function countFlushes() {
  fs.fsyncSync = () => { flushed.texts += 1; };
  const handle = await fs.promises.open(__filename, "r");
  Object.getPrototypeOf(handle).sync = async () => { flushed.copies += 1; };
  await handle.close();
}

/** An EveJS folder in a temporary directory. Docker, ports and waiting are faked; files and locks are real. */
function localRig(root = tempRoot(), options = {}) {
  const self = { root, ports: {}, docker: "", dockerCalls: 0, renames: [], time: NOW, waits: 0 };
  const io = {
    port: async (port) => self.ports[port] || "free",
    sleep: async () => { self.waits += 1; },
    rename: (from, to) => {
      self.renames.push(path.relative(root, from));
      fs.renameSync(from, to);
    },
    ...options.io,
  };
  const exec = async (cmd, args) => {
    assert.deepStrictEqual([cmd, args[0], args[3]], ["docker", "compose", "ps"]);
    self.dockerCalls += 1;
    return { status: self.docker === null ? 1 : 0, stdout: self.docker || "", stderr: "" };
  };
  self.store = createLocalStore({
    root, config: { ...CONFIG, ...options.config }, platform: options.platform || "win32", exec, now: () => self.time, io,
    env: typeof options.env === "function" ? options.env(root) : options.env || {}, execBuild: options.execBuild || null,
  });
  self.io = io;
  self.saves = path.join(root, "_backup", "world-saves");
  self.worldRenames = () => self.renames.filter((from) => !from.endsWith(".tmp"));
  self.put = (rel, text) => write(root, rel, text);
  self.world = () => {
    const out = {};
    for (const [rel, text] of Object.entries(contentOf(root))) {
      if (/^_local\/(gameStore|mods|images|skinr|chat)\//.test(rel) || rel.startsWith(MARKET)) out[rel] = text;
    }
    return out;
  };
  self.saved = (name) => {
    const out = {};
    for (const [rel, text] of Object.entries(contentOf(path.join(self.saves, name, "world")))) {
      out[rel.startsWith("market/") ? rel.replace("market/market.sqlite", MARKET) : `_local/${rel}`] = text;
    }
    return out;
  };
  return self;
}

/** Save "one" of a world, and another current world: with other files, without some parts and with a new one. */
async function twoWorlds(options) {
  if (!template) {
    await countFlushes();
    const r = localRig();
    r.put("server/index.js", "");
    r.put("server/package.json", JSON.stringify({ version: "1.0" }));
    r.put("mods/outlands/evejs-launcher.mod.json", JSON.stringify({ version: "0.8.6" }));
    r.put("externalservices/market-server/config/market-server.local.toml",
      '# [storage]\n[network]\nport = 40110\n\n[storage] # place\ndatabase_path = "data/generated/market.sqlite" # db\n');
    r.put("_local/gameStore/gamestore.sqlite", "game one");
    r.put("_local/gameStore/gamestore.sqlite-wal", "game one wal");
    r.put("_local/gameStore/images/a/1.png", "image");
    r.put("_local/mods/livingNewEden/world.sqlite", "mod one");
    r.put("_local/skinr/designs/x.json", "design");
    fs.mkdirSync(path.join(r.root, "_local", "images", "empty"), { recursive: true });
    r.put("_local/logs/server.log", "log");
    r.put(MARKET, "market one");
    r.put(`${MARKET}-wal`, "market one wal");
    assert.strictEqual((await r.store.save({ name: "one", label: "First" })).ok, true);
    fs.rmSync(path.join(r.root, "_local", "skinr"), { recursive: true });
    fs.rmSync(path.join(r.root, `${MARKET}-wal`));
    r.put("_local/gameStore/gamestore.sqlite", "game two!!");
    r.put("_local/gameStore/gamestore.sqlite-shm", "game two shm");
    r.put("_local/chat/rooms.json", "chat two");
    r.put(MARKET, "market two!!");
    r.put(`${MARKET}-shm`, "market two shm");
    r.put(`${MARKET}-journal`, "market two journal");
    template = r.root;
  }
  const root = tempRoot();
  fs.cpSync(template, root, { recursive: true, preserveTimestamps: true });
  const r = localRig(root, options);
  r.one = r.saved("one");
  r.two = r.world();
  return r;
}

/** Every content of the pieces and how many times it must still exist somewhere. */
function assertNothingLost(root, before) {
  const left = Object.values(contentOf(root));
  for (const text of before) {
    const at = left.indexOf(text);
    assert.ok(at >= 0, `lost: ${text}`);
    left.splice(at, 1);
  }
}

/** Every change of the disk throws from the given one on, as if the process had died there. */
function dyingIo(dieAt) {
  const state = { count: 0, dead: false };
  const io = {};
  for (const name of CHANGES) {
    io[name] = (...args) => {
      state.count += 1;
      if (state.count >= dieAt) {
        state.dead = true;
        throw new Error("process died");
      }
      REAL[name](...args);
    };
  }
  return { state, io };
}

/**
 * A copy of an installation that stands for the same folder at another time. Files of the worlds are hard links,
 * because the store only renames them; the files it rewrites are copied. The lock files are held, so they are left out.
 */
function cloneOf(root) {
  const copy = tempRoot();
  const quoted = (text) => JSON.stringify(text).slice(1, -1);
  const visit = (from, to) => {
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const [source, target] = [path.join(from, entry.name), path.join(to, entry.name)];
      if (entry.isDirectory()) {
        fs.mkdirSync(target);
        visit(source, target);
      } else if (entry.name === "operation.json") {
        fs.writeFileSync(target, fs.readFileSync(source, "utf8").replaceAll(quoted(root), quoted(copy)));
      } else if (entry.name.endsWith(".tmp")) {
        fs.copyFileSync(source, target);
      } else if (entry.name !== "lock.json" && entry.name !== "build.lock") {
        fs.linkSync(source, target);
      }
    }
  };
  for (const dir of ["_local", "_backup", "externalservices"]) {
    fs.mkdirSync(path.join(copy, dir));
    visit(path.join(root, dir), path.join(copy, dir));
  }
  return copy;
}

async function dieDuring(dieAt, work) {
  const { state, io } = dyingIo(dieAt);
  const r = await twoWorlds({ io });
  await work(r);
  assert.ok(state.dead);
  return { root: r.root, one: r.one, two: r.two };
}

/** The disk as it was before every change of the work, which is what a process killed there leaves behind. */
async function snapshotsDuring(root, work) {
  const copies = [];
  const io = {};
  for (const name of CHANGES) {
    io[name] = (...args) => {
      const changes = name !== "mkdir" || !fs.existsSync(args[0]);
      if (changes) copies.push(cloneOf(root));
      REAL[name](...args);
    };
  }
  const result = await work(localRig(root, { io }));
  assert.strictEqual(result.ok, true, result.detail);
  return copies;
}

const tests = {
  "local: save, change and restore bring every part back; the changed world is complete in its save": async () => {
    const r = await twoWorlds();
    assert.ok(`${MARKET}-wal` in r.one && "_local/gameStore/gamestore.sqlite-wal" in r.one);
    assert.deepStrictEqual(Object.keys(r.one).filter((rel) => rel.endsWith("-shm")), []);
    const seen = [];
    const done = await r.store.restore({ name: "one" }, (p) => seen.push(p.phase));
    assert.deepStrictEqual([done.ok, done.save, done.warnings], [true, AUTO_SAVE, []]);
    assert.deepStrictEqual([...new Set(seen)],
      ["checking", "planned", "staging", "verifying", "swapping", "cleaning"]);
    assert.deepStrictEqual(r.world(), r.one);
    assert.ok(fs.existsSync(path.join(r.root, "_local", "images", "empty")));
    assert.deepStrictEqual(r.saved(AUTO_SAVE), r.two);
    assert.deepStrictEqual(r.saved("one"), r.one);
    assert.strictEqual(fs.readFileSync(path.join(r.root, "_local", "logs", "server.log"), "utf8"), "log");
    assert.deepStrictEqual(fs.readdirSync(r.saves).sort(),
      [AUTO_SAVE, "labels-local.json", "lock.json", "one"]);
    const meta = JSON.parse(fs.readFileSync(path.join(r.saves, AUTO_SAVE, "save.json"), "utf8"));
    assert.ok(meta.files.every((file) => file.sha256 === null && !file.path.endsWith("-shm")));
    assert.deepStrictEqual([meta.parts.chat.present, meta.parts.skinr.present], [true, false]);

    r.time += 60000;
    assert.strictEqual((await r.store.restore({ name: AUTO_SAVE })).ok, true);
    const withoutSharedMemory = Object.entries(r.two).filter(([rel]) => !rel.endsWith("-shm"));
    assert.deepStrictEqual(r.world(), Object.fromEntries(withoutSharedMemory));
  },

  "local: the copy and the journal are flushed before anything of the world moves": async () => {
    const seen = [];
    const r = await twoWorlds({ io: { rename: (from, to) => {
      seen.push([path.basename(to), flushed.copies, flushed.texts]);
      fs.renameSync(from, to);
    } } });
    Object.assign(flushed, { copies: 0, texts: 0 });
    assert.strictEqual((await r.store.restore({ name: "one" })).ok, true);
    const copies = Object.keys(r.one).length;
    assert.deepStrictEqual(seen.slice(0, 2), [["operation.json", copies, 1], ["gameStore", copies, 1]]);
    assert.deepStrictEqual(seen.filter(([name]) => name.endsWith(".json")).map(([, , texts]) => texts), [1, 2, 3]);
  },

  "local: a process that dies at any change of a restore can go back, twice": async () => {
    const { root: start, one, two } = await twoWorlds();
    let interrupted = 0;
    for (const [i, root] of (await snapshotsDuring(start, (r) => r.store.restore({ name: "one" }))).entries()) {
      const before = Object.values(contentOf(root));
      const r = localRig(root);
      const open = fs.existsSync(path.join(r.saves, "operation.json"));
      if (open) {
        interrupted += 1;
        assert.strictEqual((await r.store.status()).unfinished.save, AUTO_SAVE);
        assert.strictEqual((await r.store.save({ name: "two" })).reason, "UNFINISHED_OPERATION");
        const shown = (await r.store.list()).saves.find((s) => s.name === AUTO_SAVE);
        assert.ok(!shown || shown.usable || shown.reason === "UNFINISHED_OPERATION");
      }
      const first = await r.store.recover("back");
      assert.deepStrictEqual([first.ok, first.reason], open ? [true, undefined] : [false, "NOTHING_TO_RECOVER"]);
      assert.deepStrictEqual(r.world(), two, `change ${i}`);
      assert.strictEqual((await r.store.recover("back")).reason, "NOTHING_TO_RECOVER");
      assert.deepStrictEqual([r.world(), r.saved("one")], [two, one]);
      assertNothingLost(root, before.filter((text) => !text.includes("evejs.world")));
    }
    assert.ok(interrupted > 15, `${interrupted}`);
  },

  "local: a process that dies at any change of a restore can finish it": async () => {
    const { root: start, one, two } = await twoWorlds();
    let finished = 0;
    for (const [i, root] of (await snapshotsDuring(start, (r) => r.store.restore({ name: "one" }))).entries()) {
      const r = localRig(root);
      if (!fs.existsSync(path.join(r.saves, "operation.json"))) continue;
      const done = await r.store.recover("retry");
      assert.deepStrictEqual([done.ok, done.save], [true, AUTO_SAVE], `change ${i}`);
      assert.deepStrictEqual([r.world(), r.saved(AUTO_SAVE), r.saved("one")], [one, two, one]);
      finished += 1;
    }
    assert.ok(finished > 15, `${finished}`);
  },

  "local: going back keeps a world that was played after the interruption": async () => {
    for (const phase of ["SWAPPING", "COMMITTED"]) {
      let dead = false;
      const broken = await twoWorlds({ io: { rename: (from, to) => {
        const committing = to.endsWith("operation.json") && fs.readFileSync(from, "utf8").includes('"COMMITTED"');
        dead = dead || (committing && phase === "SWAPPING");
        if (dead) throw new Error("process died");
        fs.renameSync(from, to);
        dead = committing;
      } } });
      await broken.store.restore({ name: "one" });
      const r = localRig(broken.root);
      assert.strictEqual((await r.store.status()).unfinished.phase, phase);
      r.put("_local/gameStore/gamestore.sqlite", "played");
      r.put(`${MARKET}-journal`, "played journal");
      r.put("_local/chat/rooms.json", "played chat");
      const undone = await r.store.recover("back");
      assert.deepStrictEqual([undone.ok, undone.save], [true, `unfinished-${STAMP}`]);
      assert.deepStrictEqual(r.world(), broken.two);
      const kept = r.saved(undone.save);
      assert.strictEqual(kept["_local/gameStore/gamestore.sqlite"], "played");
      assert.strictEqual(kept[`${MARKET}-journal`], "played journal");
      assert.strictEqual(kept["_local/chat/rooms.json"], "played chat");
      const info = (await r.store.list()).saves.find((s) => s.name === undone.save);
      assert.deepStrictEqual([info.kind, info.usable], ["unfinished", true]);
    }
  },

  "local: files created in the old world after an interruption stay in it": async () => {
    for (const [last, created] of [
      ["gameStore", [`${MARKET}-wal`, `${MARKET}-shm`, "_local/chat/new.json", "_local/skinr/new.json"]],
      ["market.sqlite", [`${MARKET}-wal`, `${MARKET}-shm`]],
    ]) {
      let dead = false;
      const broken = await twoWorlds({ io: { rename: (from, to) => {
        dead = dead || path.basename(from) === last;
        if (dead) throw new Error("process died");
        fs.renameSync(from, to);
      } } });
      await broken.store.restore({ name: "one" });
      const r = localRig(broken.root);
      const played = Object.fromEntries(created.map((rel) => [rel, `played ${rel}`]));
      for (const [rel, text] of Object.entries(played)) r.put(rel, text);
      const refused = await r.store.recover("retry");
      assert.deepStrictEqual([refused.reason, r.worldRenames()], ["PATH_TAKEN", []]);
      assert.strictEqual((await r.store.recover("back")).ok, true);
      assert.deepStrictEqual(r.world(), { ...broken.two, ...played }, last);
      assert.match(refused.detail, /go back to the previous world first, then restore the save again/);
      r.time += 60000;
      assert.strictEqual((await r.store.restore({ name: "one" })).ok, true);
      assert.deepStrictEqual(r.world(), r.saved("one"));
    }
  },

  "local: a market that starts just before the swap leaves the old world in its place": async () => {
    const open = [];
    const game = (r) => path.join(r.root, "_local", "gameStore", "gamestore.sqlite");
    const r = await twoWorlds({ io: { rename: (from, to) => {
      if (path.basename(from) === "gameStore" && open.length === 0) {
        const db = new DatabaseSync(path.join(r.root, MARKET));
        open.push(db);
        db.exec("INSERT INTO t VALUES (2)");
      }
      fs.renameSync(from, to);
    } } });
    for (const suffix of ["", "-shm", "-journal"]) fs.rmSync(path.join(r.root, `${MARKET}${suffix}`));
    const db = new DatabaseSync(path.join(r.root, MARKET));
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (x); INSERT INTO t VALUES (1)");
    db.close();
    try {
      const failed = await r.store.restore({ name: "one" });
      assert.deepStrictEqual([failed.reason, failed.worldIntact], ["SWAP_FAILED", true], failed.detail);
      assert.strictEqual(fs.readFileSync(game(r), "utf8"), "game two!!");
      assert.strictEqual((await r.store.status()).unfinished, null);
      assert.strictEqual(open[0].prepare("SELECT count(*) AS n FROM t").get().n, 2);
    } finally {
      for (const each of open) each.close();
    }
  },

  "local: a market killed between two attempts of a rename keeps its data": async () => {
    let attempts = 0;
    const r = await twoWorlds({ io: { rename: (from, to) => {
      if (from === path.join(r.root, MARKET) && (attempts += 1) === 1) {
        r.put(`${MARKET}-wal`, "market two played");
        throw Object.assign(new Error("held"), { code: "EBUSY" });
      }
      fs.renameSync(from, to);
    } } });
    const failed = await r.store.restore({ name: "one" });
    assert.deepStrictEqual([failed.reason, failed.worldIntact], ["SWAP_FAILED", true]);
    assert.deepStrictEqual(r.world(), { ...r.two, [`${MARKET}-wal`]: "market two played" });
  },

  "local: a market database never meets the files of another one": async () => {
    const first = await twoWorlds();
    assert.strictEqual((await first.store.save({ name: "two" })).ok, true);
    for (const [suffix, text] of [["", "!!"], ["-journal", " journal"], ["-shm", " shm"]]) {
      first.put(`${MARKET}${suffix}`, `market three${text}`);
    }
    const copies = await snapshotsDuring(first.root, (r) => r.store.restore({ name: "two" }));
    let usable = 0;
    for (const [i, root] of copies.entries()) {
      const r = localRig(root);
      if (!fs.existsSync(path.join(r.saves, "operation.json"))) continue;
      const file = path.join(root, MARKET);
      if (!fs.existsSync(file)) r.put(MARKET, "market stranger");
      const owner = fs.readFileSync(file, "utf8").split(/[ !]/)[1];
      for (const suffix of ["-wal", "-journal"]) {
        fs.rmSync(`${file}${suffix}`, { force: true });
        r.put(`${MARKET}${suffix}`, `market ${owner} played`);
      }
      const undone = await r.store.recover("back");
      assert.strictEqual(undone.ok, true, `change ${i}: ${undone.detail}`);
      const after = contentOf(root);
      for (const [rel, text] of Object.entries(after).filter(([name]) => name.endsWith("market.sqlite"))) {
        for (const suffix of ["-wal", "-journal", "-shm"]) {
          const beside = after[`${rel}${suffix}`];
          if (beside) assert.strictEqual(beside.split(" ")[1], text.split(/[ !]/)[1], `change ${i}: ${rel}${suffix}`);
        }
      }
      assert.strictEqual(after[MARKET], "market three!!");
      if (owner === "three") assert.strictEqual(after[`${MARKET}-wal`], "market three played", `change ${i}`);
      usable += (await r.store.list()).saves.filter((s) => s.name === undone.save && s.usable).length;
    }
    assert.ok(usable > 15, `${usable}`);
  },

  "local: a file that appears between two attempts of a rename is not replaced": async () => {
    let attempts = 0;
    const r = await twoWorlds({ io: { rename: (from, to) => {
      if (to === path.join(r.root, MARKET) && (attempts += 1) === 1) {
        fs.writeFileSync(to, "stranger");
        throw Object.assign(new Error("held"), { code: "EPERM" });
      }
      fs.renameSync(from, to);
    } } });
    const failed = await r.store.restore({ name: "one" });
    assert.deepStrictEqual([failed.reason, failed.worldIntact], ["SWAP_FAILED", true]);
    assert.deepStrictEqual(r.world(), r.two);
    assertNothingLost(failed.partialFolder, ["stranger", ...Object.values(r.one)]);
  },

  "local: unfinished writes of a killed process are removed, other files are not": async () => {
    const broken = await dieDuring(2, (r) => r.store.restore({ name: "one" }));
    const r = localRig(broken.root);
    const kept = ["operation.json.old.tmp", "one/save.json.1.tmp"];
    for (const rel of [...kept, "operation.json.1.tmp", `${AUTO_SAVE}/save.json.1.tmp`]) write(r.saves, rel, "{");
    assert.strictEqual((await r.store.recover("back")).ok, true);
    const left = Object.keys(contentOf(r.saves)).filter((rel) => rel.endsWith(".tmp"));
    assert.deepStrictEqual(left.sort(), [...kept].sort());
    assert.ok(!fs.existsSync(path.join(r.saves, AUTO_SAVE)));
  },

  "local: files created in a half replaced world are kept aside": async () => {
    const broken = await dieDuring(6, (r) => r.store.restore({ name: "one" }));
    const r = localRig(broken.root);
    assert.ok(!fs.existsSync(path.join(r.root, "_local", "gameStore")));
    r.put("_local/gameStore/gamestore.sqlite", "stranger");
    assert.deepStrictEqual((await r.store.recover("retry")).reason, "PATH_TAKEN");
    assert.strictEqual((await r.store.recover("back")).ok, true);
    assert.deepStrictEqual(r.world(), broken.two);
    const extra = path.join(r.saves, `unfinished-${STAMP}`, "extra", "gameStore", "gamestore.sqlite");
    assert.strictEqual(fs.readFileSync(extra, "utf8"), "stranger");
  },

  "local: a file that appears during the swap is not replaced": async () => {
    const r = await twoWorlds({ io: { rename: (from, to) => {
      fs.renameSync(from, to);
      if (to === path.join(r.saves, AUTO_SAVE, "world", "market", "market.sqlite")) fs.writeFileSync(from, "stranger");
    } } });
    const failed = await r.store.restore({ name: "one" });
    assert.deepStrictEqual([failed.reason, failed.worldIntact], ["SWAP_FAILED", true]);
    assert.deepStrictEqual(r.world(), r.two);
    assertNothingLost(failed.partialFolder, ["stranger", ...Object.values(r.one)]);
  },

  "local: a failed rename is undone at once, a short lock is waited out": async () => {
    let failing = "images";
    let left = Infinity;
    const io = { rename: (from, to) => {
      if (path.basename(from) === failing && left > 0) {
        left -= 1;
        throw Object.assign(new Error("held"), { code: "EPERM" });
      }
      fs.renameSync(from, to);
    } };
    const r = await twoWorlds({ io });
    const failed = await r.store.restore({ name: "one" });
    assert.deepStrictEqual([failed.reason, failed.worldIntact], ["SWAP_FAILED", true]);
    assert.ok(r.waits > 0 && failed.partialFolder.endsWith(`unfinished-${STAMP}`));
    assert.deepStrictEqual(r.world(), r.two);
    assert.strictEqual((await r.store.status()).unfinished, null);
    r.time += 60000;
    failing = "gameStore";
    left = 2;
    assert.strictEqual((await r.store.restore({ name: "one" })).ok, true);
    assert.deepStrictEqual(r.world(), r.one);
  },

  "local: a world in use is refused before any rename, at the start and after the copy": async () => {
    for (const when of ["start", "copied"]) {
      for (const name of ["gamestore.sqlite", "gamestore.sqlite-wal", "world.sqlite", "market.sqlite-journal"]) {
        let copied = false;
        const r = await twoWorlds({ io: {
          copy: (...args) => {
            copied = true;
            return copyFile(...args);
          },
          probe: (file) => (path.basename(file) === name && (when === "start" || copied) ? "busy" : "free"),
        } });
        const result = await r.store.restore({ name: "one" });
        assert.deepStrictEqual([result.reason, result.worldIntact],
          ["WORLD_IN_USE", when === "start" ? undefined : true], name);
        assert.deepStrictEqual([r.worldRenames(), r.world()], [[], r.two]);
        const saved = await r.store.save({ name: "two" });
        assert.strictEqual(saved.reason, "WORLD_IN_USE");
        assert.ok(!(await r.store.list()).saves.some((s) => s.name === "two" && s.usable));
      }
    }
    const r = await twoWorlds({ io: { probe: () => "unknown" } });
    assert.strictEqual((await r.store.restore({ name: "one" })).reason, "SERVER_STATE_UNKNOWN");
    assert.strictEqual((await r.store.status()).running, "unknown");
  },

  "local: a busy port is refused unless the Docker server owns it": async () => {
    const r = await twoWorlds();
    r.ports = { 26000: "busy" };
    for (const docker of [null, "market running", "server exited"]) {
      r.docker = docker;
      assert.strictEqual((await r.store.restore({ name: "one" })).reason, "SERVER_RUNNING");
    }
    assert.strictEqual((await r.store.status()).running, "yes");
    r.ports = { 26000: "unknown" };
    assert.strictEqual((await r.store.restore({ name: "one" })).reason, "SERVER_STATE_UNKNOWN");
    r.ports = { 26000: "busy", 40110: "busy" };
    r.docker = "server running\r\nmarket running\r\n";
    const done = await r.store.restore({ name: "one" });
    assert.deepStrictEqual([done.ok, done.warnings.map((w) => w.code)],
      [true, ["DOCKER_SERVER_RUNNING", "DOCKER_SERVER_RUNNING"]]);
  },

  "local: going back is refused while a file of the operation is open": async () => {
    const broken = await dieDuring(12, (r) => r.store.restore({ name: "one" }));
    const r = localRig(broken.root);
    const before = contentOf(r.root);
    const file = path.join(r.saves, AUTO_SAVE, "world", "gameStore", "gamestore.sqlite");
    const fd = fs.openSync(file, "r");
    try {
      const refused = await r.store.recover("back");
      assert.deepStrictEqual([refused.reason, refused.unfinished.save], ["WORLD_IN_USE", AUTO_SAVE]);
    } finally {
      fs.closeSync(fd);
    }
    const lockName = "_backup/world-saves/lock.json";
    assert.deepStrictEqual({ ...contentOf(r.root), [lockName]: "" }, { ...before, [lockName]: "" });
    assert.strictEqual((await r.store.recover("back")).ok, true);
    assert.deepStrictEqual(r.world(), broken.two);
  },

  "local: a damaged save is refused before the swap": async () => {
    const damage = [
      ["SAVE_DAMAGED", (file) => fs.writeFileSync(file, "game 0ne")],
      ["SAVE_NOT_USABLE", (file) => fs.writeFileSync(file, "short")],
      ["SAVE_NOT_USABLE", (file) => fs.rmSync(file)],
      ["SAVE_NOT_USABLE", (file) => fs.writeFileSync(path.join(path.dirname(file), "more.txt"), "more")],
      ["SAVE_NOT_USABLE", (file) => fs.rmSync(path.join(file, "..", "..", "..", "save.json"))],
    ];
    for (const [reason, apply] of damage) {
      const r = await twoWorlds();
      apply(path.join(r.saves, "one", "world", "gameStore", "gamestore.sqlite"));
      assert.strictEqual((await r.store.restore({ name: "one" })).reason, reason);
      assert.deepStrictEqual([r.worldRenames(), r.world()], [[], r.two]);
      assert.strictEqual((await r.store.list()).saves.find((s) => s.name === "one").usable, reason === "SAVE_DAMAGED");
    }
  },

  "local: a copy that differs or a world that changes is not accepted": async () => {
    const altered = async (from, to, options) => {
      const digest = await copyFile(from, to, options);
      if (path.basename(to) === "rooms.json") fs.writeFileSync(to, "chat 2wo");
      return digest;
    };
    const r = await twoWorlds({ io: { copy: altered } });
    assert.strictEqual((await r.store.save({ name: "two" })).reason, "COPY_MISMATCH");
    const changing = await twoWorlds({ io: { copy: async (from, to, options) => {
      const digest = await copyFile(from, to, options);
      fs.writeFileSync(path.join(changing.root, "_local", "chat", "rooms.json"), "chat 2wo");
      return digest;
    } } });
    assert.strictEqual((await changing.store.save({ name: "two" })).reason, "WORLD_CHANGED");
    assert.deepStrictEqual((await changing.store.list()).saves.map((s) => [s.name, s.usable, s.label]),
      [["one", true, "First"], ["two", false, ""]]);
  },

  "local: cancelling a copy leaves the world and a partial copy that is shown": async () => {
    for (const command of ["save", "restore"]) {
      const r = await twoWorlds();
      const controller = new AbortController();
      const result = await r.store[command]({ name: command === "save" ? "two" : "one" }, (p) => {
        if (p.phase === "copying" || p.phase === "staging") controller.abort();
      }, controller.signal);
      assert.deepStrictEqual([result.reason, result.worldIntact], ["CANCELLED", true]);
      assert.deepStrictEqual([r.worldRenames(), r.world()], [[], r.two]);
      const shown = (await r.store.list()).saves.find((s) => s.folder === result.partialFolder);
      assert.deepStrictEqual([shown.usable, shown.reason],
        [false, command === "save" ? "SAVE_INCOMPLETE" : "LEFTOVER_COPY"]);
    }
  },

  "local: an unreadable journal refuses every change and names the folders": async () => {
    for (const text of ["{broken", "{}", JSON.stringify({ schema: "evejs.world-operation.v1", phase: "SWAPPING" })]) {
      const r = await twoWorlds();
      write(r.saves, "operation.json", text);
      for (const result of [await r.store.save({ name: "two" }), await r.store.restore({ name: "one" }),
        await r.store.recover("back"), await r.store.recover("retry"), await r.store.plan("save", "two")]) {
        assert.strictEqual(result.reason, "OPERATION_UNREADABLE");
        assert.ok(result.detail.includes(r.saves));
      }
      assert.ok((await r.store.status()).unfinished.problem);
      assert.deepStrictEqual([r.worldRenames(), r.world()], [[], r.two]);
    }
    const moved = await dieDuring(12, (r) => r.store.restore({ name: "one" }));
    const root = tempRoot();
    fs.cpSync(moved.root, root, { recursive: true });
    const refused = await localRig(root).store.recover("back");
    assert.ok(refused.reason === "OPERATION_UNREADABLE" && refused.detail.includes(moved.root));
  },

  "local: an operation that lost the previous world changes nothing": async () => {
    const broken = await dieDuring(12, (r) => r.store.restore({ name: "one" }));
    const r = localRig(broken.root);
    fs.renameSync(path.join(r.saves, AUTO_SAVE, "world", "gameStore"), path.join(r.root, "elsewhere"));
    const before = r.world();
    for (const direction of ["back", "retry"]) {
      assert.strictEqual((await r.store.recover(direction)).reason, "OPERATION_DAMAGED");
    }
    assert.deepStrictEqual([r.worldRenames(), r.world()], [[], before]);
    fs.renameSync(path.join(r.root, "elsewhere"), path.join(r.saves, AUTO_SAVE, "world", "gameStore"));
    assert.strictEqual((await r.store.recover("back")).ok, true);
    assert.deepStrictEqual(r.world(), broken.two);
  },

  "local: a world that is not certain, linked or on another drive is refused": async () => {
    const elsewhere = path.join(tempRoot(), "data");
    const other = await twoWorlds({ env: { EVEJS_DATA_ROOT: elsewhere } });
    assert.strictEqual((await other.store.save({ name: "two" })).reason, "AMBIGUOUS_WORLD");
    assert.strictEqual((await other.store.status()).reason, "AMBIGUOUS_WORLD");
    fs.renameSync(path.join(other.root, "_local"), elsewhere);
    assert.strictEqual((await other.store.save({ name: "two" })).ok, true);
    assert.deepStrictEqual(other.saved("two"), Object.fromEntries(
      Object.entries(other.two).filter(([rel]) => !rel.endsWith("-shm")),
    ));
    for (const env of [{ EVEJS_DATA_ROOT: "data" }, { EVEJS_GAMESTORE_DATA_DIR: path.join(elsewhere, "data") }]) {
      const r = await twoWorlds({ env });
      assert.strictEqual((await r.store.restore({ name: "one" })).reason, "AMBIGUOUS_WORLD");
    }

    const legacy = await twoWorlds();
    fs.mkdirSync(path.join(legacy.root, "_local", "newDatabase"));
    assert.deepStrictEqual((await legacy.store.status()).unknownFolders, ["logs", "newDatabase"]);
    fs.renameSync(path.join(legacy.root, "_local", "gameStore"), path.join(legacy.root, "aside"));
    assert.strictEqual((await legacy.store.restore({ name: "one" })).reason, "LEGACY_STORE");

    const linked = await twoWorlds();
    fs.symlinkSync(tempRoot(), path.join(linked.root, "_local", "mods", "link"), "junction");
    assert.strictEqual((await linked.store.save({ name: "two" })).reason, "LINK_IN_WORLD");
    assert.strictEqual((await linked.store.restore({ name: "one" })).reason, "LINK_IN_WORLD");

    const distant = await twoWorlds({ io: { driveOf: (dir) => (dir.includes("market-server") ? 2n : 1n) } });
    assert.strictEqual((await distant.store.restore({ name: "one" })).reason, "DIFFERENT_DRIVE");
    assert.deepStrictEqual(fs.readdirSync(distant.saves).sort(), ["labels-local.json", "lock.json", "one"]);
    assert.strictEqual((await distant.store.save({ name: "two" })).ok, true);
    const small = await twoWorlds({ io: { freeBytes: () => 10 } });
    assert.strictEqual((await small.store.restore({ name: "one" })).reason, "NO_SPACE");
  },

  "local: a save returns to an installation that lost its world": async () => {
    const r = await twoWorlds();
    fs.rmSync(path.join(r.root, "_local"), { recursive: true });
    for (const suffix of ["", "-shm", "-journal"]) fs.rmSync(path.join(r.root, `${MARKET}${suffix}`));
    assert.strictEqual((await r.store.save({ name: "two" })).reason, "WORLD_MISSING");
    const done = await r.store.restore({ name: "one" });
    assert.deepStrictEqual([done.ok, done.save], [true, null]);
    assert.deepStrictEqual(r.world(), r.one);
  },

  "local: names, platform, plan and a second operation": async () => {
    const r = await twoWorlds();
    for (const name of ["One", "../x", "nul", "before-restore-1", "unfinished-1"]) {
      assert.strictEqual((await r.store.save({ name })).reason, "INVALID_NAME", name);
    }
    assert.strictEqual((await r.store.save({ name: "one" })).reason, "SAVE_EXISTS");
    assert.strictEqual((await r.store.restore({ name: "none" })).reason, "SAVE_MISSING");
    assert.strictEqual((await r.store.plan("new")).reason, "COMMAND_UNAVAILABLE");
    r.put("mods/outlands/evejs-launcher.mod.json", JSON.stringify({ version: "0.9.0" }));
    const plan = await r.store.plan("restore", "one");
    assert.deepStrictEqual([plan.ok, plan.save, plan.differences], [true, AUTO_SAVE, ["mod outlands 0.8.6 -> 0.9.0"]]);
    const inner = [];
    const done = await r.store.save({ name: "two", label: "Second" }, (p) => {
      if (p.phase === "copying" && inner.length === 0) inner.push(r.store.save({ name: "three" }), r.store.status());
    });
    const [second, during] = await Promise.all(inner);
    assert.deepStrictEqual([done.ok, second.reason, during.running], [true, "OPERATION_RUNNING", "unknown"]);
    assert.strictEqual((await r.store.describe({ name: "one", label: "Changed" })).ok, true);
    assert.deepStrictEqual((await r.store.list()).saves.map((s) => s.label), ["Changed", "Second"]);
    const linux = localRig(r.root, { platform: "linux" });
    for (const result of [await linux.store.save({ name: "three" }), await linux.store.restore({ name: "one" }),
      await linux.store.recover("back")]) assert.strictEqual(result.reason, "WINDOWS_ONLY");
    assert.strictEqual((await linux.store.list()).saves.length, 2);
  },

  "local: the place of the market is read from its settings, or refused": async () => {
    const read = (text) => marketPathIn(text);
    assert.strictEqual(read("[storage]\ndatabase_path = \"D:\\\\market\\\\m.sqlite\""), "D:\\market\\m.sqlite");
    assert.strictEqual(read("\uFEFF[ storage ]\r\ndatabase_path='D:\\a#b.sqlite' # x\r\n[logging]\r\n"), "D:\\a#b.sqlite");
    assert.strictEqual(read("[storage]\n# database_path = \"x\"\n"), null);
    for (const text of ["storage.database_path = \"x\"", "storage = { database_path = \"x\" }",
      "[storage]\ndatabase_path = \"\"\"x\"\"\"", "[storage]\ndatabase_path = \"a\"\ndatabase_path = \"b\"",
      "[\"storage\"]\ndatabase_path = \"x\"", "[storage]\n[a.b]\ndatabase_path = \"x\"",
      "[storage]\ndatabase_path = \"\""]) assert.throws(() => read(text), undefined, text);
    const r = await twoWorlds();
    r.put("externalservices/market-server/config/market-server.local.toml", "[storage]\ndatabase_path = 5\n");
    assert.strictEqual((await r.store.save({ name: "two" })).reason, "MARKET_CONFIG_UNREADABLE");
    r.put("externalservices/market-server/config/market-server.local.toml",
      "[storage]\ndatabase_path = '../../_local/mods/market.sqlite'\n");
    assert.strictEqual((await r.store.save({ name: "two" })).reason, "AMBIGUOUS_WORLD");
  },

  "local: a listening port is seen": async () => {
    const server = net.createServer();
    await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    const { port } = server.address();
    assert.strictEqual(await probePort(port), "busy");
    await new Promise((resolve) => { server.close(resolve); });
    assert.strictEqual(await probePort(port), "free");
  },
};

for (const [moment, dieAt] of [["the old world leaves", 12], ["the new one arrives", 30]]) {
  tests[`local: a process that dies while going back can go back again, begun when ${moment}`] = async () => {
    const before = await dieDuring(dieAt, (r) => r.store.restore({ name: "one" }));
    const deaths = await snapshotsDuring(before.root, (r) => r.store.recover("back"));
    for (const [i, root] of deaths.entries()) {
      const r = localRig(root);
      const last = await r.store.recover("back");
      assert.strictEqual(last.ok, true, `change ${i}: ${last.detail}`);
      assert.deepStrictEqual([r.world(), r.saved("one")], [before.two, before.one], `change ${i}`);
      assert.strictEqual((await r.store.status()).unfinished, null);
    }
    assert.ok(deaths.length > 10, `${deaths.length}`);
  };
}

const rowsIn = (file) => {
  const db = new DatabaseSync(file);
  try {
    return db.prepare("SELECT count(*) AS n FROM t").get().n;
  } finally {
    db.close();
  }
};

/** A market whose last rows are only in its -wal, as a killed server leaves it. */
function marketWithWal(r) {
  const file = path.join(r.root, MARKET);
  for (const suffix of ["", "-shm", "-journal"]) fs.rmSync(`${file}${suffix}`);
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE t (x); INSERT INTO t VALUES (1)");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO t VALUES (2), (3)");
  fs.copyFileSync(file, `${file}.kept`);
  fs.copyFileSync(`${file}-wal`, `${file}-wal.kept`);
  db.close();
  fs.renameSync(`${file}.kept`, file);
  fs.renameSync(`${file}-wal.kept`, `${file}-wal`);
  return file;
}

tests["local: a market that lost its last changes to another program is reported"] = async () => {
  for (const [direction, stranger] of [["back", true], ["back", false], ["retry", false]]) {
    let dead = false;
    const broken = await twoWorlds({ io: { rename: (from, to) => {
      dead = dead || (path.basename(from) === "market.sqlite-wal" && !from.includes(".staging-"));
      if (dead) throw new Error("process died");
      fs.renameSync(from, to);
    } } });
    const file = marketWithWal(broken);
    assert.strictEqual((await broken.store.restore({ name: "one" })).reason, "SWAP_UNDO_FAILED");
    assert.deepStrictEqual([fs.existsSync(file), fs.existsSync(`${file}-wal`)], [false, true]);
    if (stranger) {
      const db = new DatabaseSync(file);
      db.exec("PRAGMA journal_mode = WAL; CREATE TABLE s (x)");
      db.close();
      assert.strictEqual(fs.existsSync(`${file}-wal`), false);
    }
    const done = await localRig(broken.root).store.recover(direction);
    assert.deepStrictEqual([done.ok, done.warnings.map((w) => w.code)], [true, stranger ? ["MARKET_DATA_MISSING"] : []],
      done.detail);
    const old = direction === "back" ? file
      : path.join(broken.saves, AUTO_SAVE, "world", "market", "market.sqlite");
    assert.strictEqual(rowsIn(old), stranger ? 1 : 3);
  }
};

tests["local: a stranger in the place of the old market stops the swap, and the old world returns"] = async () => {
  for (const later of ["database and -wal", "-wal"]) {
    let created = false;
    const r = await twoWorlds({ io: { rename: (from, to) => {
      fs.renameSync(from, to);
      if (created || from !== path.join(r.root, MARKET)) return;
      created = true;
      if (later !== "-wal") r.put(MARKET, "stranger");
      r.put(`${MARKET}-wal`, "stranger wal");
    } } });
    r.put(`${MARKET}-wal`, "market two wal");
    const failed = await r.store.restore({ name: "one" });
    assert.deepStrictEqual([failed.reason, failed.worldIntact, failed.warnings.map((w) => w.code)],
      ["SWAP_FAILED", true, ["MARKET_DATA_MISSING"]], later);
    const { [`${MARKET}-wal`]: _lost, ...rest } = { ...r.two, [`${MARKET}-wal`]: "" };
    assert.deepStrictEqual(r.world(), rest);
    assertNothingLost(failed.partialFolder, ["stranger wal", ...Object.values(r.one)]);
    assert.strictEqual((await r.store.status()).unfinished, null);
    assert.strictEqual((await r.store.recover("back")).reason, "NOTHING_TO_RECOVER");
  }
};

if (process.platform === "win32") {
  tests["local: a database open in SQLite is locked, a closed one is free"] = async () => {
    const r = await twoWorlds();
    const file = path.join(r.root, "_local", "mods", "livingNewEden", "world.sqlite");
    fs.rmSync(file);
    const db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (x); INSERT INTO t VALUES (1)");
      assert.deepStrictEqual([probeLocked(file), probeLocked(`${file}-wal`)], ["busy", "busy"]);
      assert.strictEqual((await r.store.restore({ name: "one" })).reason, "WORLD_IN_USE");
      assert.strictEqual((await r.store.status()).running, "yes");
    } finally {
      db.close();
    }
    assert.strictEqual(probeLocked(file), "free");
    assert.strictEqual(probeLocked(`${file}-none`), "unknown");
    assert.strictEqual((await r.store.status()).running, "no");
  };
}

tests["local: the last changes of the market that vanish during a finished swap are reported"] = async () => {
  const r = await twoWorlds({ io: { rename: (from, to) => {
    fs.renameSync(from, to);
    if (from === path.join(r.root, MARKET)) fs.rmSync(`${from}-journal`);
  } } });
  const done = await r.store.restore({ name: "one" });
  assert.deepStrictEqual([done.ok, done.warnings.map((w) => w.code)], [true, ["MARKET_DATA_MISSING"]], done.detail);
  assert.deepStrictEqual(r.world(), r.one);
};

module.exports = { tests, MARKET, localRig, twoWorlds, snapshotsDuring };
