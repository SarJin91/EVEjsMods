"use strict";

function serialize({ HEADER, HULLS, META, FITS }) {
  const out = [];
  out.push("\"use strict\";");
  out.push("");
  out.push("function deepFreeze(value) {");
  out.push("  if (value && typeof value === \"object\" && !Object.isFrozen(value)) {");
  out.push("    for (const key of Object.keys(value)) deepFreeze(value[key]);");
  out.push("    Object.freeze(value);");
  out.push("  }");
  out.push("  return value;");
  out.push("}");
  out.push("");
  out.push(`const HEADER = ${JSON.stringify(HEADER, null, 2)};`);
  out.push("");
  out.push("const HULLS = {");
  for (const [key, row] of Object.entries(HULLS)) out.push(`${JSON.stringify(key)}:${JSON.stringify(row)},`);
  out.push("};");
  out.push("");
  out.push("const META = {");
  for (const [key, value] of Object.entries(META)) out.push(`${JSON.stringify(key)}:${JSON.stringify(value)},`);
  out.push("};");
  out.push("");
  out.push("const FITS = [");
  for (const row of FITS) out.push(`${JSON.stringify(row)},`);
  out.push("];");
  out.push("");
  out.push("module.exports = deepFreeze({ HEADER, HULLS, META, FITS });");
  out.push("");
  return out.join("\n");
}

module.exports = { serialize };
