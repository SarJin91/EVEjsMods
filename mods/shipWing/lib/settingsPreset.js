"use strict";

/** @typedef {boolean|number|string} PresetValue */
/** @typedef {{ name: string, layer: string, values: Readonly<Record<string, PresetValue>> }} PresetSelection */
/** @typedef {{ name: string, layer: string, total: number, applied: string[],
 *              overridden: Array<{ key: string, source: string }> }} PresetSummary */

const PRESET_NONE = "none";
const PRESET_SOURCE = "preset";
const PRESET_LIST_MAX = 10;
const NO_LAYER = "default";
const NO_VALUES = Object.freeze({});

function presetNames(presets) {
  const table = presets !== null && typeof presets === "object" ? presets : {};
  return [PRESET_NONE, ...Object.keys(table).filter((name) => name !== PRESET_NONE)];
}

/**
 * Picks the preset from the winning layer (layers lowest first). Invalid text in a layer is ignored
 * with a warning and the next lower layer applies; no valid layer gives the fallback ("none" when missing).
 * @param {{ presets: object, layers: Array<{ source?: string, label: string, raw: unknown }>, fallback?: string }} input
 * @returns {{ selection: PresetSelection, warnings: string[] }}
 */
function selectPreset(input) {
  const presets = input && input.presets !== null && typeof input.presets === "object" ? input.presets : {};
  const layers = input && Array.isArray(input.layers) ? input.layers : [];
  const names = presetNames(presets);
  const warnings = [];
  let name = PRESET_NONE;
  let layer = NO_LAYER;
  const fallback = input ? input.fallback : undefined;
  if (fallback !== undefined && fallback !== null && fallback !== PRESET_NONE) {
    if (typeof fallback === "string" && names.includes(fallback)) name = fallback;
    else warnings.push(`default preset "${String(fallback)}" is not one of ${names.join(", ")} - ignored`);
  }
  for (const entry of layers) {
    if (!entry || entry.raw === undefined || entry.raw === null) continue;
    const text = typeof entry.raw === "string" ? entry.raw.trim() : null;
    if (text === "") continue;
    if (text === null || !names.includes(text)) {
      warnings.push(`preset "${text === null ? String(entry.raw) : text}" from ${entry.label} is not one of `
        + `${names.join(", ")} - ignored`);
      continue;
    }
    name = text;
    layer = typeof entry.source === "string" && entry.source !== "" ? entry.source : String(entry.label);
  }
  const values = name === PRESET_NONE ? NO_VALUES : presets[name];
  return { selection: Object.freeze({ name, layer, values }), warnings };
}

/**
 * Compares the final config with the selection: applied = final value equals the preset value,
 * overridden = differs (with the source that won).
 * @returns {PresetSummary}
 */
function summarizePreset(selection, valueOf, sourceOf) {
  const values = selection && selection.values ? selection.values : NO_VALUES;
  const keys = Object.keys(values);
  const applied = [];
  const overridden = [];
  for (const key of keys) {
    if (valueOf(key) === values[key]) applied.push(key);
    else overridden.push({ key, source: String(sourceOf(key)) });
  }
  return {
    name: selection && typeof selection.name === "string" ? selection.name : PRESET_NONE,
    layer: selection && typeof selection.layer === "string" ? selection.layer : NO_LAYER,
    total: keys.length,
    applied,
    overridden,
  };
}

/**
 * One log line, or null for "none".
 * @param {PresetSummary} summary
 * @returns {string|null}
 */
function presetLine(summary) {
  if (!summary || typeof summary.name !== "string" || summary.name === PRESET_NONE) return null;
  const applied = Array.isArray(summary.applied) ? summary.applied.length : 0;
  const overridden = Array.isArray(summary.overridden) ? summary.overridden : [];
  let line = `preset ${summary.name} (${summary.layer}): ${applied} of ${summary.total} settings applied`;
  if (overridden.length > 0) {
    const listed = overridden.slice(0, PRESET_LIST_MAX).map((o) => `${o.key} (${o.source})`).join(", ");
    const more = overridden.length > PRESET_LIST_MAX ? `, +${overridden.length - PRESET_LIST_MAX} more` : "";
    line += `; set by the player: ${listed}${more}`;
  }
  return line;
}

module.exports = { PRESET_NONE, PRESET_SOURCE, PRESET_LIST_MAX, presetNames, selectPreset, summarizePreset, presetLine };
