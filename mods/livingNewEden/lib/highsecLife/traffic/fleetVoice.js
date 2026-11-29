"use strict";

const { EVENTS, PLACEHOLDERS, LINES, HINTS, STYLE, PROFANITY_CAP } = require("../data/fleetLines");
const { FLEET_VOICE_COUNTER_NAMES, TRAFFIC_METRICS } = require("../schema");
const { safeLinesOf, createLineLimiter } = require("../chatter");

const FLEET_EVENT = Object.freeze({ GREET: "GREET", HOP: "HOP", THREAT: "THREAT", LEAVE: "LEAVE" });
const PERMILLE = 1000;
const PLACEHOLDER_RE = /\{([A-Za-z]+)\}/g;
const MARKUP_RE = /[<>&]/g;
const BUCKET_PREFIX = "civ.miningFleet";
const VOICE_LANE = "voice";
const RECENT_LINES = 4;
const COOLDOWN_EVENTS = Object.freeze([FLEET_EVENT.HOP, FLEET_EVENT.THREAT]);

function bucketKeyOf(event) {
  return `${BUCKET_PREFIX}.${String(event).toLowerCase()}`;
}

function fillFleetLine(text, values, maxChars) {
  if (typeof text !== "string") return null;
  let bad = false;
  const out = text.replace(PLACEHOLDER_RE, (_m, name) => {
    const raw = PLACEHOLDERS.includes(name) && values && typeof values === "object" ? values[name] : undefined;
    const v = raw === null || raw === undefined ? "" : String(raw).replace(MARKUP_RE, "").trim();
    if (v === "") {
      bad = true;
      return "";
    }
    return v;
  });
  if (bad || out.includes("{") || out.includes("}")) return null;
  if (Number.isSafeInteger(maxChars) && out.length > maxChars) return null;
  return out;
}

function firstFitting(list, start, values, maxChars, recent) {
  let fallback = null;
  let fallbackAge = Infinity;
  for (let k = 0; k < list.length; k += 1) {
    const t = list[(start + k) % list.length];
    const text = fillFleetLine(t.text, values, maxChars);
    if (text === null) continue;
    const at = recent.lastIndexOf(t.id);
    if (at < 0) return { id: t.id, text };
    if (at < fallbackAge) {
      fallback = { id: t.id, text };
      fallbackAge = at;
    }
  }
  return fallback;
}

function indexOf(roll, length) {
  const i = Math.floor((Number.isFinite(roll) ? roll : 0) * length);
  return Math.min(Math.max(i, 0), length - 1);
}

function pickFleetLine(input) {
  const s = input && typeof input === "object" ? input : {};
  const rng = typeof s.rng === "function" ? s.rng : () => 0;
  const lineRoll = rng();
  const aiRoll = rng();
  const aiPick = rng();
  if (!EVENTS.includes(s.event)) return { ok: false, reason: "BAD_EVENT" };
  const values = s.values && typeof s.values === "object" ? s.values : {};
  const recent = Array.isArray(s.recentIds) ? s.recentIds : [];
  const list = LINES[s.event];
  const chosen = firstFitting(list, indexOf(lineRoll, list.length), values, s.maxChars, recent);
  if (!chosen) return { ok: false, reason: "NO_LINE" };
  const ai = s.ai;
  if (ai && Number.isSafeInteger(ai.permille) && aiRoll * PERMILLE < ai.permille) {
    const pool = safeLinesOf(ai, bucketKeyOf(s.event));
    const aiChosen = pool.length > 0 ? firstFitting(pool, indexOf(aiPick, pool.length), values, s.maxChars, recent)
      : null;
    if (aiChosen) return { ok: true, text: aiChosen.text, lineId: aiChosen.id, source: "ai" };
  }
  return { ok: true, text: chosen.text, lineId: chosen.id, source: "static" };
}

function fleetVoiceBucketEntries() {
  return Object.freeze(EVENTS.map((e) => Object.freeze({ key: bucketKeyOf(e), lane: VOICE_LANE,
    name: `miningFleet.${e.toLowerCase()}`, hint: HINTS[e], style: STYLE, profanityCap: PROFANITY_CAP,
    onDemand: true, placeholders: PLACEHOLDERS, lines: LINES[e] })));
}

function inRange(position, point, meters) {
  if (!position || !point) return false;
  const dx = position.x - point.x;
  const dy = position.y - point.y;
  const dz = position.z - point.z;
  const d2 = dx * dx + dy * dy + dz * dz;
  return Number.isFinite(d2) && d2 <= meters * meters;
}

function createFleetVoice(deps) {
  const V = deps && deps.V;
  if (!V || typeof V !== "object" || V.localGreetEnabled !== true) {
    return { ok: false, reason: "INVALID_SETTINGS", detail: "miningFleet.localGreetEnabled" };
  }
  const missing = ["send", "rng", "isAlive"].filter((k) => typeof deps[k] !== "function");
  if (missing.length > 0) return { ok: false, reason: "MISSING_DEPS", detail: missing.join(",") };
  const send = deps.send;
  const rng = deps.rng;
  const isAlive = deps.isAlive;
  const aiOverlay = typeof deps.aiOverlay === "function" ? deps.aiOverlay : null;
  const systemNameOf = typeof deps.systemNameOf === "function" ? deps.systemNameOf : null;
  const readNames = typeof deps.readNames === "function" ? deps.readNames : null;
  const metric = typeof deps.metric === "function" ? deps.metric : null;
  const counters = Object.fromEntries(FLEET_VOICE_COUNTER_NAMES.map((name) => [name, 0]));
  const byFleet = new Map();
  const lastGreetBySystem = new Map();
  const lastGreetByPlayer = new Map();
  const limiter = createLineLimiter(V.maxLinesPerMinute);

  function bump(name, n = 1) {
    if (n > 0 && Object.prototype.hasOwnProperty.call(counters, name)) counters[name] += n;
  }

  function soft(fn) {
    try {
      return fn();
    } catch (_err) {
      return null;
    }
  }

  function audienceOf(fleet, players) {
    if (!Array.isArray(players) || !fleet || !fleet.beltPoint) return [];
    const out = [];
    for (const p of players) {
      if (!p || !Number.isSafeInteger(p.characterId) || p.characterId <= 0 || !p.position) continue;
      if (p.inWarp !== false || p.cloaked !== false) continue;
      if (inRange(p.position, fleet.beltPoint, V.greetMeters)) out.push(p.characterId);
    }
    return out;
  }

  function playerNameOf(characterId) {
    if (!Number.isSafeInteger(characterId) || characterId <= 0 || !readNames) return null;
    const r = soft(() => readNames([characterId]));
    if (!r || r.ok !== true || !(r.names instanceof Map)) {
      bump("nameFailed");
      return null;
    }
    const name = r.names.get(characterId);
    return typeof name === "string" && name !== "" ? name : null;
  }

  function say(entry, systemId, kind, characterId, now) {
    const speaker = entry.speakers.find((s) => soft(() => isAlive(s.entityId)) === true);
    if (!speaker) {
      bump("noSpeaker");
      return false;
    }
    if (!limiter.tryTake(now)) {
      bump("rateLimited");
      return false;
    }
    const player = playerNameOf(characterId);
    const systemName = systemNameOf ? soft(() => systemNameOf(systemId)) : null;
    const ai = aiOverlay ? soft(() => aiOverlay()) : null;
    const values = { player, system: typeof systemName === "string" ? systemName : null };
    const pick = pickFleetLine({ event: kind, values, rng, ai, recentIds: entry.recent, maxChars: V.maxLineChars });
    if (!pick.ok) {
      bump("noLine");
      return false;
    }
    let sent = null;
    try {
      sent = send({ systemId, characterId: speaker.characterId, text: pick.text });
    } catch (_err) {
      sent = { ok: false, reason: "SEND_THREW" };
    }
    if (sent && sent.ok === true) {
      bump("lines");
      if (pick.source === "ai") bump("aiLines");
      if (metric) soft(() => metric("count", TRAFFIC_METRICS.fleetLines, 1));
      entry.recent.push(pick.lineId);
      while (entry.recent.length > RECENT_LINES) entry.recent.shift();
      return true;
    }
    const reason = sent && sent.reason;
    if (reason === "NOT_OCCUPANT") {
      bump("sendNotOccupant");
      entry.speakers = entry.speakers.filter((s) => s !== speaker);
    } else if (reason === "NO_SOCKET") {
      bump("sendNoSocket");
    } else {
      bump("sendOther");
    }
    return false;
  }

  function enlist(fleetId, speakers) {
    const list = Array.isArray(speakers) ? speakers.filter((s) => s && Number.isSafeInteger(s.entityId)
      && Number.isSafeInteger(s.characterId) && s.characterId > 0).map((s) => Object.freeze({ entityId: s.entityId,
      characterId: s.characterId })) : [];
    byFleet.set(fleetId, { speakers: list, greeted: new Set(), lastAt: new Map(), leaveSaid: false, recent: [] });
  }

  function observe(fleet, systemId, players, now) {
    const entry = fleet ? byFleet.get(fleet.fleetId) : null;
    if (!entry || players === null) return;
    for (const [id, at] of [...lastGreetByPlayer]) {
      if (at + V.greetCooldownPerPlayerMs <= now) lastGreetByPlayer.delete(id);
    }
    const fresh = audienceOf(fleet, players).filter((id) => !entry.greeted.has(id));
    if (fresh.length === 0) return;
    for (const id of fresh) entry.greeted.add(id);
    bump("greetSeen", fresh.length);
    const target = fresh.sort((a, b) => a - b).find((id) => !lastGreetByPlayer.has(id)
      || lastGreetByPlayer.get(id) + V.greetCooldownPerPlayerMs <= now);
    if (target === undefined) {
      bump("greetPlayerCooldown");
      return;
    }
    const last = lastGreetBySystem.get(systemId);
    if (last !== undefined && last + V.greetCooldownPerSystemMs > now) {
      bump("greetSystemCooldown");
      return;
    }
    if (say(entry, systemId, FLEET_EVENT.GREET, target, now)) {
      lastGreetBySystem.set(systemId, now);
      lastGreetByPlayer.set(target, now);
    }
  }

  function event(fleet, systemId, kind, players, now, extra) {
    const entry = fleet ? byFleet.get(fleet.fleetId) : null;
    if (!entry) return;
    if (kind === FLEET_EVENT.LEAVE) {
      if (entry.leaveSaid) return;
      entry.leaveSaid = true;
    } else if (COOLDOWN_EVENTS.includes(kind)) {
      const last = entry.lastAt.get(kind);
      if (last !== undefined && last + V.eventCooldownMs > now) {
        bump("eventCooldown");
        return;
      }
      entry.lastAt.set(kind, now);
    } else {
      bump("failed");
      return;
    }
    if (players === null) return;
    if (audienceOf(fleet, players).length === 0) {
      bump("noAudience");
      return;
    }
    say(entry, systemId, kind, extra && extra.characterId, now);
  }

  function forget(fleetId) {
    byFleet.delete(fleetId);
  }

  function clear() {
    byFleet.clear();
    lastGreetBySystem.clear();
    lastGreetByPlayer.clear();
  }

  function status() {
    return Object.freeze({ fleets: byFleet.size, counters: Object.freeze({ ...counters }) });
  }

  return { ok: true, voice: Object.freeze({ enlist, observe, event, forget, clear, status }) };
}

module.exports = { FLEET_EVENT, bucketKeyOf, fillFleetLine, pickFleetLine, fleetVoiceBucketEntries,
  createFleetVoice };
