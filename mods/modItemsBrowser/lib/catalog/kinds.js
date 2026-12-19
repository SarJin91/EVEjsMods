"use strict";

const OTHER = "other";

const KIND_CATEGORIES = Object.freeze([
  ["ship", [6]],
  ["module", [7, 32, 66]],
  ["charge", [8]],
  ["drone", [18, 87]],
  ["blueprint", [9]],
  ["structure", [65]],
  ["deployable", [22]],
  ["starbase", [23]],
  ["commodity", [4, 17, 25, 43]],
  ["planetary", [41]],
  ["implant", [20]],
  ["skill", [16]],
]);

const KIND_ORDER = Object.freeze([...KIND_CATEGORIES.map(([kind]) => kind), OTHER]);

const KIND_BY_CATEGORY = new Map(KIND_CATEGORIES.flatMap(([kind, ids]) => ids.map((id) => [id, kind])));

function kindOf(categoryID) {
  return KIND_BY_CATEGORY.get(categoryID) || OTHER;
}

module.exports = { KIND_ORDER, OTHER, kindOf };
