"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const runCore = require("../../_support/runCore");

const ROOT = path.resolve(__dirname, "..", "..", "..", "..", "..");

async function main() {
  const argv = process.argv.slice(2);
  const quiet = argv.includes("--quiet");
  const valueOf = (flag) => {
    const at = argv.indexOf(flag);
    return at < 0 ? null : argv[at + 1];
  };
  const reportFile = valueOf("--report");
  const depsFile = valueOf("--record-deps");
  const flagged = new Set([reportFile, depsFile]);
  const files = argv.filter((a) => !a.startsWith("--") && !flagged.has(a)).map((f) => `./${f}`);
  let recorder = null;
  if (depsFile) {
    const testsMap = {};
    for (const f of files) testsMap[f] = path.relative(ROOT, path.join(__dirname, f)).split(path.sep).join("/");
    recorder = require("../../_support/depRecorder").install({
      root: ROOT,
      outFile: depsFile,
      testsMap,
      childDir: fs.mkdtempSync(path.join(os.tmpdir(), "lne-deprec-")),
    });
  }
  const registry = runCore.createRegistry({ benchEnabled: false });
  runCore.registerFiles(registry, files, __dirname, recorder);
  const result = await runCore.runCases(registry, { quiet, recorder });
  console.log(runCore.formatSummary(result, { ms: 0 }));
  if (reportFile) runCore.writeReport(reportFile, result);
  if (recorder) {
    const flushed = recorder.flush();
    if (!flushed.ok) throw new Error(`${flushed.reason} ${flushed.detail}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
