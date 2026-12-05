"use strict";

const { bfs } = require("./bfs");
const { beltCaptureOnly } = require("./supply");

const STABLE = "STABLE";
const isId = (v) => Number.isSafeInteger(v) && v > 0;
const none = () => ({ intents: [], notes: [] });

function planBeltRelease(snapshot, supply, params, opts) {
  try {
    const E = params && params.empireBelt;
    if (!E || E.releaseEnabled !== true || !Number.isSafeInteger(E.releasePerReview) || E.releasePerReview <= 0) {
      return none();
    }
    if (!snapshot || !snapshot.entry || snapshot.entry.kind !== "empire") return none();
    if (!beltCaptureOnly(params, snapshot.border, snapshot.stationsMode)) return none();
    const rel = snapshot.release;
    if (!rel || rel.mode !== "ready" || !Array.isArray(rel.rows)) return none();
    if (!supply || !(supply.captureReach instanceof Map)) return none();
    const f = snapshot.factionId;
    const reach = supply.captureReach;
    const own = (m, id) => m instanceof Map && m.get(id) === f;
    const home = snapshot.faction ? snapshot.faction.homeSystemId : null;
    const stations = new Set((Array.isArray(snapshot.stations) ? snapshot.stations : []).map((s) => s && s.systemId));
    const theatre = E.theatreExempt === true && Array.isArray(snapshot.theatre) ? new Set(snapshot.theatre) : new Set();
    const exclude = opts && opts.exclude instanceof Set ? opts.exclude : new Set();
    const candidates = rel.rows.filter((r) => r && isId(r.systemId) && r.state === STABLE
      && r.capturedAt !== null && r.capturedAt !== undefined && !reach.has(r.systemId)
      && !own(snapshot.coreOwners, r.systemId) && !own(snapshot.bastionOwners, r.systemId)
      && r.systemId !== home && r.homeOwn !== true
      && !stations.has(r.systemId) && !theatre.has(r.systemId) && !exclude.has(r.systemId));
    const notes = rel.truncated === true ? ["BELT_RELEASE_TRUNCATED"] : [];
    if (candidates.length === 0) return { intents: [], notes };
    const dist = bfs([...reach.keys()], snapshot.neighbors, { maxJumps: params.routeMaxJumps,
      maxSystems: params.maxBfsSystems });
    const far = (id) => (dist.has(id) ? dist.get(id) : Infinity);
    const intents = candidates
      .map((r) => ({ systemId: r.systemId, jumps: far(r.systemId) }))
      .sort((x, y) => (y.jumps === x.jumps ? 0 : (y.jumps > x.jumps ? 1 : -1)) || x.systemId - y.systemId)
      .slice(0, E.releasePerReview)
      .map((x) => ({ type: "TERRITORY_RELEASE", systemId: x.systemId,
        jumps: Number.isFinite(x.jumps) ? x.jumps : null }));
    return { intents, notes: ["BELT_RELEASE_PLANNED", ...notes] };
  } catch (_err) {
    return none();
  }
}

module.exports = { planBeltRelease };
