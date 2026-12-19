"use strict";

const ENGLISH = "en";

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPositiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function idOrNull(value) {
  return isPositiveInteger(value) ? value : null;
}

function numberOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function integerOr(value, fallback) {
  return Number.isSafeInteger(value) ? value : fallback;
}

function translationsOf(entry) {
  const overrides = entry && isPlainObject(entry.overrides) ? entry.overrides : null;
  return overrides && isPlainObject(overrides.translations) ? overrides.translations : {};
}

function textsOf(english, translations, key) {
  const texts = {};
  if (typeof english === "string") texts[ENGLISH] = english;
  for (const [language, text] of Object.entries(translations)) {
    if (language === ENGLISH || !isPlainObject(text) || typeof text[key] !== "string") continue;
    texts[language] = text[key];
  }
  return texts;
}

function typeEntriesOf(plan, entries) {
  const acceptedFiles = new Set(plan.packs.map((pack) => pack.file));
  const byTypeID = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !acceptedFiles.has(entry.file) || !isPlainObject(entry.pack) || !Array.isArray(entry.pack.types)) continue;
    for (const type of entry.pack.types) {
      if (isPlainObject(type) && isPositiveInteger(type.typeID)) byTypeID.set(type.typeID, type);
    }
  }
  return byTypeID;
}

function buildCatalog(plan, entries, { categoryNames = new Map(), attributeNameOf = null } = {}) {
  const typeEntries = typeEntriesOf(plan, entries);
  const definitionByBlueprint = new Map();
  const blueprintByProduct = new Map();
  for (const pack of plan.packs) {
    for (const definition of pack.definitions || []) {
      definitionByBlueprint.set(definition.blueprintTypeID, definition);
      blueprintByProduct.set(definition.productTypeID, definition.blueprintTypeID);
    }
  }
  const nameOfCategory = (categoryID) => (categoryNames && categoryNames.get(categoryID)) || "";
  const types = [];
  const records = new Map();
  for (const pack of plan.packs) {
    const sourceByTypeID = new Map((pack.sources || []).map((source) => [source.typeID, source]));
    for (const row of pack.typeRows) {
      const source = sourceByTypeID.get(row.typeID) || null;
      const translations = translationsOf(typeEntries.get(row.typeID));
      const categoryID = integerOr(row.categoryID, 0);
      const definition = definitionByBlueprint.get(row.typeID) || null;
      const type = Object.freeze({
        typeID: row.typeID,
        packID: pack.packID,
        sourceTypeID: source ? source.sourceTypeID : null,
        name: typeof row.name === "string" ? row.name : "",
        names: Object.freeze(textsOf(row.name, translations, "name")),
        groupID: integerOr(row.groupID, 0),
        groupName: typeof row.groupName === "string" ? row.groupName : "",
        categoryID,
        categoryName: nameOfCategory(categoryID),
        published: row.published === true,
        marketGroupID: idOrNull(row.marketGroupID),
        iconID: idOrNull(row.iconID),
        blueprintTypeID: blueprintByProduct.has(row.typeID) ? blueprintByProduct.get(row.typeID) : null,
        productTypeID: definition ? definition.productTypeID : null,
      });
      types.push(type);
      records.set(row.typeID, { type, row, source, definition, translations });
    }
  }

  const attributeName = (attributeID) => {
    const name = typeof attributeNameOf === "function" ? attributeNameOf(attributeID) : null;
    return typeof name === "string" && name !== "" ? name : null;
  };

  function detailOf(typeID) {
    const record = records.get(typeID);
    if (!record) return null;
    const { type, row, source, definition, translations } = record;
    const attributes = Object.entries((source && source.dogmaAttributes) || {})
      .map(([key, value]) => ({ attributeID: Number(key), name: attributeName(Number(key)), value }))
      .sort((a, b) => a.attributeID - b.attributeID);
    return {
      ...type,
      names: { ...type.names },
      description: typeof row.description === "string" ? row.description : null,
      descriptions: textsOf(row.description, translations, "description"),
      basePrice: numberOrNull(row.basePrice),
      volume: numberOrNull(row.volume),
      capacity: numberOrNull(row.capacity),
      attributes,
      effects: source && Array.isArray(source.dogmaEffects) ? [...source.dogmaEffects] : [],
      activities: definition ? structuredClone(definition.activities) : null,
      maxProductionLimit: definition ? definition.maxProductionLimit : null,
    };
  }

  return { types: Object.freeze(types), detailOf };
}

module.exports = { buildCatalog };
