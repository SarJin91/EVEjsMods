"use strict";

const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { createDockerStore } = require("./dockerStore");
const { createLocalStore } = require("./localStore");
const { createController } = require("./controller");
const { findDockerWorld, findLocalWorld, launcherMode, createChoices } = require("./detect");
const { createGalaxies } = require("./galaxies");
const { startServer } = require("./server");
const { run } = require("./exec");
const { translate } = require("../ui/i18n");

const IDLE_CHECK_MS = 30000;
const OPENERS = {
  win32: ["rundll32.exe", "url.dll,FileProtocolHandler"],
  darwin: ["open"],
  linux: ["xdg-open"],
};

/** Opens the default browser without a shell. The address is also in the console, so a failure is not an error. */
function openBrowser(url, { platform = process.platform, spawn = childProcess.spawn } = {}) {
  const [command, ...args] = OPENERS[platform] || OPENERS.linux;
  const child = spawn(command, [...args, url], { shell: false, detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
}

function systemLanguage() {
  return Intl.DateTimeFormat().resolvedOptions().locale.startsWith("pl") ? "pl" : "en";
}

/** Serves the page until the player closes the console, presses Ctrl+C, or no page has asked for a long time. */
async function openWindow({
  root, config, version = null, env = process.env, open = openBrowser, write = (line) => process.stdout.write(`${line}\n`),
  stores = { docker: createDockerStore({ root, config }), local: createLocalStore({ root, config, env }) },
  findWorlds = async () => ({
    docker: await findDockerWorld({ exec: run, config }), local: findLocalWorld({ root, env }),
  }),
  now = Date.now, clock = { start: setInterval, stop: clearInterval }, signals = process,
}) {
  const choices = createChoices(root);
  const language = choices.read().language || systemLanguage();
  const say = (key, values) => write(translate(language, key, values));
  if (!fs.existsSync(path.join(root, "server", "index.js"))) {
    say("consoleWrongFolder", { folder: root });
    return 2;
  }
  const galaxies = createGalaxies({ root, kept: config.window.galaxyProposals, now });
  const controller = createController({
    stores, config, choices, version, launcher: () => launcherMode(env), findWorlds, now,
    ...(galaxies.files ? { galaxies } : {}),
  });
  let usedAt = now();
  const server = await startServer({
    controller, galaxyPage: galaxies.files, onRequest: () => { usedAt = now(); },
  });
  say("consoleReady", { url: server.url });
  say("consoleKeepOpen");
  open(server.url);

  const closed = await new Promise((resolve) => {
    let askedAbout = null;
    let timer = null;
    const end = (text) => {
      clock.stop(timer);
      signals.removeListener("SIGINT", interrupt);
      resolve(text);
    };
    const interrupt = () => {
      const operation = controller.current();
      if (!operation || operation.id === askedAbout) {
        end("consoleClosed");
        return;
      }
      askedAbout = operation.id;
      if (controller.cancel().ok) say("consoleCancelling");
      else say(operation.phase === "building" ? "consoleBuilding" : "consoleBusy");
    };
    timer = clock.start(() => {
      if (controller.busy()) usedAt = now();
      else if (now() - usedAt >= config.window.idleExitMs) end("consoleIdle");
    }, IDLE_CHECK_MS);
    signals.on("SIGINT", interrupt);
  });
  say(closed);
  await server.close();
  return 0;
}

module.exports = { openWindow, openBrowser };
