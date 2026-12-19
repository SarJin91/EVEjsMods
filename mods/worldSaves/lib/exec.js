"use strict";

const childProcess = require("node:child_process");
const path = require("node:path");

const TASKKILL = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
const treeOf = (child) => ["/PID", String(child.pid), "/T", "/F"];
const tied = new Set();

/** Ends the program together with everything that it started. */
function killTree(child) {
  return new Promise((resolve) => {
    const onlyChild = () => {
      child.kill("SIGKILL");
      resolve();
    };
    if (process.platform !== "win32") {
      onlyChild();
      return;
    }
    const killer = childProcess.spawn(TASKKILL, treeOf(child), { shell: false, windowsHide: true, stdio: "ignore" });
    killer.on("error", onlyChild);
    killer.on("close", (status) => (status === 0 ? resolve() : onlyChild()));
  });
}

process.on("exit", () => {
  for (const child of tied) {
    if (process.platform === "win32") childProcess.spawnSync(TASKKILL, treeOf(child), { windowsHide: true });
    else child.kill("SIGKILL");
  }
});

/**
 * Runs a program without a shell. Never rejects: a program that cannot start or is stopped gives status null.
 * @param {{onLine?:(line:string)=>void, signal?:AbortSignal, timeoutMs?:number, cwd?:string, env?:object,
 *   verbatim?:boolean, errorLines?:boolean, endWithTool?:boolean, heldFile?:number}} [options]
 *   errorLines: onLine also gets the error output; heldFile: an open file that the program and its children keep open
 * @returns {Promise<{status:number|null, stdout:string, stderr:string, timedOut?:boolean}>}
 */
function run(cmd, args, {
  onLine = null, signal = null, timeoutMs = 0, cwd = undefined, env = undefined, verbatim = false, errorLines = false,
  endWithTool = false, heldFile = null,
} = {}) {
  return new Promise((resolve) => {
    const out = { status: null, stdout: "", stderr: "" };
    const emit = (text) => {
      if (!onLine || !text) return;
      try {
        onLine(text);
      } catch (_err) {
        // A broken listener must not change the outcome of the program.
      }
    };
    const reader = () => {
      let pending = "";
      return {
        add(chunk) {
          const parts = (pending + chunk).split(/[\r\n]/);
          pending = parts.pop();
          parts.forEach(emit);
        },
        end: () => emit(pending),
      };
    };
    const readers = { stdout: reader(), stderr: reader() };
    let child;
    let timer = null;
    let stopped = false;
    const finish = (status, extra = {}) => {
      clearTimeout(timer);
      tied.delete(child);
      if (signal) signal.removeEventListener("abort", stop);
      resolve({ ...out, ...extra, status });
    };
    // The children of a stopped program can keep its output open, so nothing waits for the end of the output.
    const halt = async (extra) => {
      if (stopped) return;
      stopped = true;
      await killTree(child);
      child.stdout.destroy();
      child.stderr.destroy();
      finish(null, extra);
    };
    const stop = () => halt({});
    if (signal && signal.aborted) {
      resolve({ ...out, stderr: "stopped before the start" });
      return;
    }
    try {
      child = childProcess.spawn(cmd, args, {
        shell: false, windowsHide: true, cwd, env, windowsVerbatimArguments: verbatim,
        stdio: ["ignore", "pipe", "pipe", ...(heldFile === null ? [] : [heldFile])],
      });
    } catch (err) {
      resolve({ ...out, stderr: String(err) });
      return;
    }
    if (endWithTool && child.pid !== undefined) tied.add(child);
    if (signal) signal.addEventListener("abort", stop, { once: true });
    if (timeoutMs > 0) timer = setTimeout(() => halt({ timedOut: true }), timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      out.stdout += chunk;
      readers.stdout.add(chunk);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      out.stderr += chunk;
      if (errorLines) readers.stderr.add(chunk);
    });
    child.on("error", (err) => {
      out.stderr += String(err);
      if (child.pid === undefined) finish(null);
    });
    child.on("close", (status) => {
      readers.stdout.end();
      readers.stderr.end();
      if (!stopped) finish(status);
    });
  });
}

function jsonObject(line) {
  try {
    const value = JSON.parse(line);
    return value && typeof value === "object" ? value : null;
  } catch (_err) {
    return null;
  }
}

/** @returns {{phase:string, doneBytes:number, totalBytes:number}|null} */
function progressOf(line) {
  const value = jsonObject(line);
  return value && value.progress && typeof value.progress.phase === "string" ? value.progress : null;
}

/** @returns {object|null} the last line that is a result; a progress line is never one */
function lastResult(stdout) {
  for (const line of String(stdout || "").split(/\r?\n/).reverse()) {
    const value = jsonObject(line);
    if (value && typeof value.ok === "boolean" && !("progress" in value)) return value;
  }
  return null;
}

module.exports = { run, progressOf, lastResult };
