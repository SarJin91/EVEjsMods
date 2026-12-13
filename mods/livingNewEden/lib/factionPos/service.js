"use strict";

const S = require("./schema");
const { layoutFor, towerTypeFor, batteryPositions } = require("./layouts");
const { STATE: EVENT_STATE } = require("../scheduler/schema");
const { parseTowerSize } = require("./settings");
const { createAbortSentinel } = require("../persistence/store");

const MAX_DETAIL = 120;
const DAY_HOURS = 24;
const DEPLOY_KEYS = "fuelQty,strontiumQty,towerId";
const PERMANENT_DEPLOY_REASONS = Object.freeze(["SPEC_INVALID", "TYPE_NOT_FOUND", "CHARTER_UNAVAILABLE",
  "FUEL_CONFIGURATION_UNAVAILABLE"]);
const NO_TREASURY = "NO_TREASURY";
const GUARD_ANCHOR_TOWER = "tower";
const GUARD_SPEC_UNREADABLE = "GPOST_SPEC_UNREADABLE";
const CLOSE_REFUSED = createAbortSentinel("factionPos.closeEndedGuard.refused");
const ANCHOR_READ_OK = Object.freeze(["ok", "skipped"]);
const LOST_EVENT_STATES = Object.freeze([EVENT_STATE.DONE, EVENT_STATE.QUARANTINED]);
const COUNTER_NAMES = Object.freeze(["requested", "deployed", "deployReplayed", "cancelled", "refunded",
  "refundSkipped", "escortRefunded", "anchorsUnread", "deployRetried", "reinforced", "offline", "vanished",
  "reconcilePasses", "reconcileErrors"]);
const METRIC_NAMES = Object.freeze({
  requested: "factionPos.requested",
  deployed: "factionPos.deployed",
  deployReplayed: "factionPos.deployReplayed",
  cancelled: "factionPos.cancelled",
  refunded: "factionPos.refunded",
  refundSkipped: "factionPos.refundSkipped",
  escortRefunded: "factionPos.escortRefunded",
  anchorsUnread: "factionPos.anchorsUnread",
  deployRetried: "factionPos.deployRetried",
  reinforced: "factionPos.reinforced",
  offline: "factionPos.offline",
  vanished: "factionPos.destroyed.VANISHED",
  reconcilePasses: "factionPos.reconcilePasses",
  reconcileErrors: "factionPos.reconcileErrors",
});

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isVec = (p) => isPlain(p) && [p.x, p.y, p.z].every(Number.isFinite);
const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL);
const escortRefundKey = (towerId) => `${S.refundKey(towerId)}:escort`;
const refuse = (reason, detail) => (detail === undefined ? { ok: false, reason: String(reason) }
  : { ok: false, reason: String(reason), detail: String(detail).slice(0, MAX_DETAIL) });

function call(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function parseDeployPayload(p) {
  if (!isPlain(p) || Object.keys(p).sort().join() !== DEPLOY_KEYS || !isId(p.towerId) || !isId(p.fuelQty)
    || !isCount(p.strontiumQty)) return null;
  return { towerId: p.towerId, fuelQty: p.fuelQty, strontiumQty: p.strontiumQty };
}

function supplyOf(needs, settings) {
  const fuelQty = Math.ceil(needs.fuelPerHour * DAY_HOURS * settings.fuelDays);
  const strontiumQty = Math.ceil(needs.strontiumPerHour * settings.reinforceHours);
  return { fuelQty: Math.max(1, fuelQty), strontiumQty: Math.max(0, strontiumQty) };
}

function createFactionPosService(deps) {
  const { store, repository, seam, scheduler, config, clock } = deps;
  const C = config.factionPos;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
  const telemetry = deps.telemetry || null;
  const counters = Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]));
  let state = "ready";
  let cursor = 0;
  let pendingCursor = 0;
  let lastRefusal = null;

  const stopped = () => state === "stopped";
  const on = () => C.enabled === true && !stopped();
  const now = () => call(() => clock.now(), 0);

  function bump(name, n = 1) {
    if (!(n > 0) || !Object.prototype.hasOwnProperty.call(counters, name)) return;
    counters[name] += n;
    if (!telemetry || typeof telemetry.count !== "function") return;
    try {
      telemetry.count(METRIC_NAMES[name], n);
    } catch (_err) {
    }
  }

  function log(line) {
    try {
      logger.log(line);
    } catch (_err) {
    }
  }

  function seamCall(name, ...args) {
    if (!seam || typeof seam[name] !== "function") return refuse("SEAM_UNAVAILABLE", name);
    const r = call(() => seam[name](...args), null);
    return isPlain(r) ? r : refuse("SEAM_UNAVAILABLE", name);
  }

  function tx(name, fn) {
    const r = store.transaction(name, fn);
    if (r && r.ok === true) return { ok: true, value: r.value };
    return refuse((r && r.reason) || "TX_FAILED");
  }

  function treasury() {
    return typeof deps.getTreasury === "function" ? call(deps.getTreasury, null) : null;
  }

  function requestBuildInTx(db, spec, ik) {
    if (!on()) return refuse("FPOS_OFF");
    const s = isPlain(spec) ? spec : {};
    if (typeof ik !== "string" || ik === "" || ik.length > S.MAX_REQUEST_KEY_LENGTH || !isId(s.factionId)
      || !isId(s.ownerCorpId) || !isId(s.systemId) || !S.ANCHOR_KINDS.includes(s.anchorKind) || !isId(s.anchorId)
      || !isVec(s.position) || !S.SIZES.includes(s.size) || typeof s.elite !== "boolean" || !isTime(s.at)
      || (s.escortIsk !== undefined && !isCount(s.escortIsk))) {
      return refuse("INVALID_INPUT", "spec");
    }
    const found = repository.getByRequestKey(db, ik);
    if (!found.ok) return found;
    if (found.tower) return { ok: true, duplicate: true, towerId: found.tower.towerId };
    const towerTypeId = towerTypeFor(s.factionId, s.size, s.elite);
    const layout = towerTypeId === null ? null : layoutFor(towerTypeId);
    if (layout === null) return refuse("NO_LAYOUT", `${s.factionId}:${s.size}`);
    const cooldown = repository.cooldownUntil(db, s.systemId);
    if (!cooldown.ok) return cooldown;
    if (cooldown.untilMs !== null && cooldown.untilMs > s.at) return refuse("FPOS_COOLDOWN", cooldown.untilMs);
    const counted = repository.countActive(db, { factionId: s.factionId, systemId: s.systemId });
    if (!counted.ok) return counted;
    const n = counted.counts;
    const over = n.system >= C.maxPerSystem ? "system" : n.faction >= C.maxPerFaction ? "faction"
      : n.world >= C.maxWorld ? "world" : null;
    if (over !== null) return refuse("FPOS_LIMIT", over);
    const taken = repository.listActiveAnchors(db, s.systemId);
    if (!taken.ok) return taken;
    if (taken.anchors.some((a) => a.anchorKind === s.anchorKind && a.anchorId === s.anchorId)) {
      return refuse("FPOS_LIMIT", "anchor");
    }
    const needs = seamCall("readFuelNeeds", towerTypeId, s.systemId);
    if (!needs.ok) return refuse("FUEL_NEEDS_UNKNOWN", needs.reason);
    const supply = supplyOf(needs, C);
    const isk = C.buildCostIsk + (s.escortIsk === undefined ? 0 : s.escortIsk);
    if (isk > 0) {
      const t = treasury();
      if (!t || typeof t.chargeWarSpendInTx !== "function") return refuse("TREASURY_OFF");
      const paid = t.chargeWarSpendInTx(db, { factionId: s.factionId, isk, at: s.at }, S.feeKey(ik));
      if (!paid || paid.ok !== true) return paid || refuse("TREASURY_OFF");
    }
    const ins = repository.insertPending(db, { requestKey: ik, factionId: s.factionId, ownerCorpId: s.ownerCorpId,
      systemId: s.systemId, anchorKind: s.anchorKind, anchorId: s.anchorId, position: s.position, towerTypeId,
      size: layout.size, elite: layout.elite, costIsk: C.buildCostIsk, at: s.at });
    if (!ins.ok) return ins;
    const towerId = ins.tower.towerId;
    const e = scheduler.enqueue(S.DEPLOY_EVENT_TYPE, String(towerId), s.at, { towerId, ...supply },
      S.deployKey(towerId), { tx: db, chained: true });
    if (!e || e.ok !== true) return refuse((e && e.reason) || "ENQUEUE_FAILED", "deploy");
    return { ok: true, duplicate: false, towerId, towerTypeId };
  }

  function towerOf(factionId, elite) {
    const size = parseTowerSize(C.towerSize);
    const typeId = size === null ? null : towerTypeFor(factionId, size, elite);
    const layout = typeId === null ? null : layoutFor(typeId);
    return layout === null ? null : { towerTypeId: typeId, forceFieldRadiusMeters: layout.forceFieldRadiusMeters };
  }

  function readForReview(db, factionId, opts) {
    if (!on()) return { ok: true, mode: "off" };
    if (!isId(factionId)) return refuse("INVALID_INPUT", "factionId");
    const ids = opts && Array.isArray(opts.systemIds) ? [...new Set(opts.systemIds.filter(isId))] : [];
    const at = opts && isTime(opts.at) ? opts.at : now();
    let world = 0;
    let faction = 0;
    let opened = 0;
    let unread = 0;
    const systems = [];
    for (const systemId of ids) {
      if (opened >= C.maxCandidateSystems) break;
      const counted = repository.countActive(db, { factionId, systemId });
      if (!counted.ok) return counted;
      world = counted.counts.world;
      faction = counted.counts.faction;
      const cooldown = repository.cooldownUntil(db, systemId);
      if (!cooldown.ok) return cooldown;
      const taken = repository.listActiveAnchors(db, systemId);
      if (!taken.ok) return taken;
      const open = counted.counts.system < C.maxPerSystem && (cooldown.untilMs === null || cooldown.untilMs <= at);
      if (open) opened += 1;
      const read = open ? seamCall("readAnchors", systemId, { maxAnchors: C.maxAnchorsRead }) : null;
      if (read !== null && !read.ok) unread += 1;
      systems.push({ systemId, live: counted.counts.system, cooldownUntil: cooldown.untilMs, taken: taken.anchors,
        anchors: read && read.ok ? read.anchors : [], anchorsRead: read === null ? "skipped" : read.ok ? "ok"
          : read.reason });
    }
    if (unread > 0) {
      bump("anchorsUnread", unread);
      lastRefusal = `readAnchors:${systems.find((s) => !ANCHOR_READ_OK.includes(s.anchorsRead)).anchorsRead}`;
    }
    return { ok: true, mode: "ready", world, faction, buildCostIsk: C.buildCostIsk,
      tower: towerOf(factionId, false), eliteTower: towerOf(factionId, true), systems };
  }

  function noteCommitted(value) {
    if (isPlain(value) && value.ok === true && value.duplicate !== true) bump("requested");
  }

  function refundInTx(db, tower, at) {
    if (!(tower.costIsk > 0)) return { ok: true, refunded: false };
    const t = treasury();
    const r = t && typeof t.creditIncomeInTx === "function"
      ? t.creditIncomeInTx(db, { factionId: tower.factionId, isk: tower.costIsk, at }, S.refundKey(tower.towerId))
      : refuse("TREASURY_OFF");
    if (r && r.ok === true) return { ok: true, refunded: true };
    if (r && r.reason === NO_TREASURY) return { ok: true, refunded: false };
    return r || refuse("TREASURY_OFF");
  }

  function guardPosts() {
    const g = typeof deps.getGuardPosts === "function" ? call(deps.getGuardPosts, null) : null;
    return g && typeof g.closeForAnchorInTx === "function" ? g : null;
  }

  function closeGuardInTx(db, tower, at) {
    const g = guardPosts();
    if (!g) return { ok: true, post: null };
    const closed = g.closeForAnchorInTx(db, GUARD_ANCHOR_TOWER, tower.towerId, at);
    if (!closed || closed.ok !== true) return closed || refuse("GPOST_CLOSE_FAILED");
    if (!(closed.unusedPrepaidIsk > 0)) return { ok: true, post: closed, escortRefunded: 0 };
    const t = treasury();
    const r = t && typeof t.creditIncomeInTx === "function"
      ? t.creditIncomeInTx(db, { factionId: tower.factionId, isk: closed.unusedPrepaidIsk, at },
        escortRefundKey(tower.towerId))
      : refuse("TREASURY_OFF");
    if (r && r.ok === true) {
      return { ok: true, post: closed, escortRefunded: r.duplicate === true ? 0 : closed.unusedPrepaidIsk };
    }
    if (r && r.reason === NO_TREASURY) return { ok: true, post: closed, escortRefunded: 0 };
    return r || refuse("TREASURY_OFF");
  }

  function noteGuardClosed(post, escortRefunded) {
    const g = guardPosts();
    if (g && typeof g.noteClosed === "function" && post) call(() => g.noteClosed(post), null);
    if (escortRefunded > 0) bump("escortRefunded");
  }

  function readGuardAnchorEndedInTx(db, towerId) {
    if (!on()) return refuse("FPOS_OFF");
    if (!isId(towerId)) return refuse("INVALID_INPUT", "towerId");
    const got = repository.getById(db, towerId);
    if (!got.ok) return got;
    if (!got.tower) return refuse("TOWER_NOT_FOUND", towerId);
    return { ok: true, ended: S.END_STATES.includes(got.tower.state) };
  }

  /** Closes the guard post left open by an ended tower; the refund and the closing commit together or not at all. */
  function closeEndedGuard(towerId, at) {
    if (!on()) return refuse("FPOS_OFF");
    if (!isId(towerId) || !isTime(at)) return refuse("INVALID_INPUT", "closeEndedGuard");
    let refusal = null;
    const abort = (r) => {
      refusal = r;
      throw CLOSE_REFUSED;
    };
    const w = tx("factionPos.closeEndedGuard", (db) => {
      const got = repository.getById(db, towerId);
      if (!got.ok) abort(got);
      if (!got.tower || !S.END_STATES.includes(got.tower.state)) return { post: null, escortRefunded: 0 };
      const g = closeGuardInTx(db, got.tower, at);
      if (!g.ok) abort(g);
      return { post: g.post, escortRefunded: g.escortRefunded || 0, state: got.tower.state };
    });
    if (!w.ok) return refuse((refusal && refusal.reason) || w.reason, refusal ? refusal.detail : undefined);
    const { post, escortRefunded } = w.value;
    if (!post || post.closed !== true) return { ok: true, closed: false };
    noteGuardClosed(post, escortRefunded);
    log(`factionPos: guard post ${post.postId} of ended tower ${towerId} (${w.value.state}) closed`
      + `${escortRefunded > 0 ? `, escort ${escortRefunded} ISK refunded` : ""}`);
    return { ok: true, closed: true, postId: post.postId, escortRefunded };
  }

  function cancelOutcome(row, at, reason, detail) {
    return { ok: true, outcome: "DEPLOY_FAILED",
      effect: (db) => {
        const cur = repository.getById(db, row.towerId);
        if (!cur.ok) return cur;
        if (!cur.tower || cur.tower.state !== S.PENDING_DEPLOY) return { ok: true, skipped: true };
        let refunded = false;
        let guard = null;
        let guardLeftOpen = null;
        const r = repository.end(db, { tower: cur.tower, to: S.CANCELLED, reason: "DEPLOY_FAILED", at }, (inner) => {
          const paid = refundInTx(inner, cur.tower, at);
          if (!paid.ok) return paid;
          refunded = paid.refunded;
          const g = closeGuardInTx(inner, cur.tower, at);
          if (g.ok) guard = g;
          else if (g.reason === GUARD_SPEC_UNREADABLE) guardLeftOpen = g.detail;
          else return g;
          return paid;
        });
        if (!r.ok) return r;
        return { ok: true, cancelled: r.duplicate !== true, refunded, guardPost: guard ? guard.post : null,
          guardLeftOpen, escortRefunded: guard ? guard.escortRefunded || 0 : 0 };
      },
      onCommitted: (v) => {
        if (!v || v.cancelled !== true) return;
        noteGuardClosed(v.guardPost, v.escortRefunded);
        bump("cancelled");
        bump(v.refunded ? "refunded" : "refundSkipped");
        lastRefusal = `deploy:${reason}`;
        log(`factionPos: tower ${row.towerId} of ${row.factionId} in ${row.systemId} not deployed (${reason}`
          + `${detail ? ` ${detail}` : ""}) - CANCELLED, ${v.refunded ? "cost refunded" : "no treasury to refund"}`
          + `${v.guardPost && v.guardPost.closed ? `, guard post ${v.guardPost.postId} closed` : ""}`
          + `${v.guardLeftOpen ? `, guard post ${v.guardLeftOpen} left open (unreadable spec)` : ""}`
          + `${v.escortRefunded > 0 ? `, escort ${v.escortRefunded} ISK refunded` : ""}`);
      } };
  }

  function onDeploy(ev, hctx) {
    try {
      const p = parseDeployPayload(ev && ev.payload);
      if (!p) return { ok: false, reason: "FPOS_PAYLOAD_INVALID", permanent: true };
      if (!on()) return refuse("FPOS_STOPPED");
      const at = hctx && isTime(hctx.now) ? hctx.now : now();
      const got = tx("factionPos.deployRead", (db) => repository.getById(db, p.towerId));
      if (!got.ok || !got.value || !got.value.ok) return refuse((got.value && got.value.reason) || got.reason);
      const row = got.value.tower;
      if (!row || row.state !== S.PENDING_DEPLOY) return { ok: true, outcome: "STALE" };
      const layout = layoutFor(row.towerTypeId);
      if (layout === null) return cancelOutcome(row, at, "NO_LAYOUT");
      const modules = layout.modules;
      const ring = batteryPositions(row.position, layout.forceFieldRadiusMeters, modules.length,
        C.batteryRingFraction);
      if (ring.length !== modules.length) return cancelOutcome(row, at, "SPEC_INVALID", "battery ring");
      const d = seamCall("deployTower", { rowId: row.towerId, ownerCorpId: row.ownerCorpId, systemId: row.systemId,
        towerTypeId: row.towerTypeId, position: row.position, fuelQty: p.fuelQty, strontiumQty: p.strontiumQty,
        modules: modules.map((m, i) => ({ slot: m.slot, typeId: m.typeId, position: ring[i],
          ammoTypeId: m.ammoTypeId, ammoQty: m.ammoTypeId === null ? 0 : (m.ammoQty || 0) })),
        fireStanding: C.fireStanding });
      if (!d.ok) {
        if (PERMANENT_DEPLOY_REASONS.includes(d.reason)) return cancelOutcome(row, at, d.reason, d.detail);
        bump("deployRetried");
        lastRefusal = `deploy:${d.reason}`;
        return refuse(d.reason, d.detail);
      }
      if (!Array.isArray(d.moduleItemIds) || d.moduleItemIds.length !== modules.length) {
        bump("deployRetried");
        lastRefusal = "deploy:MODULES_MISMATCH";
        return refuse("MODULES_MISMATCH", `${Array.isArray(d.moduleItemIds) ? d.moduleItemIds.length : 0}`);
      }
      const o = seamCall("onlineTower", d.towerItemId, { loadedSceneOnly: false });
      if (!o.ok) {
        bump("deployRetried");
        lastRefusal = `online:${o.reason}`;
        return refuse(o.reason, o.detail);
      }
      if (o.refused.length > 0) {
        log(`factionPos: tower ${row.towerId} online with ${o.refused.length} batteries refused `
          + `(${o.refused.map((x) => x.reason).join(",")})`);
      }
      return { ok: true, outcome: d.granted === 0 ? "DEPLOYED_REPLAY" : "DEPLOYED",
        effect: (db) => {
          const cur = repository.getById(db, row.towerId);
          if (!cur.ok) return cur;
          if (!cur.tower || cur.tower.state !== S.PENDING_DEPLOY) return { ok: true, skipped: true };
          const r = repository.activate(db, { tower: cur.tower, itemId: d.towerItemId,
            modules: modules.map((m, i) => ({ slot: m.slot, typeId: m.typeId, ammoTypeId: m.ammoTypeId,
              itemId: d.moduleItemIds[i] })), at });
          return r.ok ? { ok: true, tower: r.tower } : r;
        },
        onCommitted: (v) => {
          if (!v || !v.tower) return;
          bump(d.granted === 0 ? "deployReplayed" : "deployed");
          log(`factionPos: tower ${row.towerId} (item ${d.towerItemId}) of ${row.factionId} online in `
            + `${row.systemId}, batteries ${o.modulesOnline}/${modules.length}`);
        } };
    } catch (err) {
      return refuse("FPOS_DEPLOY_FAILED", messageOf(err));
    }
  }

  function decide(row, read) {
    if (read.exists !== true) return { end: true, reason: "VANISHED" };
    if (row.state !== S.ONLINE) return null;
    if (isTime(read.reinforcedUntilMs)) return { to: S.REINFORCED, reinforcedUntil: read.reinforcedUntilMs };
    if (read.online !== true) return { to: S.OFFLINE };
    return null;
  }

  function deployLost(towerId) {
    if (!scheduler || typeof scheduler.findByKey !== "function") return false;
    const f = call(() => scheduler.findByKey(S.deployKey(towerId)), null);
    if (!isPlain(f) || f.ok !== true) return false;
    return f.found !== true || (isPlain(f.event) && LOST_EVENT_STATES.includes(f.event.state));
  }

  function abandonLost(t) {
    const page = tx("factionPos.pendingRead", (db) => {
      const p = repository.listPendingBefore(db, { createdBefore: Math.max(0, t - C.pendingGraceMs),
        afterId: pendingCursor, limit: C.reviewBatch });
      if (!p.ok) return p;
      const list = p.towers.map((row) => {
        const layout = layoutFor(row.towerTypeId);
        return { row, slots: layout === null ? [] : layout.modules.map((x) => x.slot) };
      });
      return { ok: true, list, truncated: p.truncated };
    });
    if (!page.ok || !page.value || !page.value.ok) {
      lastRefusal = `pending:${(page.value && page.value.reason) || page.reason}`;
      return { abandoned: 0, held: 0 };
    }
    const seen = page.value.list;
    pendingCursor = page.value.truncated && seen.length > 0 ? seen[seen.length - 1].row.towerId : 0;
    let abandoned = 0;
    let held = 0;
    for (const { row, slots } of page.value.list) {
      if (!deployLost(row.towerId)) continue;
      const removed = seamCall("removeTower", { rowId: row.towerId, ownerCorpId: row.ownerCorpId, slots });
      if (!removed.ok) {
        held += 1;
        lastRefusal = `removeTower:${removed.reason}`;
        continue;
      }
      const cancel = cancelOutcome(row, t, "ABANDONED", `${removed.removed} items removed`);
      const w = tx("factionPos.abandon", cancel.effect);
      if (!w.ok || !w.value || w.value.ok !== true) {
        held += 1;
        lastRefusal = `abandon:${(w.value && w.value.reason) || w.reason}`;
        continue;
      }
      cancel.onCommitted(w.value);
      if (w.value.cancelled === true) abandoned += 1;
    }
    return { abandoned, held };
  }

  function reconcile(at) {
    try {
      if (!on()) return refuse("FPOS_OFF");
      const t = isTime(at) ? at : now();
      const page = tx("factionPos.reconcileRead", (db) => repository.listStanding(db, { afterId: cursor,
        limit: C.reviewBatch }));
      if (!page.ok || !page.value || !page.value.ok) {
        bump("reconcileErrors");
        return refuse((page.value && page.value.reason) || page.reason);
      }
      const changes = [];
      let unread = 0;
      for (const row of page.value.towers) {
        const read = seamCall("readTower", row.itemId);
        if (!read.ok) {
          unread += 1;
          lastRefusal = `readTower:${read.reason}`;
          continue;
        }
        const step = decide(row, read);
        if (step !== null) changes.push({ row, step });
      }
      const written = tx("factionPos.reconcile", (db) => {
        const out = { reinforced: 0, offline: 0, vanished: 0 };
        for (const { row, step } of changes) {
          const cur = repository.getById(db, row.towerId);
          if (!cur.ok || !cur.tower || cur.tower.version !== row.version) continue;
          const r = step.end === true
            ? repository.end(db, { tower: cur.tower, to: S.DESTROYED, reason: step.reason, at: t })
            : repository.transition(db, { tower: cur.tower, to: step.to, reinforcedUntil: step.reinforcedUntil,
              at: t });
          if (!r.ok || r.duplicate) continue;
          if (step.end === true) out.vanished += 1;
          else if (step.to === S.REINFORCED) out.reinforced += 1;
          else out.offline += 1;
        }
        return out;
      });
      if (!written.ok) {
        bump("reconcileErrors");
        return refuse(written.reason);
      }
      const list = page.value.towers;
      cursor = page.value.truncated && list.length > 0 ? list[list.length - 1].towerId : 0;
      const w = written.value;
      bump("reinforced", w.reinforced);
      bump("offline", w.offline);
      bump("vanished", w.vanished);
      const lost = abandonLost(t);
      bump("reconcilePasses");
      return { ok: true, checked: list.length, unread, reinforced: w.reinforced, offline: w.offline,
        vanished: w.vanished, abandoned: lost.abandoned, held: lost.held, next: cursor === 0 ? null : cursor };
    } catch (err) {
      bump("reconcileErrors");
      return refuse("FPOS_RECONCILE_FAILED", messageOf(err));
    }
  }

  function getStatus() {
    return Object.freeze({ state, enabled: C.enabled === true, cursor, lastRefusal, counters: { ...counters } });
  }

  function stop() {
    state = "stopped";
  }

  return Object.freeze({ requestBuildInTx, noteCommitted, readForReview, readGuardAnchorEndedInTx, closeEndedGuard,
    onDeploy, reconcile, getStatus, stop, isStopped: stopped });
}

module.exports = { createFactionPosService, parseDeployPayload, supplyOf, PERMANENT_DEPLOY_REASONS, COUNTER_NAMES,
  METRIC_NAMES };
