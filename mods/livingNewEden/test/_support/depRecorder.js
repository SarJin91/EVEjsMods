"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const childProcess = require("node:child_process");
const workerThreads = require("node:worker_threads");
const { fileURLToPath } = require("node:url");

const STACK_FRAMES = 12;
const SELF = __filename;
const ENV_CHILD_DIR = "LNE_DEPREC_CHILD_DIR";
const ENV_FROM = "LNE_DEPREC_FROM";
const ENV_TOKEN = "LNE_DEPREC_TOKEN";
const ENV_ROOT = "LNE_DEPREC_ROOT";
const PRELOAD_OPTION = `--require ${JSON.stringify(SELF.split(path.sep).join("/"))}`;
const LOADER_READ_EXT = /\.(c?js|json|node)$/i;
const FILE_READERS = ["readFileSync", "readFile", "existsSync", "statSync", "lstatSync", "accessSync", "openSync", "createReadStream"];
const DIR_READERS = ["readdirSync", "readdir", "opendirSync"];
const PROMISE_FILE_READERS = ["readFile"];
const PROMISE_DIR_READERS = ["readdir"];
const NODE_NAMES = new Set(["node", "node.exe"]);

const caseFold = process.platform === "win32" ? (s) => s.toLowerCase() : (s) => s;
const toPosix = (p) => p.split(path.sep).join("/");

function writeAtomic(file, text) {
  const tmp = `${file}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function toAbsolute(target) {
  if (typeof target === "string") return path.resolve(target);
  if (Buffer.isBuffer(target)) return path.resolve(target.toString());
  if (target instanceof URL) return target.protocol === "file:" ? fileURLToPath(target) : null;
  return null;
}

function stackFrames() {
  const holder = {};
  const prevLimit = Error.stackTraceLimit;
  const prevPrepare = Error.prepareStackTrace;
  Error.stackTraceLimit = STACK_FRAMES;
  Error.prepareStackTrace = (_err, frames) => frames;
  try {
    Error.captureStackTrace(holder, stackFrames);
    return Array.isArray(holder.stack) ? holder.stack : [];
  } finally {
    Error.stackTraceLimit = prevLimit;
    Error.prepareStackTrace = prevPrepare;
  }
}

function frameFileName(frame) {
  const name = frame && typeof frame.getFileName === "function" ? frame.getFileName() : null;
  if (!name) return null;
  if (name.startsWith("file:")) {
    try { return fileURLToPath(name); } catch { return null; }
  }
  return name;
}

function isNodeCommand(command) {
  if (typeof command !== "string" || command === "") return false;
  if (caseFold(path.resolve(command)) === caseFold(process.execPath)) return true;
  return NODE_NAMES.has(caseFold(path.basename(command)));
}

function firstToken(commandLine) {
  const text = String(commandLine).trim();
  const quoted = /^"([^"]*)"|^'([^']*)'/.exec(text);
  if (quoted) return quoted[1] !== undefined ? quoted[1] : quoted[2];
  return text.split(/\s+/)[0] || "";
}

function createRecorder({ root, childFrom = null, testsMap = {} }) {
  const rootAbs = path.resolve(root);
  const rootKey = caseFold(rootAbs + path.sep);
  const tmpKey = caseFold(path.resolve(os.tmpdir()) + path.sep);
  const edges = new Map();
  const opaque = new Set();
  const pending = new Map();
  const resolved = new Map();
  let currentCase = null;
  let tokenSeq = 0;

  const relOf = (abs) => {
    if (!abs) return null;
    const key = caseFold(abs);
    if (!key.startsWith(rootKey) || key.startsWith(tmpKey)) return null;
    const rel = toPosix(path.relative(rootAbs, abs));
    if (rel === "" || rel === ".git" || rel.startsWith(".git/")) return null;
    return rel;
  };

  const caller = () => {
    let first = null;
    for (const frame of stackFrames()) {
      const file = frameFileName(frame);
      if (!file || file === SELF) continue;
      if (first === null) {
        first = file;
        if (file.startsWith("node:internal/modules/")) return { from: null, loaderRead: true };
      }
      if (/[\\/]node_modules[\\/]/.test(file)) continue;
      if (relOf(file) !== null) return { from: file, loaderRead: false };
    }
    return { from: null, loaderRead: false };
  };

  const fromRel = (fromAbs) => {
    if (childFrom !== null) return childFrom;
    const rel = relOf(fromAbs);
    return rel !== null ? rel : currentCase;
  };

  const addEdge = (from, to) => {
    if (!from || !to || from === to) return;
    let set = edges.get(from);
    if (!set) {
      set = new Set();
      edges.set(from, set);
    }
    set.add(to);
  };

  const noteRequire = (request, parent) => {
    if (typeof request !== "string" || Module.isBuiltin(request)) return;
    const parentFile = parent && typeof parent.filename === "string" ? parent.filename : null;
    let byRequest = resolved.get(parentFile);
    if (!byRequest) {
      byRequest = new Map();
      resolved.set(parentFile, byRequest);
    }
    let target = byRequest.get(request);
    if (target === undefined) {
      try { target = Module._resolveFilename(request, parent); } catch { target = null; }
      byRequest.set(request, target);
    }
    const to = relOf(target);
    if (to === null) return;
    const fromAbs = parentFile !== null && relOf(parentFile) !== null ? parentFile : caller().from;
    addEdge(fromRel(fromAbs), to);
  };

  const noteRead = (target, prefix) => {
    const abs = toAbsolute(target);
    const to = relOf(abs);
    if (to === null) return;
    const where = caller();
    if (where.loaderRead && LOADER_READ_EXT.test(abs)) return;
    addEdge(fromRel(where.from), prefix + to);
  };

  const spawnerFrom = () => fromRel(caller().from) || "(unknown)";
  const childDirRef = { dir: null };

  const childEnv = (env, from) => {
    tokenSeq += 1;
    const token = `${process.pid}-${tokenSeq}`;
    pending.set(token, from);
    const base = env && typeof env === "object" ? env : process.env;
    const prev = base.NODE_OPTIONS ? String(base.NODE_OPTIONS) : "";
    return Object.assign({}, base, {
      NODE_OPTIONS: prev ? `${prev} ${PRELOAD_OPTION}` : PRELOAD_OPTION,
      [ENV_CHILD_DIR]: childDirRef.dir,
      [ENV_FROM]: from,
      [ENV_TOKEN]: token,
      [ENV_ROOT]: rootAbs,
    });
  };

  const withNodeEnv = (args, optionsAt, node) => {
    const given = args[optionsAt];
    const hasOptions = given !== null && typeof given === "object" && !Array.isArray(given);
    if (hasOptions && given.env && typeof given.env === "object" && given.env[ENV_TOKEN]) return args;
    const from = spawnerFrom();
    if (!node || !childDirRef.dir) {
      opaque.add(from);
      return args;
    }
    const out = args.slice();
    const options = Object.assign({}, hasOptions ? given : {});
    options.env = childEnv(options.env, from);
    if (hasOptions) out[optionsAt] = options;
    else if (given === undefined || given === null) out[optionsAt] = options;
    else out.splice(optionsAt, 0, options);
    return out;
  };

  return {
    rootAbs,
    childDirRef,
    edges,
    opaque,
    pending,
    noteRequire,
    noteRead,
    withNodeEnv,
    spawnerFrom,
    setCase(file) { currentCase = file == null ? null : testsMap[file] || file; },
  };
}

function wrapMethod(owner, name, makeWrapper) {
  const original = owner && owner[name];
  if (typeof original !== "function") return;
  try { owner[name] = makeWrapper(original); } catch { /* read-only export */ }
}

function installWrappers(rec) {
  const originalLoad = Module._load;
  Module._load = function recordLoad(request, parent, isMain) {
    try { rec.noteRequire(request, parent); } catch { /* recording never changes loading */ }
    return originalLoad.apply(this, arguments);
  };

  const readerWrapper = (prefix) => (original) => function recordRead(target) {
    try { rec.noteRead(target, prefix); } catch { /* recording never changes the read */ }
    return original.apply(this, arguments);
  };
  for (const name of FILE_READERS) wrapMethod(fs, name, readerWrapper(""));
  for (const name of DIR_READERS) wrapMethod(fs, name, readerWrapper("dir:"));
  for (const name of PROMISE_FILE_READERS) wrapMethod(fs.promises, name, readerWrapper(""));
  for (const name of PROMISE_DIR_READERS) wrapMethod(fs.promises, name, readerWrapper("dir:"));

  const optionsIndex = (args) => (Array.isArray(args[1]) ? 2 : 1);
  const spawnWrapper = (pickNode) => (original) => function recordSpawn(...args) {
    let next = args;
    try {
      const at = optionsIndex(args);
      next = rec.withNodeEnv(args, at, pickNode(args, at));
    } catch { next = args; }
    return original.apply(this, next);
  };
  const shellCommand = (args, at) => {
    const options = args[at];
    const shell = options && typeof options === "object" && !Array.isArray(options) && options.shell;
    return shell ? firstToken(args[0]) : args[0];
  };
  const byCommand = (args, at) => isNodeCommand(shellCommand(args, at));
  const byForkExecPath = (args, at) => {
    const options = args[at];
    const execPath = options && typeof options === "object" && !Array.isArray(options) ? options.execPath : undefined;
    return execPath === undefined || isNodeCommand(execPath);
  };
  wrapMethod(childProcess, "spawn", spawnWrapper(byCommand));
  wrapMethod(childProcess, "spawnSync", spawnWrapper(byCommand));
  wrapMethod(childProcess, "execFile", spawnWrapper(byCommand));
  wrapMethod(childProcess, "execFileSync", spawnWrapper(byCommand));
  wrapMethod(childProcess, "fork", spawnWrapper(byForkExecPath));

  const execWrapper = (original) => function recordExec(...args) {
    let next = args;
    try { next = rec.withNodeEnv(args, 1, isNodeCommand(firstToken(args[0]))); } catch { next = args; }
    return original.apply(this, next);
  };
  wrapMethod(childProcess, "exec", execWrapper);
  wrapMethod(childProcess, "execSync", execWrapper);

  const OriginalWorker = workerThreads.Worker;
  if (typeof OriginalWorker === "function") {
    try {
      workerThreads.Worker = class RecordedWorker extends OriginalWorker {
        constructor(...args) {
          try { rec.opaque.add(rec.spawnerFrom()); } catch { /* recording never blocks a worker */ }
          super(...args);
        }
      };
    } catch { /* read-only export */ }
  }
}

function readChildFiles(dir) {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return out; }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      out.push({ token: name.slice(0, -".json".length), data: JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) });
    } catch { /* a torn child file counts as missing */ }
  }
  return out;
}

function buildDepmap(rec, testsMap) {
  const edges = new Map();
  for (const [from, set] of rec.edges) edges.set(from, new Set(set));
  const opaque = new Set(rec.opaque);
  const pending = new Map(rec.pending);
  const seen = new Set();
  for (const { token, data } of readChildFiles(rec.childDirRef.dir)) {
    seen.add(token);
    const from = typeof data.from === "string" ? data.from : null;
    if (from !== null && Array.isArray(data.edges)) {
      let set = edges.get(from);
      if (!set) {
        set = new Set();
        edges.set(from, set);
      }
      for (const to of data.edges) if (typeof to === "string" && to !== from) set.add(to);
    }
    for (const o of Array.isArray(data.opaque) ? data.opaque : []) opaque.add(o);
    for (const [t, f] of Array.isArray(data.pending) ? data.pending : []) pending.set(t, f);
  }
  for (const [token, from] of pending) if (!seen.has(token)) opaque.add(from);
  const sortedEdges = {};
  for (const from of [...edges.keys()].sort()) sortedEdges[from] = [...edges.get(from)].sort();
  return {
    schema: 1,
    kind: "lne-test-depmap",
    root: toPosix(rec.rootAbs),
    recordedAt: new Date().toISOString(),
    tests: Object.assign({}, testsMap),
    edges: sortedEdges,
    opaque: [...opaque].sort(),
  };
}

function install({ root, outFile, testsMap = {}, childDir }) {
  const rec = createRecorder({ root, testsMap });
  rec.childDirRef.dir = childDir || null;
  installWrappers(rec);
  return {
    setCase: rec.setCase,
    flush() {
      try {
        writeAtomic(outFile, `${JSON.stringify(buildDepmap(rec, testsMap))}\n`);
        return { ok: true };
      } catch (err) {
        return { ok: false, reason: "IO_FAILED", detail: String((err && err.message) || err) };
      } finally {
        if (rec.childDirRef.dir) {
          try { fs.rmSync(rec.childDirRef.dir, { recursive: true, force: true }); } catch { /* best effort */ }
        }
      }
    },
  };
}

function installChild(env) {
  const dir = env[ENV_CHILD_DIR];
  const from = env[ENV_FROM];
  const token = env[ENV_TOKEN];
  const root = env[ENV_ROOT];
  if (!dir || !from || !token || !root) return false;
  for (const key of [ENV_CHILD_DIR, ENV_FROM, ENV_TOKEN, ENV_ROOT]) delete env[key];
  if (typeof env.NODE_OPTIONS === "string") {
    const rest = env.NODE_OPTIONS.split(PRELOAD_OPTION).join("").trim();
    if (rest) env.NODE_OPTIONS = rest;
    else delete env.NODE_OPTIONS;
  }
  const rec = createRecorder({ root, childFrom: from });
  rec.childDirRef.dir = dir;
  installWrappers(rec);
  process.on("exit", () => {
    try {
      const targets = new Set();
      for (const set of rec.edges.values()) for (const to of set) targets.add(to);
      const payload = { from, edges: [...targets].sort(), opaque: [...rec.opaque].sort(), pending: [...rec.pending] };
      writeAtomic(path.join(dir, `${token}.json`), JSON.stringify(payload));
    } catch { /* a missing child file marks the spawner opaque */ }
  });
  return true;
}

if (process.env[ENV_TOKEN]) installChild(process.env);

module.exports = { STACK_FRAMES, install, installChild };
