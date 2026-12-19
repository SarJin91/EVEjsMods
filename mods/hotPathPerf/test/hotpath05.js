"use strict";

const assert = require("assert");
const path = require("path");
const vm = require("vm");

function register(ctx) {
  const { test, src, capture, config, loader, createRecorder, SERVER_SRC } = ctx;
  const { createState, patchTarget, probeMessage } = loader;

  const templateConfig = Object.freeze({ ...config, templateReadOnlyView: true });

  function fakeAuthority() {
    const records = new Map([["t1", { templateID: "t1", sourceDungeonID: 5, archetypeID: 7, factionID: 500001, rooms: { a: { x: 1 } } }]]);
    const clone = (value) => JSON.parse(JSON.stringify(value));
    const views = new WeakMap();
    const freezeDeep = (value) => {
      if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.freeze(value); for (const c of Object.values(value)) freezeDeep(c); }
      return value;
    };
    const a = { tamper: false, clones: 0 };
    a.exports = {
      getTemplateByID: function getTemplateByID(id) {
        const t = records.get(String(id || "").trim());
        a.clones += 1;
        return t ? clone(t) : null;
      },
      getTemplateByIDReadOnly: function getTemplateByIDReadOnly(id) {
        const r = records.get(String(id || "").trim());
        if (!r) return null;
        if (!views.has(r)) views.set(r, freezeDeep(clone(r)));
        return a.tamper ? { ...views.get(r), archetypeID: -1 } : views.get(r);
      },
    };
    return a;
  }

  function callers(authorityExports) {
    const code = "(function (authority) {\n" +
      "  function hydrateSummary(id) { return authority.getTemplateByID(id); }\n" +
      "  function buildOther(id) { return authority.getTemplateByID(id); }\n" +
      "  return { hydrateSummary, buildOther };\n})";
    const mgr = vm.runInThisContext(code, { filename: "/app/server/src/services/dungeon/dungeonInstanceCacheMgrService.js" })(authorityExports);
    const elsewhere = vm.runInThisContext(code, { filename: "/app/server/src/services/dungeon/dungeonUniverseRuntime.js" })(authorityExports);
    return { mgr, elsewhere };
  }

  function templateSetup(cfg = {}) {
    const out = capture();
    const a = fakeAuthority();
    const st = createState({ ...templateConfig, ...cfg }, createRecorder({ slowCallMs: 1e9 }, () => {}), { log: out.log });
    let body = () => null;
    class CacheMgr { Handle_GetOreAnomalyInstances() { return body(); } }
    patchTarget("dungeonAuthority", a.exports, st);
    patchTarget("cacheMgr", CacheMgr, st);
    const inScope = (fn) => { body = fn; try { return new CacheMgr().Handle_GetOreAnomalyInstances(); } finally { body = () => null; } };
    return { out, a, st, template: st.template, inScope, ...callers(a.exports) };
  }

  const deepFrozen = (value) => !value || typeof value !== "object" || (Object.isFrozen(value) && Object.values(value).every(deepFrozen));

  test("T1 templates: hydrateSummary inside the scope = frozen view; others / outside the scope = clone; Error restored; parity", () => {
    const s = templateSetup();
    assert.ok(s.st.patched.has("dungeonAuthority.getTemplateByID#readOnly") && s.st.patched.has("dungeonAuthority#deps"));
    assert.ok(s.st.patched.has("DungeonInstanceCacheMgrService.Handle_GetOreAnomalyInstances#templateScope"));
    const clone = s.a.exports.getTemplateByID.__hotPathPerfTemplate("t1");
    const savedPrepare = Error.prepareStackTrace;
    const savedLimit = Error.stackTraceLimit;
    const sentinel = (e, cs) => `sentinel:${cs.length}`;
    Error.prepareStackTrace = sentinel;
    let view;
    let view2;
    try {
      view = s.inScope(() => s.mgr.hydrateSummary("t1"));
      view2 = s.inScope(() => s.mgr.hydrateSummary("t1"));
      assert.strictEqual(Error.prepareStackTrace, sentinel, "prepareStackTrace restored");
      assert.strictEqual(Error.stackTraceLimit, savedLimit, "stackTraceLimit restored");
    } finally {
      Error.prepareStackTrace = savedPrepare;
    }
    assert.ok(deepFrozen(view), "view deeply frozen");
    assert.strictEqual(view, view2, "memo per vendor record");
    assert.strictEqual(JSON.stringify(view), JSON.stringify(clone));
    for (const r of [s.inScope(() => s.mgr.buildOther("t1")), s.inScope(() => s.elsewhere.hydrateSummary("t1")), s.mgr.hydrateSummary("t1")]) {
      assert.ok(!Object.isFrozen(r), "clone");
      assert.strictEqual(JSON.stringify(r), JSON.stringify(clone));
    }
    assert.strictEqual(s.inScope(() => s.mgr.hydrateSummary("missing")), null);
    const snap = s.template.statsSnapshot();
    assert.deepStrictEqual([snap.served, snap.passthrough, snap.depth], [3, 2, 0]);
    assert.ok(/^stats templateReadOnly state=ready served=3 passthrough=2 checkMaxUs=[\d.]+ parityChecks=0$/.test(s.template.drainStatsLines()[0]));
    const e = templateSetup();
    const savedCapture = Error.captureStackTrace;
    let r;
    try {
      Error.captureStackTrace = () => { throw new Error("capture boom"); };
      r = e.inScope(() => e.mgr.hydrateSummary("t1"));
    } finally {
      Error.captureStackTrace = savedCapture;
    }
    assert.strictEqual(Error.prepareStackTrace, savedPrepare);
    assert.strictEqual(Error.stackTraceLimit, savedLimit);
    assert.ok(!Object.isFrozen(r));
    assert.strictEqual(e.template.status().disabledReason, "error");
    assert.deepStrictEqual(e.out.lines, ["WARN templateReadOnly disabled: error (capture boom)"]);
    const p = templateSetup({ templateReadOnlyViewParityCheck: true });
    assert.ok(Object.isFrozen(p.inScope(() => p.mgr.hydrateSummary("t1"))));
    p.a.tamper = true;
    const bad = p.inScope(() => p.mgr.hydrateSummary("t1"));
    assert.ok(!Object.isFrozen(bad) && bad.archetypeID === 7);
    assert.strictEqual(p.template.status().disabledReason, "parity");
    assert.deepStrictEqual(p.out.lines, ["WARN templateReadOnly disabled: parity (templateID=t1)"]);
    const off = createState(config, createRecorder(config, () => {}));
    const a2 = fakeAuthority();
    const fn = a2.exports.getTemplateByID;
    patchTarget("dungeonAuthority", a2.exports, off);
    assert.strictEqual(a2.exports.getTemplateByID, fn);
    assert.strictEqual(config.templateReadOnlyView, false);
    const drift = createState(templateConfig, createRecorder(config, () => {}), { log: () => {} });
    drift.gameSeen = true;
    assert.strictEqual(loader.checkTemplateDrift(drift), true);
    assert.ok(probeMessage(drift).endsWith("; templateReadOnly disabled: drift"));
  });

  test("T2 vendor facts 261115.2: readOnlyView = freezeDeep(clone), getTemplateByID clones, hydrateSummary reads the view itself = obsolete", () => {
    const norm = (rel) => src(rel).replace(/\r\n/g, "\n");
    const auth = norm("services/dungeon/dungeonAuthority.js");
    assert.ok(auth.includes('const { cloneValue: walkCloneValue } = require("../../common/clone");'));
    assert.ok(auth.includes("function clone(value) {\n  return value === undefined ? JSON.parse(JSON.stringify(value)) : walkCloneValue(value);\n}"));
    assert.ok(auth.includes("if (!readOnlyViews.has(record)) readOnlyViews.set(record, freezeDeep(clone(record)));"));
    assert.ok(/^function getTemplateByID\(templateID\) \{\n  if \(isBannedDungeonTemplateID\(templateID\)\) \{\n    return null;\n  \}\n  const template = ensureCache\(\)\.templatesByID\.get\(String\(templateID \|\| ""\)\.trim\(\)\);\n  return template \? clone\(template\) : null;\n\}/m.test(auth));
    assert.ok(auth.includes('function getTemplateByIDReadOnly(templateID) {\n  if (isBannedDungeonTemplateID(templateID)) return null;\n  return readOnlyView(ensureCache().templatesByID.get(String(templateID || "").trim()));\n}'));
    for (const name of ["getTemplateByID", "getTemplateByIDReadOnly"]) assert.ok(new RegExp(`^module\\.exports = \\{[\\s\\S]*?\\n  ${name},`, "m").test(auth), name);
    const mgr = norm("services/dungeon/dungeonInstanceCacheMgrService.js");
    assert.ok(mgr.includes('const dungeonAuthority = require(path.join(__dirname, "./dungeonAuthority"));'));
    const start = mgr.indexOf("function hydrateSummary(summary) {");
    assert.ok(start >= 0);
    const end = mgr.indexOf("\n}\n", start);
    const body = mgr.slice(start, end);
    assert.strictEqual((mgr.match(/getTemplateByID\(/g) || []).length, 0, "zero getTemplateByID (clone) in the cache mgr");
    assert.strictEqual((mgr.match(/getTemplateByIDReadOnly\(/g) || []).length, 1);
    assert.ok(body.includes("const template = dungeonAuthority.getTemplateByIDReadOnly("), "view in hydrateSummary");
    const { hydrateFixedUpstream } = require("../lib/templateReadOnly");
    assert.strictEqual(hydrateFixedUpstream(mgr), true);
    assert.strictEqual(hydrateFixedUpstream(mgr.replace("dungeonAuthority.getTemplateByIDReadOnly(", "dungeonAuthority.getTemplateByID(")), false);
    const lines = [];
    const st = createState({ ...templateConfig }, createRecorder({ slowCallMs: 1e9 }, () => {}), { log: (l) => lines.push(l) });
    const { CACHE_MGR_HANDLERS } = loader;
    const handlers = Object.fromEntries(CACHE_MGR_HANDLERS.map((m) => [m, function () { return m; }]));
    class RealMgr {}
    Object.assign(RealMgr.prototype, handlers);
    patchTarget("cacheMgr", RealMgr, st, path.join(SERVER_SRC, "services/dungeon/dungeonInstanceCacheMgrService.js"));
    for (const m of CACHE_MGR_HANDLERS) {
      assert.strictEqual(RealMgr.prototype[m].__hotPathPerfTemplate, undefined, `${m} without a template scope`);
      assert.ok(st.patched.has(`DungeonInstanceCacheMgrService.${m}#templateScope`), m);
    }
    assert.strictEqual(st.template.status().hydrate, "obsolete");
    assert.strictEqual(st.template.status().disabledReason, null);
    assert.strictEqual(lines.filter((l) => l.includes("templateReadOnly hydrate disabled: obsolete")).length, 1, lines.join("|"));
    const uses = [...body.matchAll(/\btemplate\b(\s*\.\s*\w+|\s*\[)?/g)].map((m) => m[0]);
    const fields = new Set();
    for (const use of uses) {
      if (use === "template") continue;
      assert.ok(/^template\.\w+$/.test(use.replace(/\s/g, "")), use);
      fields.add(use.replace(/\s/g, ""));
    }
    assert.deepStrictEqual([...fields].sort(), ["template.archetypeID", "template.difficulty", "template.dungeonNameID",
      "template.entryObjectTypeID", "template.factionID", "template.sourceDungeonID"]);
    assert.strictEqual((body.match(/template\s*&&\s*template\./g) || []).length, 6, "read only as `template && template.<field>`");
    assert.ok(!/\btemplate(\.\w+|\[[^\]]+\])+\s*(=(?!=)|\+=|-=|\+\+|--)|delete template|Object\.assign\(\s*template\b/.test(body), "no writes");
    assert.ok(/^\s+const hydrated = hydrateSummary\(summary\);$/m.test(mgr));
  });
}

module.exports = { register };
