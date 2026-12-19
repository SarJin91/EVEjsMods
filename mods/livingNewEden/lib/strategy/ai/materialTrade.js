"use strict";

const INTENT = "MATERIAL_TRADE";
const SILENT_REASONS = Object.freeze(["NO_SHORTAGE", "BUYER_LIMIT", "TRADE_OFF"]);

function planMaterialTrade(snapshot, params) {
  const P = params.materialTrade;
  const mt = snapshot.materialTrade;
  if (!P || !mt) return { intents: [], notes: [] };
  if (mt.mode !== "ready") return { intents: [], notes: ["MATERIAL_TRADE_OFF"] };
  const intents = [];
  const notes = [];
  for (const s of (mt.settle || []).slice(0, 1)) {
    intents.push({ type: INTENT, action: "SETTLE", tradeId: s.tradeId });
    notes.push("MATERIAL_TRADE_SETTLE");
  }
  for (const c of (mt.cancel || []).slice(0, 1)) {
    intents.push({ type: INTENT, action: "CANCEL", tradeId: c.tradeId, reason: c.reason });
    notes.push("MATERIAL_TRADE_CANCEL");
  }
  const a = mt.agree;
  if (a && P.maxAgreementsPerReview > 0) {
    intents.push({ type: INTENT, action: "AGREE", bucket: mt.bucket, buyerFactionId: a.buyerFactionId,
      sellerFactionId: a.sellerFactionId, itemKind: a.itemKind, itemKey: a.itemKey, quantity: a.quantity,
      unitPriceMilli: a.unitPriceMilli, premiumPermille: a.premiumPermille, priceIsk: a.priceIsk,
      sourceStationId: a.sourceStationId, destStationId: a.destStationId });
    notes.push("MATERIAL_TRADE_AGREE");
  } else if (mt.reason === "MATERIALS_OFF") {
    notes.push("MATERIAL_TRADE_OFF");
  } else if (typeof mt.reason === "string" && !SILENT_REASONS.includes(mt.reason)) {
    notes.push("MATERIAL_TRADE_NO_LOT");
  }
  return { intents, notes };
}

module.exports = { planMaterialTrade };
