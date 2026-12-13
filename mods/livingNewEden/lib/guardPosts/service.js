"use strict";

const S = require("./schema");
const P = require("./policy");
const idx = require("./posted");

const MAX_DETAIL = 120;
const COUNTER_NAMES = Object.freeze(["attached", "held", "understrength", "lost", "closed",
  "reconcilePasses", "reconcileErrors", "orphansClosed", "orphansHeld", "specUnreadable"]);
const ANCHOR = Object.freeze({ OPEN: "open", ENDED: "ended", UNKNOWN: "unknown" });

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const isTime = (v) => Number.isSafeInteger(v) && v >= 0;
const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL);
const refuse = (reason, detail) => (detail === undefined ? { ok: false, reason: String(reason) }
  : { ok: false, reason: String(reason), detail: String(detail).slice(0, MAX_DETAIL) });

function call(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function createGuardPostsService(deps) {
  const { store, repository, config, clock } = deps;
  const C = config.guardPosts;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
  const counters = Object.fromEntries(COUNTER_NAMES.map((n) => [n, 0]));
  let state = "ready";
  const unreadableSeen = new Set();
  let cursor = 0;
  let lastRefusal = null;

  const stopped = () => state === "stopped";
  const on = () => C.enabled === true && !stopped();
  const now = () => call(() => clock.now(), 0);
  const bump = (name, n = 1) => {
    if (n > 0) counters[name] += n;
  };

  function log(line) {
    try {
      logger.log(line);
    } catch (_err) {
    }
  }

  function tx(name, fn) {
    const r = store.transaction(name, fn);
    if (r && r.ok === true) return { ok: true, value: r.value };
    return refuse((r && r.reason) || "TX_FAILED");
  }

  function fleetsRepo() {
    const f = typeof deps.getFleets === "function" ? call(deps.getFleets, null) : null;
    return f && f.repository && typeof f.repository.getFleets === "function" ? f.repository : null;
  }

  const factionPos = () => call(deps.getFactionPos, null);

  /** ENDED only when the tower row was read in an end state; a failed read is UNKNOWN and never closes a post. */
  function anchorStateInTx(db, post) {
    if (post.anchorKind !== S.TOWER || typeof deps.getFactionPos !== "function") return ANCHOR.OPEN;
    const r = call(() => factionPos().readGuardAnchorEndedInTx(db, post.anchorRef), null);
    if (!r || r.ok !== true) return ANCHOR.UNKNOWN;
    return r.ended === true ? ANCHOR.ENDED : ANCHOR.OPEN;
  }

  function hiddenFromReview(db, post) {
    const anchor = anchorStateInTx(db, post);
    if (anchor === ANCHOR.UNKNOWN) return post.state === S.FORMING && post.fleetId === null;
    return anchor === ANCHOR.ENDED;
  }

  function reportUnreadable(post) {
    if (unreadableSeen.has(post.postId)) return;
    unreadableSeen.add(post.postId);
    bump("specUnreadable");
    log(`guardPosts: post ${post.postId} of ${post.anchorKind} ${post.anchorRef} has an unreadable spec, `
      + "it stays open and gets no new fleet until the row is repaired");
  }

  function closeOrphans(posts, at) {
    const out = { closed: 0, held: 0 };
    for (const post of posts) {
      const towerId = post.anchorRef;
      const r = call(() => factionPos().closeEndedGuard(towerId, at), null);
      if (r && r.ok === true) {
        if (r.closed === true) out.closed += 1;
        continue;
      }
      out.held += 1;
      const why = (r && r.reason) || "THREW";
      lastRefusal = `closeEndedGuard:${why}`;
      if (why === S.SPEC_UNREADABLE) reportUnreadable(post);
      else log(`guardPosts: post of ended tower ${towerId} stays open (${why}), the next pass retries`);
    }
    bump("orphansClosed", out.closed);
    bump("orphansHeld", out.held);
    return out;
  }

  function openPostInTx(db, spec) {
    if (!on()) return refuse("GPOST_OFF");
    const s = isPlain(spec) ? spec : {};
    if (!S.ANCHOR_KINDS.includes(s.anchorKind) || !isId(s.anchorRef) || !isId(s.factionId) || !isId(s.systemId)
      || !isTime(s.at)) return refuse("INVALID_INPUT", "spec");
    const frozen = P.normalizeSpec({ ...(isPlain(s.spec) ? s.spec : {}), orbitMarginMeters: C.orbitMarginMeters,
      leashMeters: C.leashMeters });
    if (frozen === null) return refuse("INVALID_INPUT", "composition");
    const r = repository.insertForming(db, { anchorKind: s.anchorKind, anchorRef: s.anchorRef,
      factionId: s.factionId, systemId: s.systemId, spec: frozen, at: s.at });
    if (!r.ok) return r;
    if (r.duplicate) return { ok: false, reason: "GPOST_EXISTS", detail: String(r.post.postId) };
    return { ok: true, postId: r.post.postId };
  }

  function attachFleetInTx(db, change) {
    if (!on()) return refuse("GPOST_OFF");
    const c = isPlain(change) ? change : {};
    if (!isId(c.postId) || !isId(c.expectedVersion) || typeof c.fleetId !== "string" || !isTime(c.at)) {
      return refuse("INVALID_INPUT", "attach");
    }
    const got = repository.getById(db, c.postId);
    if (!got.ok) return got;
    const post = got.post;
    if (!post || post.version !== c.expectedVersion) return refuse("VERSION_CONFLICT", "post");
    if (!P.needsFleet(post, c.at)) return refuse("GPOST_NOT_DUE", post.state);
    if (anchorStateInTx(db, post) === ANCHOR.ENDED) return refuse("GPOST_ANCHOR_ENDED", post.anchorRef);
    const r = repository.transition(db, { post, to: post.state, fleetId: c.fleetId, refillAfter: null, at: c.at });
    if (!r.ok) return r;
    if (r.duplicate) return refuse("NESTED_KEY_REUSED", S.stateKey(post.postId, post.version));
    return { ok: true, postId: post.postId, released: post.fleetId, fleetId: c.fleetId, factionId: post.factionId };
  }

  function noteAttached(value) {
    if (!isPlain(value) || typeof value.fleetId !== "string") return;
    if (typeof value.released === "string") idx.removePosted(value.released);
    if (on()) idx.addPosted(value.fleetId, value.factionId);
    bump("attached");
  }

  function closeForAnchorInTx(db, anchorKind, anchorRef, at) {
    if (!S.ANCHOR_KINDS.includes(anchorKind) || !isId(anchorRef) || !isTime(at)) {
      return refuse("INVALID_INPUT", "anchor");
    }
    const got = repository.getOpenByAnchor(db, anchorKind, anchorRef);
    if (!got.ok) return got;
    if (!got.post) return { ok: true, closed: false, released: null, unusedPrepaidIsk: 0 };
    const post = got.post;
    const unstarted = post.state === S.FORMING && post.fleetId === null;
    if (unstarted && post.spec === null) return refuse(S.SPEC_UNREADABLE, post.postId);
    const r = repository.transition(db, { post, to: S.CLOSED, fleetId: post.fleetId, refillAfter: null, at });
    if (!r.ok) return r;
    const closed = r.duplicate !== true;
    const unused = closed && unstarted ? post.spec.prepaidIsk : 0;
    return { ok: true, closed, postId: post.postId, released: post.fleetId, unusedPrepaidIsk: unused };
  }

  function noteClosed(value) {
    if (!isPlain(value) || value.closed !== true) return;
    if (typeof value.released === "string") idx.removePosted(value.released);
    bump("closed");
  }

  /** At most reviewBatch posts to plan, plus every manned post with an unreadable spec (spec null) to keep its fleet. */
  function readForReview(db, factionId) {
    if (!on()) return { ok: true, mode: "off" };
    if (!isId(factionId)) return refuse("INVALID_INPUT", "factionId");
    const shown = [];
    let planned = 0;
    let afterId = 0;
    let more = true;
    while (more) {
      const r = repository.listOpenForFaction(db, factionId, { afterId, limit: C.reviewBatch });
      if (!r.ok) return r;
      for (const p of r.posts) {
        if (p.spec === null) {
          if (p.fleetId !== null) shown.push(p);
        } else if (planned < C.reviewBatch && !hiddenFromReview(db, p)) {
          shown.push(p);
          planned += 1;
        }
      }
      more = r.truncated;
      if (more) afterId = r.posts[r.posts.length - 1].postId;
    }
    return { ok: true, mode: "ready", posts: shown.map((p) => ({ postId: p.postId, version: p.version,
      anchorKind: p.anchorKind, anchorRef: p.anchorRef, systemId: p.systemId, fleetId: p.fleetId, state: p.state,
      refillAfter: p.refillAfter, spec: p.spec })) };
  }

  function rebuildIndex() {
    const r = tx("guardPosts.indexRead", (db) => repository.listPostedFleets(db));
    if (!r.ok || !r.value || !r.value.ok) return refuse((r.value && r.value.reason) || r.reason);
    if (on()) idx.replacePosted(r.value.entries);
    return { ok: true, posted: r.value.entries.length };
  }

  function reconcile(at) {
    try {
      if (!on()) return refuse("GPOST_OFF");
      const t = isTime(at) ? at : now();
      const repo = fleetsRepo();
      if (!repo) {
        bump("reconcileErrors");
        lastRefusal = "fleets:unavailable";
        return refuse("FLEETS_UNAVAILABLE");
      }
      const written = tx("guardPosts.reconcile", (db) => {
        const page = repository.listOpen(db, { afterId: cursor, limit: C.reviewBatch });
        if (!page.ok) return page;
        const ids = page.posts.map((p) => p.fleetId).filter((id) => typeof id === "string");
        const got = repo.getFleets(db, ids);
        if (!got.ok) return got;
        const byId = new Map(got.fleets.map((f) => [f.fleetId, f]));
        const out = { checked: page.posts.length, held: 0, understrength: 0, lost: 0, released: [], ended: [],
          unreadable: [], truncated: page.truncated, last: page.posts.length > 0 ? page.posts[page.posts.length - 1].postId : 0 };
        for (const post of page.posts) {
          if (anchorStateInTx(db, post) === ANCHOR.ENDED) {
            out.ended.push(post);
            continue;
          }
          if (post.spec === null) {
            out.unreadable.push(post);
            continue;
          }
          const f = post.fleetId === null ? null : byId.get(post.fleetId);
          const fleet = f ? { state: f.state, shipCount: f.shipCount, systemId: f.currentSystemId } : null;
          const step = P.decideReconcile(post, fleet, post.spec, C, t);
          if (step === null) continue;
          const r = repository.transition(db, { post, to: step.to, fleetId: step.fleetId,
            refillAfter: step.refillAfter, at: t });
          if (!r.ok || r.duplicate) continue;
          if (step.to === S.HELD) out.held += 1;
          else if (step.released !== null) {
            out.lost += 1;
            out.released.push(step.released);
          } else out.understrength += 1;
        }
        return { ok: true, ...out };
      });
      if (!written.ok || !written.value || written.value.ok !== true) {
        bump("reconcileErrors");
        lastRefusal = `reconcile:${(written.value && written.value.reason) || written.reason}`;
        return refuse((written.value && written.value.reason) || written.reason);
      }
      const w = written.value;
      cursor = w.truncated ? w.last : 0;
      bump("held", w.held);
      bump("understrength", w.understrength);
      bump("lost", w.lost);
      for (const post of w.unreadable) reportUnreadable(post);
      const orphans = closeOrphans(w.ended, t);
      bump("reconcilePasses");
      if (cursor === 0) rebuildIndex();
      else for (const id of w.released) idx.removePosted(id);
      return { ok: true, checked: w.checked, held: w.held, understrength: w.understrength, lost: w.lost,
        orphansClosed: orphans.closed, orphansHeld: orphans.held, next: cursor === 0 ? null : cursor };
    } catch (err) {
      bump("reconcileErrors");
      return refuse("GPOST_RECONCILE_FAILED", messageOf(err));
    }
  }

  function getStatus() {
    return Object.freeze({ state, enabled: C.enabled === true, cursor, posted: idx.postedCount(), lastRefusal,
      counters: { ...counters } });
  }

  function stop() {
    if (stopped()) return;
    state = "stopped";
    idx.clearPosted();
    log("guardPosts: stopped, posted fleets returned to the pool");
  }

  return Object.freeze({ openPostInTx, attachFleetInTx, noteAttached, closeForAnchorInTx, noteClosed, readForReview,
    rebuildIndex, reconcile, getStatus, stop, isStopped: stopped, isPosted: idx.isPosted });
}

module.exports = { createGuardPostsService, COUNTER_NAMES };
