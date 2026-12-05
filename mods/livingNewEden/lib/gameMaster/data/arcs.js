"use strict";

const { withTexts, langMap } = require("../../i18n/content");
const { LANGUAGES } = require("../../i18n.js");

const TEXT_FIELDS = Object.freeze(["title", "hook", "notice", "won", "lost"]);

function textsOf(key) {
  const byField = Object.fromEntries(TEXT_FIELDS.map((f) => [f, langMap(`gm.arc.${key}.${f}`)]));
  const out = {};
  for (const lang of LANGUAGES) {
    const fields = {};
    for (const f of TEXT_FIELDS) Object.defineProperty(fields, f, { enumerable: true, get: () => byField[f][lang] });
    out[lang] = Object.freeze(fields);
  }
  return Object.freeze(out);
}

const arc = (fields) => Object.freeze(withTexts({ ...fields, texts: textsOf(fields.key) },
  { labelNoun: `site.gm.${fields.key}.name` }));

const ARCS = Object.freeze({
  DEFECTOR: arc({
    key: "DEFECTOR",
    weight: 2,
    needsActor: true,
    stepKinds: Object.freeze(["NEWS", "NOTICE", "SITE", "WAIT"]),
    requiredKinds: Object.freeze(["SITE"]),
    securityClasses: Object.freeze(["lowsec", "nullsec"]),
    siteTemplate: "ded_complex",
    templateSteps: Object.freeze([Object.freeze({ t: "NEWS" }), Object.freeze({ t: "NOTICE" }),
      Object.freeze({ t: "SITE", hours: 8 })]),
  }),
  MUTINY: arc({
    key: "MUTINY",
    weight: 3,
    needsActor: false,
    stepKinds: Object.freeze(["NEWS", "NOTICE", "SITE", "WAIT"]),
    requiredKinds: Object.freeze(["SITE"]),
    securityClasses: Object.freeze(["lowsec", "nullsec"]),
    siteTemplate: "pirate_outpost",
    templateSteps: Object.freeze([Object.freeze({ t: "NEWS" }), Object.freeze({ t: "NOTICE" }),
      Object.freeze({ t: "SITE", hours: 6 }), Object.freeze({ t: "WAIT", hours: 2 })]),
  }),
  SMUGGLER_CACHE: arc({
    key: "SMUGGLER_CACHE",
    weight: 2,
    needsActor: false,
    stepKinds: Object.freeze(["NEWS", "NOTICE", "SITE"]),
    requiredKinds: Object.freeze(["SITE"]),
    securityClasses: Object.freeze(["lowsec", "nullsec"]),
    siteTemplate: "battle_relics",
    templateSteps: Object.freeze([Object.freeze({ t: "NEWS" }), Object.freeze({ t: "SITE", hours: 6 })]),
  }),
  WAR_RUMOUR: arc({
    key: "WAR_RUMOUR",
    weight: 1,
    needsActor: false,
    stepKinds: Object.freeze(["NEWS", "NOTICE", "WAIT"]),
    requiredKinds: Object.freeze([]),
    securityClasses: Object.freeze(["highsec", "lowsec", "nullsec"]),
    siteTemplate: null,
    templateSteps: Object.freeze([Object.freeze({ t: "NEWS" }), Object.freeze({ t: "NOTICE" }),
      Object.freeze({ t: "WAIT", hours: 6 })]),
  }),
});

function arcOf(key) {
  return typeof key === "string" && Object.prototype.hasOwnProperty.call(ARCS, key) ? ARCS[key] : null;
}

function fillTemplate(template, names) {
  return String(template).replace(/\{(system|region|faction|actor)\}/g, (_m, k) => {
    const v = names && typeof names[k] === "string" ? names[k] : "";
    return v;
  });
}

module.exports = { ARCS, arcOf, fillTemplate };
