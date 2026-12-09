"use strict";

const { createPoller } = require("../presence/poller");
const { filetimeOf } = require("../notices/schema");
const { builtinI18n, textsOfLang } = require("../i18n/index");
const { diagnose } = require("./diagnose");
const { setupLines } = require("./format");
const { STATE: ROW_STATE } = require("./rules");
const { WELCOME_TABLE, WELCOME_SETUP_VERSION, CLIENT_DATA_NOTICE_TABLE } = require("./schema");

const METRIC_SENT = "welcome.sent";
const METRIC_SEND_FAILED = "welcome.sendFailed";
const METRIC_SKIPPED_KNOWN = "welcome.skippedKnown";
const METRIC_DEFERRED = "welcome.deferred";
const METRIC_OF = Object.freeze({ sent: METRIC_SENT, sendFailed: METRIC_SEND_FAILED,
  skippedKnown: METRIC_SKIPPED_KNOWN, deferred: METRIC_DEFERRED });
const COUNTERS = Object.freeze(["sent", "sendFailed", "skippedKnown", "deferred", "passes", "presenceFailed",
  "claimFailed", "composeFailed", "noSender", "readFailed"]);
const STATE = Object.freeze({ RUNNING: "running", STOPPED: "stopped" });
const MAIL_FORMAT = Object.freeze({ lineBreak: "<br>", maxBodyChars: 8000 });
const SHIP_WING_ID = "shipWing";
const MAX_CODE = 40;
const READ_CHUNK = 500;
const OUTCOME = Object.freeze({ SENT: "sent", FAILED: "failed", KNOWN: "known", RETRY: "retry" });

const isId = (v) => Number.isSafeInteger(v) && v > 0;
const codeOf = (value) => String(value ?? "unknown").replace(/[^\w:.\-]/g, "_").slice(0, MAX_CODE);

function fitBody(lines, sep, maxChars) {
  let body = "";
  for (const line of lines) {
    const next = body === "" ? line : `${body}${sep}${line}`;
    if (next.length > maxChars) break;
    body = next;
  }
  return body;
}

function commandLines(tx, withWing) {
  const line = (cmd, key) => tx.t("mail.welcome.command", { cmd, summary: tx.t(key) });
  const out = [line("!mods", "mail.welcome.cmd.mods"), tx.t("chat.mods.setupLine"),
    line("!board", "chat.mods.summary.board"), line("!map", "chat.mods.summary.map")];
  if (withWing) out.push(line("!wing", "chat.mods.summary.wing"));
  return out;
}

function composeWelcomeMail(diagnosis, tx, opts = {}) {
  const rows = diagnosis && Array.isArray(diagnosis.rows) ? diagnosis.rows : [];
  const on = setupLines({ rows: rows.filter((row) => row.state === ROW_STATE.ON) }, tx);
  const fixes = setupLines({ rows: rows.filter((row) => row.state !== ROW_STATE.ON) }, tx,
    { canUseSettingsChat: () => false });
  const none = tx.t("mail.welcome.none");
  const lines = [tx.t("mail.welcome.intro"), "", tx.t("mail.welcome.on"), ...(on.length > 0 ? on : [none]), "",
    tx.t("mail.welcome.needsAction"), ...(fixes.length > 0 ? fixes : [none]), "", tx.t("mail.welcome.commands"),
    ...commandLines(tx, opts.withWing === true), "", tx.t("mail.welcome.footer")];
  const sep = typeof opts.lineBreak === "string" ? opts.lineBreak : MAIL_FORMAT.lineBreak;
  const max = Number.isSafeInteger(opts.maxBodyChars) ? opts.maxBodyChars : MAIL_FORMAT.maxBodyChars;
  return { title: tx.t("mail.welcome.title"), body: fitBody(lines, sep, max) };
}

function claimInTx(db, characterId, now, clientDataCode = null) {
  const info = db.prepare(`INSERT OR IGNORE INTO ${WELCOME_TABLE} (character_id, sent_at, setup_version)
    VALUES (?, ?, ?)`).run(characterId, now, WELCOME_SETUP_VERSION);
  if (info.changes !== 1) return false;
  if (clientDataCode !== null) {
    db.prepare(`INSERT OR REPLACE INTO ${CLIENT_DATA_NOTICE_TABLE} (character_id, code, sent_at) VALUES (?, ?, ?)`)
      .run(characterId, clientDataCode, now);
  }
  return true;
}

function knownInTx(db, characterIds) {
  const out = [];
  for (let i = 0; i < characterIds.length; i += READ_CHUNK) {
    const part = characterIds.slice(i, i + READ_CHUNK);
    const marks = part.map(() => "?").join(", ");
    for (const row of db.prepare(`SELECT character_id FROM ${WELCOME_TABLE} WHERE character_id IN (${marks})`)
      .all(...part)) out.push(Number(row.character_id));
  }
  return out;
}

function createWelcomeMailer(deps) {
  const d = deps || {};
  const store = d.store;
  const adapter = d.adapter;
  const settingsOf = typeof d.settingsOf === "function" ? d.settingsOf : () => ({});
  const nowMs = typeof d.nowMs === "function" ? d.nowMs : () => 0;
  const telemetry = d.telemetry && typeof d.telemetry.count === "function" ? d.telemetry : null;
  const i18n = d.i18n && typeof d.i18n.forCharacter === "function" ? d.i18n : builtinI18n();
  const entries = new Map();
  const known = new Set();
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
    log(`setup: welcome mail ${what} - ${code}`);
  };
  const bump = (name) => {
    counters[name] += 1;
    if (!telemetry || !METRIC_OF[name]) return;
    try {
      telemetry.count(METRIC_OF[name], 1);
    } catch (_err) {
    }
  };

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

  function clientDataCode() {
    if (typeof d.readClientData !== "function") return null;
    try {
      const r = d.readClientData();
      return r && r.ok === true && typeof r.code === "string" ? r.code : null;
    } catch (_err) {
      return null;
    }
  }

  function welcomeOne(characterId, pass, now) {
    const sender = resolveSender();
    if (!sender.ok) {
      counters.noSender += 1;
      logOnce("no sender", sender.reason);
      return OUTCOME.RETRY;
    }
    let mail;
    try {
      if (pass.snapshot === undefined) pass.snapshot = d.snapshot();
      mail = composeWelcomeMail(diagnose(pass.snapshot), textsOf(characterId), {
        withWing: Array.isArray(pass.snapshot.loadedDirs) && pass.snapshot.loadedDirs.includes(SHIP_WING_ID) });
    } catch (err) {
      counters.composeFailed += 1;
      logOnce("compose failed", (err && (err.code || err.message)) || err);
      return OUTCOME.RETRY;
    }
    const code = clientDataCode();
    const claimed = store.transaction("playerSetup.welcomeClaim", (db) => claimInTx(db, characterId, now, code));
    if (!claimed || claimed.ok !== true) {
      counters.claimFailed += 1;
      logOnce("claim failed", claimed && claimed.reason);
      return OUTCOME.RETRY;
    }
    if (claimed.value !== true) {
      bump("skippedKnown");
      return OUTCOME.KNOWN;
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

  function welcomeDue(due, S, now) {
    const read = store.transaction("playerSetup.welcomeKnown", (db) => knownInTx(db, due));
    if (!read || read.ok !== true || !Array.isArray(read.value)) {
      counters.readFailed += 1;
      logOnce("read failed", read && read.reason);
      return;
    }
    const inDb = new Set(read.value);
    const pass = {};
    let attempts = 0;
    for (const id of due) {
      const e = entries.get(id);
      if (inDb.has(id)) {
        known.add(id);
        e.done = true;
        bump("skippedKnown");
        continue;
      }
      if (attempts >= S.welcomeMaxPerPass) {
        bump("deferred");
        continue;
      }
      const outcome = welcomeOne(id, pass, now);
      if (outcome === OUTCOME.RETRY) break;
      known.add(id);
      e.done = true;
      if (outcome !== OUTCOME.KNOWN) attempts += 1;
    }
  }

  function runPass() {
    counters.passes += 1;
    if (state !== STATE.RUNNING) return;
    const S = settingsOf() || {};
    if (S.welcomeMailEnabled !== true) {
      entries.clear();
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
        e = { seenAt: now, done: known.has(id) };
        entries.set(id, e);
        if (e.done) bump("skippedKnown");
      }
      if (e.done || now - e.seenAt < S.welcomeDelayMs) continue;
      due.push(id);
    }
    if (due.length > 0) welcomeDue(due, S, now);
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
    known.clear();
  }

  function getStatus() {
    return { state, tracked: entries.size, counters: { ...counters } };
  }

  return Object.freeze({ start, stop, runPass, getStatus });
}

module.exports = { createWelcomeMailer, composeWelcomeMail, fitBody, codeOf, WELCOME_METRICS: METRIC_OF,
  MAIL_FORMAT };
