"use strict";

const assert = require("node:assert");
const crypto = require("node:crypto");

const { loadDriver } = require("../notices/storeHelper");
const { createNearLayer, displayNameOf } = require("../../lib/population/near");
const { createPilotStore } = require("../../lib/population/store");
const { FLAG_NEAR } = require("../../lib/population/schema");
const F = require("./fixture");
const { harness: H } = require("./registryWrite.test");

const N = 40;
const CLASH_PILOT = 5;
const CORP_NAMES = Object.freeze(["Free Seven", "Rens Traders", "Jita Haulers"]);
const FROZEN_SEED = 91;
const FROZEN_KEYS = Object.freeze(Array.from({ length: 50 }, (_, i) => (i < 25 ? i + 1 : 1048576 + i)));
const FROZEN_SHA256 = "ee87d31097c161c817100ffb4b772fbb0e14a47516bb046093c216565aab7b02";

module.exports = ({ test, skip }) => {
  test("PW4 displayNameOf without the registry keeps the names of 50 keys", () => {
    const names = FROZEN_KEYS.map((k) => displayNameOf(FROZEN_SEED, k));
    assert.deepStrictEqual(names.slice(0, 3), ["Sten Romstad", "Natan Nabrel", "Iori Ukkonen"]);
    assert.strictEqual(crypto.createHash("sha256").update(names.join("|")).digest("hex"), FROZEN_SHA256);
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("PW4 shared names with the registry", `no sqlite driver: ${driver.detail}`);
    return;
  }

  test("PW4 a population corporation avoids names taken in the registry; an existing pilot keeps its name",
    async () => {
      await F.withStore(driver, async (store) => {
        const clock = { t: H.T0, now() { return this.t; } };
        const h = H.startAff(store, clock);
        const vcOrg = h.aff.createOrg({ orgKey: "vc:i:7:corp:0", kind: "corporation", origin: "free",
          name: CORP_NAMES[0], durable: true });
        assert.strictEqual(vcOrg.ok, true, JSON.stringify(vcOrg));
        const taken = displayNameOf(H.SEED, CLASH_PILOT);
        const vcPilot = h.aff.createPilot({ identityKey: "vc:i:7:corp:0:char:0", origin: "character", name: taken,
          orgId: vcOrg.orgId, durable: true });
        assert.strictEqual(vcPilot.ok, true, JSON.stringify(vcPilot));
        const svc = await H.booted(store, { clock, size: N, corps: H.corpsOn(), registryWrite: true,
          getAffiliation: () => h.aff, generateName: ({ attempt }) => ({ name: CORP_NAMES[attempt], ticker: "FSV" }) });
        clock.t = H.T0 + H.MIN;
        svc.runPass(clock.t);
        const corpId = svc.corps().getStatus().maxIdSeen;
        assert.strictEqual(svc.corps().corp(corpId).name, CORP_NAMES[1]);
        const org = h.aff.chainOf({ orgKey: `pop:corp:${corpId}` });
        assert.deepStrictEqual([org.found, org.corp.name, org.corp.nameKey], [true, CORP_NAMES[1], "rens traders"]);
        const pilot = h.aff.chainOf({ identityKey: `pop:${CLASH_PILOT}` });
        assert.deepStrictEqual([pilot.pilot.name, pilot.pilot.nameKey], [taken, null]);
        const counters = svc.getStatus().counters;
        assert.ok(counters["registry.nameRetry"] >= 1, JSON.stringify(counters["registry.nameRetry"]));
        assert.ok(h.aff.getStatus().counters.nameReserveRefused >= 1);

        const writer = h.aff.populationWriter().writer;
        const near = createNearLayer({ S: F.settings({ near: { enabled: true } }), worldSeed: H.SEED,
          pilots: createPilotStore(N), bump() {}, getPresence: () => null, getGraph: () => null,
          getTable: () => null, registryNameOf: (key) => writer.pilotName(key) });
        assert.strictEqual(near.viewOf(CLASH_PILOT, FLAG_NEAR).name, taken);
        assert.strictEqual(near.viewOf(CLASH_PILOT + 1, FLAG_NEAR).name, displayNameOf(H.SEED, CLASH_PILOT + 1));
        svc.stop();
      });
    });
};
