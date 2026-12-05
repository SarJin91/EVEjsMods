"use strict";

const assert = require("node:assert");
const os = require("node:os");
const path = require("node:path");

const { resolveConfig } = require("../../config");
const { toWireV1, LEN } = require("../../lib/jobBoard/wire");
const { heavyRowsOf } = require("../../lib/heavyEvents/boardRows");
const { eventRowsOf } = require("../../lib/events/boardRows");
const { setSharedI18n, templateIn } = require("../../lib/i18n/content");
const { createLneI18n } = require("../../lib/i18n/index");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const AT = 1794830400000;
const NEAR = 30000144;
const GURISTAS = 500010;
const PL = "Zażółć gęślą jaźń";
const RU = "Нексус роя Drifter";

function snapshotOf(title, over = {}) {
  const row = { ref: "fj:1", kind: "kill", title, sys: NEAR, sysName: title, jumps: 1, reward: title,
    progress: "0/1 done", mine: "", endsIn: 60, state: "OPEN", ...over };
  return { now: AT, sys: NEAR, sysName: title, jobs: [row], wars: [], more: { jobs: 0, wars: 0 }, refusals: [],
    near: [{ ref: "ev:1", src: "events", kind: "ded", title, sys: NEAR, sysName: title, jumps: 1, level: "",
      scan: false, reward: title, endsIn: 60, state: "WAITING", ...over }],
    front: { sys: NEAR, lines: [title] }, news: { seq: 3, title, text: title, maxChars: 400, ageS: 5 } };
}

const texts = (w) => [w.sysName, w.jobs[0].title, w.jobs[0].sysName, w.jobs[0].reward, w.near[0].title,
  w.near[0].sysName, w.near[0].reward, w.front.lines[0], w.news.title, w.news.text];

module.exports = ({ test }) => {
  test("U2 toWireV1: Unicode text by default, ASCII fold when unicodeText is off, codes always ASCII", () => {
    for (const title of [PL, RU]) {
      const on = toWireV1(snapshotOf(title), { pollMs: 0 });
      assert.ok(title.length <= LEN.sysName);
      assert.deepStrictEqual(texts(on), Array(10).fill(title), title);
      assert.deepStrictEqual(toWireV1(snapshotOf(title), { pollMs: 0 }, { unicodeText: true }), on);
    }
    const plOff = toWireV1(snapshotOf(PL), { pollMs: 0 }, { unicodeText: false });
    assert.ok(texts(plOff).every((t) => t === "Zazolc gesla jazn"), JSON.stringify(texts(plOff)));
    const ruOff = toWireV1(snapshotOf(RU), { pollMs: 0 }, { unicodeText: false });
    assert.ok(texts(ruOff).every((t) => t === "?????? ??? Drifter"), JSON.stringify(texts(ruOff)));
    for (const opts of [undefined, { unicodeText: true }, { unicodeText: false }]) {
      const w = toWireV1(snapshotOf(PL, { ref: "fj:ż", state: "OPEŃ", kind: "kił" }), { pollMs: 0 }, opts);
      assert.deepStrictEqual([w.jobs[0].ref, w.jobs[0].state, w.jobs[0].kind, w.near[0].ref, w.near[0].state,
        w.near[0].kind], ["fj:?", "OPE?", "ki?", "fj:?", "OPE?", "ki?"], JSON.stringify(opts));
    }
  });

  test("U3 board rows of heavy events and events keep pl/ru text without '?'", () => {
    const cfg = resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir() } }).config;
    const heavy = [{ eventId: "hwa:9:1", eventType: "muster", variant: "staging", tier: 1, pocket: 0, affix: "none",
      systemId: NEAR, factionId: GURISTAS, beneficiaryFactionId: null, state: "PLANNED", expiresAt: AT }];
    for (const [language, faction] of [["pl", PL], ["ru", RU]]) {
      try {
        setSharedI18n(createLneI18n({ cfg: { i18n: { language } } }));
        const h = heavyRowsOf(heavy, { systemIds: null, limit: 5, factionName: () => faction,
          params: cfg.powerSites, worldParams: cfg.eventAnomalies, payoutEnabled: false }).rows[0];
        assert.ok(h.title.startsWith(faction) && !h.title.includes("?"), h.title);
        assert.strictEqual(h.rewardText, templateIn(language, "site.heavy.staging.reward"));
        assert.ok(!h.rewardText.includes("?") && /[^\x20-\x7e]/.test(h.rewardText), h.rewardText);
        const e = eventRowsOf([{ eventId: "e1", eventType: "ded_complex", label: `${faction} Complex`,
          systemId: NEAR, factionId: GURISTAS, state: "PLANNED", expiresAt: AT }], { systemIds: null, limit: 5 }).rows[0];
        assert.strictEqual(e.title, `${faction} Complex`);
      } finally {
        setSharedI18n(null);
      }
    }
  });
};
