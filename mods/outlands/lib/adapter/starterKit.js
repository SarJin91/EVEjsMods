"use strict";

const { starterBlueprintIds, starterParts } = require("../starter/pack");

const STARTER_TYPES = Symbol.for("evejs.blueprintResearch.starterTypes");
const STARTER_CONSUMER = Symbol.for("evejs.blueprintResearch.starterConsumer");
const SOURCE = "outlands";
const PARTS = Object.freeze(["survival", "mining"]);

function isHolder(root) {
  return root !== null && (typeof root === "object" || typeof root === "function");
}

/** @returns {"active"|"inactive"|"missing"} */
function consumerState(root) {
  const marker = isHolder(root) ? root[STARTER_CONSUMER] : undefined;
  if (!marker || typeof marker !== "object") return "missing";
  return marker.active === true && marker.external !== false ? "active" : "inactive";
}

function mailboxOf(root) {
  const current = root[STARTER_TYPES];
  if (current instanceof Map) return current;
  if (current !== undefined && current !== null) return null;
  const box = new Map();
  root[STARTER_TYPES] = box;
  return box;
}

/**
 * @returns {{ok:true, count:number, consumer:"active"|"inactive"|"missing", parts:string[]}|{ok:false, reason:string}}
 */
function offerStarterKit(root, settings) {
  if (!isHolder(root)) return { ok: false, reason: "NO_GLOBAL" };
  const box = mailboxOf(root);
  if (box === null) return { ok: false, reason: "MAILBOX_TAKEN" };
  const ids = starterBlueprintIds(settings);
  if (ids.length > 0) box.set(SOURCE, ids);
  else box.delete(SOURCE);
  return { ok: true, count: ids.length, consumer: consumerState(root), parts: starterParts(settings) };
}

function partsText(parts) {
  const on = Array.isArray(parts) ? parts : [];
  return PARTS.map((part) => `${part} ${on.includes(part) ? "on" : "off"}`).join(", ");
}

/** @returns {string} start line of the starter kit, without the log prefix */
function starterKitLine(offer, consumer) {
  if (!offer || offer.ok !== true) return `starter kit: not offered - ${(offer && offer.reason) || "UNKNOWN"}`;
  if (offer.count === 0) return "starter kit: off";
  if (consumer === "active") {
    return `starter kit: ${offer.count} blueprints offered through blueprintResearch (${partsText(offer.parts)})`;
  }
  if (consumer === "inactive") {
    return `starter kit: blueprintResearch starter types are off - ${offer.count} blueprints not offered`;
  }
  return "starter kit: blueprintResearch not loaded - install and enable it to get the starter blueprints";
}

module.exports = { STARTER_TYPES, STARTER_CONSUMER, SOURCE, consumerState, offerStarterKit, starterKitLine };
