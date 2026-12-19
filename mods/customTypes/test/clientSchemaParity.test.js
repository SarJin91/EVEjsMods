"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const pack = require("../lib/pack");
const clientData = require("../lib/clientData");
const settingsOverride = require("../lib/settingsOverride");

const TOOL_FILE = path.join(__dirname, "..", "client", "apply_client_data.py");

const SET_PAIRS = ["PACK_KEYS", "TYPE_KEYS", "OVERRIDE_KEYS", "TRANSLATION_KEYS", "DOGMA_KEYS", "BLUEPRINT_KEYS", "ICON_KEYS"];
const SCALAR_PAIRS = ["CODE_PREFIX", "CODE_LENGTH", "OVERRIDE_FILE_NAME", "OVERRIDE_SCHEMA_VERSION"];
const RANGE_PAIRS = { TYPE_RANGE: ["TYPE_ID_MIN", "TYPE_ID_MAX"], ICON_RANGE_CUSTOM: ["ICON_ID_MIN", "ICON_ID_MAX"] };
const JS_ONLY = ["SHOP_KEYS", "ACTIVITY_KEYS"];
const PY_ONLY = ["MESSAGE_RANGE"];

const CONSTANT_LINE = /^([A-Z][A-Z0-9_]*) = (.*)$/u;
const STRING_LITERAL = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/gu;
const INTEGER = /^-?\d[\d_]*$/u;

function unescapePython(text) {
  return text.replace(/\\(.)/gu, (match, char) => {
    if (char === "n") return "\n";
    if (char === "t") return "\t";
    return char;
  });
}

function stringLiterals(text) {
  return [...text.matchAll(STRING_LITERAL)].map((match) => unescapePython(match[1] !== undefined ? match[1] : match[2]));
}

function parseInteger(text) {
  return INTEGER.test(text) ? Number(text.replace(/_/gu, "")) : null;
}

function parseDict(body) {
  const entries = {};
  for (const item of body.split(",").map((part) => part.trim()).filter(Boolean)) {
    const match = /^"((?:[^"\\]|\\.)*)"\s*:\s*(\S+)$/u.exec(item);
    const value = match ? parseInteger(match[2]) : null;
    if (value === null) return null;
    entries[unescapePython(match[1])] = value;
  }
  return entries;
}

function parseValue(value, lines, index) {
  if (value.startsWith("frozenset({")) {
    let text = value;
    let next = index;
    while (!text.includes("})") && next + 1 < lines.length) {
      next += 1;
      text += lines[next];
    }
    if (!text.includes("})")) return null;
    return { kind: "set", values: stringLiterals(text.slice(0, text.indexOf("})"))) };
  }
  const range = /^range\(\s*(-?[\d_]+)\s*,\s*(-?[\d_]+)\s*\)$/u.exec(value);
  if (range) return { kind: "range", start: parseInteger(range[1]), stop: parseInteger(range[2]) };
  const dict = /^\{(.*)\}$/u.exec(value);
  if (dict) {
    const entries = parseDict(dict[1]);
    return entries ? { kind: "dict", entries } : null;
  }
  const string = /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')$/u.exec(value);
  if (string) return { kind: "scalar", value: unescapePython(string[1] !== undefined ? string[1] : string[2]) };
  const integer = parseInteger(value);
  return integer === null ? null : { kind: "scalar", value: integer };
}

/** Module-level constants of a Python source text: frozenset of strings, range(a, b), dict of str -> int, str or int scalars.
 * @returns {Map<string, { kind: 'set', values: string[] } | { kind: 'range', start: number, stop: number } | { kind: 'dict', entries: Record<string, number> } | { kind: 'scalar', value: string|number }>} */
function readPythonConstants(text) {
  const lines = text.split(/\r?\n/u);
  const constants = new Map();
  lines.forEach((line, index) => {
    const match = CONSTANT_LINE.exec(line);
    if (!match) return;
    const parsed = parseValue(match[2].trim(), lines, index);
    if (parsed) constants.set(match[1], parsed);
  });
  return constants;
}

function sortedUnique(values) {
  return [...new Set(values)].sort();
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Differences between the JS schema and the Python constants; empty array = parity.
 * @returns {string[]} one English line per difference */
function schemaDifferences(js, py) {
  const differences = [];
  const expect = (name, kind) => {
    const entry = py.get(name);
    if (!entry) differences.push(`${name}: missing in Python`);
    else if (entry.kind !== kind) differences.push(`${name}: Python form ${entry.kind}, expected ${kind}`);
    else return entry;
    return null;
  };
  for (const name of SET_PAIRS) {
    const entry = expect(name, "set");
    if (!entry) continue;
    const jsValues = sortedUnique(js[name]);
    const pyValues = sortedUnique(entry.values);
    const onlyJs = jsValues.filter((value) => !pyValues.includes(value));
    const onlyPy = pyValues.filter((value) => !jsValues.includes(value));
    if (onlyJs.length || onlyPy.length) {
      differences.push(`${name}: only in JS [${onlyJs.join(", ")}], only in Python [${onlyPy.join(", ")}]`);
    }
  }
  for (const [name, [minName, maxName]] of Object.entries(RANGE_PAIRS)) {
    const range = expect(name, "range");
    if (range && (range.start !== js[minName] || range.stop - 1 !== js[maxName])) {
      differences.push(`${name}: Python ${range.start}-${range.stop - 1}, JS ${js[minName]}-${js[maxName]}`);
    }
  }
  const limits = expect("TRANSLATION_LIMITS", "dict");
  const jsLimits = { name: js.MAX_TRANSLATED_NAME_LENGTH, description: js.MAX_TRANSLATED_DESCRIPTION_LENGTH };
  if (limits && !sameJson(Object.entries(limits.entries).sort(), Object.entries(jsLimits).sort())) {
    differences.push(`TRANSLATION_LIMITS: Python ${JSON.stringify(limits.entries)}, JS ${JSON.stringify(jsLimits)}`);
  }
  for (const name of SCALAR_PAIRS) {
    const entry = expect(name, "scalar");
    if (entry && entry.value !== js[name]) {
      differences.push(`${name}: Python ${JSON.stringify(entry.value)}, JS ${JSON.stringify(js[name])}`);
    }
  }
  const header = expect("FINGERPRINT_HEADER", "scalar");
  if (header) {
    const pyHeader = String(header.value).replace("{format}", String(js.CLIENT_DATA_FORMAT));
    const jsHeader = `${js.FINGERPRINT_HEADER}${js.CLIENT_DATA_FORMAT}\n`;
    if (pyHeader !== jsHeader) {
      differences.push(`FINGERPRINT_HEADER: Python ${JSON.stringify(pyHeader)}, JS ${JSON.stringify(jsHeader)}`);
    }
  }
  return differences;
}

function jsSchema() {
  const schema = {
    TYPE_ID_MIN: pack.TYPE_ID_MIN,
    TYPE_ID_MAX: pack.TYPE_ID_MAX,
    ICON_ID_MIN: pack.ICON_ID_MIN,
    ICON_ID_MAX: pack.ICON_ID_MAX,
    MAX_TRANSLATED_NAME_LENGTH: pack.MAX_TRANSLATED_NAME_LENGTH,
    MAX_TRANSLATED_DESCRIPTION_LENGTH: pack.MAX_TRANSLATED_DESCRIPTION_LENGTH,
    CODE_PREFIX: clientData.CODE_PREFIX,
    CODE_LENGTH: clientData.CODE_LENGTH,
    CLIENT_DATA_FORMAT: clientData.CLIENT_DATA_FORMAT,
    FINGERPRINT_HEADER: clientData.FINGERPRINT_HEADER,
    OVERRIDE_FILE_NAME: settingsOverride.OVERRIDE_FILE_NAME,
    OVERRIDE_SCHEMA_VERSION: settingsOverride.OVERRIDE_SCHEMA_VERSION,
  };
  for (const name of [...SET_PAIRS, ...JS_ONLY]) schema[name] = pack[name];
  for (const [name, value] of Object.entries(schema)) assert.notStrictEqual(value, undefined, `${name} exported by the JS side`);
  return schema;
}

module.exports = function registerClientSchemaParityTests(test) {
  test("SP1 client schema parity: key sets, type range, translation limits and client data constants match apply_client_data.py", () => {
    const py = readPythonConstants(fs.readFileSync(TOOL_FILE, "utf8"));
    assert.deepStrictEqual(schemaDifferences(jsSchema(), py), []);
    const paired = [...SET_PAIRS, ...Object.keys(RANGE_PAIRS)];
    const unpaired = [...py].filter(([name, entry]) => (name.endsWith("_KEYS") && entry.kind === "set") || entry.kind === "range")
      .map(([name]) => name).filter((name) => !paired.includes(name) && !PY_ONLY.includes(name));
    assert.deepStrictEqual(unpaired, []);
    const unpairedJs = Object.keys(pack).filter((name) => name.endsWith("_KEYS"))
      .filter((name) => !SET_PAIRS.includes(name) && !JS_ONLY.includes(name));
    assert.deepStrictEqual(unpairedJs, []);
    for (const name of JS_ONLY) assert.ok(!py.has(name), `${name} is listed as JS only but exists in Python`);
    for (const name of PY_ONLY) assert.ok(py.has(name), `${name} is listed as Python only but is missing in Python`);
  });

  test("SP3 client schema parity reports a changed icon id range", () => {
    const text = fs.readFileSync(TOOL_FILE, "utf8");
    const changed = text.replace("ICON_RANGE_CUSTOM = range(950_000, 960_000)", "ICON_RANGE_CUSTOM = range(950_000, 960_001)");
    assert.notStrictEqual(changed, text);
    const differences = schemaDifferences(jsSchema(), readPythonConstants(changed));
    assert.deepStrictEqual(differences, ["ICON_RANGE_CUSTOM: Python 950000-960000, JS 950000-959999"]);
  });

  test("SP2 client schema parity reports a key missing on one side and a changed limit", () => {
    const text = fs.readFileSync(TOOL_FILE, "utf8");
    const changed = text.replace("\"radius\", ", "").replace("\"description\": 3000", "\"description\": 2999");
    assert.notStrictEqual(changed, text);
    const differences = schemaDifferences(jsSchema(), readPythonConstants(changed));
    assert.strictEqual(differences.length, 2, differences.join("\n"));
    assert.ok(differences[0].startsWith("OVERRIDE_KEYS:") && differences[0].includes("radius"), differences[0]);
    assert.ok(differences[1].startsWith("TRANSLATION_LIMITS:") && differences[1].includes("2999"), differences[1]);
  });
};
