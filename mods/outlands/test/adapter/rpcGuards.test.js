"use strict";

const assert = require("node:assert/strict");
const { createRpcGuards } = require("../../lib/adapter/rpcGuards");

const BROKER = "services/inventory/invBrokerService";
const ERRORS = "common/machoErrors";

function createWorld() {
  const calls = [];
  class Broker {}
  const original = function move(value) {
    calls.push(["original", value]);
    return value * 2;
  };
  Broker.prototype.move = original;
  const exportsByPath = {
    [BROKER]: Broker,
    [ERRORS]: {
      throwWrappedUserError: (name, values) => {
        const err = new Error(name);
        err.values = values;
        throw err;
      },
    },
  };
  const logs = [];
  const guards = createRpcGuards({
    requireGame: (relPath) => (exportsByPath[relPath] ? { ok: true, exports: exportsByPath[relPath] }
      : { ok: false, reason: "file_not_found" }),
    logger: { log: (line) => logs.push(line) },
  });
  return { Broker, original, calls, logs, guards };
}

const target = { modulePath: BROKER, method: "move" };

module.exports = ({ test }) => {
  test("rpc guards share one wrap, run rules in order and the first refusal wins", () => {
    const world = createWorld();
    const seen = [];
    const first = world.guards.addRule(target, { name: "first", check: ({ args }) => {
      seen.push("first");
      return args[0] === 1 ? { refuse: true, message: "first says no" } : null;
    } });
    const wrapped = world.Broker.prototype.move;
    const second = world.guards.addRule(target, { name: "second", check: ({ args }) => {
      seen.push("second");
      return args[0] <= 2 ? { refuse: true, message: "second says no" } : null;
    } });
    assert.equal(first.ok && second.ok, true);
    assert.equal(world.Broker.prototype.move, wrapped);

    const broker = new world.Broker();
    assert.throws(() => broker.move(1), (err) => err.message === "CustomNotify" && err.values.notify === "first says no");
    assert.deepEqual(seen, ["first"]);
    assert.throws(() => broker.move(2), (err) => err.values.notify === "second says no");
    assert.equal(broker.move(5), 10);
    assert.deepEqual(world.calls, [["original", 5]]);
  });

  test("rpc guards skip a failing rule, release entered state and restore the original method", () => {
    const world = createWorld();
    const held = [];
    const broken = world.guards.addRule(target, { name: "broken", check: () => {
      throw new Error("rule exploded");
    } });
    const holder = world.guards.addRule(target, { name: "holder", check: () => ({ enter() {
      held.push("in");
      return () => held.push("out");
    } }) });
    const refuser = world.guards.addRule(target, { name: "refuser", check: ({ args }) => (args[0] === 3
      ? { refuse: true, message: "no" } : null) });

    const broker = new world.Broker();
    assert.equal(broker.move(4), 8);
    assert.deepEqual(held, ["in", "out"]);
    assert.ok(world.logs.includes("rpc guard broken failed - rule exploded"));
    assert.throws(() => broker.move(3), /CustomNotify/);
    assert.deepEqual(held, ["in", "out"]);

    broken.remove();
    holder.remove();
    assert.notEqual(world.Broker.prototype.move, world.original);
    refuser.remove();
    assert.equal(world.Broker.prototype.move, world.original);
  });
};
