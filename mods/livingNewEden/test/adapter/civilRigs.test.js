"use strict";

const assert = require("node:assert");

const structures = require("../../lib/adapter/structures");
const repo = require("../../lib/stations/civil/repository");
const S = require("../../lib/stations/civil/schema");
const RIGS = require("../../lib/stations/civil/data/rigs");
const { createManualClock } = require("../../lib/util/clock");
const { createCivilProjectionSource } = require("../../lib/stations/structures/civilSource");
const { createCivilFitOut, rigReceiptPrefix } = require("../../lib/stations/structures/civilFitOut");
const { createCivilSeamView } = require("../../lib/stations/structures/civilProjection");
const { loadDriver, withStore } = require("../notices/storeHelper");
const { fakeVendor } = require("../stations/civilStructuresSeam.test");

const T0 = 1760000000000;
const CORP = 1000035;
const RAITARU = 35825;

const RECEIPT_FIELDS = Object.freeze(["receiptKey", "ownerID", "locationID", "flagID", "typeID", "quantity",
  "onlyIfMissing"]);

function fakeItemStore() {
  const receipts = new Map();
  const items = [];
  const calls = { grant: 0, list: 0, receipt: 0, removeItem: 0, retire: 0 };
  const flags = { retireFails: false };
  let failNext = null;
  let nextId = 1;
  const store = {
    grantItemToOwnerLocationIdempotent(ownerId, locationId, flagId, typeId, quantity, options) {
      calls.grant += 1;
      if (failNext) {
        const out = failNext;
        failNext = null;
        return out;
      }
      const key = options.receiptKey;
      const fields = { receiptKey: key, ownerID: ownerId, locationID: locationId, flagID: flagId, typeID: typeId,
        quantity, onlyIfMissing: options.onlyIfMissing === true };
      const prior = receipts.get(key);
      if (prior) {
        return RECEIPT_FIELDS.every((k) => prior[k] === fields[k]) ? { success: true, duplicate: true }
          : { success: false, ambiguous: true, errorMsg: "IDEMPOTENCY_RECEIPT_MISMATCH" };
      }
      const matching = items.filter((i) => i.ownerID === ownerId && i.locationID === locationId
        && i.flagID === flagId && i.typeID === typeId);
      if (options.onlyIfMissing === true && matching.length > 0) {
        receipts.set(key, { ...fields, resultData: { itemIDs: matching.map((i) => i.itemID), skippedExisting: true } });
        return { success: true, data: { quantity: 0 } };
      }
      items.push({ itemID: nextId, ownerID: ownerId, locationID: locationId, flagID: flagId, typeID: typeId,
        quantity });
      receipts.set(key, { ...fields, resultData: { itemIDs: [nextId] } });
      nextId += 1;
      return { success: true };
    },
    listContainerItems(ownerId, locationId, flagId = null) {
      calls.list += 1;
      return items.filter((i) => i.locationID === locationId && (ownerId === null || i.ownerID === ownerId)
        && (flagId === null || i.flagID === flagId)).map((i) => ({ ...i }));
    },
    getIdempotentGrantReceipt(key, options) {
      calls.receipt += 1;
      assert.strictEqual(options.requireDurable, false);
      const r = receipts.get(key);
      return { success: true, found: Boolean(r), data: r ? JSON.parse(JSON.stringify(r)) : null };
    },
    removeInventoryItem(itemId, options) {
      calls.removeItem += 1;
      assert.strictEqual(options.removeContents, true);
      const at = items.findIndex((i) => i.itemID === itemId);
      if (at < 0) return { success: false, errorMsg: "ITEM_NOT_FOUND" };
      items.splice(at, 1);
      return { success: true };
    },
    retireIdempotentGrantReceipts(keys) {
      calls.retire += 1;
      if (flags.retireFails) return { success: false, removed: 0, errorMsg: "IDEMPOTENT_GRANT_RECEIPT_PRUNE_FAILED" };
      const removedReceiptKeys = keys.filter((k) => receipts.delete(k));
      return { success: true, removed: removedReceiptKeys.length, removedReceiptKeys };
    },
  };
  return { store, items, receipts, calls, flags, failOnce: (r) => {
    failNext = r;
  } };
}

function addCivil(f, civilId, world) {
  const tag = { civilId, world };
  const made = structures.createCivilTaggedStructureFrom(f.vendor, { typeId: 35832, systemId: 30000101,
    ownerCorpId: CORP, name: null, position: { x: 1e7, y: 0, z: 0 }, state: 110, stateEndsAt: null,
    condition: { damage: 0 }, docking: "public", quantumCore: false, at: 5000, tag });
  assert.strictEqual(made.ok, true, JSON.stringify(made));
  return made.structureId;
}

function rigSeam(world) {
  const f = fakeVendor();
  const shop = fakeItemStore();
  const plainRemove = f.vendor.state.removeStructure;
  f.vendor.state.removeStructure = (id, o) => (shop.items.some((i) => i.locationID === id)
    ? { success: false, errorMsg: "STRUCTURE_NOT_EMPTY" } : plainRemove(id, o));
  const requireGame = (rel) => (rel === structures.ITEM_STORE_PATH ? { ok: true, exports: shop.store }
    : f.requireGame(rel));
  const seam = structures.createStructureSeam({ requireGame });
  const tag = { civilId: "cv:500001:1", world };
  return { f, shop, seam, tag, structureId: addCivil(f, tag.civilId, world) };
}

function fitTwo(seam, tag, structureId) {
  return seam.fitCivilStructureRigs({ structureId, tag, ownerCorpId: CORP,
    rigTypeIds: RIGS.CIVIL_RIGS.citadel.medium.slice(0, 2),
    receiptKeyPrefix: rigReceiptPrefix(tag.civilId, structureId), dataVersion: RIGS.RIGS_DATA_VERSION, at: T0 });
}

const stationTagOf = (tag) => ({ stationId: tag.civilId, world: tag.world });

module.exports = ({ test, skip }) => {
  test("civil-rigs-adapter rigs land in flags 92+i under a receipt per slot; a replay adds nothing; owner, tag, input "
    + "and an ambiguous grant are refused structurally", () => {
    const { f, shop, seam, tag, structureId } = rigSeam(42);
    const rigTypeIds = RIGS.CIVIL_RIGS.citadel.medium.slice(0, 2);
    const input = { structureId, tag, ownerCorpId: CORP, rigTypeIds,
      receiptKeyPrefix: rigReceiptPrefix(tag.civilId, structureId), dataVersion: RIGS.RIGS_DATA_VERSION, at: T0 };
    assert.deepStrictEqual(seam.fitCivilStructureRigs(input), { ok: true, fitted: 2, duplicates: 0 });
    assert.deepStrictEqual(shop.items.map((i) => [i.ownerID, i.locationID, i.flagID, i.typeID, i.quantity]),
      [[CORP, structureId, 92, rigTypeIds[0], 1], [CORP, structureId, 93, rigTypeIds[1], 1]]);
    assert.deepStrictEqual([...shop.receipts.keys()], [92, 93].map((flag) =>
      `civil-rig:${tag.civilId}:${structureId}:${flag}:v${RIGS.RIGS_DATA_VERSION}`));
    assert.deepStrictEqual(seam.fitCivilStructureRigs(input), { ok: true, fitted: 0, duplicates: 2 });
    assert.strictEqual(shop.items.length, 2, "a replay grants nothing");

    const refused = (over) => seam.fitCivilStructureRigs({ ...input, ...over });
    assert.deepStrictEqual(refused({ ownerCorpId: CORP + 1 }), { ok: false, reason: "OWNER_MISMATCH" });
    assert.strictEqual(refused({ tag: { ...tag, world: 43 } }).reason, "TAG_MISMATCH");
    assert.strictEqual(refused({ tag: { stationId: "st-1", world: 42 } }).reason, "TAG_REQUIRED");
    for (const [over, field] of [[{ receiptKeyPrefix: "a/b" }, "receiptKeyPrefix"],
      [{ rigTypeIds: [] }, "rigTypeIds"], [{ rigTypeIds: new Array(9).fill(rigTypeIds[0]) }, "rigTypeIds"],
      [{ dataVersion: 0 }, "dataVersion"], [{ at: -1 }, "at"]]) {
      assert.deepStrictEqual(refused(over), { ok: false, reason: "INVALID_INPUT", detail: field }, field);
    }
    shop.failOnce({ success: false, ambiguous: true, errorMsg: "IDEMPOTENT_GRANT_WRITE_OUTCOME_AMBIGUOUS" });
    const ambiguous = refused({ receiptKeyPrefix: "civil-rig:other" });
    assert.deepStrictEqual([ambiguous.ok, ambiguous.reason, ambiguous.flag], [false, "GRANT_AMBIGUOUS", 92]);
    structures.destroyCivilTaggedStructureFrom(f.vendor, structureId, tag, T0 + 1);
    assert.deepStrictEqual(refused({}), { ok: false, reason: "DESTROYED" });

    const blind = structures.createStructureSeam({ requireGame: f.requireGame });
    assert.strictEqual(blind.fitCivilStructureRigs(input).reason, "STRUCTURES_SEAM_UNAVAILABLE");
    assert.deepStrictEqual(Object.keys(seam), [...structures.SEAM_METHODS]);
  });

  test("CRS1 civil-rigs-strip a civil structure holding only its own receipted rigs is removed without a destroy, "
    + "its receipts are retired and a recreated structure gets fresh rigs", () => {
    const { f, shop, seam, tag, structureId } = rigSeam(42);
    assert.deepStrictEqual(fitTwo(seam, tag, structureId), { ok: true, fitted: 2, duplicates: 0 });
    const r = createCivilSeamView(seam).removeTaggedStructure(structureId, stationTagOf(tag));
    assert.deepStrictEqual(r, { ok: true, rigsStripped: 2 });
    assert.deepStrictEqual([f.calls.destroy, f.calls.remove, shop.calls.removeItem, shop.calls.retire], [0, 1, 2, 1]);
    assert.strictEqual(f.rows().some((row) => row.structureID === structureId), false);
    assert.deepStrictEqual([shop.items.length, shop.receipts.size], [0, 0]);

    const again = addCivil(f, tag.civilId, 42);
    assert.ok(again > structureId);
    assert.deepStrictEqual(fitTwo(seam, tag, again), { ok: true, fitted: 2, duplicates: 0 });
  });

  test("CRS2 civil-rigs-strip a player item or an unreceipted rig keeps the NOT_EMPTY path and nothing is removed "
    + "before it", () => {
    const player = rigSeam(42);
    fitTwo(player.seam, player.tag, player.structureId);
    const plain = player.seam.removeCivilTaggedStructure(player.structureId, player.tag);
    assert.deepStrictEqual(plain, { ok: false, reason: "NOT_EMPTY", detail: "STRUCTURE_NOT_EMPTY" });
    assert.strictEqual(player.shop.calls.list, 0, "no strip without ownRigs");
    player.shop.items.push({ itemID: 900, ownerID: 90000001, locationID: player.structureId, flagID: 4, typeID: 34,
      quantity: 10 });
    const a = createCivilSeamView(player.seam).removeTaggedStructure(player.structureId, stationTagOf(player.tag));
    assert.deepStrictEqual(a, { ok: false, reason: "NOT_EMPTY", detail: structures.RIG_STRIP.FOREIGN });
    assert.deepStrictEqual([player.shop.calls.removeItem, player.shop.items.length, player.shop.receipts.size],
      [0, 3, 2]);

    const stray = rigSeam(42);
    fitTwo(stray.seam, stray.tag, stray.structureId);
    stray.shop.items.push({ itemID: 901, ownerID: CORP, locationID: stray.structureId, flagID: 94,
      typeID: RIGS.CIVIL_RIGS.citadel.medium[0], quantity: 1 });
    const b = createCivilSeamView(stray.seam).removeTaggedStructure(stray.structureId, stationTagOf(stray.tag));
    assert.deepStrictEqual([b.ok, b.reason, b.detail], [false, "NOT_EMPTY", structures.RIG_STRIP.FOREIGN]);
    assert.deepStrictEqual([stray.shop.calls.removeItem, stray.shop.items.length, stray.f.calls.remove], [0, 3, 0]);
  });

  test("CRS3 civil-rigs-strip a strip cut short by a restart finishes on the next pass; a failed receipt retire "
    + "does not change the removal", () => {
    const { f, shop, seam, tag, structureId } = rigSeam(42);
    fitTwo(seam, tag, structureId);
    shop.items.splice(0, 1);
    shop.flags.retireFails = true;
    const view = createCivilSeamView(seam);
    const r = view.removeTaggedStructure(structureId, stationTagOf(tag));
    assert.deepStrictEqual(r, { ok: true, rigsStripped: 1, receiptRetireFailed: true });
    assert.deepStrictEqual([f.calls.destroy, shop.items.length, shop.receipts.size], [0, 0, 2]);
    assert.strictEqual(view.removeTaggedStructure(structureId, stationTagOf(tag)).reason, "NOT_FOUND");
  });

  const driver = loadDriver();
  const name = "civil-rigs-fit-out an ONLINE projected row gets its role rigs once and rigs_fitted_at; a replay is a "
    + "no-op; a new projection item clears the mark";
  const mismatchName = "CRS4 civil-rigs-fit-out a receipt mismatch is a lasting refusal: the row is set aside, "
    + "counted, and the next row still gets its rigs";
  if (!driver.ok) {
    skip(name, `no sqlite driver: ${driver.detail}`);
    skip(mismatchName, `no sqlite driver: ${driver.detail}`);
    return;
  }
  test(mismatchName, () => withStore(driver, (opened) => {
    const store = opened.store;
    const { f, shop, seam, tag, structureId } = rigSeam(opened.worldSeed);
    shop.failOnce({ success: false, ambiguous: true, errorMsg: "IDEMPOTENCY_RECEIPT_MISMATCH" });
    const adapter = fitTwo(seam, tag, structureId);
    assert.deepStrictEqual([adapter.ok, adapter.reason, adapter.detail],
      [false, "RECEIPT_MISMATCH", "IDEMPOTENCY_RECEIPT_MISMATCH"]);
    const second = addCivil(f, "cv:500001:2", opened.worldSeed);
    const seeded = store.transaction("seed", (db) => [structureId, second].map((id, i) => {
      const r = repo.insert(db, { factionId: 500001, seq: i + 1, corporationId: CORP, systemId: 30000101,
        band: "highsec", role: "industry", family: "raitaru", typeId: RAITARU, state: "ONLINE", stateUntilAt: null,
        now: T0 });
      db.prepare(`UPDATE ${S.TABLE_NAME} SET evejs_item_id = ? WHERE civil_id = ?`).run(id, r.civilId);
      return r.civilId;
    }));
    assert.deepStrictEqual(seeded.value, [tag.civilId, "cv:500001:2"], JSON.stringify(seeded));
    const clock = createManualClock(T0 + 100);
    const fitOut = createCivilFitOut({ store, seam, clock, worldSeed: opened.worldSeed, passMs: 5000,
      setTimer: () => ({ cancel() {} }),
      settings: { rigs: { enabled: true, maxFitsPerPass: 1, perStructure: 2 },
        services: { enabled: false, maxPatchesPerPass: 2 } } });
    assert.deepStrictEqual(fitOut.start(), { ok: true });
    try {
      shop.failOnce({ success: false, ambiguous: true, errorMsg: "IDEMPOTENCY_RECEIPT_MISMATCH" });
      fitOut.runPass();
      let st = fitOut.getStatus();
      assert.deepStrictEqual([st.refusedRigs, st.rigsReceiptMismatch, st.rigsFitted], [1, 1, 0]);
      clock.advance(5000);
      fitOut.runPass();
      st = fitOut.getStatus();
      assert.deepStrictEqual([st.refusedRigs, st.rigsReceiptMismatch, st.rigsFitted], [1, 1, 1]);
      assert.deepStrictEqual(shop.items.filter((i) => i.locationID === second).map((i) => i.flagID), [92, 93]);
    } finally {
      fitOut.stop();
    }
  }));
  test(name, () => withStore(driver, (opened) => {
    const store = opened.store;
    const { shop, seam, tag, structureId } = rigSeam(opened.worldSeed);
    const ins = store.transaction("seed", (db) => {
      const r = repo.insert(db, { factionId: 500001, seq: 1, corporationId: CORP, systemId: 30000101, band: "highsec",
        role: "industry", family: "raitaru", typeId: RAITARU, state: "ONLINE", stateUntilAt: null, now: T0 });
      db.prepare(`UPDATE ${S.TABLE_NAME} SET evejs_item_id = ? WHERE civil_id = ?`).run(structureId, r.civilId);
      return r;
    });
    assert.ok(ins.ok && ins.value.ok, JSON.stringify(ins));
    assert.strictEqual(ins.value.civilId, tag.civilId);
    const fittedAt = () => store.transaction("t", (db) => db.prepare(`SELECT rigs_fitted_at AS v FROM ${S.TABLE_NAME} `
      + "WHERE civil_id = ?").get(tag.civilId).v).value;
    const clock = createManualClock(T0 + 100);
    const fitOut = createCivilFitOut({ store, seam, clock, worldSeed: opened.worldSeed, passMs: 5000,
      setTimer: () => ({ cancel() {} }),
      settings: { rigs: { enabled: true, maxFitsPerPass: 2, perStructure: 2 },
        services: { enabled: false, maxPatchesPerPass: 2 } } });
    assert.deepStrictEqual(fitOut.start(), { ok: true });
    try {
      fitOut.runPass();
      assert.deepStrictEqual(shop.items.map((i) => [i.flagID, i.typeID]),
        [[92, RIGS.CIVIL_RIGS.industry.medium[0]], [93, RIGS.CIVIL_RIGS.industry.medium[1]]]);
      assert.strictEqual(Number(fittedAt()), T0 + 100);
      const grants = shop.calls.grant;
      clock.advance(5000);
      fitOut.runPass();
      assert.strictEqual(shop.calls.grant, grants, "a fitted row is not read again");
      assert.strictEqual(fitOut.getStatus().rigsFitted, 1);

      const source = createCivilProjectionSource({ store, settings: { maxProjected: 4, excludeSystemIds: [],
        dockingEmpire: "public", dockingPirate: "none" } });
      const moved = store.transaction("t", (db) => source.recordProjection(db, { stationId: tag.civilId,
        evejsItemId: structureId + 7, at: T0 + 9000 }));
      assert.deepStrictEqual(moved.value, { ok: true });
      assert.strictEqual(fittedAt(), null, "a new vendor structure needs its own rigs");
    } finally {
      fitOut.stop();
    }
  }));
};
