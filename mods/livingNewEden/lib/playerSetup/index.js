"use strict";

const { PROVIDER_MODS, READ_ONLY_MODS, createProvider, createReadOnlyProvider } = require("../modSettings/providers");
const { textsOfLang } = require("../i18n/index");
const { MODS, LNE_ID, VISIBLE_MODULES } = require("./rules");
const { diagnose } = require("./diagnose");
const { logLine } = require("./format");
const { createWelcomeMailer } = require("./welcome");
const { createClientDataNotice } = require("./clientDataNotice");

const STATE = Object.freeze({ RUNNING: "running", STOPPED: "stopped" });
const MAX_DETAIL = 120;

function messageOf(err) {
  return String((err && err.message) || err).slice(0, MAX_DETAIL);
}

function readModConfig(modId, deps) {
  const readOnly = READ_ONLY_MODS.includes(modId);
  if (!readOnly && !PROVIDER_MODS.includes(modId)) return { ok: false, reason: "NO_PROVIDER" };
  const made = readOnly ? createReadOnlyProvider(modId, deps) : createProvider(modId, deps);
  if (!made || made.ok !== true) return { ok: false, reason: (made && made.reason) || "PROVIDER_FAILED" };
  if (typeof made.provider.current !== "function") return { ok: false, reason: "NO_CURRENT" };
  const facts = typeof made.provider.facts === "function" ? made.provider.facts() : null;
  const extra = facts !== null && typeof facts === "object" && !Array.isArray(facts) ? facts : {};
  return { ok: true, values: Object.freeze({ ...extra, ...made.provider.current() }) };
}

function lneOf(config) {
  const modules = config && config.modules && typeof config.modules === "object" ? config.modules : {};
  return Object.freeze({
    preset: config && typeof config.preset === "string" ? config.preset : null,
    modules: Object.freeze(Object.fromEntries(VISIBLE_MODULES.map((name) => [name,
      Boolean(modules[name] && modules[name].enabled === true)]))),
  });
}

function startPlayerSetup(deps) {
  const config = deps && deps.config;
  const settings = config && config.playerSetup;
  if (!settings || settings.enabled !== true) return { ok: false, reason: "disabled_by_config" };
  const adapter = deps.adapter || null;
  if (!adapter || typeof adapter.listLoadedModDirs !== "function" || typeof adapter.loadModConfig !== "function") {
    return { ok: false, reason: "adapter_unavailable" };
  }
  const env = deps.env || process.env;
  const logger = deps.logger && typeof deps.logger.log === "function" ? deps.logger : null;
  const liveConfig = deps.liveConfig && typeof deps.liveConfig.get === "function" ? deps.liveConfig : null;
  let state = STATE.RUNNING;
  let builds = 0;
  let current = null;
  let builtVersion = null;

  function log(line) {
    if (!logger) return;
    try {
      logger.log(line);
    } catch (_err) {
    }
  }

  function loadedDirsOf() {
    try {
      const r = adapter.listLoadedModDirs();
      if (r && r.ok === true && Array.isArray(r.dirs)) return [...r.dirs];
      log(`setup: loaded mods unknown - ${(r && r.reason) || "no_seam"}`);
    } catch (err) {
      log(`setup: loaded mods unknown - ${messageOf(err)}`);
    }
    return null;
  }

  function build(lneConfig) {
    const configs = {};
    for (const m of MODS) {
      if (m.id === LNE_ID) continue;
      try {
        configs[m.id] = readModConfig(m.id, { config: lneConfig, adapter, env, modDir: deps.modDir });
      } catch (err) {
        configs[m.id] = { ok: false, reason: "PROVIDER_FAILED", detail: messageOf(err) };
      }
    }
    builds += 1;
    const dirs = loadedDirsOf();
    return Object.freeze({ loadedDirs: dirs === null ? null : Object.freeze(dirs), configs: Object.freeze(configs),
      lne: lneOf(lneConfig), customTypesClientData: readClientData() });
  }

  function readClientData() {
    if (typeof adapter.readCustomTypesClientData !== "function") return { ok: false, reason: "READ_FAILED" };
    try {
      const r = adapter.readCustomTypesClientData();
      return r && typeof r === "object" ? r : { ok: false, reason: "READ_FAILED" };
    } catch (err) {
      return { ok: false, reason: "READ_FAILED", detail: messageOf(err) };
    }
  }

  function snapshot() {
    const version = liveConfig ? liveConfig.version : 0;
    if (current === null || version !== builtVersion) {
      current = build(liveConfig ? liveConfig.get() : config);
      builtVersion = version;
    }
    return current;
  }

  function liveSettings() {
    const live = liveConfig ? liveConfig.get() : config;
    return (live && live.playerSetup) || settings;
  }

  const store = deps.store && typeof deps.store.transaction === "function" ? deps.store : null;
  const mailSeams = typeof adapter.readPresence === "function" && typeof adapter.sendPlayerMail === "function"
    && typeof adapter.defaultMailSender === "function";
  const nowMs = deps.clock && typeof deps.clock.now === "function" ? () => deps.clock.now() : () => Date.now();
  const hasClientDataSeam = typeof adapter.readCustomTypesClientData === "function";
  const readClientDataForMail = hasClientDataSeam ? readClientData : null;

  let welcome = null;
  if (settings.welcomeMailEnabled === true) {
    if (!store || !mailSeams) {
      log(`setup: welcome mail off - ${store ? "adapter_unavailable" : "no_store"}`);
    } else {
      welcome = createWelcomeMailer({ store, adapter, i18n: deps.i18n || null, telemetry: deps.telemetry || null,
        setTimer: deps.setTimer, pollMs: settings.welcomePollMs, settingsOf: liveSettings, log, snapshot, nowMs,
        readClientData: readClientDataForMail });
      welcome.start();
    }
  }

  let clientDataMail = null;
  if (settings.clientDataMailEnabled === true) {
    if (!store || !mailSeams || !hasClientDataSeam) {
      log(`setup: client data mail off - ${store ? "adapter_unavailable" : "no_store"}`);
    } else {
      clientDataMail = createClientDataNotice({ store, adapter, i18n: deps.i18n || null,
        telemetry: deps.telemetry || null, setTimer: deps.setTimer, pollMs: settings.welcomePollMs,
        settingsOf: liveSettings, log, readClientData, nowMs });
      clientDataMail.start();
    }
  }

  function getStatus() {
    let setup = null;
    try {
      const d = diagnose(snapshot());
      setup = { counts: { ...d.counts }, rows: d.rows.map((row) => ({ mod: row.mod, state: row.state,
        reasonKey: row.reasonKey })) };
    } catch (err) {
      log(`setup: status failed - ${messageOf(err)}`);
    }
    return { state, builds, setup, welcome: welcome ? welcome.getStatus() : null,
      clientDataMail: clientDataMail ? clientDataMail.getStatus() : null };
  }

  function stop() {
    state = STATE.STOPPED;
    if (welcome) welcome.stop();
    if (clientDataMail) clientDataMail.stop();
  }

  try {
    const first = diagnose(snapshot());
    if (settings.logLineEnabled === true) {
      log(logLine(first, { maxItems: settings.logMaxItems, tx: textsOfLang(null, "en") }));
    }
  } catch (err) {
    log(`setup: diagnosis failed - ${messageOf(err)}`);
  }

  return { ok: true, playerSetup: Object.freeze({ getStatus, snapshot, stop,
    isRunning: () => state === STATE.RUNNING }) };
}

module.exports = { startPlayerSetup };
