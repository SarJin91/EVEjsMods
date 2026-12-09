"use strict";

const { templateIn, sharedTexts } = require("../../i18n/content");

const ITEM_PREFIX = "prices.item.";
const MAX_CODE_LENGTH = 32;

function itemKeyOf(code) {
  if (typeof code !== "string" || code.length < 1 || code.length > MAX_CODE_LENGTH) return null;
  return `${ITEM_PREFIX}${code.replace(":", ".")}`;
}

function hasKey(texts, key) {
  try {
    return Boolean(texts) && typeof texts.has === "function" && texts.has(key) === true;
  } catch (_err) {
    return false;
  }
}

function itemLabelIn(lang, code) {
  const key = itemKeyOf(code);
  if (key === null) return typeof code === "string" ? code : "";
  let texts = null;
  try {
    texts = sharedTexts();
  } catch (_err) {
    texts = null;
  }
  if (!hasKey(texts, key)) return code;
  try {
    const v = templateIn(lang, key);
    return typeof v === "string" && v !== "" && v !== key ? v : code;
  } catch (_err) {
    return code;
  }
}

function itemLabels(texts, codes) {
  const out = {};
  for (const code of Array.isArray(codes) ? codes : []) {
    if (typeof code !== "string" || Object.prototype.hasOwnProperty.call(out, code)) continue;
    const key = itemKeyOf(code);
    let label = code;
    if (key !== null && hasKey(texts, key)) {
      try {
        const v = texts.t(key);
        if (typeof v === "string" && v !== "" && v !== key) label = v;
      } catch (_err) {
        label = code;
      }
    }
    out[code] = label;
  }
  return out;
}

module.exports = { ITEM_PREFIX, itemKeyOf, itemLabelIn, itemLabels };
