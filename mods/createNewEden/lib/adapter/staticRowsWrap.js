"use strict";

const REQUEST = /[\\/]referenceData(\.js)?$/;
const FILE = /[\\/]services[\\/]_shared[\\/]referenceData\.js$/;
const READERS = Object.freeze(["readStaticTable", "readStaticRows"]);

function isObject(value) {
  return value !== null && typeof value === "object";
}

/** Some tables keep rows under their ID. EveJS then makes a new list with the ID in `_key`. */
function hasKeyedRows(table, rows) {
  if (!isObject(table) || Array.isArray(table) || !Array.isArray(rows) || rows.length === 0) return false;
  const keys = Object.keys(table);
  return keys.length === rows.length && isObject(rows[0]) && rows[0]._key === keys[0];
}

function messageOf(err) {
  return String((err && err.message) || err);
}

/** `afterWrap(request, parent)` can refuse with a reason; the readers of EveJS are then put back. */
function installStaticRowsWrap({ hookLoad, patches, afterWrap = () => null }) {
  const state = { status: "ARMED", reason: null };
  let wrapped = null;
  let unwrap = () => {};

  function wrapExports(exportsObject) {
    if (!isObject(exportsObject) || READERS.some((name) => typeof exportsObject[name] !== "function")) {
      return "SHAPE_DRIFT";
    }
    const previous = { table: exportsObject.readStaticTable, rows: exportsObject.readStaticRows };
    const changed = new Map(Object.keys(patches).map((name) => [name, new WeakMap()]));
    const keyedRows = new WeakMap();
    const read = (name) => previous.table.call(exportsObject, name);

    function patched(name, source) {
      const memo = changed.get(name);
      if (!memo || !isObject(source)) return source;
      if (!memo.has(source)) {
        let result = source;
        try {
          result = patches[name](source, { read }) || source;
        } catch (err) {
          state.reason = `PATCH_FAILED: ${name}: ${messageOf(err)}`;
        }
        memo.set(source, result);
      }
      return memo.get(source);
    }

    function createNewEdenReadStaticTable(name) {
      return patched(name, previous.table.apply(this, arguments));
    }

    function createNewEdenReadStaticRows(name) {
      const rows = previous.rows.apply(this, arguments);
      if (!changed.has(name)) return rows;
      const source = read(name);
      if (!isObject(source)) return rows;
      const key = Object.keys(source).find((field) => source[field] === rows);
      if (key !== undefined) return patched(name, source)[key];
      const keyed = Object.keys(source).find((field) => hasKeyedRows(source[field], rows));
      return keyed === undefined ? rows : rowsFromKeys(patched(name, source)[keyed]);
    }

    function rowsFromKeys(table) {
      if (!keyedRows.has(table)) {
        keyedRows.set(table, Object.entries(table).map(([key, value]) => (isObject(value) ? { _key: key, ...value }
          : { _key: key, value })));
      }
      return keyedRows.get(table);
    }

    const next = { readStaticTable: createNewEdenReadStaticTable, readStaticRows: createNewEdenReadStaticRows };
    unwrap = () => {
      wrapped = null;
      try {
        exportsObject.readStaticTable = previous.table;
        exportsObject.readStaticRows = previous.rows;
      } catch (_err) {
      }
    };
    try {
      for (const name of READERS) exportsObject[name] = next[name];
    } catch (_err) {
    }
    if (READERS.some((name) => exportsObject[name] !== next[name])) {
      unwrap();
      return "SHAPE_DRIFT";
    }
    wrapped = next;
    return null;
  }

  function finish(request, parent) {
    let reason;
    try {
      reason = afterWrap(request, parent);
    } catch (err) {
      reason = `INTERNAL: ${messageOf(err)}`;
    }
    if (reason !== null) unwrap();
    return reason;
  }

  const hooked = hookLoad({
    name: "staticRows",
    request: REQUEST,
    file: FILE,
    run(exportsObject, request, parent) {
      const reason = wrapExports(exportsObject) || finish(request, parent);
      state.status = reason === null ? "WRAPPED" : "REFUSED";
      state.reason = reason;
    },
  });
  if (!hooked.ok) return { ok: false, reason: hooked.reason };
  return {
    ok: true,
    state: () => ({ ...state }),
    readTable: (name) => (wrapped ? wrapped.readStaticTable(name) : null),
  };
}

module.exports = { FILE, READERS, installStaticRowsWrap };
