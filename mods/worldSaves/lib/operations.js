"use strict";

const SHOWN_RESULT = ["ok", "reason", "detail", "worldIntact", "save", "partialFolder", "partialVolume", "serverStarted",
  "needBytes", "reserveBytes", "freeBytes", "step"];

/** One long operation at a time, with its progress and the last result. It does not depend on who is watching. */
function createOperations({ now = Date.now } = {}) {
  let current = null;
  let last = null;
  let lastId = 0;

  const progressOf = (op) => (event) => {
    const step = event.step || null;
    if (event.phase !== op.phase || step !== op.step) {
      op.phase = event.phase;
      op.step = step;
      op.phaseAt = now();
      // Work that cannot be cancelled may be followed by a phase with the name of an earlier one.
      op.cancellable = op.cancellable && op.cancelPhases.includes(event.phase);
    }
    op.doneBytes = event.doneBytes || 0;
    op.totalBytes = event.totalBytes || 0;
    op.build = step ? { step, line: event.line || null, number: event.stepNumber, count: event.stepCount } : null;
  };

  const finish = (op, result) => {
    const shown = Object.fromEntries(SHOWN_RESULT.filter((key) => key in result).map((key) => [key, result[key]]));
    last = {
      id: op.id, mode: op.mode, type: op.type, name: op.name, cancelled: op.cancelled, ...shown,
      warnings: result.warnings || [],
    };
    current = null;
    return result;
  };

  return {
    /**
     * @param {{mode:string, type:string, name?:string|null, cancelPhases?:string[],
     *   work:(progress:Function, signal:AbortSignal)=>Promise<object>}} request
     * @returns {{ok:true, id:number, done:Promise<object>}|{ok:false, reason:"BUSY"}}
     */
    start({ mode, type, name = null, cancelPhases = [], work }) {
      if (current) return { ok: false, reason: "BUSY" };
      const controller = new AbortController();
      const op = {
        id: lastId += 1, mode, type, name, phase: "checking", phaseAt: now(), doneBytes: 0, totalBytes: 0, cancelPhases,
        step: null, build: null,
        cancellable: cancelPhases.includes("checking"), cancelled: false, controller,
      };
      current = op;
      const done = Promise.resolve().then(() => work(progressOf(op), controller.signal))
        .catch((err) => ({ ok: false, reason: "TOOL_ERROR", detail: String((err && err.stack) || err) }))
        .then((result) => finish(op, result));
      return { ok: true, id: op.id, done };
    },

    cancel() {
      if (!current || !current.cancellable) return { ok: false, reason: "CANNOT_CANCEL" };
      current.cancelled = true;
      current.cancellable = false;
      current.controller.abort();
      return { ok: true };
    },

    busy: () => current !== null,
    last: () => last,
    view() {
      if (!current) return null;
      const { id, type, name, phase, doneBytes, totalBytes, cancellable, cancelled, build } = current;
      const phaseMs = now() - current.phaseAt;
      return { id, type, name, phase, phaseMs, doneBytes, totalBytes, cancellable, cancelled, build };
    },
  };
}

module.exports = { createOperations };
