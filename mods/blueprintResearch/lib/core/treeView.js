"use strict";

const { STATE, isStarter, statusOf } = require("./research");
const { TREE_NODE_FIELDS, clipBytes } = require("./codexView");

function count(value) {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : 0;
}

function entryOf(catalog, typeId) {
  return catalog && typeof catalog.byProduct === "function" ? catalog.byProduct(typeId) : null;
}

function researchableIds(walk, catalog) {
  const ids = new Set();
  for (const node of walk.nodes) {
    if (entryOf(catalog, node.typeId)) ids.add(node.typeId);
  }
  return [...ids];
}

const NO_GATE = Object.freeze({ lockOf: () => null, needOf: () => 0 });

function gateFieldsOf(node, parentTypeId, entry, status, gateView) {
  if (!entry || !status) return { state: status ? status.state : "", locked: 0, need: 0, blocks: 0 };
  const claimed = status.state === STATE.CLAIMED;
  const lock = gateView.lockOf(node.typeId);
  const locked = Boolean(lock && lock.locked === true) && !claimed;
  const need = parentTypeId > 0 ? count(gateView.needOf(parentTypeId, node.typeId)) : 0;
  const blocks = need > 0 && status.percent < need && !claimed && !isStarter(entry);
  return { state: locked && status.state === STATE.READY ? STATE.LOCKED : status.state, locked: locked ? 1 : 0,
    need, blocks: blocks ? 1 : 0 };
}

function nodeOf(node, parentTypeId, catalog, progressByType, pathsOf, cfg, nameOf, gateView) {
  const entry = entryOf(catalog, node.typeId);
  const row = entry && progressByType ? progressByType.get(node.typeId) || null : null;
  const status = entry ? statusOf(row, entry, cfg) : null;
  const name = entry ? entry.productName : (nameOf(node.typeId) || `type ${node.typeId}`);
  const paths = entry && typeof pathsOf === "function" ? pathsOf(node.typeId) : [];
  const gated = gateFieldsOf(node, parentTypeId, entry, status, gateView);
  return {
    i: node.i,
    parent: node.parent,
    typeId: node.typeId,
    blueprintTypeId: entry ? (row && count(row.blueprintTypeId)) || entry.blueprintTypeId : 0,
    name: clipBytes(name),
    quantity: Math.max(0, Math.round(Number(node.quantity) || 0)),
    shareMille: Math.max(0, Math.min(1000, Math.round((Number(node.share) || 0) * 1000))),
    depth: node.depth,
    kind: node.kind,
    state: gated.state,
    pct: status ? status.percent : 0,
    paths: clipBytes([...(paths || [])].join(",")),
    points: status ? status.points : 0,
    threshold: status ? status.target : 0,
    scan: row ? count(row.pointsScan) : 0,
    kill: row ? count(row.pointsKill) : 0,
    analysis: row ? count(row.pointsAnalysis) : 0,
    usage: row ? count(row.pointsUsage) : 0,
    flow: row ? count(row.pointsFlow) : 0,
    lab: row ? count(row.pointsLab) : 0,
    locked: gated.locked,
    need: gated.need,
    blocks: gated.blocks,
  };
}

function buildTreeView(walk, catalog, progressByType, pathsOf, cfg, nameOf = () => "", gateView = NO_GATE) {
  const list = walk && Array.isArray(walk.nodes) ? walk.nodes : [];
  const typeByIndex = new Map(list.map((node) => [node.i, node.typeId]));
  const nodes = list.map((node) => nodeOf(node, count(typeByIndex.get(node.parent)), catalog, progressByType,
    pathsOf, cfg, nameOf, gateView || NO_GATE));
  return { root: nodes.length > 0 ? nodes[0].typeId : 0, nodes, truncated: Boolean(walk && walk.truncated) };
}

function nodeToList(node) {
  return TREE_NODE_FIELDS.map((field) => node[field]);
}

module.exports = { researchableIds, buildTreeView, nodeToList };
