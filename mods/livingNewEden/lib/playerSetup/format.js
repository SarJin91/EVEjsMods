"use strict";

const { SETTINGS_CHAT_FIX } = require("./rules");

const STATE_KEYS = Object.freeze({
  on: "chat.setup.state.on",
  off: "chat.setup.state.off",
  notLoaded: "chat.setup.state.notLoaded",
  needsAction: "chat.setup.state.needsAction",
  unknown: "chat.setup.state.unknown",
});

function paramsOf(row, tx) {
  const p = row.params || {};
  return { mod: p.title || row.mod, modId: row.mod, field: p.fieldKey ? tx.t(p.fieldKey) : "", ...(p.values || {}) };
}

function fixKeyOf(row, canUseSettingsChat) {
  if (!Object.prototype.hasOwnProperty.call(SETTINGS_CHAT_FIX, row.fixKey)) return row.fixKey;
  return canUseSettingsChat(row.mod) === true ? SETTINGS_CHAT_FIX[row.fixKey] : row.fixKey;
}

function setupLine(row, tx, canUseSettingsChat) {
  const params = paramsOf(row, tx);
  const base = { mod: params.mod, state: tx.t(STATE_KEYS[row.state] || STATE_KEYS.unknown),
    reason: tx.t(row.reasonKey, params) };
  if (!row.fixKey) return tx.t("chat.setup.line", base);
  return tx.t("chat.setup.lineFix", { ...base, fix: tx.t(fixKeyOf(row, canUseSettingsChat), params) });
}

function setupLines(diagnosis, tx, opts) {
  const rows = diagnosis && Array.isArray(diagnosis.rows) ? diagnosis.rows : [];
  const can = opts && typeof opts.canUseSettingsChat === "function" ? opts.canUseSettingsChat : () => false;
  return rows.map((row) => setupLine(row, tx, can));
}

function logLine(diagnosis, opts) {
  const tx = opts.tx;
  const counts = diagnosis.counts;
  const unknown = counts.unknown || 0;
  if (counts.needsAction === 0 && unknown === 0) return `setup: all ${counts.on} mods ready`;
  const pending = diagnosis.rows.filter((row) => row.state === "needsAction"
    || (row.state === "unknown" && row.setsState === true));
  const max = Number.isSafeInteger(opts.maxItems) && opts.maxItems > 0 ? opts.maxItems : pending.length;
  const items = pending.slice(0, max).map((row) => `${row.mod}: ${tx.t(row.reasonKey, paramsOf(row, tx))}`);
  if (pending.length > max) items.push(`+${pending.length - max} more`);
  const unknownPart = unknown > 0 ? `, ${unknown} unknown` : "";
  return `setup: ${counts.on} on, ${counts.needsAction} need action${unknownPart} (${items.join("; ")}) `
    + "- type !mods setup in game";
}

module.exports = { setupLines, logLine };
