"use strict";

const WRAPPED = Symbol.for("evejs.lne.fameMarket.v1");
const METHOD = "getMarketContext";
const SLOT_ORDER = Object.freeze(["fame", "corpMemory"]);
const DEFAULT_SLOT = "fame";

let installed = false;
const slots = new Map();
let calls = 0;
let modified = 0;
let failOpen = 0;
const failOpenBySlot = Object.fromEntries(SLOT_ORDER.map((name) => [name, 0]));
let refused = null;

function runSlots(out) {
  let cur = out;
  for (const name of SLOT_ORDER) {
    const fn = slots.get(name);
    if (!fn) continue;
    try {
      const next = fn(cur);
      if (next && typeof next === "object") cur = next;
    } catch (_err) {
      failOpen += 1;
      failOpenBySlot[name] += 1;
    }
  }
  return cur;
}

function makeWrapper(original) {
  const wrapper = function livingNewEdenFameMarket(...args) {
    const out = original.apply(this, args);
    if (slots.size === 0) return out;
    calls += 1;
    const next = runSlots(out);
    if (next !== out) modified += 1;
    return next;
  };
  Object.defineProperty(wrapper, "name", { value: `livingNewEden_${METHOD}` });
  for (const s of Object.getOwnPropertySymbols(original)) {
    if (s !== WRAPPED) wrapper[s] = original[s];
  }
  wrapper[WRAPPED] = true;
  return wrapper;
}

function install(marketRulesExports) {
  const e = marketRulesExports;
  if (!e || (typeof e !== "object" && typeof e !== "function")
    || !Object.prototype.hasOwnProperty.call(e, METHOD) || typeof e[METHOD] !== "function") {
    refused = "PRIMARY_MISSING";
    return { ok: false, reason: "PRIMARY_MISSING" };
  }
  if (e[METHOD][WRAPPED] === true) {
    installed = true;
    refused = null;
    return { ok: true, installed: true, alreadyInstalled: true };
  }
  const desc = Object.getOwnPropertyDescriptor(e, METHOD);
  if (Object.isFrozen(e) || !desc || (desc.writable !== true && typeof desc.set !== "function")) {
    refused = "SEAM_NOT_WRITABLE";
    return { ok: false, reason: "SEAM_NOT_WRITABLE" };
  }
  e[METHOD] = makeWrapper(e[METHOD]);
  installed = true;
  refused = null;
  return { ok: true, installed: true };
}

function setSlot(fn, name = DEFAULT_SLOT) {
  if (!SLOT_ORDER.includes(name)) return { ok: false, reason: "SLOT_NAME_INVALID" };
  if (fn !== null && typeof fn !== "function") return { ok: false, reason: "SLOT_INVALID" };
  if (fn === null) slots.delete(name);
  else slots.set(name, fn);
  return { ok: true };
}

function getStatus() {
  const state = installed ? "installed" : refused ? `refused:${refused}` : "not_loaded";
  return { installed, slot: slots.has(DEFAULT_SLOT), slots: SLOT_ORDER.filter((name) => slots.has(name)), calls,
    modified, failOpen, failOpenBySlot: { ...failOpenBySlot }, state };
}

module.exports = { install, setSlot, getStatus, WRAPPED, METHOD, SLOT_ORDER };
