"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { writeSynced } = require("./labels");
const { createDocuments, validGalaxy } = require("./galaxyDocument");

const MARKETS = ["jita", "tranquility", "npc", "none"];
/** The order in which a new world is built. The server starts only after the last one. */
const STEPS = ["database", "market", "settings", "galaxy"];
const JOURNAL_SCHEMA = "evejs.docker-operation.v1";
/** RETURNING: another world may already be in the place of the new one, so nothing may be built any more. */
const JOURNAL_PHASES = ["EMPTYING", "BUILDING", "FINISHING", "RETURNING"];
const RETRIED = new Set(["EPERM", "EACCES", "EBUSY"]);
const RETRY_STEP_MS = 250;
const KEPT_LINES = 20;
const MAX_LINE_CHARS = 200;
const COLORS = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g");

function refuse(reason, detail, extra = {}) {
  return { ok: false, reason, detail: detail || null, ...extra };
}

const stepsOf = ({ market, keepSettings, galaxy }) => STEPS.filter((step) => (step !== "market" || market !== "none")
  && (step !== "settings" || keepSettings) && (step !== "galaxy" || galaxy));

function validBuild(build) {
  return Boolean(build) && MARKETS.includes(build.market) && typeof build.keepSettings === "boolean"
    && typeof build.failed === "boolean" && (build.galaxy === undefined || validGalaxy(build.galaxy))
    && stepsOf(build).includes(build.step);
}

/** Only a build with a season file has the key galaxy. */
const firstBuild = ({ market, keepSettings, galaxy = null }) => ({
  market, keepSettings, ...(galaxy ? { galaxy: { id: galaxy.id, sha256: galaxy.sha256 } } : {}), step: STEPS[0],
  failed: false,
});

/**
 * Keeps the season file beside the journal while work checks the request and builds the world.
 * @param {{galaxy:object|null, documents:object, read:Function, work:(galaxy:object|null)=>Promise<object>}} options
 *   read tells what the journal holds
 */
async function withDocument({ galaxy, documents, read, work }) {
  if (!galaxy) return work(null);
  const held = documents.keep(galaxy);
  if (!held.ok) return held;
  const done = await work(held);
  const found = read();
  const build = found.state === "open" ? found.journal.build : null;
  const needed = found.state === "unreadable" || Boolean(build && build.galaxy && build.galaxy.id === held.id);
  if (!needed) documents.remove(held);
  return done;
}

/** The output of a program: every line for the page, the last ones for the error. */
function lineKeeper(show, clean = (line) => line) {
  const kept = [];
  return {
    onLine(raw) {
      const line = clean(raw.replace(COLORS, "")).trim().slice(0, MAX_LINE_CHARS);
      if (!line) return;
      kept.push(line);
      if (kept.length > KEPT_LINES) kept.shift();
      show(line);
    },
    text: () => kept.join("\n"),
  };
}

/** @returns {object} a refusal for a program that ended badly */
function failedProgram(res, kept) {
  const why = res.timedOut ? "the time limit passed" : `exit ${res.status}`;
  return refuse(res.timedOut ? "BUILD_TIMED_OUT" : "BUILD_FAILED", `${why}\n${kept.text() || res.stderr}`.trim());
}

/**
 * Runs the steps of a build from the one that it has reached. enter writes the change to the journal before the step
 * begins and after it fails, so an interrupted build is continued from the same step.
 * @param {{build:object, work:Object<string, (show:Function)=>Promise<object>>, enter:Function, report:Function}} options
 */
async function runSteps({ build, work, enter, report }) {
  const steps = stepsOf(build);
  const warnings = [];
  for (let at = steps.indexOf(build.step); at < steps.length; at += 1) {
    const step = steps[at];
    await enter({ step, failed: false });
    const show = (line) => report({ phase: "building", step, line, stepNumber: at + 1, stepCount: steps.length });
    show(null);
    const done = await work[step](show);
    if (!done.ok) {
      await enter({ step, failed: true });
      return { ...done, step };
    }
    warnings.push(...(done.warnings || []));
  }
  return { ok: true, warnings };
}

/** What carrySettings of the agent could not copy, as warnings. */
const settingsWarnings = ({ failed }) => (failed.length > 0
  ? [{ code: "SETTINGS_NOT_CARRIED", detail: failed.join("; ") }] : []);

/** The note about a new world in Docker that is not finished. The local store has a journal of its own. */
function createDockerJournal(file, { sleep, retryMs }) {
  const patiently = async (work) => {
    for (let waited = 0; ; waited += RETRY_STEP_MS) {
      try {
        work();
        return;
      } catch (err) {
        if (!RETRIED.has(err.code) || waited >= retryMs) throw err;
      }
      await sleep(RETRY_STEP_MS);
    }
  };
  const problemOf = (journal) => {
    if (!journal || journal.schema !== JOURNAL_SCHEMA) return "it is not a note of this version";
    if (!JOURNAL_PHASES.includes(journal.phase)) return "its phase is not valid";
    if (!/^\d{14}$/.test(journal.stamp)) return "its stamp is not valid";
    if (journal.save !== `before-new-${journal.stamp}`) return "its automatic save is not valid";
    return validBuild(journal.build) ? null : "its build is not valid";
  };
  const documents = createDocuments(file);
  return {
    documents,

    /** @returns {{state:"none"}|{state:"open", journal:object}|{state:"unreadable", detail:string}} */
    read() {
      let problem;
      try {
        if (!fs.existsSync(file)) return { state: "none" };
        const journal = JSON.parse(fs.readFileSync(file, "utf8"));
        problem = problemOf(journal);
        if (!problem) return { state: "open", journal };
      } catch (err) {
        problem = err.message;
      }
      return {
        state: "unreadable",
        detail: `${file} cannot be used: ${problem}. The previous world is in the newest save before-new-*; restore it`,
      };
    },
    async write(journal) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = writeSynced(file, { schema: JOURNAL_SCHEMA, ...journal });
      await patiently(() => fs.renameSync(tmp, file));
    },
    async clear() {
      await patiently(() => fs.rmSync(file, { force: true }));
      documents.removeAll();
    },
  };
}

module.exports = {
  MARKETS, STEPS, stepsOf, validBuild, firstBuild, withDocument, lineKeeper, failedProgram, runSteps, settingsWarnings,
  createDockerJournal,
};
