"use strict";

const STARTER_TYPES = Symbol.for("evejs.blueprintResearch.starterTypes");
const STARTER_CONSUMER = Symbol.for("evejs.blueprintResearch.starterConsumer");

function starterMailbox(root = globalThis) {
  const current = root[STARTER_TYPES];
  if (current instanceof Map) return current;
  if (current !== undefined && current !== null) return new Map();
  const box = new Map();
  root[STARTER_TYPES] = box;
  return box;
}

function readStarterMailbox(root = globalThis) {
  const current = root[STARTER_TYPES];
  const copy = new Map();
  if (!(current instanceof Map)) return copy;
  for (const [source, ids] of current) {
    const list = Array.isArray(ids) ? ids.filter((id) => Number.isSafeInteger(id) && id > 0) : [];
    copy.set(String(source), list);
  }
  return copy;
}

function starterMailboxStamp(root = globalThis) {
  const current = root[STARTER_TYPES];
  if (!(current instanceof Map)) return [];
  const stamp = [];
  for (const [source, ids] of current) stamp.push(source, ids, Array.isArray(ids) ? ids.length : -1);
  return stamp;
}

function sameStarterStamp(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function markStarterConsumer(root = globalThis, { active, external }) {
  const marker = Object.freeze({ version: 1, active: active === true, external: external === true });
  root[STARTER_CONSUMER] = marker;
  return marker;
}

module.exports = { STARTER_TYPES, STARTER_CONSUMER, starterMailbox, readStarterMailbox, starterMailboxStamp,
  sameStarterStamp, markStarterConsumer };
