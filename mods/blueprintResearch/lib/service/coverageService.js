"use strict";

const { computeCoverage, packBlueprintsOf, COVERAGE_PATH } = require("../core/coverage");

const NONE = Object.freeze([]);

function formatCoverageLine(result, examples, ms) {
  const flow = result.byPath[COVERAGE_PATH.FLOW] || 0;
  const head = `coverage: blueprints=${result.total} covered=${result.covered} flow=${flow} `
    + `lab-only=${result.labOnly} excluded=${result.excluded} orphans=${result.orphans.length} ms=${ms}`;
  const limit = Math.max(0, Math.floor(Number(examples) || 0));
  const shown = result.orphans.slice(0, limit).map((orphan) => `${orphan.name} (${orphan.typeId})`);
  return shown.length > 0 ? `${head} e.g. ${shown.join(", ")}` : head;
}

function createCoverageService(deps) {
  const { cfg, log } = deps;
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const packPaths = deps.packPaths || null;
  let last = null;

  function compute({ rows, entries, graph, starterIds, labInputs = null, requires = null }) {
    return computeCoverage({ entries, graph: graph || null, packBlueprints: packBlueprintsOf(rows, packPaths),
      packPaths, starterIds, cfg, labInputs, requires });
  }

  function report({ rows, entries, graph, starterIds, labInputs = null }) {
    if (cfg.coverageReportEnabled !== true) return null;
    try {
      const started = now();
      const result = compute({ rows, entries, graph, starterIds, labInputs });
      last = result;
      log.log(formatCoverageLine(result, cfg.coverageLogExamples, Math.max(0, now() - started)));
      return result;
    } catch (err) {
      last = null;
      log.logError("coverage: report failed", err);
      return null;
    }
  }

  return Object.freeze({
    compute,
    report,
    pathsOf: (productTypeId) => (last ? last.pathsOf(productTypeId) : NONE),
    last: () => last,
  });
}

module.exports = { formatCoverageLine, createCoverageService };
