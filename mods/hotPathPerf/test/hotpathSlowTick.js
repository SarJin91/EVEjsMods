"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const { loadConfig, DEFAULTS, ENV } = require("../config");
const { createSlowTickReport, createRunQueueMeter, classify, gcWindow, VERDICTS } = require("../lib/slowTickReport");

const MISSING = path.join(__dirname, "missing.json");
const MOD_ROOT = path.resolve(__dirname, "..");
const SYMBOL = "SpaceRuntime.tick#slowTick";

function configOf(env = {}) {
  return loadConfig({ env: { HOTPATH_PRESET: "none", ...env }, settingsPath: MISSING, warn: () => {}, overrideValues: {} });
}

function fakeMachine(overrides = {}) {
  const m = { now: 1000, thread: 0, process: 0, faults: 0, switches: 0, gcListener: null, reads: 0, taken: [], immediates: [], timers: [] };
  const usage = (ms) => ({ user: ms * 1000, system: 0 });
  m.apis = {
    platform: "linux",
    release: "6.1.0-generic",
    now: () => m.now,
    threadCpuUsage: () => { m.reads += 1; return usage(m.thread); },
    cpuUsage: () => { m.reads += 1; return usage(m.process); },
    resourceUsage: () => {
      m.reads += 1;
      return { userCPUTime: m.process * 1000, systemCPUTime: 0, majorPageFault: m.faults, involuntaryContextSwitches: m.switches };
    },
    markRunQueue: null,
    queuedSinceMarkMs: null,
    observeGc: (listener) => {
      m.gcListener = listener;
      return { takeRecords: () => m.taken.splice(0), disconnect() {} };
    },
    ...overrides,
  };
  m.options = {
    apis: m.apis,
    setTimer: (fn) => { m.timers.push(fn); return { unref() {} }; },
    setImmediate: (fn) => { m.immediates.push(fn); },
  };
  m.spend = ({ wall, thread = 0, process: cpu = thread, faults = 0, switches = 0 }) => {
    m.now += wall;
    m.thread += thread;
    m.process += cpu;
    m.faults += faults;
    m.switches += switches;
  };
  m.settle = () => {
    for (const fn of m.timers.splice(0)) fn();
    while (m.immediates.length > 0) m.immediates.shift()();
  };
  return m;
}

function gcEntry(startTime, duration, kind = 4) {
  return { startTime, duration, detail: { kind } };
}

function reporter(machine, env = {}) {
  const lines = [];
  const report = createSlowTickReport({ config: configOf(env), log: (line) => lines.push(line), ...machine.options });
  return { report, lines };
}

function register({ test, src, loader, createRecorder }) {
  const JS_SAMPLE = Object.freeze({ wallMs: 400, threadCpuMs: 390, processCpuMs: 420, gcMs: 5, markingMs: 0 });
  const verdictOf = (changes) => {
    const { verdict, reason } = classify({ ...JS_SAMPLE, ...changes });
    return `${verdict}/${reason}`;
  };

  test("slow-tick-classify: a firm verdict only when the numbers prove it, every other case is MIXED with its reason", () => {
    assert.strictEqual(verdictOf({}), "JS/main_thread_code");
    assert.strictEqual(verdictOf({ wallMs: 757, threadCpuMs: 94, processCpuMs: 180, gcMs: 0 }), "CPU_WAIT/thread_waited");
    assert.strictEqual(verdictOf({ gcMs: 260, processCpuMs: 900 }), "GC/gc_pause");
    assert.strictEqual(verdictOf({ threadCpuMs: 270 }), "MIXED/part_wait");
    assert.strictEqual(verdictOf({ gcMs: 130 }), "MIXED/part_gc");
    assert.strictEqual(verdictOf({ markingMs: 300 }), "MIXED/marking_active");
    assert.strictEqual(verdictOf({ processCpuMs: 800 }), "MIXED/other_threads_busy");
    assert.strictEqual(verdictOf({ processCpuMs: 1600 }), "MIXED/other_threads_busy");
    assert.strictEqual(verdictOf({ threadSystemMs: 150 }), "MIXED/kernel_time");
    assert.strictEqual(verdictOf({ cpuClockStepMs: 60 }), "MIXED/cpu_clock_too_coarse");
    assert.strictEqual(verdictOf({ wallMs: NaN }), "MIXED/no_wall_time");
  });

  test("slow-tick-classify-marking: busy helper threads during marking never give a firm verdict", () => {
    assert.strictEqual(verdictOf({ wallMs: 267, threadCpuMs: 268, processCpuMs: 743, gcMs: 0, markingMs: 267 }), "MIXED/marking_threads");
    assert.strictEqual(verdictOf({ wallMs: 644, threadCpuMs: 469, processCpuMs: 2640, gcMs: 83, markingMs: 600 }),
      "MIXED/marking_threads");
  });

  test("slow-tick-classify-pause-wait: waiting inside a pause is not CPU_WAIT, waiting outside the pauses is", () => {
    const pause = { wallMs: 1962, threadCpuMs: 409, processCpuMs: 1900 };
    assert.strictEqual(verdictOf({ ...pause, gcMs: 1962 }), "MIXED/gc_pause_waited");
    assert.strictEqual(verdictOf({ ...pause, gcMs: 800 }), "MIXED/part_wait");
    assert.strictEqual(verdictOf({ ...pause, gcMs: 500 }), "CPU_WAIT/thread_waited");
    assert.strictEqual(verdictOf({ gcMs: 380, threadCpuMs: 40 }), "MIXED/gc_pause_waited");
    assert.strictEqual(verdictOf({ gcMs: 240, threadCpuMs: 320 }), "MIXED/gc_pause_waited");
    assert.strictEqual(verdictOf({ gcMs: 300, threadCpuMs: 320 }), "GC/gc_pause");
  });

  test("slow-tick-classify-host: where the host hides its waiting, only waiting seen by the system is firm", () => {
    const host = { hostWaitHidden: true };
    assert.strictEqual(verdictOf(host), "MIXED/js_or_host_wait");
    assert.strictEqual(verdictOf({ ...host, gcMs: 380 }), "MIXED/gc_or_host_wait");
    assert.strictEqual(verdictOf({ ...host, threadCpuMs: 90 }), "CPU_WAIT/thread_waited");
    assert.strictEqual(verdictOf({ ...host, processCpuMs: 1600, markingMs: 300 }), "MIXED/marking_threads");
  });

  test("slow-tick-classify-missing: without a counter the verdict stays provable or MIXED", () => {
    assert.strictEqual(verdictOf({ threadCpuMs: null }), "MIXED/no_thread_cpu");
    assert.strictEqual(verdictOf({ threadCpuMs: null, processCpuMs: 60, gcMs: 0 }), "CPU_WAIT/process_idle");
    assert.strictEqual(verdictOf({ threadCpuMs: null, processCpuMs: 60, gcMs: 300 }), "MIXED/no_thread_cpu");
    assert.strictEqual(verdictOf({ processCpuMs: null }), "MIXED/no_process_cpu");
    assert.strictEqual(verdictOf({ processCpuMs: null, threadCpuMs: 30 }), "CPU_WAIT/thread_waited");
    assert.strictEqual(verdictOf({ gcMs: null, markingMs: null }), "MIXED/no_gc_data");
    assert.strictEqual(verdictOf({ gcMs: null, markingMs: null, threadCpuMs: 40 }), "MIXED/no_gc_data");
    assert.strictEqual(verdictOf({ gcMs: null, markingMs: null, processCpuMs: 1600 }), "MIXED/no_gc_data");
    assert.strictEqual(verdictOf({ threadCpuMs: null, processCpuMs: null, gcMs: null }), "MIXED/no_gc_data");
  });

  test("slow-tick-classify-queue: the run queue splits CPU_WAIT into no_core and blocked, a share in between names both", () => {
    const waited = { wallMs: 1000, threadCpuMs: 200, processCpuMs: 300, gcMs: 0 };
    const reasons = [800, 600, 599, 201, 200, 0, 900].map((runQueueMs) => verdictOf({ ...waited, runQueueMs }));
    assert.deepStrictEqual(reasons, ["CPU_WAIT/no_core", "CPU_WAIT/no_core", "CPU_WAIT/no_core_and_blocked", "CPU_WAIT/no_core_and_blocked",
      "CPU_WAIT/blocked", "CPU_WAIT/blocked", "CPU_WAIT/no_core"]);
    assert.strictEqual(verdictOf({ ...waited, runQueueMs: null }), "CPU_WAIT/thread_waited");
    assert.strictEqual(verdictOf({ runQueueMs: 10 }), "JS/main_thread_code");
    assert.strictEqual(verdictOf({ ...waited, gcMs: 800, runQueueMs: 800 }), "MIXED/gc_pause_waited");
    assert.strictEqual(verdictOf({ threadCpuMs: null, processCpuMs: 60, gcMs: 0, runQueueMs: 300 }), "CPU_WAIT/process_idle");
  });

  test("slow-tick-queue-line: runQueueMs covers the tick only, a quiet tick reads it once, without it the line has no such field", () => {
    let queued = 5000;
    let marked = null;
    let reads = 0;
    const m = fakeMachine({
      markRunQueue: () => { reads += 1; marked = queued; return true; },
      queuedSinceMarkMs: () => { reads += 1; return queued - marked; },
    });
    const { report, lines } = reporter(m);
    const tick = report.wrapRuntimeTick((wall, wait) => { m.spend({ wall, thread: 20 }); queued += wait; });
    tick(100, 70);
    queued += 333;
    tick(100, 70);
    assert.strictEqual(reads, 2);
    tick(400, 370);
    assert.strictEqual(reads, 4);
    m.settle();
    assert.strictEqual(lines.length, 1);
    assert.ok(lines[0].startsWith("slowTick verdict=CPU_WAIT reason=no_core wallMs=400 mainCpuMs=20 mainSysMs=0 waitMs=380 runQueueMs=370" +
      " processCpuMs=20 "), lines[0]);

    const without = fakeMachine({ markRunQueue: () => false, queuedSinceMarkMs: () => { throw new Error("read without a mark"); } });
    const plain = reporter(without);
    plain.report.wrapRuntimeTick(() => without.spend({ wall: 400, thread: 20 }))();
    without.settle();
    assert.strictEqual(plain.lines.length, 1);
    assert.ok(plain.lines[0].startsWith("slowTick verdict=CPU_WAIT reason=thread_waited wallMs=400 mainCpuMs=20 mainSysMs=0 waitMs=380" +
      " processCpuMs=20 "), plain.lines[0]);
    assert.strictEqual(plain.report.status().errors, 0);
  });

  test("slow-tick-queue-reader: opens the thread's own file on the first read, keeps it open, stays silent when it is absent or empty", () => {
    const files = (...texts) => {
      const log = [];
      return {
        log,
        openSync: (file, flags) => {
          log.push(`${file} ${flags}`);
          if (texts[0] === null) throw new Error("ENOENT");
          return 7;
        },
        readSync: (fd, buffer, offset, length, position) => {
          assert.deepStrictEqual([fd, offset, position], [7, 0, 0]);
          return buffer.write(texts.length > 1 ? texts.shift() : texts[0], 0, length, "latin1");
        },
      };
    };
    const normal = files("11559482 999999999 42\n", "11559483 1002499999 43\n", "11559484 1002500000 43\n", "11559485 1002600000 44\n");
    const meter = createRunQueueMeter("linux", normal);
    assert.deepStrictEqual(normal.log, [], "the thread that reads opens the file, not the one that creates the meter");
    assert.strictEqual(meter.markRunQueue(), true);
    assert.strictEqual(meter.queuedSinceMarkMs(), 2.5);
    assert.strictEqual(meter.markRunQueue(), true);
    assert.strictEqual(meter.queuedSinceMarkMs(), 0.1);
    assert.deepStrictEqual(normal.log, ["/proc/thread-self/schedstat r"]);
    const absent = files(null);
    const missing = createRunQueueMeter("linux", absent);
    assert.deepStrictEqual([missing.markRunQueue(), missing.markRunQueue()], [false, false]);
    assert.strictEqual(absent.log.length, 1);
    for (const text of ["0 0 0\n", "", "5\n", "a b c\n"]) {
      const empty = createRunQueueMeter("linux", files(text));
      assert.strictEqual(empty.markRunQueue(), true);
      assert.strictEqual(empty.queuedSinceMarkMs(), null, text);
    }
    assert.deepStrictEqual(createRunQueueMeter("win32", files("1 2 3")), { markRunQueue: null, queuedSinceMarkMs: null });
  });

  test("slow-tick-queue-thread: on Linux a tick blocked in the main thread counts as blocked, also while a worker is busy", async () => {
    if (process.platform !== "linux") return;
    const { Worker } = require("worker_threads");
    const busy = new Worker("for (;;);", { eval: true });
    try {
      await new Promise((resolve) => { busy.once("online", resolve); });
      const lines = [];
      const report = createSlowTickReport({ config: configOf({ HOTPATH_SLOW_TICK_MS: "20" }), log: (line) => lines.push(line) });
      const cell = new Int32Array(new SharedArrayBuffer(4));
      report.wrapRuntimeTick(() => { Atomics.wait(cell, 0, 0, 150); })();
      for (let i = 0; i < 100 && lines.length === 0; i += 1) await new Promise((resolve) => { setTimeout(resolve, 20); });
      assert.ok(/verdict=CPU_WAIT reason=blocked .* waitMs=\d+ runQueueMs=\d+ /.test(lines[0]), lines[0]);
      assert.strictEqual(report.status().errors, 0);
    } finally {
      await busy.terminate();
    }
  });

  test("slow-tick-host: a Microsoft kernel is recognised on Linux only and keeps the raw numbers in the line", () => {
    const run = (overrides) => {
      const m = fakeMachine(overrides);
      const { report, lines } = reporter(m);
      report.wrapRuntimeTick(() => m.spend({ wall: 400, thread: 390, process: 395 }))();
      m.settle();
      return { line: lines[0], hidden: report.status().hostWaitHidden };
    };
    const wsl = run({ release: "6.6.87.2-microsoft-standard-WSL2" });
    assert.strictEqual(wsl.hidden, true);
    assert.ok(wsl.line.startsWith("slowTick verdict=MIXED reason=js_or_host_wait wallMs=400 mainCpuMs=390 mainSysMs=0 waitMs=10" +
      " processCpuMs=395 cores=1.0 gcMs=0"), wsl.line);
    for (const overrides of [{}, { platform: "win32", release: "10.0.19045" }, { release: undefined }]) {
      const other = run(overrides);
      assert.strictEqual(other.hidden, false);
      assert.ok(other.line.startsWith("slowTick verdict=JS reason=main_thread_code"), other.line);
    }
  });

  test("slow-tick-clock-step: a tick of a few steps of the Windows CPU clock gets no firm verdict, elsewhere it does", () => {
    const run = (platform, wall) => {
      const m = fakeMachine({ platform });
      const { report, lines } = reporter(m, { HOTPATH_SLOW_TICK_MS: "50" });
      report.wrapRuntimeTick(() => m.spend({ wall, thread: wall - 2, process: wall - 2 }))();
      m.settle();
      return /reason=(\w+)/.exec(lines[0])[1];
    };
    assert.deepStrictEqual([run("win32", 120), run("win32", 130), run("linux", 120)],
      ["cpu_clock_too_coarse", "main_thread_code", "main_thread_code"]);
  });

  test("slow-tick-stats-window: a slow tick and its cause are counted in the same window", () => {
    const m = fakeMachine();
    const { report } = reporter(m);
    report.wrapRuntimeTick(() => m.spend({ wall: 300, thread: 290 }))();
    assert.ok(report.drainStatsLines()[0].startsWith("stats slowTick ticks=1 slow=0 CPU_WAIT=0 GC=0 JS=0 MIXED=0 reasons=- maxMs=0"));
    m.settle();
    assert.ok(report.drainStatsLines()[0].startsWith("stats slowTick ticks=0 slow=1 CPU_WAIT=0 GC=0 JS=1 MIXED=0 reasons=main_thread_code:1" +
      " maxMs=300"));
    assert.deepStrictEqual(report.drainStatsLines(), []);
  });

  test("slow-tick-gc-window: pauses are cut to the tick, marking runs from its start to the major collection", () => {
    const entries = [{ start: 900, duration: 2, kind: 8 }, { start: 990, duration: 20, kind: 1 }, { start: 1500, duration: 100, kind: 4 },
      { start: 1900, duration: 1, kind: 8 }, { start: 3000, duration: 50, kind: 1 }];
    assert.deepStrictEqual(gcWindow(entries, 1000, 2000), { pauseMs: 111, longestMs: 100, count: 3, markingMs: 700 });
    assert.deepStrictEqual(gcWindow(entries, 2100, 2200), { pauseMs: 0, longestMs: 0, count: 0, markingMs: 100 });
    assert.deepStrictEqual(gcWindow([], 0, 10), { pauseMs: 0, longestMs: 0, count: 0, markingMs: 0 });
  });

  test("slow-tick-quiet: a tick below the threshold writes nothing, reads the counters once and schedules nothing", () => {
    const m = fakeMachine();
    const { report, lines } = reporter(m);
    const tick = report.wrapRuntimeTick(() => m.spend({ wall: 249, thread: 240 }));
    for (let i = 0; i < 5; i += 1) tick();
    assert.strictEqual(m.reads, 10);
    assert.strictEqual(m.timers.length, 0);
    m.settle();
    assert.deepStrictEqual(lines, []);
    assert.deepStrictEqual(report.drainStatsLines(), ["stats slowTick ticks=5 slow=0 CPU_WAIT=0 GC=0 JS=0 MIXED=0 reasons=- maxMs=0" +
      " thresholdMs=250 suppressed=0 errors=0"]);
    assert.deepStrictEqual(report.drainStatsLines(), []);
  });

  test("slow-tick-line: the line waits for GC entries that arrive after the tick, also with the next tick in between", () => {
    const m = fakeMachine();
    const { report, lines } = reporter(m);
    const work = [
      () => { m.spend({ wall: 644, thread: 469, process: 2640, faults: 3, switches: 41 }); },
      () => { m.spend({ wall: 300, thread: 290 }); },
    ];
    const tick = report.wrapRuntimeTick(() => {
      work.shift()();
      return { worstScene: { systemID: 30000142, workMs: 610.4, topLabel: "npc", topMs: 320 } };
    });
    tick();
    assert.deepStrictEqual(lines, [], "nothing is written inside the tick");
    tick();
    m.gcListener({ getEntries: () => [] }.getEntries());
    m.taken.push(gcEntry(1010, 1, 8), gcEntry(1500, 83, 4));
    m.settle();
    assert.deepStrictEqual(lines, [
      "slowTick verdict=MIXED reason=marking_threads wallMs=644 mainCpuMs=469 mainSysMs=0 waitMs=175 processCpuMs=2640 cores=4.1 gcMs=84 gcCount=2" +
        " gcMaxMs=83 markingMs=573 majorFaults=3 involuntarySwitches=41 scene=30000142 sceneMs=610 top=npc:320",
      "slowTick verdict=JS reason=main_thread_code wallMs=300 mainCpuMs=290 mainSysMs=0 waitMs=10 processCpuMs=290 cores=1.0 gcMs=0 gcCount=0" +
        " gcMaxMs=0 markingMs=0 majorFaults=0 involuntarySwitches=0 scene=30000142 sceneMs=610 top=npc:320",
    ]);
  });

  test("slow-tick-missing-apis: absent process counters show n/a, cpuUsage replaces resourceUsage, faults only on Linux", () => {
    const run = (overrides) => {
      const m = fakeMachine(overrides);
      const { report, lines } = reporter(m);
      report.wrapRuntimeTick(() => m.spend({ wall: 400, thread: 20, process: 40, faults: 9 }))();
      m.settle();
      assert.strictEqual(lines.length, 1);
      assert.strictEqual(report.status().errors, 0);
      return lines[0];
    };
    const noThread = run({ threadCpuUsage: null });
    assert.ok(noThread.includes("verdict=CPU_WAIT reason=process_idle") && noThread.includes("mainCpuMs=n/a mainSysMs=n/a waitMs=n/a"), noThread);
    const noUsage = run({ resourceUsage: null });
    assert.ok(noUsage.includes("processCpuMs=40") && noUsage.includes("majorFaults=n/a involuntarySwitches=n/a"), noUsage);
    const windows = run({ platform: "win32" });
    assert.ok(windows.includes("majorFaults=n/a involuntarySwitches=n/a") && windows.includes("processCpuMs=40"), windows);
    const nothing = run({ threadCpuUsage: null, resourceUsage: null, cpuUsage: null, observeGc: null });
    assert.ok(nothing.includes("verdict=MIXED reason=no_gc_data") && nothing.includes("gcMs=n/a"), nothing);
  });

  test("slow-tick-transparent: this, arguments, result and exception pass through, also when every measurement throws", () => {
    const boom = () => { throw new Error("counter broke"); };
    const broken = { threadCpuUsage: boom, resourceUsage: boom, cpuUsage: boom, observeGc: boom };
    for (const overrides of [{}, broken, { now: boom }, { ...broken, now: boom }]) {
      const m = fakeMachine(overrides);
      const { report, lines } = reporter(m);
      let calls = 0;
      const summary = { worstScene: null };
      const holder = {
        tick: report.wrapRuntimeTick(function original(...args) {
          calls += 1;
          m.spend({ wall: 500, thread: 490 });
          assert.strictEqual(this, holder);
          assert.deepStrictEqual(args, [7, "x"]);
          return summary;
        }),
        bad: report.wrapRuntimeTick(() => { m.spend({ wall: 500 }); throw new Error("vendor"); }),
      };
      for (let i = 0; i < 3; i += 1) assert.strictEqual(holder.tick(7, "x"), summary);
      assert.strictEqual(calls, 3);
      assert.throws(() => holder.bad(), /^Error: vendor$/);
      m.settle();
      const warnings = lines.filter((line) => line.startsWith("WARN slowTick measurement error: counter broke"));
      assert.strictEqual(warnings.length, Object.keys(overrides).length > 0 ? 1 : 0);
    }
  });

  test("slow-tick-log-throws: a failing log writer does not escape the deferred report", () => {
    const m = fakeMachine();
    const report = createSlowTickReport({ config: configOf(), log: () => { throw new Error("stdout closed"); }, ...m.options });
    report.wrapRuntimeTick(() => m.spend({ wall: 500, thread: 490 }))();
    m.settle();
    assert.ok(report.status().errors > 0);
  });

  test("slow-tick-limit: lines per minute are capped, the next line carries the suppressed count, causes count every tick", () => {
    const m = fakeMachine();
    const { report, lines } = reporter(m, { HOTPATH_SLOW_TICK_LINES_PER_MINUTE: "2" });
    const js = report.wrapRuntimeTick(() => m.spend({ wall: 300, thread: 295 }));
    const wait = report.wrapRuntimeTick(() => m.spend({ wall: 900, thread: 10 }));
    for (let i = 0; i < 4; i += 1) js();
    wait();
    m.settle();
    assert.strictEqual(lines.length, 2);
    m.now += 60000;
    js();
    m.settle();
    assert.strictEqual(lines.length, 3);
    assert.ok(lines[2].endsWith(" suppressed=3"), lines[2]);
    assert.deepStrictEqual(report.drainStatsLines(), ["stats slowTick ticks=6 slow=6 CPU_WAIT=1 GC=0 JS=5 MIXED=0" +
      " reasons=main_thread_code:5,thread_waited:1 maxMs=900" +
      " thresholdMs=250 suppressed=3 errors=0"]);

    const silent = fakeMachine();
    const counted = reporter(silent, { HOTPATH_SLOW_TICK_LINES_PER_MINUTE: "0" });
    counted.report.wrapRuntimeTick(() => silent.spend({ wall: 300, thread: 295 }))();
    silent.settle();
    assert.deepStrictEqual(counted.lines, []);
    assert.ok(counted.report.drainStatsLines()[0].includes("slow=1 CPU_WAIT=0 GC=0 JS=1"));
  });

  test("slow-tick-real-apis: real process counters and GC entries reach the line", async () => {
    require("v8").setFlagsFromString("--expose-gc");
    const gc = require("vm").runInNewContext("gc");
    const lines = [];
    const report = createSlowTickReport({ config: configOf({ HOTPATH_SLOW_TICK_MS: "20" }), log: (line) => lines.push(line) });
    report.wrapRuntimeTick(() => {
      const end = performance.now() + 60;
      while (performance.now() < end) gc();
    })();
    for (let i = 0; i < 100 && lines.length === 0; i += 1) await new Promise((resolve) => { setTimeout(resolve, 50); });
    assert.strictEqual(lines.length, 1, lines.join("|"));
    const fields = Object.fromEntries(lines[0].split(" ").slice(1).map((part) => part.split("=")));
    assert.ok(VERDICTS.includes(fields.verdict));
    assert.ok(Number(fields.wallMs) >= 59 && Number(fields.gcCount) >= 1 && Number(fields.gcMs) > 0, lines[0]);
    assert.ok(Number(fields.processCpuMs) >= 0, lines[0]);
    if (typeof process.threadCpuUsage === "function") assert.ok(Number(fields.mainCpuMs) >= 0, lines[0]);
    assert.strictEqual(report.status().errors, 0);
  });

  test("slow-tick-seam: the loader wraps the runtime prototype once over the structure throttle; off = vendor tick", () => {
    class SpaceRuntime { tick() { return 5; } }
    const exportsOf = () => {
      const runtimeExports = {};
      Object.setPrototypeOf(runtimeExports, SpaceRuntime.prototype);
      return runtimeExports;
    };
    const vendorTick = SpaceRuntime.prototype.tick;
    const off = configOf({ HOTPATH_SLOW_TICK_LOG: "0" });
    const offState = loader.createState(off, createRecorder(off, () => {}));
    loader.patchTarget("spaceRuntime", exportsOf(), offState);
    assert.strictEqual(SpaceRuntime.prototype.tick, vendorTick);
    assert.strictEqual(offState.slowTick, null);
    assert.ok(!offState.expected.has(SYMBOL));

    const on = configOf({ HOTPATH_TICK_STRUCTURES_THROTTLE: "1" });
    const state = loader.createState(on, createRecorder(on, () => {}), { log: () => {} });
    loader.patchTarget("spaceRuntime", exportsOf(), state);
    const wrapped = SpaceRuntime.prototype.tick;
    assert.ok(state.patched.has(SYMBOL) && wrapped.__hotPathPerfSlowTick);
    assert.ok(wrapped.__hotPathPerfOriginal.__hotPathPerfTickStruct, "the report measures the throttled tick");
    assert.strictEqual(new SpaceRuntime().tick(), 5);
    state.patched.delete(SYMBOL);
    loader.patchTarget("spaceRuntime", exportsOf(), state);
    assert.strictEqual(SpaceRuntime.prototype.tick, wrapped, "no second wrap");
  });

  test("slow-tick-drift: a runtime without tick disables the report and the probe names it", () => {
    const lines = [];
    const on = configOf();
    const state = loader.createState(on, createRecorder(on, () => {}), { log: (line) => lines.push(line) });
    state.gameSeen = true;
    assert.strictEqual(loader.checkSlowTickDrift(state), true);
    assert.deepStrictEqual(lines, [`WARN slowTickLog disabled: drift (${SYMBOL})`]);
    assert.strictEqual(loader.checkSlowTickDrift(state), false);
    const message = loader.probeMessage(state);
    assert.ok(message.includes(SYMBOL) && message.includes("; slowTickLog disabled: drift"), message);
  });

  test("slow-tick-vendor: the runtime calls tick through this, tick is synchronous and returns the worst scene", () => {
    const tick = src("space/runtime/spaceRuntime/tick.js");
    assert.ok(/^tick\(wallclockNowMs\) \{/m.test(tick));
    assert.ok(tick.includes("worstScene: breakdown.worstScene,") && /^ {4}return tickSummary;/m.test(tick));
    const profiler = src("space/tickProfiler.js");
    const worst = /worstScene = \{([\s\S]*?)\};/.exec(profiler)[1];
    for (const name of ["systemID", "workMs", "topLabel", "topMs"]) assert.ok(new RegExp(`\\b${name}\\b`).test(worst), name);
    assert.ok(/setInterval\(\(\) => \{[\s\S]{0,120}?this\.tick\(\);/.test(src("space/runtime.js")));
  });

  test("slow-tick-config: defaults, env, bounds and every key documented in the manifest, README and .env.example", () => {
    const keys = ["slowTickLog", "slowTickMs", "slowTickMaxLinesPerMinute"];
    const pick = (config) => keys.map((key) => config[key]);
    assert.deepStrictEqual(pick(configOf()), [true, 250, 20]);
    assert.deepStrictEqual(pick(configOf({ HOTPATH_SLOW_TICK_LOG: "0", HOTPATH_SLOW_TICK_MS: "100",
      HOTPATH_SLOW_TICK_LINES_PER_MINUTE: "0" })), [false, 100, 0]);
    assert.deepStrictEqual(pick(configOf({ HOTPATH_SLOW_TICK_MS: "1", HOTPATH_SLOW_TICK_LINES_PER_MINUTE: "9999" })), [true, 20, 600]);
    const read = (name) => fs.readFileSync(path.join(MOD_ROOT, name), "utf8");
    const { fields } = JSON.parse(read("evejs-launcher.mod.json")).settings;
    for (const key of keys) {
      const field = fields.find((f) => f.id === key);
      assert.ok(field && field.default === DEFAULTS[key], key);
      assert.ok(read("README.md").includes(`\`${ENV[key]}\``) && read(".env.example").includes(`# ${ENV[key]}=`), ENV[key]);
    }
  });
}

module.exports = { register };
