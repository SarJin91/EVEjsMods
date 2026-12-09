"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const GATE_DIR = path.join(__dirname, "..", "..", "..", "..", "tools", "gate");
const { applyPriority, workerCount, checkProcFields } = require(path.join(GATE_DIR, "procs.js"));

module.exports = ({ test }) => {
  test("applyPriority sets the child priority, skips null and reports a failure", () => {
    const calls = [];
    assert.deepStrictEqual(applyPriority(1234, 10, (...a) => calls.push(a)), { ok: true });
    assert.deepStrictEqual(calls, [[1234, 10]]);

    assert.deepStrictEqual(applyPriority(1234, null, (...a) => calls.push(a)), { ok: true });
    assert.strictEqual(calls.length, 1);

    const r = applyPriority(1234, 10, () => { throw new Error("EACCES"); });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, "SET_PRIORITY_FAILED");
    assert.match(r.detail, /EACCES/);
  });

  test("workerCount resolves auto from cores minus reserve within the max", () => {
    const auto = { lneWorkers: "auto", reserveCores: 4, lneWorkersMax: 4 };
    assert.deepStrictEqual(workerCount(auto, 8), { workers: 4, auto: true, cores: 8 });
    assert.deepStrictEqual(workerCount(auto, 2), { workers: 1, auto: true, cores: 2 });
    assert.deepStrictEqual(workerCount({ ...auto, lneWorkers: 3 }, 8), { workers: 3, auto: false, cores: 8 });

    assert.strictEqual(checkProcFields({ processPriority: 10, ...auto }), null);
    assert.strictEqual(checkProcFields({ processPriority: null, lneWorkers: 3 }), null);
    assert.strictEqual(checkProcFields({ processPriority: 25, ...auto }), "processPriority");
    assert.strictEqual(checkProcFields({ processPriority: 10, ...auto, lneWorkers: 0 }), "lneWorkers");
    assert.strictEqual(checkProcFields({ processPriority: 10, ...auto, lneWorkersMax: 0 }), "lneWorkersMax");
  });

  test("applyPriority lowers a real child process", async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 2000)"], { windowsHide: true });
    try {
      assert.deepStrictEqual(applyPriority(child.pid, 10), { ok: true });
      assert.strictEqual(os.getPriority(child.pid), 10);
    } finally {
      const closed = new Promise((resolve) => child.once("close", resolve));
      child.kill();
      await closed;
    }
  });
};
