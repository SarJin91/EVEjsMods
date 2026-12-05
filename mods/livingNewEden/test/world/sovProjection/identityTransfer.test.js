"use strict";

const assert = require("node:assert");

const { createSovProjectionFacade } = require("../../../lib/world/sovProjection");
const { createSovBudgetFromConfig, createProjectionPacer } = require("../../../lib/world/sovProjection/budget");

const SYSTEM = 30004000;
const SLOT = 500700;
const PLAIN = 500016;
const ALLY_A = 99000101;
const ALLY_B = 99000202;
const CORP_A = 98000101;
const CORP_B = 98000202;
const PHASE = 3;

function facadeWith({ identity, claim }) {
  const sovModules = {
    "services/sovereignty/sovSystemRules": { isSovereigntyClaimableSolarSystem: () => true },
    "services/sovereignty/sovState": { getSystemSovClaim: () => claim() },
    "services/sovereignty/sovGmState": {},
  };
  const requireGame = (rel) => (sovModules[rel] ? { ok: true, exports: sovModules[rel] } : { ok: false, reason: "x" });
  const adapter = { requireGame, getSovProjection: () => ({ requireGame,
    readSovState: async () => ({ ok: true, claim: null, playerHub: false }),
    projectSovCall: async () => ({ ok: true }) }) };
  const clock = { now: () => 1000000 };
  const config = { world: { sovProjection: { syncBatchSize: 500, syncSliceMs: 4, invaderFactionIds: "500021" } },
    limits: { maxSovWritesPerWindow: 8, sovWriteWindowMs: 300000 } };
  return createSovProjectionFacade({ adapter, budget: createSovBudgetFromConfig(config, clock.now),
    journal: null, persistence: { ok: true, store: null, journal: null },
    telemetry: { count() {}, observe() {}, gauge() {} }, config, clock, logger: { log() {}, warn() {}, error() {} },
    world: { getSystem: () => ({ ok: false, reason: "NOT_FOUND" }), listSystems: () => ({ systems: [] }) },
    virtualCorps: { getFactionIdentity: (factionId) => identity(factionId),
      isVirtualAlliance: (a) => a === ALLY_A || a === ALLY_B },
    pacer: createProjectionPacer({ minSpacingMs: 0, costFactor: 0, now: clock.now }), nowMs: clock.now,
    getGovernor: () => null });
}

module.exports = ({ test }) => {
  test("SIT1 makeDecision: slot identity A->B in the same phase gives TRANSFER to B; A->A and a faction without "
    + "identity stay ALREADY_SYNCED", async () => {
    let binding = { allianceId: ALLY_B, corp: CORP_B };
    const facade = facadeWith({
      identity: (factionId) => (factionId === SLOT
        ? { ok: true, allianceId: binding.allianceId, corporationIds: [binding.corp] }
        : { ok: false, reason: "NOT_VIRTUAL" }),
      claim: () => ({ allianceID: ALLY_A, corporationID: CORP_A }),
    });
    const logOf = (controller, alliance) => ({ ok: true, version: 1,
      log: { last_controller: controller, last_alliance: alliance, last_seq: PHASE } });
    const brief = (d) => [d.action, d.reason, d.allianceId, d.executorCorpId];

    const moved = await facade.makeDecision(SYSTEM, { controllerFactionId: SLOT, phaseSeq: PHASE },
      logOf(SLOT, ALLY_A));
    assert.deepStrictEqual(brief(moved), ["TRANSFER", "CONTROLLER_TRANSFER", ALLY_B, CORP_B]);

    binding = { allianceId: ALLY_A, corp: CORP_A };
    const same = await facade.makeDecision(SYSTEM, { controllerFactionId: SLOT, phaseSeq: PHASE },
      logOf(SLOT, ALLY_A));
    assert.deepStrictEqual(brief(same), ["NONE", "ALREADY_SYNCED", null, null]);

    const plain = await facade.makeDecision(SYSTEM, { controllerFactionId: PLAIN, phaseSeq: PHASE },
      logOf(PLAIN, null));
    assert.deepStrictEqual(brief(plain), ["NONE", "ALREADY_SYNCED", null, null]);
  });
};
