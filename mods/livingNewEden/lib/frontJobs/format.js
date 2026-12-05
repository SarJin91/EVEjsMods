"use strict";

const { boardWindowOf } = require("./rules");
const { textsOfLang } = require("../i18n/index");

const ELLIPSIS = "...";
const MICRO = 1e6;
const DATE_CHARS = 10;
const STANDING_DECIMALS = 3;
const JOBS_COMMAND = "!jobs";
const MS_PER_SECOND = 1000;
const EN = textsOfLang(null, "en");

function groupDigits(n) {
  const s = String(Math.max(0, Math.trunc(Number(n) || 0)));
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function rewardText(job) {
  const parts = [`${groupDigits(job.iskAmount)} ISK`];
  if (Number(job.lpAmount) > 0) parts.push(`${groupDigits(job.lpAmount)} LP`);
  return parts.join(" + ");
}

function dateOfDay(day, resetHourUtc) {
  const { startMs } = boardWindowOf(day, resetHourUtc);
  return Number.isSafeInteger(startMs) ? new Date(startMs).toISOString().slice(0, DATE_CHARS) : `day ${day}`;
}

function stateOf(job) {
  return job.myState === "DONE" ? "DONE" : String(job.state);
}

function cutJoined(lines, maxChars, lineBreak) {
  const out = [];
  let used = 0;
  for (const line of lines) {
    const sep = out.length > 0 ? lineBreak.length : 0;
    if (used + sep + line.length <= maxChars) {
      out.push(line);
      used += sep + line.length;
      continue;
    }
    const room = maxChars - used - sep - ELLIPSIS.length;
    if (room > 0) out.push(`${line.slice(0, room)}${ELLIPSIS}`);
    else if (out.length > 0) {
      const last = out[out.length - 1];
      out[out.length - 1] = `${last.slice(0, Math.max(0, last.length - ELLIPSIS.length))}${ELLIPSIS}`;
    }
    break;
  }
  return out.join(lineBreak);
}

const txOf = (opts) => (opts && opts.tx && typeof opts.tx.t === "function" ? opts.tx : EN);

function formatBoardReply(board, opts) {
  const tx = txOf(opts);
  const lineBreak = String(opts.lineBreak);
  const jobs = board && Array.isArray(board.jobs) ? board.jobs : [];
  if (jobs.length === 0) return cutJoined([tx.t("chat.jobs.none")], opts.maxChars, lineBreak);
  const lines = [tx.t("chat.jobs.head", { date: dateOfDay(board.day, opts.resetHourUtc) })];
  for (const j of jobs) {
    const progress = Math.min(Number(j.myProgress) || 0, j.targetCount);
    lines.push(`#${j.slot} ${j.description} - ${rewardText(j)} - ${progress}/${j.targetCount} - ${stateOf(j)}`);
  }
  return cutJoined(lines, opts.maxChars, lineBreak);
}

function formatJobsRefusal(reason, opts = {}) {
  const tx = txOf(opts);
  switch (reason) {
    case "RATE_LIMITED":
      return tx.t("chat.jobs.rateLimited", { seconds: Math.max(1, Math.ceil((Number(opts.waitMs) || 0) / MS_PER_SECOND)),
        command: JOBS_COMMAND });
    case "BUSY":
      return tx.t("chat.jobs.busy");
    default:
      return tx.t("chat.jobs.unavailable", { reason: String(opts.detail || reason) });
  }
}

function formatBoardMailLine(board, opts) {
  const jobs = board && Array.isArray(board.jobs) ? board.jobs : [];
  const items = jobs.map((j) => `#${j.slot} ${j.description} (${rewardText(j)})`);
  const text = txOf(opts).t("notice.jobsBoard", { date: dateOfDay(board.day, opts.resetHourUtc), command: JOBS_COMMAND,
    items: items.join("; ") });
  return text.length <= opts.maxLine ? text : `${text.slice(0, opts.maxLine - ELLIPSIS.length)}${ELLIPSIS}`;
}

function formatDoneLine(job, opts) {
  const tx = txOf(opts);
  const std = Number(job.standingMicro) > 0
    ? tx.t("notice.jobDoneStanding", { value: (job.standingMicro / MICRO).toFixed(STANDING_DECIMALS) }) : "";
  const text = tx.t("notice.jobDone", { description: job.description, reward: rewardText(job), standing: std });
  return text.length <= opts.maxLine ? text : `${text.slice(0, opts.maxLine - ELLIPSIS.length)}${ELLIPSIS}`;
}

module.exports = { formatBoardReply, formatJobsRefusal, formatBoardMailLine, formatDoneLine, groupDigits, rewardText };
