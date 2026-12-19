"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { utcStamp } = require("./rules");

const SCHEMA = "evejs.world-save-labels.v1";

/** Writes the text beside the target and flushes it; the caller renames it into place. */
function writeSynced(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeSync(fd, `${JSON.stringify(value, null, 1)}\n`);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return tmp;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Descriptions of the saves, kept beside them because the metadata of a save never changes. */
function createLabels(file, now = Date.now) {
  const read = () => {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (err) {
      if (err.code === "ENOENT") return { labels: {}, damaged: false };
      throw err;
    }
    try {
      const data = JSON.parse(text);
      if (isPlainObject(data) && data.schema === SCHEMA && isPlainObject(data.labels)) {
        return { labels: data.labels, damaged: false };
      }
    } catch (_err) {
      // Reported as damaged below.
    }
    return { labels: {}, damaged: true };
  };

  const setAside = () => {
    const wanted = `${file}.damaged-${utcStamp(now())}`;
    let target = wanted;
    for (let n = 2; fs.existsSync(target); n += 1) target = `${wanted}-${n}`;
    fs.renameSync(file, target);
    return target;
  };

  return {
    all() {
      try {
        return read().labels;
      } catch (_err) {
        return {};
      }
    },

    /** Never throws. A damaged file is kept under another name. @returns {{code:string, detail:string}[]} warnings */
    set(name, label) {
      const warnings = [];
      try {
        const { labels, damaged } = read();
        if (!label && !Object.hasOwn(labels, name)) return warnings;
        if (label) labels[name] = label;
        else delete labels[name];
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = writeSynced(file, { schema: SCHEMA, labels });
        if (damaged) {
          warnings.push({ code: "LABELS_SET_ASIDE", detail: `the damaged list of descriptions is now ${setAside()}` });
        }
        fs.renameSync(tmp, file);
      } catch (err) {
        warnings.push({ code: "LABEL_NOT_SAVED", detail: String(err.message || err) });
      }
      return warnings;
    },
  };
}

module.exports = { createLabels, writeSynced };
