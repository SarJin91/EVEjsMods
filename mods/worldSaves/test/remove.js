"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { STAMP, write, contentOf, tempRoot, twoWorlds: dockerWorlds } = require("./rig");
const { twoWorlds } = require("./local");

const namesOf = async (r) => (await r.store.list()).saves.map((save) => save.name);

const tests = {
  "delete in Docker: one exact volume, after every check": async () => {
    const r = await dockerWorlds();
    assert.strictEqual((await r.store.save({ name: "two", label: "Second" })).ok, true);
    r.states = "server running";
    r.calls.length = 0;
    const done = await r.store.remove({ name: "two" });
    assert.deepStrictEqual([done.ok, r.removed, await namesOf(r)], [true, ["evejs-season-two"], ["one"]], done.detail);
    assert.deepStrictEqual(r.calls.slice(-5, -2), ["volume inspect", "ps -a", "volume rm"]);
    const labels = JSON.parse(fs.readFileSync(path.join(r.root, "_backup", "world-saves", "labels.json"), "utf8"));
    assert.deepStrictEqual([labels.labels, r.world()], [{}, r.two]);
  },

  "delete in Docker: what is refused removes nothing": async () => {
    const interrupt = (r) => fs.mkdirSync(path.join(r.dirOf("evejs-data"), `.season-out-${STAMP}`));
    const cases = [
      ["LAST_SAVE", "one", (r) => fs.rmSync(r.dirOf("evejs-season-two"), { recursive: true })],
      ["LAST_SAVE", "one", (r) => fs.rmSync(path.join(r.dirOf("evejs-season-two"), "season.json"))],
      ["LAST_SAVE", "one", (r) => {
        const file = path.join(r.dirOf("evejs-season-two"), "season.json");
        const meta = JSON.parse(fs.readFileSync(file, "utf8"));
        fs.writeFileSync(file, JSON.stringify({ ...meta, interrupted: true }));
      }],
      ["SAVE_MISSING", "three", () => {}],
      ["INVALID_NAME", "../evejs-data", () => {}],
      ["INVALID_NAME", "one evejs-data", () => {}],
      ["INVALID_NAME", "-f", () => {}],
      ["INVALID_NAME", undefined, () => {}],
      ["NOT_A_SAVE", "one", (r) => { r.labels["evejs-season-one"] = ""; }],
      ["NOT_A_SAVE", "one", (r) => { r.labels["evejs-season-one"] = "two"; }],
      ["SAVE_IN_USE", "one", (r) => { r.saveUsers = "somebody"; }],
      ["OPERATION_RUNNING", "one", (r) => { r.users = "evejs-world-saves-agent"; }],
      ["UNFINISHED_OPERATION", "one", interrupt],
      ["UNFINISHED_OPERATION", "one", (r) => write(r.root, "_backup/world-saves/operation-docker.json", "{}")],
      ["DOCKER_UNAVAILABLE", "one", (r) => { r.silent = (args) => args[1] === "inspect"; }],
      ["DOCKER_UNAVAILABLE", "one", (r) => { r.silent = (args) => args[0] === "volume"; }],
    ];
    for (const [i, [reason, name, prepare]] of cases.entries()) {
      const r = await dockerWorlds();
      assert.strictEqual((await r.store.save({ name: "two" })).ok, true);
      prepare(r);
      const volumes = r.volumes();
      assert.strictEqual((await r.store.remove({ name })).reason, reason, `case ${i}`);
      assert.deepStrictEqual([r.removed, r.volumes()], [undefined, volumes], `case ${i}`);
    }
    const r = await dockerWorlds();
    fs.mkdirSync(r.dirOf("evejs-season-partial"));
    assert.strictEqual((await r.store.remove({ name: "partial" })).ok, true);
  },

  "delete without Docker: one folder, its description, and nothing else": async () => {
    const r = await twoWorlds();
    assert.strictEqual((await r.store.save({ name: "two", label: "Second" })).ok, true);
    const before = r.saved("one");
    assert.strictEqual((await r.store.remove({ name: "two" })).ok, true);
    assert.deepStrictEqual(fs.readdirSync(r.saves).sort(), ["labels-local.json", "lock.json", "one"]);
    assert.deepStrictEqual([r.saved("one"), r.world()], [before, r.two]);
    const labels = JSON.parse(fs.readFileSync(path.join(r.saves, "labels-local.json"), "utf8"));
    assert.deepStrictEqual(labels.labels, { one: "First" });
    write(r.saves, `.staging-${STAMP}/world/x`, "copy");
    const shown = (await r.store.list()).saves.find((save) => save.name.startsWith(".staging-"));
    assert.strictEqual(shown.reason, "LEFTOVER_COPY");
    assert.strictEqual((await r.store.remove({ name: shown.name })).ok, true);
    assert.deepStrictEqual(await namesOf(r), ["one"]);
  },

  "delete without Docker: what is refused removes nothing": async () => {
    const cases = [
      ["LAST_SAVE", "one", (r) => fs.rmSync(path.join(r.saves, "two"), { recursive: true })],
      ["LAST_SAVE", "one", (r) => fs.rmSync(path.join(r.saves, "two", "save.json"))],
      ["SAVE_MISSING", "three", () => {}],
      ["INVALID_NAME", "..", () => {}],
      ["INVALID_NAME", "one/world", () => {}],
      ["INVALID_NAME", "../../_local", () => {}],
      ["INVALID_NAME", "One", () => {}],
      ["INVALID_NAME", undefined, () => {}],
      ["NOT_A_SAVE", "file", (r) => write(r.saves, "file", "x")],
      ["OPERATION_UNREADABLE", "one", (r) => write(r.saves, "operation.json", "{")],
    ];
    for (const [i, [reason, name, prepare]] of cases.entries()) {
      const r = await twoWorlds();
      assert.strictEqual((await r.store.save({ name: "two" })).ok, true);
      prepare(r);
      const content = () => ({ ...contentOf(r.root), "_backup/world-saves/lock.json": "" });
      const before = content();
      assert.strictEqual((await r.store.remove({ name })).reason, reason, `case ${i}`);
      assert.deepStrictEqual(content(), before, `case ${i}`);
    }
  },

  "delete without Docker: a link in the folder of saves is refused and its target stays": async () => {
    const r = await twoWorlds();
    const elsewhere = tempRoot();
    fs.cpSync(path.join(r.saves, "one"), elsewhere, { recursive: true });
    const before = contentOf(elsewhere);
    for (const name of ["linked", ".deleting-linked"]) {
      fs.symlinkSync(elsewhere, path.join(r.saves, name), "junction");
      assert.strictEqual((await r.store.remove({ name })).reason, "NOT_A_SAVE", name);
      assert.ok(fs.lstatSync(path.join(r.saves, name)).isSymbolicLink());
    }
    assert.strictEqual((await r.store.save({ name: "two" })).ok, true);
    fs.symlinkSync(elsewhere, path.join(r.saves, "two", "world", "inside"), "junction");
    assert.strictEqual((await r.store.remove({ name: "two" })).ok, true);
    assert.deepStrictEqual(contentOf(elsewhere), before);
  },

  "delete without Docker: an interrupted one is shown and can be finished": async () => {
    let held = true;
    const r = await twoWorlds({ io: { remove: async (dir) => {
      fs.rmSync(path.join(dir, "save.json"), { force: true });
      if (held) throw Object.assign(new Error("held"), { code: "EBUSY" });
      fs.rmSync(dir, { recursive: true });
    } } });
    assert.strictEqual((await r.store.save({ name: "two" })).ok, true);
    assert.strictEqual((await r.store.remove({ name: "two" })).reason, "DELETE_FAILED");
    const left = (await r.store.list()).saves.find((save) => save.name === ".deleting-two");
    assert.deepStrictEqual([left.usable, left.reason], [false, "DELETE_UNFINISHED"]);
    assert.strictEqual((await r.store.remove({ name: "one" })).reason, "LAST_SAVE");
    held = false;
    assert.strictEqual((await r.store.remove({ name: ".deleting-two" })).ok, true);
    assert.deepStrictEqual(await namesOf(r), ["one"]);
  },
};

module.exports = tests;
