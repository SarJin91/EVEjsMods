"use strict";

const WARP_SITES = Object.freeze(["NONE", "OPEN", "ROOM", "PRIVATE", "UNKNOWN"]);

function isObj(value) {
  return value !== null && typeof value === "object";
}

function lower(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isPrivateInstance(instance) {
  const ownership = isObj(instance.ownership) ? instance.ownership : {};
  const flags = isObj(instance.runtimeFlags) ? instance.runtimeFlags : {};
  const metadata = isObj(instance.metadata) ? instance.metadata : {};
  return lower(instance.instanceScope) === "private" || lower(ownership.visibilityScope) === "private"
    || lower(instance.siteKind) === "mission" || flags.missionRuntime === true || metadata.missionRuntime === true
    || metadata.privateOperation === true;
}

function classifyWarpSite(input) {
  const i = isObj(input) ? input : {};
  if (i.hasDestinationKeys !== true) return "NONE";
  const instanceId = Number.isSafeInteger(i.instanceId) && i.instanceId > 0 ? i.instanceId : null;
  if (instanceId === null) return "UNKNOWN";
  if (!isObj(i.instance)) return "UNKNOWN";
  if (i.hostCurrentInstanceId === instanceId || i.nearInstanceGate === true) return "ROOM";
  if (isPrivateInstance(i.instance)) return "PRIVATE";
  return "OPEN";
}

module.exports = { WARP_SITES, classifyWarpSite };
