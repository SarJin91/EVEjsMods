"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { createCustomsOfficesService } = require("../../lib/customsOffices/service");
const { normalizeCustomsConfig, normalizeSkyhookConfig } = require("../../lib/customsOffices/policy");
const { installCustomsSkyhookGuard, checkSkyhookGuardAnchors, decideSkyhookDeploy, SKYHOOK_ANCHORS, HOSTILE_OFFICE } =
  require("../../lib/adapter/customsSkyhookGuard");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SERVER_SRC = path.resolve(MOD_DIR, "..", "..", "server", "src");

const OFFSET = 1_200_000_000_000;
const GROUP = 1025;
const SYS_A = 30000001;
const SYS_B = 30000002;
const P_LNE = 40000001;
const P_DEAD = 40000002;
const P_POCO = 40000003;
const P_EMPTY_B = 40000004;
const GURISTAS = Object.freeze({ factionId: 500010, corporationId: 1000127, kind: "pirate" });

function fakeVendor() {
  const rows = new Map();
  const deploys = [];
  const reads = [];
  rows.set(OFFSET + P_DEAD, { itemID: OFFSET + P_DEAD, planetID: P_DEAD, groupID: GROUP, destroyedAtMs: 5 });
  rows.set(9000000001, { itemID: 9000000001, planetID: P_POCO, groupID: GROUP, ownerID: 98000001 });
  const orbitals = {
    findNearestPlanetID: (systemId, position) => (position && position.planetId) || 0,
    buildDefaultCustomsOfficeItemID: (planetId) => OFFSET + planetId,
    getOrbitalByID: (id, opts) => {
      reads.push(opts);
      return rows.get(Number(id)) || null;
    },
    listOrbitalsForPlanet: (planetId) => [...rows.values()].filter((r) => r.planetID === planetId),
    isOrbitalRecordDestroyed: (r) => Number(r && r.destroyedAtMs) > 0,
  };
  const replacement = {
    deploy(...args) {
      deploys.push(args);
      return { success: true, vendor: true, args: args.length };
    },
  };
  return { rows, deploys, reads, orbitals, replacement };
}

function fakeTelemetry() {
  const counts = new Map();
  return { counts, count: (name, v) => counts.set(name, (counts.get(name) || 0) + v), observe() {}, gauge() {} };
}

function makeService(opts) {
  const o = opts || {};
  const vendor = o.vendor || fakeVendor();
  const telemetry = fakeTelemetry();
  const log = [];
  const factions = new Map([[GURISTAS.factionId, { kind: GURISTAS.kind, ownerCorporationId: GURISTAS.corporationId }]]);
  const svc = createCustomsOfficesService({ cfg: normalizeCustomsConfig({ enabled: true }),
    skyhookCfg: { blockOnLneOffice: o.block !== false },
    store: { transaction: (_n, fn) => ({ ok: true,
      value: fn({ inTransaction: true, prepare: () => ({ all: () => [] }) }) }) },
    worldRepository: { listSystems: () => ({ ok: true, systems: [{ systemId: SYS_A,
      controllerFactionId: GURISTAS.factionId }], nextAfterSystemId: null }) },
    graph: { getSystem: (id) => (id === SYS_A || id === SYS_B ? { secClass: "nullsec", factionId: 0 } : null) },
    factionById: (id) => factions.get(id) || null,
    now: () => 1000, setTimer: () => ({}), telemetry, logger: { log: (line) => log.push(line) },
    installOverlay: () => ({ ok: true, uninstall() {} }),
    installSkyhookGuard: o.installSkyhookGuard || ((guard) => installCustomsSkyhookGuard(vendor.replacement,
      vendor.orbitals, guard, { telemetry, logger: { log: (line) => log.push(line) } })) });
  svc.start();
  assert.strictEqual(svc.rebuild().ok, true);
  return { svc, vendor, telemetry, log };
}

const deployAt = (vendor, systemID, planetId) => {
  const session = { id: 1 };
  const item = { itemID: 7 };
  const context = { systemID, characterID: 9, corporationID: 98000002 };
  const spawn = { position: { planetId } };
  return { r: vendor.replacement.deploy(session, item, context, spawn), args: [session, item, context, spawn] };
};

module.exports = ({ test, skip }) => {
  test("CSG1 skyhook on a planet with the synthetic office of an LNE owner is refused before the vendor runs", () => {
    const { svc, vendor, telemetry } = makeService();
    assert.strictEqual(svc.getStatus().skyhook.installed, true);
    const { r } = deployAt(vendor, SYS_A, P_LNE);
    assert.deepStrictEqual(r, { success: false, errorMsg: HOSTILE_OFFICE });
    assert.strictEqual(vendor.deploys.length, 0);
    assert.deepStrictEqual(vendor.reads, [{ refresh: false }]);
    vendor.rows.set(OFFSET + P_LNE, { itemID: OFFSET + P_LNE, planetID: P_LNE, groupID: GROUP });
    assert.strictEqual(deployAt(vendor, SYS_A, P_LNE).r.errorMsg, HOSTILE_OFFICE);
    assert.strictEqual(telemetry.counts.get("customsOffices.skyhook.blocked"), 2);
    svc.stop();
  });

  test("CSG2 tombstone, player office, no LNE owner, no planet and flag off go to the vendor with the same arguments",
    () => {
      const rows = [
        [{ planetId: P_DEAD, defaultRow: { destroyedAtMs: 5 }, planetRows: [], owner: {} }, "OFFICE_DESTROYED"],
        [{ planetId: P_POCO, defaultRow: null, planetRows: [{ itemID: 1 }], owner: {} }, "OTHER_ORBITAL"],
        [{ planetId: P_LNE, defaultRow: null, planetRows: [], owner: null }, "NO_OWNER"],
        [{ planetId: 0, owner: {} }, "NO_PLANET"],
        [{ planetId: P_LNE, defaultRow: null, planetRows: [], owner: {} }, "LNE_OFFICE"],
      ];
      for (const [input, reason] of rows) {
        assert.deepStrictEqual(decideSkyhookDeploy(input), { block: reason === "LNE_OFFICE", reason }, reason);
      }
      const { svc, vendor, telemetry } = makeService();
      for (const [systemId, planetId] of [[SYS_A, P_DEAD], [SYS_A, P_POCO], [SYS_B, P_EMPTY_B], [SYS_A, 0]]) {
        const { r, args } = deployAt(vendor, systemId, planetId);
        assert.deepStrictEqual(r, { success: true, vendor: true, args: 4 }, String(planetId));
        assert.deepStrictEqual(vendor.deploys[vendor.deploys.length - 1], args);
        assert.ok(vendor.deploys[vendor.deploys.length - 1].every((a, i) => a === args[i]));
      }
      assert.strictEqual(telemetry.counts.get("customsOffices.skyhook.passed"), 4);
      svc.stop();
      assert.strictEqual(deployAt(vendor, SYS_A, P_LNE).r.vendor, true);

      const off = makeService({ block: false });
      assert.deepStrictEqual([off.svc.getStatus().skyhook.installed, normalizeSkyhookConfig({}).blockOnLneOffice],
        [false, false]);
      assert.strictEqual(deployAt(off.vendor, SYS_A, P_LNE).r.vendor, true);
      off.svc.stop();
    });

  test("CSG3 a throw while reading the planet goes to the vendor and counts an error", () => {
    const vendor = fakeVendor();
    vendor.orbitals.listOrbitalsForPlanet = () => {
      throw new Error("boom");
    };
    const { svc, telemetry, log } = makeService({ vendor });
    const { r, args } = deployAt(vendor, SYS_A, P_LNE);
    assert.strictEqual(r.vendor, true);
    assert.deepStrictEqual(vendor.deploys, [args]);
    deployAt(vendor, SYS_A, P_LNE);
    assert.strictEqual(telemetry.counts.get("customsOffices.skyhook.error"), 2);
    assert.strictEqual(log.filter((line) => line.includes("skyhook guard failed")).length, 1);
    svc.stop();
  });

  test("CSG4 vendor anchors: each present once; a drifted anchor gives DRIFT and the rest of the module runs", () => {
    const texts = new Map();
    for (const a of SKYHOOK_ANCHORS) texts.set(a.file, `${texts.get(a.file) || ""}\r\n${a.text}\r\n`);
    assert.deepStrictEqual(checkSkyhookGuardAnchors((file) => texts.get(file)), { ok: true });
    const drifted = new Map(texts);
    const victim = SKYHOOK_ANCHORS[2];
    drifted.set(victim.file, drifted.get(victim.file).replace(victim.text, victim.text.replace("(", " (")));
    const drift = checkSkyhookGuardAnchors((file) => drifted.get(file));
    assert.deepStrictEqual([drift.ok, drift.reason], [false, "DRIFT"]);
    assert.ok(drift.detail.includes(victim.file));
    const twice = new Map(texts);
    twice.set(victim.file, `${twice.get(victim.file)}${victim.text}\n`);
    assert.strictEqual(checkSkyhookGuardAnchors((file) => twice.get(file)).reason, "DRIFT");

    const { svc, vendor } = makeService({ installSkyhookGuard: () => drift });
    const st = svc.getStatus();
    assert.deepStrictEqual([st.overlayInstalled, st.skyhook.installed, st.skyhook.reason, st.active],
      [true, false, "DRIFT", true]);
    assert.ok(svc.lookupSystem(SYS_A));
    assert.strictEqual(deployAt(vendor, SYS_A, P_LNE).r.vendor, true);
    svc.stop();

    const v2 = fakeVendor();
    const original = v2.replacement.deploy;
    const guard = { isActive: () => true, ownerOf: () => ({}) };
    const first = installCustomsSkyhookGuard(v2.replacement, v2.orbitals, guard, {});
    assert.deepStrictEqual(installCustomsSkyhookGuard(v2.replacement, v2.orbitals, guard, {}),
      { ok: false, reason: "ALREADY_INSTALLED" });
    assert.strictEqual(installCustomsSkyhookGuard({}, v2.orbitals, guard, {}).reason, "SEAM_UNAVAILABLE");
    first.uninstall();
    assert.strictEqual(v2.replacement.deploy, original);

    if (!fs.existsSync(SERVER_SRC)) return skip("CSG4 skyhook guard vendor facts", "server/src not found");
    const real = checkSkyhookGuardAnchors((file) => fs.readFileSync(path.join(SERVER_SRC, file), "utf8"));
    assert.deepStrictEqual(real, { ok: true });
    return undefined;
  });
};
