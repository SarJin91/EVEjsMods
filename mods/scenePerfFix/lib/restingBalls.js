"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const SOURCE_FINGERPRINTS = Object.freeze({
  "evolve.js": "33dca57d8bd3d7b5143fbfb320133140dc1336acc8232234887cdaa25e57ac91",
  "carbonIntegration.js": "fcec7550e62fdad19ebb8390dafefa5ea085c4ef0b3f7eb16402e2d2e1e94b78",
});

function fingerprintSource(text) {
  return crypto.createHash("sha256").update(String(text).replace(/\r\n/g, "\n")).digest("hex");
}

function checkSources(evolveFile, readFile = fs.readFileSync) {
  if (typeof evolveFile !== "string" || evolveFile === "") return { ok: false, reason: "evolve.js path unknown" };
  const dir = path.dirname(evolveFile);
  for (const [name, expected] of Object.entries(SOURCE_FINGERPRINTS)) {
    let text;
    try {
      text = readFile(path.join(dir, name), "utf8");
    } catch (_error) {
      return { ok: false, reason: `${name} unreadable` };
    }
    if (fingerprintSource(text) !== expected) return { ok: false, reason: `${name} changed` };
  }
  return { ok: true };
}

function isZeroVector(v) {
  return v !== null && typeof v === "object" && Object.is(v.x, 0) && Object.is(v.y, 0) && Object.is(v.z, 0);
}

function isPlainVector(v) {
  return v !== null && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype &&
    Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z) && Object.keys(v).length === 3;
}

function sameVector(a, b) {
  return Object.is(a.x, b.x) && Object.is(a.y, b.y) && Object.is(a.z, b.z);
}

function hasNegativeZero(v) {
  return Object.is(v.x, -0) || Object.is(v.y, -0) || Object.is(v.z, -0);
}

// Vanilla Evolve maps such a Ball onto bit-identical values, so leaving it out changes nothing.
function isRestingBall(ball) {
  if (ball === null || typeof ball !== "object" || ball.isMoribund === true) return false;
  if (String(ball.mode || "STOP").toUpperCase() !== "STOP") return false;
  if (ball.kind === "missile") return false;
  if (ball.targetEntityID !== null && ball.targetEntityID !== undefined) return false;
  const fuse = Number(ball.proximityFuseRange);
  if (Number.isFinite(fuse) && fuse > 0) return false;
  const { position, oldPosition, velocity, oldVelocity, direction, oldDirection } = ball;
  if (!isZeroVector(velocity) || !isZeroVector(oldVelocity)) return false;
  if (!isPlainVector(velocity) || !isPlainVector(oldVelocity)) return false;
  if (!isPlainVector(position) || !isPlainVector(oldPosition)) return false;
  if (!isPlainVector(direction) || !isPlainVector(oldDirection)) return false;
  if (position === oldPosition || velocity === oldVelocity || direction === oldDirection) return false;
  if (hasNegativeZero(position) || !sameVector(position, oldPosition)) return false;
  if (!sameVector(direction, oldDirection)) return false;
  const heading = Math.sqrt((direction.x * direction.x) + (direction.y * direction.y) + (direction.z * direction.z));
  return heading > 0 && Number.isFinite(heading);
}

function idKey(id) {
  const n = Number(id);
  return Number.isFinite(n) ? n : String(id);
}

function createStats() {
  return { calls: 0, filtered: 0, skipped: 0, maxSkippedPerCall: 0, errors: 0, lastError: null };
}

function splitBalls(park) {
  const all = park.balls;
  const tracked = new Set();
  for (const ball of all) {
    if (ball && ball.targetEntityID !== null && ball.targetEntityID !== undefined) tracked.add(idKey(ball.targetEntityID));
  }
  const deadBubble = typeof park.isInDeadBubble === "function" ? park.isInDeadBubble : null;
  const kept = [];
  let skipped = 0;
  let counted = 0;
  for (const ball of all) {
    if (isRestingBall(ball) && !tracked.has(idKey(ball.itemID))) {
      skipped += 1;
      if (!(deadBubble && deadBubble(ball) === true)) counted += 1;
      continue;
    }
    kept.push(ball);
  }
  return { all, kept, skipped, counted };
}

function canFilter(park) {
  return park !== null && typeof park === "object" && Array.isArray(park.balls) &&
    typeof park.collide !== "function" && typeof park.isMassive !== "function";
}

function createRestingFilter(original, stats) {
  return function evolveSkippingRestingBalls(park) {
    stats.calls += 1;
    let split = null;
    try {
      if (canFilter(park)) split = splitBalls(park);
    } catch (error) {
      stats.errors += 1;
      stats.lastError = String(error && error.message || error);
      split = null;
    }
    if (split === null || split.skipped === 0) return original.apply(this, arguments);
    park.balls = split.kept;
    let result;
    try {
      result = original.apply(this, arguments);
    } finally {
      park.balls = split.all;
    }
    stats.filtered += 1;
    stats.skipped += split.skipped;
    if (split.skipped > stats.maxSkippedPerCall) stats.maxSkippedPerCall = split.skipped;
    if (result !== null && typeof result === "object" && Number.isFinite(result.evolved)) {
      result.evolved += split.counted;
    }
    return result;
  };
}

module.exports = { SOURCE_FINGERPRINTS, checkSources, createRestingFilter, createStats, fingerprintSource, isRestingBall };
