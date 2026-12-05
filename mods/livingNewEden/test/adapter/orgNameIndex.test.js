"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { createAdapter } = require("../../lib/adapter");
const { createOrgNameIndex } = require("../../lib/adapter/orgNameIndex");
const { GAME_MODULES } = require("../../lib/adapter/gameModules");
const { MODULE_NAMES } = require("../../config");

const SERVER_SRC = path.resolve(__dirname, "..", "..", "..", "..", "server", "src");
const SRC = path.join(path.sep, "x", "server", "src");
const CONSUMER = "population.orgNames";

function readSource(rel) {
  return fs.readFileSync(path.join(SERVER_SRC, rel), "utf8").replace(/\r\n/g, "\n");
}

function body(src, head) {
  const at = src.indexOf(head);
  assert.ok(at >= 0, head);
  const end = src.indexOf("\nfunction ", at + head.length);
  return src.slice(at, end > at ? end : undefined);
}

function fakeVendor() {
  const reads = { corps: 0, alliances: 0, characters: 0 };
  const corporationState = {
    ensureCorporationsInitialized() {
      reads.corps += 1;
      return { _meta: {}, records: {
        1000035: { corporationID: 1000035, corporationName: "Caldari Navy", tickerName: "CN" },
        98000001: { corporationID: 98000001, corporationName: "Foo Corp", tickerName: "FOO" },
        98000002: null } };
    },
    ensureAlliancesInitialized() {
      reads.alliances += 1;
      return { _meta: {}, records: {
        99000001: { allianceID: 99000001, allianceName: "Bar Alliance", shortName: "BAR" } } };
    },
  };
  const characterNameRuntime = {
    getExistingCharacterNameKeys() {
      reads.characters += 1;
      return new Set(["john smith"]);
    },
  };
  return { reads, corporationState, characterNameRuntime };
}

function adapterWith(v) {
  const byAbs = {
    [path.join(SRC, "services/corporation/corporationState.js")]: v.corporationState,
    [path.join(SRC, "services/character/characterNameRuntime.js")]: v.characterNameRuntime,
  };
  const adapter = createAdapter({ moduleApi: { _cache: {} }, existsSync: () => true,
    requireFn: (abs) => byAbs[abs] || {} });
  adapter.setServerSrc(SRC);
  adapter.markBooted();
  return adapter;
}

module.exports = ({ test }) => {
  test("ON1 org name index: org names, tickers / short names and character names are taken, others free; "
    + "one table read per TTL; noteTaken visible at once; bad input and a missing seam refuse", () => {
    const v = fakeVendor();
    const adapter = adapterWith(v);
    const taken = (spec) => adapter.orgNameTaken(spec);
    const first = taken({ kind: "corporation", name: " foo corp ", ticker: "QQQ" });
    assert.deepStrictEqual([first.ok, first.taken, first.by], [true, true, "org"]);
    assert.ok(Number.isFinite(first.indexMs), "the building call reports its cost");
    assert.deepStrictEqual(taken({ kind: "corporation", name: "Baz Corp", ticker: "foo" }),
      { ok: true, taken: true, by: "ticker" });
    assert.deepStrictEqual(taken({ kind: "alliance", name: "bar alliance", ticker: "ZZZ" }),
      { ok: true, taken: true, by: "org" });
    assert.deepStrictEqual(taken({ kind: "corporation", name: "Baz Corp", ticker: "BAR" }),
      { ok: true, taken: true, by: "ticker" });
    assert.deepStrictEqual(taken({ kind: "alliance", name: "Caldari Navy" }), { ok: true, taken: true, by: "org" });
    assert.deepStrictEqual(taken({ kind: "corporation", name: "John  Smith", ticker: "JS" }),
      { ok: true, taken: true, by: "character" });
    assert.deepStrictEqual(taken({ kind: "corporation", name: "Baz Corp", ticker: "BAZ" }), { ok: true, taken: false });
    assert.deepStrictEqual(v.reads, { corps: 1, alliances: 1, characters: 1 });
    const st = adapter.orgNameIndexStatus();
    assert.deepStrictEqual([st.orgs, st.tickers, st.characters], [3, 3, 1]);
    assert.strictEqual(taken({ kind: "guild", name: "X" }).reason, "INVALID_INPUT");
    assert.strictEqual(taken({ kind: "corporation", name: " " }).reason, "INVALID_INPUT");

    let t = 1000;
    const idx = createOrgNameIndex({ requireGame: () => ({ ok: true, exports: v.corporationState }), now: () => t,
      ttlMs: 500 });
    assert.deepStrictEqual(idx.taken({ kind: "corporation", name: "Baz Corp", ticker: "BAZ" }).charactersUnchecked,
      true, "a free name without the character names says so");
    assert.deepStrictEqual(idx.noteTaken({ name: "Baz Corp", ticker: "BAZ" }), { ok: true, noted: true });
    assert.deepStrictEqual(idx.taken({ kind: "corporation", name: "baz corp" }), { ok: true, taken: true, by: "org" });
    assert.deepStrictEqual(idx.taken({ kind: "alliance", name: "Qux", ticker: "baz" }),
      { ok: true, taken: true, by: "ticker" });
    assert.strictEqual(v.reads.corps, 2);
    t += 500;
    assert.strictEqual(idx.taken({ kind: "corporation", name: "Baz Corp" }).taken, false, "rebuilt after the TTL");
    assert.strictEqual(v.reads.corps, 3);

    const blind = createOrgNameIndex({ requireGame: () => ({ ok: false, reason: "server_src_unknown" }) });
    assert.strictEqual(blind.taken({ kind: "corporation", name: "Foo Corp" }).reason, "SEAM_UNAVAILABLE");
    const broken = createOrgNameIndex({ requireGame: () => ({ ok: true, exports: {
      ensureCorporationsInitialized() { throw new Error("boom"); }, ensureAlliancesInitialized: () => ({}) } }) });
    assert.strictEqual(broken.taken({ kind: "corporation", name: "Foo Corp" }).reason, "INDEX_FAILED");
    const drifted = createOrgNameIndex({ requireGame: () => ({ ok: true, exports: v.corporationState }),
      disabledReason: () => "symbol missing" });
    assert.strictEqual(drifted.taken({ kind: "corporation", name: "Foo Corp" }).reason, "SEAM_UNAVAILABLE");
  });

  test("ON4 vendor facts of the name index: initializer exports, name key, alliance short name match, "
    + "corporation create refuses a taken name; GAME_MODULES consumer outside the module names", () => {
    const cs = readSource("services/corporation/corporationState.js");
    const exp = cs.slice(cs.search(/^module\.exports = \{/m));
    for (const name of ["ensureCorporationsInitialized", "ensureAlliancesInitialized"]) {
      assert.match(exp, new RegExp(`^ {2}${name},$`, "m"), name);
    }
    assert.ok(body(cs, "\nfunction normalizeNameKey(value) {")
      .includes("return String(value || \"\").trim().toLowerCase();"));
    const create = body(cs, "\nfunction createCustomCorporation(");
    assert.ok(create.includes("CORPORATION_NAME_TAKEN") && create.includes("findAllianceByExactName(normalizedName)"));
    const rt = readSource("services/corporation/corporationRuntimeState.js");
    assert.ok(rt.includes("findAllianceByShortName(tickerName)"), "a corporation ticker is refused on an alliance "
      + "short name");
    assert.ok(rt.includes("tickerName: tickerName ||"), "the runtime create keeps the requested ticker");
    for (const field of ["corporationName", "tickerName", "allianceName", "shortName"]) {
      assert.ok(cs.includes(`record.${field}`), field);
    }

    assert.ok(!MODULE_NAMES.includes(CONSUMER), "the consumer is not a module name");
    for (const name of ["ensureCorporationsInitialized", "ensureAlliancesInitialized"]) {
      const syms = GAME_MODULES.filter((e) => e.path === "services/corporation/corporationState")
        .flatMap((e) => e.symbols).filter((s) => s.name === name && s.consumers.includes(CONSUMER));
      assert.strictEqual(syms.length, 1, name);
      assert.ok(syms[0].kind === "export" && syms[0].wrap !== true && syms[0].firstLoad !== true, name);
    }
  });
};
