"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const GATE_DIR = path.join(__dirname, "..", "..", "..", "..", "tools", "gate");
const { readDeferred, writeDeferred, updateLedger, rotationSlice, clearFiles, emptyLedger, MAX_LATE_FAILS } = require(path.join(GATE_DIR, "deferred.js"));

const T0 = "2026-12-18T10:00:00.000Z";
const T1 = "2026-12-18T11:00:00.000Z";
const NOW = "2026-12-19T09:00:00.000Z";

function ledgerWith(files, lateFails = []) {
  return { ...emptyLedger(), files, lateFails };
}

module.exports = ({ test }) => {
  test("updateLedger keeps since, drops passed files and records late fails of rotated files", () => {
    const ledger = ledgerWith({
      "./old.test.js": { since: T0, reason: "beyond-hub", cause: "a.js" },
      "./pass.test.js": { since: T0, reason: "budget", cause: "lneBudgetSec" },
      "./late.test.js": { since: T1, reason: "hub-additive", cause: "config.js" },
      "./main.test.js": { since: T1, reason: "beyond-hub", cause: "b.js" },
      "./flaky.test.js": { since: T1, reason: "beyond-hub", cause: "b.js" },
    });
    const r = updateLedger(ledger, {
      deferred: [
        { key: "./old.test.js", reason: "hub-key", cause: "c.js" },
        { key: "./new.test.js", reason: "budget", cause: "lneBudgetSec" },
      ],
      ran: ["./pass.test.js", "./late.test.js", "./main.test.js", "./flaky.test.js", "./other.test.js"],
      failed: ["./late.test.js", "./main.test.js"],
      unclear: ["./flaky.test.js"],
      rotated: ["./pass.test.js", "./late.test.js"],
      nowIso: NOW,
    });
    assert.deepStrictEqual(r.ledger.files, {
      "./old.test.js": { since: T0, reason: "hub-key", cause: "c.js" },
      "./late.test.js": { since: T1, reason: "hub-additive", cause: "config.js" },
      "./main.test.js": { since: T1, reason: "beyond-hub", cause: "b.js" },
      "./flaky.test.js": { since: T1, reason: "beyond-hub", cause: "b.js" },
      "./new.test.js": { since: NOW, reason: "budget", cause: "lneBudgetSec" },
    });
    assert.deepStrictEqual(r.lateFails, ["./late.test.js"]);
    assert.deepStrictEqual(r.ledger.lateFails, [{ key: "./late.test.js", since: T1, at: NOW }]);
    assert.deepStrictEqual(ledger.files["./pass.test.js"].since, T0);

    const full = ledgerWith({}, Array.from({ length: MAX_LATE_FAILS }, (_, i) => ({ key: `./f${i}.test.js`, since: T0, at: T1 })));
    const capped = updateLedger(full, { ran: ["./late.test.js"], failed: ["./late.test.js"], rotated: ["./late.test.js"], nowIso: NOW });
    assert.strictEqual(capped.ledger.lateFails.length, MAX_LATE_FAILS);
    assert.strictEqual(capped.ledger.lateFails[MAX_LATE_FAILS - 1].key, "./late.test.js");
    assert.strictEqual(capped.ledger.lateFails[0].key, "./f1.test.js");

    const cleared = clearFiles(r.ledger);
    assert.deepStrictEqual(cleared.files, {});
    assert.deepStrictEqual(cleared.lateFails, r.ledger.lateFails);
  });

  test("rotationSlice takes the oldest registered files outside the run up to the slice", () => {
    const testFiles = ["./a.test.js", "./b.test.js", "./c.test.js", "./d.test.js", "./e.test.js", "./gone.test.js"];
    const ledger = ledgerWith({
      "./e.test.js": { since: T0 },
      "./c.test.js": { since: T0 },
      "./a.test.js": { since: T1 },
      "./b.test.js": { since: T0 },
      "./d.test.js": { since: NOW },
      "./missing.test.js": { since: T0 },
    });
    const times = { "./a.test.js": 4000, "./b.test.js": 4000, "./c.test.js": 4000, "./d.test.js": 4000, "./e.test.js": 4000 };
    const opts = { run: ["./b.test.js"], times, workers: 2, wallFactor: 1, testFiles };
    assert.deepStrictEqual(rotationSlice(ledger, { ...opts, sliceSec: 6 }), ["./c.test.js", "./e.test.js", "./a.test.js"]);
    assert.deepStrictEqual(rotationSlice(ledger, { ...opts, sliceSec: 5 }), ["./c.test.js", "./e.test.js"]);
    assert.deepStrictEqual(rotationSlice(ledger, { ...opts, sliceSec: 5, wallFactor: 2 }), ["./c.test.js"]);
    assert.deepStrictEqual(rotationSlice(ledger, { ...opts, sliceSec: 0.5 }), ["./c.test.js"]);
    assert.deepStrictEqual(rotationSlice(ledger, { ...opts, sliceSec: 0 }), []);
    assert.deepStrictEqual(rotationSlice(ledger, { ...opts, sliceSec: 6, times: {} }), ["./c.test.js"]);
  });

  test("a corrupt or missing ledger reads as empty and a written one reads back", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lne-deferred-"));
    try {
      assert.deepStrictEqual(readDeferred(dir), { ok: false, reason: "MISSING", ledger: emptyLedger() });
      fs.writeFileSync(path.join(dir, "deferred.json"), "{ not json");
      assert.deepStrictEqual(readDeferred(dir), { ok: false, reason: "CORRUPT", ledger: emptyLedger() });
      fs.writeFileSync(path.join(dir, "deferred.json"), JSON.stringify({ ...emptyLedger(), files: { "./a.test.js": { reason: "budget" } } }));
      assert.strictEqual(readDeferred(dir).reason, "CORRUPT");
      fs.writeFileSync(path.join(dir, "deferred.json"), JSON.stringify({ ...emptyLedger(), schema: 2 }));
      assert.strictEqual(readDeferred(dir).reason, "CORRUPT");

      const ledger = ledgerWith({ "./a.test.js": { since: T0, reason: "budget", cause: "lneBudgetSec" } }, [{ key: "./b.test.js", since: T0, at: T1 }]);
      assert.deepStrictEqual(writeDeferred(dir, ledger), { ok: true });
      assert.deepStrictEqual(readDeferred(dir), { ok: true, ledger });
      assert.deepStrictEqual(fs.readdirSync(dir), ["deferred.json"]);

      fs.rmSync(path.join(dir, "deferred.json"));
      fs.mkdirSync(path.join(dir, "deferred.json"));
      const busy = readDeferred(dir);
      assert.strictEqual(busy.ok, false);
      assert.strictEqual(busy.reason, "IO_FAILED");
      assert.deepStrictEqual(busy.ledger, emptyLedger());
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
};
