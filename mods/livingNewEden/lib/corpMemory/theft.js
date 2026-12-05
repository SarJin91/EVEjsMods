"use strict";

const { CONTENT, EVENT_CATALOG, REWARD_EVENT_CATALOG, anomalyCatalogOf, richVeinCatalogOf,
  developedCatalogOf } = require("../events/catalog");
const { NEUTRAL_CONTENT_KEY } = require("../events/data/eventCatalog");
const { MAX_EVENT_KEY } = require("./schema");

const SKIP = Object.freeze({ NOT_OWN: "NOT_OWN", EXCLUDED: "EXCLUDED", NO_EVENT_ID: "NO_EVENT_ID",
  NO_EVENT: "NO_EVENT", NEUTRAL: "NEUTRAL", READ_FAILED: "READ_FAILED", INVALID: "INVALID" });
const SKIP_COUNTER = Object.freeze({ NOT_OWN: "theftSkipNotOwn", EXCLUDED: "theftSkipExcluded",
  NO_EVENT_ID: "theftSkipNoEvent", NO_EVENT: "theftSkipNoEvent", NEUTRAL: "theftSkipNeutral",
  READ_FAILED: "theftReadFailed", INVALID: "invalid" });
const MAX_DETAIL = 160;

const posInt = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);
const text = (v) => (typeof v === "string" && v !== "" ? v : null);
const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL);
const skip = (reason) => Object.freeze({ take: false, skip: reason });

function createSiteOwnerOf(config) {
  const types = new Map();
  for (const t of [...EVENT_CATALOG, ...REWARD_EVENT_CATALOG, ...anomalyCatalogOf(config), ...richVeinCatalogOf(config),
    ...developedCatalogOf(config)]) {
    if (t && typeof t.eventType === "string" && !types.has(t.eventType)) types.set(t.eventType, t);
  }
  return (event) => {
    const type = event && typeof event === "object" ? types.get(event.eventType) : null;
    if (!type || type.content === CONTENT.NEUTRAL) return 0;
    const reason = event.reason && typeof event.reason === "object" ? event.reason : {};
    // OPPONENT events store the aggressor in faction_id; the site content belongs to contentFactionId.
    const owner = posInt(reason.contentFactionId)
      || (type.content === CONTENT.OPPONENT ? 0 : posInt(event.factionId));
    if (!owner || owner === NEUTRAL_CONTENT_KEY) return 0;
    const list = type.templatesByFaction ? type.templatesByFaction[owner] : null;
    return Array.isArray(list) && list.length > 0 ? owner : 0;
  };
}

function theftOf(input) {
  const { win, readEvent, siteOwnerOf, now } = input || {};
  if (!win || typeof win !== "object") return skip(SKIP.INVALID);
  if (win.own !== true) return skip(SKIP.NOT_OWN);
  if (win.excluded === true) return skip(SKIP.EXCLUDED);
  const eventId = text(win.lneEventId);
  if (!eventId) return skip(SKIP.NO_EVENT_ID);
  const characterId = posInt(win.characterId);
  const systemId = posInt(win.systemId);
  const instanceId = posInt(win.instanceId);
  const contentKey = text(win.contentKey);
  const outcomeId = text(win.outcomeId);
  if (!characterId || !systemId || !instanceId || !contentKey || !outcomeId) return skip(SKIP.INVALID);
  let read;
  try {
    read = readEvent(eventId);
  } catch (_err) {
    return skip(SKIP.READ_FAILED);
  }
  if (!read || read.ok !== true) return skip(SKIP.READ_FAILED);
  if (!read.event) return skip(SKIP.NO_EVENT);
  const ownerId = posInt(siteOwnerOf(read.event));
  if (!ownerId) return skip(SKIP.NEUTRAL);
  const atMs = posInt(win.atMs) || (Number.isSafeInteger(now) && now >= 0 ? now : 0);
  return Object.freeze({ take: true, offense: Object.freeze({ characterId, ownerId, ownerKind: "faction",
    factionId: ownerId, kind: "theft", key: `hack:${instanceId}:${contentKey}:${outcomeId}`.slice(0, MAX_EVENT_KEY),
    systemId, atMs }) });
}

function startTheftSource(deps) {
  const { adapter, config, clock } = deps || {};
  const getEvents = deps && typeof deps.getEvents === "function" ? deps.getEvents : () => null;
  const bump = deps && typeof deps.bump === "function" ? deps.bump : () => {};
  const onOffense = deps && typeof deps.onOffense === "function" ? deps.onOffense : null;
  if (!adapter || typeof adapter.onSiteContainerHacked !== "function") {
    return { ok: false, reason: "SEAM_UNAVAILABLE", detail: "no onSiteContainerHacked" };
  }
  if (!onOffense || !clock || typeof clock.now !== "function") {
    return { ok: false, reason: "THEFT_START_FAILED", detail: "deps" };
  }
  const siteOwnerOf = createSiteOwnerOf(config);
  const readEvent = (eventId) => {
    const events = getEvents();
    if (!events || typeof events.getEvent !== "function") return { ok: false, reason: "EVENTS_UNAVAILABLE" };
    return events.getEvent(eventId);
  };
  let active = true;
  const listener = (win) => {
    if (!active) return;
    try {
      const r = theftOf({ win, readEvent, siteOwnerOf, now: clock.now() });
      if (!r.take) {
        bump(SKIP_COUNTER[r.skip]);
        return;
      }
      onOffense(r.offense);
    } catch (_err) {
      bump("theftListenerThrew");
    }
  };
  let sub;
  try {
    sub = adapter.onSiteContainerHacked(listener);
  } catch (err) {
    return { ok: false, reason: "SEAM_UNAVAILABLE", detail: messageOf(err) };
  }
  if (!sub || sub.ok !== true || typeof sub.unsubscribe !== "function") {
    return { ok: false, reason: String((sub && sub.reason) || "SEAM_UNAVAILABLE"),
      detail: String((sub && (sub.detail || sub.reason)) || "no result").slice(0, MAX_DETAIL) };
  }
  return { ok: true, unsubscribe() {
    if (!active) return;
    active = false;
    try {
      sub.unsubscribe();
    } catch (_err) {
    }
  }, getStatus: () => (active ? "on" : "off") };
}

module.exports = { theftOf, startTheftSource, createSiteOwnerOf, THEFT_SKIP: SKIP };
