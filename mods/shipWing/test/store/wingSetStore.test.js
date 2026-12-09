"use strict";

const assert = require("node:assert");
const { createWingSetStore, WING_SETS_FILE_NAME } = require("../../lib/store/wingSetStore");

const FILE = `/data/mods/shipWing/${WING_SETS_FILE_NAME}`;
const CHAR = 90000001;
const HOST = 1000000400;

function fakeFs(files = new Map()) {
  const open = new Map();
  let fd = 0;
  return {
    files,
    readFileSync(file) {
      if (!files.has(file)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return files.get(file);
    },
    mkdirSync() {},
    openSync(file) {
      fd += 1;
      open.set(fd, { file, text: "" });
      return fd;
    },
    writeFileSync(handle, text) {
      open.get(handle).text = text;
    },
    fsyncSync() {},
    closeSync(handle) {
      const f = open.get(handle);
      files.set(f.file, f.text);
      open.delete(handle);
    },
    renameSync(from, to) {
      if (!files.has(from)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      files.set(to, files.get(from));
      files.delete(from);
    },
    readdirSync(dir) {
      return [...files.keys()].filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1));
    },
    unlinkSync(file) {
      if (!files.delete(file)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    },
  };
}

function hostText(nextId, names) {
  return JSON.stringify({ schemaVersion: 1, pilots: { [CHAR]: { [HOST]: { active: null, nextId, usedAtMs: 5,
    sets: names.map((name, i) => ({ id: `w${i + 1}`, name, ships: [] })) } } } });
}

function make(fs, limits = {}) {
  let clock = 1000;
  return createWingSetStore({ filePath: FILE, fs, now: () => (limits.fixedNow || (clock += 1)),
    maxPilots: 2, maxHostsPerPilot: 2, maxSetsPerHost: 3, maxShipsPerSet: 3, nameMaxChars: 8, ...limits });
}

module.exports = ({ test }) => {
  test("WSS1 wings survive flush and reload per pilot and host; the least recently used host is evicted; "
    + "a new pilot above the limit is refused", () => {
    const fs = fakeFs();
    const a = make(fs);
    assert.deepStrictEqual(a.load(), { ok: true, dropped: 0, readOnly: false });
    assert.deepStrictEqual(a.create(CHAR, HOST, "Alpha"), { ok: true, id: "w1", name: "Alpha", persisted: true });
    assert.deepStrictEqual(a.create(CHAR, HOST, ""), { ok: true, id: "w2", name: "Wing1", persisted: true });
    assert.strictEqual(a.assign(CHAR, HOST, "w1", [501, 502], true, new Set([501, 502])).changed, 2);
    assert.strictEqual(a.use(CHAR, HOST, "w1").active, "w1");
    assert.strictEqual(fs.files.has(FILE), false, "no write per change");
    assert.deepStrictEqual(a.flush(), { ok: true, written: true });
    assert.deepStrictEqual(a.flush(), { ok: true, written: false });

    const b = make(fs);
    assert.strictEqual(b.load().dropped, 0);
    const host = b.hostOf(CHAR, HOST);
    assert.strictEqual(host.active, "w1");
    assert.strictEqual(host.nextId, 3);
    assert.deepStrictEqual(host.sets, [{ id: "w1", name: "Alpha", ships: [501, 502] },
      { id: "w2", name: "Wing1", ships: [] }]);
    host.sets[0].ships.push(999);
    assert.deepStrictEqual(b.hostOf(CHAR, HOST).sets[0].ships, [501, 502], "hostOf returns a copy");

    assert.strictEqual(b.create(CHAR, HOST + 1, "B").ok, true);
    assert.strictEqual(b.use(CHAR, HOST, null).ok, true);
    assert.strictEqual(b.create(CHAR, HOST + 2, "C").ok, true);
    assert.strictEqual(b.hostOf(CHAR, HOST + 1), null, "least recently used host dropped");
    assert.notStrictEqual(b.hostOf(CHAR, HOST), null);
    assert.strictEqual(b.stats().counters["wingSets.store.host.evicted"], 1);

    assert.strictEqual(b.create(CHAR + 1, HOST, "D").ok, true);
    assert.deepStrictEqual(b.create(CHAR + 2, HOST, "E"), { ok: false, reason: "PILOTS_FULL" });
    assert.deepStrictEqual(b.create(0, HOST, "E"), { ok: false, reason: "NO_HOST" });
  });

  test("WSS2 a corrupt or future-version file is moved to .corrupt-<ms> byte for byte and the next flush writes "
    + "a fresh file", () => {
    for (const [text, reason] of [["{not json", "bad_json"],
      [JSON.stringify({ schemaVersion: 99, pilots: {} }), "future_version"]]) {
      const fs = fakeFs();
      fs.files.set(FILE, text);
      const store = make(fs, { fixedNow: 777 });
      const loaded = store.load();
      assert.strictEqual(loaded.recovered.reason, reason);
      assert.strictEqual(loaded.recovered.movedTo, `${FILE}.corrupt-777`);
      assert.strictEqual(fs.files.get(`${FILE}.corrupt-777`), text);
      assert.strictEqual(fs.files.has(FILE), false);
      assert.strictEqual(store.stats().counters["wingSets.store.load.corrupt"], 1);
      assert.strictEqual(store.create(CHAR, HOST, "Alpha").ok, true);
      assert.deepStrictEqual(store.flush(), { ok: true, written: true });
      assert.strictEqual(JSON.parse(fs.files.get(FILE)).pilots[CHAR][HOST].sets[0].name, "Alpha");
      assert.strictEqual(fs.files.get(`${FILE}.corrupt-777`), text);
    }
  });

  test("WSS3 names, limits and membership: taken, reserved, invalid, sets full, ships outside the bay skipped, "
    + "a full wing frees ships no longer in the bay once, deleting the active wing clears it", () => {
    const store = make(fakeFs());
    store.load();
    assert.strictEqual(store.create(CHAR, HOST, "Alpha").ok, true);
    assert.deepStrictEqual(store.create(CHAR, HOST, "alpha"), { ok: false, reason: "NAME_TAKEN" });
    assert.deepStrictEqual(store.create(CHAR, HOST, "All"), { ok: false, reason: "NAME_RESERVED" });
    assert.deepStrictEqual(store.create(CHAR, HOST, "two words"), { ok: false, reason: "NAME_INVALID" });
    assert.deepStrictEqual(store.create(CHAR, HOST, "TooLongName"), { ok: false, reason: "NAME_INVALID" });
    assert.strictEqual(store.create(CHAR, HOST, "Beta").ok, true);
    assert.strictEqual(store.create(CHAR, HOST, "Gamma").ok, true);
    assert.deepStrictEqual(store.create(CHAR, HOST, "Delta"), { ok: false, reason: "SETS_FULL" });
    assert.deepStrictEqual(store.rename(CHAR, HOST, "w2", "Alpha"), { ok: false, reason: "NAME_TAKEN" });
    assert.strictEqual(store.rename(CHAR, HOST, "w2", "Bravo").name, "Bravo");

    const added = store.assign(CHAR, HOST, "w1", [501, 502, 503, 900], true, new Set([501, 502, 503]));
    assert.deepStrictEqual([added.ok, added.changed, added.skipped], [true, 3, 1]);
    const full = store.assign(CHAR, HOST, "w1", [504], true, new Set([501, 502, 503, 504]));
    assert.deepStrictEqual([full.ok, full.reason, full.changed], [false, "SET_FULL", 0]);
    const purged = store.assign(CHAR, HOST, "w1", [504], true, new Set([502, 503, 504]));
    assert.deepStrictEqual([purged.ok, purged.changed], [true, 1]);
    assert.deepStrictEqual(store.hostOf(CHAR, HOST).sets[0].ships, [502, 503, 504]);
    assert.strictEqual(store.assign(CHAR, HOST, "w1", [503, 777], false).changed, 1);

    assert.strictEqual(store.use(CHAR, HOST, "w1").active, "w1");
    assert.deepStrictEqual(store.use(CHAR, HOST, "w9"), { ok: false, reason: "SET_NOT_FOUND" });
    assert.strictEqual(store.remove(CHAR, HOST, "w1").active, null);
    assert.strictEqual(store.hostOf(CHAR, HOST).active, null);
    assert.strictEqual(store.create(CHAR, HOST, "Delta").id, "w4", "ids are never reused");
    assert.strictEqual(store.create(CHAR, HOST + 1, "").name, "Wing1");
    assert.strictEqual(store.create(CHAR, HOST + 1, null).name, "Wing2");
    store.flush();
    assert.strictEqual(store.rename(CHAR, HOST, "w4", "Delta").ok, true);
    assert.strictEqual(store.use(CHAR, HOST, null).ok, true);
    assert.strictEqual(store.assign(CHAR, HOST, "w4", [], true).changed, 0);
    assert.strictEqual(store.isDirty(), false, "a call without a change does not mark the file dirty");
  });

  test("WSS4 a lowered limit drops the wing only after the original file is copied to .dropped-<ms>; a failed "
    + "copy leaves the file untouched and the store read-only", () => {
    const text = JSON.stringify({ schemaVersion: 1, pilots: { [CHAR]: { [HOST]: { active: "w1", nextId: 2,
      usedAtMs: 5, sets: [{ id: "w1", name: "AlphaBravoCharlieDel", ships: [501] }] } } } });
    const fs = fakeFs();
    fs.files.set(FILE, text);
    const store = make(fs, { fixedNow: 888 });
    assert.deepStrictEqual(store.load(), { ok: true, dropped: 1, backup: `${FILE}.dropped-888`, readOnly: false });
    assert.strictEqual(fs.files.get(`${FILE}.dropped-888`), text);
    assert.deepStrictEqual(store.flush(), { ok: true, written: true });
    assert.deepStrictEqual(JSON.parse(fs.files.get(FILE)).pilots[CHAR][HOST].sets, []);
    assert.strictEqual(fs.files.get(`${FILE}.dropped-888`), text);

    const broken = fakeFs();
    broken.files.set(FILE, text);
    const rename = broken.renameSync;
    broken.renameSync = (from, to) => {
      if (to.includes(".dropped-")) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      rename(from, to);
    };
    const locked = make(broken, { fixedNow: 888 });
    assert.deepStrictEqual(locked.load(), { ok: true, dropped: 1, backup: null, readOnly: true });
    assert.strictEqual(locked.create(CHAR, HOST, "Beta").persisted, false);
    assert.deepStrictEqual(locked.flush(), { ok: false, reason: "READ_ONLY" });
    assert.strictEqual(broken.files.get(FILE), text);
    assert.strictEqual(locked.stats().counters["wingSets.store.backup.failed"], 1);
  });

  test("WSS5 backups: the same content reuses its copy, only the newest keepBackups copies stay, a failed write "
    + "removes its temp file, a repaired nextId alone is rewritten without a copy", () => {
    const over = hostText(9, ["A", "B", "C", "D"]);
    const fs = fakeFs();
    fs.files.set(`${FILE}.dropped-100`, "old1");
    fs.files.set(`${FILE}.dropped-200`, "old2");
    fs.files.set(`${FILE}.dropped-300`, over);
    fs.files.set(`${FILE}.corrupt-50`, "kept");
    fs.files.set(FILE, over);
    const same = make(fs, { fixedNow: 888, keepBackups: 2 });
    assert.deepStrictEqual(same.load(), { ok: true, dropped: 1, backup: `${FILE}.dropped-300`, readOnly: false });
    assert.strictEqual(fs.files.has(`${FILE}.dropped-888`), false, "no second copy of the same content");
    assert.strictEqual(same.isDirty(), true);

    fs.files.set(FILE, hostText(9, ["A", "B", "C", "E"]));
    assert.strictEqual(make(fs, { fixedNow: 999, keepBackups: 2 }).load().backup, `${FILE}.dropped-999`);
    assert.deepStrictEqual([...fs.files.keys()].filter((f) => f.includes(".dropped-")).sort(),
      [`${FILE}.dropped-300`, `${FILE}.dropped-999`]);
    assert.strictEqual(fs.files.get(`${FILE}.corrupt-50`), "kept");

    const failing = fakeFs();
    failing.writeFileSync = () => { throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }); };
    const store = make(failing);
    store.load();
    store.create(CHAR, HOST, "Alpha");
    assert.deepStrictEqual(store.flush(), { ok: false, reason: "WRITE_FAILED" });
    assert.deepStrictEqual([...failing.files.keys()], [], "no temp file left behind");

    const repaired = fakeFs();
    repaired.files.set(FILE, hostText(1, ["A", "B"]));
    const fixed = make(repaired, { fixedNow: 777 });
    assert.deepStrictEqual(fixed.load(), { ok: true, dropped: 0, readOnly: false });
    assert.strictEqual(fixed.stats().counters["wingSets.store.entry.dropped"], 0);
    assert.deepStrictEqual(fixed.flush(), { ok: true, written: true });
    assert.strictEqual(JSON.parse(repaired.files.get(FILE)).pilots[CHAR][HOST].nextId, 3);
    assert.deepStrictEqual([...repaired.files.keys()], [FILE]);
  });
};
