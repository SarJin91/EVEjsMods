"use strict";

const ROLES = Object.freeze(["mining", "logistics"]);

const isPositiveInt = (v) => Number.isSafeInteger(v) && v > 0;

/**
 * @param {{ enabled: boolean, trackCap: number,
 *   corporationFor: (factionId: number, role: string|null) => number|null,
 *   industryRoleOf: (profileId: string) => ("mining"|"logistics"|null),
 *   bump?: (name: string) => void }} deps
 * @returns {{ withIndustryIdentity: (spec: object, factionId: number) => object }}
 */
function createIndustryIdentity(deps) {
  const d = deps && typeof deps === "object" ? deps : {};
  const trackCap = d.trackCap;
  const corporationFor = typeof d.corporationFor === "function" ? d.corporationFor : null;
  const industryRoleOf = typeof d.industryRoleOf === "function" ? d.industryRoleOf : null;
  const bump = typeof d.bump === "function" ? d.bump : () => {};
  const active = d.enabled === true && industryRoleOf !== null && isPositiveInt(trackCap);

  const corporationOf = (factionId, role) => {
    if (corporationFor === null) return null;
    const byRole = corporationFor(factionId, role);
    if (isPositiveInt(byRole)) return byRole;
    const fallback = corporationFor(factionId, null);
    return isPositiveInt(fallback) ? fallback : null;
  };

  const withIndustryIdentity = (spec, factionId) => {
    if (!active || !spec || typeof spec !== "object") return spec;
    try {
      const role = industryRoleOf(spec.profileId);
      if (!ROLES.includes(role)) return spec;
      const corporationId = isPositiveInt(spec.ownerId) ? spec.ownerId : corporationOf(factionId, role);
      if (corporationId === null) {
        bump("industryCorporationMissing");
        return spec;
      }
      return { ...spec, industryIdentity: { corporationId, trackCap } };
    } catch (_err) {
      return spec;
    }
  };

  return { withIndustryIdentity };
}

const NO_INDUSTRY_IDENTITY = Object.freeze(createIndustryIdentity(null));

module.exports = { createIndustryIdentity, NO_INDUSTRY_IDENTITY };
