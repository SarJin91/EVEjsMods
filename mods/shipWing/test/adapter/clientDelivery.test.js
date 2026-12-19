"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const zlib = require("node:zlib");
const { spawnSync } = require("node:child_process");
const { DELIVERY_KEY, MAX_SIGNED_FUNC_BYTES, MAX_OWN_PAYLOAD_BYTES, CODE_NAME, STUB_NAME, STUB_SOURCE, buildPayload,
  createClientDelivery } = require("../../lib/adapter/clientDelivery");
const { TAIL } = require("../../lib/adapter/handshakeHook");
const { formatTelemetry } = require("../../lib/core/telemetry");
const { SERVICE_NAME, NOTIFY, WIRE_VERSION: SERVICE_WIRE_VERSION } = require("../../lib/adapter/clientService");
const { WIRE_VERSION, REPORT_PROTO, MAX_VERB_CHARS, MAX_REPORT_ITEMS, MAX_REPORT_ITEM_CHARS, EVENT_PREFIX,
  PERF_ITEM_RE, parseReportItem } = require("../../lib/channels/clientWindow");

const WING_PY = path.resolve(__dirname, "..", "..", "client", "wing.py");

function marshaled(expr) {
  const buf = Buffer.alloc(5 + expr.length);
  buf[0] = 0x74;
  buf.writeInt32LE(expr.length, 1);
  buf.write(expr, 5, "ascii");
  return buf;
}

function ready() {
  const payload = buildPayload(fs.readFileSync(WING_PY, "utf8"));
  assert.strictEqual(payload.ok, true);
  const delivery = createClientDelivery({ encoded: payload.encoded });
  delivery.setReady(true);
  return { payload, delivery };
}

module.exports = ({ test }) => {
  test("delivery-warns-once-when-too-large", () => {
    const lines = { warn: [], debug: [] };
    const delivery = createClientDelivery({ encoded: "AAAA",
      log: { warn: (line) => lines.warn.push(line), debug: (line) => lines.debug.push(line) } });
    delivery.setReady(true);
    const big = marshaled(`(${"1".repeat(MAX_SIGNED_FUNC_BYTES)})`);
    assert.strictEqual(delivery.compose(big), big);
    assert.strictEqual(lines.warn.length, 1);
    assert.ok(lines.warn[0].includes("signedFunc would be")
      && lines.warn[0].includes("further skips are logged at debug level"), lines.warn[0]);
    assert.strictEqual(delivery.compose(big), big);
    assert.strictEqual(lines.warn.length, 1);
    assert.strictEqual(lines.debug.length, 1);
    assert.strictEqual(delivery.stats().counters["skipped.tooLarge"], 2);
    const debugOnly = [];
    const plain = createClientDelivery({ encoded: "AAAA", log: { debug: (line) => debugOnly.push(line) } });
    plain.setReady(true);
    assert.strictEqual(plain.compose(big), big);
    assert.ok(debugOnly.length === 1 && debugOnly[0].includes("signedFunc would be"));
    const throwing = createClientDelivery({ encoded: "AAAA", log: { warn: () => { throw new Error("x"); } } });
    throwing.setReady(true);
    assert.strictEqual(throwing.compose(big), big);
    assert.strictEqual(throwing.stats().counters["skipped.tooLarge"], 1);
  });

  test("CD1 compose: 0x74 header, length, ASCII, original expression unchanged, base64 -> inflate = wing.py; "
    + "the SAME object back when not ready, bad header, bad length, > 256 KB", () => {
    const { delivery } = ready();
    const expr = "eval(compile(\"print 'tidi'\", \"<tidi>\", \"exec\"))";
    const original = marshaled(expr);
    const out = delivery.compose(original);
    assert.notStrictEqual(out, original);
    assert.strictEqual(out[0], 0x74);
    assert.strictEqual(out.readUInt32LE(1), out.length - 5);
    const text = out.toString("latin1", 5);
    assert.ok(/^[\x00-\x7f]*$/.test(text), "ASCII only");
    assert.ok(text.endsWith(`, _sw_r)[1])(${expr})`), "original expression is the lambda argument");
    const b64 = /'_sw_b': '([A-Za-z0-9+/=]+)'/.exec(text)[1];
    assert.strictEqual(zlib.inflateSync(Buffer.from(b64, "base64")).toString("ascii"),
      fs.readFileSync(WING_PY, "utf8"));
    assert.ok(text.includes("'_sw_context': globals()"));

    const badHeader = Buffer.from(original);
    badHeader[0] = 0x73;
    const badLength = Buffer.from(original);
    badLength.writeUInt32LE(1, 1);
    const big = marshaled(`(${"1".repeat(MAX_SIGNED_FUNC_BYTES - 100)})`);
    const nonAscii = Buffer.concat([original.subarray(0, 5), Buffer.alloc(original.length - 5, 0xe9)]);
    for (const buf of [badHeader, badLength, big, nonAscii, Buffer.alloc(3)]) {
      assert.strictEqual(delivery.compose(buf), buf);
    }
    assert.strictEqual(delivery.compose("text"), "text");
    delivery.setReady(false);
    assert.strictEqual(delivery.compose(original), original);
    assert.deepStrictEqual(delivery.stats(), { ready: false, counters: { composed: 1, "skipped.badHeader": 5,
      "skipped.tooLarge": 1, "skipped.notReady": 1 } });
    assert.ok(formatTelemetry({ delivery: delivery.stats() }).endsWith(" client.delivery.composed=1 "
      + "client.delivery.skipped.badHeader=5 client.delivery.skipped.notReady=1 client.delivery.skipped.tooLarge=1"));
  });

  test("CD2 JS tail in vm.runInNewContext: calls the previous function once and returns compose(); compose "
    + "throws -> original; no delivery symbol -> original", () => {
    const run = (sandboxDelivery) => {
      const sandbox = { calls: 0, result: null };
      if (sandboxDelivery !== undefined) sandbox[DELIVERY_KEY] = sandboxDelivery;
      vm.runInNewContext(`function buildTidiSignedFunc(id) { calls += 1; return "orig:" + id; }\n${TAIL}`
        + "result = buildTidiSignedFunc(7);", sandbox);
      return sandbox;
    };
    const ok = run({ compose: (original) => `wrapped(${original})` });
    assert.deepStrictEqual([ok.calls, ok.result], [1, "wrapped(orig:7)"]);
    const thrown = run({ compose: () => { throw new Error("boom"); } });
    assert.deepStrictEqual([thrown.calls, thrown.result], [1, "orig:7"]);
    const none = run(undefined);
    assert.deepStrictEqual([none.calls, none.result], [1, "orig:7"]);
    assert.ok(/^[\x00-\x7f]*$/.test(TAIL), "tail is ASCII");
  });

  test("CD3 client/wing.py: ASCII, no tabs, service and notification names, build, wire v1 constants equal to "
    + "the server; no eval/exec of server data; own payload <= 32 KB", () => {
    const text = fs.readFileSync(WING_PY, "utf8");
    assert.ok(/^[\x00-\x7f]*$/.test(text) && !text.includes("\t"));
    for (const needle of [`'${SERVICE_NAME}'`, `'${NOTIFY.STATE}'`, `'${NOTIFY.OPEN}'`, "BUILDS = (3396210, 3724492)"]) {
      assert.ok(text.includes(needle), needle);
    }
    const constant = (name) => {
      const m = new RegExp(`^\\s+${name} = (\\d+)$`, "m").exec(text);
      assert.ok(m, `${name} in wing.py`);
      return Number(m[1]);
    };
    assert.strictEqual(constant("PROTO"), REPORT_PROTO);
    assert.strictEqual(constant("WIRE"), WIRE_VERSION);
    assert.strictEqual(SERVICE_WIRE_VERSION, WIRE_VERSION);
    assert.ok(!/\bBUILD\b/.test(text), "no single-build constant");
    assert.strictEqual(constant("MAX_VERB_CHARS"), MAX_VERB_CHARS);
    assert.strictEqual(constant("MAX_REPORT_ITEMS"), MAX_REPORT_ITEMS);
    assert.strictEqual(constant("MAX_REPORT_ITEM_CHARS"), MAX_REPORT_ITEM_CHARS);
    assert.ok(!/\beval\(|\bexec\b|\bcompile\(|\bexecfile\(|\binput\(/.test(text), "the client executes no data");
    const payload = buildPayload(text);
    assert.ok(payload.ok && payload.bytes <= MAX_OWN_PAYLOAD_BYTES, String(payload.bytes));
    assert.deepStrictEqual(buildPayload(`caf${String.fromCharCode(0xe9)}`),{ ok: false, reason: "CLIENT_SOURCE" });
    assert.deepStrictEqual(buildPayload(""), { ok: false, reason: "CLIENT_SOURCE" });
  });

  test("CD4 client/wing.py: OnShipWingOpen shows in its own tasklet, fallback eve.Message CustomNotify -> "
    + "gameui Say -> log, the result reported as ui.* (EVENT_PREFIX); handler errors reported, never dispose; "
    + "every `ui.` key passes the server report item check", () => {
    const text = fs.readFileSync(WING_PY, "utf8");
    const method = (name) => {
      const at = text.indexOf(`        def ${name}(`);
      assert.ok(at >= 0, name);
      const next = text.indexOf("\n        def ", at + 1);
      return text.slice(at, next < 0 ? undefined : next);
    };
    const open = method("OnShipWingOpen");
    assert.ok(open.includes("_sw_uthread.new(self.open_window, snapshot, self.generation, items)"), "own tasklet");
    const openWindow = method("open_window");
    assert.ok(openWindow.indexOf("self.window.open(snapshot, items)") >= 0
      && openWindow.indexOf("self.notice(snapshot, generation, items)")
        > openWindow.indexOf("self.window.open(snapshot, items)"),
      "window first, then the W1 notice");
    assert.ok(!open.includes("self.fail(") && open.includes("self.handler_error('open', error)"));
    const notice = method("notice");
    const order = ["show('CustomNotify', {'notify': text})", "GetService('gameui')", "say(text)",
      "_sw_item('ui.open', None if shown else 'NotShown')"].map((n) => notice.indexOf(n));
    assert.ok(order.every((i, k) => i >= 0 && (k === 0 || i > order[k - 1])), `fallback order ${order}`);
    const show = method("show_open");
    assert.ok(show.indexOf("self.notice(snapshot, generation, items)") >= 0
      && show.indexOf("self.report(items)") > show.indexOf("self.notice(snapshot, generation, items)"), "notice alone");
    for (const name of ["OnShipWingState", "OnSessionChanged"]) {
      const body = method(name);
      assert.ok(body.includes("self.handler_error(") && !body.includes("self.fail("), `${name}: no dispose`);
    }
    assert.ok(!method("handler_error").includes("self.dispose()"), "handler_error keeps listening");
    assert.ok(method("fail").includes("self.report(") && method("fail").includes("self.dispose()"));
    assert.ok(method("report").includes("_sw_uthread.new(send)"), "the report RPC never blocks a handler");
    const keys = [...text.matchAll(/_sw_item\('(ui\.[a-z.]*)'(?: \+ (\w+))?/g)].map((m) => m[1]);
    assert.ok(keys.length >= 6, keys.join());
    for (const key of keys) {
      assert.ok(key.startsWith(EVENT_PREFIX), key);
      assert.notStrictEqual(parseReportItem(`${key}x=0:TypeError`), null, key);
    }
  });

  test("CD5 compile guard: STUB_SOURCE has try/except and the COMPILE line, ASCII, no "
    + "tabs, no Py3-only forms; the expression compiles the stub, the payload is the data `_sw_b` (inflate = "
    + "wing.py) and never part of the stub text; buffer 0x74, length, original unchanged", () => {
    for (const needle of ["try:\n", "except Exception:\n", "print(\"SHIPWING_UI:UNAVAILABLE:COMPILE\")", "_sw_b",
      "_sw_g)", `"${CODE_NAME}"`]) {
      assert.ok(STUB_SOURCE.includes(needle), needle);
    }
    assert.ok(/^[\x00-\x7f]*$/.test(STUB_SOURCE) && !STUB_SOURCE.includes("\t") && !STUB_SOURCE.includes("'"));
    for (const banned of [/\bf["']/, /\bnonlocal\b/, /:=/, /\bprint [^(]/, /\byield from\b/, /\basync\b/]) {
      assert.ok(!banned.test(STUB_SOURCE), String(banned));
    }
    const { payload, delivery } = ready();
    const expr = "1";
    const original = marshaled(expr);
    const copy = Buffer.from(original);
    const out = delivery.compose(original);
    assert.deepStrictEqual(original, copy, "the original buffer is not changed");
    assert.deepStrictEqual([out[0], out.readUInt32LE(1)], [0x74, out.length - 5]);
    const text = out.toString("latin1", 5);
    assert.ok(/^[\x00-\x7f]*$/.test(text));
    const stubLiteral = `'${STUB_SOURCE.replace(/\n/g, "\\n")}'`;
    assert.ok(text.startsWith(`(lambda _sw_r: (eval(compile(${stubLiteral}, '${STUB_NAME}', 'exec'), `), text.slice(0, 80));
    assert.ok(text.includes(`'_sw_b': '${payload.encoded}'`), "payload as data");
    assert.ok(text.includes("'_sw_g': {'__builtins__': __builtins__, '_sw_context': globals()}"));
    assert.ok(!stubLiteral.includes(payload.encoded) && !STUB_SOURCE.includes(payload.encoded));
    assert.strictEqual(zlib.inflateSync(Buffer.from(payload.encoded, "base64")).toString("ascii"),
      fs.readFileSync(WING_PY, "utf8"));
    assert.ok(text.endsWith(`, _sw_r)[1])(${expr})`));
    assert.strictEqual(payload.bytes, out.length - 5 - expr.length, "buildPayload counts the new head");
  });

  const wingText = () => fs.readFileSync(WING_PY, "utf8");
  const table = (text, name) => {
    const at = text.indexOf(`    ${name} = (`);
    assert.ok(at >= 0, name);
    const end = text.indexOf("\n    )", at);
    assert.ok(end > at, `${name} end`);
    return [...text.slice(at, end).matchAll(/\(('[^()]*')\)/g)]
      .map((m) => [...m[1].matchAll(/'([^']*)'/g)].map((s) => s[1]));
  };
  const classBlock = (text, name) => {
    const at = text.indexOf(`    class ${name}(`);
    assert.ok(at >= 0, name);
    const rest = text.slice(at + 1);
    const m = /\n {0,4}\S/.exec(rest);
    return text.slice(at, m ? at + 1 + m.index : undefined);
  };

  test("CD6 wing.py constants and tables: WIRE = WIRE_VERSION, window / button tables have a `carbon` row and "
    + "are never only `eve`, scroll table, a label for every ALL_VERBS verb, window id and caption", () => {
    const { ALL_VERBS } = require("../../lib/core/reasons");
    const text = wingText();
    assert.strictEqual(Number(/^ {4}WIRE = (\d+)$/m.exec(text)[1]), WIRE_VERSION);
    assert.ok(text.includes("    WINDOW_ID = 'shipWingWindow2'") && text.includes("    CAPTION = 'Ship Wing'"));
    for (const name of ["_SW_WINDOW_CLASSES", "_SW_BUTTON_CLASSES"]) {
      const rows = table(text, name);
      assert.ok(rows.length >= 2, name);
      assert.ok(rows.every((r) => r.length === 3), name);
      assert.ok(rows.some((r) => r[0] === "carbon" && r[1].startsWith("carbonui.")), `${name} carbon row`);
      assert.ok(rows.some((r) => r[0] !== "eve"), `${name} not only eve`);
      assert.strictEqual(rows[rows.length - 1][0], "carbon", `${name}: carbon is the last fallback`);
    }
    assert.deepStrictEqual(table(text, "_SW_SCROLL_CLASSES"),
      [["carbon", "carbonui.control.scrollContainer", "ScrollContainer"]]);
    const labels = /_SW_VERB_LABELS = \{([^}]*)\}/.exec(text);
    assert.ok(labels, "_SW_VERB_LABELS");
    const keys = [...labels[1].matchAll(/'(\w+)': '([^']+)'/g)].map((m) => m[1]);
    for (const verb of ALL_VERBS) assert.ok(keys.includes(verb), `label for ${verb}`);
    assert.ok(/'hold': 'Follow'/.test(labels[1]), "Follow = hold");
    assert.ok(/^ {4}_SW_MAX_REPORTED = 64$/m.test(text));
  });

  test("CD7 reports: every 'ui.*' literal of wing.py passes parseReportItem with =1 and =0:Exception; the "
    + "window keys are all there; probe keys (modules, services, attributes, owners) pass and fit MAX_REPORT_ITEMS", () => {
    const text = wingText();
    const literals = [...new Set([...text.matchAll(/'(ui\.[A-Za-z0-9_.]*)'/g)].map((m) => m[1]))];
    for (const key of ["ui.win", "ui.win.class.", "ui.win.parent.", "ui.wire", "ui.render", "ui.hp", "ui.poll",
      "ui.cmd", "ui.target", "ui.close", "ui.select"]) {
      assert.ok(literals.includes(key), key);
    }
    for (const key of literals) {
      assert.ok(key.startsWith(EVENT_PREFIX), key);
      for (const tail of ["=1", "=0:Exception", "=0:header.AttributeError"]) {
        assert.notStrictEqual(parseReportItem(`${key}x${tail}`), null, key + tail);
      }
    }
    const probe = [];
    for (const name of ["_SW_PROBE_MODULES", "_SW_PROBE_SERVICES", "_SW_PROBE_ATTRS"]) {
      for (const row of table(text, name)) probe.push(row[0]);
    }
    for (const key of ["scrollcont.carbon", "attr.win.Open", "attr.win.GetIfOpen", "attr.win.CloseByID",
      "attr.cont.Flush", "attr.checkbox.GetValue", "svc.michelle.GetBallpark", "svc.target.GetActiveTargetID"]) {
      assert.ok(probe.includes(key), key);
    }
    probe.push("dcb", "moon");
    assert.ok(probe.length <= MAX_REPORT_ITEMS, String(probe.length));
    for (const key of probe) {
      assert.ok(!key.startsWith(EVENT_PREFIX), `probe ${key} is not an event`);
      assert.notStrictEqual(parseReportItem(`${key}=0:ImportError`.slice(0, MAX_REPORT_ITEM_CHARS)), null, key);
    }
  });

  test("CD8 wing.py safety and syntax: no eval/exec/compile, RPC only GetState/Command/SetDrones/Report "
    + "no Py3-only forms, ASCII, no tabs, no dispose() in _ShipWingWindow, top-level guard (DELIVERY)", () => {
    const text = wingText();
    assert.ok(/^[\x00-\x7f]*$/.test(text) && !text.includes("\t"));
    assert.ok(!/\beval\(|\bexec\b|\bcompile\(/.test(text), "no eval / exec / compile");
    const rpc = [...text.matchAll(/RemoteSvc\(SVC\)\.(\w+)/g), ...text.matchAll(/\bsvc\.(\w+)\(/g)].map((m) => m[1]);
    assert.ok(rpc.length >= 4, rpc.join());
    for (const name of rpc) {
      assert.ok(["GetState", "Command", "SetDrones", "SetEngage", "SetFormation", "Report", "GetCargo", "MoveCargo",
        "CollectCargo", "GetTexts", "EditWingSets", "GetDps"].includes(name), name);
    }
    assert.ok(text.includes("RemoteSvc(SVC).GetCargo()") && text.includes("RemoteSvc(SVC).MoveCargo([item_id], target, "
      + "None, None)"), "the window sends GetCargo and MoveCargo");
    assert.ok(text.includes("RemoteSvc(SVC).SetFormation(code)"), "the window sends SetFormation");
    assert.ok(/generation = self\.generation\n\s+self\.formation_ok = True\n\s+self\.combo_ok = True/.test(text),
      "open() shows the Formation row (and tries the list) again");
    assert.ok(text.includes("RemoteSvc(SVC).Command("), "the window sends Command");
    assert.ok(text.includes("RemoteSvc(SVC).SetDrones(list(ids), mode)"), "the window sends SetDrones");
    assert.ok(text.includes("RemoteSvc(SVC).SetEngage(list(ids), mode)"), "the window sends SetEngage");
    assert.ok(/self\.ballpark_ok = True\n\s+self\.drones_ok = True/.test(text), "open() shows the drone buttons again");
    assert.ok(/self\.drones_ok = True\n\s+self\.engage_ok = True\n\s+self\.step = 'open'/.test(text),
      "open() shows the F buttons again");
    for (const banned of [/\bf["']/, /\bnonlocal\b/, /:=/, /\byield from\b/, /\basync /, /\bprint [^(]/,
      /\bbasestring\b/, /\bunicode\(/, /\bprint\([^)]*,[^)]*\)\s*$/m]) {
      assert.ok(!banned.test(text), String(banned));
    }
    const win = classBlock(text, "_ShipWingWindow");
    assert.ok(win.length > 1000, "window class found");
    assert.ok(!win.includes("dispose()"), "the window never disposes the client code");
    assert.ok(win.includes("lambda *a"), "callbacks ignore the control arguments");
    const code = text.split("\n").filter((l) => l.trim() !== "" && !l.startsWith("#"));
    assert.strictEqual(code[0], "try:");
    assert.deepStrictEqual(code.slice(-2), ["except Exception:", "    print('SHIPWING_UI:UNAVAILABLE:DELIVERY')"]);
    const readme = fs.readFileSync(path.resolve(__dirname, "..", "..", "README.md"), "utf8");
    const row = readme.split("\n").find((l) => l.startsWith("| `SHIPWING_UI:UNAVAILABLE:COMPILE`"));
    assert.ok(row && row.includes("SHIPWING_UI:UNAVAILABLE:DELIVERY"), "README COMPILE row names DELIVERY");
  });

  test("CD9 size: own part of the expression < MAX_OWN_PAYLOAD_BYTES (warning above 40 KB); compose with a 200 KB "
    + "original -> header length, < 256 KB", () => {
    const { payload, delivery } = ready();
    assert.ok(payload.bytes < MAX_OWN_PAYLOAD_BYTES, String(payload.bytes));
    if (payload.bytes > 40 * 1024) {
      console.log(`WARN CD9 client payload ${payload.bytes} B is above the 40960 B soft limit`);
    }
    const original = marshaled(`(${"1".repeat(200 * 1024)})`);
    const out = delivery.compose(original);
    assert.notStrictEqual(out, original, "composed, not skipped");
    assert.deepStrictEqual([out[0], out.readUInt32LE(1)], [0x74, out.length - 5]);
    assert.ok(out.length < MAX_SIGNED_FUNC_BYTES, String(out.length));
    assert.strictEqual(out.length - 5, payload.bytes + original.length - 5);
  });

  test("CD10 one report per window action: open_window reports once, the "
    + "window reports only through emit (collect during open); old command keeps busy; rebuild only on a layout "
    + "change; an unregistered live window is closed", () => {
    const text = wingText();
    const method = (name) => {
      const at = text.indexOf(`        def ${name}(`);
      assert.ok(at >= 0, name);
      const next = text.indexOf("\n        def ", at + 1);
      return text.slice(at, next < 0 ? undefined : next);
    };
    const count = (body, needle) => body.split(needle).length - 1;
    const openWindow = method("open_window");
    assert.strictEqual(count(openWindow, "self.report("), 1, "open_window reports once");
    assert.ok(openWindow.trimEnd().endsWith("self.report(items)"), "the report is the last step");
    assert.ok(method("OnShipWingOpen").includes("self.take_state(snapshot, items)"), "ui.wire joins the open report");
    const win = classBlock(text, "_ShipWingWindow");
    assert.strictEqual(count(win, "owner.report("), 1, "the window reports only through emit");
    assert.ok(method("emit").includes("self.collect.extend(items)") && method("emit").includes("self.owner.report("));
    const openBody = method("open");
    assert.ok(openBody.indexOf("self.collect = items") < openBody.indexOf("self.close('reopen')")
      && /finally:\n\s+self\.collect = None/.test(openBody), "collect set before reopen, cleared in finally");
    for (const name of ["open", "build", "add_select", "close", "ballpark", "live_hp"]) {
      assert.ok(!method(name).includes("owner.report("), `${name} reports through emit`);
    }
    const command = method("command");
    assert.ok(/if generation == self\.generation:\n\s+self\.busy = False/.test(command), "busy under generation");
    assert.ok(!/^ {12}self\.busy = False$/m.test(command), "no unconditional busy = False");
    assert.ok(method("poll").includes("self.state_changed(before)") && !method("poll").includes("request_render"));
    assert.ok(method("OnShipWingState").includes("window.state_changed(previous)"));
    assert.ok(!method("layout").includes("'hp'") && method("state_changed").includes("self.request_render()"));
    assert.ok(/if gone:[\s\S]*win\.Close\(\)/.test(method("player_closed")), "player_closed closes it");
  });

  test("CD11 wing.py: the wait needs only sm and session (no charid); "
    + "run registers the handlers before the first connect and connects only with a character; every dispose() in "
    + "run has a SHIPWING_UI: print before it; a command sends at most ui.maxShips ships and names the rest", () => {
    const text = wingText();
    const method = (name) => {
      const at = text.indexOf(`        def ${name}(`);
      assert.ok(at >= 0, name);
      const next = text.indexOf("\n        def ", at + 1);
      return text.slice(at, next < 0 ? undefined : next);
    };
    const run = method("run");
    const waitName = /if not self\.(wait_\w+)\(\)/.exec(run);
    assert.ok(waitName, "run waits");
    const wait = method(waitName[1]);
    assert.ok(!wait.includes("charid"), "the wait does not need a character");
    assert.ok(wait.includes("self.lookup('sm')") && wait.includes("self.lookup('session')"));
    const register = run.indexOf("RegisterForNotifyEvent");
    const connect = run.indexOf("self.connect(");
    assert.ok(register > 0 && connect > register, "handlers before the first connect");
    assert.ok(/if self\.character:\s*\n\s+self\.connect\(self\.generation\)/.test(run),
      "connect only with a character; else OnSessionChanged connects");
    assert.ok(/if character:\s*\n\s+_sw_uthread\.new\(self\.connect, self\.generation\)/
      .test(method("OnSessionChanged")), "OnSessionChanged connects when the character comes");
    const lines = run.split("\n");
    let disposes = 0;
    lines.forEach((line, i) => {
      if (line.trim() !== "self.dispose()") return;
      disposes += 1;
      assert.ok(/^\s*print\('SHIPWING_UI:/.test(lines[i - 1]), `print before dispose: ${lines[i - 1]}`);
    });
    assert.ok(disposes >= 2, String(disposes));
    assert.ok(run.includes("print('SHIPWING_UI:UNAVAILABLE:WAIT')"));
    const click = method("click");
    assert.ok(click.includes("self.ui_value(self.owner.state, 'maxShips', 0)"), "cap from the ui block");
    assert.ok(/wanted = wanted\[:cap\]/.test(click), "at most cap ships");
    const command = method("command");
    assert.ok(/self\.take_result\(result\)\s*\n\s+if rest > 0:/.test(command), "the rest note after the result");
    assert.ok(text.includes("'notSent': '{count} more not sent'") && command.includes("_sw_f('notSent', count=rest)"),
      "note text");
  });

  test("CD12 (compact window) wing.py: default width 420-480, min <= default; every refusal, client "
    + "refusal, task, state and verb has short words; bar and row lines take the height of their tallest control; "
    + "the header does not repeat the caption; the reason label is refreshed", () => {
    const { REFUSAL, CLIENT_REFUSAL, TASK, ALL_VERBS } = require("../../lib/core/reasons");
    const { STATES } = require("../../lib/core/states");
    const text = wingText();
    const method = (name) => {
      const at = text.indexOf(`        def ${name}(`);
      assert.ok(at >= 0, name);
      const next = text.indexOf("\n        def ", at + 1);
      return text.slice(at, next < 0 ? undefined : next);
    };
    const pair = (name) => {
      const m = new RegExp(`^ {4}${name} = \\((\\d+), (\\d+)\\)$`, "m").exec(text);
      assert.ok(m, name);
      return [Number(m[1]), Number(m[2])];
    };
    const [width, height] = pair("_SW_DEFAULT_SIZE");
    const [minWidth, minHeight] = pair("_SW_MIN_SIZE");
    assert.ok(width >= 420 && width <= 480 && minWidth <= width && minHeight <= height, `${width} ${minWidth}`);
    const keysOf = (name) => {
      const at = text.indexOf(`    ${name} = {`);
      assert.ok(at >= 0, name);
      const body = text.slice(at, text.indexOf("}", at));
      return [...body.matchAll(/'(\w+)': '[^']+'/g)].map((m) => m[1]);
    };
    const reasons = keysOf("_SW_REASON_TEXT");
    for (const code of [...REFUSAL, ...CLIENT_REFUSAL]) assert.ok(reasons.includes(code), `reason ${code}`);
    for (const code of TASK) assert.ok(keysOf("_SW_TASK_TEXT").includes(code), `task ${code}`);
    for (const code of [...STATES, "IN_BAY"]) assert.ok(keysOf("_SW_STATE_TEXT").includes(code), `state ${code}`);
    for (const verb of ALL_VERBS) assert.ok(keysOf("_SW_ROW_VERB_LABELS").includes(verb), `row label ${verb}`);
    const valuesOf = (name) => {
      const at = text.indexOf(`    ${name} = {`);
      return Object.fromEntries([...text.slice(at, text.indexOf("}", at)).matchAll(/'([\w.]+)': '([^']+)'/g)]
        .map((m) => [m[1], m[2]]));
    };
    const short = { ...valuesOf("_SW_ROW_VERB_LABELS"), ...valuesOf("_SW_DRONE_LABELS"),
      ...valuesOf("_SW_CARGO_BAR_LABELS") };
    for (const [key, label] of Object.entries(short)) assert.ok(label.length <= 4, `${key} -> ${label} short`);
    assert.deepStrictEqual(valuesOf("_SW_ROW_VERB_LABELS"), { launch: "Go", return: "Bk", hold: "Fol", mine: "Mn",
      attack: "Atk", salvage: "Slv", board: "Brd" });
    const hintKeys = Object.keys(valuesOf("_SW_BUTTON_HINTS"));
    for (const verb of ALL_VERBS) assert.ok(hintKeys.includes(verb), `hint ${verb}`);
    assert.strictEqual(valuesOf("_SW_VERB_LABELS").return, "Return", "notes keep the full words");
    const build = method("build");
    assert.ok(/self\.fit\(bar, group, _SW_BUTTON_HEIGHT\)/.test(build), "group bar fits its buttons");
    assert.ok(/^ {4}_SW_BAR_MAX_BUTTONS = 8$/m.test(text), "_SW_BAR_MAX_BUTTONS = 8");
    const lines = build.indexOf("_sw_bar_lines(main, toggles, _SW_BAR_MAX_BUTTONS)");
    assert.ok(lines > 0 && build.indexOf("self.fit(bar, group, _SW_BUTTON_HEIGHT)") > lines, "lines, then fit");
    const fill = method("fill_row");
    assert.ok(build.includes("self.fill_row(row, ship, ballpark)"), "build fills every row with fill_row");
    assert.ok(/self\.fit\(low, buttons, _SW_LINE_HEIGHT\)/.test(fill), "row line 2 fits its buttons");
    assert.ok(/self\.fit\(top, \[select\], _SW_LINE_HEIGHT\)/.test(fill),
      "row line 1 fits the select control only (F moved to line 2)");
    assert.ok(/row\.height = line1 \+ high/.test(fill), "row = both lines");
    assert.ok(method("fit").includes("cont.height = height"));
    assert.ok(!method("header_text").includes("Ship Wing"), "No caption in the header");
    assert.ok(method("refresh_rows").includes("self.reason_of(ship)"), "Reason label refreshed");
    assert.ok(method("reason_of").includes("_SW_REASON_TEXT"), "Words, not codes");
  });

  const python = () => {
    for (const cmd of ["python3", "python", "py"]) {
      const r = spawnSync(cmd, ["-I", "-c", "import sys; print(sys.version_info[0])"],
        { encoding: "utf8", timeout: 5000, windowsHide: true });
      if (!r.error && r.status === 0 && /^[23]\s*$/.test(r.stdout)) return cmd;
    }
    return null;
  };

  test("CD-BO1 wing.py board is single-copy: group menus skip board for several rows, window and card orders "
    + "refuse board with several ids, both refusal codes have short words", () => {
    const text = wingText();
    const body = (head) => {
      const at = text.indexOf(head);
      assert.ok(at >= 0, head);
      const next = text.indexOf("\n    def ", at + 1);
      return text.slice(at, next < 0 ? undefined : next);
    };
    assert.match(body("    def _sw_group_menu("), /if verb == 'board' and len\(rows\) > 1:\n\s+continue/);
    assert.match(body("    def _sw_board_many("), /return verb == 'board' and len\(ids\) > 1/);
    const reasons = text.slice(text.indexOf("    _SW_REASON_TEXT = {"));
    const table = reasons.slice(0, reasons.indexOf("}"));
    assert.ok(table.includes("'BOARD_ONE': '") && table.includes("'ALREADY_BOARDED': '"), "reason words");
    const click = text.slice(text.indexOf("        def click(self, verb, ids):"));
    assert.match(click.slice(0, click.indexOf("\n        def ", 1)), /if _sw_board_many\(verb, wanted\):/);
    const order = text.slice(text.indexOf("        def order(self, action, what, ids, extra=()):"));
    assert.match(order.slice(0, order.indexOf("\n        def ", 1)), /if _sw_board_many\(what, ids\):/);
  });

  test("CD13 wing.py HP colours: marks 90/50 by default, red tested before orange with `<`, colour "
    + "markup per number and prefix plain, hp_marks from ui.hpWarnPct/hpCriticalPct with a 1..99 critical < warn "
    + "check, fallback = plain text + one ui.hp; run: 69/70, 39/40, 0, 100, 1000 per mille", () => {
    const text = wingText();
    const constant = (name) => {
      const m = new RegExp(`^ {4}${name} = (.+)$`, "m").exec(text);
      assert.ok(m, name);
      return m[1];
    };
    assert.deepStrictEqual(["_SW_HP_WARN_PCT", "_SW_HP_CRITICAL_PCT", "_SW_HP_WARN_COLOR", "_SW_HP_CRITICAL_COLOR"]
      .map(constant), ["90", "50", "'0xFFFF9900'", "'0xFFFF3333'"]);
    const block = (name, indent) => {
      const at = text.indexOf(`\n${" ".repeat(indent)}def ${name}(`);
      assert.ok(at >= 0, name);
      const m = new RegExp(`\\n {0,${indent}}\\S`).exec(text.slice(at + 1));
      return text.slice(at + 1, at + 1 + m.index);
    };
    const fn = (name) => block(name, 4);
    const method = (name) => block(name, 8);
    const color = fn("_sw_hp_color");
    const red = color.indexOf("if pct < marks[1]:");
    const orange = color.indexOf("if pct < marks[0]:");
    assert.ok(red > 0 && orange > red, "red before orange, strict <");
    assert.ok(method("hp_marks").includes("1 <= critical < warn <= 99"));
    assert.ok(method("hp_marks").includes("'hpWarnPct', _SW_HP_WARN_PCT)")
      && method("hp_marks").includes("'hpCriticalPct', _SW_HP_CRITICAL_PCT)"), "defaults when the field is missing");
    assert.ok(method("server_hp").includes("_sw_hp_text(values, self.hp_marks())"));
    assert.ok(method("live_hp").includes("_sw_hp_text(values, self.hp_marks())"));
    const plain = method("hp_plain");
    assert.ok(plain.includes("self.hp_color = False") && plain.includes("_sw_item('ui.hp', _sw_error_name(error))"));
    assert.ok(method("refresh_rows").includes("text = self.hp_plain(error, text)"), "refresh fallback");
    assert.ok(method("fill_row").includes("text = self.hp_plain(error, text)"), "row fallback");
    assert.ok(/self\.hp_color = True\n\s+self\.hp_live = True/.test(method("open")), "open() tries colours again");

    const cmd = python();
    if (!cmd) return;
    const consts = ["_SW_HP_WARN_PCT", "_SW_HP_CRITICAL_PCT", "_SW_HP_WARN_COLOR", "_SW_HP_CRITICAL_COLOR",
      "_SW_HP_COLOR_END"].map((n) => `${n} = ${constant(n)}`);
    const dedent = (lines, n) => lines.split("\n").map((l) => l.slice(Math.min(n, l.length - l.trimStart().length)))
      .join("\n");
    const source = [...consts, dedent(fn("_sw_hp_color"), 4), dedent(fn("_sw_hp_text"), 4), dedent(fn("_sw_plain"), 4),
      "class W(object):", dedent(method("ui_value"), 4), dedent(method("hp_marks"), 4),
      "class O(object):", "    pass",
      "import json, sys",
      "def marks(ui, on=True):",
      "    w = W(); w.owner = O(); w.owner.state = {'ui': ui} if ui is not None else {}; w.hp_color = on",
      "    m = w.hp_marks()",
      "    return list(m) if m else None",
      "R, Y = _SW_HP_CRITICAL_COLOR, _SW_HP_WARN_COLOR",
      "out = {",
      " 'c': [_sw_hp_color(p, (70, 40)) for p in (0, 39, 40, 69, 70, 100)],",
      " 'eq': _sw_hp_color(30, (50, 40)),",
      " 't': _sw_hp_text([699, 395, 1000], (70, 40)),",
      " 'p': _sw_plain(_sw_hp_text([699, 395, 1000], (70, 40))),",
      " 'n': _sw_hp_text([0, 400, 700]),",
      " 'm': [marks(None), marks({}), marks({'hpWarnPct': 80, 'hpCriticalPct': 30}),",
      "       marks({'hpWarnPct': 50, 'hpCriticalPct': 50}), marks({'hpWarnPct': 0, 'hpCriticalPct': 0}),",
      "       marks({'hpWarnPct': 100, 'hpCriticalPct': 40}), marks({'hpWarnPct': 80}, False)],",
      "}",
      "sys.stdout.write(json.dumps(out))",
    ].join("\n");
    const r = spawnSync(cmd, ["-I", "-"], { input: source, encoding: "utf8", timeout: 10000, windowsHide: true });
    assert.strictEqual(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    const R = "0xFFFF3333";
    const Y = "0xFFFF9900";
    assert.deepStrictEqual(out.c, [R, R, Y, Y, null, null], "0, 39 red; 40, 69 orange; 70, 100 plain");
    assert.strictEqual(out.eq, R, "below both marks: red wins over orange");
    assert.strictEqual(out.t, `S/A/H <color=${Y}>69</color>/<color=${R}>39</color>/100`);
    assert.strictEqual(out.p, "S/A/H 69/39/100");
    assert.strictEqual(out.n, "S/A/H 0/40/70", "no marks = no colour");
    assert.deepStrictEqual(out.m, [[90, 50], [90, 50], [80, 30], [90, 50], [90, 50], [90, 50], null]);
  });

  test("CD14 wing.py button colours: a palette key for every verb and the Dr/F/All roles, 7 base "
    + "colours apart, off dimmer than on; build makes every button through add_button; open() and layout() know "
    + "the switch; run: label markup, button_color on/off/fallback, add_button falls back once, a plain error goes on",
  () => {
    const { ALL_VERBS } = require("../../lib/core/reasons");
    const text = wingText();
    const block = (name, indent) => {
      const at = text.indexOf(`\n${" ".repeat(indent)}def ${name}(`);
      assert.ok(at >= 0, name);
      const m = new RegExp(`\\n {0,${indent}}\\S`).exec(text.slice(at + 1));
      return text.slice(at + 1, at + 1 + m.index);
    };
    const fn = (name) => block(name, 4);
    const method = (name) => block(name, 8);
    const at = text.indexOf("    _SW_BUTTON_COLORS = {");
    assert.ok(at >= 0, "_SW_BUTTON_COLORS");
    const palette = text.slice(at, text.indexOf("\n    }", at) + 6);
    const colors = Object.fromEntries([...palette.matchAll(/'([\w.]+)': (None|'[^']*')/g)].map((m) => [m[1], m[2]]));
    const roles = [...ALL_VERBS, "all", "drones", "drones.auto", "drones.off", "engage", "engage.on", "engage.off"];
    assert.deepStrictEqual(Object.keys(colors).sort(), [...roles].sort());
    for (const [role, value] of Object.entries(colors)) {
      assert.ok(value === "None" || /^'0xFF[0-9A-F]{6}'$/.test(value), `${role} ${value}`);
    }
    const base = ["launch", "return", "hold", "mine", "attack", "drones", "engage"].map((r) => colors[r]);
    assert.strictEqual(new Set(base).size, 7, `7 base colours apart: ${base}`);
    assert.ok(!base.includes("None"));
    assert.notStrictEqual(colors["drones.off"], colors["drones.auto"]);
    assert.notStrictEqual(colors["engage.off"], colors["engage.on"]);
    assert.ok(/self\.btn_color = True\n\s+self\.hp_color = True/.test(method("open")), "open() tries colours again");
    const build = method("build") + method("fill_row");
    assert.ok(!build.includes("self.place(button") && !build.includes("button(parent"), "no plain button in build");
    assert.strictEqual(build.split("self.add_button(").length - 1, 2, "2 add_button calls");
    assert.ok(method("layout").includes("self.button_colors_on(s)"), "layout knows the switch");

    const cmd = python();
    if (!cmd) return;
    const dedent = (lines, n) => lines.split("\n").map((l) => l.slice(Math.min(n, l.length - l.trimStart().length)))
      .join("\n");
    const hintsAt = text.indexOf("    _SW_BUTTON_HINTS = {");
    assert.ok(hintsAt >= 0, "_SW_BUTTON_HINTS");
    const hints = text.slice(hintsAt, text.indexOf("\n    }", hintsAt) + 6);
    const source = ["MAX_REPORT_ITEM_CHARS = 96", "_SW_HP_COLOR_END = '</color>'", dedent(palette, 4), dedent(hints, 4),
      dedent(fn("_sw_item"), 4), dedent(fn("_sw_error_name"), 4), dedent(fn("_sw_button_label"), 4),
      "class W(object):", dedent(method("place"), 4), dedent(method("emit"), 4), dedent(method("button_colors_on"), 4),
      dedent(method("button_color"), 4), dedent(method("add_button"), 4), dedent(method("with_hint"), 4),
      "class O(object):", "    pass",
      "class Colorless(object):",
      "    def __init__(self, **kw):",
      "        if '<color' in kw.get('label', ''):",
      "            raise ValueError()",
      "        self.label = kw.get('label')",
      "class Broken(object):",
      "    def __init__(self, **kw):",
      "        raise RuntimeError()",
      "class NoHint(object):",
      "    def __init__(self, **kw):",
      "        object.__setattr__(self, 'label', kw.get('label'))",
      "    def __setattr__(self, name, value):",
      "        raise AttributeError(name)",
      "import json, sys",
      "def win(state, on=True):",
      "    w = W(); w.owner = O(); w.owner.state = state; w.btn_color = on; w.collect = []",
      "    return w",
      "w = win({'ui': {}})",
      "made = w.add_button(Colorless, {'padLeft': 4}, 'Go', 'launch', parent=None)",
      "first = made.label",
      "second = w.add_button(Colorless, {'padLeft': 4}, 'Bk', 'return', parent=None).label",
      "plain = win({'ui': {}}, False)",
      "nohint = plain.add_button(NoHint, {}, 'Bk', 'return', parent=None)",
      "unknown = plain.add_button(Colorless, {}, 'warp', 'warp', parent=None)",
      "hinted = [made.hint, plain.add_button(Colorless, {}, 'D:A', 'drones.auto', parent=None).hint,",
      "          nohint.label, getattr(nohint, 'hint', None), getattr(unknown, 'hint', None), plain.collect]",
      "try:",
      "    win({'ui': {}}).add_button(Broken, {}, 'Go', 'launch')",
      "    broken = 'none'",
      "except Exception as error:",
      "    broken = type(error).__name__",
      "out = {",
      " 'l': [_sw_button_label('Go', '0xFF55DD55'), _sw_button_label('Go', None), _sw_button_label('Go', '')],",
      " 'c': [win({'ui': {}}).button_color('launch'), win({'ui': {'buttonColors': False}}).button_color('launch'),",
      "       win({'ui': {}}, False).button_color('launch'), win({}).button_color('attack'),",
      "       win({'ui': {}}).button_color('all'), win({'ui': {}}).button_color('warp')],",
      " 'fb': [first, second, w.btn_color, w.collect],",
      " 'broken': broken,",
      " 'hint': hinted,",
      "}",
      "sys.stdout.write(json.dumps(out))",
    ].join("\n");
    const r = spawnSync(cmd, ["-I", "-"], { input: source, encoding: "utf8", timeout: 10000, windowsHide: true });
    assert.strictEqual(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepStrictEqual(out.l, ["<color=0xFF55DD55>Go</color>", "Go", "Go"]);
    assert.deepStrictEqual(out.c, ["0xFF55DD55", null, null, "0xFFFF4444", null, null],
      "on / server off / fallback off / no ui field = on / All none / unknown verb none");
    assert.deepStrictEqual(out.fb, ["Go", "Bk", false, ["ui.btncolor=0:ValueError"]], "one fallback item");
    assert.strictEqual(out.broken, "RuntimeError", "a plain button error goes on to the caller");
    assert.deepStrictEqual(out.hint, ["Launch", "Drones auto", "Bk", null, null, []],
      "hint by role; a control refusing the hint keeps its label, no hint, no report; unknown role = no hint");
  });

  test("CD15 wing.py group bar lines: _sw_bar_lines is a module function; run: 8 buttons = one "
    + "line (flag off), 7 + Dr/F = two lines, no toggles = one line, 10 + Dr = [8, 2 + Dr], cap 0 = cap 1", () => {
    const text = wingText();
    const at = text.indexOf("\n    def _sw_bar_lines(main, toggles, cap):");
    assert.ok(at >= 0, "_sw_bar_lines at indent 4");
    const m = /\n {0,4}\S/.exec(text.slice(at + 1));
    const fn = text.slice(at + 1, at + 1 + m.index);
    const cmd = python();
    if (!cmd) return;
    const dedent = (lines, n) => lines.split("\n").map((l) => l.slice(Math.min(n, l.length - l.trimStart().length)))
      .join("\n");
    const source = [dedent(fn, 4), "import json, sys",
      "V = ['A', 'g', 'b', 'm', 'f', 'x']",
      "out = [_sw_bar_lines(V, ['D', 'F'], 8), _sw_bar_lines(V + ['s'], ['D', 'F'], 8),",
      "       _sw_bar_lines(V + ['s'], [], 8), _sw_bar_lines(['A'] + [str(i) for i in range(9)], ['D'], 8),",
      "       _sw_bar_lines(['A', 'g'], ['D'], 0)]",
      "sys.stdout.write(json.dumps(out))",
    ].join("\n");
    const r = spawnSync(cmd, ["-I", "-"], { input: source, encoding: "utf8", timeout: 10000, windowsHide: true });
    assert.strictEqual(r.status, 0, r.stderr);
    const nine = ["0", "1", "2", "3", "4", "5", "6", "7", "8"];
    assert.deepStrictEqual(JSON.parse(r.stdout), [
      [["A", "g", "b", "m", "f", "x", "D", "F"]],
      [["A", "g", "b", "m", "f", "x", "s"], ["D", "F"]],
      [["A", "g", "b", "m", "f", "x", "s"]],
      [["A", ...nine.slice(0, 7)], [...nine.slice(7), "D"]],
      [["A"], ["g"], ["D"]],
    ]);
  });

  test("CD16 wing.py window layout: Formation and Cargo on the last bar line "
    + "(next to Dr/F, else one shared line), no bar row of their own; row line 1 without buttons; row line 2 = S/A/H "
    + "in a fixed clipping box, then F, Dr, verbs right to left in a clipping box; run: _sw_tools_line", () => {
    const text = wingText();
    const block = (name, indent) => {
      const at = text.indexOf(`\n${" ".repeat(indent)}def ${name}(`);
      assert.ok(at >= 0, name);
      const m = new RegExp(`\\n {0,${indent}}\\S`).exec(text.slice(at + 1));
      return text.slice(at + 1, at + 1 + m.index);
    };
    const method = (name) => block(name, 8);
    assert.ok(/^ {4}_SW_HP_WIDTH = \d+$/m.test(text), "_SW_HP_WIDTH");
    const build = method("build");
    const order = (labels, body) => {
      let last = -1;
      for (const needle of labels) {
        const at = body.indexOf(needle, last + 1);
        assert.ok(at > last, `order: ${needle}`);
        last = at;
      }
    };
    order(["lines = _sw_bar_lines(main, toggles, _SW_BAR_MAX_BUTTONS)",
      "lines = _sw_tools_line(lines, toggles, formation is not None or cargo_on or dps_on)",
      "for index, specs in enumerate(lines):", "last = index == len(lines) - 1",
      "if last and formation is not None:", "group += self.add_formation(bar, formation, bool(specs))",
      "if last and cargo_on:", "group += self.add_cargo_bar(bar, bool(specs) or formation is not None)",
      "if last and dps_on:", "group += self.add_dps_bar(bar, bool(specs) or formation is not None or cargo_on)",
      "self.fit(bar, group, _SW_BUTTON_HEIGHT)", "self.step = 'rows'"], build);
    const formation = method("add_formation");
    assert.ok(!formation.includes("parent=self.body") && formation.includes("parent=row, text=_sw_f('formation')"));
    assert.ok(/self\.formation_ok = False[\s\S]*control\.Close\(\)[\s\S]*return \[\]/.test(formation),
      "a Formation error closes only its own controls, the bar line lives");
    const cargo = method("add_cargo_bar");
    assert.ok(cargo.includes("parent=row, label=text, func=lambda *a, **k: cargo.toggle()"), "Cargo on the bar");
    assert.ok(!cargo.includes("parent=self.body"), "no Cargo row of its own");
    assert.ok(/self\.owner\.cargo\.cargo_ok = False[\s\S]*return \[\]/.test(cargo), "a Cargo error = no button");
    const rows = method("fill_row");
    const line1 = rows.slice(rows.indexOf("top = cont("), rows.indexOf("low = cont("));
    assert.ok(!line1.includes("add_button") && !line1.includes("_SW_ENGAGE_LABELS"), "no F on line 1");
    order(["low = cont(", "hp_box = self.place(cont, clip, parent=low, align=const.TOLEFT, width=_SW_HP_WIDTH)",
      "button_box = self.place(cont, clip, parent=low, align=const.TOALL)", "if engage is not None:",
      "_SW_ENGAGE_LABELS[engage]", "if drones is not None:", "_SW_DRONE_LABELS[drones.get('mode')]",
      "for verb in reversed(self.row_verbs(ship)):", "parent=button_box", "align=const.TORIGHT)",
      "self.fit(low, buttons, _SW_LINE_HEIGHT)", "parent=hp_box"], rows);

    const cmd = python();
    if (!cmd) return;
    const dedent = (lines, n) => lines.split("\n").map((l) => l.slice(Math.min(n, l.length - l.trimStart().length)))
      .join("\n");
    const source = [dedent(block("_sw_bar_lines", 4), 4), dedent(block("_sw_tools_line", 4), 4), "import json, sys",
      "V = ['A', 'g', 'b', 'm', 'f', 'x', 's']",
      "def t(main, toggles, tools):",
      "    return _sw_tools_line(_sw_bar_lines(main, toggles, 8), toggles, tools)",
      "out = [t(V, ['D', 'F'], True), t(V, ['D', 'F'], False), t(V[:6], ['D', 'F'], True), t(V, [], True),",
      "       t(V, [], False)]",
      "sys.stdout.write(json.dumps(out))",
    ].join("\n");
    const r = spawnSync(cmd, ["-I", "-"], { input: source, encoding: "utf8", timeout: 10000, windowsHide: true });
    assert.strictEqual(r.status, 0, r.stderr);
    const V = ["A", "g", "b", "m", "f", "x", "s"];
    assert.deepStrictEqual(JSON.parse(r.stdout), [
      [V, ["D", "F"]],
      [V, ["D", "F"]],
      [[...V.slice(0, 6), "D", "F"], []],
      [V, []],
      [V],
    ], "Dr/F line takes the tools; toggles on the verb line or none = one shared new line; no tools = as before");
  });

  test("CD17 wing.py Cargo window: own class, id and caption, the holds moved "
    + "out of Ship Wing; dispose / session / state close it; run (fake UI): bar line 2 = Dr F Formation: combo Cargo, "
    + "row line 1 no button, line 2 S/A/H box then F Dr verbs; Cargo opens its window + one GetCargo, Move = "
    + "MoveCargo + GetCargo, cargo off closes it, a GetCargo error closes it and leaves Ship Wing open", () => {
    const text = wingText();
    const constant = (name) => new RegExp(`^ {4}${name} = (.+)$`, "m").exec(text)[1];
    assert.strictEqual(constant("CARGO_WINDOW_ID"), "'shipWingCargoWindow1'");
    assert.strictEqual(constant("CARGO_CAPTION"), "'Ship Wing Cargo'");
    const wing = classBlock(text, "_ShipWingWindow");
    const cargoWin = classBlock(text, "_ShipWingCargoWindow");
    assert.ok(cargoWin.startsWith("    class _ShipWingCargoWindow(_ShipWingWindow):"));
    assert.ok(cargoWin.includes("window_id = CARGO_WINDOW_ID") && cargoWin.includes("caption = CARGO_CAPTION"));
    for (const moved of ["RemoteSvc(SVC).GetCargo", "RemoteSvc(SVC).MoveCargo", "def add_cargo_rows(",
      "def fetch_cargo("]) {
      assert.ok(!wing.includes(moved) && cargoWin.includes(moved), `${moved} only in the Cargo window`);
    }
    assert.ok(!/windowID=WINDOW_ID/.test(wing), "the window id comes from the class field");
    assert.ok(!cargoWin.includes("dispose()"), "the Cargo window never disposes the client code");
    const client = classBlock(text, "_ShipWingClient");
    const method = (body, name) => {
      const at = body.indexOf(`        def ${name}(`);
      assert.ok(at >= 0, name);
      const next = body.indexOf("\n        def ", at + 1);
      return body.slice(at, next < 0 ? undefined : next);
    };
    assert.ok(method(client, "dispose").includes("self.close_cargo('dispose')"));
    assert.ok(method(client, "OnSessionChanged").includes("self.close_cargo('session')"));
    assert.ok(method(client, "OnShipWingState").includes("self.cargo_state(previous)"));
    assert.ok(method(wing, "poll").includes("self.owner.cargo_state(before, False)"));
    assert.ok(/try:\n\s+self\.cargo\.close\(where\)\n\s+except Exception:/.test(method(client, "close_cargo")));
    assert.ok(/try:\n\s+self\.cargo\.state_changed\(previous, pushed\)\n\s+except Exception as error:/
      .test(method(client, "cargo_state")));

    const cmd = python();
    if (!cmd) return;
    const dedent = (lines, n) => lines.split("\n").map((l) => l.slice(Math.min(n, l.length - l.trimStart().length)))
      .join("\n");
    const start = text.indexOf("\n    PROTO = 1\n");
    const end = text.indexOf("\n    _sw_previous = getattr(");
    assert.ok(start > 0 && end > start, "client body");
    const source = [
      "import sys, types, json, re, time as _sw_time",
      "_sw_builtins = types.ModuleType('b')",
      "Q = []",
      "class U(object):",
      "    def new(self, f, *a):",
      "        Q.append((f, a))",
      "_sw_uthread = U()",
      "_sw_blue = None",
      "def drain():",
      "    while Q:",
      "        f, a = Q.pop(0)",
      "        if getattr(f, '__name__', '') not in ('loop', 'neocom_watch'):",
      "            f(*a)",
      "m = types.ModuleType('swfake')",
      "class Ctl(object):",
      "    def __init__(self, **kw):",
      "        self.kw = kw; self.children = []; self.closed = False; self.height = kw.get('height', 0)",
      "        if kw.get('parent') is not None:",
      "            kw['parent'].children.append(self)",
      "    def Close(self):",
      "        self.closed = True",
      "    def Flush(self):",
      "        self.children = []",
      "class Window(Ctl):",
      "    opened = {}",
      "    @classmethod",
      "    def Open(cls, **kw):",
      "        w = cls(**kw); w.content = Ctl(); cls.opened[kw['windowID']] = w",
      "        return w",
      "    @classmethod",
      "    def GetIfOpen(cls, windowID=None):",
      "        w = cls.opened.get(windowID)",
      "        return w if w is not None and not w.closed else None",
      "for name in ('Window', 'Container', 'Button', 'Label', 'Combo', 'Checkbox', 'ScrollContainer'):",
      "    setattr(m, name, Window if name == 'Window' else Ctl)",
      "m.TOTOP, m.TOLEFT, m.TORIGHT, m.TOALL = 'top', 'left', 'right', 'all'",
      "sys.modules['swfake'] = m",
      "_sw_context = {}",
      dedent(text.slice(start + 1, end), 4),
      "for table in ('_SW_WINDOW_CLASSES', '_SW_BUTTON_CLASSES', '_SW_SCROLL_CLASSES', '_SW_CONT_CLASSES',",
      "              '_SW_LABEL_CLASSES', '_SW_CHECKBOX_CLASSES', '_SW_COMBO_CLASSES'):",
      "    globals()[table] = tuple(('fake', 'swfake', row[2]) for row in globals()[table])",
      "_SW_LABEL_CLASSES = (('fake', 'swfake', 'Label'),)",
      "_SW_CONST_MODULES = ('swfake',)",
      "calls = []",
      "class Svc(object):",
      "    fail = False",
      "    many = False",
      "    def GetCargo(self):",
      "        calls.append('GetCargo')",
      "        if Svc.fail:",
      "            raise RuntimeError()",
      "        items = [{'itemID': 77, 'name': 'Veld', 'qty': 3, 'm3': 1}]",
      "        items += [{'itemID': 100 + i, 'name': 'Ore', 'qty': 1, 'm3': 1} for i in range(32 if Svc.many else 0)]",
      "        hold = {'kind': 'mining', 'used': 5, 'cap': 10, 'items': items}",
      "        return {'v': WIRE, 'ok': True, 'hostShipID': 1, 'ships': [",
      "            {'shipItemID': 1, 'name': 'Host', 'holds': [{'kind': 'cargo', 'used': 0, 'cap': 9, 'items': []}]},",
      "            {'shipItemID': 2, 'name': 'Barge', 'holds': [hold]}]}",
      "    def MoveCargo(self, *a):",
      "        calls.append(['MoveCargo'] + list(a))",
      "        return {'v': WIRE, 'ok': True, 'movedQty': 3}",
      "    def Report(self, proto, build, items):",
      "        calls.extend(items)",
      "class SM(object):",
      "    def RemoteSvc(self, name):",
      "        return Svc()",
      "    def GetService(self, name):",
      "        raise RuntimeError()",
      "def state(cargo):",
      "    ship = {'shipItemID': 2, 'name': 'Barge', 'state': 'ACTIVE', 'task': 'MINE', 'engage': 'off',",
      "            'verbs': ['return', 'hold', 'mine', 'attack', 'salvage', 'board'], 'hp': [1000, 1000, 1000],",
      "            'drones': {'mode': 'auto', 'out': 0, 'max': 4}}",
      "    return {'v': WIRE, 'deployed': 1, 'limit': 4, 'verbs': ['launch', 'return', 'hold', 'mine', 'attack',",
      "            'salvage'], 'ships': [ship], 'formation': {'current': 'sphere', 'options': ['none', 'sphere']},",
      "            'cargo': cargo, 'ui': {}}",
      "def names(cont):",
      "    out = []",
      "    for c in cont.children:",
      "        t = c.kw.get('label', c.kw.get('text'))",
      "        out.append('combo' if 'options' in c.kw else re.sub('<[^>]*>', '', t) if t is not None else 'box')",
      "    return out",
      "owner = _ShipWingClient({})",
      "owner.sm = SM()",
      "setattr(_sw_builtins, _SW_KEY, owner)",
      "owner.state = state(True)",
      "out = {'open': owner.window.open(owner.state, [])}",
      "drain()",
      "body = owner.window.body",
      "out['bars'] = [names(c) for c in body.children[1:-1]]",
      "row = body.children[-1].children[0]",
      "top, low = row.children",
      "out['top'] = [k for c in top.children for k in c.kw if k == 'func']",
      "out['low'] = [low.children[0].kw.get('align'), low.children[0].kw.get('width'), low.children[1].kw.get('align')]",
      "out['hp'] = names(low.children[0])",
      "out['buttons'] = names(low.children[1])",
      "out['hints'] = [getattr(c, 'hint', None) for c in low.children[1].children]",
      "out['barHints'] = [getattr(c, 'hint', None) for c in body.children[1].children]",
      "def active_state(codes):",
      "    s = state(True)",
      "    s['ui'] = {'activeChars': 24}",
      "    s['ships'][0]['active'] = codes",
      "    return s",
      "w = owner.window",
      "act = active_state(['prop', 'bogus', 'web'])",
      "prop = active_state(['prop'])",
      "out['act'] = [w.layout(state(True)) == w.layout(state(True)), w.layout(state(True)) == w.layout(act),",
      "              w.active_key(act['ships'][0], act) != w.active_key(prop['ships'][0], prop),",
      "              w.active_key(act['ships'][0], act),",
      "              w.active_key(act['ships'][0], state(True)), w.active_chars({'ui': {'activeChars': 60}})]",
      "def cargo_button():",
      "    return [c for c in owner.window.body.children[2].children if 'Crg' in '%s' % c.kw.get('label')][0]",
      "out['crg'] = [cargo_button().kw.get('label'), getattr(cargo_button(), 'hint', None)]",
      "cargo_button().kw['func']()",
      "drain()",
      "cw = Window.opened.get(CARGO_WINDOW_ID)",
      "rpc = lambda: [c for c in calls if c == 'GetCargo' or isinstance(c, list)]",
      "out['cargo'] = [cw is not None and cw.kw.get('caption'), rpc(), cargo_button().kw.get('label')]",
      "def kids():",
      "    return [b for c in owner.cargo.body.children[-1].children for b in c.children]",
      "def heads():",
      "    return [b.kw['label'] for b in kids() if ('%s' % b.kw.get('label')).startswith('[')]",
      "def press(text):",
      "    [b for b in kids() if ('%s' % b.kw.get('label')).startswith(text)][0].kw['func']()",
      "    drain()",
      "def count(text):",
      "    return len([b for b in kids() if b.kw.get('label') == text or b.kw.get('text') == text])",
      "out['fold'] = [heads(), count('Mv')]",
      "press('[+] Barge')",
      "out['fold'] += [heads(), count('Mv')]",
      "out['mvHint'] = [getattr(b, 'hint', None) for b in kids() if b.kw.get('label') == 'Mv']",
      "press('Mv')",
      "out['move'] = rpc()",
      "out['fold'].append(heads())",
      "Svc.many = True",
      "owner.cargo.body.children[1].children[-1].kw['func']()",
      "drain()",
      "out['rows'] = [count('Mv'), count('   ... +3 more'), count('Show all')]",
      "press('Show all')",
      "out['rows'] += [count('Mv'), count('Show all')]",
      "press('[-] Host')",
      "out['rows'].append(heads())",
      "Svc.many = False",
      "owner.OnShipWingState(state(False))",
      "drain()",
      "out['off'] = [cw.closed, owner.cargo.is_open(), names(owner.window.body.children[2])]",
      "owner.OnShipWingState(state(True))",
      "drain()",
      "Svc.fail = True",
      "cargo_button().kw['func']()",
      "drain()",
      "out['fail'] = [owner.cargo.is_open(), owner.window.is_open(), 'ui.cargo=0:RuntimeError' in calls,",
      "               names(owner.window.body.children[2])]",
      "class Clock(object):",
      "    t = 1000.0",
      "    def time(self):",
      "        return Clock.t",
      "sleeps = []",
      "class Sync(object):",
      "    def SleepWallclock(self, ms):",
      "        sleeps.append(ms)",
      "        Clock.t += ms / 1000.0",
      "class Pyos(object):",
      "    synchro = Sync()",
      "class Blue(object):",
      "    pyos = Pyos()",
      "_sw_time = Clock()",
      "_sw_blue = Blue()",
      "builds = []",
      "_build = _ShipWingCargoWindow.build",
      "def _counted(self, s):",
      "    builds.append(1)",
      "    return _build(self, s)",
      "_ShipWingCargoWindow.build = _counted",
      "Svc.fail = False",
      "owner.cargo.cargo_ok = True",
      "owner.cargo.show(owner.generation)",
      "drain()",
      "def since(n, c):",
      "    return [len(rpc()) - c, len(builds) - n]",
      "n0, c0 = len(builds), len(rpc())",
      "Clock.t += 2",
      "owner.OnShipWingState(state(True))",
      "drain()",
      "out['same'] = since(n0, c0) + [owner.cargo.is_open()]",
      "Svc.many = True",
      "Clock.t += 2",
      "owner.OnShipWingState(state(True))",
      "drain()",
      "out['other'] = since(n0, c0)",
      "Clock.t += 0.9",
      "owner.OnShipWingState(state(True))",
      "owner.OnShipWingState(state(True))",
      "out['trail'] = [since(n0, c0)]",
      "drain()",
      "out['trail'] += [since(n0, c0), sleeps, owner.cargo.trailing]",
      "Clock.t += 2",
      "c1 = len(rpc())",
      "owner.cargo.cargo_refresh()",
      "owner.cargo.show(owner.generation)",
      "queued = len([f for f, a in Q if getattr(f, '__name__', '') == 'fetch_cargo'])",
      "drain()",
      "out['reopen'] = [queued, len(rpc()) - c1, owner.cargo.fetching, owner.cargo.is_open()]",
      "sleeps = []",
      "owner.cargo.fetched_at = _sw_now() + 3600000",
      "owner.OnShipWingState(state(True))",
      "drain()",
      "out['clock'] = [sleeps, owner.cargo.trailing]",
      "owner.cargo.cargo_fold[2] = True",
      "owner.cargo.cargo_all.add(2)",
      "out['before'] = [isinstance(owner.cargo.cargo_data, dict), owner.cargo.cargo_to]",
      "class Sess(object):",
      "    charid = 9",
      "owner.session = Sess()",
      "owner.character = 8",
      "owner.OnSessionChanged()",
      "del Q[:]",
      "out['reset'] = [owner.cargo.cargo_data, owner.cargo.cargo_to, owner.cargo.cargo_fold,",
      "                sorted(owner.cargo.cargo_all), owner.cargo.is_open()]",
      "sys.stdout.write(json.dumps(out))",
    ].join("\n");
    const r = spawnSync(cmd, ["-I", "-"], { input: source, encoding: "utf8", timeout: 10000, windowsHide: true });
    assert.strictEqual(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.strictEqual(out.open, true);
    assert.deepStrictEqual(out.bars, [["All", "Go", "Bk", "Fol", "Mn", "Atk", "Slv"],
      ["Dr", "F", "Formation:", "combo", "Crg"]], "Formation and Cargo on the Dr/F line");
    assert.deepStrictEqual(out.barHints, ["Select all", "Launch", "Return to bay", "Follow", "Mine", "Attack",
      "Salvage"]);
    assert.deepStrictEqual(out.hints, ["Ignores F", "Drones auto", "Board", "Salvage", "Attack", "Mine", "Follow",
      "Return to bay"]);
    assert.deepStrictEqual(out.act, [true, true, true, "prop web", null, 19]);
    assert.deepStrictEqual(out.crg, ["Crg", "Cargo window"]);
    assert.deepStrictEqual(out.mvHint, ["Move to the target ship"]);
    assert.deepStrictEqual(out.top, [], "row line 1 has no button");
    assert.deepStrictEqual(out.low, ["left", 150, "all"], "S/A/H box of a fixed width, then the button box");
    assert.ok(out.hp[0].startsWith("S/A/H 100/100/100"), out.hp.join());
    assert.deepStrictEqual(out.buttons, ["F:0", "D:A", "Brd", "Slv", "Atk", "Mn", "Fol", "Bk"],
      "right to left: F rightmost, then Dr, then the verbs");
    assert.deepStrictEqual(out.cargo, ["Ship Wing Cargo", ["GetCargo"], "Crg-"], "own window, one GetCargo");
    assert.deepStrictEqual(out.fold, [
      ["[-] Host (0 stacks, 0/9 m3)", "[+] Barge (1 stacks, 5/10 m3)"], 0,
      ["[-] Host (0 stacks, 0/9 m3)", "[-] Barge (1 stacks, 5/10 m3)"], 1,
      ["[-] Host (0 stacks, 0/9 m3)", "[-] Barge (1 stacks, 5/10 m3)"],
    ], "host open, bay ships folded (no stack lines); a fold choice survives Move + GetCargo");
    assert.deepStrictEqual(out.move, ["GetCargo", ["MoveCargo", [77], 1, null, null], "GetCargo"]);
    assert.deepStrictEqual(out.rows, [30, 1, 1, 33, 0,
      ["[+] Host (0 stacks, 0/9 m3)", "[-] Barge (33 stacks, 5/10 m3)"]],
      "30 stack lines + '... +3 more' / Show all; Show all = 33; Refresh keeps the folds");
    assert.deepStrictEqual(out.off, [true, false, ["Dr", "F", "Formation:", "combo"]], "cargo off closes it");
    assert.deepStrictEqual(out.fail, [false, true, true, ["Dr", "F", "Formation:", "combo"]],
      "a GetCargo error: Cargo closed, one ui.cargo, Ship Wing open without the button");
    assert.deepStrictEqual(out.same, [1, 0, true], "a new state, the same GetCargo data = no rebuild");
    assert.deepStrictEqual(out.other, [2, 1], "other GetCargo data = one rebuild");
    assert.deepStrictEqual(out.trail, [[2, 1], [3, 1], [100], false],
      "two states 900 ms after a GetCargo = one GetCargo at the end of the gap, none lost; same data, no rebuild");
    assert.deepStrictEqual(out.reopen, [1, 2, false, true],
      "debt sweep: a reopen during GetCargo = no second one at once; one for the new window after the old");
    assert.deepStrictEqual(out.clock, [[1000], false], "debt sweep: the wait is at most _SW_CARGO_REFETCH_MS");
    assert.deepStrictEqual(out.before, [true, 1]);
    assert.deepStrictEqual(out.reset, [null, 0, {}, [], false],
      "another character: no data, target, folds or show-all of the old one, the window closed");
  });

  test("CD-DPS1 wing.py DPS window: own class on the Cargo window, own id and caption, GetDps in RemoteSvc, no copy "
    + "of the Cargo close and scroll handling", () => {
    const text = wingText();
    const constant = (name) => new RegExp(`^ {4}${name} = (.+)$`, "m").exec(text)[1];
    assert.strictEqual(constant("DPS_WINDOW_ID"), "'shipWingDpsWindow1'");
    assert.strictEqual(constant("DPS_CAPTION"), "'Ship Wing DPS'");
    const dps = classBlock(text, "_ShipWingDpsWindow");
    assert.ok(dps.startsWith("    class _ShipWingDpsWindow(_ShipWingCargoWindow):"));
    assert.ok(dps.includes("window_id = DPS_WINDOW_ID") && dps.includes("caption = DPS_CAPTION"));
    assert.ok(dps.includes("RemoteSvc(SVC).GetDps()") && !classBlock(text, "_ShipWingCargoWindow").includes("GetDps"));
    for (const copied of ["hook_close", "close_wrapper", "closed_by_player", "watch", "scroll_position",
      "scroll_restore", "show", "toggle"]) {
      assert.ok(!dps.includes(`def ${copied}(`), copied);
    }
  });

  let dpsRun = null;
  const runDps = () => {
    if (dpsRun) return dpsRun;
    const text = wingText();
    const cmd = python();
    if (!cmd) return (dpsRun = { skip: true });
    const dedent = (lines, n) => lines.split("\n").map((l) => l.slice(Math.min(n, l.length - l.trimStart().length)))
      .join("\n");
    const start = text.indexOf("\n    PROTO = 1\n");
    const end = text.indexOf("\n    _sw_previous = getattr(");
    const source = [
      "import sys, types, json, re",
      "_sw_builtins = types.ModuleType('b')",
      "Q = []",
      "class U(object):",
      "    def new(self, f, *a):",
      "        Q.append((f, a))",
      "_sw_uthread = U()",
      "def drain():",
      "    while Q:",
      "        f, a = Q.pop(0)",
      "        if getattr(f, '__name__', '') not in ('loop', 'neocom_watch'):",
      "            f(*a)",
      "m = types.ModuleType('swfake')",
      "class Ctl(object):",
      "    def __init__(self, **kw):",
      "        self.kw = kw; self.children = []; self.closed = False; self.height = kw.get('height', 0)",
      "        if kw.get('parent') is not None:",
      "            kw['parent'].children.append(self)",
      "    def Close(self):",
      "        self.closed = True",
      "    def Flush(self):",
      "        self.children = []",
      "class Window(Ctl):",
      "    opened = {}",
      "    @classmethod",
      "    def Open(cls, **kw):",
      "        w = cls(**kw); w.content = Ctl(); cls.opened[kw['windowID']] = w",
      "        return w",
      "    @classmethod",
      "    def GetIfOpen(cls, windowID=None):",
      "        w = cls.opened.get(windowID)",
      "        return w if w is not None and not w.closed else None",
      "for name in ('Window', 'Container', 'Button', 'Label', 'Combo', 'Checkbox', 'ScrollContainer'):",
      "    setattr(m, name, Window if name == 'Window' else Ctl)",
      "m.TOTOP, m.TOLEFT, m.TORIGHT, m.TOALL = 'top', 'left', 'right', 'all'",
      "sys.modules['swfake'] = m",
      "_sw_context = {}",
      dedent(text.slice(start + 1, end), 4),
      "for table in ('_SW_WINDOW_CLASSES', '_SW_BUTTON_CLASSES', '_SW_SCROLL_CLASSES', '_SW_CONT_CLASSES',",
      "              '_SW_LABEL_CLASSES', '_SW_CHECKBOX_CLASSES', '_SW_COMBO_CLASSES'):",
      "    globals()[table] = tuple(('fake', 'swfake', row[2]) for row in globals()[table])",
      "_SW_LABEL_CLASSES = (('fake', 'swfake', 'Label'),)",
      "_SW_CONST_MODULES = ('swfake',)",
      "class Clock(object):",
      "    t = 1000.0",
      "    def time(self):",
      "        return Clock.t",
      "sleeps = []",
      "class Sync(object):",
      "    def SleepWallclock(self, ms):",
      "        sleeps.append(ms)",
      "        Clock.t += ms / 1000.0",
      "class Pyos(object):",
      "    synchro = Sync()",
      "class Blue(object):",
      "    pyos = Pyos()",
      "_sw_time = Clock()",
      "_sw_blue = Blue()",
      "calls = []",
      "class Svc(object):",
      "    pending = True",
      "    def GetDps(self):",
      "        calls.append('GetDps')",
      "        p = 1 if Svc.pending else 0",
      "        return {'v': WIRE, 'ok': True, 'pending': p, 'retryMs': 500 if p else 0, 'ships': [",
      "            {'shipItemID': 2, 'name': 'Alpha', 'typeName': 'Vexor', 'state': 'ACTIVE', 'w': [100, 0, 50, 0],",
      "             'd': [0, 0, 80, 0], 'dn': 2, 'dmax': 4, 'doff': False, 'noAmmo': 1, 'skipped': 0, 'pending': False},",
      "            {'shipItemID': 3, 'name': 'Beta', 'typeName': 'Rifter', 'state': 'IN_BAY', 'w': [0, 30, 0, 0],",
      "             'd': [40, 0, 0, 0], 'dn': 0, 'dmax': 2, 'doff': True, 'noAmmo': 0, 'skipped': 0, 'pending': False}],",
      "            'total': {'space': [100, 0, 130, 0], 'all': [100, 30, 130, 0]}}",
      "    def Report(self, proto, build, items):",
      "        calls.extend(items)",
      "class SM(object):",
      "    def RemoteSvc(self, name):",
      "        return Svc()",
      "    def GetService(self, name):",
      "        raise RuntimeError()",
      "def state(dps, second='IN_BAY'):",
      "    ships = [{'shipItemID': 2, 'name': 'Alpha', 'state': 'ACTIVE', 'verbs': ['return'], 'hp': [1000, 1000, 1000]},",
      "             {'shipItemID': 3, 'name': 'Beta', 'state': second, 'verbs': ['launch'], 'hp': [1000, 1000, 1000]}]",
      "    s = {'v': WIRE, 'deployed': 1, 'limit': 4, 'verbs': ['launch', 'return'], 'ships': ships,",
      "         'formation': {'current': 'none', 'options': ['none', 'sphere']}, 'cargo': True, 'ui': {}}",
      "    if dps:",
      "        s['dps'] = True",
      "    return s",
      "def find(cont, label):",
      "    for c in cont.children:",
      "        if c.kw.get('label') == label:",
      "            return c",
      "        found = find(c, label)",
      "        if found is not None:",
      "            return found",
      "    return None",
      "def gets():",
      "    return len([c for c in calls if c == 'GetDps'])",
      "owner = _ShipWingClient({})",
      "owner.sm = SM()",
      "setattr(_sw_builtins, _SW_KEY, owner)",
      "owner.state = state(False)",
      "owner.window.open(owner.state, [])",
      "drain()",
      "owner.OnShipWingState(state(False, 'ACTIVE'))",
      "drain()",
      "out = {'off': [find(owner.window.body, 'Dps') is not None, find(owner.window.body, 'Crg') is not None, gets()]}",
      "owner.OnShipWingState(state(True))",
      "drain()",
      "button = find(owner.window.body, 'Dps')",
      "out['button'] = [button is not None, getattr(button, 'hint', None)]",
      "button.kw['func']()",
      "drain()",
      "win = Window.opened.get(DPS_WINDOW_ID)",
      "out['pending'] = [gets(), sleeps[:], win.kw.get('caption'), find(owner.window.body, 'Dps-') is not None]",
      "find(owner.window.body, 'Dps-').kw['func']()",
      "drain()",
      "find(owner.window.body, 'Dps').kw['func']()",
      "drain()",
      "out['reopen'] = gets()",
      "Svc.pending = False",
      "find(owner.dps.body, 'Refresh').kw['func']()",
      "drain()",
      "out['head'] = owner.dps.body.children[0].children[0].kw.get('text')",
      "out['rows'] = [c.kw.get('text') for c in owner.dps.body.children[-1].children]",
      "out['calls'] = gets()",
      "Clock.t += 5",
      "owner.OnShipWingState(state(True))",
      "drain()",
      "out['same'] = gets()",
      "owner.OnShipWingState(state(True, 'ACTIVE'))",
      "drain()",
      "out['changed'] = gets()",
      "out['errors'] = [c for c in calls if c.startswith('ui.dps') and not c.endswith('=1')]",
      "sys.stdout.write(json.dumps(out))",
    ].join("\n");
    const r = spawnSync(cmd, ["-I", "-"], { input: source, encoding: "utf8", timeout: 10000, windowsHide: true });
    assert.strictEqual(r.status, 0, r.stderr);
    return (dpsRun = JSON.parse(r.stdout));
  };

  test("CD-DPS2 wing.py DPS window run: a state with dps shows the Dps button; a pending result asks GetDps again "
    + "after at least the refetch gap, the fifth retry is the last, a reopen counts again; ship rows, damage types "
    + "and the server totals (drones off shown, not summed); the same rows ask nothing, a new ship state asks "
    + "once", () => {
    const out = runDps();
    if (out.skip) return;
    assert.deepStrictEqual(out.button, [true, "DPS window"]);
    assert.deepStrictEqual(out.pending, [6, [1000, 1000, 1000, 1000, 1000], "Ship Wing DPS", true],
      "one GetDps on open + 5 retries 1000 ms apart");
    assert.strictEqual(out.reopen, 12, "a reopened panel retries a pending result 5 times again");
    assert.strictEqual(out.head, "DPS of the wing ships");
    assert.deepStrictEqual(out.rows, [
      "Alpha (Vexor): Wpn 15.0, Dr 2/4 8.0, DPS 23.0, no ammo",
      "   EM 10.0 Th 0.0 Kin 13.0 Exp 0.0",
      "Beta (Rifter): Wpn 3.0, Dr 0/2 4.0 off, DPS 3.0",
      "   EM 0.0 Th 3.0 Kin 0.0 Exp 0.0",
      "In space 23.0  EM 10.0 Th 0.0 Kin 13.0 Exp 0.0",
      "All 26.0  EM 10.0 Th 3.0 Kin 13.0 Exp 0.0",
    ]);
    assert.strictEqual(out.calls, 13, "Refresh = one GetDps");
    assert.strictEqual(out.same, 13, "the same (shipItemID, state) rows = no GetDps");
    assert.strictEqual(out.changed, 14, "a new ship state = one GetDps");
    assert.deepStrictEqual(out.errors, []);
  });

  test("CD-DPS3 wing.py DPS window run: a state without dps has no Dps button and sends no GetDps", () => {
    const out = runDps();
    if (out.skip) return;
    assert.deepStrictEqual(out.off, [false, true, 0]);
  });

  test("CD-WS1 wing.py wing bar: only with wingSets; label, combo, count, name field, New Rename Delete Add "
    + "Remove; members of the active wing marked; Add sends the selected ids, New the field text, the combo `use`; "
    + "notes from the result; without a field class New sends '' and there is no Rename", () => {
    const cmd = python();
    if (!cmd) return;
    const text = wingText();
    const dedent = (lines, n) => lines.split("\n").map((l) => l.slice(Math.min(n, l.length - l.trimStart().length)))
      .join("\n");
    const start = text.indexOf("\n    PROTO = 1\n");
    const end = text.indexOf("\n    _sw_previous = getattr(");
    const source = [
      "import sys, types, json, re, time as _sw_time",
      "_sw_builtins = types.ModuleType('b')",
      "Q = []",
      "class U(object):",
      "    def new(self, f, *a):",
      "        Q.append((f, a))",
      "_sw_uthread = U()",
      "_sw_blue = None",
      "def drain():",
      "    while Q:",
      "        f, a = Q.pop(0)",
      "        if getattr(f, '__name__', '') not in ('loop', 'neocom_watch'):",
      "            f(*a)",
      "m = types.ModuleType('swfake')",
      "class Ctl(object):",
      "    def __init__(self, **kw):",
      "        self.kw = kw; self.children = []; self.closed = False; self.height = kw.get('height', 0)",
      "        if kw.get('parent') is not None:",
      "            kw['parent'].children.append(self)",
      "    def Close(self):",
      "        self.closed = True",
      "    def Flush(self):",
      "        self.children = []",
      "class Edit(Ctl):",
      "    value = ''",
      "    def GetValue(self):",
      "        return Edit.value",
      "class Window(Ctl):",
      "    opened = {}",
      "    @classmethod",
      "    def Open(cls, **kw):",
      "        w = cls(**kw); w.content = Ctl(); cls.opened[kw['windowID']] = w",
      "        return w",
      "    @classmethod",
      "    def GetIfOpen(cls, windowID=None):",
      "        w = cls.opened.get(windowID)",
      "        return w if w is not None and not w.closed else None",
      "for name in ('Window', 'Container', 'Button', 'Label', 'Combo', 'Checkbox', 'ScrollContainer'):",
      "    setattr(m, name, Window if name == 'Window' else Ctl)",
      "m.Edit = Edit",
      "m.TOTOP, m.TOLEFT, m.TORIGHT, m.TOALL = 'top', 'left', 'right', 'all'",
      "sys.modules['swfake'] = m",
      "_sw_context = {}",
      dedent(text.slice(start + 1, end), 4),
      "for table in ('_SW_WINDOW_CLASSES', '_SW_BUTTON_CLASSES', '_SW_SCROLL_CLASSES', '_SW_CONT_CLASSES',",
      "              '_SW_LABEL_CLASSES', '_SW_CHECKBOX_CLASSES', '_SW_COMBO_CLASSES'):",
      "    globals()[table] = tuple(('fake', 'swfake', row[2]) for row in globals()[table])",
      "_SW_LABEL_CLASSES = (('fake', 'swfake', 'Label'),)",
      "_SW_CONST_MODULES = ('swfake',)",
      "_SW_EDIT_CLASSES = (('text', 'swfake', 'Edit'),)",
      "calls = []",
      "ANSWER = {}",
      "class Svc(object):",
      "    def EditWingSets(self, *a):",
      "        calls.append(['EditWingSets'] + list(a))",
      "        out = {'v': WIRE, 'ok': True, 'reason': None, 'op': a[0], 'id': a[1], 'name': a[2], 'changed': len(a[3]),",
      "               'persisted': True, 'flyingOther': 0}",
      "        out.update(ANSWER)",
      "        return out",
      "    def Report(self, proto, build, items):",
      "        calls.extend(items)",
      "class SM(object):",
      "    def RemoteSvc(self, name):",
      "        return Svc()",
      "    def GetService(self, name):",
      "        raise RuntimeError()",
      "def state(sets=True):",
      "    ships = [{'shipItemID': 501, 'name': 'Alpha', 'state': 'IN_BAY', 'eligible': True, 'verbs': ['launch']},",
      "             {'shipItemID': 502, 'name': 'Bravo', 'state': 'IN_BAY', 'eligible': True, 'verbs': ['launch']}]",
      "    s = {'v': WIRE, 'deployed': 0, 'limit': 4, 'verbs': ['launch'], 'ships': ships, 'ui': {}}",
      "    if sets:",
      "        ships[0]['sets'] = ['w1']",
      "        s['wingSets'] = {'active': 'w1', 'sets': [{'id': 'w1', 'name': 'Miners', 'n': 1},",
      "                                                  {'id': 'w2', 'name': 'Scouts', 'n': 0}]}",
      "    return s",
      "def names(cont):",
      "    out = []",
      "    for c in cont.children:",
      "        t = c.kw.get('label', c.kw.get('text'))",
      "        out.append('combo' if 'options' in c.kw else re.sub('<[^>]*>', '', t) if t is not None else 'box')",
      "    return out",
      "def texts(cont):",
      "    out = [c.kw.get('text') for c in cont.children if c.kw.get('text')]",
      "    for c in cont.children:",
      "        out += texts(c)",
      "    return out",
      "def press(bar, label):",
      "    [c for c in bar.children if c.kw.get('label') == label][0].kw['func']()",
      "    drain()",
      "def opened(s):",
      "    owner = _ShipWingClient({})",
      "    owner.sm = SM()",
      "    setattr(_sw_builtins, _SW_KEY, owner)",
      "    owner.state = s",
      "    owner.window.open(s, [])",
      "    drain()",
      "    return owner",
      "out = {}",
      "plain = opened(state(False))",
      "out['plain'] = [len(plain.window.body.children), [names(c) for c in plain.window.body.children[1:-1]]]",
      "owner = opened(state())",
      "w = owner.window",
      "bar = w.body.children[-2]",
      "out['sets'] = [len(w.body.children), [names(c) for c in w.body.children[1:-2]], names(bar),",
      "               [t for t in texts(w.body.children[-1]) if 'Alpha' in t or 'Bravo' in t]]",
      "combo = [c for c in bar.children if 'options' in c.kw][0]",
      "out['options'] = [list(o) for o in combo.kw['options']] + [combo.kw['select']]",
      "w.toggle(501, False)",
      "press(bar, 'Add')",
      "Edit.value = ' Haulers '",
      "press(w.body.children[-2], 'New')",
      "out['note'] = w.note",
      "ANSWER = {'ok': False, 'reason': 'NAME_TAKEN'}",
      "press(w.body.children[-2], 'Rename')",
      "out['refused'] = w.note",
      "ANSWER = {'flyingOther': 2, 'active': 'w2'}",
      "[c for c in w.body.children[-2].children if 'options' in c.kw][0].kw['callback'](None, 'w2')",
      "drain()",
      "out['use'] = w.note",
      "ANSWER = {}",
      "w.selected = set()",
      "press(w.body.children[-2], 'Remove')",
      "out['empty'] = w.note",
      "out['calls'] = [c for c in calls if isinstance(c, list)]",
      "_SW_EDIT_CLASSES = (('text', 'swfake', 'Missing'),)",
      "del calls[:]",
      "bare = opened(state())",
      "bar = bare.window.body.children[-2]",
      "out['bare'] = names(bar)",
      "press(bar, 'New')",
      "out['bareCalls'] = [bare.window.edit_ok, [c for c in calls if isinstance(c, list)]]",
      "sys.stdout.write(json.dumps(out))",
    ].join("\n");
    const r = spawnSync(cmd, ["-I", "-"], { input: source, encoding: "utf8", timeout: 10000, windowsHide: true });
    assert.strictEqual(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepStrictEqual(out.sets.slice(0, 2), [out.plain[0] + 1, out.plain[1]], "one new line, the bars as before");
    assert.deepStrictEqual(out.sets[2], ["Wing:", "combo", "1/4", "box", "New", "Rename", "Delete", "Add", "Remove"]);
    assert.deepStrictEqual(out.sets[3], ["* Alpha", "Bravo"], "the member of the active wing is marked");
    assert.deepStrictEqual(out.options, [["All", ""], ["Miners", "w1"], ["Scouts", "w2"], "w1"]);
    assert.deepStrictEqual(out.calls, [["EditWingSets", "add", "w1", null, [501]],
      ["EditWingSets", "create", null, "Haulers", []], ["EditWingSets", "rename", "w1", "Haulers", []],
      ["EditWingSets", "use", "w2", null, []]]);
    assert.deepStrictEqual([out.note, out.refused, out.use, out.empty],
      ["wing Haulers created", "name taken", "wing Scouts, 2 out not in it", "nothing to do"]);
    assert.deepStrictEqual(out.bare, ["Wing:", "combo", "1/4", "New", "Delete", "Add", "Remove"]);
    assert.deepStrictEqual(out.bareCalls, [false, [["EditWingSets", "create", null, "", []]]]);
  });

  test("CD-CC wing.py Cargo window Collect: no button without collect or without a bay ship; confirm > 0: the first "
    + "click arms it (Collect?, no RPC), the second sends CollectCargo + GetCargo, the arming runs out; confirm 0: "
    + "one click", () => {
    const text = wingText();
    assert.ok(classBlock(text, "_ShipWingCargoWindow").includes("RemoteSvc(SVC).CollectCargo(None)"));
    const cmd = python();
    if (!cmd) return;
    const dedent = (lines, n) => lines.split("\n").map((l) => l.slice(Math.min(n, l.length - l.trimStart().length)))
      .join("\n");
    const start = text.indexOf("\n    PROTO = 1\n");
    const end = text.indexOf("\n    _sw_previous = getattr(");
    assert.ok(start > 0 && end > start, "client body");
    const source = [
      "import sys, types, json, re, time as _sw_time",
      "_sw_builtins = types.ModuleType('b')",
      "Q = []",
      "class U(object):",
      "    def new(self, f, *a):",
      "        Q.append((f, a))",
      "_sw_uthread = U()",
      "_sw_blue = None",
      "def drain():",
      "    while Q:",
      "        f, a = Q.pop(0)",
      "        if getattr(f, '__name__', '') not in ('loop', 'neocom_watch'):",
      "            f(*a)",
      "m = types.ModuleType('swfake')",
      "class Ctl(object):",
      "    def __init__(self, **kw):",
      "        self.kw = kw; self.children = []; self.closed = False; self.height = kw.get('height', 0)",
      "        if kw.get('parent') is not None:",
      "            kw['parent'].children.append(self)",
      "    def Close(self):",
      "        self.closed = True",
      "    def Flush(self):",
      "        self.children = []",
      "class Window(Ctl):",
      "    opened = {}",
      "    @classmethod",
      "    def Open(cls, **kw):",
      "        w = cls(**kw); w.content = Ctl(); cls.opened[kw['windowID']] = w",
      "        return w",
      "    @classmethod",
      "    def GetIfOpen(cls, windowID=None):",
      "        w = cls.opened.get(windowID)",
      "        return w if w is not None and not w.closed else None",
      "for name in ('Window', 'Container', 'Button', 'Label', 'Combo', 'Checkbox', 'ScrollContainer'):",
      "    setattr(m, name, Window if name == 'Window' else Ctl)",
      "m.TOTOP, m.TOLEFT, m.TORIGHT, m.TOALL = 'top', 'left', 'right', 'all'",
      "sys.modules['swfake'] = m",
      "_sw_context = {}",
      dedent(text.slice(start + 1, end), 4),
      "for table in ('_SW_WINDOW_CLASSES', '_SW_BUTTON_CLASSES', '_SW_SCROLL_CLASSES', '_SW_CONT_CLASSES',",
      "              '_SW_LABEL_CLASSES', '_SW_CHECKBOX_CLASSES', '_SW_COMBO_CLASSES'):",
      "    globals()[table] = tuple(('fake', 'swfake', row[2]) for row in globals()[table])",
      "_SW_LABEL_CLASSES = (('fake', 'swfake', 'Label'),)",
      "_SW_CONST_MODULES = ('swfake',)",
      "class Clock(object):",
      "    t = 1000.0",
      "    def time(self):",
      "        return Clock.t",
      "sleeps = []",
      "class Sync(object):",
      "    def SleepWallclock(self, ms):",
      "        sleeps.append(ms)",
      "class Pyos(object):",
      "    synchro = Sync()",
      "class Blue(object):",
      "    pyos = Pyos()",
      "_sw_time = Clock()",
      "_sw_blue = Blue()",
      "calls = []",
      "class Svc(object):",
      "    collect = False",
      "    confirm = 4000",
      "    bay = True",
      "    def GetCargo(self):",
      "        calls.append('GetCargo')",
      "        ships = [{'shipItemID': 1, 'name': 'Host', 'host': True, 'holds': []}]",
      "        if Svc.bay:",
      "            ships.append({'shipItemID': 2, 'name': 'Barge', 'host': False, 'holds': []})",
      "        out = {'v': WIRE, 'ok': True, 'hostShipID': 1, 'ships': ships}",
      "        if Svc.collect:",
      "            out['collect'] = True",
      "            out['collectConfirmMs'] = Svc.confirm",
      "        return out",
      "    def CollectCargo(self, *a):",
      "        calls.append(['CollectCargo'] + list(a))",
      "        return {'v': WIRE, 'ok': True, 'movedStacks': 3, 'movedM3': 12, 'pendingStacks': 2}",
      "    def Report(self, proto, build, items):",
      "        pass",
      "class SM(object):",
      "    def RemoteSvc(self, name):",
      "        return Svc()",
      "    def GetService(self, name):",
      "        raise RuntimeError()",
      "def state(cargo):",
      "    ship = {'shipItemID': 2, 'name': 'Barge', 'state': 'ACTIVE', 'task': 'MINE', 'engage': 'off',",
      "            'verbs': ['return', 'hold', 'mine', 'attack', 'salvage', 'board'], 'hp': [1000, 1000, 1000],",
      "            'drones': {'mode': 'auto', 'out': 0, 'max': 4}}",
      "    return {'v': WIRE, 'deployed': 1, 'limit': 4, 'verbs': ['launch', 'return', 'hold', 'mine', 'attack',",
      "            'salvage'], 'ships': [ship], 'formation': {'current': 'sphere', 'options': ['none', 'sphere']},",
      "            'cargo': cargo, 'ui': {}}",
      "owner = _ShipWingClient({})",
      "owner.sm = SM()",
      "setattr(_sw_builtins, _SW_KEY, owner)",
      "owner.state = state(True)",
      "owner.window.open(owner.state, [])",
      "drain()",
      "[c for c in owner.window.body.children[2].children if 'Crg' in '%s' % c.kw.get('label')][0].kw['func']()",
      "drain()",
      "cw = owner.cargo",
      "def bar():",
      "    return [b.kw.get('label') for b in cw.body.children[1].children]",
      "def press(text):",
      "    [b for b in cw.body.children[1].children if b.kw.get('label') == text][0].kw['func']()",
      "    drain()",
      "def refresh():",
      "    press('Refresh')",
      "rpc = lambda: [c[0] if isinstance(c, list) else c for c in calls]",
      "out = {'off': bar()}",
      "Svc.collect = True",
      "Svc.bay = False",
      "refresh()",
      "out['noBay'] = bar()",
      "Svc.bay = True",
      "refresh()",
      "hint = [getattr(b, 'hint', None) for b in cw.body.children[1].children if b.kw.get('label') == 'Collect']",
      "out['on'] = [bar(), hint]",
      "n = len(calls)",
      "s = len(sleeps)",
      "press('Collect')",
      "out['armed'] = [bar(), cw.note, rpc()[n:], sleeps[s:]]",
      "press('Collect?')",
      "out['sent'] = [rpc()[n:], cw.note, bar(), calls[n]]",
      "n = len(calls)",
      "press('Collect')",
      "Clock.t += 5",
      "cw.request_render()",
      "drain()",
      "out['expired'] = [bar(), rpc()[n:]]",
      "Svc.confirm = 0",
      "refresh()",
      "n = len(calls)",
      "press('Collect')",
      "out['one'] = [rpc()[n:], bar()]",
      "sys.stdout.write(json.dumps(out))",
    ].join("\n");
    const r = spawnSync(cmd, ["-I", "-"], { input: source, encoding: "utf8", timeout: 10000, windowsHide: true });
    assert.strictEqual(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepStrictEqual(out.off, ["To: Host", "Refresh"], "no collect from the server = no button");
    assert.deepStrictEqual(out.noBay, ["To: Host", "Refresh"], "no bay ship = no button");
    assert.deepStrictEqual(out.on, [["To: Host", "Collect", "Refresh"],
      ["Collect the cargo of all bay ships into your ship"]]);
    assert.deepStrictEqual(out.armed, [["To: Host", "Collect?", "Refresh"], "click Collect again", [], [4000]]);
    assert.deepStrictEqual(out.sent, [["CollectCargo", "GetCargo"], "collected 3 stacks (12 m3), 2 left",
      ["To: Host", "Collect", "Refresh"], ["CollectCargo", null]]);
    assert.deepStrictEqual(out.expired, [["To: Host", "Collect", "Refresh"], []], "the arming runs out, no RPC");
    assert.deepStrictEqual(out.one, [["CollectCargo", "GetCargo"], ["To: Host", "Collect", "Refresh"]]);
  });

  test("CW-CA4 wing.py Cargo window after a collect that filled the host: the head counts every stack of the hold, "
    + "+N more stacks sits under its own hold (never above the list), the note names the stacks without room and "
    + "the full ship, Refresh draws the same rows as a reopen; a collect cut by its move or time limit says press "
    + "Collect again with the wait, the note names stacks no hold takes and refused moves; the client section cap "
    + "keeps the server count of the holds it skips", () => {
    const cmd = python();
    if (!cmd) return;
    const text = wingText();
    const dedent = (lines, n) => lines.split("\n").map((l) => l.slice(Math.min(n, l.length - l.trimStart().length)))
      .join("\n");
    const start = text.indexOf("\n    PROTO = 1\n");
    const end = text.indexOf("\n    _sw_previous = getattr(");
    assert.ok(start > 0 && end > start, "client body");
    const source = [
      "import sys, types, json",
      "_sw_builtins = types.ModuleType('b')",
      "Q = []",
      "class U(object):",
      "    def new(self, f, *a):",
      "        Q.append((f, a))",
      "_sw_uthread = U()",
      "_sw_blue = None",
      "def drain():",
      "    while Q:",
      "        f, a = Q.pop(0)",
      "        if getattr(f, '__name__', '') not in ('loop', 'neocom_watch'):",
      "            f(*a)",
      "m = types.ModuleType('swfake')",
      "class Ctl(object):",
      "    def __init__(self, **kw):",
      "        self.kw = kw; self.children = []; self.closed = False; self.height = kw.get('height', 0)",
      "        if kw.get('parent') is not None:",
      "            kw['parent'].children.append(self)",
      "    def Close(self):",
      "        self.closed = True",
      "    def Flush(self):",
      "        self.children = []",
      "class Window(Ctl):",
      "    opened = {}",
      "    @classmethod",
      "    def Open(cls, **kw):",
      "        w = cls(**kw); w.content = Ctl(); cls.opened[kw['windowID']] = w",
      "        return w",
      "    @classmethod",
      "    def GetIfOpen(cls, windowID=None):",
      "        w = cls.opened.get(windowID)",
      "        return w if w is not None and not w.closed else None",
      "for name in ('Window', 'Container', 'Button', 'Label', 'Combo', 'Checkbox', 'ScrollContainer'):",
      "    setattr(m, name, Window if name == 'Window' else Ctl)",
      "m.TOTOP, m.TOLEFT, m.TORIGHT, m.TOALL = 'top', 'left', 'right', 'all'",
      "sys.modules['swfake'] = m",
      "_sw_context = {}",
      dedent(text.slice(start + 1, end), 4),
      "for table in ('_SW_WINDOW_CLASSES', '_SW_BUTTON_CLASSES', '_SW_SCROLL_CLASSES', '_SW_CONT_CLASSES',",
      "              '_SW_LABEL_CLASSES', '_SW_CHECKBOX_CLASSES', '_SW_COMBO_CLASSES'):",
      "    globals()[table] = tuple(('fake', 'swfake', row[2]) for row in globals()[table])",
      "_SW_LABEL_CLASSES = (('fake', 'swfake', 'Label'),)",
      "_SW_CONST_MODULES = ('swfake',)",
      "class Clock(object):",
      "    t = 1000.0",
      "    def time(self):",
      "        return Clock.t",
      "class Sync(object):",
      "    def SleepWallclock(self, ms):",
      "        pass",
      "class Pyos(object):",
      "    synchro = Sync()",
      "class Blue(object):",
      "    pyos = Pyos()",
      "_sw_time = Clock()",
      "_sw_blue = Blue()",
      "def item(i, name):",
      "    return {'itemID': i, 'typeID': 1, 'name': name, 'qty': 1, 'm3': 5}",
      "AFTER = [{'shipItemID': 1, 'name': 'Host', 'host': True, 'holds': [{'flag': 5, 'kind': 'cargo', 'cap': 800,",
      "          'used': 575, 'stacks': 3, 'more': 1, 'items': [item(11, 'Gyro'), item(12, 'Plate')]}]},",
      "         {'shipItemID': 2, 'name': 'Worm3', 'host': False, 'holds': [{'flag': 5, 'kind': 'cargo', 'cap': 130,",
      "          'used': 106, 'stacks': 2, 'more': 2, 'items': []}]}]",
      "calls = []",
      "RESULTS = [{'v': WIRE, 'ok': True, 'movedStacks': 1, 'movedM3': 10, 'pendingStacks': 2, 'noRoom': 1,",
      "            'stop': 'HOST_FULL'},",
      "           {'v': WIRE, 'ok': True, 'movedStacks': 50, 'movedM3': 300, 'pendingStacks': 8, 'noRoom': 0,",
      "            'typeNotAllowed': 2, 'moveFailed': 1, 'stop': 'LIMIT', 'againMs': 4500},",
      "           {'v': WIRE, 'ok': True, 'movedStacks': 3, 'movedM3': 30, 'pendingStacks': 4, 'stop': 'BUDGET'}]",
      "class Svc(object):",
      "    after = False",
      "    def GetCargo(self):",
      "        calls.append('GetCargo')",
      "        ships = AFTER if Svc.after else [AFTER[0], dict(AFTER[1], holds=[])]",
      "        return {'v': WIRE, 'ok': True, 'hostShipID': 1, 'truncated': 3, 'ships': ships, 'collect': True,",
      "                'collectConfirmMs': 0}",
      "    def CollectCargo(self, *a):",
      "        calls.append('CollectCargo')",
      "        Svc.after = True",
      "        return RESULTS.pop(0)",
      "    def Report(self, proto, build, items):",
      "        pass",
      "class SM(object):",
      "    def RemoteSvc(self, name):",
      "        return Svc()",
      "    def GetService(self, name):",
      "        raise RuntimeError()",
      "def state(cargo):",
      "    ship = {'shipItemID': 2, 'name': 'Worm3', 'state': 'IN_BAY', 'task': None, 'engage': 'off',",
      "            'verbs': ['launch'], 'hp': [1000, 1000, 1000], 'drones': {'mode': 'auto', 'out': 0, 'max': 0}}",
      "    return {'v': WIRE, 'deployed': 0, 'limit': 4, 'verbs': ['launch', 'return'], 'ships': [ship],",
      "            'formation': {'current': 'sphere', 'options': ['none', 'sphere']}, 'cargo': cargo, 'ui': {}}",
      "owner = _ShipWingClient({})",
      "owner.sm = SM()",
      "setattr(_sw_builtins, _SW_KEY, owner)",
      "owner.state = state(True)",
      "owner.window.open(owner.state, [])",
      "drain()",
      "[c for c in owner.window.body.children[2].children if 'Crg' in '%s' % c.kw.get('label')][0].kw['func']()",
      "drain()",
      "cw = owner.cargo",
      "def press(text):",
      "    [b for b in cw.body.children[1].children if b.kw.get('label') == text][0].kw['func']()",
      "    drain()",
      "def walk(c, out):",
      "    for k in c.children:",
      "        t = k.kw.get('label', k.kw.get('text'))",
      "        if t is not None:",
      "            out.append('%s' % t)",
      "        walk(k, out)",
      "    return out",
      "def rows():",
      "    return walk(cw.body.children[-1], [])",
      "out = {'before': rows()}",
      "press('Collect')",
      "out['collect'] = [cw.note, rows()]",
      "press('Refresh')",
      "out['refresh'] = rows()",
      "cw.close('player')",
      "cw.cargo_ok = True",
      "cw.show(owner.generation)",
      "drain()",
      "out['reopen'] = rows()",
      "[b for c in cw.body.children[-1].children for b in [c] + c.children",
      " if ('%s' % b.kw.get('label')).startswith('[+] Worm3')][0].kw['func']()",
      "drain()",
      "out['open'] = rows()",
      "press('Collect')",
      "out['again'] = [cw.note]",
      "_SW_CARGO_SECTION_ROWS = 0",
      "cw.drawn = None",
      "press('Collect')",
      "out['again'].append(cw.note)",
      "out['capped'] = rows()",
      "sys.stdout.write(json.dumps(out))",
    ].join("\n");
    const r = spawnSync(cmd, ["-I", "-"], { input: source, encoding: "utf8", timeout: 10000, windowsHide: true });
    assert.strictEqual(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    const host = ["[-] Host (3 stacks, 575/800 m3)", "  cargo 575/800 m3", "   Gyro x1 (5 m3)", "   Plate x1 (5 m3)",
      "   +1 more stacks"];
    assert.deepStrictEqual(out.collect, ["collected 1 stacks (10 m3), 2 left, 1 no room, your ship is full",
      [...host, "[+] Worm3 (2 stacks, 106/130 m3)"]], "no list-wide +N line above the holds");
    assert.deepStrictEqual(out.before, [...host, "[+] Worm3"]);
    assert.deepStrictEqual(out.refresh, out.collect[1], "Refresh");
    assert.deepStrictEqual(out.reopen, out.collect[1], "reopen = Refresh");
    assert.deepStrictEqual(out.open, [...host, "[-] Worm3 (2 stacks, 106/130 m3)", "  cargo 106/130 m3",
      "   +2 more stacks"], "the stacks not listed sit under the copy's hold");
    assert.deepStrictEqual(out.again, ["collected 50 stacks (300 m3), 2 no matching hold, 1 refused by the server, "
      + "8 left - press Collect again in 5s", "collected 3 stacks (30 m3), 4 left - press Collect again"]);
    assert.deepStrictEqual(out.capped, ["[-] Host (3 stacks, 575/800 m3)", "Show all", "   ... +3 more",
      "[-] Worm3 (2 stacks, 106/130 m3)", "Show all", "   ... +2 more"], "a skipped hold keeps its server count");
  });

  test("CD-CP2 wing.py cargo poll text: Window.poll passes pushed=False, Cargo.state_changed skips the refetch only "
    + "for a polled state with cargoPollMs, Window.loop ticks the Cargo clock", () => {
    const text = wingText();
    assert.match(text, /self\.owner\.cargo_state\(before, False\)\n\s+self\.state_changed\(before\)/);
    assert.match(text, /def state_changed\(self, before, pushed=True\):[\s\S]*?if not pushed and self\.cargo_poll_ms\(\) > 0:\n\s+return\n\s+gap = /);
    assert.match(text, /self\.owner\.cargo_watch\(\)\n\s+self\.owner\.cargo_tick\(step\)\n\s+waited \+= step/);
    assert.match(text, /def cargo_poll_ms\(self\):\n\s+return self\.ui_value\(self\.owner\.state, 'cargoPollMs', 0\)/);
  });

  test("CD-CP3 wing.py cargo poll run: with cargoPollMs a polled state does not call GetCargo, a push does, "
    + "cargo_tick calls it once after the steps reach cargoPollMs, a push or move fetch restarts the clock; "
    + "without cargoPollMs a polled state calls it", () => {
    const cmd = python();
    if (!cmd) return;
    const text = wingText();
    const dedent = (lines, n) => lines.split("\n").map((l) => l.slice(Math.min(n, l.length - l.trimStart().length)))
      .join("\n");
    const start = text.indexOf("\n    PROTO = 1\n");
    const end = text.indexOf("\n    _sw_previous = getattr(");
    assert.ok(start > 0 && end > start, "client body");
    const source = [
      "import sys, types, json",
      "_sw_builtins = types.ModuleType('b')",
      "Q = []",
      "class U(object):",
      "    def new(self, f, *a):",
      "        Q.append((f, a))",
      "_sw_uthread = U()",
      "_sw_blue = None",
      "def drain():",
      "    while Q:",
      "        f, a = Q.pop(0)",
      "        if getattr(f, '__name__', '') not in ('loop', 'neocom_watch'):",
      "            f(*a)",
      "m = types.ModuleType('swfake')",
      "class Ctl(object):",
      "    def __init__(self, **kw):",
      "        self.kw = kw; self.children = []; self.closed = False; self.height = kw.get('height', 0)",
      "        if kw.get('parent') is not None:",
      "            kw['parent'].children.append(self)",
      "    def Close(self):",
      "        self.closed = True",
      "    def Flush(self):",
      "        self.children = []",
      "class Window(Ctl):",
      "    opened = {}",
      "    @classmethod",
      "    def Open(cls, **kw):",
      "        w = cls(**kw); w.content = Ctl(); cls.opened[kw['windowID']] = w",
      "        return w",
      "    @classmethod",
      "    def GetIfOpen(cls, windowID=None):",
      "        w = cls.opened.get(windowID)",
      "        return w if w is not None and not w.closed else None",
      "for name in ('Window', 'Container', 'Button', 'Label', 'Combo', 'Checkbox', 'ScrollContainer'):",
      "    setattr(m, name, Window if name == 'Window' else Ctl)",
      "m.TOTOP, m.TOLEFT, m.TORIGHT, m.TOALL = 'top', 'left', 'right', 'all'",
      "sys.modules['swfake'] = m",
      "_sw_context = {}",
      dedent(text.slice(start + 1, end), 4),
      "for table in ('_SW_WINDOW_CLASSES', '_SW_BUTTON_CLASSES', '_SW_SCROLL_CLASSES', '_SW_CONT_CLASSES',",
      "              '_SW_LABEL_CLASSES', '_SW_CHECKBOX_CLASSES', '_SW_COMBO_CLASSES'):",
      "    globals()[table] = tuple(('fake', 'swfake', row[2]) for row in globals()[table])",
      "_SW_LABEL_CLASSES = (('fake', 'swfake', 'Label'),)",
      "_SW_CONST_MODULES = ('swfake',)",
      "class Clock(object):",
      "    t = 1000.0",
      "    def time(self):",
      "        return Clock.t",
      "class Sync(object):",
      "    def SleepWallclock(self, ms):",
      "        pass",
      "class Pyos(object):",
      "    synchro = Sync()",
      "class Blue(object):",
      "    pyos = Pyos()",
      "_sw_time = Clock()",
      "_sw_blue = Blue()",
      "calls = []",
      "def state(ui):",
      "    ship = {'shipItemID': 2, 'name': 'Worm3', 'state': 'IN_BAY', 'task': None, 'engage': 'off',",
      "            'verbs': ['launch'], 'hp': [1000, 1000, 1000], 'drones': {'mode': 'auto', 'out': 0, 'max': 0}}",
      "    return {'v': WIRE, 'deployed': 0, 'limit': 4, 'verbs': ['launch', 'return'], 'ships': [ship],",
      "            'formation': {'current': 'sphere', 'options': ['none', 'sphere']}, 'cargo': True, 'ui': ui}",
      "class Svc(object):",
      "    ui = {}",
      "    def GetState(self):",
      "        calls.append('GetState')",
      "        return state(Svc.ui)",
      "    def GetCargo(self):",
      "        calls.append('GetCargo')",
      "        return {'v': WIRE, 'ok': True, 'hostShipID': 1, 'truncated': 0, 'ships': []}",
      "    def Report(self, proto, build, items):",
      "        pass",
      "class SM(object):",
      "    def RemoteSvc(self, name):",
      "        return Svc()",
      "    def GetService(self, name):",
      "        raise RuntimeError()",
      "owner = _ShipWingClient({})",
      "owner.sm = SM()",
      "setattr(_sw_builtins, _SW_KEY, owner)",
      "Svc.ui = {'cargoPollMs': 10000}",
      "owner.state = state(Svc.ui)",
      "owner.window.open(owner.state, [])",
      "drain()",
      "[c for c in owner.window.body.children[2].children if 'Crg' in '%s' % c.kw.get('label')][0].kw['func']()",
      "drain()",
      "out = {'open': list(calls)}",
      "def step(fn):",
      "    del calls[:]",
      "    Clock.t += 5",
      "    fn()",
      "    drain()",
      "    return list(calls)",
      "out['poll'] = step(lambda: owner.window.poll(owner.window.generation))",
      "out['push'] = step(lambda: owner.OnShipWingState(state(Svc.ui)))",
      "out['ticks'] = [step(lambda: owner.cargo_tick(4000)) for i in range(3)]",
      "cw = owner.cargo",
      "out['afterPush'] = [step(lambda: owner.cargo_tick(8000)), step(lambda: owner.OnShipWingState(state(Svc.ui))),",
      "                    step(lambda: owner.cargo_tick(4000))]",
      "out['afterMove'] = [step(lambda: owner.cargo_tick(4000)), step(lambda: cw.after_rpc(cw.generation)),",
      "                    step(lambda: owner.cargo_tick(4000))]",
      "Svc.ui = {}",
      "out['oldPoll'] = step(lambda: owner.window.poll(owner.window.generation))",
      "out['oldTick'] = step(lambda: owner.cargo_tick(60000))",
      "sys.stdout.write(json.dumps(out))",
    ].join("\n");
    const r = spawnSync(cmd, ["-I", "-"], { input: source, encoding: "utf8", timeout: 10000, windowsHide: true });
    assert.strictEqual(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepStrictEqual(out.open, ["GetCargo"], "opening the Cargo window fetches");
    assert.deepStrictEqual(out.poll, ["GetState"], "polled state with cargoPollMs: no GetCargo");
    assert.deepStrictEqual(out.push, ["GetCargo"], "push still refetches");
    assert.deepStrictEqual(out.ticks, [[], [], ["GetCargo"]], "one GetCargo when the steps reach cargoPollMs");
    assert.deepStrictEqual(out.afterPush, [[], ["GetCargo"], []], "a push fetch restarts the Cargo clock");
    assert.deepStrictEqual(out.afterMove, [[], ["GetCargo"], []], "a move fetch restarts the Cargo clock");
    assert.deepStrictEqual(out.oldPoll, ["GetState", "GetCargo"], "without cargoPollMs a polled state refetches");
    assert.deepStrictEqual(out.oldTick, [], "no own clock without cargoPollMs");
  });

  test("CD18 wing.py client build gate: BUILDS holds the server protocol build; run: 3396210 and 3724492 "
    + "connect and report their own build, another build reports UNSUPPORTED_BUILD and disposes", () => {
    const text = wingText();
    const m = /^ {4}BUILDS = \(([\d, ]+)\)$/m.exec(text);
    assert.ok(m, "BUILDS tuple");
    const builds = m[1].split(",").map((s) => Number(s.trim()));
    assert.deepStrictEqual(builds, [3396210, 3724492]);
    const profile = path.resolve(__dirname, "..", "..", "..", "..", "server", "src", "network", "protocolProfile.js");
    if (fs.existsSync(profile)) {
      const served = /clientBuild:\s*([\d_]+)/.exec(fs.readFileSync(profile, "utf8"));
      assert.ok(served && builds.includes(Number(served[1].replace(/_/g, ""))), "server client build accepted");
    }
    const block = (name) => {
      const at = text.indexOf(`\n        def ${name}(`);
      assert.ok(at >= 0, name);
      const next = /\n {0,8}\S/.exec(text.slice(at + 1));
      return text.slice(at + 1, at + 1 + next.index);
    };
    const cmd = python();
    if (!cmd) return;
    const dedent = (lines) => lines.split("\n").map((l) => l.slice(Math.min(4, l.length - l.trimStart().length)))
      .join("\n");
    const source = [
      `BUILDS = (${m[1]})`, "PROTO = 1", "SVC = 'shipWingSvc'", "MAX_REPORT_ITEMS = 64", "_SW_MAX_REPORTED = 256",
      "import json, sys",
      "class _U(object):",
      "    @staticmethod",
      "    def new(fn, *args):",
      "        fn(*args)",
      "_sw_uthread = _U",
      "class Boot(object):",
      "    pass",
      "class Svc(object):",
      "    def __init__(self, calls):",
      "        self.calls = calls",
      "    def GetState(self):",
      "        return {'v': 2}",
      "    def Report(self, proto, build, items):",
      "        self.calls.append([proto, build, list(items)])",
      "        return True",
      "class SM(object):",
      "    def __init__(self):",
      "        self.calls = []",
      "        self.events = []",
      "    def RemoteSvc(self, name):",
      "        return Svc(self.calls)",
      "    def RegisterForNotifyEvent(self, owner, event):",
      "        self.events.append(event)",
      "class Session(object):",
      "    charid = 90000001",
      "class C(object):",
      "    __notifyevents__ = ['OnShipWingState']",
      "    def __init__(self, build):",
      "        boot = Boot(); boot.build = build",
      "        self.context = {'boot': boot}",
      "        self.client_no = 0",
      "        self.generation = 0",
      "        self.registered = []",
      "        self.reported = set()",
      "        self.reported_generation = 0",
      "        self.disposed = False",
      "        self.sm = SM()",
      "        self.session = Session()",
      "    def lookup(self, name):",
      "        return self.context.get(name)",
      "    def wait_for_session(self):",
      "        return True",
      "    def current(self):",
      "        return not self.disposed",
      "    def take_state(self, state):",
      "        return True",
      "    def probe(self):",
      "        return ['win.carbon=1']",
      "    def dispose(self):",
      "        self.disposed = True",
      "    def fail(self, error, where):",
      "        raise error",
      "    def connected(self, generation):",
      "        pass",
      dedent(block("client_build")), dedent(block("report")), dedent(block("run")), dedent(block("connect")),
      "out = {}",
      "for build in (3396210, 3724492, 3800000):",
      "    c = C(build)",
      "    c.run()",
      "    c.report(['ui.open=1'])",
      "    out[str(build)] = [c.sm.calls, c.sm.events, c.disposed]",
      "sys.stdout.write(json.dumps(out))",
    ].join("\n");
    const r = spawnSync(cmd, ["-I", "-"], { input: source, encoding: "utf8", timeout: 10000, windowsHide: true });
    assert.strictEqual(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.slice(r.stdout.lastIndexOf("{\"")));
    for (const build of [3396210, 3724492]) {
      assert.deepStrictEqual(out[build], [[[1, build, ["win.carbon=1"]], [1, build, ["ui.open=1"]]],
        ["OnShipWingState"], false], String(build));
    }
    assert.deepStrictEqual(out[3800000], [[[1, 3800000, ["build=0:UNSUPPORTED_BUILD"]], [1, 0, ["ui.open=1"]]],
      [], true], "unsupported build: no handlers, disposed");
  });

  const cardsRun = (body) => {
    const cmd = python();
    if (!cmd) return null;
    const text = wingText();
    const start = text.indexOf("\n    PROTO = 1\n");
    const end = text.indexOf("\n    _sw_previous = getattr(");
    assert.ok(start > 0 && end > start, "client body");
    const dedent = (lines) => lines.split("\n").map((l) => l.slice(Math.min(4, l.length - l.trimStart().length)))
      .join("\n");
    const source = [
      "import sys, types, json, re, time as _sw_time",
      "_sw_builtins = types.ModuleType('b')",
      "Q = []",
      "LOOPS = []",
      "WATCHES = []",
      "class U(object):",
      "    def new(self, f, *a):",
      "        Q.append((f, a))",
      "_sw_uthread = U()",
      "sleeps = []",
      "class Sync(object):",
      "    def SleepWallclock(self, ms):",
      "        sleeps.append(ms)",
      "class Pyos(object):",
      "    synchro = Sync()",
      "class Blue(object):",
      "    pyos = Pyos()",
      "_sw_blue = Blue()",
      "def drain():",
      "    while Q:",
      "        f, a = Q.pop(0)",
      "        if getattr(f, '__name__', '') == 'loop':",
      "            LOOPS.append((f, a))",
      "        elif getattr(f, '__name__', '') == 'neocom_watch':",
      "            WATCHES.append((f, a))",
      "        else:",
      "            f(*a)",
      "made = [0]",
      "def fake(name, **attrs):",
      "    m = types.ModuleType(name)",
      "    for k, v in attrs.items():",
      "        setattr(m, k, v)",
      "    sys.modules[name] = m",
      "    return m",
      "class Ctl(object):",
      "    def __init__(self, **kw):",
      "        made[0] += 1",
      "        self.kw = kw; self.children = []; self.closed = False; self.display = True",
      "        for k in ('left', 'top', 'width', 'height'):",
      "            setattr(self, k, kw.get(k, 0))",
      "        if kw.get('parent') is not None:",
      "            kw['parent'].children.append(self)",
      "    def Close(self):",
      "        self.closed = True",
      "    def Flush(self):",
      "        self.children = []",
      "    def GetAbsolute(self):",
      "        return (self.left, self.top, self.width, self.height)",
      "class Window(Ctl):",
      "    opened = {}",
      "    @classmethod",
      "    def Open(cls, **kw):",
      "        w = cls(**kw); w.content = Ctl(); cls.opened[kw['windowID']] = w",
      "        return w",
      "    @classmethod",
      "    def GetIfOpen(cls, windowID=None):",
      "        w = cls.opened.get(windowID)",
      "        return w if w is not None and not w.closed else None",
      "m = fake('swfake')",
      "for name in ('Window', 'Container', 'Button', 'Label', 'Combo', 'Checkbox', 'ScrollContainer'):",
      "    setattr(m, name, Window if name == 'Window' else Ctl)",
      "for name in ('TOTOP', 'TOLEFT', 'TORIGHT', 'TOALL', 'TOPLEFT', 'CENTERTOP', 'CENTER', 'UI_NORMAL',",
      "             'UI_DISABLED', 'UI_PICKCHILDREN', 'VK_CONTROL', 'VK_SHIFT'):",
      "    setattr(m, name, name)",
      "class Keys(object):",
      "    down = False",
      "    def Key(self, key):",
      "        return Keys.down",
      "class Core(object):",
      "    pass",
      "core = Core(); core.layer = Core(); core.uilib = Keys()",
      "shipui = Ctl(); shipui.hudButtons = Ctl(left=900, top=700, width=200, height=100)",
      "core.layer.shipui = shipui",
      "fake('carbonui.uicore', uicore=core)",
      "fake('carbonui.primitives.sprite', Sprite=Ctl)",
      "fake('carbonui.primitives.fill', Fill=Ctl)",
      "class Icon(Ctl):",
      "    def LoadIconByTypeID(self, typeID=None):",
      "        self.typeID = typeID",
      "fake('eve.client.script.ui.control.eveIcon', Icon=Icon)",
      "fake('trinity', TR2_SFX_MODULATE=7)",
      "class Trace(Ctl):",
      "    end = 1.0",
      "    def AddPoints(self, points, color):",
      "        self.points = list(points); self.color = color",
      "fake('carbonui.primitives.vectorlinetrace', VectorLineTrace=Trace)",
      "_sw_context = {}",
      dedent(text.slice(start + 1, end)),
      "for table in ('_SW_WINDOW_CLASSES', '_SW_BUTTON_CLASSES', '_SW_SCROLL_CLASSES', '_SW_CONT_CLASSES',",
      "              '_SW_LABEL_CLASSES', '_SW_CHECKBOX_CLASSES', '_SW_COMBO_CLASSES'):",
      "    globals()[table] = tuple(('fake', 'swfake', row[2]) for row in globals()[table])",
      "_SW_LABEL_CLASSES = (('fake', 'swfake', 'Label'),)",
      "_SW_CONST_MODULES = ('swfake',)",
      "calls = []",
      "class Svc(object):",
      "    def Command(self, ids, verb, target, origin):",
      "        calls.append(['Command', list(ids), verb, target, origin])",
      "        return {'v': WIRE, 'ok': True, 'results': []}",
      "    def SetEngage(self, ids, mode):",
      "        calls.append(['SetEngage', list(ids), mode])",
      "        return {'v': WIRE, 'ok': True, 'results': []}",
      "    def Report(self, proto, build, items):",
      "        calls.append(['Report', list(items)])",
      "class Ball(object):",
      "    def GetDamageState(self, entity):",
      "        return (0.5, (0.8, 0), 1.0)",
      "    def DistanceBetween(self, a, b):",
      "        return 12345.0",
      "class Michelle(object):",
      "    def GetBallpark(self):",
      "        return Ball()",
      "class Target(object):",
      "    def GetActiveTargetID(self):",
      "        return 555",
      "class SM(object):",
      "    def RemoteSvc(self, name):",
      "        return Svc()",
      "    def GetService(self, name):",
      "        return {'michelle': Michelle(), 'target': Target()}[name]",
      "class Sess(object):",
      "    charid = 9",
      "    shipid = 100",
      "    solarsystemid = 30000142",
      "def ship(i, verbs, **kw):",
      "    d = {'shipItemID': i, 'typeID': 600 + i, 'typeName': 'Hull', 'name': 'S%d' % i, 'state': 'ACTIVE',",
      "         'entityID': 7000 + i, 'verbs': verbs, 'hp': [1000, 1000, 1000]}",
      "    d.update(kw)",
      "    return d",
      "def snap(ships, **ui):",
      "    u = {'cards': True, 'cardMenu': True, 'cardsPerRow': 10, 'cardW': 96, 'cardH': 142, 'cardGap': 4,",
      "         'gaugePx': 86, 'arcWidthPx': 2, 'arcSegments': 12, 'arcSweepDeg': 270, 'holdWarnPct': 80,",
      "         'arcMode': 'auto', 'hpWarnPct': 90, 'hpCriticalPct': 50}",
      "    u.update(ui)",
      "    return {'v': WIRE, 'deployed': 1, 'limit': 4, 'verbs': [], 'ships': ships, 'ui': u}",
      "def client():",
      "    owner = _ShipWingClient({})",
      "    owner.sm = SM(); owner.session = Sess()",
      "    setattr(_sw_builtins, _SW_KEY, owner)",
      "    _sw_install(owner)",
      "    return owner",
      "def live():",
      "    return [c for c in shipui.children if not c.closed]",
      "def reported():",
      "    return [i for c in calls if c[0] == 'Report' for i in c[1]]",
      "out = {}",
      ...body,
      "sys.stdout.write('\\nOUT=' + json.dumps(out))",
    ].join("\n");
    const r = spawnSync(cmd, ["-I", "-"], { input: source, encoding: "utf8", timeout: 10000, windowsHide: true });
    assert.strictEqual(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.slice(r.stdout.lastIndexOf("\nOUT=") + 5));
  };

  test("CD19 HUD cards: ui.cards off or absent creates no UI object; on without hudButtons = no row, one "
    + "ui.cards.shipui event and the window still opens; on with hudButtons = one row left of the buttons", () => {
    const out = cardsRun([
      "owner = client()",
      "n0 = made[0]",
      "owner.take_state(snap([ship(1, ['return'])], cards=False))",
      "drain()",
      "s = snap([ship(1, ['return'])])",
      "del s['ui']['cards']",
      "owner.take_state(s)",
      "drain()",
      "out['off'] = [made[0] - n0, owner.cards.row is None, Q == []]",
      "buttons = shipui.hudButtons",
      "shipui.hudButtons = None",
      "owner.take_state(snap([ship(1, ['return'])]))",
      "drain()",
      "out['nohud'] = [owner.cards.row is None, owner.cards.off, owner.window.open(owner.state, []),",
      "                'ui.cards.shipui=0:hudButtons' in reported(), len(live())]",
      "shipui.hudButtons = buttons",
      "owner.take_state(snap([ship(1, ['return']), ship(2, ['return'], hold={'kind': 'mining', 'usedM3': 90,",
      "                 'capM3': 100})]))",
      "drain()",
      "row = owner.cards.row",
      "out['on'] = [len(live()), row.left, row.top, row.width, owner.cards.mode,",
      "             [rec['labels'][2].text for rec in owner.cards.cards], owner.cards.describe()['cards'][1]['hold'],",
      "             owner.cards.cards[1]['bar'].hint, owner.cards.cards[0]['bar'].display]",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.off, [0, true, true], "cards off: zero UI objects, no tasklet");
    assert.deepStrictEqual(out.nohud, [true, null, true, true, 0], "no hudButtons: no row, the window opens");
    assert.deepStrictEqual(out.on, [1, 900 - (72 + 2 * 100) - 4, 700 + 100 - 142, 72 + 2 * 100, "trace",
      ["12.3 km", "12.3 km"], 90, "mining hold 90%", false]);
  });

  test("CD20 HUD cards arc ladder: trace > gauge > arc > segments > text by the class checks, a forced mode "
    + "falls down the ladder with arc.forced; every mode builds and draws a row", () => {
    const out = cardsRun([
      "def ladder(forced=None):",
      "    return list(_sw_arc_pick(forced, _sw_arc_checks()))",
      "def build():",
      "    owner = client()",
      "    owner.take_state(snap([ship(1, ['return'])]))",
      "    drain()",
      "    c = owner.cards",
      "    arcs = c.cards[0]['arcs']",
      "    return [c.mode, c.off, len(live()), [round(a['frac'], 2) for a in arcs], c.cards[0]['labels'][2].text]",
      "out['trace'] = ladder() + [build()]",
      "out['traceEnd'] = owner_end = [a['objObj'].end for a in _sw_state()['row'].cards[0]['arcs']]",
      "class TraceNoEnd(Ctl):",
      "    def AddPoints(self, points, color):",
      "        pass",
      "fake('carbonui.primitives.vectorlinetrace', VectorLineTrace=TraceNoEnd)",
      "class Gauge(Ctl):",
      "    default_radius = 10",
      "    default_lineWidth = 2",
      "    def SetValue(self, value, animate=True):",
      "        self.value = value",
      "fake('carbonui.control.gaugeCircular', GaugeCircular=Gauge)",
      "out['gauge'] = ladder() + [build()]",
      "del sys.modules['carbonui.control.gaugeCircular']",
      "class Arc(Ctl):",
      "    default_radius = 10",
      "    default_lineWidth = 2",
      "    default_startAngle = 0.0",
      "    default_endAngle = 1.0",
      "fake('carbonui.primitives.vectorArc', VectorArc=Arc)",
      "out['arc'] = ladder() + [build()]",
      "del sys.modules['carbonui.primitives.vectorArc']",
      "class Xf(Ctl):",
      "    rotation = 0.0",
      "fake('carbonui.primitives.transform', Transform=Xf)",
      "out['segments'] = ladder() + [build()]",
      "out['forced'] = [ladder('arc'), ladder('trace'), ladder('segments'), ladder('bogus')]",
      "del sys.modules['carbonui.primitives.transform']",
      "out['text'] = ladder() + [build()]",
      "out['forcedText'] = ladder('gauge')",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.trace, ["trace", [], ["trace", null, 1, [0.5, 0.8, 1], "12.3 km"]]);
    assert.deepStrictEqual(out.traceEnd, [0.5, 0.8, 1]);
    assert.deepStrictEqual(out.gauge, ["gauge", [], ["gauge", null, 1, [0.5, 0.8, 1], "12.3 km"]]);
    assert.deepStrictEqual(out.arc, ["arc", [], ["arc", null, 1, [0.5, 0.8, 1], "12.3 km"]]);
    assert.deepStrictEqual(out.segments, ["segments", [], ["segments", null, 1, [0.5, 0.8, 1], "12.3 km"]]);
    assert.deepStrictEqual(out.forced, [["segments", ["arc.forced=0:arc"]], ["segments", ["arc.forced=0:trace"]],
      ["segments", []], ["segments", []]]);
    assert.deepStrictEqual(out.text, ["text", [], ["text", null, 1, [], "S/A/H <color=0xFFFF9900>50</color>/"
      + "<color=0xFFFF9900>80</color>/100 12.3 km"]]);
    assert.deepStrictEqual(out.forcedText, ["text", ["arc.forced=0:gauge"]]);
  });

  test("CD20b HUD card arcs: the filled part keeps the layer colour at any HP, the missing part up to the full "
    + "sweep is red in every arc mode and follows the fill when HP drops, nothing red at 100%; unknown HP keeps "
    + "the faint layer track before the first value and again after it", () => {
    const out = cardsRun([
      "DMG = [None]",
      "def _dmg(self, entity):",
      "    if DMG[0] is None:",
      "        raise RuntimeError('off grid')",
      "    return DMG[0]",
      "Ball.GetDamageState = _dmg",
      "def col(x):",
      "    v = x.__dict__.get('color')",
      "    if v is None:",
      "        v = x.kw.get('color')",
      "    return [round(p, 2) for p in v]",
      "def look(c):",
      "    m = c.mode",
      "    r = []",
      "    for a in c.cards[0]['arcs']:",
      "        if m == 'trace':",
      "            r.append([col(a['backObj']), a['backObj'].__dict__.get('start'), col(a['objObj']) if a['color'] else None])",
      "        elif m == 'gauge':",
      "            o = a['objObj']",
      "            bg = o.__dict__.get('colorBg', o.kw['colorBg']) if a['bg'] else a['backObj'].colorStart",
      "            r.append([[round(p, 2) for p in bg], a['frac'],",
      "                      [round(p, 2) for p in o.colorStart] if a['color'] else None])",
      "        elif m == 'arc':",
      "            b = a['backObj']",
      "            span = (b.kw['endAngle'] - b.__dict__.get('startAngle', b.kw['startAngle'])) / a['full']",
      "            r.append([col(b), round(span, 2), col(a['objObj']) if a['color'] else None])",
      "        else:",
      "            lit = a['cells'][:a['lit']]",
      "            r.append([sorted(set(tuple(col(x)) for x in a['cells'][a['lit']:])), a['lit'],",
      "                      sorted(set(tuple(col(x)) for x in lit))])",
      "    return r",
      "def phases():",
      "    DMG[0] = None",
      "    owner = client()",
      "    owner.take_state(snap([ship(1, ['return'], hp=None)]))",
      "    drain()",
      "    c = owner.cards",
      "    res = [c.mode, look(c)]",
      "    for dmg in ((0.5, (0.8, 0), 1.0), (0.3, (0.4, 0), 0.9), None):",
      "        DMG[0] = dmg",
      "        c.draw()",
      "        res.append(look(c))",
      "    return res",
      "out['trace'] = phases()",
      "class TraceNoFlush(Trace):",
      "    Flush = None",
      "    most = [0]",
      "    def AddPoints(self, points, color):",
      "        self.points = getattr(self, 'points', []) + list(points); self.color = color",
      "        TraceNoFlush.most[0] = max(TraceNoFlush.most[0], len(self.points))",
      "fake('carbonui.primitives.vectorlinetrace', VectorLineTrace=TraceNoFlush)",
      "out['traceNoFlush'] = phases()",
      "out['traceMost'] = [TraceNoFlush.most[0], len(_sw_arc_points(0.0, 0.0, 1.0, 0.0, 270.0))]",
      "class TraceNoEnd(Ctl):",
      "    def AddPoints(self, points, color):",
      "        pass",
      "fake('carbonui.primitives.vectorlinetrace', VectorLineTrace=TraceNoEnd)",
      "class Gauge(Ctl):",
      "    default_radius = 10",
      "    default_lineWidth = 2",
      "    default_colorBg = None",
      "    def SetValue(self, value, animate=True):",
      "        self.value = value",
      "fake('carbonui.control.gaugeCircular', GaugeCircular=Gauge)",
      "out['gauge'] = phases()",
      "class StrictGauge(Gauge):",
      "    def __init__(self, **kw):",
      "        if 'colorBg' in kw:",
      "            raise ValueError('colorBg')",
      "        Gauge.__init__(self, **kw)",
      "    default_startAngle = 0.0",
      "fake('carbonui.control.gaugeCircular', GaugeCircular=StrictGauge)",
      "o = client()",
      "o.take_state(snap([ship(1, ['return'])]))",
      "drain()",
      "out['strict'] = [o.cards.mode, ['startAngle' in a['objObj'].kw for a in o.cards.cards[0]['arcs']],",
      "                 [a['bg'] for a in o.cards.cards[0]['arcs']],",
      "                 [[a['backObj'].value, a['objObj'].kw['parent'].children.index(a['backObj'])",
      "                   > a['objObj'].kw['parent'].children.index(a['objObj'])] for a in o.cards.cards[0]['arcs']]]",
      "out['strictPhases'] = phases()",
      "del sys.modules['carbonui.control.gaugeCircular']",
      "class Arc(Ctl):",
      "    default_radius = 10",
      "    default_lineWidth = 2",
      "    default_startAngle = 0.0",
      "    default_endAngle = 1.0",
      "fake('carbonui.primitives.vectorArc', VectorArc=Arc)",
      "out['arc'] = phases()",
      "del sys.modules['carbonui.primitives.vectorArc']",
      "class Xf(Ctl):",
      "    rotation = 0.0",
      "fake('carbonui.primitives.transform', Transform=Xf)",
      "out['segments'] = phases()",
    ]);
    if (!out) return;
    const layers = [[0.3, 0.65, 1, 1], [0.85, 0.85, 0.85, 1], [0.9, 0.7, 0.35, 1]];
    const idle = layers.map((l) => [l[0], l[1], l[2], 0.15]);
    const red = [1, 0.1, 0.1, 0.9];
    const known = [0.5, 0.8, 1];
    const dropped = [0.3, 0.4, 0.9];
    const rows = (f) => [0, 1, 2].map(f);
    assert.deepStrictEqual(out.trace, ["trace",
      rows((k) => [idle[k], null, null]),
      rows((k) => [red, known[k], layers[k]]),
      rows((k) => [red, dropped[k], layers[k]]),
      rows((k) => [idle[k], dropped[k], layers[k]])],
      "trace: faint track while HP is unknown, red from the end of the fill once known, faint again when lost");
    assert.deepStrictEqual(out.traceNoFlush, out.trace, "trace without Flush rebuilds the back line instead of "
      + "appending a second ring");
    assert.strictEqual(out.traceMost[0], out.traceMost[1], "no trace ever holds more than one ring of points");
    assert.deepStrictEqual(out.gauge, ["gauge",
      rows((k) => [idle[k], -1, null]),
      rows((k) => [red, known[k], layers[k]]),
      rows((k) => [red, dropped[k], layers[k]]),
      rows((k) => [idle[k], dropped[k], layers[k]])], "gauge: colorBg follows the same rule");
    assert.deepStrictEqual(out.strict, ["gauge", [true, true, true], [false, false, false],
      [[1, true], [1, true], [1, true]]],
      "a gauge that rejects colorBg keeps startAngle and gets a full back ring behind the fill");
    assert.deepStrictEqual(out.strictPhases, ["gauge",
      rows((k) => [idle[k], -1, null]),
      rows((k) => [red, known[k], layers[k]]),
      rows((k) => [red, dropped[k], layers[k]]),
      rows((k) => [idle[k], dropped[k], layers[k]])], "gauge without colorBg: the back ring carries the same colours");
    assert.deepStrictEqual(out.arc, ["arc",
      rows((k) => [idle[k], 1, null]),
      rows((k) => [red, [0.5, 0.2, 0][k], layers[k]]),
      rows((k) => [red, [0.7, 0.6, 0.1][k], layers[k]]),
      rows((k) => [idle[k], [0.7, 0.6, 0.1][k], layers[k]])], "arc: red spans the missing fraction, none at 100%");
    assert.deepStrictEqual(out.segments, ["segments",
      rows((k) => [[idle[k]], 0, []]),
      rows((k) => [k < 2 ? [red] : [], [6, 10, 12][k], [layers[k]]]),
      rows((k) => [[red], [4, 5, 11][k], [layers[k]]]),
      rows((k) => [[idle[k]], [4, 5, 11][k], [layers[k]]])], "segments: unlit cells red only while HP is known");
  });

  test("CD21 HUD card menu: verbs of the row only, All submenu with more than one card, a selection gives the "
    + "selection menu, Clear gives the card menu back; orders are Command(ids, verb, target, 'card')", () => {
    const out = cardsRun([
      "owner = client()",
      "rows = [ship(1, ['return', 'attack'], engage='on'), ship(2, ['return', 'mine']),",
      "        ship(3, ['launch'], state='IN_BAY', entityID=None)]",
      "owner.take_state(snap(rows))",
      "drain()",
      "c = owner.cards",
      "out['menu'] = c.describe()['cards'][0]['menu']",
      "out['attack'] = [c.press('menu', id=1, path='All/Attack'), c.press('menu', id=1, path='All')]",
      "drain()",
      "out['launch'] = c.press('launch_all')",
      "drain()",
      "out['calls'] = [x for x in calls if x[0] != 'Report']",
      "c.press('card', id=1, add=True)",
      "c.press('card', id=2, add=True)",
      "out['sel'] = [c.describe()['cards'][0]['menu'], sorted(_sw_state()['selection'])]",
      "c.press('menu', id=1, path='Ignores F')",
      "drain()",
      "out['engage'] = calls[-1]",
      "c.press('menu', id=1, path='Clear selection')",
      "out['clear'] = [sorted(_sw_state()['selection']), c.describe()['cards'][0]['menu'][0][0]]",
      "c.press('card', id=3, add=None)",
      "c.press('card', id=2, add=None)",
      "out['single'] = sorted(_sw_state()['selection'])",
      "ccp = c.ccp_menu(1)",
      "ccp[0][1][0][1]()",
      "drain()",
      "out['ccp'] = [ccp[0][0], ccp[0][1][0][0], ccp[0][1][0][2], ccp[4], calls[-1]]",
      "out['withMenu'] = [hasattr(card, 'GetMenu') for card in live()[0].children[1:]]",
      "owner.take_state(snap(rows, cardMenu=False))",
      "drain()",
      "out['noMenu'] = [len(live()), [hasattr(card, 'GetMenu') for card in live()[0].children[1:]]]",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.menu, [["All", ["Launch", "Return", "Mine", "Attack", "Ignores F"]], "Return",
      "Attack", "Ignores F", null, "Select all", "Clear selection", null, "Open window"]);
    assert.deepStrictEqual(out.attack, [true, false], "a leaf runs, a submenu path does not");
    assert.strictEqual(out.launch, true);
    assert.deepStrictEqual(out.calls, [["Command", [1], "attack", 555, "card"], ["Command", [3], "launch", null, "card"]]);
    assert.deepStrictEqual(out.sel, [["Return", "Mine", "Attack", "Ignores F", null, "Clear selection", null,
      "Open window"], [1, 2]], "selection menu: the union of the selected verbs");
    assert.deepStrictEqual(out.engage, ["SetEngage", [1], "off"]);
    assert.deepStrictEqual(out.clear, [[], "All"]);
    assert.deepStrictEqual(out.single, [2], "a click without Ctrl/Shift picks one card");
    assert.deepStrictEqual(out.ccp, ["All", "Launch", [], null, ["Command", [3], "launch", null, "card"]],
      "CCP menu entries [label, func, args], submenus [label, list], None separators");
    assert.deepStrictEqual(out.withMenu, [true, true, true]);
    assert.deepStrictEqual(out.noMenu, [1, [false, false, false]], "cardMenu off: one new row, no GetMenu");
  });

  test("CD22 HUD cards install: two deliveries = one row, generation 2, the old loop ends without a sleep, "
    + "a third install closes the row of the second; _sw_wrap twice = one wrapper, a foreign wrapper stays", () => {
    const out = cardsRun([
      "rows = [ship(1, ['return']), ship(2, ['return'])]",
      "o1 = client()",
      "o1.take_state(snap(rows))",
      "drain()",
      "row1 = o1.cards.row",
      "old = list(LOOPS)",
      "o1.dispose()",
      "o2 = client()",
      "o2.take_state(snap(rows))",
      "drain()",
      "n = len(sleeps)",
      "for f, a in old:",
      "    f(*a)",
      "state = _sw_state()",
      "out['two'] = [state['generation'], len(live()), row1.closed, o1.cards.row is None, len(sleeps) - n,",
      "              state['hooks']['describe']()['generation'], state['row'] is o2.cards, len(old)]",
      "row2 = o2.cards.row",
      "o3 = client()",
      "out['three'] = [row2.closed, len(live()), o2.cards.row is None, _sw_state()['generation']]",
      "class Owner(object):",
      "    def f(self, x):",
      "        return 'orig' + x",
      "w1 = _sw_wrap(Owner, 'f', lambda orig: lambda self, x: 'w1' + orig(self, x))",
      "w2 = _sw_wrap(Owner, 'f', lambda orig: lambda self, x: 'w2' + orig(self, x))",
      "out['wrap'] = [Owner().f('a'), _sw_original_of(w2) is _sw_original_of(w1)]",
      "inner = Owner.f",
      "def foreign(self, x):",
      "    return 'F' + inner(self, x)",
      "Owner.f = foreign",
      "_sw_state()['generation'] += 1",
      "_sw_wrap(Owner, 'f', lambda orig: lambda self, x: 'w3' + orig(self, x))",
      "out['wrap'] += [Owner().f('a'), _sw_original_of(Owner.f) is foreign]",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.two, [2, 1, true, true, 0, 2, true, 1]);
    assert.deepStrictEqual(out.three, [true, 0, true, 3], "a new install closes the old row at once");
    assert.deepStrictEqual(out.wrap, ["w2origa", true, "w3Foriga", true],
      "our old wrapper is replaced; a foreign wrapper stays and our older one passes through");
  });

  test("CD23 INTRO and PROBE: introspect on = one ix.* batch per delivery (items <= 96 chars, <= 64, server item "
    + "format), off = none; login PROBE with the card and arc entries stays <= 64 items", () => {
    const out = cardsRun([
      "class Probe(Ctl):",
      "    default_radius = 1",
      "    default_lineWidth = 1",
      "    default_startAngle = 0.0",
      "    default_endAngle = 1.0",
      "    rotation = 0.0",
      "    end = 1.0",
      "    def ApplyAttributes(self, attributes):",
      "        pass",
      "    def SetValue(self, value):",
      "        pass",
      "    def AddPoints(self, points, color):",
      "        pass",
      "for i in range(8):",
      "    setattr(Probe, 'SetLongName%02dForTheIntrospectionList' % i, lambda self: None)",
      "for key, module, attribute in _SW_INTRO_CLASSES:",
      "    fake(module, **{attribute: Probe})",
      "owner = client()",
      "owner.take_state(snap([], introspect=True))",
      "owner.client_no = 3396210",
      "owner.connected(owner.generation)",
      "owner.connected(owner.generation)",
      "drain()",
      "def intro():",
      "    return [c[1] for c in calls if c[0] == 'Report' and c[1][0].startswith('ix.')]",
      "out['on'] = intro()",
      "del calls[:]",
      "other = client()",
      "other.take_state(snap([]))",
      "other.connected(other.generation)",
      "drain()",
      "out['off'] = len(intro())",
      "out['probe'] = owner.probe()",
    ]);
    if (!out) return;
    assert.strictEqual(out.on.length, 1, "one INTRO batch");
    const items = out.on[0];
    assert.ok(items.length > 7 && items.length <= MAX_REPORT_ITEMS, String(items.length));
    for (const item of items) {
      assert.ok(item.startsWith("ix.") && item.length <= MAX_REPORT_ITEM_CHARS && /^[A-Za-z0-9_.:=-]+$/.test(item)
        && item.indexOf("=") > 0, item);
    }
    for (const needle of ["ix.trace.cls=1", "ix.trace.args=self-attributes",
      "ix.trace.def=endAngle-lineWidth-radius-startAngle", "ix.sprarc.cls=1"]) {
      assert.ok(items.includes(needle), needle);
    }
    assert.ok(items.some((i) => i.startsWith("ix.trace.fn2=")), "a long list goes on in fn2");
    assert.ok(!items.some((i) => i.startsWith("ix.sprarc.args")), "Tr2Sprite2dArc: existence only");
    assert.strictEqual(out.off, 0, "introspect off: no INTRO");
    assert.ok(out.probe.length <= MAX_REPORT_ITEMS, String(out.probe.length));
    for (const key of ["cards.shipui=1", "cards.icon=1", "arc.trace=1", "arc.gauge=1", "arc.vector=1",
      "arc.mode.trace=1"]) {
      assert.ok(out.probe.includes(key), key);
    }
    for (const item of out.probe) assert.notStrictEqual(parseReportItem(item), null, item);
  });

  test("CD24 wing.py static: RemoteSvc names = Handle_ names of the service, notify names on both sides, every "
    + "wrapper carries _shipwing_original and a generation check, PROBE tables + fixed items <= 64, no internal "
    + "references in the client folder", () => {
    const text = wingText();
    const service = fs.readFileSync(path.resolve(__dirname, "..", "..", "lib", "adapter", "clientService.js"), "utf8");
    const rpc = new Set([...text.matchAll(/RemoteSvc\(SVC\)\.(\w+)/g), ...text.matchAll(/\bsvc\.(\w+)\(/g)]
      .map((m) => m[1]));
    const handles = new Set([...service.matchAll(/\bHandle_(\w+)\(/g)].map((m) => m[1]));
    assert.deepStrictEqual([...rpc].sort(), [...handles].sort());
    for (const name of Object.values(NOTIFY)) {
      assert.ok(text.includes(`'${name}'`) && text.includes(`def ${name}(`), name);
    }
    const wraps = text.split("def wrapper(").length - 1;
    assert.strictEqual(text.split("._shipwing_original = ").length - 1, wraps, "one marker per wrapper");
    const at = text.indexOf("    def _sw_wrap(");
    const body = text.slice(at, text.indexOf("\n    def ", at + 1));
    assert.ok(body.includes("wrapper._shipwing_original = original")
      && body.includes("if _sw_state()['generation'] != generation:") && body.includes("_sw_original_of(current)"));
    let probe = 0;
    for (const name of ["_SW_PROBE_MODULES", "_SW_PROBE_SERVICES", "_SW_PROBE_ATTRS", "_SW_PROBE_CARDS",
      "_SW_PROBE_ARCS", "_SW_PROBE_PATCH"]) {
      probe += table(text, name).length;
    }
    probe += 2 + 2;
    assert.ok(probe <= MAX_REPORT_ITEMS, String(probe));
    const dir = path.resolve(__dirname, "..", "..", "client");
    for (const file of fs.readdirSync(dir)) {
      const content = fs.readFileSync(path.join(dir, file), "utf8");
      assert.ok(!/\bD(?:-[a-z]+)?\d{2,}\b|\b[A-Z]+-\d{8}|reverie/i.test(content), file);
    }
  });

  const spaceFakes = [
    "TEXTS = {}",
    "STATES = []",
    "said = []",
    "def _gs(self):",
    "    calls.append(['GetState'])",
    "    return STATES[-1] if STATES else None",
    "Svc.GetState = _gs",
    "Svc.GetTexts = lambda self: TEXTS",
    "class Eve(object):",
    "    def Message(self, kind, args):",
    "        said.append(args['notify'])",
    "_sw_builtins.eve = Eve()",
    "def gets():",
    "    return len([c for c in calls if c[0] == 'GetState'])",
    "class Slim(object):",
    "    def __init__(self, **kw):",
    "        self.__dict__.update(kw)",
    "rock = Slim(categoryID=25, groupID=450)",
    "class MenuSvc(object):",
    "    def CelestialMenu(self, itemID, mapItem=None, slimItem=None, **kw):",
    "        return ['A']",
    "fake('eve.client.script.ui.services.menusvc', MenuSvc=MenuSvc)",
    "class Signal(object):",
    "    def __init__(self, signalName=None):",
    "        self.name = signalName",
    "class Ext(object):",
    "    pass",
    "Ext.__module__ = _SW_NEO + 'fixedButtonExtension'",
    "fake(Ext.__module__, FixedButtonExtension=Ext, signals=fake('signals', Signal=Signal))",
    "class Node(object):",
    "    def __init__(self, **kw):",
    "        self.kw = kw",
    "fake(_SW_NEO + 'btnData.btnDataNode', BtnDataNode=Node)",
    "class BtnWin(object):",
    "    clicks = []",
    "    boom = False",
    "    def OnClickCommand(self):",
    "        if BtnWin.boom:",
    "            raise RuntimeError()",
    "        BtnWin.clicks.append(1)",
    "fake(_SW_NEO + 'buttons.buttonWindow', ButtonWindow=BtnWin)",
    "fake(_SW_NEO + 'neocomConst', BTNTYPE_WINDOW=0)",
    "BYID = {}",
    "fake(_SW_NEO + 'neocomButtonClasses', NEOCOM_BUTTON_CLASSES_BY_ID=BYID)",
    "class Neo(object):",
    "    fail = False",
    "    def __init__(self):",
    "        self.ext = []; self.log = []; self.rebuilt = 0",
    "    def RegisterFixedButtonExtension(self, e):",
    "        self.ext.append(e); self.log.append('reg')",
    "    def UnregisterFixedButtonExtension(self, e):",
    "        self.ext.remove(e); self.log.append('unreg')",
    "    def _ReconstructFixedButtonDataRoot(self):",
    "        if self.fail:",
    "            raise RuntimeError()",
    "        self.rebuilt += 1",
    "NEOSVC = Neo()",
    "SM.IsServiceRunning = lambda self, name: True",
    "_get = SM.GetService",
    "SM.GetService = lambda self, name: NEOSVC if name == 'neocom' else _get(self, name)",
    "def deliver(rows, **ui):",
    "    old = getattr(_sw_builtins, _SW_KEY, None)",
    "    if old is not None:",
    "        old.dispose()",
    "    o = client()",
    "    o.character = o.session.charid",
    "    STATES.append(snap(rows, **ui))",
    "    o.take_state(STATES[-1])",
    "    o.connected(o.generation)",
    "    drain()",
    "    return o",
  ];

  test("CD25 space menu and Neocom install: two deliveries = one Ship Wing entry and one Neocom button (the old "
    + "one unregistered); foreign wrappers under and over ours keep their entries; spaceMenu off = the original "
    + "result unchanged", () => {
    const out = cardsRun([
      ...spaceFakes,
      "rows = [ship(1, ['return', 'mine']), ship(2, ['return', 'mine'])]",
      "inner = MenuSvc.CelestialMenu",
      "def under(self, itemID, *a, **k):",
      "    return inner(self, itemID, *a, **k) + ['U']",
      "MenuSvc.CelestialMenu = under",
      "o1 = deliver(rows, spaceMenu=True, neocom=True)",
      "mid = MenuSvc.CelestialMenu",
      "def over(self, itemID, *a, **k):",
      "    return mid(self, itemID, *a, **k) + ['O']",
      "MenuSvc.CelestialMenu = over",
      "o2 = deliver(rows, spaceMenu=True, neocom=True)",
      "menu = MenuSvc().CelestialMenu(900, None, rock)",
      "entry = menu[4]",
      "out['two'] = [menu[:4], len(menu), entry[0], [e[0] if e else e for e in entry[1]], list(NEOSVC.log),",
      "              len(NEOSVC.ext), NEOSVC.ext[0] is _sw_state()['neocom']]",
      "entry[1][0][1]()",
      "drain()",
      "out['cmd'] = calls[-1] if calls[-1][0] == 'Command' else [c for c in calls if c[0] == 'Command']",
      "o3 = deliver(rows, spaceMenu=False)",
      "out['off'] = [MenuSvc().CelestialMenu(900, slimItem=rock), NEOSVC.ext, NEOSVC.log[-1]]",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.two, [["A", "U", "O", null], 5, "Ship Wing",
      ["Mine - All", null, "Mine - S1", "Mine - S2"], ["reg", "unreg", "reg"], 1, true]);
    assert.deepStrictEqual(out.cmd, ["Command", [1, 2], "mine", 900, "space"]);
    assert.deepStrictEqual(out.off, [["A", "U", "O"], [], "unreg"], "spaceMenu and neocom off");
  });

  test("CD26 space menu verbs: rock or gas -> Mine, NPC -> Attack, wreck -> Salvage via press('target_menu'), "
    + "own copy -> its card menu, container or pilot -> no entry, menuMaxNames names; a refusal is told; a list, "
    + "None or 0 itemID never matches a bay copy; CONCORD and player ships get no Attack, outlaw pilot ships do", () => {
    const out = cardsRun([
      ...spaceFakes,
      "rows = [ship(1, ['return', 'mine', 'attack', 'salvage']), ship(2, ['return', 'attack']),",
      "        ship(3, ['launch'], state='IN_BAY', entityID=None)]",
      "o = deliver(rows, spaceMenu=True, menuMaxNames=1)",
      "c = o.cards",
      "def run(item_id, item, path):",
      "    n = len(calls)",
      "    ok = c.press('target_menu', itemID=item_id, item=item, path=path)",
      "    drain()",
      "    return [ok] + [x for x in calls[n:] if x[0] == 'Command']",
      "out['rock'] = run(900, rock, 'Ship Wing/Mine - All')",
      "out['gas'] = run(901, Slim(categoryID=2, groupID=711), 'Ship Wing/Mine - S1')",
      "out['npc'] = run(902, Slim(categoryID=11, groupID=1), 'Ship Wing/Attack - All')",
      "out['npcShip'] = run(903, Slim(categoryID=6, groupID=25), 'Ship Wing/Attack - S1')",
      "out['wreck'] = run(904, Slim(categoryID=2, groupID=186), 'Ship Wing/Salvage - S1')",
      "out['names'] = _sw_menu_labels(o.space_entries(902, Slim(categoryID=11)))",
      "card = _sw_menu_labels(_sw_card_menu(rows[0], rows, set()))",
      "out['own'] = [_sw_menu_labels(o.space_entries(7001, None)) == card,",
      "              _sw_menu_labels(o.space_entries(1, None)) == card, card[0][0]]",
      "out['none'] = [o.space_entries(905, Slim(categoryID=2, groupID=12)),",
      "               o.space_entries(906, Slim(categoryID=6, groupID=25, charID=5)), o.space_entries(907, None)]",
      "out['ids'] = [o.space_entries(i, rock) for i in ([(900, None, rock)], None, 0, -5, True, '900')]",
      "out['protected'] = [o.space_entries(909, Slim(categoryID=11, ownerID=1000125)),",
      "                    o.space_entries(910, Slim(categoryID=11, ownerID=1000123, factionID=500006)),",
      "                    _sw_menu_labels(o.space_entries(911, Slim(categoryID=11, ownerID=98000001)))[0],",
      "                    _sw_menu_labels(o.space_entries(912, Slim(categoryID=11, ownerID=1000123)))[0]]",
      "out['pilots'] = [_sw_menu_labels(o.space_entries(913, Slim(categoryID=6, groupID=25, charID=5,",
      "                                                           securityStatus=-10.0)))[0],",
      "                 _sw_menu_labels(o.space_entries(914, Slim(categoryID=6, groupID=25, charID=5,",
      "                                                           securityStatus=-5)))[0],",
      "                 o.space_entries(915, Slim(categoryID=6, groupID=25, charID=5, securityStatus=-4.9)),",
      "                 o.space_entries(916, Slim(categoryID=6, groupID=25, charID=5, securityStatus=None))]",
      "def refuse(self, ids, verb, target, origin):",
      "    calls.append(['Command', list(ids), verb, target, origin])",
      "    return {'v': WIRE, 'ok': False, 'results': [{'shipItemID': i, 'ok': False, 'reason': 'TARGET_INVALID'}",
      "                                               for i in ids]}",
      "Svc.Command = refuse",
      "out['refused'] = run(908, rock, 'Ship Wing/Mine - All') + [said[-1]]",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.rock, [true, ["Command", [1], "mine", 900, "space"]]);
    assert.deepStrictEqual(out.gas, [true, ["Command", [1], "mine", 901, "space"]]);
    assert.deepStrictEqual(out.npc, [true, ["Command", [1, 2], "attack", 902, "space"]]);
    assert.deepStrictEqual(out.npcShip, [true, ["Command", [1], "attack", 903, "space"]]);
    assert.deepStrictEqual(out.wreck, [true, ["Command", [1], "salvage", 904, "space"]]);
    assert.deepStrictEqual(out.names, ["Attack - All", null, "Attack - S1"], "menuMaxNames 1");
    assert.deepStrictEqual(out.own, [true, true, "All"], "own copy by entityID or shipItemID = the card menu");
    assert.deepStrictEqual(out.none, [[], [], []], "container, pilot ship, unknown object: no entry");
    assert.deepStrictEqual(out.ids, [[], [], [], [], [], []], "not one positive itemID: no entry, no bay copy menu");
    assert.deepStrictEqual(out.protected, [[], [], "Attack - All", "Attack - All"], "CONCORD: no attack; NPC of a custom corp (id >= 98000000) and NPC corp: attack");
    assert.deepStrictEqual(out.pilots, ["Attack - All", "Attack - All", [], []],
      "pilot ship: attack only at outlaw security status (<= -5)");
    assert.deepStrictEqual(out.refused, [true, ["Command", [1], "mine", 908, "space"], "Ship Wing: bad target"]);
  });

  test("CD27 space menu shape: a result with entrylist gets the entry there; another type gets no entry and one "
    + "ui.menu.shape event with the type name", () => {
    const out = cardsRun([
      ...spaceFakes,
      "class Menu(object):",
      "    def __init__(self):",
      "        self.entrylist = ['A']",
      "class Shaped(object):",
      "    shape = 'obj'",
      "    def CelestialMenu(self, itemID, *a, **k):",
      "        return Menu() if Shaped.shape == 'obj' else ('A',)",
      "fake('eve.client.script.ui.services.menusvc', MenuSvc=Shaped)",
      "o = deliver([ship(1, ['mine'])], spaceMenu=True)",
      "m = Shaped().CelestialMenu(900, slimItem=rock)",
      "drain()",
      "out['obj'] = [m.entrylist[:2], m.entrylist[2][0], 'ui.menu.shape.entrylist=1' in reported()]",
      "Shaped.shape = 'tuple'",
      "t = Shaped().CelestialMenu(900, slimItem=rock)",
      "Shaped().CelestialMenu(900, slimItem=rock)",
      "drain()",
      "out['other'] = [list(t), [i for i in reported() if i.startswith('ui.menu.shape=')]]",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.obj, [["A", null], "Ship Wing", true]);
    assert.deepStrictEqual(out.other, [["A"], ["ui.menu.shape=0:tuple"]]);
  });

  test("CD28 Neocom: no fixedButtonDataRoot = register without a rebuild, with it = one rebuild, a failing rebuild "
    + "= ui.neocom.rebuild event and the button stays; the button opens the window through GetState and closes it; "
    + "neocom off = no registration; PROBE names the menu and Neocom classes", () => {
    const out = cardsRun([
      ...spaceFakes,
      "rows = [ship(1, ['return'])]",
      "o = deliver(rows, neocom=True)",
      "out['plain'] = [list(NEOSVC.log), NEOSVC.rebuilt]",
      "NEOSVC.fixedButtonDataRoot = object()",
      "o = deliver(rows, neocom=True)",
      "out['root'] = [list(NEOSVC.log), NEOSVC.rebuilt, len(NEOSVC.ext)]",
      "NEOSVC.fail = True",
      "o = deliver(rows, neocom=True)",
      "drain()",
      "ext = NEOSVC.ext[0]",
      "out['fail'] = [len(NEOSVC.ext), ext is _sw_state()['neocom'], 'ui.neocom.rebuild=0:RuntimeError' in reported()]",
      "data = ext.create_button_data('P')",
      "out['data'] = [data.kw['btnID'], data.kw['wndCls'].default_windowID, data.kw['label'], data.kw['iconPath'],",
      "               data.kw['isRemovable'], data.kw['isDraggable'], data.kw['parent'], data.kw['btnType'],",
      "               ext.is_visible, ext.on_visible_changed.name]",
      "btn = BYID['shipwing']()",
      "n = gets()",
      "btn.OnClickCommand()",
      "drain()",
      "out['open'] = [gets() - n, o.window.is_open(), type(o.window.win) is data.kw['wndCls']]",
      "btn.OnClickCommand()",
      "drain()",
      "out['again'] = [BtnWin.clicks, o.window.is_open()]",
      "BtnWin.boom = True",
      "btn.OnClickCommand()",
      "drain()",
      "out['close'] = o.window.is_open()",
      "NEOSVC.log = []",
      "o = deliver(rows)",
      "out['off'] = [list(NEOSVC.log), list(NEOSVC.ext), _sw_state()['neocom']]",
      "NEOSVC.log = []",
      "o = deliver(rows)",
      "out['off2'] = NEOSVC.log",
      "out['probe'] = [i for i in o.probe() if i.startswith('neocom.') or i.startswith('menu.')]",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.plain, [["reg"], 0]);
    assert.deepStrictEqual(out.root, [["reg", "unreg", "reg"], 1, 1]);
    assert.deepStrictEqual(out.fail, [1, true, true]);
    assert.deepStrictEqual(out.data, ["shipwing", "shipWingWindow2", "Ship Wing",
      "res:/UI/Texture/WindowIcons/fleet.png", false, false, "P", 0, true, "on_visible_changed"]);
    assert.deepStrictEqual(out.open, [1, true, true], "closed window: GetState, then the window opens");
    assert.deepStrictEqual(out.again, [[1], true], "open window: the class default click");
    assert.strictEqual(out.close, false, "a failing default click closes the window");
    assert.deepStrictEqual(out.off, [["unreg"], [], null], "neocom off: the old button is unregistered");
    assert.deepStrictEqual(out.off2, [], "neocom off and no old button: no call");
    assert.deepStrictEqual(out.probe, ["menu.svc=1", "neocom.ext=1", "neocom.btn=1", "neocom.cls=1",
      "neocom.const=1", "neocom.map=1"]);
  });

  test("CD31 patch retries end: a missing Neocom class or a failing Register gives up after the menu limit with one "
    + "ui.patch.neocom event; a stopped neocom service is waited for with its own limit; a late service registers", () => {
    const out = cardsRun([
      ...spaceFakes,
      "sleeps = [0]",
      "class Count(object):",
      "    def SleepWallclock(self, ms):",
      "        sleeps[0] += 1",
      "Pyos.synchro = Count()",
      "rows = [ship(1, ['return'])]",
      "def events():",
      "    return [i for i in reported() if i.startswith('ui.patch.')]",
      "def case(prepare):",
      "    del calls[:]",
      "    sleeps[0] = 0",
      "    prepare()",
      "    o = deliver(rows, neocom=True)",
      "    return [events(), sleeps[0], _sw_state()['patches'].get('running'), len(NEOSVC.ext)]",
      "def no_class():",
      "    fake(Ext.__module__)",
      "out['noClass'] = case(no_class)",
      "fake(Ext.__module__, FixedButtonExtension=Ext, signals=fake('signals', Signal=Signal))",
      "def bad_register():",
      "    def boom(e):",
      "        raise RuntimeError()",
      "    NEOSVC.RegisterFixedButtonExtension = boom",
      "out['register'] = case(bad_register)",
      "del NEOSVC.RegisterFixedButtonExtension",
      "def stopped():",
      "    SM.IsServiceRunning = lambda self, name: False",
      "out['stopped'] = case(stopped)",
      "asks = [0]",
      "def late_service(self, name):",
      "    asks[0] += 1",
      "    return asks[0] > 4",
      "def late():",
      "    SM.IsServiceRunning = late_service",
      "out['late'] = case(late)",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.noClass, [["ui.patch.neocom=0:NoClass"], 89, false, 0]);
    assert.deepStrictEqual(out.register, [["ui.patch.neocom=0:RuntimeError"], 89, false, 0]);
    assert.deepStrictEqual(out.stopped, [["ui.patch.neocom=0:NotRunning"], 299, false, 0]);
    assert.deepStrictEqual(out.late, [[], 4, false, 1]);
  });

  test("CD35 Neocom node: closing the window keeps the fixed node; after a reset extension list the next connect "
    + "registers a fresh button without unregistering the lost one; without an extension list the old one is "
    + "unregistered", () => {
    const out = cardsRun([
      ...spaceFakes,
      "class Kid(object):",
      "    def __init__(self, parent):",
      "        self.parent = parent; parent.children.append(self)",
      "    def Remove(self):",
      "        self.parent.children.remove(self); self.parent = None",
      "class Root(object):",
      "    def __init__(self):",
      "        self.children = []",
      "def node_remove(self):",
      "    if self.kw['parent'] is not None:",
      "        self.kw['parent'].children.remove(self)",
      "    self.kw['parent'] = None",
      "def node_window(self, wndInstanceID):",
      "    for c in list(self.children):",
      "        c.Remove()",
      "    self.Remove()",
      "Node.children = property(lambda self: self.__dict__.setdefault('kids', []))",
      "Node.Remove = node_remove",
      "Node.SetClosed = lambda self: setattr(self, 'closed', True)",
      "Node.RemoveChildWindow = node_window",
      "def reconnect():",
      "    del calls[:]",
      "    del NEOSVC.log[:]",
      "    o.connected(o.generation)",
      "    drain()",
      "    return [list(NEOSVC.log), len(NEOSVC.ext), NEOSVC.ext[0] is _sw_state()['neocom'], NEOSVC.ext[0] is not old,",
      "            [i for i in reported() if i.startswith('ui.neocom')]]",
      "rows = [ship(1, ['return'])]",
      "NEOSVC._fixedButtonExtensions = NEOSVC.ext",
      "o = deliver(rows, neocom=True)",
      "root = Root()",
      "data = NEOSVC.ext[0].create_button_data(root)",
      "root.children.append(data)",
      "Kid(data)",
      "data.RemoveChildWindow(7)",
      "out['close'] = [data.kw['parent'] is root, data in root.children, len(data.children), data.closed]",
      "old = NEOSVC.ext[0]",
      "del NEOSVC.ext[:]",
      "out['reset'] = reconnect()",
      "old = NEOSVC.ext[0]",
      "del NEOSVC._fixedButtonExtensions",
      "out['bare'] = reconnect()",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.close, [true, true, 0, true], "closing the window keeps the fixed node");
    assert.deepStrictEqual(out.reset, [["reg"], 1, true, true, []], "a lost extension is not unregistered");
    assert.deepStrictEqual(out.bare, [["unreg", "reg"], 1, true, true, []], "no extension list: old unregistered");
  });

  test("CD35b Neocom watch: one watcher per generation; it polls without a try limit, re-registers the button once "
    + "after the extension list is cleared, never unregisters the lost one, and ends on a generation change", () => {
    const out = cardsRun([
      ...spaceFakes,
      "class Stop(BaseException):",
      "    pass",
      "budget = [0]",
      "class Budget(object):",
      "    def SleepWallclock(self, ms):",
      "        sleeps.append(ms)",
      "        budget[0] -= 1",
      "        if budget[0] < 0:",
      "            raise Stop()",
      "def spin(n):",
      "    budget[0] = n",
      "    f, a = WATCHES[-1]",
      "    try:",
      "        f(*a)",
      "    except Stop:",
      "        return 'running'",
      "    return 'ended'",
      "rows = [ship(1, ['return'])]",
      "NEOSVC._fixedButtonExtensions = NEOSVC.ext",
      "o = deliver(rows, neocom=True)",
      "o.connected(o.generation)",
      "drain()",
      "out['watchers'] = len(WATCHES)",
      "Pyos.synchro = Budget()",
      "del sleeps[:]",
      "del NEOSVC.log[:]",
      "out['idle'] = [spin(_SW_PATCH_WAIT_TRIES + 10), list(NEOSVC.log), set(sleeps) == set([_SW_NEO_WATCH_MS])]",
      "old = NEOSVC.ext[0]",
      "del NEOSVC.ext[:]",
      "out['lost'] = [spin(3), list(NEOSVC.log), len(NEOSVC.ext), NEOSVC.ext[0] is _sw_state()['neocom'],",
      "               NEOSVC.ext[0] is not old, [i for i in reported() if i.startswith('ui.neocom')]]",
      "_sw_state()['generation'] += 1",
      "out['gen'] = [spin(5), budget[0]]",
    ]);
    if (!out) return;
    assert.strictEqual(out.watchers, 1, "a second connect in the same generation starts no second watcher");
    assert.deepStrictEqual(out.idle, ["running", [], true], "button present: no calls, no try limit");
    assert.deepStrictEqual(out.lost, ["running", ["reg"], 1, true, true, []], "cleared list: one fresh button");
    assert.deepStrictEqual(out.gen, ["ended", 5], "generation change ends the watcher before it sleeps");
  });

  test("CD29 card poll and session: a ship/system/dock change = one GetState, no change = none; the card loop "
    + "polls every cardsPollMs only with a shown row and a push resets the count", () => {
    const out = cardsRun([
      ...spaceFakes,
      "class Stop(BaseException):",
      "    pass",
      "budget = [0]",
      "class Sync2(object):",
      "    def SleepWallclock(self, ms):",
      "        budget[0] -= 1",
      "        if budget[0] < 0:",
      "            raise Stop()",
      "def spin(n):",
      "    budget[0] = n",
      "    f, a = LOOPS[-1]",
      "    try:",
      "        f(*a)",
      "    except Stop:",
      "        pass",
      "rows = [ship(1, ['return'])]",
      "o = deliver(rows, cardsPollMs=5000, cardsRefreshMs=500)",
      "n = gets()",
      "o.OnSessionChanged(False, None, {})",
      "drain()",
      "out['same'] = gets() - n",
      "o.session.shipid = 101",
      "o.OnSessionChanged(False, None, {'shipid': (100, 101)})",
      "drain()",
      "o.session.stationid = 60000004",
      "o.OnSessionChanged(False, None, {'stationid': (None, 60000004)})",
      "drain()",
      "out['moved'] = gets() - n",
      "o.session.stationid = None",
      "o.OnSessionChanged()",
      "drain()",
      "Pyos.synchro = Sync2()",
      "n = gets()",
      "spin(9)",
      "out['poll'] = [gets() - n]",
      "spin(1)",
      "out['poll'] += [gets() - n, o.cards.waited]",
      "drain()",
      "spin(9)",
      "o.OnShipWingState(STATES[-1])",
      "drain()",
      "spin(1)",
      "out['push'] = [gets() - n, o.cards.waited]",
      "loops = len(LOOPS)",
      "o.session.solarsystemid = None",
      "o.OnShipWingState(STATES[-1])",
      "drain()",
      "out['hidden'] = [o.cards.row is None, len(LOOPS) - loops]",
    ]);
    if (!out) return;
    assert.strictEqual(out.same, 0, "no place change: no GetState");
    assert.strictEqual(out.moved, 2, "ship change and dock change: one GetState each");
    assert.deepStrictEqual(out.poll, [0, 1, 0], "4.5 s: none; 5 s: one GetState, the count restarts");
    assert.deepStrictEqual(out.push, [1, 500], "a push resets the count");
    assert.deepStrictEqual(out.hidden, [true, 0], "no shown row: no card loop, no poll");
  });

  test("CD30 cards after review: texts load at login and rebuild the row; a failing arc class falls to the next "
    + "mode; maxShips and busy are told; a narrow row stacks more rows; a late HUD is waited for "
    + "without the hudButtons event", () => {
    const out = cardsRun([
      ...spaceFakes,
      "TEXTS['client.wing.text.launchAll'] = 'Alle starten'",
      "rows = [ship(1, ['return', 'launch']), ship(2, ['return', 'launch']), ship(3, ['return'])]",
      "o = deliver(rows, maxShips=1)",
      "labels = [k.kw.get('label') for k in live()[0].children[0].children]",
      "out['texts'] = [len(live()), 'Alle starten' in labels[0]]",
      "c = o.cards",
      "c.press('launch_all')",
      "drain()",
      "out['cap'] = [[x for x in calls if x[0] == 'Command'][-1], said[-1]]",
      "c.busy = True",
      "out['busy'] = [c.press('return_all'), said[-1]]",
      "c.busy = False",
      "class Boom(Ctl):",
      "    end = 1.0",
      "    def __init__(self, **kw):",
      "        raise TypeError()",
      "    def AddPoints(self, points, color):",
      "        pass",
      "fake('carbonui.primitives.vectorlinetrace', VectorLineTrace=Boom)",
      "o = deliver(rows)",
      "drain()",
      "out['arc'] = [o.cards.mode, o.cards.off, len(live()), 'ui.cards.arc.trace=0:TypeError' in reported()]",
      "shipui.hudButtons.left = 100",
      "o = deliver(rows)",
      "row = o.cards.row",
      "out['room'] = [len(o.cards.cards), row.left, [k.kw.get('label') for k in row.children[0].children][-1]]",
      "buttons = shipui.hudButtons",
      "shipui.hudButtons = None",
      "waits = [0]",
      "class Sync3(object):",
      "    def SleepWallclock(self, ms):",
      "        waits[0] += 1",
      "        if waits[0] == 3:",
      "            shipui.hudButtons = buttons",
      "Pyos.synchro = Sync3()",
      "o = deliver(rows)",
      "drain()",
      "out['late'] = [waits[0], o.cards.row is not None, 'ui.cards.shipui=0:hudButtons' in reported()]",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.texts, [1, true], "the translated label without opening the window");
    assert.deepStrictEqual(out.cap, [["Command", [1], "launch", null, "card"], "Ship Wing: 1 more not sent"]);
    assert.deepStrictEqual(out.busy, [false, "Ship Wing: busy"]);
    assert.deepStrictEqual(out.arc, ["text", null, 1, true], "trace failed to build: text mode, the row is shown");
    assert.deepStrictEqual(out.room, [3, 0, "Win"], "one card per row fits: three rows, left clamped to 0, no +N");
    assert.deepStrictEqual(out.late, [3, true, false], "HUD came on the third try: row, no event");
  });

  test("CD32 card row orders: a 2x3 grid Go Bk / Mn Fol / Atk Slv right of the Win column, only the verbs of the "
    + "snapshot; every order and Launch all reach the hidden cards too; a whole refusal and nothing to do are told; "
    + "buttonsSide left keeps the old layout", () => {
    const out = cardsRun([
      ...spaceFakes,
      "ALL = ['launch', 'return', 'mine', 'hold', 'attack', 'salvage']",
      "VERBS = list(ALL)",
      "_snap = snap",
      "def snap(ships, **ui):",
      "    s = _snap(ships, **ui)",
      "    s['verbs'] = list(VERBS)",
      "    return s",
      "def grid(row):",
      "    return [[[b.kw.get('label') for b in spot.children] for spot in line.children]",
      "            for line in row.children[1].children]",
      "def hints(row):",
      "    return [getattr(b, 'hint', None) for line in row.children[1].children for spot in line.children",
      "            for b in spot.children]",
      "def commands():",
      "    return [x for x in calls if x[0] == 'Command']",
      "rows = [ship(1, ['return', 'attack']), ship(2, ['return', 'attack', 'salvage'])]",
      "o = deliver(rows, cardOrders=True, orderCellW=40)",
      "row = live()[0]",
      "out['right'] = [len(live()), grid(row), hints(row), row.width, [k.left for k in row.children[2:]],",
      "                row.children[0].left, row.children[1].left, row.left + row.width]",
      "o = deliver(rows, cardOrders=True, orderCellW=40, buttonsSide='left')",
      "row = live()[0]",
      "out['left'] = [row.width, row.children[0].left, row.children[1].left, [k.left for k in row.children[2:]]]",
      "wide = [ship(1, ['return', 'attack']), ship(2, ['return', 'attack']), ship(3, ['return', 'attack']),",
      "        ship(4, ['launch'], state='IN_BAY', entityID=None), ship(5, ['launch'], state='IN_BAY', entityID=None)]",
      "shipui.hudButtons.left = 300",
      "o = deliver(wide, cardOrders=True, orderCellW=40)",
      "c = o.cards",
      "out['hidden'] = [len(c.cards), c.press('order', verb='attack')]",
      "drain()",
      "c.press('launch_all')",
      "drain()",
      "out['hiddenCalls'] = commands()[-2:]",
      "shipui.hudButtons.left = 900",
      "VERBS = ['launch', 'return']",
      "o = deliver(rows, cardOrders=True, orderCellW=40)",
      "out['few'] = grid(live()[0])",
      "out['column'] = [b.kw.get('label') for b in live()[0].children[0].children]",
      "o = deliver(rows)",
      "out['off'] = [len(live()[0].children), len(o.cards.cards)]",
      "out['plain'] = [b.kw.get('label') for b in live()[0].children[0].children]",
      "VERBS = list(ALL)",
      "o = deliver(rows, cardOrders=True, orderCellW=40)",
      "c = o.cards",
      "_cmd = Svc.Command",
      "Svc.Command = lambda self, ids, verb, target, origin: {'v': WIRE, 'ok': False, 'reason': 'NOT_IN_SPACE'}",
      "c.press('order', verb='return')",
      "drain()",
      "out['refused'] = said[-1]",
      "Svc.Command = _cmd",
      "n = len(commands())",
      "c.press('order', verb='mine')",
      "drain()",
      "out['nothing'] = [said[-1], len(commands()) - n]",
    ]);
    if (!out) return;
    const [count, cells, hints, width, cardLefts, boxLeft, gridLeft, rightEdge] = out.right;
    assert.strictEqual(count, 1);
    const labels = cells.map((line) => line.map((spot) => spot.join("")));
    const want = [["Go", "Bk"], ["Mn", "Fol"], ["Atk", "Slv"]];
    assert.strictEqual(labels.length, 3);
    labels.forEach((line, i) => line.forEach((label, j) => assert.ok(label.includes(want[i][j]), label)));
    assert.deepStrictEqual(hints, ["Launch", "Return to bay", "Mine", "Follow", "Attack", "Salvage"]);
    assert.deepStrictEqual(out.column, ["Win"], "with the order grid the column has no Launch all / Return all");
    assert.deepStrictEqual(out.plain.map((t) => t.replace(/<[^>]*>/g, "")), ["Launch all", "Return all", "Win"],
      "no order grid: the column keeps both");
    assert.deepStrictEqual([width, cardLefts, boxLeft, gridLeft, rightEdge],
      [2 * 100 + 72 + 4 + 84, [0, 100], 200, 276, 900 - 4], "right side: cards, buttons, grid at the HUD");
    assert.deepStrictEqual(out.left, [360, 0, 76, [164, 264]], "left side: buttons, grid, cards");
    assert.deepStrictEqual(out.hidden, [3, true], "one card per row: every flying copy gets a card");
    assert.deepStrictEqual(out.hiddenCalls, [["Command", [1, 2, 3], "attack", 555, "card"],
      ["Command", [4, 5], "launch", null, "card"]], "hidden cards get the order");
    assert.strictEqual(out.few.length, 3);
    assert.deepStrictEqual(out.few.map((line) => line.map((spot) => spot.length)), [[1, 1], [0, 0], [0, 0]],
      "only the snapshot verbs get a button, the grid keeps its cells");
    assert.deepStrictEqual(out.off, [3, 2], "no cardOrders: the box and the cards only");
    assert.ok(out.refused.includes("you are docked"), out.refused);
    assert.ok(out.nothing[0].includes("nothing to do"), out.nothing[0]);
    assert.strictEqual(out.nothing[1], 0, "nothing to do sends no Command");
  });

  test("CD33 card rows: every flying copy gets a card, cardsPerRow per row and further rows above, the buttons "
    + "stay at the bottom row; bay rows only fill open rows; cost grows linearly and a quiet redraw paints nothing; "
    + "fewer copies rebuild one row", () => {
    const out = cardsRun([
      ...spaceFakes,
      "_snap = snap",
      "def snap(ships, **ui):",
      "    s = _snap(ships, **ui)",
      "    s['verbs'] = ['launch', 'return', 'mine', 'hold', 'attack', 'salvage']",
      "    return s",
      "def fleet(n, start=1):",
      "    return [ship(i, ['return']) for i in range(start, start + n)]",
      "def bay(n, start):",
      "    return [ship(i, ['launch'], state='IN_BAY', entityID=None) for i in range(start, start + n)]",
      "def shape(o):",
      "    c = o.cards",
      "    row = c.row",
      "    box = row.children[0]",
      "    cards = [rec['labels'][0].kw['parent'] for rec in c.cards]",
      "    labels = [k.kw.get('label') or '' for k in box.children]",
      "    return {'n': len(c.cards), 'rows': c.describe()['rows'], 'tops': [k.top for k in cards],",
      "            'lefts': [k.left for k in cards], 'height': row.height, 'box': [box.left, box.top],",
      "            'grid': row.children[1].top if len(row.children) > len(cards) + 1 else None,",
      "            'more': [t for t in labels if 'more' in t], 'bottom': row.top + row.height,",
      "            'hud': shipui.hudButtons.top + shipui.hudButtons.height,",
      "            'ids': [rec['id'] for rec in c.cards], 'live': len(live())}",
      "shipui.hudButtons.left = 2000",
      "out['wide'] = shape(deliver(fleet(23), cardOrders=True, orderCellW=40))",
      "out['four'] = shape(deliver(fleet(23), cardOrders=True, orderCellW=40, cardsPerRow=4, buttonsSide='left'))",
      "out['mixed'] = shape(deliver(fleet(2) + bay(5, 3), cardsPerRow=4))",
      "out['bayOnly'] = shape(deliver(bay(5, 1), cardsPerRow=4))",
      "shipui.hudButtons.left = 100",
      "out['narrow'] = shape(deliver(fleet(3)))",
      "shipui.hudButtons.left = 2000",
      "class Xf(Ctl):",
      "    rotation = 0.0",
      "fake('carbonui.primitives.transform', Transform=Xf)",
      "def cost(n):",
      "    before = made[0]",
      "    deliver(fleet(n), arcMode='segments', arcSegments=12)",
      "    return made[0] - before",
      "one, two, many = cost(1), cost(2), cost(30)",      "o = deliver(fleet(30), arcMode='segments', arcSegments=12)",
      "o.cards.draw()",
      "painted = [0, 0]",
      "def _count_text(label, text):",
      "    painted[0] += 1",
      "o.window.set_text = _count_text",
      "def _count_tint(*a):",
      "    painted[1] += 1",
      "_sw_tint = _count_tint",
      "o.cards.draw()",
      "out['cost'] = [one, two, many, o.cards.mode, painted]",
      "o = deliver(fleet(12))",
      "first = o.cards.describe()['rows']",
      "STATES.append(snap(fleet(9)))",
      "o.take_state(STATES[-1])",
      "drain()",
      "out['rebuild'] = [first, len(live()), len(o.cards.cards), o.cards.describe()['rows']]",
    ]);
    if (!out) return;
    const pitch = 142 + 4;
    const w = out.wide;
    assert.deepStrictEqual([w.n, w.rows, w.height], [23, 3, 3 * 142 + 2 * 4]);
    assert.deepStrictEqual(w.tops, [...Array(10).fill(2 * pitch), ...Array(10).fill(pitch), 0, 0, 0]);
    assert.deepStrictEqual(w.lefts.slice(20), w.lefts.slice(0, 3), "the top row starts at the left column");
    assert.deepStrictEqual([w.box, w.grid], [[10 * 100, 2 * pitch], 2 * pitch]);
    assert.deepStrictEqual([w.more, w.bottom], [[], w.hud], "no +N, the bottom row sits on the HUD buttons");
    const f = out.four;
    assert.deepStrictEqual([f.n, f.rows, f.tops.slice(0, 4), f.box, f.bottom],
      [23, 6, Array(4).fill(5 * pitch), [0, 5 * pitch], f.hud]);
    assert.strictEqual(f.lefts[0], 72 + 4 + 84 + 4, "buttons left: cards start after the block");
    assert.deepStrictEqual([out.mixed.ids, out.mixed.rows], [[1, 2, 3, 4], 1], "bay rows only fill the open row");
    assert.deepStrictEqual([out.bayOnly.ids, out.bayOnly.rows], [[1, 2, 3, 4], 1], "nothing flies: one row of bay");
    assert.deepStrictEqual([out.narrow.n, out.narrow.rows, out.narrow.more], [3, 3, []], "one card per row");
    const [one, two, many, mode, painted] = out.cost;
    assert.strictEqual(mode, "segments");
    assert.strictEqual(many - one, 29 * (two - one), `linear build cost: ${one} ${two} ${many}`);
    assert.deepStrictEqual(painted, [0, 0], "a redraw without changes sets no text and no tint");
    assert.deepStrictEqual(out.rebuild, [2, 1, 9, 1], "12 -> 9 copies: one live row with 9 cards");
  });

  test("CD34 card drone line: Dr out/max under the distance from the window source, ? without a known max, empty "
    + "without drones, without data or out of ACTIVE; a new state redraws it without a rebuild and without the "
    + "window", () => {
    const out = cardsRun([
      ...spaceFakes,
      "def drones(**d):",
      "    return dict({'mode': 'auto'}, **d)",
      "rows = [ship(1, ['return'], drones=drones(out=2, max=5)), ship(2, ['return'], drones=drones(out=1, max=None)),",
      "        ship(3, ['return'], drones=drones(out=0, max=0)), ship(4, ['return'], drones=drones(out=0, max=None)),",
      "        ship(5, ['return']), ship(6, ['launch'], state='IN_BAY', entityID=None, drones=drones(out=1, max=2))]",
      "o = deliver(rows)",
      "o.cards.draw()",
      "c = o.cards",
      "out['lines'] = [card['drones'] for card in c.describe()['cards']]",
      "out['top'] = [c.cards[0]['labels'][3].top, len(c.cards[0]['labels'])]",
      "row = c.row",
      "rows[0] = ship(1, ['return'], drones=drones(out=3, max=5))",
      "STATES.append(snap(rows))",
      "o.take_state(STATES[-1])",
      "drain()",
      "c.draw()",
      "out['after'] = [c.describe()['cards'][0]['drones'], c.row is row, o.window.is_open()]",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.lines, ["Dr 2/5", "Dr 1/?", "", "", "", ""]);
    assert.deepStrictEqual(out.top, [86 + 6 + 3 * 12, 4], "the fourth line under the distance");
    assert.deepStrictEqual(out.after, ["Dr 3/5", true, false], "no rebuild, the window stays closed");
  });

  const wingCards = [
    ...spaceFakes,
    "WS = [None]",
    "LIMIT = [4, 1]",
    "SETS = [{'id': 'w1', 'name': 'Alpha', 'n': 2}, {'id': 'w2', 'name': 'Beta', 'n': 2}]",
    "_snap = snap",
    "def snap(ships, **ui):",
    "    s = _snap(ships, **ui)",
    "    s['limit'], s['deployed'] = LIMIT",
    "    if WS[0] is not None:",
    "        s['wingSets'] = WS[0]",
    "    return s",
    "def ws(active):",
    "    return {'active': active, 'sets': SETS}",
    "def _edit(self, op, set_id, name, ids):",
    "    calls.append(['EditWingSets', op, set_id, name, list(ids)])",
    "    return {'v': WIRE, 'ok': True, 'op': op, 'id': set_id, 'active': set_id, 'flyingOther': 0}",
    "Svc.EditWingSets = _edit",
    "def bay(i, sets):",
    "    return ship(i, ['launch'], state='IN_BAY', entityID=None, sets=sets)",
    "def labels(o):",
    "    return [re.sub('<[^>]*>', '', k.kw.get('label') or '') for k in o.cards.row.children[0].children]",
    "def edits():",
    "    return [x for x in calls if x[0] == 'EditWingSets']",
    "def commands():",
    "    return [x for x in calls if x[0] == 'Command']",
  ];

  test("CD-WC1 card wing filter: an active wing shows every flying copy and its own bay ships, All or no wing data "
    + "shows every row, a new active wing rebuilds one row without old cards", () => {
    const out = cardsRun([
      ...wingCards,
      "rows = [ship(1, ['return'], sets=['w1']), ship(2, ['return']), bay(3, ['w1']), bay(4, ['w1']),",
      "        bay(5, ['w2']), bay(6, ['w2'])]",
      "WS[0] = ws('w1')",
      "o = deliver(rows)",
      "out['w1'] = [[r['id'] for r in o.cards.cards], o.cards.describe()['wing']]",
      "WS[0] = ws('w2')",
      "STATES.append(snap(rows))",
      "o.take_state(STATES[-1])",
      "drain()",
      "out['w2'] = [[r['id'] for r in o.cards.cards], len(live())]",
      "WS[0] = ws(None)",
      "o = deliver(rows)",
      "out['all'] = [[r['id'] for r in o.cards.cards], o.cards.describe()['wing']]",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.w1, [[1, 2, 3, 4], "w1"]);
    assert.deepStrictEqual(out.w2, [[1, 2, 5, 6], 1], "one live row, no cards of the old wing");
    assert.deepStrictEqual(out.all, [[1, 2, 3, 4, 5, 6], null]);
  });

  test("CD-WC2 card wing switch: the first button names the active wing, a click sends use of the next wing and "
    + "after the last one All, the right-click menu lists All and every wing", () => {
    const out = cardsRun([
      ...wingCards,
      "rows = [ship(1, ['return']), bay(3, ['w1']), bay(5, ['w2'])]",
      "WS[0] = ws('w1')",
      "o = deliver(rows)",
      "out['labels'] = labels(o)",
      "o.cards.press('wing_next')",
      "drain()",
      "menu = o.cards.row.children[0].children[0].GetMenu()",
      "out['menu'] = [entry[0] for entry in menu]",
      "WS[0] = ws('w2')",
      "o = deliver(rows)",
      "o.cards.press('wing_next')",
      "drain()",
      "WS[0] = ws(None)",
      "o = deliver(rows)",
      "out['allLabel'] = labels(o)[0]",
      "o.cards.press('wing_next')",
      "drain()",
      "out['edits'] = edits()",
      "out['said'] = len(said)",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.labels, ["Alpha", "Launch all", "Return all", "Win"]);
    assert.deepStrictEqual(out.menu, ["All", "Alpha", "Beta"]);
    assert.strictEqual(out.allLabel, "All");
    assert.deepStrictEqual(out.edits, [["EditWingSets", "use", "w2", null, []],
      ["EditWingSets", "use", null, null, []], ["EditWingSets", "use", "w1", null, []]]);
    assert.ok(out.said >= 3, "every switch is told");
  });

  test("CD-WC3 card launch with an active wing: only members, cut to the free slots with a note naming the rest; "
    + "no free slot -> the LIMIT note without a Command; a wing without ships keeps the button block with 0 cards", () => {
    const out = cardsRun([
      ...wingCards,
      "rows = [bay(3, ['w1']), bay(4, ['w1']), bay(5, ['w1']), bay(6, ['w1']), bay(7, ['w1']), bay(8, ['w2'])]",
      "WS[0] = ws('w1')",
      "LIMIT[:] = [10, 8]",
      "o = deliver(rows)",
      "o.cards.press('launch_all')",
      "drain()",
      "out['cut'] = [commands(), said[-1]]",
      "LIMIT[:] = [10, 10]",
      "o = deliver(rows)",
      "out['full'] = [o.cards.press('launch_all'), len(commands()), said[-1].endswith(_sw_words('LIMIT', _SW_REASON_TEXT))]",
      "SETS.append({'id': 'w3', 'name': 'Gamma', 'n': 0})",
      "WS[0] = ws('w3')",
      "o = deliver(rows)",
      "out['empty'] = [len(live()), len(o.cards.cards), labels(o)]",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.cut[0], [["Command", [3, 4], "launch", null, "card"]]);
    assert.ok(out.cut[1].includes("3 not launched, limit 10"), out.cut[1]);
    assert.deepStrictEqual(out.full, [false, 1, true]);
    assert.deepStrictEqual(out.empty, [1, 0, ["Gamma", "Launch all", "Return all", "Win"]]);
  });

  test("CD-WC4 cards without wing data: the button block and the cards stay as before", () => {
    const out = cardsRun([
      ...wingCards,
      "rows = [ship(1, ['return']), ship(2, ['return']), bay(3, ['w1'])]",
      "o = deliver(rows)",
      "out['plain'] = [labels(o), [r['id'] for r in o.cards.cards], o.cards.describe()['wing']]",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.plain, [["Launch all", "Return all", "Win"], [1, 2, 3], null]);
  });

  test("CD-OB1 wing.py Open button: the probe reports inv.openCargo, the API is OpenShipBay with 'ShipCargo', the "
    + "button needs open is True and skips the host, an API error hides it", () => {
    const text = wingText();
    const cargo = classBlock(text, "_ShipWingCargoWindow");
    const method = (body, name) => {
      const at = body.indexOf(`        def ${name}(`);
      assert.ok(at >= 0, name);
      const next = body.indexOf("\n        def ", at + 1);
      return body.slice(at, next < 0 ? undefined : next);
    };
    assert.deepStrictEqual(table(text, "_SW_OPEN_CARGO"), [["openShipBay",
      "eve.client.script.ui.services.menuSvcExtras.openFunctions", "OpenShipBay"]]);
    assert.ok(/^ {4}_SW_CARGO_INV = 'ShipCargo'$/m.test(text), "_SW_CARGO_INV");
    const probe = method(text, "probe");
    assert.ok(probe.includes("_sw_item('inv.openCargo', None if _sw_pick(_SW_OPEN_CARGO)[1] is not None else "
      + "'Absent')"), "probe item");
    assert.notStrictEqual(parseReportItem("inv.openCargo=0:Absent"), null);
    const on = method(cargo, "open_on");
    assert.ok(on.includes("data.get('open') is True") && on.includes("ship.get('host') is not True")
      && on.includes("ship_id != _sw_int(data.get('hostShipID'))") && on.includes("self.open_ok")
      && on.includes("self.open_fn() is not None"), on);
    const rows = method(cargo, "add_cargo_rows");
    const button = rows.slice(rows.indexOf("if self.open_on(ship):"), rows.indexOf("toggle = self.place("));
    assert.ok(button.startsWith("if self.open_on(ship):") && button.includes("parent=head,")
      && button.includes("label=_sw_f('openHold'), func=self.open_handler(ship_id),")
      && button.includes("align=const.TORIGHT), _SW_BUTTON_HINTS['cargo.open']))"), button);
    assert.ok(/self\.fit\(head, \[toggle\] \+ made, _SW_BUTTON_HEIGHT\)/.test(rows), "the head fits the Open button");
    const hold = method(cargo, "open_hold");
    assert.ok(hold.includes("if generation != self.generation:") && hold.includes("self.open_fn()((_SW_CARGO_INV, "
      + "ship_id))") && hold.includes("_sw_item('ui.cargo', 'open.' + _sw_error_name(error))"), hold);
    assert.ok(new RegExp(String.raw`isinstance\(error, \(AttributeError, TypeError, ImportError\)\):\n\s+`
      + String.raw`self\.open_ok = False\n\s+self\.request_render\(\)`).test(hold), "an API error hides the button");
    assert.ok(method(cargo, "signature").includes("data.get('open')") && method(cargo, "signature")
      .includes("self.open_ok)"), "signature");
  });

  const rowRun = (body) => cardsRun([
    "import copy",
    "closed, texts, builds = [0], [0], [0]",
    "def drop(c):",
    "    for k in c.children:",
    "        closed[0] += 1",
    "        drop(k)",
    "def _flush(self):",
    "    drop(self)",
    "    self.children = []",
    "Ctl.Flush = _flush",
    "_set_text, _build = _ShipWingWindow.set_text, _ShipWingWindow.build",
    "def counted_text(self, label, text):",
    "    texts[0] += 1",
    "    return _set_text(self, label, text)",
    "def counted_build(self, s):",
    "    builds[0] += 1",
    "    return _build(self, s)",
    "_ShipWingWindow.set_text, _ShipWingWindow.build = counted_text, counted_build",
    "def shown(c):",
    "    return getattr(c, 'text', c.kw.get('text'))",
    "def tree(c):",
    "    kw = sorted((k, repr(v)) for k, v in c.kw.items()",
    "                if k not in ('parent', 'func', 'callback', 'text', 'width', 'height', 'checked'))",
    "    return [kw, shown(c), c.width, c.height, getattr(c, 'hint', None), [tree(k) for k in c.children]]",
    "def flat(c):",
    "    return [c] + [x for k in c.children for x in flat(k)]",
    "def fleet():",
    "    verbs = ['return', 'hold', 'attack']",
    "    s = snap([ship(i, list(verbs), task='MINE', engage='off', active=['prop'],",
    "                   drones={'mode': 'auto', 'out': 1, 'max': 5}) for i in (1, 2, 3)], cards=False, activeChars=24)",
    "    s['verbs'] = ['launch', 'return', 'attack']",
    "    s['formation'] = {'current': 'sphere', 'options': ['none', 'sphere']}",
    "    return s",
    "owner = client()",
    "w = owner.window",
    "owner.take_state(fleet())",
    "w.open(owner.state, [])",
    "drain()",
    "rows = lambda: w.body.children[-1].children",
    "def send(edit=None, run=True):",
    "    s = copy.deepcopy(owner.state)",
    "    if edit:",
    "        edit(s)",
    "    n = [builds[0], made[0], closed[0], texts[0]]",
    "    owner.OnShipWingState(s)",
    "    if run:",
    "        drain()",
    "    return [builds[0] - n[0], made[0] - n[1], closed[0] - n[2], texts[0] - n[3]]",
    "def one(**kw):",
    "    return lambda s: s['ships'][1].update(kw)",
    "def same_as_build():",
    "    a = tree(w.body)",
    "    w.build(owner.state)",
    "    return a == tree(w.body)",
    ...body,
  ]);

  test("CD-RU1 window row updates: an identical state touches no control; state, task, target, refusal, name, drone "
    + "count, module list and header change one text each, without build(), new or closed controls; the result equals "
    + "a full build()", () => {
    const out = rowRun([
      "out['same'] = send()",
      "edits = [('task', one(task='ATTACK')), ('target', one(targetName='Rat')), ('refusal', one(refusal='COOLDOWN')),",
      "         ('name', one(name='New')), ('count', one(drones={'mode': 'auto', 'out': 3, 'max': 5})),",
      "         ('active', one(active=['prop', 'web'])), ('deployed', lambda s: s.update(deployed=2)),",
      "         ('limit', lambda s: s.update(limit=7)), ('head', lambda s: s.update(refusal='DOCKED'))]",
      "out['text'] = dict((name, send(edit)) for name, edit in edits)",
      "out['equal'] = same_as_build()",
      "out['again'] = send()",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.same, [0, 0, 0, 0]);
    for (const [name, counts] of Object.entries(out.text)) assert.deepStrictEqual(counts, [0, 0, 0, 1], name);
    assert.strictEqual(out.equal, true, "same controls, texts, sizes and hints as a full build");
    assert.deepStrictEqual(out.again, [0, 0, 0, 0]);
  });

  test("CD-RU2 window row rebuild: other buttons, drone mode, F, a first module or a new ship state rebuild that row "
    + "in its place only; other rows keep their controls; selection, the scroll and the bars stay; the result "
    + "equals a full build()", () => {
    const out = rowRun([
      "w.toggle(2, False)",
      "edits = [('verbs', one(verbs=['return'])), ('drones', one(drones={'mode': 'off', 'out': 0, 'max': 5})),",
      "         ('engage', one(engage='on')), ('noactive', one(active=[])), ('active', one(active=['web'])),",
      "         ('state', one(state='RETURNING'))]",
      "holder, bar = w.body.children[-1], w.body.children[1]",
      "for name, edit in edits:",
      "    boxes, others = list(rows()), flat(rows()[0]) + flat(rows()[2])",
      "    size = len(flat(rows()[1])) - 1",
      "    n = send(edit)",
      "    now = rows()",
      "    select = now[1].children[0].children[0]",
      "    out[name] = [n[0], n[1] == len(flat(now[1])) - 1, n[2] == size, n[3],",
      "                 all(a is b for a, b in zip(boxes, now)) and len(now) == 3,",
      "                 all(a is b for a, b in zip(others, flat(now[0]) + flat(now[2]))), select.kw['checked'],",
      "                 w.body.children[-1] is holder and w.body.children[1] is bar]",
      "def command(self, ids, verb, target):",
      "    calls.append(['Command', list(ids), verb])",
      "    return {'v': WIRE, 'ok': True, 'results': []}",
      "Svc.Command = command",
      "rows()[1].children[1].children[1].children[-1].kw['func']()",
      "drain()",
      "out['calls'] = [c for c in calls if c[0] == 'Command']",
      "out['equal'] = same_as_build()",
    ]);
    if (!out) return;
    for (const name of ["verbs", "drones", "engage", "noactive", "active", "state"]) {
      assert.deepStrictEqual(out[name], [0, true, true, 0, true, true, true, true], name);
    }
    assert.deepStrictEqual(out.calls, [["Command", [2], "return"]], "the button of the rebuilt row sends its command");
    assert.strictEqual(out.equal, true);
  });

  test("CD-RU3 window full build: ship list, order, bar verbs, last drone switch, formation, wings, button colors, "
    + "cargo and request_render() build once; a pending render takes later states without row updates; the compare "
    + "uses the drawn state, not the previous one", () => {
    const out = rowRun([
      "sets = {'active': 'w1', 'sets': [{'id': 'w1', 'name': 'Alpha', 'n': 2}]}",
      "def no_drones(s):",
      "    for x in s['ships']:",
      "        x.pop('drones')",
      "edits = [('order', lambda s: s['ships'].reverse()), ('gone', lambda s: s['ships'].pop()),",
      "         ('verbs', lambda s: s['verbs'].append('mine')), ('drones', no_drones),",
      "         ('formation', lambda s: s['formation'].update(current='none')),",
      "         ('sets', lambda s: s.update(wingSets=sets)), ('limit', lambda s: s.update(limit=9)),",
      "         ('colors', lambda s: s['ui'].update(buttonColors=False)), ('cargo', lambda s: s.update(cargo=True))]",
      "out['full'] = dict((name, send(edit)[0]) for name, edit in edits)",
      "w.request_render()",
      "out['asked'] = send()[0]",
      "n = [builds[0], texts[0]]",
      "w.request_render()",
      "send(one(task='ATTACK'), False)",
      "send(one(task='SALVAGE'), False)",
      "out['pending'] = [builds[0] - n[0], texts[0] - n[1]]",
      "drain()",
      "out['after'] = [builds[0] - n[0], w.rows[owner.state['ships'][1]['shipItemID']][7][0] == ",
      "                w.state_text(owner.state['ships'][1])]",
      "s = copy.deepcopy(owner.state)",
      "s['ships'][1]['task'] = 'MINE'",
      "owner.take_state(s)",
      "out['drawn'] = send()",
    ]);
    if (!out) return;
    for (const [name, count] of Object.entries(out.full)) assert.strictEqual(count, 1, name);
    assert.strictEqual(out.asked, 1);
    assert.deepStrictEqual(out.pending, [0, 0]);
    assert.deepStrictEqual(out.after, [1, true], "one build with the last state");
    assert.deepStrictEqual(out.drawn, [0, 0, 0, 1], "a state taken without a window update is caught up later");
  });

  test("CD-RU4 window row errors: a failing row rebuild, label or HP refresh ends with one full build and an open "
    + "window; without live HP refresh a new target still shows", () => {
    const out = rowRun([
      "_fill = _ShipWingWindow.fill_row",
      "def broken(self, *a):",
      "    _ShipWingWindow.fill_row = _fill",
      "    raise RuntimeError()",
      "_ShipWingWindow.fill_row = broken",
      "out['row'] = [send(one(verbs=['return']))[0], w.is_open(), len(w.rows), 'ui.rows=0:RuntimeError' in reported()]",
      "def broken_text(self, label, text):",
      "    _ShipWingWindow.set_text = _set_text",
      "    raise ValueError()",
      "_ShipWingWindow.set_text = broken_text",
      "out['text'] = [send(one(task='ATTACK'))[0], w.is_open(), 'ui.rows=0:ValueError' in reported()]",
      "w.hp_live = False",
      "out['hp'] = [send(one(targetName='Rat'))[0], 'Rat' in w.rows[2][2], send(one(targetName='Rat2'))[0],",
      "             'Rat2' in w.rows[2][2], send()[0]]",
      "out['equal'] = same_as_build()",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out.row, [1, true, 3, true]);
    assert.deepStrictEqual(out.text, [1, true, true]);
    assert.deepStrictEqual(out.hp, [1, true, 1, true, 0]);
    assert.strictEqual(out.equal, true);
  });

  test("CD-RU5 HUD cards: the same state, a new text or a new ship count of a wing builds no control", () => {
    const out = cardsRun([
      ...wingCards,
      "import copy",
      "WS[0] = ws('w1')",
      "o = deliver([ship(1, ['return'], sets=['w1']), bay(3, ['w1'])])",
      "def send(edit):",
      "    s = copy.deepcopy(o.state)",
      "    edit(s)",
      "    n = made[0]",
      "    o.take_state(s)",
      "    drain()",
      "    return made[0] - n",
      "out['same'] = send(lambda s: None)",
      "out['text'] = send(lambda s: s['ships'][0].update(name='New'))",
      "out['shown'] = o.cards.cards[0]['texts'][0]",
      "out['count'] = send(lambda s: s['wingSets']['sets'][0].update(n=5))",
      "out['name'] = send(lambda s: s['wingSets']['sets'][0].update(name='Gamma')) > 0",
    ]);
    if (!out) return;
    assert.deepStrictEqual(out, { same: 0, text: 0, shown: "New", count: 0, name: true });
  });

  test("CD-RU6 client timings: window builds, row updates and card builds go out as one pf.* report after 65 s, "
    + "items fit the server pattern, nothing drawn = nothing sent, a clock set back does not block it", () => {
    const out = rowRun([
      "class Clock(object):",
      "    t = 5000.0",
      "    def time(self):",
      "        return Clock.t",
      "_sw_time = Clock()",
      "def slow(self, s):",
      "    Clock.t += 0.0412",
      "    return _build(self, s)",
      "_ShipWingWindow.build = slow",
      "def perf():",
      "    found = [c[1] for c in calls if c[0] == 'Report' and c[1][0].startswith('pf.')]",
      "    del calls[:]",
      "    return found",
      "owner.timings = {}",
      "owner.timed_at = _sw_now()",
      "w.request_render()",
      "drain()",
      "w.request_render()",
      "drain()",
      "send(one(task='ATTACK'))",
      "send()",
      "Clock.t += 64",
      "send()",
      "out['early'] = perf()",
      "Clock.t += 1",
      "send()",
      "out['sent'] = perf()",
      "Clock.t += 70",
      "send()",
      "out['idle'] = perf()",
      "send(one(task='MINE'))",
      "Clock.t -= 600",
      "send()",
      "out['back'] = len(perf())",
      "send(lambda s: s['ui'].update(cards=True))",
      "Clock.t += 70",
      "send()",
      "out['cards'] = perf()",
    ]);
    if (!out) return;
    assert.deepStrictEqual([out.early, out.idle, out.back], [[], [], 1]);
    assert.deepStrictEqual(out.sent, [["pf.periodS=65", "pf.win.build=n2:max41.2:sum82.4",
      "pf.win.rows=n1:max0.0:sum0.0"]]);
    assert.strictEqual(out.cards.length, 1);
    assert.deepStrictEqual(out.cards[0].map((item) => item.split("=")[0]).filter((k) => k.startsWith("pf.cards")),
      ["pf.cards.build", "pf.cards.sync"]);
    for (const item of [...out.sent[0], ...out.cards[0]]) assert.ok(PERF_ITEM_RE.test(item), item);
  });

  test("CD-CM1 cargo menu:Open Cargo Hold for an own ship in the bay of the active ship calls OpenShipHangarCargo "
    + "with that ship id; other items, flag off and a CCP entry keep the original; the bay node lists the ship once; "
    + "an error keeps the original menu; missing API -> inv.cargoMenu=0:Absent", () => {
    const text = wingText();
    const block = (name, indent) => {
      const at = text.indexOf(`\n${" ".repeat(indent)}def ${name}(`);
      assert.ok(at >= 0, name);
      const m = new RegExp(`\\n {0,${indent}}\\S`).exec(text.slice(at + 1));
      return text.slice(at + 1, at + 1 + m.index);
    };
    const constant = (name) => {
      const m = new RegExp(`^ {4}${name} = (.+)$`, "m").exec(text);
      assert.ok(m, name);
      return `${name} = ${m[1]}`;
    };
    const dedent = (body, n) => body.split("\n").map((l) => l.slice(Math.min(n, l.length - l.trimStart().length)))
      .join("\n");
    assert.ok(text.includes("('cargoMenu', self.patch_cargo_menu)"), "the patch loop runs the cargo menu patch");
    assert.notStrictEqual(parseReportItem("inv.cargoMenu=0:Absent"), null);
    assert.notStrictEqual(parseReportItem("ui.cargoMenu=0:menu.ValueError"), null);
    const cmd = python();
    if (!cmd) return;
    const consts = ["MAX_REPORT_ITEM_CHARS", "_SW_KEY", "_SW_SHIP_CATEGORY", "_SW_SMB_FLAG", "_SW_CARGO_INV",
      "_SW_HOLD_MENUS", "_SW_HOLD_MENU_PARTS", "_SW_HOLD_MENU_LABEL", "_SW_INV_TREE", "_SW_INV_TREE_PARTS"]
      .map(constant);
    const fns = ["_sw_item", "_sw_error_name", "_sw_int", "_sw_bay_ship", "_sw_state", "_sw_original_of", "_sw_wrap"]
      .map((n) => dedent(block(n, 4), 4));
    const methods = ["cargo_menu_on", "patch_cargo_menu", "bay_children", "hold_menus"]
      .map((n) => dedent(block(n, 8), 4));
    const source = [...consts, ...fns,
      "import sys, types, json",
      "class O(object):",
      "    def __init__(self, **kw):",
      "        self.__dict__.update(kw)",
      "opened = []",
      "class Entry(object):",
      "    def __init__(self, label, func, texturePath=None):",
      "        self.label, self.func, self.icon = label, func, texturePath",
      "def GetOpenShipHoldMenus(checker):",
      "    return ['ccp-cargo'] if checker.OfferOpenCargoHold() else ['ccp-other']",
      "funcs = types.ModuleType('funcs')",
      "funcs.MenuEntryData = Entry",
      "funcs.MenuLabel = lambda path: 'label:' + path",
      "funcs.eveicon = O(inventory='icon')",
      "funcs.OpenShipHangarCargo = lambda ids: opened.append(list(ids))",
      "funcs.GetOpenShipHoldMenus = GetOpenShipHoldMenus",
      "sys.modules[_SW_HOLD_MENUS[0]] = funcs",
      "class TreeData(object):",
      "    def __init__(self, parent=None, **kw):",
      "        self._children = []",
      "        self._parent = parent",
      "        if parent:",
      "            parent._children.append(self)",
      "    def GetChildren(self):",
      "        return self._children",
      "    def HasChildren(self):",
      "        return bool(self._children)",
      "class Bay(TreeData):",
      "    def __init__(self, ctrl):",
      "        TreeData.__init__(self)",
      "        self.invController = ctrl",
      "class Ship(TreeData):",
      "    def __init__(self, invType, typeID, itemID=None, **kw):",
      "        TreeData.__init__(self, **kw)",
      "        self.invType, self.typeID, self.itemID = invType, typeID, itemID",
      "    def GetID(self):",
      "        return (self.invType, self.itemID)",
      "class Ctrl(object):",
      "    def __init__(self, item_id, items, primed=True):",
      "        self.itemID, self.items, self.primed = item_id, items, primed",
      "    def GetItems(self):",
      "        return list(self.items)",
      "    def IsPrimed(self):",
      "        return self.primed",
      "tree = types.ModuleType('tree')",
      "tree.TreeDataShip = Ship",
      "tree.ContainerType = O(SHIP_CARGO=_SW_CARGO_INV)",
      "tree.TreeDataShipMaintenanceBay = Bay",
      "sys.modules[_SW_INV_TREE[0]] = tree",
      "class Checker(object):",
      "    def __init__(self, item, ccp=False):",
      "        self.item, self.ccp = item, ccp",
      "    def OfferOpenCargoHold(self):",
      "        return self.ccp",
      "class C(object):",
      ...methods,
      "    def current(self):",
      "        return True",
      "    def report(self, items):",
      "        self.reports.extend(items)",
      "c = C()",
      "c.reports = []",
      "c.session = O(shipid=100, charid=7)",
      "ui = {}",
      "c.cards = O(ui=lambda: ui)",
      "def ship(**kw):",
      "    base = dict(itemID=5, typeID=648, locationID=100, flagID=90, ownerID=7, categoryID=6, singleton=1)",
      "    base.update(kw)",
      "    return O(**base)",
      "out = {'patched': c.patch_cargo_menu(), 'reports': list(c.reports)}",
      "menu = funcs.GetOpenShipHoldMenus(Checker(ship()))",
      "out['entry'] = [len(menu), menu[0].label, menu[0].icon, menu[1]]",
      "menu[0].func()",
      "out['opened'] = list(opened)",
      "out['others'] = [funcs.GetOpenShipHoldMenus(Checker(ship(**kw))) for kw in",
      "                 ({'ownerID': 8}, {'flagID': 5}, {'locationID': 200}, {'categoryID': 7}, {'singleton': 0})]",
      "out['ccp'] = funcs.GetOpenShipHoldMenus(Checker(ship(), True))",
      "ui['cargoMenu'] = False",
      "out['off'] = funcs.GetOpenShipHoldMenus(Checker(ship()))",
      "del ui['cargoMenu']",
      "bay = Bay(Ctrl(100, [ship(), ship(itemID=6, ownerID=8), ship(itemID=9, categoryID=7)]))",
      "first = bay.GetChildren()",
      "again = bay.GetChildren()",
      "out['tree'] = [[k.GetID() for k in first], [k.GetID() for k in again], first[0]._parent is bay,",
      "               len(bay._children), bay.HasChildren()]",
      "out['cold'] = [Bay(Ctrl(100, [ship()], False)).GetChildren(), Bay(Ctrl(100, [ship()], False)).HasChildren(),",
      "               Bay(Ctrl(300, [ship(locationID=300)])).GetChildren()]",
      "def boom(path):",
      "    raise ValueError(path)",
      "funcs.MenuLabel = boom",
      "c.reports = []",
      "out['error'] = [funcs.GetOpenShipHoldMenus(Checker(ship())), list(c.reports)]",
      "del funcs.OpenShipHangarCargo",
      "c.reports = []",
      "out['absent'] = [c.patch_cargo_menu(), list(c.reports)]",
      "sys.stdout.write(json.dumps(out))",
    ].join("\n");
    const r = spawnSync(cmd, ["-I", "-"], { input: source, encoding: "utf8", timeout: 10000, windowsHide: true });
    assert.strictEqual(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepStrictEqual([out.patched, out.reports], [true, ["inv.cargoMenu=1"]]);
    assert.deepStrictEqual(out.entry, [2, "label:UI/Commands/OpenCargoHold", "icon", "ccp-other"],
      "the entry goes first, the CCP entries stay");
    assert.deepStrictEqual(out.opened, [[5]], "OpenShipHangarCargo gets the id of the chosen ship");
    assert.deepStrictEqual(out.others, Array(5).fill(["ccp-other"]), "other owner, flag, place, category, packaged");
    assert.deepStrictEqual(out.ccp, ["ccp-cargo"], "CCP already offers it: no second entry");
    assert.deepStrictEqual(out.off, ["ccp-other"], "flag off: the original menu");
    assert.deepStrictEqual(out.tree, [[["ShipCargo", 5]], [["ShipCargo", 5]], true, 0, true],
      "one own ship under the bay, no growth on a second call, the node children list is untouched");
    assert.deepStrictEqual(out.cold, [[], false, []], "unprimed bay and the bay of another ship: no children");
    assert.deepStrictEqual(out.error, [["ccp-other"], ["ui.cargoMenu=0:menu.ValueError"]]);
    assert.deepStrictEqual(out.absent, [true, ["inv.cargoMenu=0:Absent"]]);
  });
};
