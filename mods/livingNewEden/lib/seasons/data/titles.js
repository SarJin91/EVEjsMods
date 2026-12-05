"use strict";

const { langMap, templateIn } = require("../../i18n/content");
const { LANGUAGES } = require("../../i18n.js");

const TIERS = Object.freeze(["CHAMPION", "HERO", "VETERAN", "PARTICIPANT"]);

const TITLES = Object.freeze(Object.fromEntries(TIERS.map((tier) => [tier, langMap(`season.title.${tier}`)])));

function titleOf(tier, seasonNo, language) {
  if (!Object.prototype.hasOwnProperty.call(TITLES, tier)) return null;
  const text = templateIn(LANGUAGES.includes(language) ? language : "en", `season.title.${tier}`);
  return text ? text.replace("{n}", String(seasonNo)) : null;
}

module.exports = { TITLES, titleOf };
