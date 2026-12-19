"use strict";

const PROFILE_NAME = "Outlands public docking";
const PROFILE_DESCRIPTION = "Every pilot may dock.";
const GROUP_NAME_PREFIX = "Outlands public docking";
const GROUP_DESCRIPTION = "Everyone. Used by the Outlands public docking profile.";
const PUBLIC_MEMBER_ID = 0;
const DOCK_SETTING_VALUE = 0;

const REQUIRED = Object.freeze(["listProfilesForCorporation", "createProfileForCorporation",
  "saveProfileSettingsForCorporation", "getMyGroups", "createGroup", "addMembers"]);

function groupNameOf(corporationID) {
  return `${GROUP_NAME_PREFIX} ${corporationID}`;
}

function messageOf(err) {
  return String((err && err.message) || err || "unknown").slice(0, 200);
}

function seamsMissing(vendor) {
  return !vendor || REQUIRED.some((name) => typeof vendor[name] !== "function")
    || !Number.isInteger(vendor.MEMBERSHIP_TYPE_MEMBER) || !(Number(vendor.HOUSING_CAN_DOCK) > 0);
}

function findPublicGroup(vendor, corporationID, characterID) {
  const name = groupNameOf(corporationID);
  const groups = vendor.getMyGroups(characterID);
  return (Array.isArray(groups) ? groups : []).find((group) => group && group.name === name
    && Number(group.creatorID) === Number(characterID)) || null;
}

function ensurePublicGroup(vendor, corporationID, characterID) {
  const group = findPublicGroup(vendor, corporationID, characterID)
    || vendor.createGroup(characterID, groupNameOf(corporationID), GROUP_DESCRIPTION);
  if (!group || !(Number(group.groupID) > 0)) return null;
  const failed = vendor.addMembers(group.groupID, { [PUBLIC_MEMBER_ID]: vendor.MEMBERSHIP_TYPE_MEMBER });
  return Array.isArray(failed) && failed.length === 0 ? group : null;
}

function hasSettings(profile) {
  const settings = profile && profile.settingsBySettingID;
  return Boolean(settings && typeof settings === "object"
    && Object.values(settings).some((rows) => Array.isArray(rows) && rows.length > 0));
}

function namedProfile(vendor, corporationID) {
  const profiles = vendor.listProfilesForCorporation(corporationID);
  return (Array.isArray(profiles) ? profiles : []).find((profile) => profile && profile.name === PROFILE_NAME) || null;
}

function findPublicProfile(vendor, corporationID) {
  if (seamsMissing(vendor)) return 0;
  const existing = namedProfile(vendor, corporationID);
  return existing && hasSettings(existing) ? Number(existing.profileID) : 0;
}

function ensurePublicProfile(vendor, corporationID, characterID) {
  if (seamsMissing(vendor)) return { ok: false, reason: "SEAM_UNAVAILABLE" };
  try {
    const existing = namedProfile(vendor, corporationID);
    if (existing && hasSettings(existing)) return { ok: true, profileID: Number(existing.profileID), created: false };
    const group = ensurePublicGroup(vendor, corporationID, characterID);
    if (!group) return { ok: false, reason: "CREATE_FAILED", detail: "access group" };
    const profile = existing || vendor.createProfileForCorporation(corporationID, PROFILE_NAME, PROFILE_DESCRIPTION);
    if (!profile || !(Number(profile.profileID) > 0)) return { ok: false, reason: "CREATE_FAILED", detail: "profile" };
    const saved = vendor.saveProfileSettingsForCorporation(corporationID, profile.profileID,
      [[Number(vendor.HOUSING_CAN_DOCK), DOCK_SETTING_VALUE, Number(group.groupID)]]);
    if (!saved) return { ok: false, reason: "CREATE_FAILED", detail: "profile settings" };
    return { ok: true, profileID: Number(profile.profileID), created: !existing };
  } catch (err) {
    return { ok: false, reason: "CREATE_FAILED", detail: messageOf(err) };
  }
}

module.exports = { PROFILE_NAME, GROUP_NAME_PREFIX, PUBLIC_MEMBER_ID, groupNameOf, findPublicProfile,
  ensurePublicProfile };
