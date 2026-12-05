"use strict";

const VIEW_ID = "corp-memory";
const VIEW_ORDER = 81;
const VIEW_TITLE = "NPC corporation memory";

function registerCorpMemoryView(deps) {
  const views = deps && deps.views;
  if (!views || typeof views.registerView !== "function") return null;
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const getData = () => {
    try {
      const favorTop = typeof deps.topFavor === "function" ? deps.topFavor(deps.viewTop) : [];
      return { status: deps.getStatus(), reactions: deps.getReactionsStatus(), top: deps.topGrudges(deps.viewTop),
        favorTop: Array.isArray(favorTop) ? favorTop.slice(0, deps.viewTop) : [] };
    } catch (_err) {
      return { error: "READ_FAILED" };
    }
  };
  let r;
  try {
    r = views.registerView(VIEW_ID, { title: VIEW_TITLE, order: VIEW_ORDER, getData });
  } catch (_err) {
    r = null;
  }
  if (!r || r.ok !== true || typeof r.unregister !== "function") {
    log(`corpMemory: view ${VIEW_ID} not registered - ${(r && r.reason) || "no result"}`);
    return null;
  }
  let done = false;
  return Object.freeze({ unregister() {
    if (done) return;
    done = true;
    try {
      r.unregister();
    } catch (_err) {
      log(`corpMemory: view ${VIEW_ID} unregister failed`);
    }
  } });
}

module.exports = { VIEW_ID, VIEW_ORDER, registerCorpMemoryView };
