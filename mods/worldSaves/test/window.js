"use strict";

const assert = require("node:assert");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const { EventEmitter } = require("node:events");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const vm = require("node:vm");
const { createController } = require("../lib/controller");
const { startServer } = require("../lib/server");
const { chooseMode, findDockerWorld, findLocalWorld, createChoices } = require("../lib/detect");
const { openBrowser, openWindow } = require("../lib/window");
const { TEXTS, translate, codeText } = require("../ui/i18n");
const { write, tempRoot, rig, twoWorlds } = require("./rig");

const MOD = path.join(__dirname, "..");
const CONFIG = {
  worldVolume: "evejs-data", freeSpaceReserveBytes: 10,
  window: { quickCheckMs: 4000, measureMs: 300000, failedMeasureMs: 10000, detectTimeoutMs: 1000, idleExitMs: 1000 },
};
const VERSIONS = { commit: "c1", evejs: "1.0", mods: { outlands: "0.8.6" } };
const settle = () => new Promise((resolve) => { setImmediate(resolve); });

async function settled(count = 20) {
  for (let i = 0; i < count; i += 1) await settle();
}

/** A store that remembers its calls. Long work ends when the test says so. */
function fakeStore({ running = "no", docker = true } = {}) {
  const self = {
    calls: [], running, result: { ok: true, warnings: [] }, cancelPhases: ["checking", "copying"], progress: null,
    signal: null, end: null,
    async status({ quick = false } = {}) {
      self.calls.push(quick ? "quick" : "status");
      const base = { ok: true, location: "here", exists: true, running: self.running,
        runningReason: self.running === "yes" ? "SERVER_RUNNING" : null, runningDetail: null };
      return quick ? base : { ...base, bytes: 100, freeBytes: 1000, versions: VERSIONS, unfinished: null };
    },
    async list() {
      self.calls.push("list");
      const save = { label: "", kind: "manual", createdAt: null, bytes: 1, files: 1, versions: VERSIONS, interrupted: false };
      return { ok: true, saves: [{ ...save, name: "one", usable: true, reason: null },
        { ...save, name: "broken", usable: false, reason: "SAVE_INCOMPLETE" }] };
    },
    async plan(...args) {
      self.calls.push(["plan", ...args]);
      return { ok: true, warnings: [] };
    },
    async planNew() {
      self.calls.push("planNew");
      return { ok: true, warnings: [], markets: ["none"], missing: ["rust"], needs: {} };
    },
    async describe(args) {
      self.calls.push(["describe", args]);
      return { ok: true, warnings: [] };
    },
  };
  const long = (name) => (...args) => {
    self.calls.push([name, args[0]]);
    [self.progress, self.signal] = args.slice(-2);
    return new Promise((resolve) => { self.end = () => resolve(self.result); });
  };
  for (const name of ["save", "restore", "recover", "startNew", "remove"]) self[name] = long(name);
  if (docker) {
    self.stopServer = long("stopServer");
    self.startServer = async () => {
      self.calls.push("startServer");
      return self.started || { ok: true, warnings: [] };
    };
  }
  self.changes = () => self.calls.filter((call) => !["quick", "status", "list"].includes(call));
  return self;
}

async function windowRig({ mode = "docker", facts = { docker: "yes", local: false }, remembered = {}, ...options } = {}) {
  const self = {
    time: 1e12, choices: { ...remembered }, docker: fakeStore(options.docker),
    local: fakeStore({ docker: false, ...options.local }),
  };
  self.options = {
    stores: { docker: self.docker, local: self.local }, config: CONFIG, now: () => self.time, launcher: () => "local",
    choices: { read: () => self.choices, write: (change) => { Object.assign(self.choices, change); return true; } },
    findWorlds: async () => facts,
  };
  self.controller = createController(self.options);
  self.state = async () => {
    self.controller.state();
    await settled();
    return self.controller.state();
  };
  if (mode) {
    await self.state();
    assert.strictEqual((await self.state()).mode, mode);
    self.docker.calls.length = 0;
    self.local.calls.length = 0;
  }
  return self;
}

function send(origin, { method = "GET", target = "/api/state", headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const { hostname, port } = new URL(origin);
    const req = http.request({ hostname, port, method, path: target, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (chunk) => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

async function withServer(r, work) {
  const server = await startServer({ controller: r.controller });
  const token = server.url.split("#t=")[1];
  const good = { "X-World-Saves-Token": token, Origin: server.origin, "Content-Type": "application/json" };
  try {
    await work({ server, good, post: (action, body, headers = good) => send(server.origin,
      { method: "POST", target: `/api/${action}`, headers, body: JSON.stringify(body) }) });
  } finally {
    await server.close();
  }
}

const tests = {
  "window: a request that is not from the page starts nothing": async () => {
    const r = await windowRig();
    await withServer(r, async ({ server, good, post }) => {
      const without = (name) => Object.fromEntries(Object.entries(good).filter(([key]) => key !== name));
      const body = { mode: "docker", label: "x" };
      const token = good["X-World-Saves-Token"];
      const attempts = [
        [403, without("X-World-Saves-Token")],
        [403, { ...good, "X-World-Saves-Token": "x".repeat(token.length) }],
        [403, { ...good, "X-World-Saves-Token": `${token}x` }],
        [403, { ...good, Origin: "http://evil.example" }],
        [403, { ...good, Origin: "null" }],
        [403, { ...good, Origin: server.origin.replace("127.0.0.1", "localhost") }],
        [403, without("Origin")],
        [403, { ...good, Host: "evil.example" }],
        [403, { ...good, Host: server.origin.replace("http://127.0.0.1", "localhost") }],
        [415, { ...good, "Content-Type": "text/plain" }],
        [415, without("Content-Type")],
      ];
      for (const [status, headers] of attempts) {
        const refused = await post("save", body, headers);
        assert.strictEqual(refused.status, status, JSON.stringify(headers));
        assert.strictEqual(JSON.parse(refused.text).ok, false);
      }
      for (const [status, request] of [
        [403, { method: "OPTIONS", target: "/api/save", headers: good }],
        [403, { method: "PUT", target: "/api/save", headers: good, body: "{}" }],
        [405, { target: "/api/save", headers: good }],
        [405, { method: "POST", target: "/api/state", headers: good, body: "{}" }],
        [405, { method: "POST", target: "/", headers: good, body: "{}" }],
        [403, { target: "/api/state" }],
        [403, { target: "/", headers: { Host: "evil.example" } }],
        [404, { target: "/../worldSaves.js" }],
        [404, { target: "/%2e%2e/worldSaves.js" }],
        [404, { target: "/..\\worldSaves.js" }],
        [404, { target: "/api/constructor", headers: good }],
      ]) {
        const refused = await send(server.origin, request);
        assert.strictEqual(refused.status, status, `${request.method || "GET"} ${request.target}`);
        assert.ok(!Object.keys(refused.headers).some((name) => name.startsWith("access-control")));
      }
      const large = await post("save", { ...body, label: "x".repeat(5000) });
      assert.strictEqual(large.status, 413);
      const chunked = await new Promise((resolve, reject) => {
        const { port } = new URL(server.origin);
        const req = http.request({ port, hostname: "127.0.0.1", method: "POST", path: "/api/save", headers: good },
          (res) => { res.resume(); resolve(res.statusCode); });
        req.on("error", reject);
        req.write(`{"mode":"docker","label":"${"x".repeat(3000)}`);
        req.end(`${"x".repeat(3000)}"}`);
      });
      assert.strictEqual(chunked, 400);
      assert.deepStrictEqual([r.docker.calls, r.local.calls], [[], []]);

      assert.strictEqual((await post("save", body)).status, 200);
      await settled();
      assert.strictEqual(r.docker.changes()[0][0], "save");
      r.docker.end();
    });
  },

  "window: the page comes without a token and may load nothing from elsewhere": async () => {
    const r = await windowRig();
    await withServer(r, async ({ server }) => {
      for (const target of ["/", "/app.css", "/app.js", "/i18n.js"]) {
        const page = await send(server.origin, { target });
        assert.strictEqual(page.status, 200);
        assert.ok(!page.text.includes(server.url.split("#t=")[1]));
        assert.strictEqual(page.headers["content-security-policy"], "default-src 'none'; script-src 'self'; "
          + "style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
        assert.deepStrictEqual([page.headers["x-content-type-options"], page.headers["referrer-policy"]],
          ["nosniff", "no-referrer"]);
      }
      assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/#t=[\w-]{43}$/);
    });
  },

  "window: a restore needs consent and a usable save of the list; a second operation gets 409": async () => {
    const r = await windowRig();
    await withServer(r, async ({ post }) => {
      const restore = { mode: "docker", name: "one", confirm: true };
      for (const [status, reason, body] of [
        [400, "CONFIRMATION_MISSING", { ...restore, confirm: undefined }],
        [400, "CONFIRMATION_MISSING", { ...restore, confirm: false }],
        [400, "BAD_REQUEST", { ...restore, confirm: "true" }],
        [400, "BAD_REQUEST", { ...restore, path: "C:\\" }],
        [400, "BAD_REQUEST", ["one"]],
        [200, "SAVE_MISSING", { ...restore, name: "../one" }],
        [200, "SAVE_MISSING", { ...restore, name: "constructor" }],
        [200, "SAVE_NOT_USABLE", { ...restore, name: "broken" }],
        [200, "MODE_CHANGED", { ...restore, mode: "local" }],
      ]) {
        const refused = await post("restore", body);
        assert.deepStrictEqual([refused.status, JSON.parse(refused.text).reason], [status, reason]);
      }
      assert.deepStrictEqual(r.docker.changes(), []);
      assert.strictEqual((await post("restore", restore)).status, 200);
      for (const [action, body] of [["restore", restore], ["save", { mode: "docker", label: "" }],
        ["recover", { mode: "docker", direction: "back", confirm: true }], ["mode", { mode: "local" }],
        ["plan", { mode: "docker", command: "restore", name: "one" }],
        ["server", { mode: "docker", action: "start" }], ["describe", { mode: "docker", name: "one", label: "x" }]]) {
        const second = await post(action, body);
        assert.deepStrictEqual([second.status, JSON.parse(second.text).reason], [409, "BUSY"], action);
      }
      await settled();
      assert.deepStrictEqual(r.docker.changes(), [["restore", { name: "one" }]]);
      r.docker.end();
      await settled();
      assert.deepStrictEqual([(await r.state()).operation, (await r.state()).last.ok], [null, true]);
    });
  },

  "window: the world is chosen by what exists, the last choice and what runs": async () => {
    const both = { docker: "yes", local: true };
    const table = [
      [{ docker: "yes", local: false }, "docker"],
      [{ docker: "yes", local: false, remembered: "local" }, "docker"],
      [{ docker: "no", local: true }, "local"],
      [{ docker: "no", local: true, remembered: "docker" }, "local"],
      [{ docker: "unavailable", local: true }, "local"],
      [{ docker: "unavailable", local: true, remembered: "docker" }, "docker"],
      [{ docker: "no", local: false }, null],
      [{ docker: "unavailable", local: false }, null],
      [{ ...both, remembered: "local", running: { docker: true } }, "local"],
      [{ ...both, remembered: "docker" }, "docker"],
      [{ ...both, remembered: "elsewhere", running: { local: true } }, "local"],
      [{ ...both, running: { docker: true, local: false } }, "docker"],
    ];
    for (const [facts, mode] of table) {
      assert.deepStrictEqual(chooseMode(facts), { mode, ask: false, preferred: null }, JSON.stringify(facts));
    }
    for (const [facts, preferred] of [[both, "docker"], [{ ...both, launcher: "local" }, "local"],
      [{ ...both, running: { docker: true, local: true }, launcher: "docker" }, "docker"]]) {
      assert.deepStrictEqual(chooseMode(facts), { mode: null, ask: true, preferred });
    }

    const r = await windowRig({ mode: null, facts: both });
    const asked = await r.state();
    assert.deepStrictEqual([asked.mode, asked.ask, asked.preferred], [null, true, "local"]);
    assert.strictEqual((await r.controller.handle("mode", { mode: "local" })).ok, true);
    assert.deepStrictEqual([(await r.state()).mode, r.choices], ["local", { mode: "local" }]);
    const runs = await windowRig({ facts: both, mode: "local", local: { running: "yes" } });
    assert.deepStrictEqual([runs.choices, (await runs.state()).guessed], [{ mode: "local" }, false]);

    const quiet = await windowRig({ facts: { docker: "unavailable", local: true }, mode: "local" });
    assert.deepStrictEqual([quiet.choices, (await quiet.state()).guessed], [{}, true]);
    assert.strictEqual((await quiet.controller.handle("mode", { mode: "local" })).ok, true);
    assert.deepStrictEqual([quiet.choices, (await quiet.state()).guessed], [{ mode: "local" }, false]);
  },

  "window: a new world and a deletion need consent and the world that was shown": async () => {
    const r = await windowRig();
    await withServer(r, async ({ post }) => {
      const create = { mode: "docker", market: "jita", keepSettings: false, confirm: true };
      const remove = { mode: "docker", name: "one", typed: "one" };
      for (const [status, reason, action, body] of [
        [400, "CONFIRMATION_MISSING", "create", { ...create, confirm: undefined }],
        [400, "BAD_REQUEST", "create", { ...create, market: "v3" }],
        [400, "BAD_REQUEST", "create", { ...create, market: undefined }],
        [200, "MODE_CHANGED", "create", { ...create, mode: "local" }],
        [200, "MODE_CHANGED", "remove", { ...remove, mode: "local" }],
        [400, "NAME_MISMATCH", "remove", { ...remove, typed: "One" }],
        [400, "NAME_MISMATCH", "remove", { ...remove, typed: "" }],
        [400, "BAD_REQUEST", "remove", { ...remove, typed: undefined }],
        [200, "SAVE_MISSING", "remove", { ...remove, name: "two", typed: "two" }],
        [400, "CONFIRMATION_MISSING", "recover", { mode: "docker", direction: "back" }],
        [400, "CONFIRMATION_MISSING", "recover", { mode: "docker", direction: "retry", confirm: false }],
        [200, "INVALID_LABEL", "save", { mode: "docker", label: "x".repeat(121) }],
      ]) {
        const refused = await post(action, body);
        assert.deepStrictEqual([refused.status, JSON.parse(refused.text).reason], [status, reason], JSON.stringify(body));
      }
      assert.deepStrictEqual([r.docker.changes(), r.local.calls], [[], []]);

      const plan = JSON.parse((await post("plan", { mode: "docker", command: "new" })).text);
      assert.deepStrictEqual(plan.markets, ["none"]);
      assert.strictEqual((await post("create", create)).status, 200);
      await settled();
      r.docker.progress({ phase: "building", step: "market", line: "reading", stepNumber: 2, stepCount: 3 });
      assert.strictEqual((await post("remove", remove)).status, 409);
      const { operation } = await r.state();
      assert.deepStrictEqual([operation.phase, operation.build, operation.cancellable],
        ["building", { step: "market", line: "reading", number: 2, count: 3 }, false]);
      r.docker.result = { ok: false, reason: "BUILD_FAILED", worldIntact: false, step: "market" };
      r.docker.end();
      await settled();
      const failed = await r.state();
      assert.deepStrictEqual([failed.last.mode, failed.last.type, failed.last.step, failed.worldBroken],
        ["docker", "new", "market", true]);
      const started = await r.controller.handle("server", { mode: "docker", action: "start" });
      assert.strictEqual(started.reason, "UNFINISHED_OPERATION");
      r.docker.result = { ok: true, warnings: [] };
      assert.strictEqual((await post("remove", remove)).status, 200);
      await settled();
      r.docker.end();
      await settled();
      assert.strictEqual((await r.state()).worldBroken, true, "deleting a save does not repair the world");
      assert.deepStrictEqual(r.docker.changes(),
        ["planNew", ["startNew", { market: "jita", keepSettings: false }], ["remove", { name: "one" }]]);
      assert.deepStrictEqual(r.local.calls, []);
    });
  },

  "window: an operation that waits for a silent store is cancelled at once and never begins": async () => {
    const r = await windowRig();
    const { status } = r.docker;
    let go = null;
    r.docker.status = () => new Promise((resolve) => { go = () => resolve(status()); });
    r.time += 1e9;
    r.controller.state();
    await settled();
    await r.controller.handle("save", { mode: "docker", label: "" });
    await settled();
    assert.strictEqual((await r.controller.handle("cancel", {})).ok, true);
    await settled();
    const { operation, last } = r.controller.state();
    assert.deepStrictEqual([operation, last.reason, last.worldIntact], [null, "CANCELLED", true]);
    r.docker.status = status;
    go();
    await settled();
    assert.deepStrictEqual(r.docker.changes(), []);
  },

  "window: a plan waits for its turn, and a lost store is asked again only after a while": async () => {
    const r = await windowRig();
    const { status } = r.docker;
    let go = null;
    r.docker.status = () => new Promise((resolve) => { go = () => resolve(status()); });
    r.time += 1e9;
    r.controller.state();
    await settled();
    const plan = r.controller.handle("plan", { mode: "docker", command: "new" });
    await settled();
    assert.deepStrictEqual(r.docker.changes(), []);
    go();
    assert.strictEqual((await plan).ok, true);
    assert.deepStrictEqual(r.docker.changes(), ["planNew"]);

    r.docker.status = async () => {
      r.docker.calls.push("lost");
      return { ok: false, reason: "DOCKER_UNAVAILABLE", detail: null };
    };
    r.time += 4000;
    assert.strictEqual((await r.state()).problem.reason, "DOCKER_UNAVAILABLE");
    r.docker.calls.length = 0;
    r.time += CONFIG.window.failedMeasureMs - 1;
    await r.state();
    assert.deepStrictEqual(r.docker.calls, []);
    r.time += 1;
    await r.state();
    assert.deepStrictEqual(r.docker.calls, ["lost", "list"]);
  },

  "window: the program listens only on this computer, stays for an operation and ends when nobody asks": async () => {
    const open = async (work) => {
      const root = tempRoot();
      write(root, "server/index.js", "");
      const self = {
        time: 1e12, lines: [], docker: fakeStore(), signals: new EventEmitter(), tick: null, url: null, ended: false,
      };
      const closed = openWindow({
        root, config: CONFIG, env: {}, open: (url) => { self.url = url; }, write: (line) => self.lines.push(line),
        stores: { docker: self.docker, local: fakeStore({ docker: false }) },
        findWorlds: async () => ({ docker: "yes", local: false }), now: () => self.time,
        clock: { start: (tick) => { self.tick = tick; return 1; }, stop: () => {} }, signals: self.signals,
      }).then((code) => { self.ended = true; return code; });
      while (!self.tick) await settle();
      const { origin, hash } = new URL(self.url);
      const headers = { "X-World-Saves-Token": hash.slice(3), Origin: origin, "Content-Type": "application/json" };
      self.ask = async (action, body) => JSON.parse((await send(origin, body
        ? { method: "POST", target: `/api/${action}`, headers, body: JSON.stringify(body) }
        : { target: `/api/${action}`, headers })).text);
      self.started = async () => {
        while ((await self.ask("state")).mode !== "docker") await settle();
        assert.strictEqual((await self.ask("save", { mode: "docker", label: "" })).ok, true);
        while (self.docker.changes().length === 0) await settle();
      };
      await work(self);
      assert.strictEqual(await closed, 0);
      assert.strictEqual(self.signals.listenerCount("SIGINT"), 0);
      return self.lines;
    };
    const { idleExitMs } = CONFIG.window;

    await open(async (self) => {
      self.time += idleExitMs - 1;
      self.tick();
      await settled();
      assert.strictEqual(self.ended, false);
      await self.started();
      self.time += idleExitMs * 10;
      self.tick();
      await settled();
      assert.strictEqual(self.ended, false);
      self.docker.end();
      await settled();
      self.tick();
      await settled();
      assert.strictEqual(self.ended, false, "the time is counted from the end of the operation");
      self.time += idleExitMs;
      self.tick();
    });

    const lines = await open(async (self) => {
      for (const phase of ["copying", "building"]) {
        await self.started();
        self.docker.progress({ phase });
        self.signals.emit("SIGINT");
        await settled();
        assert.strictEqual(self.ended, false, `the first Ctrl+C during ${phase}`);
        assert.strictEqual(self.docker.signal.aborted, phase === "copying");
        self.docker.end();
        self.docker.calls.length = 0;
        while ((await self.ask("state")).operation) await settle();
      }
      self.signals.emit("SIGINT");
    });
    const known = (key) => lines.some((line) => [TEXTS.en[key], TEXTS.pl[key]].includes(line));
    assert.ok(known("consoleCancelling") && known("consoleBuilding") && known("consoleClosed"), lines.join("\n"));

    const twice = await open(async (self) => {
      await self.started();
      self.docker.progress({ phase: "swapping" });
      self.signals.emit("SIGINT");
      await settled();
      assert.strictEqual(self.ended, false);
      self.signals.emit("SIGINT");
    });
    assert.ok([TEXTS.en.consoleBusy, TEXTS.pl.consoleBusy].some((line) => twice.includes(line)));
    const nothing = () => assert.fail("nothing may open");
    assert.strictEqual(await openWindow({ root: tempRoot(), config: CONFIG, env: {}, open: nothing, write: () => {} }), 2);
  },

  "window: nothing but this computer can connect": async () => {
    const r = await windowRig();
    const listened = [];
    const { listen } = net.Server.prototype;
    net.Server.prototype.listen = function spy(...args) {
      listened.push(args);
      return listen.apply(this, args);
    };
    try {
      await withServer(r, async () => {});
    } finally {
      net.Server.prototype.listen = listen;
    }
    assert.strictEqual(listened.length, 1);
    assert.ok(listened[0].includes("127.0.0.1") || listened[0][0].host === "127.0.0.1", JSON.stringify(listened[0]));
  },

  "window: the worlds are found in the list of volumes and in the folder": async () => {
    const root = tempRoot();
    const docker = (status, stdout) => findDockerWorld({ config: CONFIG, exec: async (cmd, args) => {
      assert.deepStrictEqual([cmd, args.slice(0, 2)], ["docker", ["volume", "ls"]]);
      return { status, stdout, stderr: "" };
    } });
    assert.deepStrictEqual([await docker(0, "x\r\nevejs-data\r\n"), await docker(0, "evejs-data-2\n"),
      await docker(1, ""), await docker(null, "")], ["yes", "no", "unavailable", "unavailable"]);
    assert.strictEqual(findLocalWorld({ root, env: {} }), false);
    const choices = createChoices(root);
    assert.deepStrictEqual([choices.read(), choices.write({ mode: "local" }), choices.write({ language: "pl" })],
      [{}, true, true]);
    assert.deepStrictEqual([choices.read().mode, choices.read().language], ["local", "pl"]);
    write(root, "_backup/world-saves/window.json", "{broken");
    assert.deepStrictEqual(choices.read(), {});
    write(root, "_backup/world-saves/operation.json", "{}");
    assert.strictEqual(findLocalWorld({ root, env: {} }), true);
    const other = tempRoot();
    write(other, "_local/gameStore/gamestore.sqlite", "x");
    assert.strictEqual(findLocalWorld({ root: other, env: {} }), true);
  },

  "window: only a step that the store can stop is cancelled, and no later one": async () => {
    const r = await windowRig();
    await r.controller.handle("restore", { mode: "docker", name: "one", confirm: true });
    await settled();
    r.docker.progress({ phase: "copying", doneBytes: 5, totalBytes: 10 });
    r.time += 1500;
    const { operation } = r.controller.state();
    assert.deepStrictEqual([operation.phase, operation.doneBytes, operation.phaseMs, operation.cancellable],
      ["copying", 5, 1500, true]);
    r.docker.progress({ phase: "swapping", doneBytes: 0, totalBytes: 0 });
    r.docker.progress({ phase: "checking", doneBytes: 0, totalBytes: 0 });
    assert.strictEqual((await r.controller.handle("cancel", {})).reason, "CANNOT_CANCEL");
    assert.strictEqual(r.docker.signal.aborted, false);
    r.docker.end();
    await settled();
    await r.controller.handle("save", { mode: "docker", label: "text" });
    await settled();
    assert.strictEqual((await r.controller.handle("cancel", {})).ok, true);
    assert.deepStrictEqual([r.docker.signal.aborted, r.controller.state().operation.cancelled], [true, true]);
    r.docker.result = { ok: false, reason: "CANCELLED", worldIntact: true, partialVolume: "v" };
    r.docker.end();
    await settled();
    const { last } = r.controller.state();
    assert.deepStrictEqual([last.type, last.reason, last.worldIntact, last.cancelled], ["save", "CANCELLED", true, true]);
  },

  "window: the server starts afterwards only for a whole world, and stops only with consent": async () => {
    const stop = { mode: "docker", action: "stop" };
    for (const [result, starts] of [[{ ok: true, warnings: [] }, true],
      [{ ok: false, reason: "SWAP_FAILED", worldIntact: true }, true],
      [{ ok: false, reason: "NO_RESULT", worldIntact: false }, false]]) {
      const r = await windowRig({ docker: { running: "yes" } });
      assert.strictEqual(r.controller.state().serverWasRunning, true);
      assert.strictEqual((await r.controller.handle("server", stop)).reason, "CONFIRMATION_MISSING");
      assert.deepStrictEqual(r.docker.changes(), []);
      assert.strictEqual((await r.controller.handle("server", { ...stop, confirm: true })).ok, true);
      await settled();
      r.docker.running = "no";
      r.docker.end();
      await settled();
      const idle = r.controller.state();
      assert.deepStrictEqual([idle.world.running, idle.serverWasRunning], ["no", true]);
      r.docker.result = result;
      await r.controller.handle("restore", { mode: "docker", name: "one", confirm: true, startAfter: true });
      await settled();
      r.docker.end();
      await settled();
      assert.strictEqual(r.docker.calls.includes("startServer"), starts, JSON.stringify(result));
      assert.strictEqual(r.controller.state().last.serverStarted, starts ? true : undefined);
      if (starts) continue;
      const start = { mode: "docker", action: "start" };
      assert.strictEqual((await r.controller.handle("server", start)).reason, "UNFINISHED_OPERATION");
      assert.strictEqual(r.controller.state().worldBroken, true);
      r.docker.result = { ok: true, warnings: [] };
      await r.controller.handle("restore", { mode: "docker", name: "one", confirm: true });
      await settled();
      r.docker.end();
      await settled();
      assert.strictEqual((await r.controller.handle("server", start)).ok, true);
      await settled();
    }
    const r = await windowRig();
    r.docker.started = { ok: false, reason: "CONTAINERS_MISSING", detail: "init" };
    await r.controller.handle("save", { mode: "docker", label: "", startAfter: true });
    await settled();
    r.docker.end();
    await settled();
    const { last } = r.controller.state();
    assert.deepStrictEqual([last.ok, last.warnings[0].code, last.warnings[0].reason],
      [true, "SERVER_NOT_STARTED", "CONTAINERS_MISSING"]);
    const local = await windowRig({ mode: "local", facts: { docker: "no", local: true } });
    assert.strictEqual((await local.controller.handle("server", { mode: "local", action: "stop", confirm: true })).reason,
      "COMMAND_UNAVAILABLE");
  },

  "window: the world is measured rarely, and never during an operation": async () => {
    const r = await windowRig();
    for (let i = 0; i < 5; i += 1) await r.state();
    assert.deepStrictEqual(r.docker.calls, []);
    r.time += 4000;
    await r.state();
    assert.deepStrictEqual(r.docker.calls, ["quick"]);
    r.docker.running = "yes";
    r.time += 4000;
    await r.state();
    assert.deepStrictEqual(r.docker.calls, ["quick", "quick", "status", "list"]);
    r.docker.running = "no";
    await r.controller.handle("save", { mode: "docker", label: "" });
    await settled();
    r.docker.calls.length = 0;
    r.time += 1e9;
    await r.state();
    assert.deepStrictEqual(r.docker.calls, []);
    r.docker.end();
    await settled();
    assert.deepStrictEqual(r.docker.calls, ["status", "list"]);
  },

  "window: an operation waits for a measurement in progress": async () => {
    const r = await windowRig();
    const { status } = r.docker;
    let go = null;
    r.docker.status = () => new Promise((resolve) => { go = () => resolve(status()); });
    r.time += 1e9;
    r.controller.state();
    await settled();
    assert.strictEqual((await r.controller.handle("save", { mode: "docker", label: "" })).ok, true);
    await settled();
    assert.deepStrictEqual(r.docker.changes(), []);
    r.docker.status = status;
    go();
    await settled();
    assert.strictEqual(r.docker.changes()[0][0], "save");
    r.docker.end();
  },

  "window: the server is stopped and started by exact commands": async () => {
    const r = await twoWorlds();
    const compose = path.join(r.root, "compose.yaml");
    assert.strictEqual((await r.store.stopServer()).ok, true);
    assert.deepStrictEqual(r.commands, [["compose", "-f", compose, "stop", "server", "market"]]);
    r.commands.length = 0;
    assert.deepStrictEqual([(await r.store.status()).market, (await r.store.startServer()).reason, r.commands],
      [false, "MARKET_MISSING", []]);
    write(r.dirOf("evejs-data"), "market/market.sqlite", "market");
    assert.strictEqual((await r.store.status()).market, true);
    r.onRun = (operation) => { if (operation === "status") r.users = "someone-else"; };
    assert.deepStrictEqual([(await r.store.startServer()).reason, r.commands], ["WORLD_IN_USE", []]);
    Object.assign(r, { onRun: null, users: "" });
    const slow = r.open({ exec: (cmd, args, options) => (args.includes("up") && options.timeoutMs > 0
      ? { status: null, stdout: "", stderr: "", timedOut: true } : r.options.deps.exec(cmd, args, options)) });
    assert.strictEqual((await slow.startServer()).reason, "SERVER_START_TIMED_OUT");
    assert.strictEqual((await r.store.startServer()).ok, true);
    const start = ["compose", "-f", compose, "up", "-d", "--no-recreate", "--no-build", "server", "market"];
    assert.deepStrictEqual(r.commands, [start]);

    r.commands.length = 0;
    r.states = "server exited\nmarket exited";
    assert.strictEqual((await r.store.startServer()).reason, "CONTAINERS_MISSING");
    r.states = null;
    assert.strictEqual((await r.store.startServer()).reason, "SERVER_STATE_UNKNOWN");
    r.states = "init exited\nserver exited\nmarket exited";
    r.users = "someone-else";
    assert.strictEqual((await r.store.startServer()).reason, "WORLD_IN_USE");
    r.users = "";
    const world = r.dirOf("evejs-data");
    fs.mkdirSync(path.join(world, ".season-out-20261217000000"));
    fs.renameSync(path.join(world, "gameStore"), path.join(world, ".season-out-20261217000000", "gameStore"));
    assert.strictEqual((await r.store.startServer()).reason, "UNFINISHED_OPERATION");
    assert.deepStrictEqual(r.commands, []);
    const failing = rig();
    failing.commandStatus = 1;
    assert.deepStrictEqual([(await failing.store.stopServer()).reason, (await failing.store.startServer()).reason],
      ["SERVER_STOP_FAILED", "SERVER_START_FAILED"]);
  },

  "window: a quick look at Docker starts no container": async () => {
    const r = await twoWorlds();
    r.states = "server running";
    const quick = await r.store.status({ quick: true });
    assert.deepStrictEqual([quick.ok, quick.running, quick.runningReason], [true, "yes", "SERVER_RUNNING"]);
    assert.deepStrictEqual(r.calls, ["volume ls", "compose ps"]);
  },

  "window: both languages have every text, also for every code of the program": () => {
    const marks = (text) => (text.match(/\{\w+\}/g) || []).sort();
    assert.deepStrictEqual(Object.keys(TEXTS.en), Object.keys(TEXTS.pl));
    for (const [key, text] of Object.entries(TEXTS.en)) {
      assert.ok(text && TEXTS.pl[key], key);
      assert.deepStrictEqual(marks(text), marks(TEXTS.pl[key]), key);
    }
    const codes = new Set();
    for (const name of fs.readdirSync(path.join(MOD, "lib"))) {
      const source = fs.readFileSync(path.join(MOD, "lib", name), "utf8");
      for (const [, code] of source.matchAll(/"([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|BUSY|CANCELLED)"/g)) codes.add(code);
    }
    for (const setting of ["EVEJS_DATA_ROOT", "EVEJS_GAMESTORE_DATA_DIR", "EVEJS_CLIENT_RECORDS_ROOT",
      "EVEJS_DATABASE_CLIENT_ROOT", "EVEJS_CLIENT_PATH"]) codes.delete(setting);
    const internal = ["SWAPPING", "COMMITTED"];
    const missing = [...codes].filter((code) => !Object.hasOwn(TEXTS.en, code) && !internal.includes(code));
    assert.deepStrictEqual([missing, codes.size > 50], [[], true]);
    assert.strictEqual(codeText("pl", "NEVER_HEARD_OF"), TEXTS.pl.GENERAL);
    assert.strictEqual(codeText("en", undefined), TEXTS.en.GENERAL);
    assert.strictEqual(translate("en", "amount", { a: "$&", b: 2 }), "$& of 2");
  },

  "window: the page uses only texts that exist and nothing that its policy forbids": () => {
    const app = fs.readFileSync(path.join(MOD, "ui", "app.js"), "utf8");
    const html = fs.readFileSync(path.join(MOD, "ui", "index.html"), "utf8");
    assert.ok(new vm.Script(app));
    const used = [...app.matchAll(/\bt\("(\w+)"/g)].map(([, key]) => key);
    assert.deepStrictEqual(used.filter((key) => !Object.hasOwn(TEXTS.en, key)), []);
    const quoted = new Set([...app.matchAll(/"(\w+)"/g)].map(([, word]) => word));
    const server = fs.readFileSync(path.join(MOD, "lib", "window.js"), "utf8");
    for (const [, word] of server.matchAll(/"(console\w+)"/g)) quoted.add(word);
    const built = ["backQuestion", "retryQuestion"];
    const unused = Object.keys(TEXTS.en).filter((key) => /^[a-z]/.test(key) && !quoted.has(key) && !built.includes(key));
    assert.deepStrictEqual(unused, []);
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|style:/.test(app));
    assert.ok(!/<script>|<style|style=|\son\w+=|https?:/.test(html));
  },

  "window: the browser is opened without a shell": () => {
    const seen = [];
    const spawn = (...args) => {
      seen.push(args);
      return { on: () => {}, unref: () => {} };
    };
    const url = "http://127.0.0.1:1/#t=a";
    for (const platform of ["win32", "darwin", "linux"]) openBrowser(url, { platform, spawn });
    assert.deepStrictEqual(seen.map(([command, args]) => [command, args.at(-1)]),
      [["rundll32.exe", url], ["open", url], ["xdg-open", url]]);
    assert.ok(seen.every(([, , options]) => options.shell === false));
  },
};

if (process.platform === "win32") {
  tests["window: WorldSaves.bat starts from a folder with special characters or says what to install"] = () => {
    const dir = path.join(tempRoot(), "x & (y) 100% !z");
    fs.mkdirSync(dir);
    const bat = path.join(dir, "WorldSaves.bat");
    fs.copyFileSync(path.join(MOD, "WorldSaves.bat"), bat);
    assert.ok(!/[^\r]\n/.test(fs.readFileSync(bat, "latin1")), "line ends must be CRLF");
    write(dir, "worldSaves.js", "console.log('started', __dirname, process.argv.slice(2)); process.exitCode = "
      + "Number(process.env.STUB_EXIT || 0);");
    write(dir, "old.js", "if (process.execArgv.includes('-e')) process.exit(1);");
    const start = (env) => childProcess.spawnSync(process.env.ComSpec, ["/d", "/s", "/c", `""${bat}""`], {
      cwd: dir, encoding: "latin1", windowsVerbatimArguments: true, stdio: ["ignore", "pipe", "pipe"],
      env: { SystemRoot: process.env.SystemRoot, ProgramFiles: dir, PATH: "", ...env },
    });
    const PATH = path.dirname(process.execPath);
    const good = start({ PATH });
    assert.deepStrictEqual([good.status, good.stdout.trim()], [0, `started ${dir} [ 'ui' ]`], good.stderr);
    assert.strictEqual(start({ PATH, STUB_EXIT: "1" }).status, 1);
    const none = start({});
    assert.strictEqual(none.status, 1);
    assert.ok(none.stdout.includes("not installed") && none.stdout.includes("nie jest zainstalowany"));
    assert.ok(none.stdout.includes("https://nodejs.org") && !none.stdout.includes("started"), none.stdout);
    const old = start({ PATH, NODE_OPTIONS: "--require ./old.js" });
    assert.strictEqual(old.status, 1);
    assert.ok(old.stdout.includes("too old") && old.stdout.includes("za stary"), `${old.stdout}${old.stderr}`);
  };
}

module.exports = { tests, send, settled, windowRig };
