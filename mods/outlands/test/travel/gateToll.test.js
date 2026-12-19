"use strict";

const assert = require("node:assert/strict");
const { quoteGateToll, formatIsk, tollKey } = require("../../lib/travel/gateToll");
const { installGateTravel, loadGateTravelSeams, MODULES } = require("../../lib/adapter/gateTravelWrap");
const { createRuntime } = require("../../lib/runtime");
const { cfg, manualTimers } = require("../helpers");

const CHAR_ID = 90000001;
const GATE_ID = 50001248;
const VENTURE = 32880;
const CAPSULE = 670;
const ENTRY_TYPE = 140;
const NOW = 1765900000000;
const TOLL_ONLY = Object.freeze({ gateFuelEnabled: false, gateTollEnabled: true });

function capture() {
  const lines = [];
  return { lines, logger: { log: (line) => lines.push(line), logError: (line) => lines.push(line), debug() {} } };
}

function fakeBeyonce(outcome) {
  const calls = [];
  class BeyonceService {
    Handle_CmdStargateJump(args, session) {
      calls.push(args);
      if (outcome === "throw") throw new Error("TOO_FAR_FROM_STARGATE");
      if (outcome === "jump") session._transitionState = { kind: "stargate-jump", transitionID: "1" };
      return null;
    }
  }
  return { BeyonceService, calls };
}

function fakeGame({ balance = 5000, typeID = VENTURE, adjust } = {}) {
  const debits = [];
  const record = { solarSystemID: 30000142 };
  const game = {
    wallet: {
      JOURNAL_ENTRY_TYPE: Object.freeze({ STRUCTURE_GATE_JUMP: ENTRY_TYPE }),
      getCharacterWallet: (charID) => (charID === CHAR_ID ? { characterID: charID, balance } : null),
      async adjustCharacterBalanceAsync(charID, amount, options, metadata) {
        debits.push({ charID, amount, options, metadata });
        return adjust ? adjust() : { success: true };
      },
    },
    characters: { getActiveShipRecord: () => ({ itemID: 1, typeID }), peekCharacterRecord: () => record },
    items: { isCapsuleTypeID: (id) => id === CAPSULE },
    types: { resolveItemByTypeID: (id) => (id === VENTURE ? { typeID: id, mass: 1200000 } : { typeID: id, mass: null }) },
    errors: {
      throwWrappedUserError(message, values) {
        const err = new Error(message);
        err.values = values;
        throw err;
      },
    },
    fuel: {},
  };
  return { game, debits, record };
}

const settle = () => new Promise(setImmediate);

function install(outcome, gameOptions, settings = {}) {
  const beyonce = fakeBeyonce(outcome);
  const { game, debits, record } = fakeGame(gameOptions);
  const { lines, logger } = capture();
  const timers = manualTimers();
  const toll = installGateTravel(beyonce.BeyonceService, { game, logger, now: () => NOW, timers,
    settings: cfg({ ...TOLL_ONLY, ...settings }) });
  assert.equal(toll.ok, true);
  const service = new beyonce.BeyonceService();
  const jumpAndArrive = async (args) => {
    const session = { characterID: CHAR_ID };
    const result = await service.Handle_CmdStargateJump(args, session);
    record.solarSystemID = 30000144;
    session._transitionState = null;
    timers.fire();
    return result;
  };
  return { ...beyonce, debits, lines, toll, service, jumpAndArrive };
}

module.exports = ({ test }) => {
  test("gate toll scale", () => {
    const settings = cfg();
    assert.deepEqual(quoteGateToll({ capsule: true, massKg: null }, settings), { ok: true, fee: 0 });
    assert.deepEqual(quoteGateToll({ capsule: false, massKg: 1200000 }, settings), { ok: true, fee: 1200 });
    assert.deepEqual(quoteGateToll({ capsule: false, massKg: 50000 }, settings), { ok: true, fee: 100 });
    assert.deepEqual(quoteGateToll({ capsule: false, massKg: 20000000000 }, settings), { ok: true, fee: 10000000 });
    assert.deepEqual(quoteGateToll({ capsule: false, massKg: 1200001 }, settings), { ok: true, fee: 1201 });
    assert.deepEqual(quoteGateToll({ capsule: false, massKg: null }, settings), { ok: false, reason: "MASS_UNKNOWN" });
    assert.equal(formatIsk(10000000), "10,000,000");
    assert.equal(formatIsk(1199.5), "1,199.50");
    assert.equal(tollKey(CHAR_ID, GATE_ID, NOW), `outlands-gate:${CHAR_ID}:${GATE_ID}:${NOW}`);
  });

  test("gate toll refuses the jump without enough isk", async () => {
    const run = install("jump", { balance: 1199.5 });
    const session = { characterID: CHAR_ID };
    await assert.rejects(run.service.Handle_CmdStargateJump([GATE_ID, 50001249], session), (err) => {
      assert.equal(err.message, "CustomInfo");
      assert.equal(err.values.info, "Stargate toll is 1,200 ISK. Your wallet has 1,199.50 ISK.");
      return true;
    });
    assert.equal(run.calls.length, 0);
    assert.equal(run.debits.length, 0);
    assert.equal(session._transitionState, undefined);
    assert.equal(run.toll.stats().refusedToll, 1);
  });

  test("gate toll charges a completed jump once", async () => {
    const run = install("jump");
    const result = await run.jumpAndArrive([GATE_ID, 50001249]);
    assert.equal(result, null);
    assert.equal(run.calls.length, 1);
    const key = `outlands-gate:${CHAR_ID}:${GATE_ID}:${NOW}`;
    assert.deepEqual(run.debits, [{ charID: CHAR_ID, amount: -1200,
      options: { description: "Stargate toll", idempotencyKey: key, entryTypeID: ENTRY_TYPE, referenceID: GATE_ID,
        ownerID1: CHAR_ID },
      metadata: { commandID: key, idempotencyKey: key, source: "outlands.gateToll" } }]);
    await settle();
    assert.equal(run.toll.stats().charged, 1);
  });

  test("gate toll answers the jump before the charge completes", async () => {
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    const run = install("jump", { adjust: () => pending });
    const result = await run.jumpAndArrive([GATE_ID]);
    assert.equal(result, null);
    assert.equal(run.debits.length, 1);
    assert.equal(run.toll.stats().charged, 0);
    release({ success: true });
    await settle();
    assert.equal(run.toll.stats().charged, 1);

    const failing = install("jump", { adjust: () => Promise.reject(new Error("WALLET_TIMEOUT")) });
    assert.equal(await failing.jumpAndArrive([GATE_ID]), null);
    await settle();
    assert.equal(failing.toll.stats().unpaid, 1);
    assert.deepEqual(failing.lines, [`gate toll: ${CHAR_ID} not charged - WALLET_TIMEOUT`]);
  });

  test("gate toll does not charge a refused or failed jump", async () => {
    const thrown = install("throw");
    await assert.rejects(thrown.service.Handle_CmdStargateJump([GATE_ID], { characterID: CHAR_ID }),
      /TOO_FAR_FROM_STARGATE/);
    assert.equal(thrown.debits.length, 0);

    const declined = install("decline");
    assert.equal(await declined.service.Handle_CmdStargateJump([GATE_ID], { characterID: CHAR_ID }), null);
    assert.equal(declined.debits.length, 0);

    const busy = install("decline");
    const lock = { kind: "stargate-jump", transitionID: "0" };
    await busy.service.Handle_CmdStargateJump([GATE_ID], { characterID: CHAR_ID, _transitionState: lock });
    assert.equal(busy.debits.length, 0);

    const broke = install("jump", { adjust: () => ({ success: false, errorMsg: "INSUFFICIENT_FUNDS" }) });
    assert.equal(await broke.jumpAndArrive([GATE_ID]), null);
    assert.equal(broke.debits.length, 1);
    await settle();
    assert.equal(broke.toll.stats().unpaid, 1);
    assert.deepEqual(broke.lines, [`gate toll: ${CHAR_ID} not charged - INSUFFICIENT_FUNDS`]);
  });

  test("gate toll lets capsules and unknown hulls through for free", async () => {
    const pod = install("jump", { balance: 0, typeID: CAPSULE });
    await pod.service.Handle_CmdStargateJump([GATE_ID], { characterID: CHAR_ID });
    assert.deepEqual([pod.calls.length, pod.debits.length, pod.toll.stats().free], [1, 0, 1]);

    const odd = install("jump", { balance: 0, typeID: 1 });
    await odd.service.Handle_CmdStargateJump([GATE_ID], { characterID: CHAR_ID });
    await odd.service.Handle_CmdStargateJump([GATE_ID], { characterID: CHAR_ID });
    assert.deepEqual([odd.calls.length, odd.debits.length], [2, 0]);
    assert.deepEqual(odd.lines, ["gate toll: no mass for ship type 1 - jump is free"]);

    const ghost = install("jump");
    await ghost.service.Handle_CmdStargateJump([GATE_ID], { characterID: CHAR_ID + 1 });
    await ghost.service.Handle_CmdStargateJump([GATE_ID], { characterID: CHAR_ID + 1 });
    assert.deepEqual([ghost.calls.length, ghost.debits.length, ghost.toll.stats().unreadable], [2, 0, 2]);
    assert.deepEqual(ghost.lines, [`gate toll: wallet of ${CHAR_ID + 1} unreadable - jump is free`]);
  });

  test("gate travel off leaves the vendor method alone", () => {
    const beyonce = fakeBeyonce("jump");
    const original = beyonce.BeyonceService.prototype.Handle_CmdStargateJump;
    const { game } = fakeGame();
    const requireGame = (rel) => {
      if (rel === MODULES.beyonce) return { ok: true, exports: beyonce.BeyonceService };
      const key = Object.keys(MODULES).find((name) => MODULES[name] === rel);
      return { ok: true, exports: game[key] };
    };
    const startWith = (settings, pillarState) => {
      const { lines, logger } = capture();
      const runtime = createRuntime({ settings: cfg({ industrySpeedOverride: "off", stationsEnabled: false,
        iceBuyOrdersEnabled: false, ...settings }), logger });
      runtime.start({ runProbe: () => ({ passed: true, pillars: {}, problems: [] }), moduleCount: 1, pillarState,
        requireGame });
      return { runtime, lines: lines.filter((entry) => entry.startsWith("gate ")) };
    };
    const disabled = startWith({ gateFuelEnabled: false, gateTollEnabled: false }, () => "ok");
    assert.deepEqual(disabled.lines, ["gate fuel: off - disabled", "gate toll: off - disabled"]);
    assert.equal(disabled.runtime.gateTravel.reason, "disabled");
    assert.equal(beyonce.BeyonceService.prototype.Handle_CmdStargateJump, original);
    const drift = startWith(TOLL_ONLY, (pillar) => (pillar === "gateTravel" ? "drift" : "ok"));
    assert.deepEqual(drift.lines, ["gate fuel: off - disabled", "gate toll: off - SEAM_UNAVAILABLE: probe"]);
    assert.equal(beyonce.BeyonceService.prototype.Handle_CmdStargateJump, original);
    const on = startWith(TOLL_ONLY, () => "ok");
    assert.deepEqual(on.lines, ["gate fuel: off - disabled", "gate toll: on (1 ISK per tonne, 100 - 10,000,000 ISK)"]);
    assert.notEqual(beyonce.BeyonceService.prototype.Handle_CmdStargateJump, original);
    assert.equal(on.runtime.gateTravel.restore(), true);
    assert.equal(beyonce.BeyonceService.prototype.Handle_CmdStargateJump, original);
    assert.deepEqual(loadGateTravelSeams(() => ({ ok: false, reason: "file_not_found" })),
      { ok: false, reason: "SEAM_UNAVAILABLE", detail: `${MODULES.beyonce}: file_not_found` });
  });
};
