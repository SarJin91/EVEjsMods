"use strict";

const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const loader = require("../../loader");
const { DEFAULTS } = require("../../config");

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const CLIENT_FILE = path.join(__dirname, "..", "..", loader.CLIENT_SOURCE_REL);
const HARNESS_FILE = path.join(__dirname, "neocomHarness.py");
const PYTHON27_CANDIDATES = Object.freeze([
  process.env.BPR_PYTHON27,
  path.join(REPO_ROOT, "tools", ".elysian-suite", "runtime", "python27", "python.exe"),
  path.join(REPO_ROOT, "_local", "customTypes-client", "python", "python27", "python.exe"),
  "python2.7",
  "python2",
].filter((candidate) => typeof candidate === "string" && candidate !== ""));
const COMPILE_CHECK = "import sys; compile(open(sys.argv[1]).read(), sys.argv[1], 'exec'); print('compiled')";

function findPython27() {
  for (const candidate of PYTHON27_CANDIDATES) {
    if (path.isAbsolute(candidate) && !fs.existsSync(candidate)) continue;
    const probe = childProcess.spawnSync(candidate, ["-c", "import sys; print('%d.%d' % sys.version_info[:2])"],
      { encoding: "utf8", timeout: 10000 });
    if (!probe.error && probe.status === 0 && probe.stdout.trim() === "2.7") return candidate;
  }
  return null;
}

module.exports = ({ test }) => {
  test("client source is python 2.7", () => {
    const source = fs.readFileSync(CLIENT_FILE, "utf8").replace(/\r\n/g, "\n");
    assert.match(source, /^[\x00-\x7f]*$/, "ASCII only");
    assert.equal(source.includes("\t"), false, "no tabs");
    assert.doesNotMatch(source, /\bnonlocal\b/);
    assert.doesNotMatch(source, /print\(\s*f["']/);
    assert.doesNotMatch(source, /(^|[^\w.])f["'][^"'\n]*\{/m);
    assert.doesNotMatch(source, /\bprint\([^)\n]*,/);
    assert.match(source, /BUILDS = \(3396210, 3724492\)/);
    assert.match(source, /print\('BPR_UI:DELIVERED:build=%s' % _bpr_owner\.build\)/);

    const python = findPython27();
    if (python === null) return { skip: "Python 2.7 not found - static checks only" };
    const compiled = childProcess.spawnSync(python, ["-c", COMPILE_CHECK, CLIENT_FILE],
      { encoding: "utf8", timeout: 20000 });
    assert.equal(compiled.status, 0, `${compiled.stdout}\n${compiled.stderr}`);
    assert.equal(compiled.stdout.trim(), "compiled");
    return undefined;
  });

  test("neocom setting shapes both client payloads", () => {
    const source = fs.readFileSync(CLIENT_FILE, "utf8");
    assert.match(source, /^ {4}NEOCOM_BUTTON = True\r?$/m);
    const decoded = (built) => [built.payload, built.limited].map((payload) => {
      assert.equal(payload.ok, true, JSON.stringify(payload));
      assert.ok(payload.bytes <= DEFAULTS.maxClientPayloadBytes, `payload ${payload.bytes} bytes`);
      return zlib.inflateSync(Buffer.from(payload.encoded, "base64")).toString("ascii");
    });
    for (const text of decoded(loader.buildClientPayloads(source, { ...DEFAULTS }))) {
      assert.match(text, /^ {4}NEOCOM_BUTTON = True\r?$/m);
    }
    for (const text of decoded(loader.buildClientPayloads(source, { ...DEFAULTS, clientNeocomEnabled: false }))) {
      assert.match(text, /^ {4}NEOCOM_BUTTON = False\r?$/m);
      assert.doesNotMatch(text, /NEOCOM_BUTTON = True/);
    }
    const analysisOff = loader.buildClientPayloads(source, { ...DEFAULTS, analysisEnabled: false,
      clientNeocomEnabled: false });
    assert.equal(analysisOff.payload, analysisOff.limited);
    assert.match(decoded(analysisOff)[0], /^ {4}ANALYSIS_MENU = False\r?$/m);
    assert.match(source, /^ {4}CODEX_POLL_MS = 5000\r?$/m);
    const polled = loader.buildClientPayloads(source, { ...DEFAULTS, codexPollMs: 12000 });
    for (const text of decoded(polled)) {
      assert.match(text, /^ {4}CODEX_POLL_MS = 12000\r?$/m);
    }
    assert.notEqual(polled.payload, polled.limited);
    for (const text of decoded(loader.buildClientPayloads(source, { ...DEFAULTS }))) {
      assert.match(text, /^ {4}LAB_MENU = True\r?$/m);
    }
    for (const text of decoded(loader.buildClientPayloads(source, { ...DEFAULTS, labEnabled: false }))) {
      assert.match(text, /^ {4}LAB_MENU = False\r?$/m);
    }
  });

  test("client source has the tree tab within the payload budget", () => {
    const source = fs.readFileSync(CLIENT_FILE, "utf8");
    const tabs = source.match(/CODEX_TABS = \(([\s\S]*?)\)\r?\n/)[1].match(/\('(\w+)', '[^']+'\)/g);
    assert.equal(tabs[tabs.length - 1], "('tree', 'Tree')");
    const constant = (name) => Number(source.match(new RegExp(`^ {4}${name} = \\(?(\\d+)`, "m"))[1]);
    assert.ok(tabs.length * (constant("CODEX_TAB_W") + 2) <= constant("CODEX_MIN_SIZE"),
      "tab bar fits the minimum window width");
    for (const text of ["'GetTree', self.tree_root", "'Show tree'", "'Open lab'", "TREE_INDENT", "'Raw material'",
      "'see above'", "'more...'", "'Scan/Loot'", "'Loot (mod)'", "'No path'"]) {
      assert.ok(source.includes(text), text);
    }
    const built = loader.buildClientPayloads(source, { ...DEFAULTS });
    assert.ok(built.payload.bytes <= DEFAULTS.maxClientPayloadBytes, `payload ${built.payload.bytes} bytes`);
  });

  test("client knows LOCKED state, Requires line and tree blocks marker", () => {
    const source = fs.readFileSync(CLIENT_FILE, "utf8");
    for (const name of ["CODEX_STATE_TEXT", "CODEX_BPO_TEXT", "CODEX_STATE_COLOR", "CODEX_CLAIM_TEXT"]) {
      const block = source.match(new RegExp(`^ {4}${name} = \\{[\\s\\S]*?\\}\\)?\\r?$`, "m"));
      assert.ok(block && block[0].includes("'LOCKED':"), name);
    }
    for (const text of ["row.get('locked')", "'Requires: %s'", "_bpr_get(reply, 'blockers'", "row.get('blocks')",
      "'needs %d%%' % _bpr_int(row.get('need'))", "'Locked by %d parts'", "(starter or state == 'READY')"]) {
      assert.ok(source.includes(text), text);
    }
  });

  test("codex rows and tree detail show points over threshold beside the percent", () => {
    const source = fs.readFileSync(CLIENT_FILE, "utf8");
    assert.ok(source.includes("'%d / %d  %d%%' % (_bpr_int(row.get('points')), _bpr_int(row.get('threshold')), pct)"));
    assert.ok(source.includes("shown = _bpr_points(row, pct)"));
    assert.ok(source.includes("'%d / %d points  (%d%%)' % (points, _bpr_int(row.get('threshold')), pct)"));
  });

  test("neocom button registers once and is removed on dispose", () => {
    const python = findPython27();
    if (python === null) return { skip: "Python 2.7 not found" };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bpr-neocom-"));
    try {
      const source = fs.readFileSync(CLIENT_FILE, "utf8");
      const onFile = path.join(dir, "on.py");
      const offFile = path.join(dir, "off.py");
      fs.writeFileSync(onFile, source);
      fs.writeFileSync(offFile, loader.applyClientSettings(source, { analysisEnabled: true,
        clientNeocomEnabled: false }));
      const pollFile = path.join(dir, "poll.py");
      fs.writeFileSync(pollFile, loader.applyClientSettings(source, { analysisEnabled: true, codexPollMs: 12000 }));
      const run = childProcess.spawnSync(python, [HARNESS_FILE, onFile, offFile, pollFile],
        { encoding: "utf8", timeout: 30000 });
      assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
      const line = run.stdout.split(/\r?\n/).find((text) => text.startsWith("RESULT:"));
      assert.ok(line, run.stdout);
      const out = JSON.parse(line.slice("RESULT:".length));
      assert.deepEqual(out.first, [1, true, true, ["BPR_UI:NEOCOM:ok"], 41, "blueprintresearch",
        "res:/UI/Texture/WindowIcons/industry.png", false, "blueprintResearchCodex1", true]);
      assert.deepEqual(out.close, [true, true, 0, true], "closing the window keeps the fixed node");
      assert.deepEqual(out.again, [1, true, true, false], "second delivery replaces the button");
      assert.deepEqual(out.session, [1, true, true, true], "character change rebuilds one button");
      assert.deepEqual(out.poll, [5000, 7000], "codex poll defaults to the source constant");
      assert.deepEqual(out.pollServer, [12000, 7000], "codex opened from neocom uses the server poll");
      assert.deepEqual(out.click, [[null], false, true, [["click"]]],
        "click opens, click on an open codex goes to the vendor button");
      assert.deepEqual(out.clickFallback, [true, null], "vendor click failure closes the codex");
      const reinstalled = (why) => [[5000, 5000], false, [`BPR_UI:NEOCOM:reinstall:${why}`, "BPR_UI:NEOCOM:ok"]];
      assert.deepEqual(out.watchReset, [...reinstalled("extension"), 1, true, true, true],
        "a reset extension list gets a fresh extension within one interval");
      assert.deepEqual(out.watchService, [...reinstalled("service"), 1, true, true, 1],
        "a new neocom service gets the button");
      assert.deepEqual(out.watchBare, [[5000, 5000], false, [], 1, true, true],
        "a neocom without the extension list is left alone");
      assert.deepEqual(out.watchTaken, [[5000, 5000], false, [], 1, true], "a foreign class under the id is kept");
      assert.deepEqual(out.watchDispose, [[5000], true, [], 0, false], "dispose ends the watcher");
      assert.deepEqual(out.disposed, [0, false, true], "disconnect removes only the own entry");
      assert.deepEqual(out.taken, [["BPR_UI:NEOCOM:ID_TAKEN"], 0, true]);
      assert.deepEqual(out.takenDispose, [true, true], "a foreign class under the id is kept");
      assert.deepEqual(out.missing, [["BPR_UI:NEOCOM:missing"], 0, false]);
      assert.deepEqual(out.off, [[], 0, false, 0]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    return undefined;
  });
};
