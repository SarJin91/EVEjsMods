"use strict";

const SUPPRESSORS = Symbol.for("evejs.blueprintDrops.randomPoolSuppressors");

function mailbox(globalObj, create) {
  const current = globalObj[SUPPRESSORS];
  if (current instanceof Set) return current;
  if (!create) return null;
  const set = new Set();
  globalObj[SUPPRESSORS] = set;
  return set;
}

function register(id, globalObj = globalThis) {
  mailbox(globalObj, true).add(id);
  return { ok: true };
}

function unregister(id, globalObj = globalThis) {
  const set = mailbox(globalObj, false);
  return { ok: true, removed: set ? set.delete(id) : false };
}

module.exports = { SUPPRESSORS, register, unregister };
