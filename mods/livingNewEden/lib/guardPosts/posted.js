"use strict";

const posted = new Map();

function isPosted(fleetId) {
  return typeof fleetId === "string" && posted.has(fleetId);
}

function postedFactionOf(fleetId) {
  return isPosted(fleetId) ? posted.get(fleetId) : null;
}

function addPosted(fleetId, factionId) {
  if (typeof fleetId === "string" && fleetId !== "") posted.set(fleetId, factionId);
}

function removePosted(fleetId) {
  posted.delete(fleetId);
}

function replacePosted(entries) {
  posted.clear();
  for (const e of Array.isArray(entries) ? entries : []) {
    if (e && typeof e.fleetId === "string" && e.fleetId !== "") posted.set(e.fleetId, e.factionId);
  }
}

function clearPosted() {
  posted.clear();
}

function postedCount() {
  return posted.size;
}

module.exports = { isPosted, postedFactionOf, addPosted, removePosted, replacePosted, clearPosted, postedCount };
