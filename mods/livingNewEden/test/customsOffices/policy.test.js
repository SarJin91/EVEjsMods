"use strict";

const assert = require("node:assert");

const { resolveSystemOwner, standingBand, taxFor, normalizeCustomsConfig, OWNER_REASON } =
  require("../../lib/customsOffices/policy");

const FACTIONS = new Map([
  [500010, { factionId: 500010, kind: "pirate", ownerCorporationId: 1000127 }],
  [500001, { factionId: 500001, kind: "empire", ownerCorporationId: 1000035, corporationRoles: { mining: 1000001 } }],
  [500004, { factionId: 500004, kind: "empire", ownerCorporationId: 1000120, corporationRoles: { customs: 1000111 } }],
  [500006, { factionId: 500006, kind: "police", ownerCorporationId: 1000137 }],
  [500021, { factionId: 500021, kind: "invader", ownerCorporationId: null }],
  [500016, { factionId: 500016, kind: "neutral", ownerCorporationId: null }],
]);
const factionById = (id) => FACTIONS.get(id) || null;

module.exports = ({ test }) => {
  const cfg = normalizeCustomsConfig({});

  test("CO1 owner rules: nullsec row, lowsec own space, highsec and wormhole stay with the vendor, exclusions", () => {
    const nul = { secClass: "nullsec", factionId: 0 };
    const cases = [
      ["nullsec pirate", nul, { controllerFactionId: 500010 }, OWNER_REASON.OWNED, 1000127, "pirate", "WORLD_ROW"],
      ["nullsec empire", nul, { controllerFactionId: 500001 }, OWNER_REASON.OWNED, 1000035, "empire", "WORLD_ROW"],
      ["nullsec free", nul, { controllerFactionId: null }, OWNER_REASON.NO_CONTROLLER],
      ["nullsec no row", nul, null, OWNER_REASON.NO_CONTROLLER],
      ["lowsec own space", { secClass: "lowsec", factionId: 500004 }, null, OWNER_REASON.OWNED, 1000111, "empire",
        "OWN_SPACE"],
      ["highsec", { secClass: "highsec", factionId: 500001 }, { controllerFactionId: 500010 }, OWNER_REASON.HIGHSEC],
      ["wormhole", { secClass: "wormhole", factionId: 0 }, { controllerFactionId: 500010 }, OWNER_REASON.WORMHOLE],
      ["excluded faction", nul, { controllerFactionId: 500006 }, OWNER_REASON.EXCLUDED_FACTION],
      ["excluded kind", nul, { controllerFactionId: 500021 }, OWNER_REASON.EXCLUDED_KIND],
      ["no corporation", nul, { controllerFactionId: 500016 }, OWNER_REASON.NO_CORPORATION],
      ["unknown system", null, null, OWNER_REASON.UNKNOWN_SYSTEM],
    ];
    for (const [label, vertex, row, reason, corp, kind, source] of cases) {
      const r = resolveSystemOwner({ systemId: 30000001, vertex, row, factionById, cfg });
      assert.strictEqual(r.ok, true, label);
      assert.strictEqual(r.reason, reason, label);
      if (reason === OWNER_REASON.OWNED) {
        assert.strictEqual(r.owner.corporationId, corp, label);
        assert.strictEqual(r.owner.ownerKind, kind, label);
        assert.strictEqual(r.owner.source, source, label);
        assert.strictEqual(r.owner.allianceId, 0, label);
      } else {
        assert.strictEqual(r.owner, null, label);
      }
    }
    const off = normalizeCustomsConfig({ lowsecOwnSpace: false });
    assert.strictEqual(resolveSystemOwner({ systemId: 1, vertex: { secClass: "lowsec", factionId: 500004 }, row: null,
      factionById, cfg: off }).reason, OWNER_REASON.NO_CONTROLLER);
  });

  test("CO2 standing bands match the vendor thresholds; rate is base plus band, clamped and rounded", () => {
    const bands = [[10, "high"], [5.01, "high"], [5, "good"], [0.1, "good"], [0, "neutral"], [-0.1, "bad"],
      [-5, "bad"], [-5.01, "horrible"], [-10, "horrible"], [NaN, "neutral"]];
    for (const [s, b] of bands) assert.strictEqual(standingBand(s), b, `standing ${s}`);
    assert.strictEqual(taxFor({ ownerKind: "pirate", standing: -10, cfg }).rate, 0.25);
    assert.strictEqual(taxFor({ ownerKind: "empire", standing: 7, cfg }).rate, 0.05);
    assert.strictEqual(taxFor({ ownerKind: "neutral", standing: 2, cfg }).rate, 0.1);
    assert.strictEqual(taxFor({ ownerKind: "empire", standing: 0, cfg }).rate, 0.1);
    const narrow = normalizeCustomsConfig({ tax: { minRate: 0.08, maxRate: 0.2 } });
    assert.strictEqual(taxFor({ ownerKind: "empire", standing: 7, cfg: narrow }).rate, 0.08);
    assert.strictEqual(taxFor({ ownerKind: "pirate", standing: -10, cfg: narrow }).rate, 0.2);
    const inverted = normalizeCustomsConfig({ tax: { minRate: 0.4, maxRate: 0.1 } });
    assert.deepStrictEqual([inverted.tax.minRate, inverted.tax.maxRate], [0, 0.5]);
  });

  test("CO3 access is denied only when denial is enabled and the standing is below the threshold", () => {
    assert.deepStrictEqual(taxFor({ ownerKind: "pirate", standing: -9, cfg }),
      { ok: true, allowed: true, rate: 0.25, band: "horrible" });
    const deny = normalizeCustomsConfig({ access: { denyEnabled: true } });
    assert.deepStrictEqual(taxFor({ ownerKind: "pirate", standing: -9, cfg: deny }),
      { ok: true, allowed: false, rate: null, band: "horrible" });
    assert.strictEqual(taxFor({ ownerKind: "pirate", standing: -5, cfg: deny }).allowed, true);
    const strict = normalizeCustomsConfig({ access: { denyEnabled: "true", denyBelowStanding: "0" } });
    assert.strictEqual(taxFor({ ownerKind: "empire", standing: -0.5, cfg: strict }).allowed, false);
    assert.strictEqual(taxFor({ ownerKind: "empire", standing: 0, cfg: strict }).allowed, true);
  });
};
