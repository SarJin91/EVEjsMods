"use strict";

const assert = require("node:assert");

const { createSaleMachine } = require("../../../lib/economy/fuelDepots/saleMachine");

const AT = 1000000;
const BACKOFF = 15000;
const MAX = 5;

const OK = { ok: true, at: AT };
const PERMANENT = { ok: false, permanent: true, reason: "INSUFFICIENT_FUNDS", at: AT };
const TRANSIENT = { ok: false, permanent: false, reason: "WALLET_BUSY", at: AT };

const ROWS = [
  ["RESERVED", 0, OK, "RESERVED->CHARGED", { attempts: 0, nextStepAt: AT, failReason: null }, null],
  ["RESERVED", 2, PERMANENT, "RESERVED->CANCELLED", { attempts: 0, nextStepAt: AT, failReason: "INSUFFICIENT_FUNDS" },
    null],
  ["RESERVED", 0, TRANSIENT, "RESERVED->RESERVED", { attempts: 1, nextStepAt: AT + BACKOFF, failReason: "WALLET_BUSY" },
    null],
  ["RESERVED", 3, TRANSIENT, "RESERVED->RESERVED",
    { attempts: 4, nextStepAt: AT + BACKOFF * 8, failReason: "WALLET_BUSY" }, null],
  ["RESERVED", 4, TRANSIENT, "RESERVED->CANCELLED", { attempts: 0, nextStepAt: AT, failReason: "WALLET_BUSY" }, null],
  ["CHARGED", 1, OK, "CHARGED->DELIVERED", { attempts: 0, nextStepAt: AT, failReason: null }, null],
  ["CHARGED", 0, PERMANENT, "CHARGED->REFUNDING", { attempts: 0, nextStepAt: AT, failReason: "INSUFFICIENT_FUNDS" },
    null],
  ["CHARGED", 1, TRANSIENT, "CHARGED->CHARGED", { attempts: 2, nextStepAt: AT + BACKOFF * 2, failReason: "WALLET_BUSY" },
    null],
  ["CHARGED", 4, TRANSIENT, "CHARGED->REFUNDING", { attempts: 0, nextStepAt: AT, failReason: "WALLET_BUSY" }, null],
  ["DELIVERED", 7, OK, "DELIVERED->DONE", { attempts: 0, nextStepAt: AT, failReason: null }, null],
  ["DELIVERED", 0, PERMANENT, "DELIVERED->DELIVERED",
    { attempts: 1, nextStepAt: AT + BACKOFF, failReason: "INSUFFICIENT_FUNDS" }, null],
  ["DELIVERED", 4, TRANSIENT, "DELIVERED->DELIVERED",
    { attempts: 5, nextStepAt: AT + BACKOFF * 16, failReason: "WALLET_BUSY" }, "payoutStuck"],
  ["DELIVERED", 9, TRANSIENT, "DELIVERED->DELIVERED",
    { attempts: 10, nextStepAt: AT + BACKOFF * 16, failReason: "WALLET_BUSY" }, null],
  ["REFUNDING", 3, OK, "REFUNDING->CANCELLED", { attempts: 0, nextStepAt: AT, failReason: null }, null],
  ["REFUNDING", 4, PERMANENT, "REFUNDING->REFUNDING",
    { attempts: 5, nextStepAt: AT + BACKOFF * 16, failReason: "INSUFFICIENT_FUNDS" }, "refundStuck"],
];

module.exports = ({ test }) => {
  test("fuel-depot-sale-machine every transition of the purchase saga; final states have none", () => {
    const machine = createSaleMachine({ maxSaleAttempts: MAX, retryBackoffMs: BACKOFF });
    for (const [state, attempts, result, edge, patch, stuck] of ROWS) {
      const got = machine.next({ state, attempts }, result);
      const label = `${edge} attempts=${attempts} ${result.ok ? "ok" : result.permanent ? "permanent" : "transient"}`;
      assert.strictEqual(got.ok, true, `${label}: ${JSON.stringify(got)}`);
      assert.strictEqual(`${state}->${got.to}`, edge, label);
      assert.deepStrictEqual(got.patch, patch, label);
      assert.strictEqual(got.stuck || null, stuck, label);
    }
    for (const state of ["DONE", "CANCELLED"]) {
      assert.deepStrictEqual(machine.next({ state, attempts: 0 }, OK), { ok: false, reason: "SALE_FINAL", state });
    }
  });
};
