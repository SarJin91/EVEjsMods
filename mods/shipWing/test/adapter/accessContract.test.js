"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const MOD_ROOT = path.join(__dirname, "..", "..");
const SCANNED_DIRS = Object.freeze(["lib/core", "lib/adapter"]);
const NAME = "[A-Za-z_$][\\w$]*";

const FACTORIES = Object.freeze({
  active: ["activeAccess", "createActiveAccess"],
  burst: ["burstAccess", "createBurstAccess"],
  cargo: ["cargoAccess", "createCargoAccess"],
  combat: ["combatAccess", "createCombatAccess"],
  dps: ["dpsAccess", "createDpsAccess"],
  drone: ["droneAccess", "createDroneAccess"],
  ewar: ["ewarAccess", "createEwarAccess"],
  logi: ["logiAccess", "createLogiAccess"],
  mining: ["miningAccess", "createMiningAccess"],
  prop: ["propAccess", "createPropAccess"],
  reload: ["reloadAccess", "createReloadAccess"],
  rig: ["rigAccess", "createRigAccess"],
  salvage: ["salvageAccess", "createSalvageAccess"],
});

const CONSUMERS = Object.freeze([
  { file: "lib/core/activeTask.js", expr: "access", dep: "access", factory: "active",
    binding: "const access = deps.access;" },
  { file: "lib/core/activeTask.js", expr: "logi", dep: "logi", factory: "logi", binding: "const logi = deps.logi" },
  { file: "lib/core/activeTask.js", expr: "prop", dep: "prop", factory: "prop", binding: "const prop = deps.prop" },
  { file: "lib/core/ammoReceipts.js", expr: "access", dep: "access", factory: "combat",
    binding: "const access = deps.access;" },
  { file: "lib/core/burstTask.js", expr: "access", dep: "access", factory: "burst",
    binding: "const access = deps.access;" },
  { file: "lib/core/burstTask.js", expr: "active", dep: "activeAccess", factory: "active",
    binding: "const active = activeAccessOf();" },
  { file: "lib/core/combatTask.js", expr: "access", dep: "access", factory: "combat",
    binding: "const access = deps.access;" },
  { file: "lib/core/combatTask.js", expr: "reload", dep: "reload", factory: "reload",
    binding: "const reload = deps.reload" },
  { file: "lib/core/droneTask.js", expr: "access", dep: "access", factory: "drone",
    binding: "const access = deps.access;" },
  { file: "lib/core/droneTask.js", expr: "combat", dep: "combat", factory: "combat",
    binding: "const combat = deps.combat" },
  { file: "lib/core/ewarTask.js", expr: "access", dep: "access", factory: "ewar",
    binding: "const access = deps.access;" },
  { file: "lib/core/ewarTask.js", expr: "combat", dep: "combat", factory: "combat",
    binding: "const combat = deps.combat;" },
  { file: "lib/core/miningTask.js", expr: "access", dep: "access", factory: "mining",
    binding: "const access = deps.access;" },
  { file: "lib/core/salvageTask.js", expr: "access", dep: "access", factory: "salvage",
    binding: "const access = deps.access;" },
  { file: "lib/core/wingDps.js", expr: "access", factory: "dps", binding: "const access = input.access;" },
  { file: "lib/core/wingService.js", expr: "cargo", dep: "cargo", factory: "cargo", binding: "const cargo = deps.cargo" },
  { file: "lib/core/wingService.js", expr: "dpsAccess", dep: "dpsAccess", factory: "dps",
    binding: "const dpsAccess = deps.dpsAccess" },
  { file: "lib/core/wingService.js", expr: "wingRigs", dep: "wingRigs", factory: "rig",
    binding: "const wingRigs = deps.wingRigs" },
  { file: "lib/adapter/boardHook.js", expr: "stowCargo", dep: "stowCargo", factory: "cargo",
    binding: "const stowCargo = deps.stowCargo;" },
  { file: "lib/adapter/boardHook.js", expr: "src.stowCargo", factory: "cargo",
    binding: "typeof src.stowCargo.unloadForStow" },
  { file: "loader.js", expr: "ctx.combatAccess", factory: "combat", binding: "ctx.combatAccess = created.access;" },
  { file: "loader.js", expr: "ctx.reloadAccess", factory: "reload", binding: "ctx.reloadAccess = created.access;" },
  { file: "loader.js", expr: "ctx.cargoAccess", factory: "cargo", binding: "ctx.cargoAccess = cargo.access" },
  { file: "loader.js", expr: "ewarMade.access", factory: "ewar", binding: "const ewarMade = createEwar(" },
  { file: "loader.js", expr: "burst.access", factory: "burst", binding: "burst = createBurst(ctx);" },
  { file: "loader.js", expr: "access", factory: "active", scope: "createActiveModules",
    binding: "const access = created.access;" },
]);

const ABSENT_OK = Object.freeze([]);

function blankCode(source, keepStrings = false) {
  const out = source.split("");
  const stack = [];
  let i = 0;
  const blank = (from, to) => {
    for (let k = from; k < to; k += 1) if (out[k] !== "\n") out[k] = " ";
  };
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    const inTemplate = stack.length > 0 && stack[stack.length - 1] === "`";
    if (inTemplate) {
      const start = i;
      while (i < source.length && source[i] !== "`" && !(source[i] === "$" && source[i + 1] === "{")) {
        i += source[i] === "\\" ? 2 : 1;
      }
      blank(start, Math.min(i, source.length));
      if (source[i] === "`") {
        out[i] = " ";
        stack.pop();
        i += 1;
      } else if (i < source.length) {
        stack.push("{");
        i += 2;
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      const stop = end < 0 ? source.length : end;
      blank(i, stop);
      i = stop;
    } else if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end < 0 ? source.length : end + 2;
      blank(i, stop);
      i = stop;
    } else if (ch === "\"" || ch === "'") {
      const start = i;
      i += 1;
      while (i < source.length && source[i] !== ch && source[i] !== "\n") i += source[i] === "\\" ? 2 : 1;
      i += 1;
      if (!keepStrings) blank(start, Math.min(i, source.length));
    } else if (ch === "`") {
      out[i] = " ";
      stack.push("`");
      i += 1;
    } else if (ch === "{" && stack.length > 0) {
      stack.push("{");
      i += 1;
    } else if (ch === "}" && stack.length > 0) {
      stack.pop();
      i += 1;
    } else {
      i += 1;
    }
  }
  return out.join("");
}

function prepare(source) {
  return { code: blankCode(source), raw: blankCode(source, true) };
}

function escapeRe(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function scoped(prep, name) {
  if (!name) return prep;
  const start = prep.code.indexOf(`function ${name}(`);
  if (start < 0) return null;
  const found = prep.code.indexOf("\nfunction ", start + 1);
  const end = found < 0 ? prep.code.length : found;
  return { code: prep.code.slice(start, end), raw: prep.raw.slice(start, end) };
}

function memberUses(prep, expr) {
  const base = escapeRe(expr);
  const dot = `(?:\\?\\.|\\.)(${NAME})`;
  const bracket = `(?:\\?\\.)?\\[\\s*(["'])(${NAME})\\1\\s*\\]`;
  const used = new Set();
  const guarded = new Set();
  for (const m of prep.code.matchAll(new RegExp(`(?<![\\w$.])${base}${dot}`, "g"))) used.add(m[1]);
  for (const m of prep.raw.matchAll(new RegExp(`(?<![\\w$.])${base}${bracket}`, "g"))) used.add(m[2]);
  for (const m of prep.code.matchAll(new RegExp(`typeof\\s+${base}${dot}`, "g"))) guarded.add(m[1]);
  for (const m of prep.raw.matchAll(new RegExp(`typeof\\s+${base}${bracket}`, "g"))) guarded.add(m[2]);
  return { required: [...used].filter((name) => !guarded.has(name)).sort(), optional: [...guarded].sort() };
}

function realMethods(factory) {
  const [file, fn] = FACTORIES[factory];
  const made = require(path.join(MOD_ROOT, "lib", "adapter", file))[fn]({ deps: {}, scene: {}, config: {} });
  return new Set(Object.keys(made).filter((key) => typeof made[key] === "function"));
}

function missingFor(prep, consumer, methods, absentOk = ABSENT_OK) {
  const uses = memberUses(prep, consumer.expr);
  const allowed = new Set(absentOk);
  const required = uses.required.filter((name) => !methods.has(name));
  const optional = uses.optional.filter((name) => !methods.has(name)
    && !allowed.has(`${consumer.file} ${consumer.expr}.${name}`));
  return [...required, ...optional].sort();
}

function readPrep(file) {
  return prepare(fs.readFileSync(path.join(MOD_ROOT, file), "utf8"));
}

function jsFilesUnder(rel) {
  const out = [];
  for (const entry of fs.readdirSync(path.join(MOD_ROOT, rel), { withFileTypes: true })) {
    const child = `${rel}/${entry.name}`;
    if (entry.isDirectory()) out.push(...jsFilesUnder(child));
    else if (entry.name.endsWith(".js")) out.push(child);
  }
  return out.sort();
}

function accessKeysOf(loaderCode) {
  const keys = new Set();
  const holder = /[\w$.]*(?:\.access|Access)\b(?![.(\w$])/;
  for (const m of loaderCode.matchAll(new RegExp(`(?<![\\w$.])(${NAME})\\s*:\\s*([^,}\\n]*)`, "g"))) {
    if (holder.test(m[2])) keys.add(m[1]);
  }
  return keys;
}

function depHolders(code, keys) {
  const found = new Set();
  for (const m of code.matchAll(new RegExp(`(?<![\\w$.])deps(?:\\?\\.|\\.)(${NAME})`, "g"))) {
    if (keys.has(m[1]) || /[Aa]ccess$/.test(m[1])) found.add(m[1]);
  }
  return found;
}

function loaderHolders(loaderCode) {
  const found = new Set();
  const useRe = new RegExp(`(?<![\\w$.])((?:${NAME}\\.)*(?:${NAME}\\.access|${NAME}Access))(?:\\?\\.|\\.)${NAME}`, "g");
  for (const m of loaderCode.matchAll(useRe)) found.add(m[1]);
  const aliasRe = new RegExp(`(?:const|let)\\s+(${NAME})\\s*=\\s*${NAME}(?:\\.${NAME})*\\.access\\s*;`, "g");
  for (const m of loaderCode.matchAll(aliasRe)) {
    const before = loaderCode.slice(0, m.index);
    const fn = [...before.matchAll(new RegExp(`\\nfunction (${NAME})\\(`, "g"))].pop();
    found.add(`${m[1]}@${fn ? fn[1] : ""}`);
  }
  return found;
}

function tableHolders(file) {
  return new Set(CONSUMERS.filter((c) => c.file === file).map((c) => (c.scope ? `${c.expr}@${c.scope}` : c.expr)));
}

function unlistedDepHolders(consumers, keys) {
  const listed = new Set(consumers.filter((c) => c.dep).map((c) => `${c.file} ${c.dep}`));
  const unlisted = [];
  for (const file of SCANNED_DIRS.flatMap(jsFilesUnder)) {
    for (const name of depHolders(readPrep(file).code, keys)) {
      if (!listed.has(`${file} ${name}`)) unlisted.push(`${file} deps.${name}`);
    }
  }
  return unlisted;
}

module.exports = ({ test }) => {
  test("CT1 every access method used in loader.js, lib/core and lib/adapter, typeof-guarded or not, is a function "
    + "on the object the real create*Access factory returns unless it is listed as allowed to be absent", () => {
    const missing = [];
    for (const consumer of CONSUMERS) {
      const prep = scoped(readPrep(consumer.file), consumer.scope);
      assert.ok(prep, `${consumer.file}: scope ${consumer.scope} not found`);
      const methods = realMethods(consumer.factory);
      for (const name of missingFor(prep, consumer, methods)) {
        missing.push(`${consumer.file} ${consumer.expr}.${name} -> ${FACTORIES[consumer.factory][1]}`);
      }
    }
    assert.deepStrictEqual(missing, []);
  });

  test("CT2 each consumer still binds its access the way the contract table expects and uses at least one "
    + "method on it", () => {
    for (const consumer of CONSUMERS) {
      const raw = fs.readFileSync(path.join(MOD_ROOT, consumer.file), "utf8");
      const start = consumer.scope ? raw.indexOf(`function ${consumer.scope}(`) : 0;
      assert.ok(start >= 0 && raw.indexOf(consumer.binding, start) >= 0,
        `${consumer.file}: binding "${consumer.binding}" gone`);
      const uses = memberUses(scoped(readPrep(consumer.file), consumer.scope), consumer.expr);
      assert.ok(uses.required.length + uses.optional.length > 0, `${consumer.file}: no ${consumer.expr}.* use`);
    }
  });

  test("CT3 every (file, deps key) that receives an access object in lib/core or lib/adapter is in the contract "
    + "table; access keys come from the loader's wiring plus any *Access name", () => {
    const keys = accessKeysOf(readPrep("loader.js").code);
    for (const expected of ["access", "combat", "reload", "logi", "prop", "cargo", "activeAccess", "wingRigs",
      "stowCargo"]) {
      assert.ok(keys.has(expected), `loader wiring key ${expected} not derived`);
    }
    assert.deepStrictEqual(unlistedDepHolders(CONSUMERS, keys), []);
  });

  test("CT4 dropping an unguarded method (combat targetAllowed) or a typeof-gated one (mining deposit) from the "
    + "real factory is reported at its consumer", () => {
    const cases = [
      { factory: "combat", method: "targetAllowed", file: "lib/core/ewarTask.js", expr: "combat" },
      { factory: "mining", method: "deposit", file: "lib/core/miningTask.js", expr: "access" },
    ];
    for (const c of cases) {
      const methods = realMethods(c.factory);
      assert.ok(methods.has(c.method), `${c.factory} lacks ${c.method}`);
      methods.delete(c.method);
      const consumer = CONSUMERS.find((k) => k.file === c.file && k.expr === c.expr);
      assert.deepStrictEqual(missingFor(readPrep(consumer.file), consumer, methods), [c.method]);
    }
  });

  test("CT5 a typeof-guarded method absent from the factory is reported unless it is on the allowed-absent list; "
    + "the list never excuses an unguarded call", () => {
    const methods = new Set(["stats"]);
    const consumer = { file: "x.js", expr: "access" };
    const guarded = prepare([
      "function run(access) {",
      "  if (typeof access.extra === \"function\") access.extra(1);",
      "  return access.stats();",
      "}",
    ].join("\n"));
    const bare = prepare("function run(access) { access.extra(1); return access.stats(); }");
    const allowed = ["x.js access.extra"];
    assert.deepStrictEqual(ABSENT_OK, []);
    assert.deepStrictEqual(missingFor(guarded, consumer, methods, []), ["extra"]);
    assert.deepStrictEqual(missingFor(guarded, consumer, methods, allowed), []);
    assert.deepStrictEqual(missingFor(bare, consumer, methods, allowed), ["extra"]);
  });

  test("CT6 optional chaining and quoted bracket access count as uses; string literals, template text and "
    + "comments do not", () => {
    const prep = prepare([
      "bump(\"access.fake.counter\");",
      "bump('access.other');",
      "// access.commented()",
      "/* access.blockCommented() */",
      "const label = `access.inTemplate ${access.realCall()}`;",
      "c.access.notOurs();",
      "access?.chained();",
      "access[\"quoted\"]();",
      "access?.['chainQuoted']();",
      "if (typeof access?.gated === \"function\") access.gated();",
    ].join("\n"));
    assert.deepStrictEqual(memberUses(prep, "access"),
      { required: ["chainQuoted", "chained", "quoted", "realCall"], optional: ["gated"] });
  });

  test("CT7 every access holder the loader calls a method on, and every local alias of a made.access, is in the "
    + "contract table", () => {
    const listed = tableHolders("loader.js");
    const unlisted = [...loaderHolders(readPrep("loader.js").code)].filter((h) => !listed.has(h)).sort();
    assert.deepStrictEqual(unlisted, []);
  });

  test("CT8 the holder scans flag a new deps key and a new loader holder that the table does not list", () => {
    const keys = accessKeysOf(blankCode("createX({ ewar: made.access, fooAccess: () => late.fooAccess });"));
    assert.deepStrictEqual([...keys].sort(), ["ewar", "fooAccess"]);
    const deps = depHolders(blankCode("const e = deps.ewar; const f = deps?.barAccess; const c = deps.config;"), keys);
    assert.deepStrictEqual([...deps].sort(), ["barAccess", "ewar"]);
    const loader = loaderHolders(blankCode([
      "function wire(ctx) {",
      "  const x = burst.access ? burst.access.collect : null;",
      "  ctx.fooAccess?.stats();",
      "}",
      "function make(made) {",
      "  const access = made.access;",
      "}",
    ].join("\n")));
    assert.deepStrictEqual([...loader].sort(), ["access@make", "burst.access", "ctx.fooAccess"]);
  });
};

module.exports.contract = { CONSUMERS, blankCode, prepare, memberUses, scoped, readPrep, accessKeysOf,
  unlistedDepHolders, loaderHolders };
