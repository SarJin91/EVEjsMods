/* global GALAXIES, HOST, MAP, MAP_TEXTS, SPEC, WIZARD_TEXTS */
/* global TEXT:writable */
(async () => {
  "use strict";

  const BASIC = ["arms", "systemsPerFaction", "laneLightYears", "innerLowShare", "outerLowShare"];
  const MORE = Object.keys(SPEC).filter((key) => !BASIC.includes(key));
  const SETTLE_MS = 250;
  const language = WIZARD_TEXTS[HOST.language] ? HOST.language : "en";
  const words = WIZARD_TEXTS[language];
  TEXT = MAP_TEXTS[language];

  const percent = (digits) => (value) => `${(value * 100).toFixed(digits)}%`;
  /** The step of the slider and the way its value is written. */
  const SLIDERS = {
    systemsPerFaction: { step: 5, show: String },
    laneLightYears: { step: 0.1, show: (value) => `${value.toFixed(1)} ${words.lightYears}` },
    innerLowShare: { step: 0.05, show: percent(0) },
    outerLowShare: { step: 0.05, show: percent(0) },
    pitchDeg: { step: 1, show: (value) => `${value}°` },
    armWidth: { step: 0.01, show: percent(0) },
    interarmDensity: { step: 0.005, show: percent(1) },
    targetDegree: { step: 0.1, show: (value) => value.toFixed(1) },
  };

  const byId = (id) => document.getElementById(id);
  const defaults = () => Object.fromEntries(Object.entries(SPEC).map(([key, { def }]) => [key, def]));
  const newSeed = () => Math.random().toString(36).slice(2, 8).toUpperCase();
  /** changes counts what the player did; due: the settings wait for their galaxy. */
  const state = { seed: newSeed(), values: defaults(), current: null, spiral: true, timer: 0, changes: 0, due: false,
    asking: false };

  function make(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function tell(message, bad) {
    byId("status").textContent = message || "";
    byId("status").className = bad ? "bad" : "";
    byId("status").hidden = !message;
  }

  function keepOnly(ids) {
    for (let at = GALAXIES.length - 1; at >= 0; at -= 1) {
      if (!ids.includes(GALAXIES[at].proposal)) GALAXIES.splice(at, 1);
    }
  }

  function add({ id, galaxy }) {
    const item = { ...galaxy, proposal: id, title: galaxy.seed };
    GALAXIES.push(item);
    return item;
  }

  function select(item) {
    clearTimeout(state.timer);
    Object.assign(state, { current: item, seed: item.seed, due: false, changes: state.changes + 1 });
    for (const key of Object.keys(state.values)) state.values[key] = item.params[key];
    MAP.show(item);
    tell(null);
    fillSettings();
    update();
  }

  /** One request at a time: while one runs, only the newest settings wait. */
  async function generate() {
    Object.assign(state, { current: null, due: true, changes: state.changes + 1 });
    tell(words.making);
    if (state.asking) {
      update();
      return;
    }
    state.asking = true;
    update();
    while (state.due) {
      state.due = false;
      const asked = state.changes;
      const result = await HOST.propose({ seed: state.seed, params: { ...state.values } });
      const item = result.ok ? add(result) : null;
      if (item) keepOnly(result.ids);
      const replaced = state.current !== null && !GALAXIES.includes(state.current);
      if (item && (asked === state.changes || replaced)) select(item);
      else if (asked === state.changes) {
        tell(result.message || words.reasons[result.reason] || words.reasons.GENERATOR_FAILED, true);
      } else update();
    }
    state.asking = false;
    update();
  }

  function later() {
    clearTimeout(state.timer);
    Object.assign(state, { current: null, due: false, changes: state.changes + 1 });
    tell(words.making);
    update();
    state.timer = setTimeout(generate, SETTLE_MS);
  }

  function setting(key) {
    const spec = SPEC[key];
    const box = make("div", undefined, "setting");
    if (key === "arms") {
      const group = make("div", undefined, "group");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", spec.label[language]);
      for (let arms = spec.min; arms <= spec.max; arms += 1) {
        const choice = make("button", arms, state.values.arms === arms ? "on" : "");
        choice.type = "button";
        choice.setAttribute("aria-pressed", String(state.values.arms === arms));
        choice.onclick = () => {
          state.values.arms = arms;
          fillSettings();
          later();
        };
        group.append(choice);
      }
      box.append(make("div", spec.label[language], "label"), group);
    } else {
      const { step, show } = SLIDERS[key];
      const label = make("label", spec.label[language]);
      const output = make("output", show(state.values[key]));
      const range = Object.assign(make("input"), { type: "range", min: spec.min, max: spec.max, step, id: key });
      range.value = state.values[key];
      label.htmlFor = key;
      label.append(output);
      range.oninput = () => {
        state.values[key] = Number(range.value);
        output.textContent = show(state.values[key]);
        later();
      };
      box.append(label, range);
    }
    box.append(make("small", spec.description[language]));
    return box;
  }

  function fillSettings() {
    byId("seed").value = state.seed;
    byId("basic").replaceChildren(...BASIC.map(setting));
    byId("more").replaceChildren(...MORE.map(setting));
  }

  function historyItem(item) {
    const shown = item === state.current;
    const button = make("button", undefined, shown ? "on" : "");
    button.type = "button";
    // A proposal chosen during a draw could be pushed out by the drawn one, so the history waits for the draw.
    button.disabled = state.asking;
    button.setAttribute("aria-pressed", String(shown));
    button.append(MAP.thumbnail(item), make("span", item.seed),
      make("small", `${item.params.arms} ${words.armsShort} · ${item.params.systemsPerFaction} ${words.perFaction}`));
    button.onclick = () => select(item);
    return button;
  }

  function update() {
    const { spiral } = state;
    byId("plainMap").hidden = spiral;
    byId("settings").inert = !spiral;
    byId("settings").classList.toggle("off", !spiral);
    for (const id of ["info", "history"]) byId(id).classList.toggle("away", !spiral);
    for (const [id, on] of [["normal", !spiral], ["spiral", spiral]]) {
      byId(id).classList.toggle("on", on);
      byId(id).setAttribute("aria-pressed", String(on));
    }
    byId("next").disabled = spiral && !state.current;
    byId("history").replaceChildren(...GALAXIES.map(historyItem));
  }

  function choose() {
    const { current } = state;
    if (!state.spiral) HOST.choose(null);
    else HOST.choose({ id: current.proposal, galaxy: current, picture: MAP.thumbnail(current) });
  }

  document.documentElement.lang = language;
  document.title = words.title;
  for (const node of document.querySelectorAll("[data-text]")) node.textContent = words[node.dataset.text];
  for (const node of document.querySelectorAll("[data-map-text]")) node.textContent = TEXT[node.dataset.mapText];
  for (const [id, text] of [["seed", words.seed], ["kind", words.mapKind], ["history", words.history]]) {
    byId(id).setAttribute("aria-label", text);
  }
  byId("normal").onclick = () => {
    state.spiral = false;
    update();
  };
  byId("spiral").onclick = () => {
    state.spiral = true;
    update();
  };
  byId("again").onclick = () => {
    clearTimeout(state.timer);
    state.seed = newSeed();
    fillSettings();
    generate();
  };
  byId("seed").onchange = () => {
    state.seed = byId("seed").value.trim() || newSeed();
    fillSettings();
    later();
  };
  byId("reset").onclick = () => {
    state.values = defaults();
    fillSettings();
    later();
  };
  byId("next").onclick = choose;
  byId("back").onclick = () => HOST.leave();

  fillSettings();
  update();
  const { proposals, chosen } = await HOST.start();
  proposals.forEach(add);
  const shown = GALAXIES.find((item) => item.proposal === chosen) || GALAXIES.at(-1);
  if (shown) select(shown);
  else generate();
})();
