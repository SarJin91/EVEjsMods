"use strict";

const assert = require("node:assert");

const { API_KEY, readDangerNpcApi, rolesOf } = require("../../lib/adapter/dangerNpc");
const { createAdapter } = require("../../lib/adapter");

function fakeApi(over = {}) {
  return { apiVersion: 1, status: () => ({ ok: true, enabled: true }), registerFleet: () => ({ ok: true }),
    updateFleet: () => ({ ok: true }), releaseFleet: () => ({ ok: true }), fitFor: () => ({ ok: false }),
    profileRowOf: () => ({ ok: false }), ...over };
}

module.exports = ({ test }) => {
  test("DNA1 readDangerNpcApi: missing API, another apiVersion, turned off, throwing status, valid API", () => {
    assert.deepStrictEqual(readDangerNpcApi({}), { ok: false, reason: "NOT_LOADED" });
    assert.deepStrictEqual(readDangerNpcApi({ [API_KEY]: fakeApi({ apiVersion: 2 }) }),
      { ok: false, reason: "API_MISMATCH" });
    assert.deepStrictEqual(readDangerNpcApi({ [API_KEY]: fakeApi({ registerFleet: undefined }) }),
      { ok: false, reason: "API_MISMATCH" });
    assert.deepStrictEqual(readDangerNpcApi({ [API_KEY]: fakeApi({ status: () => ({ ok: true, enabled: false }) }) }),
      { ok: false, reason: "DISABLED" });
    assert.deepStrictEqual(readDangerNpcApi({ [API_KEY]: fakeApi({ status: () => {
      throw new Error("boom");
    } }) }), { ok: false, reason: "READ_FAILED" });
    const api = fakeApi();
    assert.deepStrictEqual(readDangerNpcApi({ [API_KEY]: api }), { ok: true, api, minorVersion: 0 });
  });

  test("DNA3 the minor version of the API reaches the tools; a missing or broken one reads as 0", () => {
    const minorOf = (minorVersion) => readDangerNpcApi({ [API_KEY]: fakeApi({ minorVersion }) }).minorVersion;
    assert.deepStrictEqual([1, 3, undefined, "1", 1.5, -1].map(minorOf), [1, 3, 0, 0, 0, 0]);
    const had = Object.prototype.hasOwnProperty.call(globalThis, API_KEY);
    const saved = globalThis[API_KEY];
    try {
      globalThis[API_KEY] = fakeApi({ minorVersion: 1 });
      const read = createAdapter({ moduleApi: { _cache: {} } }).dangerNpcTools();
      assert.deepStrictEqual([read.ok, read.tools.minorVersion], [true, 1]);
    } finally {
      if (had) globalThis[API_KEY] = saved;
      else delete globalThis[API_KEY];
    }
  });

  test("DNA2 rolesOf maps the hull group of the doctrine to a role; the adapter without the mod refuses", () => {
    const groups = ["logistics", "tackle", "ewar", "cruiser", "battleship", "capital", undefined];
    assert.deepStrictEqual(rolesOf(groups.map((hullGroup) => ({ memberKey: "m", hullGroup }))),
      { ok: true, roles: ["logistics", "tackle", "neut", "dps", "dps", "dps", "dps"] });
    const had = Object.prototype.hasOwnProperty.call(globalThis, API_KEY);
    const saved = globalThis[API_KEY];
    try {
      delete globalThis[API_KEY];
      const adapter = createAdapter({ moduleApi: { _cache: {} } });
      assert.deepStrictEqual(adapter.dangerNpcTools(), { ok: false, reason: "NOT_LOADED" });
    } finally {
      if (had) globalThis[API_KEY] = saved;
    }
  });
};
