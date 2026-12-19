"use strict";

const assert = require("node:assert/strict");
const { openStore } = require("../../lib/store/blueprintResearchStore");
const { buildCatalog } = require("../../lib/core/catalog");
const { createClaimService } = require("../../lib/service/claimService");
const { createLazyCatalog, createStarterSource } = require("../../lib/runtime");
const { TEXT, createChatCommands } = require("../../lib/service/chatCommands");
const { STARTER_TYPES, STARTER_CONSUMER, starterMailbox,
  markStarterConsumer } = require("../../lib/adapter/starterMailbox");
const { DEFAULTS } = require("../../config");
const { sqliteDatabase, cfg } = require("../helpers");

const CHAR = 90000001;

const ROWS = Object.freeze([
  { blueprintTypeId: 1075, productTypeId: 443, maxRuns: 300, bpPublished: true, copyable: true,
    productCategoryId: 7, productName: "Ship Scanner I", blueprintName: "Ship Scanner I Blueprint" },
  { blueprintTypeId: 2455, productTypeId: 2454, maxRuns: 300, bpPublished: true, copyable: true,
    productCategoryId: 18, productName: "Hobgoblin I", blueprintName: "Hobgoblin I Blueprint" },
  { blueprintTypeId: 341701, productTypeId: 341700, maxRuns: 1, bpPublished: false, copyable: false,
    productCategoryId: 22, productName: "Outlands Shelter", blueprintName: "Outlands Shelter Blueprint" },
]);

function fakeRedeem() {
  const grants = [];
  const keys = new Map();
  return {
    grants,
    grantBpo(characterId, reward) {
      grants.push({ characterId, ...reward });
      const prior = keys.get(reward.receiptKey);
      if (prior) return { ok: true, tokenId: prior, duplicate: true };
      const tokenId = 700000000 + keys.size + 1;
      keys.set(reward.receiptKey, tokenId);
      return { ok: true, tokenId, duplicate: false };
    },
    notifyRedeemQueue: () => ({ ok: true }),
  };
}

function openMemoryStore() {
  const opened = openStore({ Database: sqliteDatabase(), filePath: ":memory:", now: () => 1000 });
  assert.equal(opened.ok, true, opened.detail);
  const real = opened.store;
  const marks = [];
  const store = {
    getProgress: (...args) => real.getProgress(...args),
    listProgress: (...args) => real.listProgress(...args),
    markClaimed: (...args) => {
      marks.push(args);
      return real.markClaimed(...args);
    },
  };
  return { real, store, marks };
}

function setup(overrides = {}, globalObj = {}) {
  const c = cfg({ starterTypeIds: [443], ...overrides });
  const lines = [];
  const logger = { log: (line) => lines.push(line) };
  const starter = createStarterSource(c, globalObj, logger);
  const catalog = createLazyCatalog(() => ({ ok: true, rows: ROWS }), c, () => {}, () => 0, starter.ids,
    starter.events);
  return { c, catalog, lines, globalObj };
}

module.exports = ({ test }) => {
  test("starter type is claimed many times without points while other types stay once", () => {
    const { c, catalog, lines } = setup();
    const { real, store, marks } = openMemoryStore();
    const redeem = fakeRedeem();
    const clock = { ms: 5000 };
    const service = createClaimService({ store, catalog, redeem, cfg: c, now: () => clock.ms });

    const first = service.claim(CHAR, 443, null);
    clock.ms += 1;
    const second = service.claim(CHAR, 1075, null);
    assert.deepEqual(first, { ok: true, blueprintTypeId: 1075, tokenId: 700000001, duplicate: false, starter: true });
    assert.deepEqual(second, { ok: true, blueprintTypeId: 1075, tokenId: 700000002, duplicate: false, starter: true });
    assert.deepEqual(redeem.grants.map((g) => g.receiptKey),
      [`blueprintResearch:starter:${CHAR}:1075:5000`, `blueprintResearch:starter:${CHAR}:1075:5001`]);
    assert.equal(redeem.grants[0].description, "Blueprint Research starter: Ship Scanner I");
    assert.equal(marks.length, 0);
    assert.equal(real.getProgress(CHAR, 443), null);
    assert.deepEqual(lines, ["starter: on (1 types: Ship Scanner I)"]);

    real.addPoints(CHAR, [{ productTypeId: 2454, blueprintTypeId: 2455, add: 1000, source: "scan" }]);
    assert.equal(service.claim(CHAR, 2454, null).ok, true);
    assert.deepEqual(service.claim(CHAR, 2454, null), { ok: false, reason: "ALREADY_CLAIMED" });

    const chat = createChatCommands({ claimService: service, catalog, cfg: c });
    assert.equal(chat.handle({ characterID: CHAR }, "!bpr claim 443"), TEXT.starterSent);
    const listed = chat.handle({ characterID: CHAR }, "!bpr");
    assert.match(listed, /^Hobgoblin I \(2454\): 100% .* \| Starter types: 1 - claim any time \(!bpr claim <typeID>/);
    assert.equal(chat.handle({ characterID: CHAR }, "!bpr status 443"),
      "Ship Scanner I: starter - claim any time (!bpr claim 443)");

    const slow = createClaimService({ store, catalog, redeem, cfg: cfg({ starterClaimCooldownMs: 60000 }),
      now: () => clock.ms });
    assert.equal(slow.claim(CHAR, 443, null).ok, true);
    clock.ms += 1000;
    assert.deepEqual(slow.claim(CHAR, 443, null), { ok: false, reason: "STARTER_COOLDOWN", waitMs: 59000 });
    clock.ms += 59000;
    assert.equal(slow.claim(CHAR, 443, null).ok, true);
    real.close();
  });

  test("default starter list leaves the whole !bpr list to the progress of the player", () => {
    const starterRows = DEFAULTS.starterTypeIds.map((typeId) => ({ ...ROWS[0], blueprintTypeId: 200000 + typeId,
      productTypeId: typeId, productName: `Starter ${typeId}` }));
    const c = cfg();
    const others = Array.from({ length: c.statusListLimit + 1 }, (_, index) => ({ ...ROWS[1],
      blueprintTypeId: 300000 + index, productTypeId: 30000 + index, productName: `Module ${index}` }));
    const starter = createStarterSource(c, {}, { log: () => {} });
    const catalog = createLazyCatalog(() => ({ ok: true, rows: [...starterRows, ...others] }), c, () => {}, () => 0,
      starter.ids, starter.events);
    const { real, store } = openMemoryStore();
    const service = createClaimService({ store, catalog, redeem: fakeRedeem(), cfg: c, now: () => 7 });
    const chat = createChatCommands({ claimService: service, catalog, cfg: c });
    const say = () => chat.handle({ characterID: CHAR }, "!bpr").split(" | ");
    const summary = `Starter types: ${DEFAULTS.starterTypeIds.length} - claim any time (!bpr claim <typeID>, `
      + "list in the Starter tab of !bpr codex)";
    assert.deepEqual(say(), [TEXT.empty, summary]);

    const add = (row, points) => real.addPoints(CHAR, [{ productTypeId: row.productTypeId,
      blueprintTypeId: row.blueprintTypeId, add: points, source: "scan" }]);
    add(starterRows[4], 900);
    add(others[0], 420);
    assert.deepEqual(say(), ["Module 0 (30000): 42% (420/1000) BPC 0/5", summary]);
    others.slice(1).forEach((row, index) => add(row, 10 + index));
    const lines = say();
    assert.equal(lines.length, c.statusListLimit + 1);
    assert.equal(lines.filter((line) => line.startsWith("Module ")).length, c.statusListLimit);
    assert.equal(lines[c.statusListLimit], summary);
    real.close();
  });

  test("empty starter list behaves like the plain catalog", () => {
    const { c, catalog, lines } = setup({ starterTypeIds: [] });
    const plain = buildCatalog(ROWS, c);
    for (const id of [443, 1075, 2454, 341701, 999]) {
      assert.deepEqual(catalog.resolve(id), plain.resolve(id), String(id));
    }
    assert.deepEqual(catalog.starterEntries(), []);
    const run = (cat) => {
      const { real, store } = openMemoryStore();
      real.addPoints(CHAR, [{ productTypeId: 443, blueprintTypeId: 1075, add: 1000, source: "scan" }]);
      const service = createClaimService({ store, catalog: cat, redeem: fakeRedeem(), cfg: c, now: () => 7 });
      const out = [service.status(CHAR), service.claim(CHAR, 443, null), service.claim(CHAR, 443, null),
        service.claim(CHAR, 2454, null), service.status(CHAR, 443)];
      real.close();
      return out;
    };
    assert.deepEqual(run(catalog), run(plain));
    assert.deepEqual(lines, ["starter: on (0 types)"]);
    const off = setup({ starterEnabled: false }, { [STARTER_TYPES]: new Map([["other", [341701]]]) });
    assert.deepEqual(off.catalog.resolve(443), plain.resolve(443));
    assert.equal(off.catalog.resolve(341701), null);
  });

  test("other mods add starter types through the mailbox", () => {
    const globalObj = {};
    starterMailbox(globalObj).set("outlands", [341701, 999]);
    const { catalog, lines } = setup({}, globalObj);
    assert.equal(catalog.resolve(341701).starter, true);
    assert.equal(catalog.byProduct(341700).blueprintTypeId, 341701);
    assert.deepEqual(catalog.starterEntries().map((e) => e.productTypeId), [443, 341700]);
    starterMailbox(globalObj).set("outlands", [341701, 2454]);
    assert.equal(catalog.byProduct(2454).starter, true);
    assert.deepEqual(lines, ["starter: type 999 has no blueprint - skipped",
      "starter: on (2 types: Ship Scanner I, Outlands Shelter)",
      "starter: on (3 types: Ship Scanner I, Outlands Shelter, Hobgoblin I)"]);

    const ignored = setup({ starterExternalEnabled: false }, globalObj);
    assert.equal(ignored.catalog.resolve(341701), null);
    assert.equal(ignored.catalog.byProduct(2454).starter, undefined);

    const foreign = { [STARTER_TYPES]: "not a map" };
    assert.equal(starterMailbox(foreign).size, 0);
    assert.equal(foreign[STARTER_TYPES], "not a map");
    const marker = markStarterConsumer(globalObj, { active: true, external: false });
    assert.deepEqual(globalObj[STARTER_CONSUMER], { version: 1, active: true, external: false });
    assert.equal(Object.isFrozen(marker), true);
  });
};
