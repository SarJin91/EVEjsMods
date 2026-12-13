"use strict";

const { REFUSAL, PER_SHIP_REFUSAL, CARGO_REFUSAL, CARGO_COLLECT_STOP } = require("../core/reasons");
const { EWAR_KIND } = require("../adapter/ewarAccess");
const { texts } = require("../texts");

const VERBS = Object.freeze(["launch", "return", "status", "ui", "hold", "mine", "attack", "salvage", "drones",
  "formation", "board", "store", "cargo", "move"]);
const HOST_WORD = "host";
const ALL_WORD = "all";
const BOARD_STATES = Object.freeze(["ACTIVE", "RETURNING"]);
const UI_AUTO_USAGE = "ui auto on|off";
const OUTCOME_KIND = Object.freeze({ hold: "hold", mine: "mine", attack: "attack", salvage: "salvage" });

function t(lang, key, params) {
  return texts().t(lang || "en", key, params);
}

function tn(lang, key, count, params) {
  return texts().tn(lang || "en", key, count, params);
}

function own(table, code) {
  return Object.prototype.hasOwnProperty.call(table, code);
}

function enTable(prefix, codes) {
  const out = {};
  for (const code of codes) {
    const key = `${prefix}${code}`;
    const text = t("en", key);
    if (text !== key) out[code] = text;
  }
  return Object.freeze(out);
}

const HOLD_KINDS = Object.freeze(["mining", "cargo", "fleet"]);
const CARGO_CODES = Object.freeze(["COOLDOWN", "TARGET_INVALID", "HOST_INVALID", "ITEM_NOT_FOUND", "ITEM_INVALID",
  "SOURCE_INVALID", "FLAG_INVALID", "SAME_HOLD", "TYPE_NOT_ALLOWED", "NO_ROOM", "QUANTITY_INVALID", "MOVE_FAILED",
  "NOTHING_TO_COLLECT"]);
const STATE_CODES = Object.freeze(["IN_BAY", "LAUNCHING", "ACTIVE", "RETURNING", "LOST"]);
const TASK_CODES = Object.freeze(["FOLLOW", "HOLD", "MINE", "ATTACK", "SALVAGE"]);

const REFUSAL_TEXT = enTable("chat.wing.refusal.", REFUSAL);
const CARGO_TEXT = enTable("chat.wing.cargo.", CARGO_CODES);
const COLLECT_STOP_TEXT = enTable("chat.wing.collectStop.", CARGO_COLLECT_STOP);
const STATE_TEXT = enTable("chat.wing.state.", STATE_CODES);
const TASK_TEXT = enTable("chat.wing.task.", TASK_CODES);
const WINDOW_TEXT = enTable("chat.wing.window.", ["OFF", "NOT_READY", "FAILED", "OPENED"]);
const UI_AUTO_TEXT = Object.freeze({
  ...enTable("chat.wing.uiAuto.", ["ON", "OFF", "SET_ON", "SET_OFF", "NOT_SAVED", "FULL"]),
  USAGE: UI_AUTO_USAGE,
});

const PER_SHIP = PER_SHIP_REFUSAL;

function parse(text, trigger) {
  const word = String(trigger || "").trim().toLowerCase();
  if (word === "") return null;
  const parts = String(text === undefined || text === null ? "" : text).trim().split(/\s+/);
  if (parts[0].toLowerCase() !== word) return null;
  const verb = String(parts[1] || "").toLowerCase();
  if (!VERBS.includes(verb)) return { verb: "help", filter: "" };
  return { verb, filter: parts.slice(2).join(" ") };
}

function refusalText(code, lang = "en") {
  return own(REFUSAL_TEXT, code) ? t(lang, `chat.wing.refusal.${code}`) : String(code);
}

function cargoText(code, lang = "en") {
  return own(CARGO_TEXT, code) ? t(lang, `chat.wing.cargo.${code}`) : refusalText(code, lang);
}

function windowText(code, lang) {
  return t(lang, `chat.wing.window.${code}`);
}

function line(lang, text) {
  return t(lang, "chat.wing.line", { text });
}

function label(ship, lang = "en") {
  return ship.name ? String(ship.name) : t(lang, "chat.wing.label.ship", { id: ship.shipItemId });
}

function matches(ship, filter) {
  if (!filter) return true;
  const f = filter.toLowerCase();
  return label(ship).toLowerCase().includes(f) || String(ship.typeId) === filter || String(ship.shipItemId) === filter;
}

function formatUsage(trigger, windowOn = false, holdOn = false, mineOn = false, attackOn = false, dronesOn = false,
  formationOn = false, salvageOn = false, boardOn = false, uiAutoOn = false, storeOn = false, cargoOn = false,
  collectOn = false) {
  return `Ship Wing: ${trigger} launch [name] | ${trigger} return [name] | ${trigger} status`
    + `${holdOn ? ` | ${trigger} hold [name]` : ""}${mineOn ? ` | ${trigger} mine [name]` : ""}`
    + `${storeOn ? ` | ${trigger} store [name|off]` : ""}`
    + `${cargoOn ? ` | ${trigger} cargo [name] | ${trigger} move <from> to <to|${HOST_WORD}> [type]` : ""}`
    + `${cargoOn && collectOn ? ` | ${trigger} move ${ALL_WORD} to ${HOST_WORD} [type]` : ""}`
    + `${attackOn ? ` | ${trigger} attack [name]` : ""}${salvageOn ? ` | ${trigger} salvage [name]` : ""}`
    + `${dronesOn ? ` | ${trigger} drones auto|off [name]` : ""}`
    + `${formationOn ? ` | ${trigger} formation [name]` : ""}${boardOn ? ` | ${trigger} board [name]` : ""}`
    + `${windowOn ? ` | ${trigger} ui${uiAutoOn ? " [auto on|off]" : ""}` : ""}`;
}

function runBoard(board, core, session, charId, filter, lang) {
  const view = core.listWing(charId);
  const flying = view.ships.filter((s) => BOARD_STATES.includes(s.state) && Number(s.entityId) > 0
    && matches(s, filter));
  if (flying.length === 0) {
    return filter ? t(lang, "chat.wing.board.noneMatching", { filter }) : t(lang, "chat.wing.noCopyOut");
  }
  if (filter && flying.length > 1) {
    return t(lang, "chat.wing.board.ambiguous", { count: flying.length, filter });
  }
  const dist = (s) => (Number.isFinite(s.distanceM) ? s.distanceM : Infinity);
  const target = filter ? flying[0] : flying.reduce((best, s) => (dist(s) < dist(best) ? s : best));
  let result;
  try {
    result = board(charId, Number(target.entityId), session);
  } catch (_err) {
    result = null;
  }
  if (result && result.ok === true) return t(lang, "chat.wing.board.done", { name: label(target, lang) });
  const text = result && typeof result.text === "string" && result.text !== "" ? result.text
    : t(lang, "notify.board.refusal.default");
  return t(lang, "chat.wing.board.failed", { name: label(target, lang), text });
}

function runFormation(core, charId, filter, lang) {
  if (core.formationOn !== true || typeof core.setFormation !== "function") {
    return line(lang, refusalText("FORMATION_UNAVAILABLE", lang));
  }
  const name = String(filter || "").trim().split(/\s+/)[0] || "";
  if (name === "") {
    const view = core.listWing(charId);
    const current = view && typeof view.formation === "string" ? view.formation : "none";
    const options = Array.isArray(core.FORMATIONS) ? core.FORMATIONS.join("|") : "";
    return t(lang, "chat.wing.formation.current", { formation: current, options });
  }
  const result = core.setFormation(charId, name);
  if (result && result.ok === true) {
    return t(lang, result.persisted === true ? "chat.wing.formation.set" : "chat.wing.formation.setUnsaved",
      { formation: result.formation });
  }
  return t(lang, "chat.wing.formation.notSet",
    { reason: refusalText(result ? result.reason : "FORMATION_UNAVAILABLE", lang) });
}

function runStore(core, charId, filter, lang) {
  const word = String(filter || "").trim();
  if (word.toLowerCase() === "off") {
    const result = core.setCargoStore(charId, null);
    return result && result.ok === true ? t(lang, "chat.wing.store.OFF")
      : t(lang, "chat.wing.store.notSet", { reason: refusalText(result ? result.reason : "DISABLED", lang) });
  }
  const view = core.listWing(charId);
  const ships = Array.isArray(view && view.ships) ? view.ships : [];
  if (word === "") {
    const id = typeof core.cargoStoreOf === "function" ? Number(core.cargoStoreOf(view && view.hostShipId)) || 0 : 0;
    if (id <= 0) return t(lang, "chat.wing.store.NONE");
    const ship = ships.find((s) => Number(s.shipItemId) === id);
    return t(lang, "chat.wing.store.hauler",
      { name: ship ? label(ship, lang) : t(lang, "chat.wing.label.ship", { id }) });
  }
  const target = ships.find((s) => s.state === "IN_BAY" && matches(s, word));
  if (!target) return t(lang, "chat.wing.bay.noneMatching", { filter: word });
  const result = core.setCargoStore(charId, Number(target.shipItemId));
  if (result && result.ok === true) return t(lang, "chat.wing.store.hauler", { name: label(target, lang) });
  return t(lang, "chat.wing.store.notSet", { reason: refusalText(result ? result.reason : "DISABLED", lang) });
}

function cargoShip(view, text) {
  const word = String(text || "").trim();
  if (word === "") return null;
  const ships = Array.isArray(view && view.ships) ? view.ships : [];
  if (word.toLowerCase() === HOST_WORD) return ships.find((s) => s.host === true) || null;
  return ships.find((s) => matches(s, word)) || null;
}

function cargoLabel(ship, lang) {
  return ship.host === true ? t(lang, "chat.wing.cargo.yourShip", { name: label(ship, lang) }) : label(ship, lang);
}

function cargoItemsText(items) {
  const byType = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const key = `${item.typeId}:${item.name}`;
    const row = byType.get(key) || { name: item.name, qty: 0 };
    row.qty += Number(item.qty) || 0;
    byType.set(key, row);
  }
  return [...byType.values()].map((r) => `${r.name} x${r.qty}`).join(", ");
}

function holdKindText(kind, lang) {
  return HOLD_KINDS.includes(kind) ? t(lang, `chat.wing.hold.${kind}`) : kind;
}

function formatCargo(view, filter, lang = "en") {
  const ships = (Array.isArray(view.ships) ? view.ships : []).filter((s) => !filter
    || (filter.trim().toLowerCase() === HOST_WORD ? s.host === true : matches(s, filter)));
  if (ships.length === 0) return t(lang, "chat.wing.cargo.noShip", { filter });
  const rows = ships.map((s) => {
    const holds = (Array.isArray(s.holds) ? s.holds : []).map((h) => {
      const items = cargoItemsText(h.items);
      return t(lang, "chat.wing.cargo.holdLine", { kind: holdKindText(h.kind, lang), used: Math.round(h.usedM3),
        capacity: Math.round(h.capacityM3) }) + `${items ? `: ${items}` : ""}`;
    });
    return `${cargoLabel(s, lang)} [${holds.length > 0 ? holds.join("; ") : t(lang, "chat.wing.cargo.noHolds")}]`;
  });
  const joined = rows.join(" | ");
  const truncated = Number(view.truncated) > 0 ? Number(view.truncated) : 0;
  return t(lang, "chat.wing.cargo.list",
    { rows: truncated > 0 ? tn(lang, "chat.wing.cargo.moreStacks", truncated, { rows: joined }) : joined });
}

function runCargo(core, charId, filter, lang) {
  const view = core.cargoOf(charId);
  if (!view || view.ok !== true) {
    return t(lang, "chat.wing.cargo.noList", { reason: cargoText(view ? view.reason : "DISABLED", lang) });
  }
  return formatCargo(view, String(filter || "").trim(), lang);
}

const COLLECT_LEFT = Object.freeze(["NO_ROOM", "TYPE_NOT_ALLOWED", "NOT_OWNER", "MOVE_FAILED"]);

function collectStopText(r, again, lang) {
  if (!own(COLLECT_STOP_TEXT, r.stop)) return "";
  const waitS = again ? Math.ceil((Number(r.againInMs) || 0) / 1000) : 0;
  const text = `${again ? `${Number(r.pendingStacks) || 0} ` : ""}${t(lang, `chat.wing.collectStop.${r.stop}`)}`;
  return waitS > 0 ? t(lang, "chat.wing.collect.inSeconds", { text, seconds: waitS }) : text;
}

function formatCollect(result, lang = "en") {
  const r = result && typeof result === "object" ? result : {};
  const ships = Array.isArray(r.ships) ? r.ships : [];
  const left = r.left && typeof r.left === "object" ? r.left : {};
  const leftParts = COLLECT_LEFT.filter((code) => !(code === "MOVE_FAILED" && r.stop === "MOVE_FAILED"))
    .filter((code) => left[code] && Number(left[code].stacks) > 0)
    .map((code) => (Number(left[code].m3) > 0
      ? tn(lang, "chat.wing.collect.leftM3", Number(left[code].stacks),
        { reason: cargoText(code, lang), m3: Math.round(left[code].m3) })
      : tn(lang, "chat.wing.collect.left", Number(left[code].stacks), { reason: cargoText(code, lang) })));
  const skipped = ships.filter((s) => typeof s.skipped === "string" && s.skipped !== "")
    .map((s) => `${label(s, lang)} (${refusalText(s.skipped, lang)})`);
  const again = r.stop === "LIMIT" || r.stop === "BUDGET";
  const stopText = collectStopText(r, again, lang);
  const parts = [];
  if (Number(r.movedStacks) > 0) {
    const from = ships.filter((s) => Number(s.movedStacks) > 0).length;
    parts.push(tn(lang, "chat.wing.collect.collected", Number(r.movedStacks),
      { m3: Math.round(Number(r.movedM3) || 0), ships: from }));
  } else if (leftParts.length > 0 || stopText !== "") {
    parts.push(t(lang, "chat.wing.collect.nothing"));
  } else {
    parts.push(t(lang, "chat.wing.collect.nothingReason", { reason: cargoText(r.reason || "NOTHING_TO_COLLECT", lang) }));
  }
  if (leftParts.length > 0) parts.push(t(lang, "chat.wing.collect.notMoved", { list: leftParts.join(", ") }));
  if (skipped.length > 0) parts.push(t(lang, "chat.wing.collect.skipped", { list: skipped.join(", ") }));
  if (stopText !== "") parts.push(stopText);
  return line(lang, parts.join("; "));
}

function runCollect(core, charId, rest, trigger, lang) {
  if (String(rest[0] || "").toLowerCase() !== HOST_WORD) {
    return t(lang, "chat.wing.collect.onlyHost", { usage: `${trigger} move ${ALL_WORD} to ${HOST_WORD} [type]` });
  }
  const type = rest.slice(1).join(" ");
  return formatCollect(core.collectCargo(charId, { typeText: type || null }), lang);
}

function runMove(core, charId, filter, trigger, collectOn = false, lang = "en") {
  const words = String(filter || "").trim().split(/\s+/).filter(Boolean);
  const at = words.findIndex((w, i) => i > 0 && w.toLowerCase() === "to");
  const usage = `Ship Wing: ${trigger} move <from> to <to|${HOST_WORD}> [type]`;
  if (at < 1 || at === words.length - 1) return usage;
  const fromText = words.slice(0, at).join(" ");
  if (collectOn === true && fromText.toLowerCase() === ALL_WORD) {
    return runCollect(core, charId, words.slice(at + 1), trigger, lang);
  }
  const view = core.cargoOf(charId);
  if (!view || view.ok !== true) {
    return t(lang, "chat.wing.move.notMoved", { reason: cargoText(view ? view.reason : "DISABLED", lang) });
  }
  let from = cargoShip(view, fromText);
  if (!from) return t(lang, "chat.wing.cargo.noShip", { filter: fromText });
  if (Number(from.truncated) > 0) {
    const again = core.cargoOf(charId, from.shipItemId);
    const ship = again && again.ok === true && Array.isArray(again.ships)
      ? again.ships.find((s) => s.shipItemId === from.shipItemId) : null;
    if (ship) from = ship;
  }
  const rest = words.slice(at + 1);
  let to = null;
  let type = "";
  for (let k = rest.length; k >= 1 && !to; k -= 1) {
    to = cargoShip(view, rest.slice(0, k).join(" "));
    if (to) type = rest.slice(k).join(" ");
  }
  if (!to) return t(lang, "chat.wing.cargo.noShip", { filter: rest.join(" ") });
  if (to.shipItemId === from.shipItemId) return t(lang, "chat.wing.move.same");
  const lower = type.toLowerCase();
  const items = (Array.isArray(from.holds) ? from.holds : []).flatMap((h) => (Array.isArray(h.items) ? h.items : []))
    .filter((i) => !lower || String(i.name).toLowerCase().includes(lower) || String(i.typeId) === type);
  if (items.length === 0) {
    return type ? t(lang, "chat.wing.move.noCargoMatching", { type, name: label(from, lang) })
      : t(lang, "chat.wing.move.noCargo", { name: label(from, lang) });
  }
  const result = core.moveCargo(charId, { items: items.map((i) => ({ itemId: i.itemId, quantity: null })),
    toShipItemId: to.shipItemId, toFlag: null });
  if (!result || !Array.isArray(result.results) || result.results.length === 0) {
    return t(lang, "chat.wing.move.notMoved", { reason: cargoText(result ? result.reason : "DISABLED", lang) });
  }
  const done = cargoItemsText(result.results.filter((r) => r.ok === true)
    .map((r) => ({ typeId: r.typeId, name: r.name, qty: r.movedQty })));
  const reasons = [...new Set(result.results.filter((r) => r.ok !== true).map((r) => r.reason))];
  const parts = [];
  if (done) {
    parts.push(t(lang, "chat.wing.move.moved", { items: done, m3: Math.round(result.movedM3 || 0),
      from: label(from, lang), to: label(to, lang) }));
  }
  for (const r of result.results) {
    if (r.ok !== true || !(Number(r.leftQty) > 0)) continue;
    const why = typeof r.stopReason === "string" && r.stopReason !== "" ? r.stopReason : "NO_ROOM";
    if (!reasons.includes(why)) reasons.push(why);
  }
  if (reasons.length > 0) {
    parts.push(t(lang, done ? "chat.wing.move.restNotMoved" : "chat.wing.move.partsNotMoved",
      { reasons: reasons.map((code) => cargoText(code, lang)).join(", ") }));
  }
  if (Number(result.skipped) > 0) parts.push(tn(lang, "chat.wing.move.nextTime", Number(result.skipped)));
  if (Number(from.truncated) > 0) parts.push(tn(lang, "chat.wing.move.notListed", Number(from.truncated)));
  return line(lang, parts.join("; "));
}

function runOpenWindow(openWindow, charId, lang) {
  if (typeof openWindow !== "function") return windowText("OFF", lang);
  let result;
  try {
    result = openWindow(charId);
  } catch (_err) {
    return windowText("FAILED", lang);
  }
  if (result && result.ok === true) return windowText("OPENED", lang);
  const reason = result ? result.reason : null;
  if (reason === "WINDOW_OFF") return windowText("OFF", lang);
  if (reason === "CLIENT_NOT_READY" || reason === "SESSION_CHANGED") return windowText("NOT_READY", lang);
  return windowText("FAILED", lang);
}

function runUiAuto(uiAuto, charId, word, trigger, lang) {
  const mode = String(word || "").toLowerCase();
  const has = uiAuto && typeof uiAuto.get === "function" && typeof uiAuto.set === "function";
  if (mode === "") {
    if (!has) return t(lang, "chat.wing.uiAuto.OFF");
    let got;
    try {
      got = uiAuto.get(charId);
    } catch (_err) {
      got = null;
    }
    return t(lang, got && got.ok === true && got.openAtLogin === true ? "chat.wing.uiAuto.ON" : "chat.wing.uiAuto.OFF");
  }
  if (mode !== "on" && mode !== "off") return `Ship Wing: ${trigger} ${UI_AUTO_USAGE}`;
  if (!has) return windowText("OFF", lang);
  let result;
  try {
    result = uiAuto.set(charId, mode === "on");
  } catch (_err) {
    result = null;
  }
  if (result && result.ok === true) {
    return `${t(lang, result.openAtLogin ? "chat.wing.uiAuto.SET_ON" : "chat.wing.uiAuto.SET_OFF")}`
      + `${result.persisted === true ? "" : t(lang, "chat.wing.uiAuto.NOT_SAVED")}.`;
  }
  if (result && result.reason === "FULL") return t(lang, "chat.wing.uiAuto.FULL");
  if (result && result.reason === "WINDOW_OFF") return windowText("OFF", lang);
  return windowText("FAILED", lang);
}

function formatOutcome(kind, outcome, lang = "en", extra = []) {
  const parts = [];
  if (outcome.done.length > 0) parts.push(t(lang, `chat.wing.outcome.${kind}.done`, { names: outcome.done.join(", ") }));
  if (outcome.refused.length > 0) {
    const refused = outcome.refused.map(([name, code]) => `${name} (${refusalText(code, lang)})`);
    parts.push(t(lang, `chat.wing.outcome.${kind}.refused`, { names: refused.join(", ") }));
  }
  parts.push(...extra);
  return line(lang, parts.join("; "));
}

function activeSetOf(view) {
  const sets = view && view.wingSets && typeof view.wingSets === "object" ? view.wingSets : null;
  if (!sets || typeof sets.active !== "string" || !Array.isArray(sets.sets)) return null;
  return sets.sets.find((s) => s.id === sets.active) || null;
}

function activeText(active, lang) {
  if (!active || typeof active !== "object" || typeof active.cap !== "string") return "";
  let text = t(lang, "chat.wing.active.cap", { cap: active.cap });
  const names = Array.isArray(active.shedNames) ? active.shedNames.filter((n) => typeof n === "string" && n) : [];
  if (Number(active.shed) > 0) {
    text += names.length > 0 ? t(lang, "chat.wing.active.shedNames", { names: names.join(", ") })
      : t(lang, "chat.wing.active.shedCount", { count: active.shed });
  }
  if (Number(active.nosCreditGJs) > 0) {
    text += t(lang, "chat.wing.active.nos", { rate: Number(active.nosCreditGJs).toFixed(1) });
  }
  if (Number(active.alwaysOn) > 0) text += t(lang, "chat.wing.active.alwaysOn", { count: active.alwaysOn });
  if (Number(active.localRep) > 0) text += t(lang, "chat.wing.active.localRep", { count: active.localRep });
  if (active.logi === true && Number(active.remote) > 0) text += t(lang, "chat.wing.active.remote", { count: active.remote });
  if (active.repairing === "host" || active.repairing === "twin") {
    text += t(lang, active.repairing === "host" ? "chat.wing.active.repairingHost" : "chat.wing.active.repairingCopy");
  }
  if (Number(active.ewar) > 0) {
    text += t(lang, "chat.wing.active.ewar", { count: active.ewar });
    const on = Array.isArray(active.ewarOn) ? active.ewarOn.filter((k) => EWAR_KIND.includes(k)) : [];
    if (on.length > 0) text += t(lang, "chat.wing.active.ewarOn", { kinds: on.join(", ") });
  }
  return text;
}

function formatStatus(view, lang = "en") {
  const activeSet = activeSetOf(view);
  const head = t(lang, "chat.wing.status.head", { deployed: view.deployedCount, limit: view.limit })
    + `${activeSet ? t(lang, "chat.wing.set.statusTag", { name: activeSet.name }) : ""}`
    + `${view.refusal ? ` (${refusalText(view.refusal, lang)})` : ""}`;
  if (!Array.isArray(view.ships) || view.ships.length === 0) return t(lang, "chat.wing.status.empty", { head });
  const rows = view.ships.map((s) => {
    let detail = own(STATE_TEXT, s.state) ? t(lang, `chat.wing.state.${s.state}`) : String(s.state);
    if (Number.isFinite(s.distanceM)) detail += ` ${Math.round(s.distanceM)} m`;
    if (typeof s.task === "string" && s.task !== "") {
      detail += `, ${own(TASK_TEXT, s.task) ? t(lang, `chat.wing.task.${s.task}`) : s.task.toLowerCase()}`;
    }
    if (typeof s.taskSub === "string" && s.taskSub !== "") detail += ` (${s.taskSub.toLowerCase().replace("_", " ")})`;
    if (Number.isFinite(s.holdM3) && s.holdM3 > 0) detail += `, ${Math.round(s.holdM3)} m3`;
    detail += activeText(s.active, lang);
    if (s.state === "ACTIVE" && s.drones && typeof s.drones === "object") {
      detail += t(lang, "chat.wing.status.drones", { out: Number(s.drones.out) || 0,
        max: Number.isFinite(s.drones.max) ? s.drones.max : "?", mode: String(s.drones.mode || "") });
    }
    if (s.state === "IN_BAY" && !s.eligible && s.refusal && s.refusal !== view.refusal) {
      detail += ` - ${refusalText(s.refusal, lang)}`;
    }
    return `${label(s, lang)} [${detail}]`;
  });
  return `${head}: ${rows.join(" | ")}`;
}

function runLaunch(core, charId, filter, commandId, lang) {
  const view = core.listWing(charId);
  const activeSet = filter ? null : activeSetOf(view);
  const inBay = view.ships.filter((s) => s.state === "IN_BAY" && matches(s, filter)
    && (activeSet === null || (Array.isArray(s.sets) && s.sets.includes(activeSet.id))));
  let targets = inBay.filter((s) => s.eligible);
  if (filter) targets = targets.slice(0, 1);
  if (targets.length === 0) {
    if (view.refusal) return line(lang, refusalText(view.refusal, lang));
    if (inBay.length === 0) {
      if (activeSet) return t(lang, "chat.wing.set.emptyInBay", { name: activeSet.name });
      return filter ? t(lang, "chat.wing.bay.noneMatching", { filter }) : t(lang, "chat.wing.bay.empty");
    }
    const first = filter ? inBay.slice(0, 1) : inBay;
    return formatOutcome("launch", { done: [], refused: first.map((s) => [label(s, lang), s.refusal]) }, lang);
  }
  const outcome = { done: [], refused: [] };
  const extra = [];
  for (let i = 0; i < targets.length; i += 1) {
    const ship = targets[i];
    const result = core.orderCopy(charId, ship.shipItemId, "launch",
      core.launchQueueOn === true ? { commandId, queue: true } : { commandId });
    if (result && result.ok) {
      outcome.done.push(label(ship, lang));
      continue;
    }
    const code = result ? result.reason : "SPAWN_FAILED";
    if (activeSet && code === "LIMIT") {
      extra.push(t(lang, "chat.wing.set.overLimit", { count: targets.length - i, limit: view.limit }));
      break;
    }
    outcome.refused.push([label(ship, lang), code]);
    if (!PER_SHIP.includes(code)) break;
  }
  return formatOutcome("launch", outcome, lang, extra);
}

function runReturn(core, charId, filter, lang) {
  const view = core.listWing(charId);
  let targets = view.ships.filter((s) => s.state === "ACTIVE" && matches(s, filter));
  if (filter) targets = targets.slice(0, 1);
  if (targets.length === 0) {
    const returning = view.ships.some((s) => s.state === "RETURNING");
    return t(lang, returning ? "chat.wing.return.already" : "chat.wing.noCopyOut");
  }
  const outcome = { done: [], refused: [] };
  for (const ship of targets) {
    const result = core.orderCopy(charId, ship.shipItemId, "return");
    if (result && result.ok) outcome.done.push(label(ship, lang));
    else outcome.refused.push([label(ship, lang), result ? result.reason : "NOT_DEPLOYED"]);
  }
  return formatOutcome("return", outcome, lang);
}

function runTask(core, charId, verb, filter, lang) {
  const view = core.listWing(charId);
  let targets = view.ships.filter((s) => s.state === "ACTIVE" && matches(s, filter));
  if (filter) targets = targets.slice(0, 1);
  if (targets.length === 0) return t(lang, "chat.wing.noCopyOut");
  const outcome = { done: [], refused: [] };
  for (const ship of targets) {
    const result = core.orderCopy(charId, ship.shipItemId, verb);
    if (result && result.ok) {
      outcome.done.push(label(ship, lang));
      continue;
    }
    const code = result ? result.reason : "TASK_UNAVAILABLE";
    outcome.refused.push([label(ship, lang), code]);
    if (!PER_SHIP.includes(code)) break;
  }
  return formatOutcome(OUTCOME_KIND[verb], outcome, lang);
}

function runDrones(core, charId, filter, trigger, lang) {
  const words = String(filter || "").trim().split(/\s+/).filter(Boolean);
  const mode = String(words[0] || "").toLowerCase();
  if (mode !== "auto" && mode !== "off") return `Ship Wing: ${trigger} drones auto|off [name]`;
  const name = words.slice(1).join(" ");
  const view = core.listWing(charId);
  let targets = view.ships.filter((s) => s.state === "ACTIVE" && matches(s, name));
  if (name) targets = targets.slice(0, 1);
  if (targets.length === 0) return t(lang, "chat.wing.noCopyOut");
  const outcome = { done: [], refused: [] };
  for (const ship of targets) {
    const result = core.setDroneMode(charId, ship.shipItemId, mode);
    if (result && result.ok) {
      outcome.done.push(label(ship, lang));
      continue;
    }
    const code = result ? result.reason : "DRONES_UNAVAILABLE";
    outcome.refused.push([label(ship, lang), code]);
    if (!PER_SHIP.includes(code)) break;
  }
  return formatOutcome(mode === "auto" ? "dronesAuto" : "dronesOff", outcome, lang);
}

function createChatChannel(deps) {
  const trigger = String(deps.trigger || "!wing");
  const windowOn = typeof deps.openWindow === "function";
  const supported = Array.isArray(deps.core.SUPPORTED_VERBS) ? deps.core.SUPPORTED_VERBS : [];
  const holdOn = supported.includes("hold");
  const mineOn = supported.includes("mine");
  const attackOn = supported.includes("attack");
  const salvageOn = supported.includes("salvage");
  const dronesOn = deps.core.dronesOn === true && typeof deps.core.setDroneMode === "function";
  const formationOn = deps.core.formationOn === true && typeof deps.core.setFormation === "function";
  const boardOn = typeof deps.board === "function";
  const uiAutoOn = Boolean(deps.uiAuto && typeof deps.uiAuto.get === "function"
    && typeof deps.uiAuto.set === "function");
  const storeOn = deps.core.cargoStoreOn === true && typeof deps.core.setCargoStore === "function";
  const cargoOn = deps.core.cargoOn === true && typeof deps.core.cargoOf === "function"
    && typeof deps.core.moveCargo === "function";
  const collectOn = cargoOn && deps.core.collectOn === true && typeof deps.core.collectCargo === "function";
  const usage = () => formatUsage(trigger, windowOn, holdOn, mineOn, attackOn, dronesOn, formationOn, salvageOn,
    boardOn, uiAutoOn, storeOn, cargoOn, collectOn);
  const langOf = (session) => {
    try {
      return typeof deps.languageOf === "function" ? deps.languageOf(session) || "en" : texts().langOf(session);
    } catch (_err) {
      return "en";
    }
  };
  let seq = 0;
  return {
    match: (text) => parse(text, trigger) !== null,
    failReply: (session) => t(langOf(session), "chat.wing.failed"),
    handle(session, text) {
      const cmd = parse(text, trigger);
      if (cmd === null) return usage();
      const lang = langOf(session);
      const charId = deps.characterIdOf(session);
      if (!(charId > 0)) return t(lang, "chat.wing.noCharacter");
      if (cmd.verb === "ui") {
        const words = cmd.filter.split(/\s+/).filter(Boolean);
        return String(words[0] || "").toLowerCase() === "auto" ? runUiAuto(deps.uiAuto, charId, words[1], trigger, lang)
          : runOpenWindow(deps.openWindow, charId, lang);
      }
      if (cmd.verb === "status") return formatStatus(deps.core.listWing(charId), lang);
      if (cmd.verb === "return") return runReturn(deps.core, charId, cmd.filter, lang);
      if (cmd.verb === "hold" || cmd.verb === "mine" || cmd.verb === "attack" || cmd.verb === "salvage") {
        return supported.includes(cmd.verb) ? runTask(deps.core, charId, cmd.verb, cmd.filter, lang)
          : line(lang, refusalText("UNSUPPORTED_VERB", lang));
      }
      if (cmd.verb === "launch") {
        seq += 1;
        return runLaunch(deps.core, charId, cmd.filter, `chat-${seq}`, lang);
      }
      if (cmd.verb === "drones") {
        return typeof deps.core.setDroneMode === "function" ? runDrones(deps.core, charId, cmd.filter, trigger, lang)
          : line(lang, refusalText("DRONES_UNAVAILABLE", lang));
      }
      if (cmd.verb === "formation") return runFormation(deps.core, charId, cmd.filter, lang);
      if (cmd.verb === "store") return storeOn ? runStore(deps.core, charId, cmd.filter, lang) : usage();
      if (cmd.verb === "cargo") return cargoOn ? runCargo(deps.core, charId, cmd.filter, lang) : usage();
      if (cmd.verb === "move") {
        return cargoOn ? runMove(deps.core, charId, cmd.filter, trigger, collectOn, lang) : usage();
      }
      if (cmd.verb === "board") {
        return boardOn ? runBoard(deps.board, deps.core, session, charId, cmd.filter, lang) : t(lang, "chat.wing.boardOff");
      }
      return usage();
    },
    commandCount: () => seq,
  };
}

const MISSING_TEXT = REFUSAL.filter((code) => !own(REFUSAL_TEXT, code));
const MISSING_CARGO_TEXT = CARGO_REFUSAL.filter((code) => cargoText(code) === code);
const MISSING_COLLECT_STOP_TEXT = CARGO_COLLECT_STOP.filter((code) => !own(COLLECT_STOP_TEXT, code));

module.exports = {
  VERBS, REFUSAL_TEXT, STATE_TEXT, TASK_TEXT, PER_SHIP, WINDOW_TEXT, UI_AUTO_TEXT, MISSING_TEXT, CARGO_TEXT,
  MISSING_CARGO_TEXT, COLLECT_STOP_TEXT, MISSING_COLLECT_STOP_TEXT, parse, refusalText, cargoText, formatUsage,
  formatOutcome, formatStatus, formatCargo, formatCollect,
  createChatChannel,
};
