"use strict";

const { KIND_ORDER } = require("./kinds");

const DEFAULT_LANG = "en";
const MAX_TEXT_LENGTH = 64;
const MAX_CACHED_ORDERS = 16;
const DIGITS = /^\d+$/;

function nameOf(row, lang) {
  const names = row && row.names && typeof row.names === "object" ? row.names : {};
  if (typeof names[lang] === "string" && names[lang] !== "") return names[lang];
  if (typeof names[DEFAULT_LANG] === "string" && names[DEFAULT_LANG] !== "") return names[DEFAULT_LANG];
  return row && typeof row.name === "string" ? row.name : "";
}

function collatorFor(lang) {
  try {
    return new Intl.Collator(lang, { sensitivity: "base", numeric: true });
  } catch (_err) {
    return new Intl.Collator(DEFAULT_LANG, { sensitivity: "base", numeric: true });
  }
}

function orderFor(index, lang) {
  const cached = index.orderByLang.get(lang);
  if (cached) return cached;
  const collator = collatorFor(lang);
  const names = index.rows.map((row) => nameOf(row, lang));
  const order = index.rows.map((_row, i) => i).sort((a, b) => collator.compare(names[a], names[b])
    || index.rows[a].typeID - index.rows[b].typeID);
  if (index.orderByLang.size < MAX_CACHED_ORDERS) index.orderByLang.set(lang, order);
  return order;
}

function textMatcher(text) {
  const needle = typeof text === "string" ? text.slice(0, MAX_TEXT_LENGTH).trim().toLowerCase() : "";
  if (needle === "") return () => true;
  const exactID = DIGITS.test(needle) ? Number(needle) : null;
  return (row) => row.search.includes(needle) || (exactID !== null && row.typeID === exactID);
}

function countBy(rows, keyOf) {
  const counts = new Map();
  for (const row of rows) {
    for (const key of keyOf(row)) {
      const entry = counts.get(key[0]);
      if (entry) entry[1] += 1;
      else counts.set(key[0], [key[1], 1]);
    }
  }
  return counts;
}

function byCountThenLabel(a, b) {
  if (b.count !== a.count) return b.count - a.count;
  const la = String(a.label).toLowerCase();
  const lb = String(b.label).toLowerCase();
  if (la !== lb) return la < lb ? -1 : 1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function rankedFacet(counts, limit, shape) {
  return [...counts.entries()].map(([key, [label, count]]) => ({ key, label, count }))
    .sort(byCountThenLabel).slice(0, limit).map(shape);
}

function wireRow(row, lang) {
  return {
    typeId: row.typeID,
    name: nameOf(row, lang),
    groupName: row.groupName || "",
    categoryId: row.categoryID,
    categoryName: row.categoryName || "",
    kind: row.kind,
    mods: [...row.mods],
    packId: row.packID,
    active: row.active === true,
    blueprint: row.kind === "blueprint",
  };
}

function positiveOrZero(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function queryPage(index, filter, lang, pageSize, maxFacetEntries) {
  if (!index || !Array.isArray(index.rows) || filter === null || typeof filter !== "object") {
    return { ok: false, reason: "BAD_FILTER" };
  }
  const size = positiveOrZero(pageSize) || 1;
  const facetLimit = positiveOrZero(maxFacetEntries) || 1;
  const language = typeof lang === "string" && lang !== "" ? lang : DEFAULT_LANG;
  const mod = typeof filter.mod === "string" && filter.mod !== "" ? filter.mod : null;
  const kind = typeof filter.kind === "string" && filter.kind !== "" ? filter.kind : null;
  const category = positiveOrZero(filter.category);
  const group = positiveOrZero(filter.group);
  const matchesText = textMatcher(filter.text);
  const activeOnly = filter.activeOnly === true;

  const ordered = orderFor(index, language).map((i) => index.rows[i]);
  const base = ordered.filter((row) => matchesText(row) && (!activeOnly || row.active));
  const byModKind = base.filter((row) => (!mod || row.mods.includes(mod)) && (!kind || row.kind === kind));
  const byCategory = byModKind.filter((row) => !category || row.categoryID === category);
  const matched = byCategory.filter((row) => !group || row.groupID === group);

  const total = matched.length;
  const pages = Math.ceil(total / size);
  const page = Math.min(positiveOrZero(filter.page), Math.max(0, pages - 1));
  const rows = matched.slice(page * size, page * size + size).map((row) => wireRow(row, language));

  const modCounts = countBy(base, (row) => row.mods.map((id) => [id, (index.modById.get(id) || { label: id }).label]));
  const kindCounts = countBy(base, (row) => [[row.kind, row.kind]]);
  const facets = {
    mods: rankedFacet(modCounts, facetLimit, (e) => [e.key, e.label, e.count,
      (index.modById.get(e.key) || { active: false }).active === true]),
    kinds: KIND_ORDER.filter((k) => kindCounts.has(k)).slice(0, facetLimit).map((k) => [k, kindCounts.get(k)[1]]),
    categories: rankedFacet(countBy(byModKind, (row) => [[row.categoryID, row.categoryName || ""]]), facetLimit,
      (e) => [e.key, e.label, e.count]),
    groups: rankedFacet(countBy(byCategory, (row) => [[row.groupID, row.groupName || ""]]), facetLimit,
      (e) => [e.key, e.label, e.count]),
  };
  return { ok: true, total, page, pages, pageSize: size, rows, facets };
}

function nameInIndex(index, typeID, lang) {
  return index.byTypeID.has(typeID) ? nameOf(index.byTypeID.get(typeID), lang) : null;
}

function wireActivity(index, name, activity, lang) {
  const list = (value) => (Array.isArray(value) ? value : []);
  return {
    activity: name,
    time: Number.isFinite(activity && activity.time) ? activity.time : null,
    materials: list(activity && activity.materials).map((m) => ({ typeId: m.typeID, quantity: m.quantity,
      name: nameInIndex(index, m.typeID, lang) })),
    products: list(activity && activity.products).map((p) => ({ typeId: p.typeID, quantity: p.quantity,
      name: nameInIndex(index, p.typeID, lang) })),
    skills: list(activity && activity.skills).map((s) => ({ typeId: s.typeID, level: s.level,
      name: nameInIndex(index, s.typeID, lang) })),
  };
}

function itemDetail(index, detail, lang) {
  if (!index || !detail || !index.byTypeID || !index.byTypeID.has(detail.typeID)) {
    return { ok: false, reason: "UNKNOWN_TYPE" };
  }
  const language = typeof lang === "string" && lang !== "" ? lang : DEFAULT_LANG;
  const row = index.byTypeID.get(detail.typeID);
  const descriptions = detail.descriptions && typeof detail.descriptions === "object" ? detail.descriptions : {};
  const description = descriptions[language] || descriptions[DEFAULT_LANG] || detail.description || null;
  const activities = detail.activities && typeof detail.activities === "object" ? detail.activities : {};
  const orNull = (value) => (value === undefined ? null : value);
  return {
    ok: true,
    item: {
      typeId: row.typeID,
      packId: row.packID,
      sourceTypeId: orNull(row.sourceTypeID),
      name: nameOf(row, language),
      description,
      groupId: row.groupID,
      groupName: row.groupName || "",
      categoryId: row.categoryID,
      categoryName: row.categoryName || "",
      kind: row.kind,
      published: row.published === true,
      marketGroupId: orNull(row.marketGroupID),
      iconId: orNull(row.iconID),
      blueprintTypeId: orNull(row.blueprintTypeID),
      blueprintName: row.blueprintTypeID ? nameInIndex(index, row.blueprintTypeID, language) : null,
      productTypeId: orNull(row.productTypeID),
      productName: row.productTypeID ? nameInIndex(index, row.productTypeID, language) : null,
      basePrice: orNull(detail.basePrice),
      volume: orNull(detail.volume),
      capacity: orNull(detail.capacity),
      maxProductionLimit: orNull(detail.maxProductionLimit),
      active: row.active === true,
      mods: row.mods.map((id) => {
        const mod = index.modById.get(id) || { label: id, active: false };
        return { id, label: mod.label, active: mod.active === true };
      }),
      packAttributes: (Array.isArray(detail.attributes) ? detail.attributes : [])
        .map((a) => ({ attributeId: a.attributeID, name: orNull(a.name), value: a.value })),
      packEffects: Array.isArray(detail.effects) ? [...detail.effects] : [],
      activities: Object.keys(activities).sort()
        .map((name) => wireActivity(index, name, activities[name], language)),
    },
  };
}

module.exports = { MAX_TEXT_LENGTH, nameOf, queryPage, itemDetail };
