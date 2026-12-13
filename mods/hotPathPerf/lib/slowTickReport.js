"use strict";

const fs = require("fs");
const os = require("os");

const VERDICTS = Object.freeze(["CPU_WAIT", "GC", "JS", "MIXED"]);
const RULES = Object.freeze({
  dominantShare: 0.5,
  notableShare: 0.25,
  busyHelperCores: 1.5,
  notableHelperCores: 0.75,
  minClockSteps: 8,
  mostlyQueuedShare: 0.75,
  barelyQueuedShare: 0.25,
});
const RUN_QUEUE_FILE = "/proc/thread-self/schedstat";
const RUN_QUEUE_BYTES = 96;
const WINDOWS_CPU_CLOCK_STEP_MS = 15.625;
const GC_KIND_MAJOR = 4;
const GC_KIND_INCREMENTAL = 8;
const FINALIZE_DELAY_MS = 100;
const RATE_WINDOW_MS = 60000;
const MAX_PENDING = 64;
const MAX_GC_ENTRIES = 2048;

function known(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function verdict(name, reason) {
  return { verdict: name, reason };
}

function waitReason(waitMs, runQueueMs, rules) {
  if (!known(runQueueMs)) return "thread_waited";
  const queued = runQueueMs / waitMs;
  if (queued >= rules.mostlyQueuedShare) return "no_core";
  return queued <= rules.barelyQueuedShare ? "blocked" : "no_core_and_blocked";
}

function classify(sample, rules = RULES) {
  const { wallMs, threadCpuMs, threadSystemMs, processCpuMs, gcMs, markingMs, runQueueMs, cpuClockStepMs, hostWaitHidden } = sample;
  const mixed = (reason) => verdict("MIXED", reason);
  const dominant = (ms) => ms / wallMs >= rules.dominantShare;
  const notable = (ms) => known(ms) && ms / wallMs >= rules.notableShare;
  if (!known(wallMs) || wallMs <= 0) return mixed("no_wall_time");
  if (known(cpuClockStepMs) && wallMs < cpuClockStepMs * rules.minClockSteps) return mixed("cpu_clock_too_coarse");
  if (!known(gcMs)) return mixed("no_gc_data");
  if (!known(threadCpuMs)) {
    const idle = known(processCpuMs) && dominant(wallMs - processCpuMs - gcMs);
    return idle ? verdict("CPU_WAIT", "process_idle") : mixed("no_thread_cpu");
  }
  const waitMs = Math.max(0, wallMs - threadCpuMs);
  // The wait may lie inside the pauses, so each side counts only what the other cannot explain.
  if (dominant(waitMs - gcMs)) return verdict("CPU_WAIT", waitReason(waitMs, runQueueMs, rules));
  if (dominant(gcMs)) {
    if (!dominant(gcMs - waitMs)) return mixed("gc_pause_waited");
    return hostWaitHidden ? mixed("gc_or_host_wait") : verdict("GC", "gc_pause");
  }
  const helperCores = known(processCpuMs) ? Math.max(0, processCpuMs - threadCpuMs) / wallMs : null;
  if (helperCores !== null && helperCores >= rules.busyHelperCores) {
    return mixed(notable(markingMs) ? "marking_threads" : "other_threads_busy");
  }
  if (notable(waitMs)) return mixed("part_wait");
  if (notable(gcMs)) return mixed("part_gc");
  if (notable(markingMs)) return mixed("marking_active");
  if (helperCores === null) return mixed("no_process_cpu");
  if (helperCores >= rules.notableHelperCores) return mixed("other_threads_busy");
  if (notable(threadSystemMs)) return mixed("kernel_time");
  return hostWaitHidden ? mixed("js_or_host_wait") : verdict("JS", "main_thread_code");
}

function overlapMs(start, end, from, to) {
  return Math.max(0, Math.min(end, to) - Math.max(start, from));
}

function gcWindow(entries, from, to) {
  let pauseMs = 0;
  let longestMs = 0;
  let count = 0;
  let markingMs = 0;
  let markingSince = null;
  for (const entry of entries) {
    const end = entry.start + entry.duration;
    const inside = overlapMs(entry.start, end, from, to);
    if (inside > 0) {
      count += 1;
      pauseMs += inside;
      longestMs = Math.max(longestMs, inside);
    }
    if (entry.kind === GC_KIND_INCREMENTAL && markingSince === null) markingSince = entry.start;
    else if (entry.kind === GC_KIND_MAJOR && markingSince !== null) {
      markingMs += overlapMs(markingSince, end, from, to);
      markingSince = null;
    }
  }
  if (markingSince !== null) markingMs += overlapMs(markingSince, to, from, to);
  return { pauseMs, longestMs, count, markingMs };
}

function queuedNsOf(bytes, length) {
  const [ranNs, queuedNs] = bytes.latin1Slice(0, length).split(" ").map(Number);
  // A kernel without scheduler statistics answers with zeros, which must not look like "never queued".
  return ranNs > 0 && known(queuedNs) ? queuedNs : null;
}

function createRunQueueMeter(platform, files = fs) {
  if (platform !== "linux") return { markRunQueue: null, queuedSinceMarkMs: null };
  const markBytes = Buffer.alloc(RUN_QUEUE_BYTES);
  const nowBytes = Buffer.alloc(RUN_QUEUE_BYTES);
  let markLength = 0;
  let fd = null;
  // Parsing costs as much as the read, so a quiet tick only keeps the bytes.
  function markRunQueue() {
    if (fd === null) {
      try {
        // The open file stays bound to the thread that opens it, so the measured thread opens it itself.
        fd = files.openSync(RUN_QUEUE_FILE, "r");
      } catch (_error) {
        fd = -1;
      }
    }
    if (fd < 0) return false;
    markLength = files.readSync(fd, markBytes, 0, RUN_QUEUE_BYTES, 0);
    return true;
  }
  function queuedSinceMarkMs() {
    const nowLength = files.readSync(fd, nowBytes, 0, RUN_QUEUE_BYTES, 0);
    const from = queuedNsOf(markBytes, markLength);
    const to = queuedNsOf(nowBytes, nowLength);
    return known(from) && known(to) ? Math.max(0, to - from) / 1e6 : null;
  }
  return { markRunQueue, queuedSinceMarkMs };
}

function defaultApis() {
  const { performance, PerformanceObserver } = require("perf_hooks");
  const bound = (name) => (typeof process[name] === "function" ? () => process[name]() : null);
  return {
    platform: process.platform,
    release: os.release(),
    now: () => performance.now(),
    threadCpuUsage: bound("threadCpuUsage"),
    cpuUsage: bound("cpuUsage"),
    resourceUsage: bound("resourceUsage"),
    ...createRunQueueMeter(process.platform),
    observeGc: typeof PerformanceObserver === "function" ? (onEntries) => {
      const observer = new PerformanceObserver((list) => onEntries(list.getEntries()));
      observer.observe({ entryTypes: ["gc"] });
      return observer;
    } : null,
  };
}

function text(value, digits = 0) {
  return known(value) ? value.toFixed(digits) : "n/a";
}

function worstSceneText(summary) {
  const worst = summary && typeof summary === "object" ? summary.worstScene : null;
  if (!worst || typeof worst !== "object") return "";
  return ` scene=${worst.systemID} sceneMs=${text(worst.workMs)} top=${worst.topLabel || "-"}:${text(worst.topMs)}`;
}

function formatLine(record) {
  const { wallMs, processCpuMs } = record;
  const cores = known(processCpuMs) ? processCpuMs / wallMs : null;
  const waitMs = known(record.threadCpuMs) ? Math.max(0, wallMs - record.threadCpuMs) : null;
  return `slowTick verdict=${record.verdict} reason=${record.reason} wallMs=${text(wallMs)}` +
    ` mainCpuMs=${text(record.threadCpuMs)} mainSysMs=${text(record.threadSystemMs)} waitMs=${text(waitMs)}` +
    `${known(record.runQueueMs) ? ` runQueueMs=${text(record.runQueueMs)}` : ""}` +
    ` processCpuMs=${text(processCpuMs)} cores=${text(cores, 1)}` +
    ` gcMs=${text(record.gcMs)} gcCount=${text(record.gcCount)} gcMaxMs=${text(record.gcMaxMs)}` +
    ` markingMs=${text(record.markingMs)} majorFaults=${text(record.majorFaults)}` +
    ` involuntarySwitches=${text(record.involuntarySwitches)}${record.sceneText}` +
    `${record.suppressed > 0 ? ` suppressed=${record.suppressed}` : ""}`;
}

function createSlowTickReport(options = {}) {
  const { config, log } = options;
  const apis = { ...defaultApis(), ...options.apis };
  const setTimer = options.setTimer || setTimeout;
  const setNow = options.setImmediate || setImmediate;
  const thresholdMs = config.slowTickMs;
  const maxLines = config.slowTickMaxLinesPerMinute;
  const hostWaitHidden = apis.platform === "linux" && /microsoft/i.test(String(apis.release));
  const cpuClockStepMs = apis.platform === "win32" ? WINDOWS_CPU_CLOCK_STEP_MS : null;
  const priv = { observer: null, observing: false, gc: [], pending: [], windowStart: null, lines: 0, suppressed: 0,
    disabledReason: null, errors: 0, errorLogged: false };
  let stats = emptyStats();

  function emptyStats() {
    return { ticks: 0, slow: 0, maxMs: 0, suppressed: 0, causes: Object.fromEntries(VERDICTS.map((name) => [name, 0])),
      reasons: new Map() };
  }

  function noteError(error) {
    priv.errors += 1;
    if (priv.errorLogged) return;
    priv.errorLogged = true;
    try {
      log(`WARN slowTick measurement error: ${error && error.message || error}`);
    } catch (_error) {
      priv.errors += 1;
    }
  }

  function read(name) {
    if (!apis[name]) return null;
    try {
      return apis[name]();
    } catch (error) {
      apis[name] = null;
      noteError(error);
      return null;
    }
  }

  function addGcEntries(entries) {
    try {
      for (const entry of entries) {
        const kind = entry.detail ? entry.detail.kind : entry.kind;
        priv.gc.push({ start: entry.startTime, duration: entry.duration, kind });
      }
      if (priv.gc.length > MAX_GC_ENTRIES) priv.gc.splice(0, priv.gc.length - MAX_GC_ENTRIES);
    } catch (error) {
      noteError(error);
    }
  }

  function startObserver() {
    priv.observing = true;
    if (!apis.observeGc) return;
    try {
      priv.observer = apis.observeGc(addGcEntries);
    } catch (error) {
      noteError(error);
    }
  }

  function begin() {
    if (!priv.observing) startObserver();
    const thread = read("threadCpuUsage");
    const usage = read("resourceUsage");
    const cpu = usage ? null : read("cpuUsage");
    const queueMarked = read("markRunQueue") === true;
    return { thread, usage, cpu, queueMarked, at: apis.now() };
  }

  function spentMs(before, after, user, system) {
    if (!before || !after) return null;
    const ms = (after[user] - before[user] + after[system] - before[system]) / 1000;
    return known(ms) ? ms : null;
  }

  function spentSystemMs(before, after) {
    if (!before || !after) return null;
    const ms = (after.system - before.system) / 1000;
    return known(ms) ? ms : null;
  }

  function counterDelta(before, after, name) {
    if (apis.platform !== "linux" || !before || !after) return null;
    const delta = after[name] - before[name];
    return known(delta) ? delta : null;
  }

  function finish(start, result) {
    const at = apis.now();
    const wallMs = at - start.at;
    stats.ticks += 1;
    if (!(wallMs >= thresholdMs)) return;
    const thread = start.thread ? read("threadCpuUsage") : null;
    const usage = start.usage ? read("resourceUsage") : null;
    const cpu = start.cpu ? read("cpuUsage") : null;
    const runQueueMs = start.queueMarked ? read("queuedSinceMarkMs") : null;
    const record = {
      runQueueMs,
      from: start.at, to: at, wallMs, cpuClockStepMs, hostWaitHidden,
      threadCpuMs: spentMs(start.thread, thread, "user", "system"),
      threadSystemMs: spentSystemMs(start.thread, thread),
      processCpuMs: usage
        ? spentMs(start.usage, usage, "userCPUTime", "systemCPUTime")
        : spentMs(start.cpu, cpu, "user", "system"),
      majorFaults: counterDelta(start.usage, usage, "majorPageFault"),
      involuntarySwitches: counterDelta(start.usage, usage, "involuntaryContextSwitches"),
      sceneText: worstSceneText(result),
    };
    priv.pending.push(record);
    if (priv.pending.length > MAX_PENDING) report(priv.pending.shift());
    scheduleFlush();
  }

  // GC entries reach the observer only after the event loop turns, so the line waits for them.
  function scheduleFlush() {
    if (priv.flushTimer) return;
    priv.flushTimer = setTimer(() => {
      setNow(() => setNow(flush));
    }, FINALIZE_DELAY_MS);
    if (priv.flushTimer && typeof priv.flushTimer.unref === "function") priv.flushTimer.unref();
  }

  function flush() {
    priv.flushTimer = null;
    for (const record of priv.pending.splice(0)) report(record);
  }

  function report(record) {
    try {
      if (priv.observer && typeof priv.observer.takeRecords === "function") addGcEntries(priv.observer.takeRecords());
      const gc = priv.observer ? gcWindow(priv.gc, record.from, record.to) : null;
      record.gcMs = gc ? gc.pauseMs : null;
      record.gcCount = gc ? gc.count : null;
      record.gcMaxMs = gc ? gc.longestMs : null;
      record.markingMs = gc ? gc.markingMs : null;
      Object.assign(record, classify(record));
      stats.slow += 1;
      stats.maxMs = Math.max(stats.maxMs, record.wallMs);
      stats.causes[record.verdict] += 1;
      stats.reasons.set(record.reason, (stats.reasons.get(record.reason) || 0) + 1);
      if (!takeLine(record.to)) return;
      record.suppressed = priv.suppressed;
      priv.suppressed = 0;
      log(formatLine(record));
    } catch (error) {
      noteError(error);
    }
  }

  function takeLine(at) {
    if (priv.windowStart === null || at - priv.windowStart >= RATE_WINDOW_MS) {
      priv.windowStart = at;
      priv.lines = 0;
    }
    if (priv.lines < maxLines) {
      priv.lines += 1;
      return true;
    }
    priv.suppressed += 1;
    stats.suppressed += 1;
    return false;
  }

  function wrapRuntimeTick(original) {
    function slowTickReported() {
      if (priv.disabledReason) return original.apply(this, arguments);
      let start = null;
      let result;
      try {
        start = begin();
      } catch (error) {
        noteError(error);
      }
      try {
        result = original.apply(this, arguments);
        return result;
      } finally {
        if (start) {
          try {
            finish(start, result);
          } catch (error) {
            noteError(error);
          }
        }
      }
    }
    Object.defineProperty(slowTickReported, "__hotPathPerfSlowTick", { value: true });
    Object.defineProperty(slowTickReported, "__hotPathPerfOriginal", { value: original });
    return slowTickReported;
  }

  function disable(reason, detail) {
    if (priv.disabledReason) return;
    priv.disabledReason = reason;
    if (priv.observer && typeof priv.observer.disconnect === "function") priv.observer.disconnect();
    log(`WARN slowTickLog disabled: ${reason}${detail ? ` (${detail})` : ""}`);
  }

  function status() {
    return { enabled: priv.disabledReason === null, disabledReason: priv.disabledReason, errors: priv.errors,
      pending: priv.pending.length, gcData: priv.observer !== null, hostWaitHidden };
  }

  function drainStatsLines() {
    const s = stats;
    if (s.ticks === 0 && s.slow === 0) return [];
    stats = emptyStats();
    const causes = VERDICTS.map((name) => `${name}=${s.causes[name]}`).join(" ");
    const reasons = [...s.reasons].map(([name, count]) => `${name}:${count}`).join(",") || "-";
    return [`stats slowTick ticks=${s.ticks} slow=${s.slow} ${causes} reasons=${reasons} maxMs=${text(s.maxMs)}` +
      ` thresholdMs=${thresholdMs} suppressed=${s.suppressed} errors=${priv.errors}`];
  }

  return { wrapRuntimeTick, disable, status, flush, drainStatsLines };
}

module.exports = { createSlowTickReport, createRunQueueMeter, classify, gcWindow, formatLine, VERDICTS, RULES };
