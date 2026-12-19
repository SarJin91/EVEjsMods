"use strict";

/* global translate, codeText */

const TOKEN_KEY = "world-saves-token";
const CLOSED_KEY = "world-saves-closed-result";
/** What the player chose for a new world, while the wizard of the galaxy is open in this tab. */
const CHOICE_KEY = "world-saves-new-world";
/** The wizard of the galaxy speaks the language of this page also when the choice is gone. */
const LANGUAGE_KEY = "world-saves-language";
const BUSY_POLL_MS = 1000;
const IDLE_POLL_MS = 5000;
const MAX_LABEL_CHARS = 120;
const GB = 1024 ** 3;
const MB = 1024 ** 2;
const MIN_PHASE_MS = 5000;
const MIN_PART_DONE = 0.02;
const OWN_MOD = "worldSaves";
const NO_BREAK_SPACE = String.fromCharCode(160);

const DOING = {
  save: "doingSave", restore: "doingRestore", new: "doingNew", delete: "doingDelete", back: "doingBack",
  retry: "doingRetry", stop: "doingStop", start: "doingStart",
};
const FAILED = {
  save: "saveFailed", restore: "restoreFailed", new: "newFailed", delete: "deleteFailed", back: "recoverFailed",
  retry: "recoverFailed", stop: "stopFailed", start: "startFailed",
};
const DONE = {
  save: "savedDone", restore: "restoredDone", new: "newDone", delete: "deletedDone", back: "backDone",
  retry: "restoredDone",
};
const PHASES = {
  checking: "phaseChecking", planned: "phaseChecking", measuring: "phaseMeasuring", copying: "phaseCopying",
  staging: "phaseStaging", verifying: "phaseVerifying", swapping: "phaseSwapping", cleaning: "phaseCleaning",
  saved: "phaseFinishing", starting: "phaseStarting", deleting: "phaseDeleting",
};
const STEPS = { database: "stepDatabase", market: "stepMarket", settings: "stepSettings", galaxy: "stepGalaxy" };
const MARKETS = {
  jita: ["marketJita", "marketJitaHint"], tranquility: ["marketTranquility", "marketTranquilityHint"],
  npc: ["marketNpc", "marketNpcHint"], none: ["marketNone", "marketNoneHint"],
};
const FORWARD_PHASES = ["SWAPPING", "BUILDING", "FINISHING", "COMMITTED"];
const NEW_TEXTS = {
  BUILDING: "buildingText", FINISHING: "buildingText", RETURNING: "returningText", ELSEWHERE: "elsewhereText",
};
const MINUTE_MS = 60000;
const AUTO_TITLES = { "before-restore": "beforeRestore", "before-new": "beforeNew", unfinished: "setAside" };

const $ = (id) => document.getElementById(id);
let token = null;
let state = null;
let connected = true;
let language = navigator.language.startsWith("pl") ? "pl" : "en";
let shown = null;
let timer = null;

const t = (key, values) => translate(language, key, values);
const reasonText = (code) => codeText(language, code);

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key === "class") node.className = value;
    else if (key.includes("-") || key === "role") node.setAttribute(key, value);
    else node[key] = value;
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

/** The id keeps the focus on the same button when the page is drawn again. */
const button = (id, text, onclick, { kind = null, disabled = false, label = null } = {}) => el("button",
  { type: "button", "data-id": id, class: kind, onclick, disabled, "aria-label": label }, text);
const paragraph = (text) => el("p", {}, text);

function size(bytes) {
  if (bytes === null || bytes === undefined) return t("unknown");
  const [value, unit] = bytes >= GB / 10 ? [bytes / GB, "GB"] : [bytes / MB, "MB"];
  const digits = value.toLocaleString(language, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return digits + NO_BREAK_SPACE + unit;
}

function when(date) {
  return date ? date.toLocaleString(language, { dateStyle: "medium", timeStyle: "short" }) : t("unknown");
}

/** Automatic names end with the UTC time, which is all that an incomplete save tells. */
function stampDate(text) {
  const found = /(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(text || "");
  return found ? new Date(Date.UTC(found[1], found[2] - 1, found[3], found[4], found[5], found[6])) : null;
}

const dateOf = (save) => (save.createdAt ? new Date(save.createdAt) : stampDate(save.name));

function titleOf(save) {
  if (save.label) return save.label;
  if (AUTO_TITLES[save.kind]) return t(AUTO_TITLES[save.kind]);
  return /^world-\d{14}$/.test(save.name) ? t("untitled") : save.name;
}

function versionChanges(saved, installed) {
  if (!saved || !installed) return [];
  const before = { EveJS: saved.evejs, ...saved.mods };
  const after = { EveJS: installed.evejs, ...installed.mods };
  const changes = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((name) => name !== OWN_MOD && before[name] !== after[name])
    .map((name) => ({ name, saved: before[name], installed: after[name] }));
  const short = (commit) => (commit ? commit.slice(0, 8) : null);
  if (saved.commit && installed.commit && saved.commit !== installed.commit) {
    changes.push({ name: t("serverBuild"), saved: short(saved.commit), installed: short(installed.commit) });
  }
  return changes;
}

function technical(code, detail) {
  return el("details", { "data-id": `details ${code}` }, el("summary", { "data-id": `details ${code} title` },
    t("details")), paragraph(detail ? `${code}: ${detail}` : String(code)));
}

const spaceText = ({ needBytes, reserveBytes, freeBytes }) => t("spaceText",
  { need: size(needBytes), reserve: size(reserveBytes), free: size(freeBytes) });

function refusalNote(result, title = null) {
  const numbers = result.reason === "NO_SPACE" && Number.isFinite(result.needBytes);
  return el("div", { class: "note bad", role: "alert" }, title && el("b", {}, title),
    paragraph(numbers ? spaceText(result) : reasonText(result.reason)), technical(result.reason, result.detail));
}

const warningList = (warnings) => (warnings.length > 0 ? el("ul", {}, warnings.map((warning) => el("li", {},
  reasonText(warning.code), warning.reason ? ` ${reasonText(warning.reason)}` : "",
  technical(warning.code, warning.detail)))) : null);

async function request(path, body) {
  const response = await fetch(path, {
    method: body ? "POST" : "GET", cache: "no-store",
    headers: { "X-World-Saves-Token": token, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return response.json();
}

/** @returns {Promise<object>} the answer; a closed console gives one too */
async function send(action, body = {}) {
  try {
    return await request(`/api/${action}`, body);
  } catch (_err) {
    connected = false;
    return { ok: false, reason: "TOOL_ERROR", detail: t("lostText") };
  }
}

/** A dialog keeps the world that it was opened for; the server refuses when another one is chosen since. */
const askOf = (mode) => (action, body) => send(action, { ...body, mode });

/* ---------- dialogs ---------- */

/** @param {{title:string, body:(Node|null)[], label:string, kind?:string, ready?:boolean, submit:Function}} options */
function openDialog({ title, body, label, kind = "primary", ready = true, submit, onclose = null }) {
  const dialog = $("dialog");
  const opener = document.activeElement && document.activeElement.dataset.id;
  const errors = el("div");
  const go = el("button", { type: "submit", class: kind, disabled: !ready }, label);
  const form = el("form", {
    onsubmit: async (event) => {
      event.preventDefault();
      if (go.disabled) return;
      go.disabled = true;
      const result = await submit();
      if (result.ok) dialog.close();
      else errors.replaceChildren(refusalNote(result));
      go.disabled = false;
      poll();
    },
  }, el("h2", { id: "dialog-title" }, title), body, errors,
  el("div", { class: "actions" }, el("button", { type: "button", onclick: () => dialog.close() }, t("cancel")), go));
  dialog.replaceChildren(form);
  dialog.onclose = () => {
    if (onclose) onclose();
    const target = opener && document.querySelector(`[data-id="${CSS.escape(opener)}"]`);
    if (target) target.focus();
  };
  dialog.showModal();
  return go;
}

function checkbox(text, props = {}) {
  const input = el("input", { type: "checkbox", ...props });
  return { input, node: el("label", { class: "check" }, input, el("span", {}, text)) };
}

function descriptionField(value = "") {
  const input = el("input", { type: "text", maxLength: MAX_LABEL_CHARS, value, placeholder: t("descriptionHint") });
  return { input, node: el("label", { class: "field" }, el("span", {}, t("description")), input) };
}

const startAfterBox = () => (state.serverControl ? checkbox(t("startAfter"), { checked: state.serverWasRunning })
  : { input: { checked: false }, node: null });

function saveDialog() {
  const ask = askOf(state.mode);
  const label = descriptionField();
  const startAfter = startAfterBox();
  openDialog({
    title: t("saveQuestion"), label: t("save"),
    body: [paragraph(t("saveExplained", { s: size(state.world.bytes) })), label.node, startAfter.node],
    submit: () => ask("save", { label: label.input.value.trim(), startAfter: startAfter.input.checked }),
  });
  label.input.focus();
}

function editDialog(save) {
  const ask = askOf(state.mode);
  const label = descriptionField(save.label);
  openDialog({
    title: t("edit"), body: [label.node], label: t("saveText"),
    submit: () => ask("describe", { name: save.name, label: label.input.value.trim() }),
  });
  label.input.focus();
}

function differencesNote(save) {
  const changes = versionChanges(save.versions, state.world && state.world.versions);
  return changes.length > 0 ? el("div", { class: "note" }, paragraph(t("versionsDiffer")),
    el("ul", {}, changes.map((change) => el("li", {}, t("versionChange",
      { x: change.name, a: change.saved || t("absent"), b: change.installed || t("absent") }))))) : null;
}

function restoreDialog(save) {
  const ask = askOf(state.mode);
  const planned = el("div", { role: "status" }, paragraph(t("planChecking")));
  const startAfter = startAfterBox();
  let possible = false;
  let go = null;
  const consent = checkbox(t("understand"), { onchange: () => { go.disabled = !(possible && consent.input.checked); } });
  const steps = state.mode === "docker" ? ["stepDocker1", "stepDocker2", "stepDocker3"]
    : ["stepLocal1", "stepLocal2", "stepLocal3"];
  go = openDialog({
    title: t("restoreQuestion", { x: titleOf(save) }), label: t("restore"), ready: false,
    body: [paragraph(t("restoreExplained", { d: when(dateOf(save)) })),
      el("ol", {}, steps.map((step) => el("li", {}, t(step)))), differencesNote(save), planned, consent.node,
      startAfter.node],
    submit: () => ask("restore", { name: save.name, confirm: true, startAfter: startAfter.input.checked }),
  });
  ask("plan", { command: "restore", name: save.name }).then((plan) => {
    if (!plan.ok) {
      planned.replaceChildren(refusalNote(plan));
      return;
    }
    const numbers = { need: size(plan.needBytes), free: size(plan.freeBytes), reserve: size(plan.reserveBytes) };
    planned.replaceChildren(paragraph(t("planSpace", numbers)), warningList(plan.warnings) || "");
    possible = true;
    go.disabled = !consent.input.checked;
  });
}

/** Why some markets cannot be built, in the words of what the player can do. */
function missingText(missing) {
  if (missing.includes("sources")) return t("needsSources");
  if (missing.includes("place")) return t("needsPlace");
  return missing.length > 0 ? t("needsRust") : reasonText("EVEJS_FILE_MISSING");
}

function marketChoice(docker, onchange) {
  const options = Object.entries(MARKETS).map(([market, [name, hint]]) => {
    const input = el("input", { type: "radio", name: "market", value: market, disabled: true, onchange });
    const text = docker && market === "none" ? "marketNoneDocker" : hint;
    return { market, input, node: el("label", { class: "check" }, input, el("span", {}, t(name), el("small", {}, t(text)))) };
  });
  return {
    node: el("fieldset", {}, el("legend", {}, t("market")), options.map((option) => option.node)),
    value: () => (options.find((option) => option.input.checked) || { market: null }).market,
    allow(markets, wanted) {
      for (const { market, input } of options) input.disabled = !markets.includes(market);
      const possible = options.filter((option) => !option.input.disabled);
      const chosen = possible.find((option) => option.market === wanted) || possible[0];
      if (chosen) chosen.input.checked = true;
    },
  };
}

/** The rules of this page let no picture in by its address, so the small map is painted. */
async function paint(canvas, dataUrl) {
  try {
    const bytes = Uint8Array.from(atob(dataUrl.split(",")[1]), (char) => char.charCodeAt(0));
    const picture = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    Object.assign(canvas, { width: picture.width, height: picture.height });
    canvas.getContext("2d").drawImage(picture, 0, 0);
  } catch (_err) {
    canvas.hidden = true;
  }
}

function galaxyCard(galaxy) {
  const canvas = el("canvas", { "aria-hidden": "true" });
  paint(canvas, galaxy.picture);
  return el("div", { class: "galaxy" }, canvas, el("div", { class: "grow" }, el("b", {}, t("mapSeed", { x: galaxy.seed })),
    el("div", { class: "meta" }, t("mapShape", { a: galaxy.arms, n: galaxy.systems })),
    el("div", { class: "meta" }, t("mapZones", { h: galaxy.high, l: galaxy.low, n: galaxy.nullSec }))));
}

/**
 * The map of a new world: the normal one, or a galaxy that the player approves on the page of the wizard.
 * @param {{spiral?:boolean, galaxy?:object|null}} choice what the wizard brought back
 */
function mapChoice({ spiral = false, galaxy = null }, onchange, openWizard) {
  let problem = null;
  const more = el("div", { role: "status" });
  const option = (value, checked, name, hint) => {
    const input = el("input", { type: "radio", name: "map", value, checked });
    return { input, node: el("label", { class: "check" }, input, el("span", {}, t(name), el("small", {}, t(hint)))) };
  };
  const normal = option("normal", !spiral, "mapNormal", "mapNormalHint");
  const other = option("spiral", spiral, "mapSpiral", "mapSpiralHint");
  const show = () => {
    more.replaceChildren(...(other.input.checked ? [galaxy ? galaxyCard(galaxy) : paragraph(t("mapMissing")),
      problem && refusalNote(problem),
      button("map", t(galaxy ? "mapOther" : "mapPick"), openWizard)].filter(Boolean) : []));
    onchange();
  };
  normal.input.onchange = show;
  other.input.onchange = show;
  return {
    node: el("fieldset", {}, el("legend", {}, t("map")), normal.node, other.node, more),
    show,
    chosen: () => (other.input.checked ? galaxy : null),
    ready: () => !other.input.checked || (Boolean(galaxy) && !problem),
    refuse(refusal) {
      problem = refusal;
      show();
    },
  };
}

/** @param {object} [choice] what the player had chosen before the wizard was opened */
function createDialog(choice = {}) {
  const docker = state.mode === "docker";
  const { mode, galaxyPage } = state;
  const ask = askOf(mode);
  const planned = el("div", { role: "status" }, paragraph(t("newChecking")));
  const space = el("div", { role: "status" });
  let plan = null;
  let go = null;
  const refresh = () => {
    if (!plan) return;
    const numbers = { needBytes: plan.needs[market.value()], reserveBytes: plan.reserveBytes, freeBytes: plan.freeBytes };
    const fits = numbers.freeBytes >= numbers.needBytes + numbers.reserveBytes;
    space.replaceChildren(fits ? paragraph(t("newSpace", {
      need: size(numbers.needBytes), free: size(numbers.freeBytes), reserve: size(numbers.reserveBytes),
    })) : el("div", { class: "note bad" }, el("b", {}, t("spaceTitle")), paragraph(spaceText(numbers))));
    go.disabled = !(fits && consent.input.checked && (!map || map.ready()));
  };
  const market = marketChoice(docker, refresh);
  const keepSettings = checkbox(t("keepSettings"), { checked: choice.keepSettings !== false });
  const consent = checkbox(t("understand"), { onchange: refresh });
  const map = galaxyPage ? mapChoice(choice, refresh, () => {
    sessionStorage.setItem(CHOICE_KEY, JSON.stringify({
      open: true, mode, language, market: market.value() || choice.market, keepSettings: keepSettings.input.checked,
      spiral: true, galaxy: map.chosen(),
    }));
    location.assign(galaxyPage);
  }) : null;
  const galaxyOf = (galaxy) => (galaxy ? { galaxy: galaxy.id } : {});
  go = openDialog({
    title: t("newQuestion"), label: t("create"), ready: false,
    body: [paragraph(t("newExplained")), map && map.node, market.node, planned, keepSettings.node, space,
      el("p", { class: "meta" }, t("newTime")), consent.node],
    submit: () => ask("create", {
      market: market.value(), keepSettings: keepSettings.input.checked, confirm: true, ...galaxyOf(map && map.chosen()),
    }),
    onclose: () => sessionStorage.removeItem(CHOICE_KEY),
  });
  if (map) map.show();
  ask("plan", { command: "new", ...galaxyOf(map && choice.galaxy) }).then((answer) => {
    if (!answer.ok) {
      planned.replaceChildren(refusalNote(answer));
      return;
    }
    plan = answer;
    market.allow(plan.markets, choice.market);
    if (map && plan.galaxyProblem) map.refuse(plan.galaxyProblem);
    const limited = plan.markets.length < Object.keys(MARKETS).length;
    planned.replaceChildren(...[limited && el("div", { class: "note" }, paragraph(missingText(plan.missing))),
      warningList(plan.warnings)].filter(Boolean));
    refresh();
  });
}

/**
 * Opens the dialog of a new world again after the wizard, with what was chosen before. The choice stays until the
 * dialog closes, so the Back and Forward buttons of the browser keep it.
 */
function resumeNewWorld() {
  let choice = null;
  try {
    choice = JSON.parse(sessionStorage.getItem(CHOICE_KEY));
  } catch (_err) {
    // An unreadable choice is like none.
  }
  if (!choice || !choice.open) {
    sessionStorage.removeItem(CHOICE_KEY);
    return;
  }
  const mode = choice.mode || state.mode;
  if (mode && mode === state.mode && !state.operation) {
    createDialog({ ...choice, mode });
    return;
  }
  sessionStorage.removeItem(CHOICE_KEY);
  openDialog({ title: t("mapExpired"), body: [paragraph(t("mapExpiredText"))], label: t("dismiss"),
    submit: async () => ({ ok: true }) });
}

/** The server decides; this only spares the player typing a name in vain. */
const isLastUsable = (save) => save.usable
  && !state.saves.some((other) => other.name !== save.name && other.usable && !other.interrupted);

function deleteDialog(save) {
  const ask = askOf(state.mode);
  if (isLastUsable(save)) {
    openDialog({
      title: t("deleteQuestion", { x: titleOf(save) }), label: t("delete"), kind: "danger", ready: false,
      body: [el("div", { class: "note" }, paragraph(reasonText("LAST_SAVE")))],
    });
    return;
  }
  let go = null;
  const name = el("input", {
    type: "text", autocomplete: "off", spellcheck: false, oninput: () => { go.disabled = name.value !== save.name; },
  });
  go = openDialog({
    title: t("deleteQuestion", { x: titleOf(save) }), label: t("delete"), kind: "danger", ready: false,
    body: [paragraph(t("deleteExplained", { d: when(dateOf(save)) })),
      save.bytes > 0 && paragraph(t("deleteFrees", { s: size(save.bytes) })),
      el("label", { class: "field" }, el("span", {}, t("deleteName"), " ", el("code", {}, save.name)), name)],
    submit: () => ask("remove", { name: save.name, typed: name.value }),
  });
  name.focus();
}

function stopDialog() {
  const ask = askOf(state.mode);
  openDialog({
    title: t("stopQuestion"), body: [paragraph(t("stopExplained"))], label: t("stop"),
    submit: () => ask("server", { action: "stop", confirm: true }),
  });
}

function recoverDialog(direction, isNew) {
  const docker = state.mode === "docker";
  const ask = askOf(state.mode);
  let [title, text, label] = ["retryQuestion", "retryText", "retry"];
  if (direction === "back") {
    const explained = isNew ? "backDockerNew" : "backDocker";
    [title, text, label] = ["backQuestion", docker ? explained : "backLocal", "back"];
  } else if (isNew) [title, text, label] = ["againQuestion", docker ? "againDockerText" : "againText", "again"];
  openDialog({
    title: t(title), body: [paragraph(t(text))], label: t(label),
    submit: () => ask("recover", { direction, confirm: true }),
  });
}

/* ---------- page ---------- */

async function act(action, body) {
  const result = await (action === "mode" || action === "cancel" ? send(action, body)
    : askOf(state.mode)(action, body));
  await poll();
  if (!result.ok) $("page").prepend(refusalNote(result));
}

function progressNote(operation) {
  const progress = $("progress");
  if (!operation) {
    progress.replaceChildren();
    return;
  }
  const key = `${operation.id} ${language}`;
  if (progress.dataset.key !== key || !progress.firstChild) {
    progress.dataset.key = key;
    progress.replaceChildren(el("div", { class: "note" },
      el("b", {}, t(DOING[operation.type])),
      el("progress", { max: 1, "aria-label": t(DOING[operation.type]) }),
      el("div", { class: "row" }, el("span", { class: "meta grow" }, el("span", { role: "status" }), el("span")),
        button("cancel", t("cancel"), () => act("cancel"))),
      el("p", { class: "output" }), paragraph(t("keepOpen"))));
  }
  const { phase, phaseMs, doneBytes, totalBytes, cancellable, cancelled, build } = operation;
  const counted = totalBytes > 0 && ["copying", "staging", "verifying"].includes(phase);
  const bar = progress.querySelector("progress");
  if (counted) bar.value = doneBytes / totalBytes;
  else bar.removeAttribute("value");
  const [status, amount] = progress.querySelectorAll(".meta span");
  let what = build ? STEPS[build.step] : PHASES[phase] || "phaseFinishing";
  if (operation.type === "stop") what = "phaseStopping";
  if (operation.type === "start") what = "phaseStarting";
  if (cancelled) what = "phaseCancelling";
  if (status.textContent !== t(what)) status.textContent = t(what);
  const part = counted ? doneBytes / totalBytes : 0;
  const minutes = part > MIN_PART_DONE && phaseMs > MIN_PHASE_MS ? (phaseMs * (1 - part)) / part / MINUTE_MS : null;
  const left = minutes < 1 ? t("lessThanMinute") : t("minutesLeft", { n: Math.ceil(minutes) });
  const facts = [];
  if (build) facts.push(t("stepCount", { a: build.number, b: build.count }));
  if (build && phaseMs >= MINUTE_MS) facts.push(t("minutesPassed", { n: Math.floor(phaseMs / MINUTE_MS) }));
  if (counted) facts.push(t("amount", { a: size(doneBytes), b: size(totalBytes) }));
  if (minutes !== null) facts.push(left);
  amount.textContent = facts.length > 0 ? `: ${facts.join(", ")}` : "";
  const output = progress.querySelector(".output");
  output.textContent = (build && build.line) || "";
  output.hidden = !output.textContent;
  progress.querySelector("button").hidden = !cancellable;
}

const closedResult = () => Number(sessionStorage.getItem(CLOSED_KEY) || 0);

/** @param {boolean} choosing the page also shows the choices after an unfinished operation, which tell more */
function resultNote(last, choosing = false) {
  if (!last || last.id <= closedResult() || last.mode !== state.mode) return null;
  // The page has a note of its own about a missing market, which stays after this one is closed.
  const canStart = !(last.warnings || []).some(({ code }) => code === "MARKET_MISSING");
  const warnings = (last.warnings || []).filter(({ code }) => code !== "MARKET_MISSING");
  const close = button("close-result", t("dismiss"), () => {
    sessionStorage.setItem(CLOSED_KEY, String(last.id));
    draw();
  }, { kind: "close" });
  if (last.ok) {
    if (!DONE[last.type]) return null;
    const kept = last.type !== "save" && last.save;
    const isNew = last.type === "new";
    return el("div", { class: "note good" }, close, el("b", {}, t(DONE[last.type])),
      isNew && canStart && paragraph(t(last.mode === "docker" ? "newDoneDocker" : "newDoneLocal")),
      isNew && paragraph(t("newDoneCharacters")), kept && paragraph(t("previousKept")),
      last.serverStarted && paragraph(t("serverStarted")), warningList(warnings));
  }
  const cancelled = last.reason === "CANCELLED";
  const world = !choosing && { true: "worldIntact", false: "worldBroken" }[last.worldIntact];
  const numbers = last.reason === "NO_SPACE" && Number.isFinite(last.needBytes);
  return el("div", { class: cancelled ? "note" : "note bad", role: "alert" }, close,
    el("b", {}, t(cancelled ? "cancelledDone" : FAILED[last.type] || "failed")),
    paragraph(numbers ? spaceText(last) : reasonText(last.reason)), world && paragraph(t(world)),
    !choosing && last.worldIntact === false && last.save && paragraph(t("worldSafeIn", { x: last.save })),
    (last.partialVolume || last.partialFolder) && paragraph(t("partialLeft")), warningList(warnings),
    !cancelled && technical(last.reason, last.detail));
}

function unfinishedNote(unfinished, usable) {
  if (unfinished.problem) {
    return refusalNote({ reason: "OPERATION_UNREADABLE", detail: unfinished.problem }, t("unfinishedTitle"));
  }
  const isNew = unfinished.type === "new";
  const directions = [];
  if (unfinished.save) directions.push("back");
  if (FORWARD_PHASES.includes(unfinished.phase)) directions.push("retry");
  if (isNew && ["BUILDING", "FINISHING"].includes(unfinished.phase)) directions.reverse();
  let text = "unfinishedText";
  if (!unfinished.save) text = "unfinishedNoSave";
  else if (isNew) text = NEW_TEXTS[unfinished.phase] || "emptyingText";
  const words = { d: when(stampDate(unfinished.stamp)), x: t(STEPS[unfinished.step] || "") };
  return el("div", { class: "note bad", role: "alert" }, el("b", {}, t(isNew ? "buildingTitle" : "unfinishedTitle")),
    paragraph(t(text, words)),
    directions.length > 0 && el("div", { class: "row" }, directions.map((direction, i) => button(direction,
      t(isNew && direction === "retry" ? "again" : direction), () => recoverDialog(direction, isNew),
      { kind: i === 0 ? "primary" : null, disabled: !usable }))));
}

function runningNote(world, docker) {
  if (world.running === "no") return null;
  if (world.running === "unknown") return refusalNote({ reason: world.runningReason, detail: world.runningDetail });
  if (docker && world.runningReason !== "SERVER_RUNNING") {
    return refusalNote({ reason: world.runningReason, detail: world.runningDetail });
  }
  return el("div", { class: "note" }, el("b", {}, t(docker ? "runningDocker" : "runningLocal")),
    paragraph(t(docker ? "runningDockerHint" : "runningLocalHint")), technical(world.runningReason, world.runningDetail));
}

function serverState(world) {
  if (world.running === "no") return ["state", "serverOff"];
  if (world.running === "unknown") return ["state unsure", "serverUnknown"];
  return world.runningReason === "SERVER_RUNNING" ? ["state on", "serverOn"] : ["state on", "inUse"];
}

function worldSection(world, view) {
  const { busy, docker, blocked, newest } = view;
  const fact = (key, value) => el("div", {}, el("dt", {}, t(key)), el("dd", {}, value));
  const [kind, text] = serverState(world);
  let control = null;
  if (docker && world.running === "no") {
    control = button("server", t("start"), () => act("server", { action: "start" }),
      { disabled: busy || state.worldBroken || Boolean(world.unfinished) || world.market === false });
  } else if (docker && world.runningReason === "SERVER_RUNNING") {
    control = button("server", t("stop"), stopDialog, { disabled: busy });
  }
  const versions = world.versions || { evejs: null, mods: {} };
  const mods = Object.entries(versions.mods || {}).map(([name, version]) => `${name} ${version}`).join(", ");
  const fold = (id, title, content) => el("details", { "data-id": id }, el("summary", { "data-id": `${id}-title` }, title),
    paragraph(content));
  const actions = [
    button("save", t("save"), saveDialog, { kind: "primary", disabled: blocked || view.noSpace || !world.exists }),
    button("create", t("create"), () => createDialog(), { disabled: blocked }),
  ];
  return el("section", { class: "world", "aria-labelledby": "world-title" },
    el("div", { class: "row" }, el("h2", { class: "grow", id: "world-title" }, t("world")),
      el("span", { class: kind }, t(text)), control),
    el("dl", {}, fact("size", size(world.bytes)), fact("evejs", versions.evejs || t("unknown")),
      fact("lastSave", newest ? when(dateOf(newest)) : t("never")), fact("free", size(world.freeBytes))),
    fold("mods", t("mods"), mods || t("noMods")), fold("contents", t("contents"), t("contentsText")),
    el("div", { class: "row" }, actions));
}

function saveRow(save, view) {
  const title = titleOf(save);
  const changes = versionChanges(save.versions, view.versions);
  const facts = [when(dateOf(save))];
  if (!save.usable) facts.push(reasonText(save.reason));
  else if (save.versions && view.versions) facts.push(t(changes.length > 0 ? "otherVersions" : "sameVersions"));
  const automatic = save.kind !== "manual";
  const named = (key) => `${t(key)}: ${title}`;
  const actions = [
    button(`restore ${save.name}`, t("restore"), () => restoreDialog(save),
      { disabled: !view.canRestore || !save.usable, label: named("restore") }),
    button(`edit ${save.name}`, t("edit"), () => editDialog(save),
      { disabled: view.busy || save.name.startsWith("."), label: named("edit") }),
    button(`delete ${save.name}`, t("delete"), () => deleteDialog(save),
      { kind: "danger", disabled: !view.canDelete || save.name === view.needed, label: named("delete") }),
  ];
  return el("li", {},
    el("div", {}, el("div", { class: "label", title: save.name }, title,
      automatic && el("span", { class: "tag" }, t("automatic")),
      !save.usable && el("span", { class: "tag bad" }, t("incomplete")),
      save.usable && save.interrupted && el("span", { class: "tag bad" }, t("interrupted"))),
    el("div", { class: "meta" }, facts.join(" · "))),
    el("div", { class: "size" }, save.bytes > 0 ? size(save.bytes) : ""), el("div", { class: "row" }, actions));
}

function savesSection(view) {
  const { saves } = view;
  const total = t("total", { n: saves.length, s: size(saves.reduce((sum, save) => sum + save.bytes, 0)) });
  const head = el("div", { class: "listhead" }, el("h2", {}, t("saves")), saves.length > 0 && el("span", {}, total));
  if (state.savesProblem) return [head, refusalNote(state.savesProblem, t("savesProblemTitle"))];
  if (saves.length === 0) return [head, paragraph(t("noSaves"))];
  return [head, el("ul", { class: "saves" }, saves.map((save) => saveRow(save, view)))];
}

function worldPage() {
  const { world, problem, operation } = state;
  const docker = state.mode === "docker";
  if (!state.measured) return [resultNote(state.last), el("p", { class: "path", role: "status" }, t("reading"))];
  const saves = [...state.saves].sort((a, b) => (dateOf(b) || 0) - (dateOf(a) || 0));
  const busy = Boolean(operation) || !connected;
  const stopped = Boolean(world) && world.running === "no";
  const unfinished = world && world.unfinished;
  const readable = stopped && !busy;
  const view = {
    busy, docker, saves, versions: world && world.versions, newest: saves.find((save) => save.usable),
    blocked: !readable || Boolean(unfinished), needed: unfinished && unfinished.save,
    canDelete: Boolean(world) && !busy && (!unfinished || (docker && Boolean(unfinished.save))),
    canRestore: readable && (world.exists || !docker) && (!unfinished || (docker && !unfinished.save)),
    noSpace: Boolean(world) && world.bytes !== null && world.freeBytes !== null
      && world.freeBytes < world.bytes + state.reserveBytes,
  };
  const needs = world && { needBytes: world.bytes, reserveBytes: state.reserveBytes, freeBytes: world.freeBytes };
  return [
    world && el("p", { class: "path" }, docker ? t("dockerPlace", { x: world.location }) : world.location),
    state.guessed && !docker && el("div", { class: "note" }, el("b", {}, t("dockerSilentTitle")),
      paragraph(t("dockerSilent")), el("div", { class: "row" },
        button("keep", t("dockerSilentKeep"), () => act("mode", { mode: "local" }), { disabled: busy }))),
    !operation && resultNote(state.last, Boolean(unfinished)),
    problem && refusalNote(problem, t("problemTitle")),
    unfinished && !operation && unfinishedNote(unfinished, readable),
    world && !operation && runningNote(world, docker),
    world && world.exists && view.noSpace && el("div", { class: "note bad" }, el("b", {}, t("spaceTitle")),
      paragraph(spaceText(needs))),
    docker && stopped && !unfinished && !operation && state.worldBroken && el("div", { class: "note bad" },
      paragraph(t("startBlocked"))),
    docker && stopped && !unfinished && !operation && !state.worldBroken && world.market === false
      && el("div", { class: "note" }, paragraph(reasonText("MARKET_MISSING"))),
    world && !world.exists && !unfinished && el("div", { class: "note" }, el("b", {}, t("noWorldTitle")),
      paragraph(t(docker ? "noWorldDocker" : "noWorldLocal")), !docker && el("div", { class: "row" },
        button("create", t("create"), () => createDialog(), { kind: "primary", disabled: view.blocked }))),
    world && (world.exists || unfinished) && worldSection(world, view),
    ...savesSection(view),
  ];
}

function askPage() {
  const choice = (mode, text) => el("button", {
    type: "button", "data-id": `choose ${mode}`, class: state.preferred === mode ? "preferred" : null,
    onclick: () => act("mode", { mode }),
  }, el("b", {}, t(mode)), el("small", {}, t(text)));
  return [el("section", { class: "screen" }, el("h2", {}, t("askTitle")), paragraph(t("askText")),
    el("div", { class: "choices" }, choice("docker", "askDocker"), choice("local", "askLocal")))];
}

function nothingPage() {
  return [el("section", { class: "screen" }, el("h2", {}, t("noneTitle")),
    paragraph(t(state.found.docker === "no" ? "noneDocker" : "noneDockerOff")), paragraph(t("noneLocal")),
    paragraph(t("noneAgain")))];
}

function pageContent() {
  const lost = connected ? null : el("div", { class: "note bad", role: "alert" }, el("b", {}, t("lostTitle")),
    paragraph(t("lostText")));
  if (!state) return [lost || paragraph(t("looking"))];
  let content = nothingPage;
  if (state.mode) content = worldPage;
  else if (state.ask) content = askPage;
  else if (state.detecting) return [lost, el("p", { role: "status" }, t("looking"))];
  return [lost, ...content()];
}

function segment(id, label, items, current, choose, disabled) {
  const group = $(id);
  group.setAttribute("aria-label", label);
  group.replaceChildren(...items.map(([value, text]) => el("button", {
    type: "button", "data-id": `${id} ${value}`, "aria-pressed": String(value === current), disabled,
    onclick: () => choose(value),
  }, text)));
}

async function setLanguage(value) {
  language = value;
  draw();
  await send("settings", { language: value });
}

/** Draws only when something other than the progress changed, so the page does not move under the pointer. */
function draw() {
  progressNote(connected && state ? state.operation : null);
  const picture = JSON.stringify([language, connected, closedResult(),
    state && { ...state, operation: state.operation && state.operation.id }]);
  if (picture === shown) return;
  shown = picture;
  document.documentElement.lang = language;
  sessionStorage.setItem(LANGUAGE_KEY, language);
  const focused = document.activeElement && document.activeElement.dataset.id;
  const page = $("page");
  const open = [...page.querySelectorAll("details[open][data-id]")].map((node) => node.dataset.id);
  segment("modes", t("modeLabel"), [["docker", t("docker")], ["local", t("local")]], state && state.mode,
    (mode) => act("mode", { mode }), !state || !connected || Boolean(state.operation));
  segment("languages", t("languageLabel"), [["en", "EN"], ["pl", "PL"]], language, setLanguage, false);
  page.replaceChildren(...pageContent().filter(Boolean));
  $("footer").textContent = t("footer");
  for (const id of open) {
    const node = page.querySelector(`details[data-id="${CSS.escape(id)}"]`);
    if (node) node.open = true;
  }
  const target = focused && !$("dialog").open && document.querySelector(`[data-id="${CSS.escape(focused)}"]`);
  if (target) target.focus({ preventScroll: true });
}

async function poll() {
  clearTimeout(timer);
  const first = !state;
  try {
    const next = await request("/api/state");
    connected = next.ok;
    if (next.ok) {
      if (!state && next.language) language = next.language;
      state = next;
    }
  } catch (_err) {
    connected = false;
  }
  draw();
  if (first && state) resumeNewWorld();
  const waiting = connected && (state.operation || state.detecting || state.measuring || (state.mode && !state.measured));
  clearTimeout(timer);
  timer = setTimeout(poll, waiting ? BUSY_POLL_MS : IDLE_POLL_MS);
}

function takeToken() {
  const given = /^#t=([\w-]+)$/.exec(location.hash);
  if (given) {
    sessionStorage.setItem(TOKEN_KEY, given[1]);
    sessionStorage.removeItem(CLOSED_KEY);
    sessionStorage.removeItem(CHOICE_KEY);
    history.replaceState(null, "", "/");
  }
  token = sessionStorage.getItem(TOKEN_KEY) || "";
}

takeToken();
draw();
poll();
