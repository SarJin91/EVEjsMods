"use strict";

const Module = require("module");
const { workerData, parentPort } = require("worker_threads");
const { refreshCache } = require("./dungeonReadCache");

async function main() {
  const data = workerData || {};
  let result;
  try {
    const Database = Module.createRequire(String(data.sqliteStoreFilename))("better-sqlite3");
    result = await refreshCache({
      Database,
      worldDbPath: data.worldDbPath,
      cacheDbPath: data.cacheDbPath,
      batchSize: data.batchSize,
      pauseMs: data.pauseMs,
      verifySample: data.verifySample,
      busyTimeoutMs: data.busyTimeoutMs,
      packSize: data.packSize,
      serverVersion: data.serverVersion,
    });
  } catch (error) {
    result = { ok: false, reason: String(error && (error.code || error.message) || error).slice(0, 160) };
  }
  if (parentPort) parentPort.postMessage(result);
}

main();
