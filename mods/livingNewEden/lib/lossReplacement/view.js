"use strict";

const { DAY_MS, POOL, ACTOR, LEDGER_FIELDS } = require("./schema");
const { dayTotalsInTx, topRegionsInTx } = require("./ledgerReads");
const { readPoolInTx } = require("./poolRepository");

const VIEW_ID = "loss-replacement";
const VIEW_ORDER = 83;
const LABEL_PREFIX = "lossView.";
const LABEL_KEYS = Object.freeze(["title", "off", "error", "days", "regions", "pools", "bankruptcies", "balance",
  "balanceNote", "walletIncome", "empty", "factionBlock", "factionNote",
  "col.day", "col.actor", "col.lost", "col.lostIsk", "col.replaced", "col.downgraded", "col.rookie",
  "col.unpaid", "col.spentIsk", "col.premiums", "col.payouts", "col.bankrupt", "col.region", "col.pool",
  "col.balance", "col.burned", "col.faucet", "col.sink", "col.net", "col.name", "col.ended", "col.count",
  "actor.faction", "actor.capsuleers", "actor.population", "actor.total", "bank.population", "bank.freeCorps", "bank.brokeCorps"]);
const VALUE_KEYS = Object.freeze(LEDGER_FIELDS.map((f) => f[0]));
const ACTORS = Object.freeze([ACTOR.FACTION, ACTOR.CAPSULEERS, ACTOR.POPULATION]);
const POOLS = Object.freeze([POOL.CAPSULEERS, POOL.POPULATION]);

const isAmount = (v) => Number.isSafeInteger(v) && v >= 0;
const zeros = () => Object.fromEntries(VALUE_KEYS.map((k) => [k, 0]));
const faucetOf = (v) => v.payouts;
const sinkOf = (v) => v.spentIsk + v.premiums;

function safe(fn, fallback) {
  try {
    return fn();
  } catch (_err) {
    return fallback;
  }
}

function bankruptOf(read, tx, limit) {
  if (typeof read !== "function") return { population: null, freeCorps: null };
  const r = safe(() => read(tx, limit), null);
  const part = (p) => (p && isAmount(p.count) && Array.isArray(p.recent)
    ? { count: p.count, recent: p.recent.slice(0, limit) } : null);
  return { population: part(r && r.population), freeCorps: part(r && r.freeCorps) };
}

function readViewInTx(tx, opts) {
  const o = opts || {};
  if (!isAmount(o.today) || !isAmount(o.fromDay) || !(o.pageRows >= 1) || !(o.topRegions >= 1)) {
    return { ok: false, reason: "LOSS_REPLACEMENT_INVALID_INPUT", detail: "opts" };
  }
  const days = dayTotalsInTx(tx, o.fromDay, o.pageRows);
  if (!days.ok) return days;
  const regions = topRegionsInTx(tx, o.fromDay, o.topRegions);
  if (!regions.ok) return regions;
  const pools = {};
  for (const name of POOLS) {
    const p = readPoolInTx(tx, name);
    if (!p.ok) return p;
    pools[name] = p.pool;
  }
  return { ok: true, today: o.today, days: days.rows, daysTruncated: days.rows.length >= o.pageRows,
    regions: regions.rows, pools, bankrupt: bankruptOf(o.readBankruptcies, tx, o.pageRows) };
}

function addInto(target, row) {
  for (const k of VALUE_KEYS) target[k] += isAmount(row[k]) ? row[k] : 0;
}

function daysOf(snapshot, maxDays) {
  let rows = Array.isArray(snapshot.days) ? snapshot.days : [];
  const today = snapshot.today;
  let oldest = today;
  for (const r of rows) if (r.day < oldest) oldest = r.day;
  if (snapshot.daysTruncated === true && oldest < today) {
    const cut = oldest;
    rows = rows.filter((r) => r.day !== cut);
    oldest = cut + 1;
  }
  const byDay = new Map();
  for (const r of rows) {
    if (!byDay.has(r.day)) byDay.set(r.day, new Map());
    byDay.get(r.day).set(r.actor, r);
  }
  const out = [];
  for (let day = today; day >= oldest && out.length < maxDays; day -= 1) {
    const actors = byDay.get(day);
    const total = zeros();
    const list = [];
    for (const actor of ACTORS) {
      const r = actors ? actors.get(actor) : null;
      const v = zeros();
      if (r) addInto(v, r);
      addInto(total, v);
      list.push({ actor, ...v });
    }
    if (actors) {
      for (const [actor, r] of actors) {
        if (ACTORS.includes(actor)) continue;
        const v = zeros();
        addInto(v, r);
        addInto(total, v);
        list.push({ actor, ...v });
      }
    }
    const faucet = faucetOf(total);
    const sink = sinkOf(total);
    out.push({ day, at: day * DAY_MS, empty: !actors, actors: list, total, faucet, sink, net: faucet - sink });
  }
  return out;
}

function poolsOf(pools) {
  return POOLS.map((name) => {
    const p = pools && pools[name];
    return p ? { pool: name, exists: true, balance: p.balance, premiums: p.premiums, payouts: p.payouts,
      burned: p.burned, unpaid: p.unpaid }
      : { pool: name, exists: false, balance: 0, premiums: 0, payouts: 0, burned: 0, unpaid: 0 };
  });
}

function buildLossView(snapshot, opts) {
  const o = opts || {};
  const labels = o.labels && typeof o.labels === "object" ? o.labels : {};
  if (o.state !== "on" || !snapshot || snapshot.ok !== true) {
    return { available: false, state: o.state === "on" ? "error" : "off",
      reason: String((snapshot && snapshot.reason) || o.reason || "LOSS_REPLACEMENT_OFF"), labels };
  }
  const regionName = typeof o.regionName === "function" ? o.regionName : () => null;
  const maxDays = Number.isSafeInteger(o.pageRows) && o.pageRows >= 1 ? o.pageRows : 1;
  const days = daysOf(snapshot, maxDays);
  let faucet = 0;
  let sink = 0;
  for (const d of days) {
    faucet += d.faucet;
    sink += d.sink;
  }
  const regions = (Array.isArray(snapshot.regions) ? snapshot.regions : []).map((r) => ({ regionId: r.regionId,
    name: r.regionId > 0 ? safe(() => regionName(r.regionId), null) : null, lost: r.lost, lostIsk: r.lostIsk,
    replaced: r.replaced, downgraded: r.downgraded, rookie: r.rookie, unpaid: r.unpaid, spentIsk: r.spentIsk }));
  const bankrupt = snapshot.bankrupt || {};
  return {
    available: true,
    state: "on",
    labels,
    today: snapshot.today,
    days,
    regions,
    pools: poolsOf(snapshot.pools),
    bankruptcies: { population: bankrupt.population || null, freeCorps: bankrupt.freeCorps || null,
      capsuleers: { brokeCorps: isAmount(o.brokeCorps) ? o.brokeCorps : null } },
    balance: { faucet, sink, net: faucet - sink, walletIncome: isAmount(o.walletIncome) ? o.walletIncome : null },
    ...(typeof o.insurance === "string" ? { insurance: o.insurance } : {}),
  };
}

function labelsOf(texts) {
  const out = {};
  for (const key of LABEL_KEYS) out[key] = safe(() => texts.t(`${LABEL_PREFIX}${key}`), key);
  return out;
}

function registerLossView(deps) {
  const views = deps && deps.views;
  if (!views || typeof views.registerView !== "function") return null;
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const def = { title: "Losses and replacement", order: VIEW_ORDER, listed: true, cacheKey: deps.cacheKey,
    getData: deps.getData };
  const r = safe(() => views.registerView(VIEW_ID, def), null);
  if (!r || r.ok !== true || typeof r.unregister !== "function") {
    log(`lossReplacement: view ${VIEW_ID} not registered - ${(r && r.reason) || "no result"}`);
    return null;
  }
  let done = false;
  return Object.freeze({ unregister() {
    if (done) return;
    done = true;
    safe(() => r.unregister(), null);
  } });
}

module.exports = { VIEW_ID, VIEW_ORDER, LABEL_PREFIX, LABEL_KEYS, readViewInTx, buildLossView, labelsOf,
  registerLossView };
