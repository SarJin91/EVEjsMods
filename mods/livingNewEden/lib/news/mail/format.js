"use strict";

const { printableText, cutCodePoints } = require("../../util/text");

const ELLIPSIS = "...";
const FOOTER = Object.freeze({
  en: "Scope News is an automatic service of Living New Eden. Type !news off in local chat to stop these mails.",
  pl: "Scope News to automatyczny serwis Living New Eden. Wpisz !news off w czacie lokalnym, aby wyłączyć te maile.",
});

function escapeHtml(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function cut(text, max) {
  if (cutCodePoints(text, max) === text) return text;
  return `${cutCodePoints(text, Math.max(0, max - ELLIPSIS.length))}${ELLIPSIS}`;
}

function formatEditionMail(edition, opts) {
  const e = edition || {};
  const lang = opts && opts.language === "pl" ? "pl" : "en";
  const br = typeof opts.lineBreak === "string" ? opts.lineBreak : "<br>";
  const sep = `${br}${br}`;
  const headline = e.title !== null && e.title !== undefined ? e.title : e.fallbackTitle;
  const title = cut(printableText(`Scope News #${e.seq}: ${headline || ""}`.replace(/\s+/g, " ").trim()),
    opts.maxTitleChars);
  const paragraphs = Array.isArray(e.paragraphs) && e.paragraphs.length > 0 ? e.paragraphs
    : (Array.isArray(e.fallbackParagraphs) ? e.fallbackParagraphs : []);
  const footer = escapeHtml(FOOTER[lang]);
  const kept = [];
  let used = footer.length;
  for (const p of paragraphs) {
    const text = escapeHtml(String(p).replace(/\s+/g, " ").trim());
    if (text === "") continue;
    if (used + sep.length + text.length > opts.maxBodyChars) break;
    kept.push(text);
    used += sep.length + text.length;
  }
  return { title, body: [...kept, footer].join(sep) };
}

module.exports = { formatEditionMail, FOOTER };
