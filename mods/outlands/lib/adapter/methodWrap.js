"use strict";

const WRAPPED = Symbol.for("outlands.wrapped");
const ORIGINAL = Symbol.for("outlands.original");
const MAX_CHAIN = 16;

function isObjectLike(value) {
  return value !== null && (typeof value === "object" || typeof value === "function");
}

function wrapClassMethod(Class, name, makeWrapper, marker = WRAPPED) {
  if (typeof Class !== "function" || !isObjectLike(Class.prototype)) return { ok: false, reason: "class_missing" };
  const proto = Class.prototype;
  const original = proto[name];
  if (typeof original !== "function") return { ok: false, reason: "method_missing" };
  if (original[marker] === true) return { ok: false, reason: "already_wrapped" };
  let wrapper;
  try {
    wrapper = makeWrapper(original);
  } catch (err) {
    return { ok: false, reason: `wrapper_failed: ${(err && err.message) || err}` };
  }
  if (typeof wrapper !== "function") return { ok: false, reason: "wrapper_failed" };
  let active = true;
  const installed = function outlandsMethodWrap() {
    return (active ? wrapper : original).apply(this, arguments);
  };
  Object.defineProperty(installed, "name", { value: wrapper.name, configurable: true });
  installed[marker] = true;
  installed[ORIGINAL] = original;
  const ownDescriptor = Object.getOwnPropertyDescriptor(proto, name);
  try {
    Object.defineProperty(proto, name, { value: installed, writable: true, configurable: true,
      enumerable: ownDescriptor ? ownDescriptor.enumerable === true : false });
  } catch (_err) {
    return { ok: false, reason: "assign_failed" };
  }
  if (proto[name] !== installed) return { ok: false, reason: "assign_failed" };

  function restore() {
    if (!active) return false;
    active = false;
    delete installed[marker];
    if (proto[name] !== installed) return true;
    if (ownDescriptor) Object.defineProperty(proto, name, ownDescriptor);
    else delete proto[name];
    return true;
  }

  return { ok: true, reason: null, original, restore };
}

function wrapExportFunction(exportsObject, name, makeWrapper, marker = WRAPPED) {
  if (!isObjectLike(exportsObject)) return { ok: false, reason: "module_missing" };
  const original = exportsObject[name];
  if (typeof original !== "function") return { ok: false, reason: "export_missing" };
  if (original[marker] === true) return { ok: false, reason: "already_wrapped" };
  let wrapper;
  try {
    wrapper = makeWrapper(original);
  } catch (err) {
    return { ok: false, reason: `wrapper_failed: ${(err && err.message) || err}` };
  }
  if (typeof wrapper !== "function") return { ok: false, reason: "wrapper_failed" };
  let active = true;
  const installed = function outlandsExportWrap() {
    return (active ? wrapper : original).apply(this, arguments);
  };
  Object.defineProperty(installed, "name", { value: wrapper.name, configurable: true });
  installed[marker] = true;
  installed[ORIGINAL] = original;
  try {
    exportsObject[name] = installed;
  } catch (_err) {
    return { ok: false, reason: "assign_failed" };
  }
  if (exportsObject[name] !== installed) return { ok: false, reason: "assign_failed" };

  function restore() {
    if (!active) return false;
    active = false;
    delete installed[marker];
    if (exportsObject[name] === installed) exportsObject[name] = original;
    return true;
  }

  return { ok: true, reason: null, original, restore };
}

function unwrappedSource(fn) {
  let current = fn;
  for (let step = 0; step < MAX_CHAIN && typeof current === "function" && typeof current[ORIGINAL] === "function";
    step += 1) {
    current = current[ORIGINAL];
  }
  return typeof current === "function" ? Function.prototype.toString.call(current) : "";
}

module.exports = { WRAPPED, wrapClassMethod, unwrappedSource, wrapExportFunction };
