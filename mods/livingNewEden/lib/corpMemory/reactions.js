"use strict";

const { performance } = require("node:perf_hooks");
const { createPoller } = require("../presence/poller");
const { TIER, FAVOR_TIER, REACTION_NOTICE_KIND, REACTION_AGGREGATE, EVENT_TYPE, REACTION_PAYLOAD_VERSION,
  REACTION_COUNTER_NAMES } = require("./schema");
const { mailTierOf, mailKeyOf, mailLineOf, planGrudgeBounty, planFavorMail,
  reactionSettingsOf } = require("./reactionRules");
const { registerCorpMemoryView } = require("./view");

const CORP_MEMORY_REACTIONS_METHODS = Object.freeze(["getStatus", "runPass", "stop"]);

const METRIC_MAIL = "corpMemory.reactionMail";
const METRIC_FAVOR_MAIL = "corpMemory.favorMail";
const METRIC_BOUNTY = "corpMemory.reactionBounty";
const METRIC_PASS_MS = "corpMemory.reactionPassMs";

const WORK_CLASS = "MAINTENANCE";
const BOUNTY_GRUDGE_LIMIT = 8;
const MS_DECIMALS = 100;
const MAX_DETAIL = 160;

const BOUNTY_OUTCOME_COUNTERS = Object.freeze({ created: "bountyPosted", duplicate: "bountyDuplicate",
  skippedOpen: "bountySkippedOpen", noGang: "bountyNoGang", gangNotReady: "bountyGangNotReady",
  disabled: "bountyDisabled" });
const BOUNTY_DONE = Object.freeze(["created", "duplicate", "skippedOpen"]);

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const messageOf = (err) => String((err && err.message) || err).slice(0, MAX_DETAIL);

function safeCall(fn, fallback = null) {
  try {
    return typeof fn === "function" ? fn() : fallback;
  } catch (_err) {
    return fallback;
  }
}

function zeroCounters() {
  return Object.freeze(Object.fromEntries(REACTION_COUNTER_NAMES.map((n) => [n, 0])));
}

function createUnavailableCorpMemoryReactions(reason, detail) {
  const why = String(reason || "CORP_MEMORY_REACTIONS_UNAVAILABLE");
  const status = Object.freeze({ state: "unavailable", reason: why, ...(detail ? { detail: String(detail) } : {}),
    mail: Object.freeze({ enabled: false }), local: Object.freeze({ enabled: false }),
    favor: Object.freeze({ mailEnabled: false, inviteEnabled: false, newsEnabled: false }),
    bounty: Object.freeze({ enabled: false, tracked: 0, noGangFactions: Object.freeze([]) }),
    hunt: Object.freeze({ enabled: false }), counters: zeroCounters(), lastRefusal: null });
  return Object.freeze({ getStatus: () => status, runPass() {}, stop() {} });
}

function createReactions(deps) {
  const { settings: R, corpMemory, store, journal, clock, logger } = deps;
  const telemetry = deps.telemetry || null;
  const nowMs = typeof deps.nowMs === "function" ? deps.nowMs : () => performance.now();
  const counters = Object.fromEntries(REACTION_COUNTER_NAMES.map((n) => [n, 0]));
  const doneFor = new Map();
  const noGangFactions = new Set();
  const logged = new Set();
  let factionNames = null;
  let playerCursor = 0;
  let lastRefusal = null;
  let stopped = false;

  function metric(kind, name, value) {
    if (!telemetry || typeof telemetry[kind] !== "function") return;
    safeCall(() => telemetry[kind](name, value));
  }

  function bump(name, n = 1) {
    if (!(n > 0)) return;
    counters[name] += n;
  }

  function refuse(where, detail) {
    lastRefusal = `${where}:${String(detail || "NO_RESULT").slice(0, MAX_DETAIL)}`;
    if (logged.has(where)) return;
    logged.add(where);
    safeCall(() => logger.log(`corpMemory: reactions ${where} failed (${detail || "NO_RESULT"}); `
      + "further failures only counted"));
  }

  function admits() {
    const governor = safeCall(deps.getGovernor);
    if (!governor || typeof governor.admits !== "function") return true;
    return safeCall(() => governor.admits(WORK_CLASS) !== false, true);
  }

  function noticesNow() {
    const n = safeCall(deps.getNotices);
    if (!n || typeof n.enqueueItemsInTx !== "function" || typeof n.getStatus !== "function") return null;
    const st = safeCall(() => n.getStatus());
    return st && st.state === "running" ? n : null;
  }

  function corpNameOf(ownerId) {
    const r = safeCall(() => deps.readCorpNames([ownerId]));
    const name = r && r.ok === true && r.corps instanceof Map ? r.corps.get(ownerId) : null;
    if (typeof name === "string" && name !== "") return name;
    bump("mailNameFallback");
    return null;
  }

  function factionNameOf(ownerId) {
    if (factionNames === null) {
      const r = safeCall(deps.readFactionNames);
      if (r && r.ok === true && r.names instanceof Map) factionNames = r.names;
    }
    const name = factionNames ? factionNames.get(ownerId) : null;
    return typeof name === "string" && name !== "" ? name : corpNameOf(ownerId);
  }

  function payloadOf(ev, tier, period) {
    return { v: REACTION_PAYLOAD_VERSION, characterId: ev.characterId, ownerId: ev.ownerId,
      ownerKind: typeof ev.ownerKind === "string" ? ev.ownerKind : null, factionId: isId(ev.factionId) ? ev.factionId : 0,
      tier, period, systemId: isId(ev.systemId) ? ev.systemId : 0 };
  }

  function queueMail(where, notices, spec, item, now) {
    let r;
    try {
      r = store.transaction(where, (tx) => journal.applyOnce(tx, spec,
        (tx2) => notices.enqueueItemsInTx(tx2, [item], now)));
    } catch (err) {
      r = { ok: false, reason: messageOf(err) };
    }
    const applied = r && r.ok === true ? r.value : r;
    if (applied && applied.ok === true && applied.duplicate === true) return { outcome: "duplicate" };
    if (applied && applied.reason === "IDEMPOTENCY_CONFLICT") return { outcome: "duplicate" };
    if (applied && applied.ok === true && applied.value && Number(applied.value.inserted) > 0) {
      return { outcome: "queued" };
    }
    const why = applied && applied.reason === "APPLY_REFUSED" && applied.refusal ? applied.refusal.reason
      : applied && applied.reason;
    return { outcome: "failed", why: why || "NO_RESULT" };
  }

  function onTierUp(ev) {
    if (stopped || !ev || R.mailEnabled !== true) return;
    const tier = mailTierOf(ev.from, ev.to);
    if (tier === null || !isId(ev.ownerId) || !isId(ev.characterId)) return;
    const notices = noticesNow();
    if (notices === null) {
      bump("mailNoNotices");
      return;
    }
    const name = corpNameOf(ev.ownerId);
    const now = clock.now();
    const period = Math.floor(now / R.mailPeriodMs);
    const key = mailKeyOf(ev.ownerId, ev.characterId, tier, period);
    const spec = { key, aggregate: { type: REACTION_AGGREGATE, id: `${ev.ownerId}:${ev.characterId}` },
      eventType: EVENT_TYPE.CORP_GRUDGE_TIER, payload: payloadOf(ev, tier, period) };
    const item = { eventKey: key, characterId: ev.characterId, kind: REACTION_NOTICE_KIND,
      systemId: isId(ev.systemId) ? ev.systemId : 0, line: mailLineOf(tier, name), eventAt: now };
    const sent = queueMail("corpMemory.mail", notices, spec, item, now);
    if (sent.outcome === "duplicate") {
      bump("mailDuplicate");
      return;
    }
    if (sent.outcome === "queued") {
      bump("mailQueued");
      metric("count", METRIC_MAIL, 1);
      return;
    }
    bump("mailFailed");
    refuse(`mail:${sent.why}`, sent.why);
  }

  function onFavorTierUp(ev) {
    if (stopped || !ev || !isId(ev.ownerId) || !isId(ev.characterId)) return;
    const now = clock.now();
    const gate = planFavorMail({ ownerId: ev.ownerId, characterId: ev.characterId, toTier: ev.to, atMs: now,
      periodMs: R.mailPeriodMs, settings: R, factionName: "" });
    if (gate.send !== true) return;
    const notices = noticesNow();
    if (notices === null) {
      bump("mailNoNotices");
      return;
    }
    const plan = planFavorMail({ ownerId: ev.ownerId, characterId: ev.characterId, toTier: ev.to, atMs: now,
      periodMs: R.mailPeriodMs, settings: R, factionName: factionNameOf(ev.ownerId) });
    const period = Math.floor(now / R.mailPeriodMs);
    const spec = { key: plan.key, aggregate: { type: REACTION_AGGREGATE, id: `${ev.ownerId}:${ev.characterId}` },
      eventType: EVENT_TYPE.CORP_FAVOR_TIER, payload: payloadOf(ev, ev.to, period) };
    const item = { eventKey: plan.key, characterId: ev.characterId, kind: plan.kind,
      systemId: isId(ev.systemId) ? ev.systemId : 0, line: plan.body, eventAt: now };
    const sent = queueMail("corpMemory.favorMail", notices, spec, item, now);
    if (sent.outcome === "duplicate") {
      bump("favorMailDuplicate");
      return;
    }
    if (sent.outcome === "queued") {
      bump("favorMailSent");
      if (ev.to === FAVOR_TIER.HONORED && R.inviteEnabled === true) bump("inviteSent");
      metric("count", METRIC_FAVOR_MAIL, 1);
      return;
    }
    bump("favorMailFailed");
    refuse(`favorMail:${sent.why}`, sent.why);
  }

  function playersNow() {
    const presence = safeCall(deps.getPresence);
    const list = presence && typeof presence.listPresence === "function" ? safeCall(() => presence.listPresence())
      : null;
    const byId = new Map();
    for (const sys of Array.isArray(list) ? list : []) {
      if (!sys || !isId(sys.systemId) || !Array.isArray(sys.characters)) continue;
      for (const c of sys.characters) {
        if (c && isId(c.characterId) && !byId.has(c.characterId)) {
          byId.set(c.characterId, { systemId: sys.systemId, state: typeof c.state === "string" ? c.state : null });
        }
      }
    }
    return [...byId].map(([characterId, at]) => ({ characterId, systemId: at.systemId, state: at.state }))
      .sort((a, b) => a.characterId - b.characterId);
  }

  function pickPlayers(list) {
    if (list.length === 0) return [];
    const room = Math.min(R.bountyMaxPlayersPerPass, list.length);
    const start = playerCursor % list.length;
    const out = [];
    for (let k = 0; k < room; k += 1) out.push(list[(start + k) % list.length]);
    return out;
  }

  function advanceCursor(total, served) {
    if (total > 0) playerCursor = ((playerCursor % total) + served) % total;
  }

  function graphNow() {
    const svc = safeCall(deps.getGraph);
    if (svc && typeof svc.getSystem === "function") return svc;
    const r = svc && typeof svc.getGraph === "function" ? safeCall(() => svc.getGraph()) : null;
    return r && r.ok === true && r.graph && typeof r.graph.getSystem === "function" ? r.graph : null;
  }

  function markDone(k, period) {
    if (doneFor.has(k)) doneFor.delete(k);
    else if (doneFor.size >= R.bountyMaxTracked) doneFor.delete(doneFor.keys().next().value);
    doneFor.set(k, period);
  }

  function bountyStep(now) {
    const bounty = safeCall(deps.getBounty);
    if (!bounty || typeof bounty.postFameBounty !== "function") return 0;
    const graph = graphNow();
    const plan = { cooldownMs: R.fame.cooldownMs, level: R.bountyLevel, highsecEnabled: R.fame.highsecEnabled };
    const tried = new Set();
    let calls = 0;
    const list = playersNow();
    let served = 0;
    for (const p of pickPlayers(list)) {
      if (calls >= R.bountyChecksPerPass) break;
      served += 1;
      bump("playersSeen");
      const grudges = safeCall(() => corpMemory.grudgesOf(p.characterId,
        { minTier: TIER.VENDETTA, limit: BOUNTY_GRUDGE_LIMIT }));
      for (const g of Array.isArray(grudges) ? grudges : []) {
        if (calls >= R.bountyChecksPerPass) break;
        if (!g || !isId(g.factionId) || noGangFactions.has(g.factionId)) continue;
        const k = `${p.characterId}:${g.factionId}`;
        if (tried.has(k)) continue;
        const sys = graph ? safeCall(() => graph.getSystem(p.systemId)) : null;
        const d = planGrudgeBounty(g, { now, located: { systemId: p.systemId, state: p.state },
          secClass: sys && typeof sys.secClass === "string" ? sys.secClass : null, doneFor: doneFor.get(k) }, plan);
        if (!d.post) {
          if (d.wait === "SEC_CLASS") bump("bountySecClass");
          continue;
        }
        tried.add(k);
        calls += 1;
        bump("bountyChecks");
        const r = safeCall(() => bounty.postFameBounty({ characterId: p.characterId, factionId: g.factionId,
          period: d.period, level: d.level, systemId: d.systemId, at: now, delayMs: R.fame.delayMs,
          windowMs: R.fame.windowMs }));
        const outcome = r && typeof r.outcome === "string" ? r.outcome : "failed";
        bump(BOUNTY_OUTCOME_COUNTERS[outcome] || "bountyFailed");
        if (outcome === "disabled") {
          advanceCursor(list.length, served);
          return calls;
        }
        if (BOUNTY_DONE.includes(outcome)) markDone(k, d.period);
        if (outcome === "created") metric("count", METRIC_BOUNTY, 1);
        else if (outcome === "noGang") noGangFactions.add(g.factionId);
      }
    }
    advanceCursor(list.length, served);
    return calls;
  }

  function runPass() {
    if (stopped || R.bountyEnabled !== true) return;
    const t0 = nowMs();
    let work = 0;
    try {
      if (!admits()) {
        bump("deferredGovernor");
        return;
      }
      bump("passes");
      work = bountyStep(clock.now());
    } catch (err) {
      bump("passFailed");
      refuse("pass", messageOf(err));
    }
    if (work > 0) metric("observe", METRIC_PASS_MS, Math.round((nowMs() - t0) * MS_DECIMALS) / MS_DECIMALS);
  }

  function getStatus() {
    return Object.freeze({ state: stopped ? "stopped" : "running",
      mail: Object.freeze({ enabled: R.mailEnabled }), local: Object.freeze({ enabled: R.localEnabled }),
      favor: Object.freeze({ mailEnabled: R.favorMailEnabled, inviteEnabled: R.inviteEnabled,
        newsEnabled: R.newsEnabled }),
      bounty: Object.freeze({ enabled: R.bountyEnabled, tracked: doneFor.size,
        noGangFactions: Object.freeze([...noGangFactions].sort((a, b) => a - b)) }),
      hunt: Object.freeze({ enabled: R.huntEnabled }), counters: Object.freeze({ ...counters }), lastRefusal });
  }

  function stop() {
    stopped = true;
    doneFor.clear();
  }

  return { onTierUp, onFavorTierUp, runPass, getStatus, stop };
}

function startCorpMemoryReactions(deps) {
  try {
    const { config, corpMemory, persistence, clock } = deps || {};
    const logger = deps && deps.logger && typeof deps.logger.log === "function" ? deps.logger : { log() {} };
    const C = config && config.corpMemory;
    if (!C || C.enabled !== true) return { ok: false, reason: "disabled_by_config" };
    const parsed = reactionSettingsOf(config);
    if (!parsed.ok) return { ok: false, reason: "INVALID_SETTINGS", detail: parsed.detail };
    const R = parsed.settings;
    const views = deps.views && typeof deps.views.registerView === "function" ? deps.views : null;
    const viewWanted = views !== null && R.viewTop > 0;
    const favorMail = R.favorMailEnabled || R.inviteEnabled;
    const anyMail = R.mailEnabled || favorMail;
    if (!anyMail && !R.localEnabled && !R.bountyEnabled && !R.huntEnabled && !viewWanted) {
      return { ok: false, reason: "disabled_by_config" };
    }
    if (!corpMemory || typeof corpMemory.grudgesOf !== "function" || typeof corpMemory.addListener !== "function") {
      return { ok: false, reason: "dependency_disabled:corpMemory" };
    }
    if (!clock || typeof clock.now !== "function") {
      return { ok: false, reason: "CORP_MEMORY_REACTIONS_START_FAILED", detail: "clock" };
    }
    const store = persistence && persistence.store;
    const journal = persistence && persistence.journal;
    if (anyMail && (!store || typeof store.transaction !== "function" || !journal
      || typeof journal.applyOnce !== "function")) {
      return { ok: false, reason: "CORP_MEMORY_REACTIONS_START_FAILED", detail: "persistence" };
    }
    const loop = createReactions({ settings: R, corpMemory, store, journal, clock, logger,
      telemetry: deps.telemetry || null, nowMs: deps.nowMs, getNotices: deps.getNotices, getBounty: deps.getBounty,
      getPresence: deps.getPresence, getGraph: deps.getGraph, getGovernor: deps.getGovernor,
      readCorpNames: typeof deps.readCorpNames === "function" ? deps.readCorpNames : () => null,
      readFactionNames: typeof deps.readFactionNames === "function" ? deps.readFactionNames : () => null });
    let listener = null;
    if (anyMail) {
      listener = corpMemory.addListener({ onTierUp: R.mailEnabled ? (ev) => loop.onTierUp(ev) : undefined,
        onFavorTierUp: favorMail ? (ev) => loop.onFavorTierUp(ev) : undefined });
      if (!listener || listener.ok !== true) {
        loop.stop();
        return { ok: false, reason: "CORP_MEMORY_REACTIONS_START_FAILED",
          detail: `listener ${(listener && listener.reason) || "no result"}` };
      }
    }
    let poller = null;
    if (R.bountyEnabled) {
      poller = createPoller({ label: "corpMemory:reactions", runPass: () => loop.runPass(),
        intervalMs: R.bountyEveryMs, now: () => clock.now(), setTimer: deps.setTimer,
        onError: (err) => logger.log(`corpMemory: reactions pass threw - ${messageOf(err)}`) });
      const started = poller.start();
      if (!started.ok) {
        if (listener) listener.remove();
        loop.stop();
        return { ok: false, reason: "CORP_MEMORY_REACTIONS_START_FAILED", detail: `poller ${started.reason}` };
      }
    }
    const view = viewWanted ? registerCorpMemoryView({ views, viewTop: R.viewTop,
      getStatus: () => corpMemory.getStatus(), getReactionsStatus: () => loop.getStatus(),
      topGrudges: (limit) => (typeof corpMemory.topGrudges === "function" ? corpMemory.topGrudges(limit) : []),
      topFavor: (limit) => (typeof corpMemory.topFavor === "function" ? corpMemory.topFavor(limit) : []),
      log: (line) => logger.log(line) }) : null;
    logger.log(`corpMemory: reactions running mail=${R.mailEnabled} local=${R.localEnabled} `
      + `bounty=${R.bountyEnabled} hunt=${R.huntEnabled} favorMail=${R.favorMailEnabled} invite=${R.inviteEnabled} `
      + `view=${view !== null}`);
    let stopped = false;
    const facade = {
      getStatus: () => loop.getStatus(),
      runPass: () => loop.runPass(),
      stop() {
        if (stopped) return;
        stopped = true;
        if (listener) safeCall(() => listener.remove());
        if (poller) poller.stop();
        if (view) view.unregister();
        loop.stop();
      },
    };
    return { ok: true, corpMemoryReactions: Object.freeze(facade) };
  } catch (err) {
    return { ok: false, reason: "CORP_MEMORY_REACTIONS_START_FAILED", detail: messageOf(err) };
  }
}

module.exports = { startCorpMemoryReactions, createUnavailableCorpMemoryReactions, CORP_MEMORY_REACTIONS_METHODS };
