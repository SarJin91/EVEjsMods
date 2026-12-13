"use strict";

const Module = require("module");
const { isMainThread } = require("worker_threads");

const MOD_VERSION = "1.0.1";
const LOG_PREFIX = "[npcWeaponDisruption]";
const INSTALL_FLAG = "__npcWeaponDisruptionLoaderInstalled";
const NO_INSTALL_ENV = "NPCWD_NO_INSTALL";

const log = Object.freeze({
  info: (message) => console.log(`${LOG_PREFIX} ${message}`),
  warn: (message) => console.warn(`${LOG_PREFIX} ${message}`),
});

const onOff = (value) => (value ? "on" : "off");

function install(options = {}) {
  const env = options.env || process.env;
  const moduleApi = options.moduleApi || Module;
  const logger = options.log || log;
  const flagHost = options.flagHost || globalThis;
  if (env[NO_INSTALL_ENV] === "1" || !isMainThread || flagHost[INSTALL_FLAG]) return null;
  flagHost[INSTALL_FLAG] = true;
  try {
    const { loadConfig } = require("./config");
    const { createStats } = require("./lib/equipmentView");
    const { installHook } = require("./lib/hook");
    const config = options.config || loadConfig({ env });
    if (!config.enabled) {
      logger.info(`v${MOD_VERSION} disabled`);
      return { config, hook: null };
    }
    const stats = createStats();
    const hook = installHook({ moduleApi, config, log: logger, stats, setTimer: options.setTimer });
    logger.info(`v${MOD_VERSION} loaded (missiles=${onOff(config.entityMissiles)}, ` +
      `rangeGate=${onOff(config.rangeGate)})`);
    return { config, hook, stats };
  } catch (error) {
    console.error(`${LOG_PREFIX} install failed, mod disabled: ${(error && error.stack) || error}`);
    return null;
  }
}

const installedState = install();

module.exports = { MOD_VERSION, INSTALL_FLAG, NO_INSTALL_ENV, install, installedState };
