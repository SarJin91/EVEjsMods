"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const config = require("../../../config");
const CS = require("../../../lib/adapter/contractSkills");
const { createAdapter } = require("../../../lib/adapter");
const { createTradeExecutor } = require("../../../lib/economy/trade/tradeExecutor");
const { createFakeTradeAdapter } = require("../../_support/fakeTradeAdapter");
const { harness: H } = require("../../battle/settlement.test");
const { harness: W } = require("../tradeSellEscrow.test");

const MOD_DIR = path.resolve(__dirname, "..", "..", "..");
const SERVER_SRC = path.resolve(MOD_DIR, "..", "..", "server", "src");
const FAKE_SRC = path.join(path.sep, "x", "server", "src");
const readSource = (rel) => fs.readFileSync(path.join(SERVER_SRC, rel), "utf8").replace(/\r\n/g, "\n");
const resolve = (env) => config.resolveConfig({ env, modDir: MOD_DIR });

const F = H.FACTION_A;
const CEO = 3019001;
const CHAR = 91000001;
const CHAR_CORP = 98000001;
const CHAR_A = 91000011;
const ALL_FIVE = [{ typeID: 25233, level: 5 }, { typeID: 25235, level: 5 }, { typeID: 73912, level: 5 }];

function fakeSkillState(initial = {}) {
  const levels = new Map(Object.entries(initial).map(([id, m]) => [Number(id), new Map(Object.entries(m)
    .map(([t, l]) => [Number(t), l]))]));
  const calls = { grant: [], read: [] };
  return {
    calls,
    getCharacterSkillMap(id, options) {
      calls.read.push([id, options]);
      const own = levels.get(id) || new Map();
      return new Map([...own].map(([typeID, level]) => [typeID, { typeID, trainedSkillLevel: level }]));
    },
    grantCharacterSkillLevels(id, list) {
      calls.grant.push([id, list]);
      if (!levels.has(id)) levels.set(id, new Map());
      for (const { typeID, level } of list) levels.get(id).set(typeID, level);
      return list.map(({ typeID, level }) => ({ typeID, trainedSkillLevel: level }));
    },
  };
}

const gameOf = (skills) => (rel) => (rel === "services/skills/skillState"
  ? { ok: true, exports: skills } : { ok: false, reason: "not_in_game_modules" });

function telemetrySpy() {
  const counts = new Map();
  return { count(name, value = 1) { counts.set(name, (counts.get(name) || 0) + value); },
    observe() {}, sum: (name) => counts.get(name) || 0 };
}

function insertOffer(env, { id, factionId, stationId, itemKey, state, contractId = null, characterId = null }) {
  env.tx((db) => db.prepare("INSERT INTO world_trade_offers (offer_id, faction_id, station_id, system_id, "
    + "issuer_corporation_id, item_kind, item_key, type_id, quantity, unit_price_milli, isk_total, ref_price_milli, "
    + "cap_price_milli, price_source, state, contract_id, created_at, expires_at, updated_at, version, side, "
    + "issuer_character_id, issuer_character_corp_id) VALUES (?, ?, ?, ?, ?, 'mineral', ?, ?, 10, 1100, 11, 1000, "
    + "1960, 'bid', ?, ?, ?, ?, ?, 1, 'buy', ?, ?)")
    .run(id, factionId, stationId, H.S.N0, W.CORP, itemKey, Number(itemKey.split(":")[1]), state, contractId,
      env.at, env.at + 86400000, env.at, characterId, characterId === null ? null : CHAR_CORP));
}

function makeExec(env, shared, fake, over, extra) {
  const trade = { ...W.DEFAULTS.trade, enabled: true, contractsEnabled: true, wtsEnabled: false, virtualIssuers: false,
    externalPriceEnabled: false, maxBuyOrderOrphansPerPass: 0, maxRefundSweepsPerPass: 0, ...over };
  return createTradeExecutor({
    store: env.store, journal: env.journal, offers: env.offers, budgets: env.budgets,
    getStations: () => env.stations, adapter: fake,
    priceCache: { put() {}, peek() { return null; }, getStatus() { return { entries: 0 }; } },
    config: { trade }, clock: shared.clock, mode: "run", getGovernor: () => ({ admits: () => true }),
    factionNames: new Map([[F, "Sansha"]]), logger: { log() {} }, ...extra,
  });
}

module.exports = ({ test, skip }) => {
  test("CS1 ensureContractSkills: grant of the three skills to 5, second call cached, skilled issuer no grant, "
    + "disabled no vendor call", () => {
    const skills = fakeSkillState();
    const cs = CS.createContractSkills({ requireGame: gameOf(skills) });
    const first = cs.ensureContractSkills(CEO);
    assert.deepStrictEqual(first, { ok: true, changed: 3, corpLimit: 60, personalLimit: 41, cached: false });
    assert.deepStrictEqual(skills.calls.grant, [[CEO, ALL_FIVE]]);
    assert.ok(skills.calls.read.every(([, o]) => o.readOnly === true && o.skipBootstrap === true), "read only reads");
    const reads = skills.calls.read.length;
    const second = cs.ensureContractSkills(CEO);
    assert.deepStrictEqual([second.ok, second.changed, second.cached], [true, 0, true]);
    assert.deepStrictEqual([skills.calls.grant.length, skills.calls.read.length], [1, reads], "no vendor call");

    const skilled = fakeSkillState({ [CHAR]: { 25233: 5, 25235: 5, 73912: 5 } });
    const fresh = CS.createContractSkills({ requireGame: gameOf(skilled) }).ensureContractSkills(CHAR);
    assert.deepStrictEqual([fresh.ok, fresh.changed, fresh.cached], [true, 0, false]);
    assert.strictEqual(skilled.calls.grant.length, 0);

    const off = fakeSkillState();
    const disabled = CS.createContractSkills({ requireGame: gameOf(off), enabled: false });
    assert.deepStrictEqual(disabled.ensureContractSkills(CEO), { ok: false, reason: "DISABLED" });
    assert.deepStrictEqual([off.calls.grant.length, off.calls.read.length], [0, 0]);
    assert.deepStrictEqual(disabled.contractLimitsOf(CEO), { ok: true, corpLimit: 10, personalLimit: 1 });
    assert.deepStrictEqual(off.calls.grant.length, 0, "the limit read never grants");
  });

  const driver = H.loadDriver();
  const needsDriver = (name, fn) => {
    if (driver.ok) test(name, fn);
    else skip(name, `better-sqlite3 unavailable (${driver.detail})`);
  };

  needsDriver("CS2 executor: NPC issuer at maxOpenContractsPerIssuer keeps the offer PLANNED; virtual issuer at its "
    + "personal limit gets no create", () => H.withStore(driver, async (reopen) => {
    const shared = H.sharedOf();
    const env = await W.boot(reopen(), shared, {});
    W.addStation(env, "npc-a", F);
    W.addStation(env, "npc-b", H.FACTION_B);
    insertOffer(env, { id: "cs2_open_a", factionId: F, stationId: "npc-a", itemKey: "type:34", state: "OPEN",
      contractId: 9001 });
    insertOffer(env, { id: "cs2_open_b", factionId: H.FACTION_B, stationId: "npc-b", itemKey: "type:35", state: "OPEN",
      contractId: 9002 });
    insertOffer(env, { id: "cs2_planned", factionId: F, stationId: "npc-a", itemKey: "type:36", state: "PLANNED" });
    const before = W.offerOf(env, "cs2_planned");

    const fake = createFakeTradeAdapter();
    fake.tradeReadIssuer = (corporationId) => Promise.resolve({ ok: true,
      issuer: { corporationId, ceoId: CEO, isNpc: true, hasRuntime: true } });
    const ensured = [];
    fake.ensureContractSkills = (id) => {
      ensured.push(id);
      return { ok: true, changed: 0, corpLimit: 60, personalLimit: 41, cached: true };
    };
    fake.contractLimitsOf = () => ({ ok: true, corpLimit: 10, personalLimit: 1 });
    const creates = [];
    const create = fake.tradeCreateContract;
    fake.tradeCreateContract = (p) => { creates.push(p.offerId); return create(p); };
    const telemetry = telemetrySpy();
    const probe = env.tx((db) => env.offers.countContractIssuesByCorp(db));
    assert.deepStrictEqual([...probe.counts], [[W.CORP, 2]], "ISSUING + OPEN of the corporation over both factions");
    await makeExec(env, shared, fake, { maxOpenContractsPerIssuer: 2 }, { telemetry }).runPass();
    const after = W.offerOf(env, "cs2_planned");
    assert.deepStrictEqual([after.state, after.version], ["PLANNED", before.version]);
    assert.strictEqual(telemetry.sum("trade.issuerAtLimit"), 1);
    assert.deepStrictEqual(ensured, [CEO], "the cap reads the CEO limits");
    assert.deepStrictEqual(creates, []);

    insertOffer(env, { id: "cs2_char_open", factionId: F, stationId: "npc-a", itemKey: "type:37", state: "OPEN",
      contractId: 9003, characterId: CHAR_A });
    insertOffer(env, { id: "cs2_char_planned", factionId: F, stationId: "npc-a", itemKey: "type:38",
      state: "PLANNED" });
    const vc = { listTradeIssuers: () => ({ ok: true, ready: true,
      issuers: [{ characterId: CHAR_A, corporationId: CHAR_CORP, slot: 1 }] }) };
    ensured.length = 0;
    const t2 = telemetrySpy();
    await makeExec(env, shared, fake, { virtualIssuers: true, contractSkillsEnabled: false },
      { telemetry: t2, getVirtualCorps: () => vc }).runPass();
    const charPlanned = W.offerOf(env, "cs2_char_planned");
    assert.deepStrictEqual([charPlanned.state, charPlanned.issuerCharacterId], ["PLANNED", null]);
    assert.ok(t2.sum("trade.issuerAtLimit") >= 1, "the virtual issuer is at its limit");
    assert.deepStrictEqual(ensured, [], "no grant when the skills are off");
    assert.deepStrictEqual(creates, []);
  }));

  test("CS3 config: defaults quiet (no W373, no limit notes), lower issuer cap -> W373, skills off -> notes as the "
    + "vendor base limits", () => {
    const tradeOn = { EVEJS_LNE_TRADE_ENABLED: "1", EVEJS_LNE_STRATEGY_ENABLED: "1" };
    const d = resolve({});
    assert.deepStrictEqual([d.config.trade.contractSkillsEnabled, d.config.trade.maxOpenContractsPerIssuer], [true, 60]);
    assert.deepStrictEqual(config.contractLimitNotes(d.config), { trade: [], freeCorps: [] });
    assert.deepStrictEqual(resolve(tradeOn).warnings.filter((w) => w.includes("W373")), []);
    const low = resolve({ ...tradeOn, EVEJS_LNE_TRADE_MAX_OPEN_CONTRACTS_PER_ISSUER: "30" });
    assert.deepStrictEqual(low.warnings.filter((w) => w.includes("W373")).length, 1, low.warnings.join("\n"));
    const off = config.contractLimitNotes(resolve({ EVEJS_LNE_TRADE_CONTRACT_SKILLS_ENABLED: "0" }).config);
    assert.ok(off.trade.some((w) => w.startsWith("open offers per faction (32) > 10 ")), off.trade.join("\n"));
  });

  test("CS4 vendor facts: limit tables equal the mod constants, count per issuing character, skill read without "
    + "bootstrap; readOnly skips the write, the grant returns every requested record", () => {
    const src = readSource("services/contracts/contractRuntimeState.js");
    const tableOf = (name) => {
      const m = new RegExp(`const ${name} = Object\\.freeze\\(\\[([0-9, ]+)\\]\\);`).exec(src);
      assert.ok(m, name);
      return m[1].split(",").map((s) => Number(s.trim()));
    };
    assert.deepStrictEqual(tableOf("NUM_CONTRACTS_BY_SKILL"), [...CS.NUM_CONTRACTS_BY_SKILL]);
    assert.deepStrictEqual(tableOf("NUM_CONTRACTS_BY_ADVSKILL"), [...CS.NUM_CONTRACTS_BY_ADVSKILL]);
    assert.deepStrictEqual(tableOf("NUM_CONTRACTS_BY_SKILL_CORP"), [...CS.NUM_CONTRACTS_BY_SKILL_CORP]);
    assert.deepStrictEqual([CS.SKILLED_LIMITS.corpLimit, CS.SKILLED_LIMITS.personalLimit],
      [config.VENDOR_CONTRACT_LIMIT_CORP_SKILLED, config.VENDOR_CONTRACT_LIMIT_CHARACTER_SKILLED]);
    assert.deepStrictEqual([CS.BASE_LIMITS.corpLimit, CS.BASE_LIMITS.personalLimit],
      [config.VENDOR_CONTRACT_LIMIT_CORP, config.VENDOR_CONTRACT_LIMIT_CHARACTER]);
    assert.ok(src.includes("record.issuerID === getSessionCharacterID(session)"), "counted per issuing character");
    const levels = src.slice(src.indexOf("function getContractSkillLevels(session) {"));
    assert.ok(levels.slice(0, levels.indexOf("\n}\n")).includes("{ skipBootstrap: true }"), "read without bootstrap");
    assert.ok(levels.includes("effectiveSkillLevel ?? skills.get(typeID)?.trainedSkillLevel ?? "
      + "skills.get(typeID)?.skillLevel"), "the level formula");

    const skill = readSource("services/skills/skillState.js");
    const ensure = skill.slice(skill.indexOf("function ensureSkillRecords(charId, options = {}) {"));
    const ensureBody = ensure.slice(0, ensure.indexOf("\n}\n"));
    assert.ok(ensureBody.includes("if (dirty && !options.readOnly) {"), "readOnly never writes");
    assert.ok(ensureBody.includes("if (options.readOnly) return skills;"), "readOnly skips the skill point sync");
    const grant = skill.slice(skill.indexOf("function grantCharacterSkillLevels(charId, skillLevels = []) {"));
    const grantBody = grant.slice(0, grant.indexOf("\n}\n"));
    assert.ok(grantBody.includes("skipBootstrap: true"), "the grant skips the bootstrap");
    assert.ok(grantBody.includes(".filter((record) => grantedSkillLevelByTypeID.has(toNumber(record.typeID, 0)))"),
      "the grant returns every requested record, not only the changed ones");
  });

  test("CS5 create facades: courier create grants the issuer once, the second create of the same issuer does not",
    async () => {
      const key = (rel) => path.join(FAKE_SRC, `${rel}.js`);
      const skills = fakeSkillState();
      const contracts = { createContract: async () => ({ success: true, contractIDs: [7001] }) };
      const items = { ITEM_FLAGS: { HANGAR: 4, CORP_DELIVERIES: 62 },
        listContainerItems: () => [{ itemID: 5001, ownerID: CHAR, typeID: 1230, stacksize: 300, singleton: 0 }] };
      const cache = {
        [key("services/skills/skillState")]: { exports: skills },
        [key("services/contracts/contractRuntimeState")]: { exports: contracts },
        [key("services/inventory/itemStore")]: { exports: items },
      };
      const adapter = createAdapter({ moduleApi: { _cache: cache }, logger: { log() {} } });
      adapter.setServerSrc(FAKE_SRC);
      const courier = { offerId: "fcc:3:1", corporationId: CHAR_CORP, ceoId: CHAR, npcStationId: 60000011,
        destinationStationId: 60000012, typeId: 1230, quantity: 300, rewardIsk: 450000, collateralIsk: 2000000,
        numDays: 3, minutesExpire: 4320, title: "Courier: Veldspar x300", description: "x [LNE:fcc:3:1]",
        grantItemIds: [5001] };
      await adapter.tradeCreateCourierContract(courier);
      assert.deepStrictEqual(skills.calls.grant, [[CHAR, ALL_FIVE]]);
      await adapter.tradeCreateCourierContract({ ...courier, offerId: "fcc:3:2", description: "x [LNE:fcc:3:2]" });
      assert.strictEqual(skills.calls.grant.length, 1, "no second grant");
      assert.deepStrictEqual(adapter.ensureContractSkills(CHAR).cached, true);
    });
};
