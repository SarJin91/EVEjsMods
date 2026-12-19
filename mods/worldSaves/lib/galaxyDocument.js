"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ID = /^[0-9a-f]{16}$/;
const SHA256 = /^[0-9a-f]{64}$/;

const sha256Of = (content) => crypto.createHash("sha256").update(content).digest("hex");
const validGalaxy = (galaxy) => Boolean(galaxy) && ID.test(galaxy.id) && SHA256.test(galaxy.sha256);

function damaged(detail) {
  return { ok: false, reason: "GALAXY_DAMAGED", detail };
}

/**
 * The season files of new worlds that are being built, beside the journal of the build. The journal names its file and
 * the hash of the content. Every file has its own name, so a refused request cannot change the one of an open build.
 */
function createDocuments(journalFile) {
  const dir = path.dirname(journalFile);
  const prefix = `${path.basename(journalFile, ".json")}.galaxy-`;
  const fileOf = ({ id }) => path.join(dir, `${prefix}${id}.json`);
  // A file that stays does no harm; the next closed journal takes it along.
  const remove = (file) => {
    try {
      fs.rmSync(file, { force: true });
    } catch (_err) {
      // See above.
    }
  };
  return {
    fileOf,

    /** @returns {{ok:true, id:string, sha256:string}|{ok:false, reason:string, detail:string}} */
    keep({ text, sha256 }) {
      if (sha256Of(text) !== sha256) return damaged("the galaxy is not the one that was shown");
      const galaxy = { ok: true, id: crypto.randomBytes(8).toString("hex"), sha256 };
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(fileOf(galaxy), text, { flush: true, flag: "wx" });
      } catch (err) {
        remove(fileOf(galaxy));
        return { ok: false, reason: "JOURNAL_NOT_SAVED", detail: err.message };
      }
      return galaxy;
    },

    /** @returns {object|null} a refusal when the file of this build is gone or changed */
    problemOf(galaxy) {
      try {
        return sha256Of(fs.readFileSync(fileOf(galaxy))) === galaxy.sha256 ? null
          : damaged(`${fileOf(galaxy)} was changed`);
      } catch (err) {
        return damaged(err.message);
      }
    },

    remove: (galaxy) => remove(fileOf(galaxy)),

    /** For a journal that was just closed: no build needs a file any more. */
    removeAll() {
      let names = [];
      try {
        names = fs.readdirSync(dir).filter((name) => name.startsWith(prefix));
      } catch (_err) {
        return;
      }
      for (const name of names) remove(path.join(dir, name));
    },
  };
}

module.exports = { createDocuments, validGalaxy, sha256Of };
