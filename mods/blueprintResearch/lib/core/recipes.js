"use strict";

const KIND = Object.freeze({ ITEM: "item", RAW: "raw", CYCLE: "cycle", REPEAT: "repeat", CUT: "cut" });
const RECIPE_ACTIVITIES = Object.freeze(["manufacturing", "reaction"]);
const NONE = Object.freeze([]);

function positiveInt(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function hasRecipe(row) {
  return Boolean(row) && RECIPE_ACTIVITIES.includes(row.activity) && Array.isArray(row.materials)
    && row.materials.length > 0 && positiveInt(row.productTypeId) > 0;
}

function recipeRank(row) {
  return row.activity === "manufacturing" ? 0 : 1;
}

function pickRecipes(rows, catalog) {
  const byProduct = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!hasRecipe(row)) continue;
    const productTypeId = positiveInt(row.productTypeId);
    const list = byProduct.get(productTypeId) || [];
    list.push(row);
    byProduct.set(productTypeId, list);
  }
  const picked = new Map();
  for (const [productTypeId, list] of byProduct) {
    const entry = catalog && typeof catalog.byProduct === "function" ? catalog.byProduct(productTypeId) : null;
    const own = entry ? list.find((row) => positiveInt(row.blueprintTypeId) === entry.blueprintTypeId) : null;
    const sorted = [...list].sort((a, b) => recipeRank(a) - recipeRank(b)
      || positiveInt(a.blueprintTypeId) - positiveInt(b.blueprintTypeId));
    picked.set(productTypeId, own || sorted[0]);
  }
  return picked;
}

function valueOf(typeId, quantity, typeFacts) {
  const facts = typeof typeFacts === "function" ? typeFacts(typeId) : null;
  const price = facts ? Number(facts.basePrice) : 0;
  return Number.isFinite(price) && price > 0 ? price * quantity : 0;
}

function componentsOfRow(row, isResearchable, typeFacts) {
  const quantities = new Map();
  for (const material of row.materials) {
    const typeId = positiveInt(material && material.typeId);
    const quantity = Number(material && material.quantity);
    if (typeId === 0 || !Number.isFinite(quantity) || quantity <= 0) continue;
    quantities.set(typeId, (quantities.get(typeId) || 0) + quantity);
  }
  const parts = [...quantities].map(([typeId, quantity]) => ({ typeId, quantity,
    value: valueOf(typeId, quantity, typeFacts) }));
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  const list = parts.map((part) => Object.freeze({
    typeId: part.typeId,
    quantity: part.quantity,
    share: total > 0 ? part.value / total : 1 / parts.length,
    researchable: isResearchable(part.typeId),
  }));
  list.sort((a, b) => b.share - a.share || a.typeId - b.typeId);
  return Object.freeze(list);
}

function buildRecipeGraph(rows, catalog, typeFacts, _cfg, clock = () => 0) {
  const started = clock();
  const isResearchable = (typeId) => Boolean(catalog && typeof catalog.byProduct === "function"
    && catalog.byProduct(typeId));
  const components = new Map();
  const consumers = new Map();
  let edges = 0;
  for (const [productTypeId, row] of pickRecipes(rows, catalog)) {
    const list = componentsOfRow(row, isResearchable, typeFacts);
    if (list.length === 0) continue;
    components.set(productTypeId, list);
    edges += list.length;
    for (const part of list) {
      const users = consumers.get(part.typeId) || [];
      users.push(productTypeId);
      consumers.set(part.typeId, users);
    }
  }
  for (const [typeId, users] of consumers) consumers.set(typeId, Object.freeze(users.sort((a, b) => a - b)));

  const invented = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const sourceBlueprint = positiveInt(row && row.blueprintTypeId);
    if (sourceBlueprint === 0 || !Array.isArray(row.inventions)) continue;
    for (const invention of row.inventions) {
      const target = positiveInt(invention && invention.blueprintTypeId);
      if (target === 0) continue;
      const list = invented.get(target) || [];
      if (list.some((item) => item.blueprintTypeId === sourceBlueprint)) continue;
      list.push(Object.freeze({ blueprintTypeId: sourceBlueprint,
        materials: (Array.isArray(invention.materials) ? invention.materials : [])
          .map((m) => ({ typeId: positiveInt(m && m.typeId), quantity: Number(m && m.quantity) || 0 }))
          .filter((m) => m.typeId > 0 && m.quantity > 0) }));
      invented.set(target, list);
    }
  }
  for (const [target, list] of invented) {
    invented.set(target, Object.freeze(list.sort((a, b) => a.blueprintTypeId - b.blueprintTypeId)));
  }

  const componentsOf = (productTypeId) => components.get(positiveInt(productTypeId)) || NONE;
  const consumersOf = (typeId) => consumers.get(positiveInt(typeId)) || NONE;
  const inventedFrom = (blueprintTypeId) => invented.get(positiveInt(blueprintTypeId)) || NONE;

  function walkDown(productTypeId, opts = {}) {
    const maxDepth = positiveInt(opts.maxDepth);
    const maxNodes = positiveInt(opts.maxNodes);
    const root = positiveInt(productTypeId);
    const nodes = [];
    let truncated = false;
    if (root === 0 || maxNodes === 0) return { nodes, truncated: root !== 0 };
    const seen = new Set();
    const stack = [{ parent: -1, typeId: root, quantity: 1, share: 1, depth: 0, ancestors: new Set() }];
    while (stack.length > 0) {
      if (nodes.length >= maxNodes) {
        truncated = true;
        break;
      }
      const item = stack.pop();
      const children = componentsOf(item.typeId);
      let kind;
      if (item.ancestors.has(item.typeId)) kind = KIND.CYCLE;
      else if (seen.has(item.typeId)) kind = KIND.REPEAT;
      else if (children.length > 0 && item.depth >= maxDepth) kind = KIND.CUT;
      else kind = children.length > 0 || isResearchable(item.typeId) ? KIND.ITEM : KIND.RAW;
      const i = nodes.length;
      nodes.push({ i, parent: item.parent, typeId: item.typeId, quantity: item.quantity, share: item.share,
        depth: item.depth, kind });
      if (kind === KIND.CUT) truncated = true;
      if (kind !== KIND.ITEM) continue;
      seen.add(item.typeId);
      const ancestors = new Set(item.ancestors);
      ancestors.add(item.typeId);
      for (let index = children.length - 1; index >= 0; index -= 1) {
        const child = children[index];
        stack.push({ parent: i, typeId: child.typeId, quantity: child.quantity, share: child.share,
          depth: item.depth + 1, ancestors });
      }
    }
    return { nodes, truncated };
  }

  const builtMs = Math.max(0, clock() - started);
  return Object.freeze({
    componentsOf,
    consumersOf,
    inventedFrom,
    walkDown,
    size: Object.freeze({ products: components.size, edges }),
    builtMs,
  });
}

module.exports = { KIND, buildRecipeGraph };
