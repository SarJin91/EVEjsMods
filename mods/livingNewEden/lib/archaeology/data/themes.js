"use strict";

const { withTexts, langMap, listKeys, templateIn } = require("../../i18n/content");

const enLabels = (fields) => Object.freeze(Object.defineProperties({}, Object.fromEntries(Object.entries(fields)
  .map(([field, key]) => [field, { get: () => templateIn("en", key), enumerable: true }]))));

// The vendor container label must stay ASCII (dungeonSites extraContainers), so it is always rendered in English.
const theme = (key, analyzer) => Object.freeze(withTexts({
  analyzer,
  adjective: langMap(`archaeology.theme.${key}.adjective`),
  containerLabel: langMap(`archaeology.theme.${key}.container`),
  archiveLabel: enLabels({ stage: `site.archaeology.${key}.archiveStage`,
    final: `site.archaeology.${key}.archiveFinal` }),
}, { siteLabel: `site.archaeology.${key}.name` }));

const THEMES = Object.freeze({
  JOVE: theme("JOVE", "data"),
  DRIFTER: theme("DRIFTER", "relic"),
});

const LORE_KEYS = Object.freeze({
  JOVE: listKeys("archaeology.lore.JOVE"),
  DRIFTER: listKeys("archaeology.lore.DRIFTER"),
});

const TEXT_FIELDS = Object.freeze(["start", "hint", "hostile", "found", "lore", "stolen", "end", "hintWh", "whClosed",
  "stolenEnd"]);

module.exports = { THEMES, LORE_KEYS, TEXT_FIELDS };
