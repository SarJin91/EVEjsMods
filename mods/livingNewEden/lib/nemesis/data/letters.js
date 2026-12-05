"use strict";

const { withTexts, textList } = require("../../i18n/content");

const KINDS = Object.freeze(["CREATED", "WON", "DEFEATED", "RETURN"]);

const FRAMES = Object.freeze(withTexts({}, Object.fromEntries(KINDS.map((k) => [k, `nemesis.frame.${k}`]))));

const TEMPLATES = Object.freeze({
  CREATED: textList("nemesis.body.CREATED"),
  WON: textList("nemesis.body.WON"),
  DEFEATED: textList("nemesis.body.DEFEATED"),
});

const EVENT_PHRASES = Object.freeze({
  CREATED: "fought and survived, and have now sworn to hunt down",
  WON: "have just beaten in battle again",
  DEFEATED: "finally lost to, with your last breath",
  RETURN: "are coming back for right now",
});

module.exports = withTexts({ FRAMES, TEMPLATES, EVENT_PHRASES },
  { PILOT_FALLBACK: "nemesis.fallback.pilot", NICK_FALLBACK: "nemesis.fallback.nick" });
