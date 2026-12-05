"use strict";

const { findMod } = require("../../modsHelp/catalog");
const { escapeChatText } = require("../../inGameMap/format");

const { textsOfLang } = require("../../i18n/index");

const EN = textsOfLang(null, "en");
const PREFIX_RE = /^!\s*settings/i;
const MAX_FIND_KEYS = 10;
const MAX_ECHO_CHARS = 64;
const ELLIPSIS = "...";
const PARTIAL_ENTITY_RE = /&[#a-z0-9]*$/i;
const APPLY_KEY = Object.freeze({ live: "chat.settings.applyLive", restart: "chat.settings.applyRestart" });
const HELP = EN.t("chat.settings.help");

function txOf(opts) {
  return opts && opts.tx && typeof opts.tx.t === "function" ? opts.tx : EN;
}

function modIdOf(word) {
  const hit = findMod(word);
  return hit.length > 0 ? hit[0].mod : String(word);
}

function parseSettingsCommand(text) {
  const out = (cmd, mod = null, key = null, value = null) => ({ cmd, mod, key, value });
  const rest = String(text ?? "").trim().replace(PREFIX_RE, "").trim();
  if (rest === "") return out("link");
  const words = /^(\S+)(?:\s+(\S+))?(?:\s+(\S+))?(?:\s+([\s\S]+))?$/.exec(rest);
  if (!words) return out("help");
  const sub = words[1].toLowerCase();
  const [mod, key, tail] = [words[2], words[3], words[4] === undefined ? "" : words[4].trim()];
  if (!mod || !key) return out("help");
  if ((sub === "get" || sub === "reset") && tail === "") return out(sub, modIdOf(mod), key);
  if (sub === "set" && tail !== "") return out("set", modIdOf(mod), key, tail);
  if (sub === "find") return out("find", modIdOf(mod), tail === "" ? key : `${key} ${tail}`);
  return out("help");
}

function valueText(value, tx = EN) {
  if (value === null || value === undefined) return tx.t("chat.settings.unset");
  if (typeof value === "string") return value === "" ? "\"\"" : value;
  return JSON.stringify(value);
}

function echo(text) {
  return escapeChatText(String(text ?? "").slice(0, MAX_ECHO_CHARS));
}

function fit(text, maxChars) {
  if (!Number.isSafeInteger(maxChars) || maxChars <= 0 || text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - ELLIPSIS.length)).replace(PARTIAL_ENTITY_RE, "")}${ELLIPSIS}`;
}

function rangeOf(row, tx) {
  const hasMin = typeof row.min === "number";
  const hasMax = typeof row.max === "number";
  if (hasMin && hasMax) return tx.t("chat.settings.rangeBoth", { min: row.min, max: row.max });
  if (hasMin) return tx.t("chat.settings.rangeMin", { min: row.min });
  if (hasMax) return tx.t("chat.settings.rangeMax", { max: row.max });
  if (Array.isArray(row.values)) return tx.t("chat.settings.values", { values: row.values.join("|") });
  return "";
}

function formatGetReply(row, opts) {
  const tx = txOf(opts);
  const lock = row.locked ? tx.t("chat.settings.locked", { reason: row.lockReason || "?" }) : "";
  const text = tx.t("chat.settings.get", { key: row.key, next: valueText(row.next, tx),
    running: valueText(row.running, tx), source: row.source || "-", default: valueText(row.default, tx),
    range: rangeOf(row, tx), lock });
  return fit(escapeChatText(text), opts.maxReplyChars);
}

function formatFindReply(page, fragment, opts) {
  const tx = txOf(opts);
  const lineBreak = String(opts.lineBreak);
  const mod = escapeChatText(page.modId);
  if (page.total === 0) {
    return fit(tx.t("chat.settings.findNone", { mod, fragment: echo(fragment) }), opts.maxReplyChars);
  }
  const lines = [tx.t("chat.settings.findHead", { mod, total: page.total, fragment: echo(fragment) }),
    ...page.rows.slice(0, MAX_FIND_KEYS).map((r) => escapeChatText(`${r.key} = ${valueText(r.next, tx)}`))];
  let more = page.total - (lines.length - 1);
  const joined = () => [...lines, ...(more > 0 ? [tx.t("chat.settings.findMore", { count: more })] : [])]
    .join(lineBreak);
  while (lines.length > 1 && joined().length > opts.maxReplyChars) {
    lines.pop();
    more += 1;
  }
  return fit(joined(), opts.maxReplyChars);
}

function formatWriteReply(key, result, opts) {
  const tx = txOf(opts);
  const r = result && typeof result === "object" ? result : { ok: false, reason: "NO_RESULT" };
  const name = escapeChatText(key);
  if (r.ok !== true) {
    const detail = typeof r.detail === "string" && r.detail !== "" ? ` (${escapeChatText(r.detail)})` : "";
    return fit(tx.t("chat.settings.writeRefused", { key: name, reason: escapeChatText(r.reason || "UNKNOWN"), detail }),
      opts.maxReplyChars);
  }
  const apply = APPLY_KEY[r.apply] ? tx.t(APPLY_KEY[r.apply]) : escapeChatText(r.apply || "restart");
  const warning = Array.isArray(r.warnings) && r.warnings.length > 0 ? ` - ${escapeChatText(r.warnings[0])}` : "";
  return fit(tx.t("chat.settings.writeOk", { key: name, apply,
    noChange: r.changed === false ? tx.t("chat.settings.noChange") : "", warning }), opts.maxReplyChars);
}

function formatCommandRefusal(command, reason, opts) {
  const tx = txOf(opts);
  const what = `${echo(command.mod)}${command.key && command.cmd !== "find" ? ` ${echo(command.key)}` : ""}`;
  if (reason === "UNKNOWN_KEY") return fit(tx.t("chat.settings.noKey", { what }), opts.maxReplyChars);
  if (reason === "NOT_ENABLED") {
    return fit(tx.t("chat.settings.notEnabled", { mod: echo(command.mod) }), opts.maxReplyChars);
  }
  return fit(tx.t("chat.settings.refused", { what, reason: escapeChatText(reason) }), opts.maxReplyChars);
}

module.exports = { HELP, MAX_FIND_KEYS, parseSettingsCommand, valueText, formatGetReply, formatFindReply,
  formatWriteReply, formatCommandRefusal };
