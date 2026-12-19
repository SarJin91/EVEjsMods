"use strict";

const rules = require("./rules");
const { createOperations } = require("./operations");
const { MODES, chooseMode } = require("./detect");
const { MARKETS } = require("./newWorld");
const { isSeed, isParams } = require("./galaxies");

const LANGUAGES = ["en", "pl"];
const PAUSE_PER_CHECK = 5;
const REPLACES_WORLD = new Set(["restore", "new", "back", "retry"]);

const text = (value) => typeof value === "string";
const flag = (value) => value === undefined || typeof value === "boolean";
const optionalText = (value) => value === undefined || text(value);
const oneOf = (...allowed) => (value) => allowed.includes(value);
const mode = oneOf(...MODES);

/** The keys that each request may have, with a check of every value. */
const REQUESTS = {
  plan: { mode, command: oneOf("save", "restore", "new"), name: optionalText, galaxy: optionalText },
  save: { mode, label: text, startAfter: flag },
  restore: { mode, name: text, confirm: flag, startAfter: flag },
  create: { mode, market: oneOf(...MARKETS), keepSettings: flag, confirm: flag, galaxy: optionalText },
  remove: { mode, name: text, typed: text },
  describe: { mode, name: text, label: text },
  recover: { mode, direction: oneOf("back", "retry"), confirm: flag },
  server: { mode, action: oneOf("stop", "start"), confirm: flag },
  mode: { mode },
  settings: { language: oneOf(...LANGUAGES) },
  galaxy: { seed: isSeed, params: isParams },
  galaxies: {},
  cancel: {},
};
const ANY_MODE = new Set(["mode", "settings", "galaxy", "galaxies", "cancel"]);

function refuse(reason, detail = null) {
  return { ok: false, reason, detail };
}

function requestProblem(action, body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "the request must be an object";
  const allowed = REQUESTS[action];
  const unknown = Object.keys(body).find((key) => !Object.hasOwn(allowed, key));
  if (unknown) return `unknown field ${unknown}`;
  const wrong = Object.keys(allowed).find((key) => !allowed[key](body[key]));
  return wrong ? `wrong value of ${wrong}` : null;
}

/** For an EveJS without Create New Eden. */
const NO_GALAXIES = Object.fromEntries(["propose", "list", "documentOf"].map((name) => [name,
  () => refuse("GALAXY_UNAVAILABLE", "Create New Eden is not in this EveJS")]));

/** What the page shows and what it may ask for. Both stores have the same methods; only Docker controls the server. */
function createController({
  stores, config, choices, findWorlds, galaxies = NO_GALAXIES, launcher = () => null, version = null, now = Date.now,
}) {
  const times = config.window;
  const operations = createOperations({ now });
  const sessions = Object.fromEntries(MODES.map((name) => [name, {
    mode: name, store: stores[name], world: null, problem: null, saves: [], savesProblem: null, measuredAt: null,
    checkedAt: 0, pause: 0, working: false, measuring: false, stale: false, wasRunning: false, broken: false,
    queue: Promise.resolve(),
  }]));
  const found = { docker: null, local: null };
  const selected = { mode: null, ask: false, preferred: null, guessed: false, detecting: false, detectedAt: null };

  /** The stores refuse a second piece of work at the same time, so everything on a world waits for its turn. */
  const inTurn = (session, work) => {
    const turn = session.queue.then(work);
    session.queue = turn.catch(() => {});
    return turn;
  };

  const problemOf = ({ reason, detail }) => ({ reason, detail: detail || null });

  const seen = (session, world) => {
    session.world = world;
    session.problem = null;
    if (world.running === "yes" && world.runningReason === "SERVER_RUNNING") session.wasRunning = true;
  };

  const lost = (session, refusal) => {
    session.world = null;
    session.problem = problemOf(refusal);
  };

  const measure = async (session) => {
    session.stale = false;
    session.measuring = true;
    try {
      const world = await session.store.status();
      const listed = await session.store.list();
      if (world.ok) seen(session, world);
      else lost(session, world);
      session.saves = listed.ok ? listed.saves : [];
      session.savesProblem = listed.ok ? null : problemOf(listed);
    } finally {
      session.measuring = false;
      session.measuredAt = now();
    }
  };

  const check = async (session) => {
    const quick = await session.store.status({ quick: true });
    if (!quick.ok) {
      lost(session, quick);
      session.measuredAt = now();
      return;
    }
    const changed = quick.exists !== session.world.exists || quick.running !== session.world.running;
    seen(session, { ...session.world, ...quick });
    if (changed) await measure(session);
  };

  const inBackground = (session, work) => {
    if (session.working) return;
    session.working = true;
    const startedAt = now();
    inTurn(session, () => work(session)).catch((err) => lost(session, refuse("TOOL_ERROR", String(err.stack || err))))
      .finally(() => {
        session.working = false;
        session.checkedAt = now();
        session.pause = Math.max(times.quickCheckMs, PAUSE_PER_CHECK * (now() - startedAt));
      });
  };

  /** Called when the page asks, so nothing is measured for a closed page. */
  const refresh = (session) => {
    if (session.working || operations.busy()) return;
    const healthy = session.world && !session.savesProblem;
    const age = session.measuredAt === null ? Infinity : now() - session.measuredAt;
    if (session.stale || age >= (healthy ? times.measureMs : times.failedMeasureMs)) inBackground(session, measure);
    else if (session.world && now() - session.checkedAt >= session.pause) inBackground(session, check);
  };

  const detect = async () => {
    const facts = await findWorlds();
    const { mode: remembered } = choices.read();
    const running = {};
    if (facts.docker === "yes" && facts.local && !MODES.includes(remembered)) {
      await Promise.all(MODES.map(async (name) => {
        const status = await inTurn(sessions[name], () => stores[name].status({ quick: true }));
        running[name] = status.ok && status.running === "yes";
      }));
    }
    Object.assign(found, facts);
    if (selected.mode === null) {
      Object.assign(selected, chooseMode({ ...facts, remembered, running, launcher: launcher() }));
      // Without an answer of Docker the choice says nothing about which world the player uses.
      if (selected.mode && selected.mode !== remembered) {
        if (facts.docker === "unavailable") selected.guessed = true;
        else choices.write({ mode: selected.mode });
      }
    }
  };

  const look = () => {
    if (selected.detecting || selected.ask) return;
    if (selected.detectedAt !== null && now() - selected.detectedAt < times.quickCheckMs) return;
    selected.detecting = true;
    detect().catch(() => {}).finally(() => {
      selected.detecting = false;
      selected.detectedAt = now();
    });
  };

  /** Like inTurn, but a cancelled operation that still waits for its turn ends at once and never begins. */
  const inTurnOrCancelled = (session, signal, work) => new Promise((resolve, reject) => {
    const giveUp = () => resolve({ ...refuse("CANCELLED", "stopped before it began"), worldIntact: true });
    signal.addEventListener("abort", giveUp, { once: true });
    inTurn(session, async () => {
      if (signal.aborted) return;
      signal.removeEventListener("abort", giveUp);
      resolve(await work());
    }).catch(reject);
  });

  const operate = (session, { type, name = null, cancellable = false, startAfter = false, work }) => {
    const { store } = session;
    const started = operations.start({
      mode: session.mode, type, name, cancelPhases: cancellable ? store.cancelPhases : [],
      work: (progress, signal) => inTurnOrCancelled(session, signal, async () => {
        const result = await work(progress, signal);
        if (result.worldIntact === false) session.broken = true;
        else if (result.ok && REPLACES_WORLD.has(type)) session.broken = false;
        if (!startAfter || session.broken) return result;
        progress({ phase: "starting" });
        const server = await store.startServer();
        if (server.ok) return { ...result, serverStarted: true };
        const warning = { code: "SERVER_NOT_STARTED", reason: server.reason, detail: server.detail };
        return { ...result, warnings: [...(result.warnings || []), warning] };
      }),
    });
    if (!started.ok) return started;
    started.done.then((result) => {
      if (type === "stop") session.wasRunning = true;
      else if (result.ok && type !== "delete") session.wasRunning = false;
      session.stale = true;
      refresh(session);
    });
    return { ok: true, id: started.id };
  };

  /** Only a save that the list shows can be named by the page. */
  const listed = (session, name) => session.saves.find((save) => save.name === name)
    || refuse("SAVE_MISSING", `${name} is not on the list of saves`);

  const unconfirmed = () => refuse("CONFIRMATION_MISSING", "the request needs confirm: true");
  const newName = () => `world-${rules.utcStamp(now())}`;

  /** The other facts of the plan stay useful when the galaxy cannot be used: the player may take the normal map. */
  const planWithGalaxy = async (session, id) => {
    const galaxy = galaxies.documentOf(id);
    if (galaxy.ok) return inTurn(session, () => session.store.planNew({ galaxy }));
    const plan = await inTurn(session, () => session.store.planNew());
    return plan.ok ? { ...plan, galaxyProblem: galaxy } : plan;
  };

  const actions = {
    async plan(session, { command, name, galaxy }) {
      if (command === "save") return inTurn(session, () => session.store.plan("save", newName()));
      if (command === "new" && galaxy !== undefined) return planWithGalaxy(session, galaxy);
      if (command === "new") return inTurn(session, () => session.store.planNew());
      const save = listed(session, name);
      return save.ok === false ? save : inTurn(session, () => session.store.plan("restore", save.name));
    },

    save(session, { label, startAfter = false }) {
      const problem = rules.labelProblem(label);
      if (problem) return refuse("INVALID_LABEL", problem);
      const name = newName();
      return operate(session, {
        type: "save", name, cancellable: true, startAfter: startAfter && Boolean(session.store.startServer),
        work: (progress, signal) => session.store.save({ name, label }, progress, signal),
      });
    },

    restore(session, { name, confirm, startAfter = false }) {
      if (confirm !== true) return unconfirmed();
      const save = listed(session, name);
      if (save.ok === false) return save;
      if (!save.usable) return refuse("SAVE_NOT_USABLE", save.reason);
      return operate(session, {
        type: "restore", name: save.name, cancellable: true, startAfter: startAfter && Boolean(session.store.startServer),
        work: (progress, signal) => session.store.restore({ name: save.name }, progress, signal),
      });
    },

    create(session, { market, keepSettings = true, confirm, galaxy: id }) {
      if (confirm !== true) return unconfirmed();
      const galaxy = id === undefined ? null : galaxies.documentOf(id);
      if (galaxy && !galaxy.ok) return galaxy;
      const wanted = { market, keepSettings, ...(galaxy ? { galaxy } : {}) };
      return operate(session, {
        type: "new", cancellable: true,
        work: (progress, signal) => session.store.startNew(wanted, progress, signal),
      });
    },

    remove(session, { name, typed }) {
      const save = listed(session, name);
      if (save.ok === false) return save;
      if (typed !== save.name) return refuse("NAME_MISMATCH", `expected ${save.name}`);
      return operate(session, {
        type: "delete", name: save.name, work: (progress) => session.store.remove({ name: save.name }, progress),
      });
    },

    async describe(session, { name, label }) {
      const save = listed(session, name);
      if (save.ok === false) return save;
      const result = await session.store.describe({ name: save.name, label });
      if (result.ok) {
        session.saves = session.saves.map((each) => (each.name === save.name ? { ...each, label } : each));
        // A measurement that has already read the descriptions would bring the old one back.
        session.stale = session.stale || session.working;
      }
      return result;
    },

    recover(session, { direction, confirm }) {
      if (confirm !== true) return unconfirmed();
      const unfinished = session.world && session.world.unfinished;
      const building = direction === "retry" && Boolean(unfinished) && unfinished.type === "new";
      return operate(session, {
        type: building ? "new" : direction,
        work: (progress, signal) => session.store.recover(direction, progress, signal),
      });
    },

    server(session, { action, confirm }) {
      const { store } = session;
      if (!store.stopServer) return refuse("COMMAND_UNAVAILABLE", "only the Docker server can be controlled here");
      if (action === "stop" && confirm !== true) return unconfirmed();
      if (action === "start" && session.broken) {
        return refuse("UNFINISHED_OPERATION", "the last operation may have left an incomplete world");
      }
      return operate(session, { type: action, work: () => (action === "stop" ? store.stopServer() : store.startServer()) });
    },

    mode(_session, body) {
      Object.assign(selected, { mode: body.mode, ask: false, preferred: null, guessed: false });
      return { ok: true, remembered: choices.write({ mode: body.mode }) };
    },

    settings: (_session, { language }) => ({ ok: true, remembered: choices.write({ language }) }),
    galaxy: (_session, { seed, params }) => galaxies.propose({ seed, params }),
    galaxies: () => galaxies.list(),
  };

  return {
    busy: operations.busy,
    current: operations.view,
    cancel: operations.cancel,
    last: operations.last,

    async handle(action, body) {
      const problem = requestProblem(action, body);
      if (problem) return refuse("BAD_REQUEST", problem);
      if (action === "cancel") return operations.cancel();
      if (operations.busy() && action !== "settings") return refuse("BUSY");
      // Another tab may have switched the world, and both worlds may have a save of the same name.
      if (!ANY_MODE.has(action) && body.mode !== selected.mode) return refuse("MODE_CHANGED");
      return actions[action](sessions[selected.mode], body);
    },

    state() {
      const session = sessions[selected.mode] || null;
      if (session) refresh(session);
      else look();
      const { language } = choices.read();
      return {
        ok: true, version, mode: selected.mode, ask: selected.ask, preferred: selected.preferred,
        guessed: selected.guessed, detecting: !session && !selected.ask && selected.detectedAt === null, found: { ...found },
        language: LANGUAGES.includes(language) ? language : null, reserveBytes: config.freeSpaceReserveBytes,
        world: session && session.world, problem: session && session.problem, saves: session ? session.saves : [],
        savesProblem: session && session.savesProblem, measured: Boolean(session && session.measuredAt !== null),
        measuring: Boolean(session && session.measuring), serverWasRunning: Boolean(session && session.wasRunning),
        worldBroken: Boolean(session && session.broken),
        serverControl: Boolean(session && session.store.stopServer), operation: operations.view(), last: operations.last(),
      };
    },
  };
}

module.exports = { createController, ACTIONS: Object.keys(REQUESTS) };
