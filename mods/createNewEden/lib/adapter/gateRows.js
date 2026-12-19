"use strict";

const gateName = (systemName) => `Stargate (${systemName})`;

function relinkGates(rows, links, nameOf) {
  const partner = new Map();
  for (const [left, right] of links) {
    if (left === right || partner.has(left) || partner.has(right)) throw new Error(`gate linked twice: ${left}, ${right}`);
    partner.set(left, right);
    partner.set(right, left);
  }
  const gates = new Map();
  for (const row of rows) if (partner.has(row.itemID)) gates.set(row.itemID, row);
  for (const gateID of partner.keys()) if (!gates.has(gateID)) throw new Error(`unknown gate: ${gateID}`);
  return rows.map((row) => {
    if (!partner.has(row.itemID)) return row;
    const target = gates.get(partner.get(row.itemID));
    return {
      ...row,
      itemName: gateName(nameOf(target.solarSystemID)),
      destinationID: target.itemID,
      destinationSolarSystemID: target.solarSystemID,
      destinationName: gateName(nameOf(row.solarSystemID)),
    };
  });
}

module.exports = { gateName, relinkGates };
