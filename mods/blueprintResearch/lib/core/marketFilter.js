"use strict";

const ORDER_ID_PATTERN = /^\d+$/;

function isSeedOrderId(orderId, minSeedId) {
  if (typeof minSeedId !== "bigint") return false;
  try {
    if (typeof orderId === "bigint") return orderId >= minSeedId;
    if (typeof orderId === "number" && !Number.isSafeInteger(orderId)) return false;
    const text = String(orderId).trim();
    if (!ORDER_ID_PATTERN.test(text)) return false;
    return BigInt(text) >= minSeedId;
  } catch (_err) {
    return false;
  }
}

function inCategories(typeId, rules) {
  const categoryId = rules.categoryOf(Number(typeId));
  return rules.categories.has(Number(categoryId) || 0);
}

function keepOrders(rows, rules) {
  if (!Array.isArray(rows) || rows.length === 0) return { rows, removed: 0 };
  const kept = rows.filter((row) => !(row && isSeedOrderId(row.order_id, rules.minSeedId)
    && inCategories(row.type_id, rules)));
  const removed = rows.length - kept.length;
  return { rows: removed === 0 ? rows : kept, removed };
}

function filterBook(book, rules) {
  if (!book || typeof book !== "object") return { book, removed: 0 };
  const sells = keepOrders(book.sells, rules);
  const buys = rules.filterBuys === true ? keepOrders(book.buys, rules) : { rows: book.buys, removed: 0 };
  const removed = sells.removed + buys.removed;
  if (removed === 0) return { book, removed: 0 };
  const copy = { ...book };
  if (sells.removed > 0) copy.sells = sells.rows;
  if (buys.removed > 0) copy.buys = buys.rows;
  return { book: copy, removed };
}

function filterSummary(rows, rules) {
  if (!Array.isArray(rows) || rows.length === 0) return { rows, removed: 0 };
  const kept = rows.filter((row) => !(row && inCategories(row.type_id, rules)));
  const removed = rows.length - kept.length;
  return { rows: removed === 0 ? rows : kept, removed };
}

module.exports = { isSeedOrderId, filterBook, filterSummary };
