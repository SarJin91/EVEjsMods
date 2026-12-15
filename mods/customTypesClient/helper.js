// SPDX-License-Identifier: AGPL-3.0-only AND GPL-3.0-only
"use strict";

const path = require("node:path");

const PROTOCOL = "evejs_launcher_mod_v1";
const DISPLAY_NAME = "Custom Types client data";
const RECEIPT_RELATIVE = "_local/mod-receipts/customTypesClient.json";
const PYTHON_MIN = [3, 11];
const PYTHON_NAMES = ["python3.14", "python3.13", "python3.12", "python3.11", "python3"];
const PYTHON_FALLBACKS = ["/usr/bin/python3", "/usr/local/bin/python3"];
const MESSAGE_LIMIT = 4096;
const OUTPUT_LIMIT = 1 << 20;
const WITHOUT_TOOLS_ACTIONS = new Set(["prepare_disable", "prepare_remove"]);

function reply(request, state, message, receipt) {
  const requestId = request && request.requestId ? String(request.requestId) : "invalid-request";
  const result = {
    protocol: PROTOCOL,
    requestId,
    success: state !== "failed",
    state,
    message: String(message).replace(/\s+/g, " ").trim().slice(0, MESSAGE_LIMIT),
    restartRequired: [],
    contributions: [],
    environment: {},
    arguments: [],
  };
  if (receipt) result.receipt = receipt;
  return result;
}

function parseArgs(argv) {
  const value = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 && index + 1 < argv.length ? argv[index + 1] : "";
  };
  const request = value("--request");
  const result = value("--result");
  return request && result ? { request, result } : null;
}

function saveReply(deps, resultPath, result) {
  deps.fs.writeFileSync(resultPath, JSON.stringify(result), "utf8");
}

function readJson(deps, file) {
  return JSON.parse(deps.fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

function isFile(deps, file) {
  try {
    return deps.fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function isDirectory(deps, file) {
  try {
    return deps.fs.statSync(file).isDirectory();
  } catch {
    return false;
  }
}

function lastLine(text) {
  const lines = String(text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1] : "no output";
}

function runWindows(deps, args) {
  const systemRoot = deps.env.SystemRoot || deps.env.windir || "";
  const installed = systemRoot
    ? path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "";
  const powershell = installed && isFile(deps, installed) ? installed : "powershell.exe";
  const script = path.join(deps.helperDir, "helper.ps1");
  const result = deps.spawnSync(powershell, [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
    "-RequestPath", args.request, "-ResultPath", args.result,
  ], { stdio: "inherit", windowsHide: true, env: deps.env });
  if (result.error) {
    let request = null;
    try {
      request = readJson(deps, args.request);
    } catch {
      request = null;
    }
    saveReply(deps, args.result, reply(request, "failed", `Windows PowerShell was not found: ${result.error.message}`));
    return 1;
  }
  return result.status ?? 1;
}

function findPython(deps) {
  const candidates = [];
  if (deps.env.CUSTOMTYPES_PYTHON) candidates.push(deps.env.CUSTOMTYPES_PYTHON);
  for (const directory of String(deps.env.PATH || "").split(":")) {
    if (!directory) continue;
    for (const name of PYTHON_NAMES) candidates.push(path.posix.join(directory, name));
  }
  candidates.push(...PYTHON_FALLBACKS);
  const probe = `import sys; raise SystemExit(0 if sys.version_info[:2] >= (${PYTHON_MIN[0]}, ${PYTHON_MIN[1]}) else 1)`;
  for (const candidate of candidates) {
    if (!isFile(deps, candidate)) continue;
    const result = deps.spawnSync(candidate, ["-I", "-c", probe], { encoding: "utf8" });
    if (result && !result.error && result.status === 0) return candidate;
  }
  return null;
}

function completeWithoutTools(deps, request) {
  const client = request.runtime && request.runtime.clientRoot ? String(request.runtime.clientRoot) : "";
  if (!client || !isDirectory(deps, client)) {
    return reply(request, "failed", "No EVE client folder is selected in the launcher.");
  }
  const receiptPath = path.join(client, RECEIPT_RELATIVE);
  if (isFile(deps, receiptPath)) {
    let existing = null;
    try {
      existing = readJson(deps, receiptPath);
    } catch {
      existing = null;
    }
    if (!existing || existing.state !== "restored") {
      return reply(request, "failed", "Python 3.11 or newer is missing, so the applied custom item data cannot be "
        + `removed. Install python3 with the system package manager, then disable '${DISPLAY_NAME}' again.`);
    }
  }
  const receipt = {
    schemaVersion: 1,
    modIdentity: request.mod && request.mod.identity ? String(request.mod.identity) : "",
    clientRoot: client,
    state: "restored",
  };
  deps.fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
  const temporary = `${receiptPath}.tmp`;
  deps.fs.writeFileSync(temporary, JSON.stringify(receipt), "utf8");
  deps.fs.renameSync(temporary, receiptPath);
  return reply(request, "ready", "No custom item data is applied to this client.",
    { base: "client", path: RECEIPT_RELATIVE, state: "restored", schemaVersion: 1 });
}

function runPosix(deps, args) {
  let request;
  try {
    request = readJson(deps, args.request);
  } catch (error) {
    saveReply(deps, args.result, reply(null, "failed", `The launcher request cannot be read: ${error.message}`));
    return 1;
  }
  if (!request || typeof request !== "object" || request.protocol !== PROTOCOL) {
    const known = request && typeof request === "object" ? request : null;
    saveReply(deps, args.result, reply(known, "failed", "Unsupported request protocol."));
    return 1;
  }
  const python = findPython(deps);
  if (!python) {
    const result = WITHOUT_TOOLS_ACTIONS.has(String(request.action))
      ? completeWithoutTools(deps, request)
      : reply(request, "failed", `'${DISPLAY_NAME}' needs Python 3.11 or newer (python3). Install it with the system `
        + "package manager (Fedora/Bazzite usually have it as /usr/bin/python3; Debian/Ubuntu: sudo apt install "
        + `python3), then enable '${DISPLAY_NAME}' again, or disable it to play without custom items.`);
    saveReply(deps, args.result, result);
    return result.success ? 0 : 1;
  }
  const env = { ...deps.env };
  delete env.PYTHONHOME;
  delete env.PYTHONPATH;
  const run = deps.spawnSync(python, [
    "-B", path.join(deps.helperDir, "launcher_helper.py"), "--request", args.request, "--result", args.result,
  ], { env, encoding: "utf8", maxBuffer: OUTPUT_LIMIT });
  let result = null;
  try {
    result = readJson(deps, args.result);
  } catch {
    result = null;
  }
  if (!result || typeof result !== "object" || result.protocol !== PROTOCOL
      || String(result.requestId) !== String(request.requestId)) {
    const output = [run && run.stderr, run && run.stdout, run && run.error && run.error.message]
      .filter(Boolean).join("\n");
    result = reply(request, "failed", `The ${DISPLAY_NAME} helper stopped without a reply: ${lastLine(output)}`);
    saveReply(deps, args.result, result);
  }
  return result.success ? 0 : 1;
}

function run(deps) {
  const args = parseArgs(deps.argv);
  if (!args) return 1;
  try {
    return deps.platform === "win32" ? runWindows(deps, args) : runPosix(deps, args);
  } catch (error) {
    try {
      saveReply(deps, args.result, reply(null, "failed", `The ${DISPLAY_NAME} helper stopped: ${error.message}`));
    } catch {
      return 1;
    }
    return 1;
  }
}

module.exports = { run, findPython, reply };

if (require.main === module) {
  process.exitCode = run({
    argv: process.argv.slice(2),
    platform: process.platform,
    env: process.env,
    fs: require("node:fs"),
    spawnSync: require("node:child_process").spawnSync,
    helperDir: __dirname,
  });
}
