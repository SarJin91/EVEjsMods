"use strict";

const MARKER = "__hotPathPerfBootTimeline";
const SPAN_FIELDS = Object.freeze([
  ["sqliteOpenS", "sqliteOpen"],
  ["leaseS", "lease"],
  ["recoverS", "recover"],
]);
const PHASES = Object.freeze({
  authority: Object.freeze(["authorityStart", "authorityEnd"]),
  owners: Object.freeze(["owners", "after_owners"]),
});
const PRELOAD_SPAN = "preload";

function finite(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function seconds(value) {
  return finite(value) ? Math.max(0, value).toFixed(1) : "-";
}

function unionLength(intervals, total) {
  const list = intervals
    .map(([a, b]) => [Math.max(0, a), Math.min(total, b)])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  let sum = 0;
  let curStart = null;
  let curEnd = null;
  for (const [a, b] of list) {
    if (curEnd === null || a > curEnd) {
      if (curEnd !== null) sum += curEnd - curStart;
      curStart = a;
      curEnd = b;
    } else if (b > curEnd) {
      curEnd = b;
    }
  }
  if (curEnd !== null) sum += curEnd - curStart;
  return sum;
}

function createTimeline(options = {}) {
  const now = typeof options.now === "function" ? options.now : () => process.uptime();
  let marks = new Map();
  let spans = new Map();

  function mark(name) {
    const key = String(name);
    if (marks.has(key)) return false;
    const t = Number(now());
    if (!finite(t)) return false;
    marks.set(key, t);
    return true;
  }

  function record(name, start, end) {
    if (!finite(start) || !finite(end)) return;
    if (!spans.has(name)) spans.set(name, []);
    spans.get(name).push([start, Math.max(start, end)]);
  }

  function span(name, fn) {
    if (typeof fn !== "function") return fn;
    if (fn[MARKER]) return fn;
    const key = String(name);
    let measured = false;
    const wrapper = function bootTimelineSpan() {
      if (measured) return fn.apply(this, arguments);
      measured = true;
      const start = Number(now());
      try {
        return fn.apply(this, arguments);
      } finally {
        record(key, start, Number(now()));
      }
    };
    Object.defineProperty(wrapper, MARKER, { value: fn });
    Object.defineProperty(wrapper, "name", { value: fn.name });
    return wrapper;
  }

  function spanSum(name) {
    const list = spans.get(name);
    if (!list) return null;
    return list.reduce((sum, [a, b]) => sum + (b - a), 0);
  }

  function phase(name) {
    const [from, to] = PHASES[name];
    if (!marks.has(from) || !marks.has(to)) return null;
    const a = marks.get(from);
    return [a, Math.max(a, marks.get(to))];
  }

  function snapshot() {
    const total = Number(now());
    const intervals = [];
    for (const list of spans.values()) intervals.push(...list);
    const authority = phase("authority");
    const owners = phase("owners");
    if (authority) intervals.push(authority);
    if (owners) intervals.push(owners);
    const preload = spans.get(PRELOAD_SPAN);
    const starts = [authority && authority[0], preload && preload[0][0], owners && owners[0]].filter(finite);
    const loadersEnd = starts.length > 0 ? Math.min(...starts) : total;
    intervals.push([0, loadersEnd]);
    const fields = { loadersS: loadersEnd };
    for (const [field, name] of SPAN_FIELDS) fields[field] = spanSum(name);
    fields.authorityS = authority ? authority[1] - authority[0] : null;
    fields.preloadS = spanSum(PRELOAD_SPAN);
    fields.ownersS = owners ? owners[1] - owners[0] : null;
    fields.totalS = total;
    fields.unaccountedS = total - unionLength(intervals, total);
    return fields;
  }

  function line() {
    const f = snapshot();
    return `bootTimeline loadersS=${seconds(f.loadersS)} sqliteOpenS=${seconds(f.sqliteOpenS)} leaseS=${seconds(f.leaseS)}` +
      ` recoverS=${seconds(f.recoverS)} authorityS=${seconds(f.authorityS)} preloadS=${seconds(f.preloadS)}` +
      ` ownersS=${seconds(f.ownersS)} totalS=${seconds(f.totalS)} unaccountedS=${seconds(f.unaccountedS)}`;
  }

  function reset() {
    marks = new Map();
    spans = new Map();
  }

  return { mark, span, line, snapshot, reset };
}

module.exports = { createTimeline, unionLength, MARKER };
