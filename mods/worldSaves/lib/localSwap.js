"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { writeSynced } = require("./labels");
const { validBuild } = require("./newWorld");
const { createDocuments } = require("./galaxyDocument");
const {
  PARTS, SAVED_PLACES, WorldError, statOf, inside, samePath, inventory, liveInventory, savedInventory, listDigest,
} = require("./localWorld");

const SAVE_SCHEMA = "evejs.world-save.v2";
const SAVE_FILE = "save.json";
const WORLD_DIR = "world";
const STAGING = ".staging-";
const OPERATION_SCHEMA = "evejs.world-operation.v1";
const TYPES = ["restore", "new"];
const PHASES = ["SWAPPING", "BUILDING", "COMMITTED", "UNDOING", "RETURNING", "UNDONE"];
const GAME_DATA = "gameStore";
const RETRIED = new Set(["EPERM", "EACCES", "EBUSY"]);
const RETRY_STEP_MS = 250;
const DATABASE = "market/market.sqlite";
const SIDECAR = /\.sqlite(-wal|-journal|-shm)$/;
const UNFINISHED_WRITE = /^\.\d+\.tmp$/;

const there = (file) => statOf(file) !== null;
const isSidecar = (place) => SIDECAR.test(place.saved);

/** Tells whether a file beside a database is still the one seen before. @returns {string|null} */
function markOf(file) {
  const st = statOf(file);
  return st && st.isFile() ? `${st.size}:${st.mtimeNs}` : null;
}

function saveMeta({ name, kind, createdAt, versions, tree, hashes = null }) {
  const files = tree.files.map(({ path: file, size }) => ({
    path: file, size, sha256: hashes ? hashes.get(file) : null,
  }));
  const parts = {};
  for (const part of PARTS) {
    const own = files.filter((file) => file.path.startsWith(`${part}/`));
    parts[part] = {
      present: tree.dirs.includes(part), files: own.length, bytes: own.reduce((sum, file) => sum + file.size, 0),
    };
  }
  const content = { files: files.length, bytes: tree.bytes };
  return { schema: SAVE_SCHEMA, name, kind, createdAt, versions, content, parts, dirs: tree.dirs, files };
}

/**
 * Replaces the world by renames only. Every place of the world has three paths: live, old (in the automatic save) and
 * staged (the verified copy of the wanted save). The game database leaves first and arrives last, so StartServer.bat
 * finds no database in a world that is half replaced.
 *
 * The market database and its -wal, -journal and -shm are separate files that must not be parted: a -wal damages any
 * other database, and a database without its -wal loses data. Marks tell whose these files are when another program
 * used the place of the market in the middle of a swap.
 *
 * A new world has no staged copy: the old one leaves and other programs build the new one in its place (BUILDING).
 * Phases: SWAPPING -> (BUILDING) -> COMMITTED is the way forward, UNDOING -> RETURNING -> UNDONE the way back.
 */
function createSwap({ root, savesDir, io, renameRetryMs }) {
  const journalFile = path.join(savesDir, "operation.json");
  const stagingOf = (journal) => path.join(savesDir, `${STAGING}${journal.stamp}`);
  const autoSaveOf = (journal) => path.join(savesDir, journal.autoSave);
  const unfinishedName = (journal) => `unfinished-${journal.stamp}`;
  const placesOf = (journal) => journal.moves.map((move) => ({
    ...move,
    old: path.join(autoSaveOf(journal), WORLD_DIR, move.saved),
    staged: path.join(stagingOf(journal), WORLD_DIR, move.saved),
  }));

  /** Antivirus and indexing hold new files for a moment. */
  const patiently = async (work) => {
    for (let waited = 0; ; waited += RETRY_STEP_MS) {
      try {
        work();
        return;
      } catch (err) {
        if (!RETRIED.has(err.code) || waited >= renameRetryMs) throw err;
      }
      await io.sleep(RETRY_STEP_MS);
    }
  };

  const writeJson = async (file, value) => {
    const tmp = writeSynced(file, value);
    await patiently(() => io.rename(tmp, file));
  };

  /** Windows replaces an existing file without asking, so the target is checked before every attempt. */
  const transfer = async (from, to, check = () => {}) => {
    const assertAllowed = () => {
      check();
      if (there(to)) throw new WorldError("PATH_TAKEN", `${to} already exists`);
    };
    assertAllowed();
    io.mkdir(path.dirname(to));
    await patiently(() => {
      assertAllowed();
      io.rename(from, to);
    });
  };

  const removeEmpty = (...dirs) => {
    for (const dir of dirs) {
      if (!there(dir) || fs.readdirSync(dir).length > 0) continue;
      try {
        io.rmdir(dir);
      } catch (err) {
        if (!RETRIED.has(err.code)) throw err;
      }
    }
  };
  const removeEmptySave = (dir) => {
    const world = path.join(dir, WORLD_DIR);
    removeEmpty(path.join(world, "market"), world, dir);
  };

  /** What a killed process left of a write. Only the holder of the lock writes under these names. */
  const removeUnfinishedWrites = (journal) => {
    const targets = [journalFile, path.join(autoSaveOf(journal), SAVE_FILE),
      path.join(savesDir, unfinishedName(journal), SAVE_FILE)];
    for (const target of targets) {
      const [dir, base] = [path.dirname(target), path.basename(target)];
      if (!there(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.startsWith(base)) continue;
        if (!UNFINISHED_WRITE.test(entry.name.slice(base.length))) continue;
        try {
          io.unlink(path.join(dir, entry.name));
        } catch (err) {
          if (!RETRIED.has(err.code)) throw err;
        }
      }
    }
  };

  const enter = async (journal, phase, extra = {}) => {
    Object.assign(journal, extra, { phase });
    await writeJson(journalFile, journal);
  };
  const documents = createDocuments(journalFile);
  const closeJournal = async () => {
    await patiently(() => io.unlink(journalFile));
    documents.removeAll();
  };

  const damaged = (file) => new WorldError("OPERATION_DAMAGED", `${file} is missing; nothing was changed`);

  const isMark = (value) => value === null || typeof value === "string";

  const journalProblem = (journal) => {
    if (!journal || journal.schema !== OPERATION_SCHEMA) return "it is not a journal of this version";
    if (!PHASES.includes(journal.phase) || !/^\d{14}$/.test(journal.stamp)) return "its phase or stamp is not valid";
    if (!TYPES.includes(journal.type)) return "its type is not valid";
    if (journal.autoSave !== `before-${journal.type}-${journal.stamp}`) return "its automatic save is not valid";
    const wrongBuild = journal.type === "new" ? !validBuild(journal.build) : journal.phase === "BUILDING";
    if (wrongBuild) return "its build is not valid";
    if (typeof journal.root !== "string" || !samePath(journal.root, root)) {
      return `it belongs to the EveJS folder ${journal.root}; move the folder back there`;
    }
    const { moves, leaving } = journal;
    if (!Array.isArray(moves) || moves.length === 0) return "it has no list of moves";
    if (journal.phase === "UNDOING" && typeof journal.oldAllAside !== "boolean") return "its way back is not valid";
    const validMoves = moves.every((move, i) => move && SAVED_PLACES.includes(move.saved)
      && moves.findIndex((other) => other.saved === move.saved) === i
      && typeof move.live === "string" && path.isAbsolute(move.live) && !inside(savesDir, move.live)
      && typeof move.hadOld === "boolean" && typeof move.hasNew === "boolean"
      && isMark(move.oldMark) && isMark(move.newMark)) && moves.some((move) => move.saved === DATABASE);
    if (!validMoves) return "its list of moves is not valid";
    const staging = stagingOf(journal);
    const validLeaving = Array.isArray(leaving) && leaving.every((step) => step && isMark(step.mark)
      && moves.some((move) => move.saved === step.saved)
      && typeof step.to === "string" && inside(staging, path.join(staging, step.to)));
    return validLeaving ? null : "its list of files to set aside is not valid";
  };

  /** @returns {{state:"none"}|{state:"open", journal:object}|{state:"unreadable", detail:string}} */
  const read = () => {
    let problem;
    try {
      if (!there(journalFile)) return { state: "none" };
      const journal = JSON.parse(fs.readFileSync(journalFile, "utf8"));
      problem = journalProblem(journal);
      if (!problem) return { state: "open", journal };
    } catch (err) {
      problem = err.message;
    }
    return {
      state: "unreadable",
      detail: `${journalFile} cannot be used: ${problem}. Change nothing by hand before you copy ${savesDir} elsewhere; `
        + `the previous world may be in ${path.join(savesDir, "before-*", WORLD_DIR)}`,
    };
  };

  const oldStands = (p) => p.hadOld && !there(p.old);
  const newArrived = (p) => p.hasNew && !there(p.staged);
  /** Renames of the new world happen only after all renames of the old one. */
  const oldAllAside = (journal, places) => (journal.type === "new" ? ["BUILDING", "COMMITTED"].includes(journal.phase)
    : places.some(newArrived));
  const marketOf = (places) => ({
    database: places.find((p) => p.saved === DATABASE), sidecars: places.filter(isSidecar),
  });

  /** A missing file is no problem: SQLite removes them when it closes a database. */
  const assertOwnSidecars = (places, markName) => {
    const other = marketOf(places).sidecars.find((p) => there(p.live) && markOf(p.live) !== p[markName]);
    if (other) throw new WorldError("PATH_TAKEN", `${other.live} was created or changed by another program`);
  };

  const assertNothingMissing = (places, aside, arrived) => {
    for (const p of places.filter((place) => !isSidecar(place))) {
      const gone = !there(p.live);
      if (newArrived(p) && gone) throw damaged(p.live);
      if (!arrived && oldStands(p) && (aside || gone)) throw damaged(p.old);
    }
  };

  const assertNothingInTheWay = (places, aside) => {
    const stands = aside ? newArrived : oldStands;
    const markName = aside ? "newMark" : "oldMark";
    const { database } = marketOf(places);
    for (const p of places) {
      if (!there(p.live)) continue;
      const known = !isSidecar(p) || stands(database) || markOf(p.live) === p[markName];
      if (!stands(p) || !known) throw new WorldError("PATH_TAKEN", `${p.live} is in the way`);
    }
  };

  /** The old market may have been used since the journal was written, and then its files have changed with it. */
  const refreshOldMarks = async (journal) => {
    if (!oldStands(marketOf(placesOf(journal)).database)) return;
    const moves = journal.moves.map((move) => (
      isSidecar(move) && move.hadOld ? { ...move, oldMark: markOf(move.live) } : move));
    if (moves.some((move, i) => move.oldMark !== journal.moves[i].oldMark)) {
      await enter(journal, journal.phase, { moves });
    }
  };

  const sendOldAside = async (places) => {
    for (const p of places) {
      if (!oldStands(p) || !there(p.live)) continue;
      await transfer(p.live, p.old, () => {
        const created = places.find((other) => !other.hadOld && there(other.live));
        if (created) throw new WorldError("PATH_TAKEN", `${created.live} was created by another program`);
        if (p.saved === DATABASE) assertOwnSidecars(places, "oldMark");
        if (isSidecar(p) && markOf(p.live) !== p.oldMark) {
          throw new WorldError("PATH_TAKEN", `${p.live} was changed by another program`);
        }
      });
    }
  };

  /**
   * A program that creates its own market database beside the files of the old one makes SQLite remove them. They hold
   * the last changes of the market and cannot be brought back, so the journal remembers the loss for the result.
   */
  const noteLostMarketData = async (journal) => {
    const { database, sidecars } = marketOf(placesOf(journal));
    if (journal.marketDataMissing || !there(database.old)) return;
    const lost = sidecars.some((p) => !p.saved.endsWith("-shm") && p.oldMark !== null && !p.oldMark.startsWith("0:")
      && !there(p.old) && markOf(p.live) !== p.oldMark);
    if (lost) await enter(journal, journal.phase, { marketDataMissing: true });
  };

  const forward = async (journal) => {
    const aside = oldAllAside(journal, placesOf(journal));
    const arrived = journal.type !== "new" && placesOf(journal).every((p) => !p.hasNew || newArrived(p));
    assertNothingMissing(placesOf(journal), aside, arrived);
    // A world whose renames had all been done may have been played since, so it is not compared.
    if (arrived) return;
    assertNothingInTheWay(placesOf(journal), aside);
    if (!aside) {
      await refreshOldMarks(journal);
      await sendOldAside(placesOf(journal));
    }
    const places = placesOf(journal);
    for (const p of [...places].reverse()) {
      if (!p.hasNew || !there(p.staged)) continue;
      await transfer(p.staged, p.live, () => {
        if (p.saved === DATABASE) assertOwnSidecars(places, "newMark");
      });
    }
    if (listDigest(liveInventory(journal.moves)) !== journal.content) {
      throw new WorldError("CONTENT_CHANGED", "unexpected content after the swap");
    }
  };

  const writeSave = (dir, meta) => writeJson(path.join(dir, SAVE_FILE), saveMeta(meta));

  const describeFolder = (journal, name, kind, versions) => {
    const dir = path.join(savesDir, name);
    return writeSave(dir, {
      name, kind, createdAt: journal.startedAt, versions, tree: savedInventory(path.join(dir, WORLD_DIR)),
    });
  };

  /** Describes the automatic save and ends the operation. The world is the new one already. */
  const finish = async (journal) => {
    await noteLostMarketData(journal);
    const save = there(autoSaveOf(journal)) ? journal.autoSave : null;
    if (save) await describeFolder(journal, save, `before-${journal.type}`, journal.versions);
    removeUnfinishedWrites(journal);
    removeEmptySave(stagingOf(journal));
    // Parts of failed attempts to build a new world are kept like everything else that a swap sets aside.
    const unfinished = path.join(savesDir, unfinishedName(journal));
    if (journal.type === "new" && there(stagingOf(journal)) && !there(unfinished)) {
      await transfer(stagingOf(journal), unfinished);
    }
    await closeJournal();
    return { save, marketDataMissing: journal.marketDataMissing === true };
  };

  const besideStaged = (p) => path.join(WORLD_DIR, p.saved);

  /** A path in the staging folder, outside of the copy of the save, that nothing uses yet. */
  const extraFor = (journal, part) => {
    const wanted = path.join("extra", part);
    let found = wanted;
    for (let n = 2; there(path.join(stagingOf(journal), found)); n += 1) found = `${wanted}-${n}`;
    return found;
  };

  /** The files of the market that must leave: a database and the files beside it always get the same folder. */
  const marketLeaving = (journal, places, aside) => {
    const { database, sidecars } = marketOf(places);
    if (!aside && oldStands(database)) return [];
    const market = [database, ...sidecars];
    const present = market.filter((p) => there(p.live)).map((p) => ({ p, saved: p.saved, mark: markOf(p.live) }));
    const newDatabase = aside && newArrived(database);
    // Beside an absent or foreign database only an unchanged file is still a part of the swap.
    const isOfSwap = ({ p, mark }) => isSidecar(p) && !newDatabase
      && (aside ? newArrived(p) && mark === p.newMark : oldStands(p) && mark === p.oldMark);
    const returning = aside ? present.filter(isOfSwap) : [];
    const group = present.filter((file) => !isOfSwap(file));
    const playedInNew = aside && returning.length === 0 && group.length > 0 && group[0].p === database
      && market.every((p) => !there(p.staged));
    const extra = extraFor(journal, "market");
    return [
      ...group.map(({ p, saved, mark }) => ({
        saved, mark, to: playedInNew ? besideStaged(p) : path.join(extra, path.basename(saved)),
      })),
      ...returning.map(({ p, saved, mark }) => ({ saved, mark, to: besideStaged(p) })),
    ];
  };

  /** Everything in the places of the world that is not of the old world, with its new path in the staging folder. */
  const leavingOf = (journal, places) => {
    const aside = journal.phase === "UNDOING" && journal.oldAllAside;
    // While nothing of the old world is away, whatever was created since then belongs to it.
    if (!aside && !places.some((p) => there(p.old))) return [];
    const folders = places.filter((p) => p.saved !== DATABASE && !isSidecar(p) && there(p.live)
      && (aside || !oldStands(p)));
    return [
      ...folders.map((p) => ({
        saved: p.saved, mark: null, to: aside && !there(p.staged) ? besideStaged(p) : extraFor(journal, p.saved),
      })),
      ...marketLeaving(journal, places, aside),
    ];
  };

  /**
   * Empties the places of the old world that others took. The list is in the journal first, so the files beside a
   * database follow it after an interruption too. A file that has changed since then is judged again.
   */
  const evacuate = async (journal, places) => {
    for (;;) {
      for (const { saved, to, mark } of journal.leaving) {
        const { live } = places.find((p) => p.saved === saved);
        const target = path.join(stagingOf(journal), to);
        if (there(live) && !there(target) && (mark === null || mark === markOf(live))) await transfer(live, target);
      }
      const leaving = leavingOf(journal, places);
      if (leaving.length === 0) return;
      await enter(journal, journal.phase, { leaving });
    }
  };

  const assertOldWorldExists = (journal, places) => {
    const aside = journal.phase === "UNDOING" ? journal.oldAllAside : oldAllAside(journal, places);
    for (const p of places) {
      if (!oldStands(p) || isSidecar(p)) continue;
      if (!there(p.live) || (aside && journal.phase !== "RETURNING")) throw damaged(p.old);
    }
  };

  /**
   * Puts the old world back. Safe to repeat after an interruption at any step. The replaced files stay in a save
   * unfinished-*, because somebody may have played in them.
   * @returns {Promise<{save:string|null, marketDataMissing:boolean}>} the save with the files that were in the way
   */
  const back = async (journal) => {
    const places = placesOf(journal);
    if (journal.phase !== "UNDONE") {
      assertOldWorldExists(journal, places);
      await noteLostMarketData(journal);
      if (journal.phase !== "UNDOING" && journal.phase !== "RETURNING") {
        await enter(journal, "UNDOING", { oldAllAside: oldAllAside(journal, places), leaving: [] });
      }
      const description = path.join(autoSaveOf(journal), SAVE_FILE);
      if (there(description)) await patiently(() => io.unlink(description));
      await evacuate(journal, places);
      // The list must be empty before the old files return to the places it names.
      if (journal.phase === "UNDOING" || journal.leaving.length > 0) await enter(journal, "RETURNING", { leaving: [] });
      for (const p of [...places].reverse()) {
        if (!p.hadOld || !there(p.old)) continue;
        if (p.saved === DATABASE) await noteLostMarketData(journal);
        await transfer(p.old, p.live, () => {
          if (p.saved === DATABASE) assertOwnSidecars(places, "oldMark");
        });
      }
      const complete = (journal.type !== "new" || journal.built === true)
        && places.every((p) => !p.hasNew || there(p.staged) || isSidecar(p))
        && there(path.join(stagingOf(journal), WORLD_DIR, "gameStore", "gamestore.sqlite"));
      await enter(journal, "UNDONE", { complete });
    }
    const name = unfinishedName(journal);
    const dir = path.join(savesDir, name);
    if (there(stagingOf(journal)) && !there(dir)) await transfer(stagingOf(journal), dir);
    if (journal.complete && there(dir)) {
      await describeFolder(journal, name, "unfinished", journal.savedVersions);
    }
    removeUnfinishedWrites(journal);
    removeEmptySave(autoSaveOf(journal));
    await closeJournal();
    return { save: there(dir) ? name : null, marketDataMissing: journal.marketDataMissing === true };
  };

  /** Frees the place that a failed step of a build was filling, so that the step can begin again. */
  const setStepAside = async (journal) => {
    const filled = {
      database: (place) => place.saved === GAME_DATA,
      market: (place) => place.saved === DATABASE || isSidecar(place),
      settings: () => false,
      galaxy: () => false,
    }[journal.build.step];
    const present = placesOf(journal).filter((place) => filled(place) && there(place.live));
    const target = extraFor(journal, journal.build.step);
    for (const { live } of present) await transfer(live, path.join(stagingOf(journal), target, path.basename(live)));
  };

  return {
    read, forward, finish, back, writeSave, setStepAside, documents,

    enterCommitted: (journal) => enter(journal, "COMMITTED", journal.type === "new" ? { built: true } : {}),
    enterBuilding: (journal, change = {}) => enter(journal, "BUILDING", { build: { ...journal.build, ...change } }),

    /** @param {{live:string, saved:string}[]} units */
    async open({ type = "restore", stamp, name, versions, savedVersions, content, units, now, build = null }) {
      const journal = {
        schema: OPERATION_SCHEMA, type, save: name, autoSave: `before-${type}-${stamp}`, stamp, root,
        startedAt: new Date(now).toISOString(), versions, savedVersions, content, leaving: [],
        ...(build ? { build } : {}),
      };
      const staged = path.join(stagingOf(journal), WORLD_DIR);
      journal.moves = units.map(({ live, saved }) => {
        const copy = path.join(staged, saved);
        const sidecar = isSidecar({ saved });
        return {
          live, saved, hadOld: there(live), hasNew: there(copy),
          oldMark: sidecar ? markOf(live) : null, newMark: sidecar ? markOf(copy) : null,
        };
      });
      await enter(journal, "SWAPPING");
      return journal;
    },

    /** Every file of an unfinished operation, wherever it is now. */
    filesOf: (journal) => inventory(placesOf(journal).flatMap((p) => [p.live, p.old, p.staged]
      .map((abs) => ({ abs, rel: p.saved }))), { skipLinks: true }).files,
  };
}

module.exports = { createSwap, SAVE_SCHEMA, SAVE_FILE, WORLD_DIR, STAGING };
