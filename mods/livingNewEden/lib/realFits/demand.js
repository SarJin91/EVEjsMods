"use strict";

const DEMAND_VERSION = 1;
const BANDS = Object.freeze(["highsec", "lowsec", "nullsec", "wormhole"]);
const AMBIENT_BANDS = Object.freeze(["highsec", "lowsec", "nullsec"]);
const BAND_AS_FROM = AMBIENT_BANDS;
const SITE_KINDS = Object.freeze(["anomaly", "signature", "escalation", "mission"]);
const PERMILLE = 1000;
const MAX_PER_GROUP = 64;
const MAX_SOURCE_LENGTH = 64;

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isPermille = (v) => Number.isSafeInteger(v) && v >= 0 && v <= PERMILLE;
const isFactionId = (v) => Number.isSafeInteger(v) && v > 0;
const refuse = (reason) => Object.freeze({ ok: false, reason });

function sharesOf(raw, bands) {
  if (raw === undefined) return { ok: true, value: undefined };
  if (!isObj(raw)) return refuse("NOT_OBJECT");
  const out = {};
  for (const key of Object.keys(raw)) {
    if (!bands.includes(key)) return refuse("BAND");
    if (!isPermille(raw[key])) return refuse("PERMILLE_RANGE");
    out[key] = raw[key];
  }
  return { ok: true, value: Object.freeze(out) };
}

function bandAsOf(raw) {
  if (raw === undefined) return { ok: true, value: undefined };
  if (!isObj(raw)) return refuse("BAND");
  const out = {};
  for (const key of Object.keys(raw)) {
    if (!BAND_AS_FROM.includes(key) || !BANDS.includes(raw[key])) return refuse("BAND");
    out[key] = raw[key];
  }
  return { ok: true, value: Object.freeze(out) };
}

function standInOf(raw) {
  if (raw === undefined) return { ok: true, value: undefined };
  if (!Array.isArray(raw)) return refuse("STAND_IN");
  const seen = new Set();
  const out = [];
  for (const pair of raw) {
    if (!Array.isArray(pair) || pair.length !== 2 || !isFactionId(pair[0]) || !isFactionId(pair[1])
      || pair[0] === pair[1] || seen.has(pair[0])) return refuse("STAND_IN");
    seen.add(pair[0]);
    out.push(Object.freeze([pair[0], pair[1]]));
  }
  return { ok: true, value: Object.freeze(out) };
}

function nativeOf(raw) {
  if (raw === undefined) return { ok: true, value: undefined };
  if (!isObj(raw)) return refuse("NOT_OBJECT");
  const replace = sharesOf(raw.replacePermille, BANDS);
  if (!replace.ok) return replace;
  if (raw.maxPerGroup !== undefined && !(Number.isSafeInteger(raw.maxPerGroup) && raw.maxPerGroup >= 0
    && raw.maxPerGroup <= MAX_PER_GROUP)) return refuse("MAX_PER_GROUP_RANGE");
  if (raw.siteKinds !== undefined && !(Array.isArray(raw.siteKinds)
    && raw.siteKinds.every((k) => SITE_KINDS.includes(k)))) return refuse("SITE_KIND");
  const bandAs = bandAsOf(raw.bandAs);
  if (!bandAs.ok) return bandAs;
  const standIn = standInOf(raw.standInFactions);
  if (!standIn.ok) return standIn;
  const out = {};
  if (replace.value !== undefined) out.replacePermille = replace.value;
  if (raw.maxPerGroup !== undefined) out.maxPerGroup = raw.maxPerGroup;
  if (raw.siteKinds !== undefined) out.siteKinds = Object.freeze(SITE_KINDS.filter((k) => raw.siteKinds.includes(k)));
  if (raw.incursions !== undefined) out.incursions = raw.incursions === true;
  if (bandAs.value !== undefined) out.bandAs = bandAs.value;
  if (standIn.value !== undefined) out.standInFactions = standIn.value;
  return { ok: true, value: Object.freeze(out) };
}

/**
 * @param {unknown} raw demand written by another mod
 * @returns {{ok:true, demand:object}|{ok:false, reason:string}}
 */
function validateDemand(raw) {
  if (!isObj(raw)) return refuse("NOT_OBJECT");
  if (raw.version !== DEMAND_VERSION) return refuse("VERSION");
  if (typeof raw.source !== "string" || raw.source === "" || raw.source.length > MAX_SOURCE_LENGTH) {
    return refuse("SOURCE");
  }
  const native = nativeOf(raw.native);
  if (!native.ok) return native;
  let ambient;
  if (raw.ambient !== undefined) {
    if (!isObj(raw.ambient)) return refuse("NOT_OBJECT");
    const shares = sharesOf(raw.ambient.sharePermille, AMBIENT_BANDS);
    if (!shares.ok) return shares;
    ambient = Object.freeze(shares.value === undefined ? {} : { sharePermille: shares.value });
  }
  if (raw.verifyPermille !== undefined && !isPermille(raw.verifyPermille)) return refuse("PERMILLE_RANGE");
  const demand = { version: DEMAND_VERSION, source: raw.source };
  if (native.value !== undefined) demand.native = native.value;
  if (ambient !== undefined) demand.ambient = ambient;
  if (raw.verifyPermille !== undefined) demand.verifyPermille = raw.verifyPermille;
  return Object.freeze({ ok: true, demand: Object.freeze(demand) });
}

/**
 * @param {unknown} value "from:to,..." text or {from:to} object
 * @returns {Readonly<Record<string,string>>|null} null when the value is malformed
 */
function parseBandAs(value) {
  if (value === undefined || value === null || value === "") return Object.freeze({});
  if (isObj(value)) {
    const r = bandAsOf(value);
    return r.ok ? r.value : null;
  }
  if (typeof value !== "string") return null;
  const out = {};
  for (const part of value.split(",")) {
    const [from, to, extra] = part.split(":").map((p) => p.trim());
    if (extra !== undefined || hasOwn(out, from)) return null;
    out[from] = to;
  }
  const r = bandAsOf(out);
  return r.ok ? r.value : null;
}

/**
 * @param {unknown} value "from:to,..." text or [[from, to], ...] pairs
 * @returns {Map<number, number>|null} null when the value is malformed
 */
function parseStandIn(value) {
  if (value === undefined || value === null || value === "") return new Map();
  let pairs = value;
  if (typeof value === "string") {
    pairs = [];
    for (const part of value.split(",")) {
      const bits = part.split(":").map((p) => p.trim());
      if (bits.length !== 2 || !bits.every((b) => /^\d+$/.test(b))) return null;
      pairs.push([Number(bits[0]), Number(bits[1])]);
    }
  }
  const r = standInOf(pairs);
  return r.ok ? new Map(r.value) : null;
}

function maxOf(values) {
  return values.reduce((a, b) => (b > a ? b : a), 0);
}

function mergedShares(baseShares, demandShares, bands) {
  const out = {};
  for (const band of bands) {
    const base = isObj(baseShares) && isPermille(baseShares[band]) ? baseShares[band] : 0;
    out[band] = maxOf([base, ...demandShares.map((s) => (isObj(s) && isPermille(s[band]) ? s[band] : 0))]);
  }
  return Object.freeze(out);
}

/**
 * @param {unknown} value "kind,kind" text or an array of site kinds
 * @returns {string[]|null} known kinds in SITE_KINDS order; null when the value is malformed or empty
 */
function parseSiteKinds(value) {
  const parts = Array.isArray(value) ? value
    : typeof value === "string" ? value.split(",").map((p) => p.trim()) : null;
  if (parts === null || parts.length === 0 || !parts.every((k) => SITE_KINDS.includes(k))
    || new Set(parts).size !== parts.length) return null;
  return SITE_KINDS.filter((k) => parts.includes(k));
}

function siteKindsOf(native) {
  if (!isObj(native)) return [];
  if (Array.isArray(native.siteKinds)) return native.siteKinds.filter((k) => SITE_KINDS.includes(k));
  if (native.sites !== true) return [];
  return parseSiteKinds(native.siteKinds) || ["anomaly"];
}

function mergedBandAs(baseValue, demands) {
  const out = {};
  for (const d of demands) {
    for (const [from, to] of Object.entries(d.bandAs || {})) if (!hasOwn(out, from)) out[from] = to;
  }
  return Object.freeze({ ...out, ...(parseBandAs(baseValue) || {}) });
}

function mergedStandIn(baseValue, demands) {
  const map = new Map(parseStandIn(baseValue) || []);
  for (const d of demands) {
    for (const [from, to] of d.standInFactions || []) if (!map.has(from)) map.set(from, to);
  }
  return Object.freeze([...map.entries()].map((pair) => Object.freeze(pair)));
}

function mergeNative(baseNative, natives) {
  const kinds = new Set(siteKindsOf(baseNative));
  for (const n of natives) for (const k of n.siteKinds || []) kinds.add(k);
  const siteKinds = Object.freeze(SITE_KINDS.filter((k) => kinds.has(k)));
  const baseMax = Number.isSafeInteger(baseNative.maxPerGroup) ? baseNative.maxPerGroup : 0;
  return Object.freeze({
    ...baseNative,
    enabled: true,
    replacePermille: mergedShares(baseNative.replacePermille, natives.map((n) => n.replacePermille), BANDS),
    maxPerGroup: maxOf([baseMax, ...natives.map((n) => (Number.isSafeInteger(n.maxPerGroup) ? n.maxPerGroup : 0))]),
    sites: baseNative.sites === true || siteKinds.length > 0,
    siteKinds,
    incursions: baseNative.incursions === true || natives.some((n) => n.incursions === true),
    bandAs: mergedBandAs(baseNative.bandAs, natives),
    standInFactions: mergedStandIn(baseNative.standInFactions, natives),
  });
}

/**
 * @param {object} base realFits config of LNE (never mutated)
 * @param {Array<{source:string, raw:object}>} demands
 * @returns {{config:object, sources:string[], rejected:Array<{source:string, reason:string}>}}
 */
function mergeRealFits(base, demands) {
  const valid = [];
  const sources = [];
  const rejected = [];
  for (const entry of Array.isArray(demands) ? demands : []) {
    const source = String(entry && entry.source);
    const checked = validateDemand(entry && entry.raw);
    const r = checked.ok && checked.demand.source !== source ? refuse("SOURCE") : checked;
    if (r.ok) {
      valid.push(r.demand);
      sources.push(source);
    } else rejected.push(Object.freeze({ source, reason: r.reason }));
  }
  if (valid.length === 0 || !isObj(base)) {
    return Object.freeze({ config: base, sources: Object.freeze([]), rejected: Object.freeze(rejected) });
  }
  const section = (name) => (isObj(base[name]) ? base[name] : {});
  const natives = valid.map((d) => d.native || {});
  const ambientShares = mergedShares(section("ambient").sharePermille,
    valid.map((d) => (d.ambient ? d.ambient.sharePermille : undefined)), AMBIENT_BANDS);
  const verifies = valid.map((d) => d.verifyPermille).filter(isPermille);
  const baseVerify = section("skills").verifyPermille;
  const verifyPermille = verifies.length === 0 ? baseVerify
    : Math.min(...(isPermille(baseVerify) ? [baseVerify] : []), ...verifies);
  const config = Object.freeze({
    ...base,
    enabled: true,
    profiles: Object.freeze({ ...section("profiles"), enabled: true }),
    skills: Object.freeze({ ...section("skills"), enabled: true, verifyPermille }),
    engagement: Object.freeze({ ...section("engagement"), enabled: true }),
    loot: Object.freeze({ ...section("loot"), enabled: true }),
    native: mergeNative(section("native"), natives),
    ambient: Object.freeze({ ...section("ambient"),
      enabled: section("ambient").enabled === true || Object.values(ambientShares).some((v) => v > 0),
      sharePermille: ambientShares }),
  });
  return Object.freeze({ config, sources: Object.freeze(sources.sort()),
    rejected: Object.freeze(rejected) });
}

module.exports = { DEMAND_VERSION, BANDS, SITE_KINDS, MAX_PER_GROUP, validateDemand, mergeRealFits, parseBandAs,
  parseStandIn, parseSiteKinds, siteKindsOf };
