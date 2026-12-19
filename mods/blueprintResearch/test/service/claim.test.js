"use strict";

const assert = require("node:assert/strict");
const { openStore } = require("../../lib/store/blueprintResearchStore");
const { buildCatalog } = require("../../lib/core/catalog");
const { createRedeem } = require("../../lib/adapter/redeem");
const { createClaimService } = require("../../lib/service/claimService");
const { createLazyCatalog } = require("../../lib/runtime");
const { TEXT, createChatCommands } = require("../../lib/service/chatCommands");
const { sqliteDatabase, cfg } = require("../helpers");

const CHAR = 90000001;
const NO_ACCOUNT_CHAR = 5;
const RECEIPT_KEY_PATTERN = /^[A-Za-z0-9:._-]{1,96}$/;
const LOCAL_REDEEM_TOKEN_BASE = 700000000;

function fakeVendorRedeem(accounts) {
  const receipts = new Map();
  const tokens = [];
  const positive = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0;
  function grantOnce(characterID, reward) {
    const key = String(reward && reward.receiptKey || "");
    const typeID = Number(reward && reward.typeID);
    const quantity = reward && reward.quantity !== undefined ? Number(reward.quantity) : 1;
    const blueprintRuns = reward && reward.blueprintRuns !== undefined ? Number(reward.blueprintRuns) : 0;
    if (!positive(characterID) || !RECEIPT_KEY_PATTERN.test(key) || !positive(typeID) || !positive(quantity)
      || (blueprintRuns !== 0 && !positive(blueprintRuns))) {
      throw new Error("REWARD_TOKEN_INVALID");
    }
    const accountID = accounts.get(Number(characterID)) || 0;
    if (!positive(accountID)) throw new Error(`REWARD_TOKEN_NO_ACCOUNT ${characterID}`);
    const prior = receipts.get(key) || null;
    if (prior && (prior.typeID !== typeID || prior.quantity !== quantity
      || prior.characterID !== Number(characterID) || prior.blueprintRuns !== blueprintRuns)) {
      throw new Error("REWARD_TOKEN_RECEIPT_CONFLICT");
    }
    let tokenID = prior ? prior.tokenID : 0;
    if (!prior) {
      tokenID = LOCAL_REDEEM_TOKEN_BASE + tokens.length + 1;
      tokens.push({ tokenID, typeID, quantity, label: reward.label, description: reward.description,
        ...(blueprintRuns > 0 ? { blueprintRuns } : {}) });
      receipts.set(key, { tokenID, typeID, quantity, blueprintRuns, characterID: Number(characterID) });
    }
    return { accountID, tokenID, duplicate: Boolean(prior) };
  }
  return { grantOnce, tokens };
}

function makeSession() {
  const sent = [];
  return { sent, characterID: CHAR, sendNotification: (...args) => sent.push(args) };
}

module.exports = ({ test }) => {
  test("failed catalog load waits for the retry time", () => {
    const clock = { ms: 1000 };
    let loads = 0;
    let rows = null;
    const errors = [];
    const catalog = createLazyCatalog(() => {
      loads += 1;
      return rows ? { ok: true, rows } : { ok: false, reason: "READ_FAILED" };
    }, cfg({ catalogRetryMs: 5000 }), (failure) => errors.push(failure.reason), () => clock.ms);
    assert.equal(catalog.byProduct(2454), null);
    assert.equal(catalog.available(), false);
    clock.ms += 4999;
    assert.equal(catalog.byProduct(2454), null);
    assert.equal(loads, 1);
    assert.deepEqual(errors, ["READ_FAILED"]);
    rows = [];
    clock.ms += 1;
    assert.equal(catalog.available(), true);
    assert.equal(loads, 2);
    catalog.byProduct(2454);
    assert.equal(loads, 2);
  });

  test("claim survives crash", () => {
    const opened = openStore({ Database: sqliteDatabase(), filePath: ":memory:", now: () => 1000 });
    assert.equal(opened.ok, true, opened.detail);
    const real = opened.store;
    let failNextMark = true;
    const store = {
      getProgress: (...args) => real.getProgress(...args),
      listProgress: (...args) => real.listProgress(...args),
      addPoints: (...args) => real.addPoints(...args),
      markClaimed(...args) {
        if (failNextMark) {
          failNextMark = false;
          throw new Error("disk I/O error");
        }
        return real.markClaimed(...args);
      },
    };
    const c = cfg();
    const catalog = buildCatalog([{ blueprintTypeId: 2455, productTypeId: 2454, maxRuns: 300, bpPublished: true,
      copyable: true, productCategoryId: 18, productName: "Hobgoblin I", blueprintName: "Hobgoblin I Blueprint" }], c);
    const vendor = fakeVendorRedeem(new Map([[CHAR, 77]]));
    let grantCalls = 0;
    const redeem = createRedeem({ loadGrantOnce: () => (...args) => {
      grantCalls += 1;
      return vendor.grantOnce(...args);
    } });
    const service = createClaimService({ store, catalog, redeem, cfg: c, now: () => 2000 });
    const session = makeSession();

    real.addPoints(CHAR, [{ productTypeId: 2454, blueprintTypeId: 2455, add: 999, source: "scan" }]);
    assert.deepEqual(service.claim(CHAR, 2454, session),
      { ok: false, reason: "NOT_READY", points: 999, target: 1000 });
    assert.equal(grantCalls, 0);

    real.addPoints(CHAR, [{ productTypeId: 2454, blueprintTypeId: 2455, add: 1, source: "kill" }]);
    const crashed = service.claim(CHAR, 2455, session);
    assert.equal(crashed.ok, false);
    assert.equal(crashed.reason, "STORE_WRITE_FAILED");
    assert.equal(vendor.tokens.length, 1);
    assert.equal(real.getProgress(CHAR, 2454).claimedAtMs, null);

    const retried = service.claim(CHAR, 2454, session);
    assert.deepEqual(retried, { ok: true, blueprintTypeId: 2455, tokenId: 700000001, duplicate: true });
    assert.equal(vendor.tokens.length, 1);
    assert.equal(vendor.tokens[0].typeID, 2455);
    assert.equal(vendor.tokens[0].quantity, 1);
    assert.equal(vendor.tokens[0].blueprintRuns, undefined);
    assert.equal(vendor.tokens[0].description, "Blueprint Research research: Hobgoblin I");
    assert.equal(real.getProgress(CHAR, 2454).claimTokenId, 700000001);
    assert.deepEqual(session.sent, [["OnRedeemingQueueUpdated", "clientID", []]]);

    const third = service.claim(CHAR, 2454, session);
    assert.deepEqual(third, { ok: false, reason: "ALREADY_CLAIMED" });
    assert.equal(grantCalls, 2);
    assert.equal(vendor.tokens.length, 1);

    real.addPoints(NO_ACCOUNT_CHAR, [{ productTypeId: 2454, blueprintTypeId: 2455, add: 1000, source: "scan" }]);
    const noAccount = service.claim(NO_ACCOUNT_CHAR, 2454, null);
    assert.equal(noAccount.ok, false);
    assert.equal(noAccount.reason, "NO_ACCOUNT");
    assert.equal(real.getProgress(NO_ACCOUNT_CHAR, 2454).claimedAtMs, null);
    real.close();
  });

  test("claim reads stored blueprint and reports missing catalog", () => {
    const opened = openStore({ Database: sqliteDatabase(), filePath: ":memory:", now: () => 1000 });
    assert.equal(opened.ok, true, opened.detail);
    const real = opened.store;
    const c = cfg({ statusListLimit: 2 });
    const row = (productTypeId, blueprintTypeId) => ({ blueprintTypeId, productTypeId, maxRuns: 10, bpPublished: true,
      copyable: true, productCategoryId: 7, productName: `p${productTypeId}`, blueprintName: `b${blueprintTypeId}` });
    const catalog = buildCatalog([row(2454, 2999), row(3000, 3001), row(3100, 3101)], c);
    const vendor = fakeVendorRedeem(new Map([[CHAR, 77]]));
    const redeem = createRedeem({ loadGrantOnce: () => vendor.grantOnce });
    const service = createClaimService({ store: real, catalog, redeem, cfg: c, now: () => 2000 });

    real.addPoints(CHAR, [{ productTypeId: 2454, blueprintTypeId: 2455, add: 1000, source: "scan" }]);
    const claimed = service.claim(CHAR, 2454, null);
    assert.equal(claimed.ok, true);
    assert.equal(claimed.blueprintTypeId, 2455);
    assert.equal(vendor.tokens[0].typeID, 2455);

    real.addPoints(CHAR, [{ productTypeId: 9001, blueprintTypeId: 9002, add: 900, source: "scan" },
      { productTypeId: 9003, blueprintTypeId: 9004, add: 800, source: "scan" },
      { productTypeId: 3000, blueprintTypeId: 3001, add: 5, source: "scan" },
      { productTypeId: 3100, blueprintTypeId: 3101, add: 4, source: "scan" }]);
    const listed = service.status(CHAR);
    assert.deepEqual(listed.items.map((item) => item.entry.productTypeId), [3000, 3100]);

    const missing = createClaimService({ store: real, catalog: createLazyCatalog(() => ({ ok: false,
      reason: "READ_FAILED" }), c, () => {}), redeem, cfg: c });
    assert.deepEqual(missing.status(CHAR), { ok: false, reason: "CATALOG_UNAVAILABLE" });
    assert.deepEqual(missing.claim(CHAR, 3000, null), { ok: false, reason: "CATALOG_UNAVAILABLE" });
    const chat = createChatCommands({ claimService: missing, catalog: null, cfg: c });
    for (const message of ["!bpr", "!bpr status 3000", "!bpr claim 3000"]) {
      assert.equal(chat.handle({ characterID: CHAR }, message), TEXT.storeFailed, message);
    }
    real.close();
  });
};
