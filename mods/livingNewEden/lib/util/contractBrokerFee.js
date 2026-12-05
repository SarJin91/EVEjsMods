"use strict";

const CONTRACT_TYPE_ITEM_EXCHANGE = 1;
const CONTRACT_TYPE_COURIER = 3;
const BROKER_RELATIONS_TYPE_ID = 3446;
const BASE_RATE = 0.004;
const RATE_CUT_PER_LEVEL = 0.0002;
const COURIER_COST_MULTIPLIER = 0.1;
const MIN_FEE_ISK = 10000;
const MAX_FEE_ISK = 100000000;
const MAX_FEE_CUT_PER_LEVEL = 0.05;
const MINUTES_PER_DAY = 1440;
const SURCHARGE_PER_DAY = 0.05;
const MAX_SKILL_LEVEL = 5;

function money(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.round(Math.max(0, numeric) * 100) / 100;
}

function publicContractBrokerFee({ contractType, price, reward, minutesExpire, brokerLevel } = {}) {
  const level = Math.max(0, Math.min(MAX_SKILL_LEVEL, Math.trunc(Number(brokerLevel) || 0)));
  const base = Math.max(Number(price) || 0, Number(reward) || 0);
  const extraDays = Math.trunc((Number(minutesExpire) || 0) / MINUTES_PER_DAY) - 1;
  const costMultiplier = contractType === CONTRACT_TYPE_COURIER ? COURIER_COST_MULTIPLIER : 1;
  const fee = (BASE_RATE - level * RATE_CUT_PER_LEVEL) * costMultiplier;
  const amount = Math.trunc(Math.min(Math.max(base * fee, MIN_FEE_ISK), MAX_FEE_ISK * (1 - level * MAX_FEE_CUT_PER_LEVEL)));
  return money(amount * (1 + extraDays * SURCHARGE_PER_DAY));
}

function publicContractFeeIsk(spec) {
  return Math.ceil(publicContractBrokerFee(spec));
}

module.exports = {
  CONTRACT_TYPE_ITEM_EXCHANGE,
  CONTRACT_TYPE_COURIER,
  BROKER_RELATIONS_TYPE_ID,
  MIN_FEE_ISK,
  publicContractBrokerFee,
  publicContractFeeIsk,
};
