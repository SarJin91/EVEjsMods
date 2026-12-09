"use strict";

const { createPoller } = require("../presence/poller");
const { filetimeOf } = require("../notices/schema");
const { builtinI18n, textsOfLang } = require("../i18n/index");
const { fitBody, codeOf, MAIL_FORMAT } = require("./welcome");
const { WELCOME_TABLE, CLIENT_DATA_NOTICE_TABLE } = require("./schema");

const METRIC_SENT = "clientDataMail.sent";
const METRIC_SEND_FAILED = "clientDataMail.sendFailed";
const METRIC_SKIPPED_SAME = "clientDataMail.skippedSame";
const METRIC_DEFERRED = "clientDataMail.deferred";
const METRIC_OF = Object.freeze({ sent: METRIC_SENT, sendFailed: METRIC_SEND_FAILED,
  skippedSame: METRIC_SKIPPED_SAME, deferred: METRIC_DEFERRED });
const COUNTERS = Object.freeze(["sent", "sendFailed", "skippedSame", "deferred", "waitingWelcome", "passes",
  "presenceFailed", "noClientData", "claimFailed", "composeFailed", "noSender", "readFailed"]);
const STATE = Object.freeze({ RUNNING: "running", STOPPED: "stopped" });
const READ_CHUNK = 500;
const DATE_LENGTH = 16;
const PART_KEYS = Object.freeze([["added", "mail.clientData.part.added"], ["changed", "mail.clientData.part.changed"],
  ["removed", "mail.clientData.part.removed"]]);
const OUTCOME = Object.freeze({ SENT: "sent", FAILED: "failed", SAME: "same", RETRY: "retry" });

const isId = (v) => Number.isSafeInteger(v) && v > 0;

function dateOf(iso) {
  if (typeof iso !== "string" || !Number.isFinite(Date.parse(iso))) return null;
  return `${new Date(Date.parse(iso)).toISOString().slice(0, DATE_LENGTH).replace("T", " ")} UTC`;
}

function composeClientDataMail(data, tx, opts = {}) {
  const date = dateOf(data.changedAt);
  const since = date ? tx.t("mail.clientData.since", { date }) : "";
  const lines = [tx.t("mail.clientData.intro", { since, packs: data.packCount, code: data.code })];
  const previous = data.previous;
  if (previous) {
    const parts = PART_KEYS.filter(([field]) => Array.isArray(previous[field]) && previous[field].length > 0)
      .map(([field, key]) => tx.t(key, { packs: previous[field].join(", ") }));
    if (parts.length > 0) lines.push(tx.t("mail.clientData.latest", { parts: parts.join("; ") }));
  }
  lines.push("", tx.t("mail.clientData.fix"), "", tx.t("mail.clientData.footer"));
  const sep = typeof opts.lineBreak === "string" ? opts.lineBreak : MAIL_FORMAT.lineBreak;
  const max = Number.isSafeInteger(opts.maxBodyChars) ? opts.maxBodyChars : MAIL_FORMAT.maxBodyChars;
  return { title: tx.t("mail.clientData.title"), body: fitBody(lines, sep, max) };
}

function readInTx(db, characterIds, withWelcome) {
  const codes = [];
  const welcomed = [];
  for (let i = 0; i < characterIds.length; i += READ_CHUNK) {
    const part = characterIds.slice(i, i + READ_CHUNK);
    const marks = part.map(() => "?").join(", ");
    for (const row of db.prepare(`SELECT character_id, code FROM ${CLIENT_DATA_NOTICE_TABLE}
      WHERE character_id IN (${marks})`).all(...part)) codes.push([Number(row.character_id), String(row.code)]);
    if (!withWelcome) continue;
    for (const row of db.prepare(`SELECT character_id FROM ${WELCOME_TABLE} WHERE character_id IN (${marks})`)
      .all(...part)) welcomed.push(Number(row.character_id));
  }
  return { codes, welcomed };
}

function claimInTx(db, characterId, code, now) {
  const info = db.prepare(`INSERT INTO ${CLIENT_DATA_NOTICE_TABLE} (character_id, code, sent_at) VALUES (?, ?, ?)
    ON CONFLICT(character_id) DO UPDATE SET code = excluded.code, sent_at = excluded.sent_at
    WHERE code <> excluded.code`).run(characterId, code, now);
  return info.changes === 1;
}

function createClientDataNotice(deps) {
  const d = deps || {};
  const store = d.store;
  const adapter = d.adapter;
  const settingsOf = typeof d.settingsOf === "function" ? d.settingsOf : () => ({});
  const nowMs = typeof d.nowMs === "function" ? d.nowMs : () => 0;
  const telemetry = d.telemetry && typeof d.telemetry.count === "function" ? d.telemetry : null;
  const i18n = d.i18n && typeof d.i18n.forCharacter === "function" ? d.i18n : builtinI18n();
  const entries = new Map();
  const noticed = new Map();
  const counters = Object.fromEntries(COUNTERS.map((n) => [n, 0]));
  const logged = new Set();
  let state = STATE.RUNNING;
  let senderId = null;

  const log = (line) => {
    if (typeof d.log !== "function") return;
    try {
      d.log(line);
    } catch (_err) {
    }
  };
  const logOnce = (what, reason) => {
    const code = codeOf(reason);
    if (logged.has(`${what}:${code}`)) return;
    logged.add(`${what}:${code}`);
    log(`setup: client data mail ${what} - ${code}`);
  };
  const bump = (name) => {
    counters[name] += 1;
    if (!telemetry || !METRIC_OF[name]) return;
    try {
      telemetry.count(METRIC_OF[name], 1);
    } catch (_err) {
    }
  };

  function readData() {
    let r;
    try {
      r = typeof d.readClientData === "function" ? d.readClientData() : null;
    } catch (_err) {
      r = null;
    }
    return r && r.ok === true && typeof r.code === "string" ? r : null;
  }

  function resolveSender() {
    if (senderId !== null) return { ok: true, senderId };
    let r;
    try {
      r = adapter.defaultMailSender();
    } catch (err) {
      r = { ok: false, reason: "MAIL_THREW", detail: err && err.message };
    }
    if (r && r.ok === true && isId(r.senderId)) {
      senderId = r.senderId;
      return { ok: true, senderId };
    }
    return { ok: false, reason: (r && r.reason) || "NO_RESULT" };
  }

  function textsOf(characterId) {
    let lang = null;
    try {
      lang = i18n.forCharacter(characterId);
    } catch (_err) {
      lang = null;
    }
    return textsOfLang(i18n, lang);
  }

  function noticeOne(characterId, data, now) {
    const sender = resolveSender();
    if (!sender.ok) {
      counters.noSender += 1;
      logOnce("no sender", sender.reason);
      return OUTCOME.RETRY;
    }
    let mail;
    try {
      mail = composeClientDataMail(data, textsOf(characterId));
    } catch (err) {
      counters.composeFailed += 1;
      logOnce("compose failed", (err && (err.code || err.message)) || err);
      return OUTCOME.RETRY;
    }
    const claimed = store.transaction("playerSetup.clientDataClaim",
      (db) => claimInTx(db, characterId, data.code, now));
    if (!claimed || claimed.ok !== true) {
      counters.claimFailed += 1;
      logOnce("claim failed", claimed && claimed.reason);
      return OUTCOME.RETRY;
    }
    if (claimed.value !== true) {
      bump("skippedSame");
      return OUTCOME.SAME;
    }
    let r;
    try {
      r = adapter.sendPlayerMail({ senderId: sender.senderId, toCharacterId: characterId, title: mail.title,
        body: mail.body, sentDate: filetimeOf(now) });
    } catch (err) {
      r = { ok: false, reason: "MAIL_THREW", detail: err && err.message };
    }
    if (r && r.ok === true) {
      bump("sent");
      return OUTCOME.SENT;
    }
    bump("sendFailed");
    logOnce("send failed", r && r.reason);
    return OUTCOME.FAILED;
  }

  function noticeDue(due, data, S, now) {
    const withWelcome = S.welcomeMailEnabled === true;
    const read = store.transaction("playerSetup.clientDataKnown", (db) => readInTx(db, due, withWelcome));
    if (!read || read.ok !== true || !read.value || !Array.isArray(read.value.codes)) {
      counters.readFailed += 1;
      logOnce("read failed", read && read.reason);
      return;
    }
    const codes = new Map(read.value.codes);
    const welcomed = new Set(read.value.welcomed);
    let attempts = 0;
    for (const id of due) {
      if (codes.get(id) === data.code) {
        noticed.set(id, data.code);
        bump("skippedSame");
        continue;
      }
      if (withWelcome && !welcomed.has(id)) {
        counters.waitingWelcome += 1;
        continue;
      }
      if (attempts >= S.clientDataMaxPerPass) {
        bump("deferred");
        continue;
      }
      const outcome = noticeOne(id, data, now);
      if (outcome === OUTCOME.RETRY) break;
      noticed.set(id, data.code);
      if (outcome !== OUTCOME.SAME) attempts += 1;
    }
  }

  function runPass() {
    counters.passes += 1;
    if (state !== STATE.RUNNING) return;
    const S = settingsOf() || {};
    if (S.clientDataMailEnabled !== true) {
      entries.clear();
      return;
    }
    const data = readData();
    if (!data) {
      counters.noClientData += 1;
      return;
    }
    let res;
    try {
      res = adapter.readPresence();
    } catch (_err) {
      res = null;
    }
    if (!res || res.ok !== true || !Array.isArray(res.characters)) {
      counters.presenceFailed += 1;
      return;
    }
    const now = nowMs();
    const seen = new Set();
    const due = [];
    for (const c of res.characters) {
      if (!c || !isId(c.characterId)) continue;
      const id = c.characterId;
      if (seen.has(id)) continue;
      seen.add(id);
      let e = entries.get(id);
      if (!e) {
        e = { seenAt: now };
        entries.set(id, e);
        if (noticed.get(id) === data.code) bump("skippedSame");
      }
      if (noticed.get(id) === data.code || now - e.seenAt < S.welcomeDelayMs) continue;
      due.push(id);
    }
    if (due.length > 0) noticeDue(due, data, S, now);
    if (res.truncated === true) return;
    for (const id of [...entries.keys()]) {
      if (!seen.has(id)) entries.delete(id);
    }
  }

  const poller = createPoller({ runPass, intervalMs: d.pollMs, now: nowMs, setTimer: d.setTimer,
    onError: (err) => logOnce("pass failed", (err && (err.code || err.message)) || err) });

  function start() {
    poller.start();
  }

  function stop() {
    if (state === STATE.STOPPED) return;
    state = STATE.STOPPED;
    poller.stop();
    entries.clear();
    noticed.clear();
  }

  function getStatus() {
    return { state, tracked: entries.size, counters: { ...counters } };
  }

  return Object.freeze({ start, stop, runPass, getStatus });
}

module.exports = { createClientDataNotice, composeClientDataMail, CLIENT_DATA_MAIL_METRICS: METRIC_OF };
