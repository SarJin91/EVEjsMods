"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const helper = require("../../lib/i18n.js");
const { CATALOG_DIR, createLneI18n, textsFor } = require("../../lib/i18n/index");
const { createNewsChat } = require("../../lib/news/command");

const MOD_DIR = path.resolve(__dirname, "..", "..");
const SERVER_SRC = path.resolve(MOD_DIR, "..", "..", "server", "src");
const HELPER_TWIN = path.resolve(MOD_DIR, "..", "planetaryDrill", "lib", "i18n.js");
const KEY_LITERAL_RE = /["'`]((?:chat|notice|client\.board|client\.map)\.[A-Za-z0-9_.]+)["'`]/g;
const CONTENT_KEY_RE = /["'`]((?:battle|war|situation|site|voice|chatter|archaeology|gm|nemesis|season|news)\.[A-Za-z0-9_.]+)["'`]/g;
const CONTENT_FILES = Object.freeze(["npcVoices/data/voiceLines.js", "situations/lines.js", "battleAnnounce/format.js",
  "warContracts/format.js", "highsecLife/data/chatterLines.js", "freeCorps/data/chatterLines.js",
  "escalations/catalog.js", "events/data/eventCatalog.js", "events/catalog.js", "heavyEvents/world/catalog.js",
  "factionIncursions/data/catalog.js", "archaeology/data/themes.js", "archaeology/hints.js",
  "gameMaster/data/arcs.js", "worldBosses/catalog.js", "nemesis/data/letters.js", "seasons/data/titles.js",
  "news/data/kinds.js"]);
const CONTENT_PREFIXES = Object.freeze(["voice.", "situation.line.", "chatter.highsec.", "chatter.freeCorps.",
  "site.escalation.", "site.event.", "site.heavy.", "site.incursion.", "site.archaeology.", "archaeology.lore.",
  "archaeology.text.", "archaeology.theme.", "site.gm.", "gm.arc.", "site.worldBoss.", "nemesis.frame.",
  "nemesis.body.", "season.title.", "news.hull.", "news.unknown.", "news.kind.", "battle.", "war."]);
const PY_PAIR_RE = /'([A-Za-z]+)': '([^'\\]*)'/g;

function pythonTexts(file) {
  const src = readSource(file);
  const start = src.indexOf("_LNE_T = {");
  const block = start < 0 ? null : src.slice(start).match(/^[\s\S]*?\n[ ]*\}\n/);
  const body = block ? block[0] : "";
  return Object.fromEntries([...body.matchAll(PY_PAIR_RE)].map((m) => [m[1], m[2]]));
}

function readSource(file) {
  return fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
}

function jsFilesUnder(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsFilesUnder(full));
    else if (entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

function enCatalog() {
  return JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, "en.json"), "utf8"));
}

function plCatalog() {
  return JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, "pl.json"), "utf8"));
}

function plManifestTexts() {
  return JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, "manifest", "pl.json"), "utf8"));
}

function newsChat(i18n) {
  return createNewsChat({ store: null, repo: null, readers: null, clock: { now: () => 0 }, isRunning: () => true,
    bump: () => {}, log: () => {}, chat: { maxReplyChars: 1000, lineBreak: "\n" }, i18n });
}

module.exports = ({ test }) => {
  test("I18N1 catalog: en + 8 languages load without problems, checkCatalog clean, pl fully translated, helper "
    + "is the shared copy", () => {
    const loaded = helper.loadCatalog(CATALOG_DIR);
    assert.strictEqual(loaded.ok, true, loaded.detail);
    assert.deepStrictEqual(loaded.problems, []);
    assert.deepStrictEqual(Object.keys(loaded.catalog).sort(), [...helper.LANGUAGES].sort());
    const checked = helper.checkCatalog(loaded.catalog);
    assert.deepStrictEqual(checked.problems, []);
    const untranslated = [...loaded.catalog.pl].filter(([, v]) => v === null).map(([k]) => k);
    assert.deepStrictEqual(untranslated, []);
    if (fs.existsSync(HELPER_TWIN)) {
      assert.strictEqual(readSource(path.join(MOD_DIR, "lib", "i18n.js")), readSource(HELPER_TWIN));
    }
  });

  test("I18N2 language choice: session de with a null entry -> en, injected de text wins, config override pl "
    + "beats the session, global override below the mod override, EN client -> en", () => {
    const counted = [];
    const telemetry = { count: (name, n) => counted.push([name, n]) };
    const loaded = helper.loadCatalog(CATALOG_DIR);
    const deNull = new Map(loaded.catalog.de);
    deNull.set("chat.news.usage", null);
    const real = createLneI18n({ telemetry, catalog: { ...loaded.catalog, de: deNull } });
    assert.strictEqual(real.ok, true);
    const chat = newsChat(real);
    const en = "Scope News: !news | !news off | !news on";
    assert.strictEqual(chat.handle({ characterId: 1 }, "!news x", { lang: "DE" }), en);
    assert.ok(counted.some(([name]) => name === "i18n.fallback"), JSON.stringify(counted));
    assert.strictEqual(chat.handle({ characterId: 1 }, "!news x", { lang: "EN" }), en);
    assert.strictEqual(chat.handle({ characterId: 1 }, "!news x", undefined), en);

    const de = new Map(loaded.catalog.de);
    de.set("chat.news.usage", "Scope News: !news | !news off | !news on (de)");
    const injected = createLneI18n({ catalog: { ...loaded.catalog, de } });
    assert.strictEqual(newsChat(injected).handle({ characterId: 1 }, "!news x", { lang: "DE" }),
      "Scope News: !news | !news off | !news on (de)");

    const forced = createLneI18n({ cfg: { i18n: { language: "pl" } }, env: { EVEJS_MODS_LANGUAGE: "de" } });
    assert.strictEqual(newsChat(forced).handle({ characterId: 1 }, "!news", { lang: "DE" }).startsWith("Scope News"),
      true);
    const plFailed = plCatalog()["chat.news.failed"];
    assert.ok(plFailed !== JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, "en.json"), "utf8"))["chat.news.failed"]);
    assert.strictEqual(newsChat(forced).failReply({ lang: "DE" }), plFailed);
    const global = createLneI18n({ cfg: { i18n: { language: "auto" } }, env: { EVEJS_MODS_LANGUAGE: "pl" } });
    assert.strictEqual(global.forSession({ lang: "DE" }), "pl");
    assert.strictEqual(textsFor(global, { lang: null }).t("chat.news.failed"), plFailed);
  });

  test("I18N3 chat dispatch: ctx.lang is the session languageID through the hook, failReply as a function gets "
    + "the same ctx", () => {
    const { createAdapter } = require("../../lib/adapter");
    const SRC = path.join(MOD_DIR, "test", "_fakeSrc");
    const runtime = { broadcastLocalMessage: () => ({ entry: {} }) };
    const adapter = createAdapter({ moduleApi: { _cache: {
      [path.join(SRC, "_secondary/chat/chatRuntime.js")]: { exports: runtime } } } });
    assert.deepStrictEqual(adapter.setServerSrc(SRC), { ok: true, reason: null });
    const seen = [];
    assert.deepStrictEqual(adapter.installChatCommand({ name: "news", match: (t) => /^!news/.test(String(t)),
      handle: (_rec, _text, ctx) => {
        seen.push(ctx.lang);
        if (ctx.lang === "PL") throw new Error("boom");
        return "ok";
      },
      failReply: (ctx) => `fail ${ctx.lang}` }), { ok: true });
    const say = (session) => {
      try {
        runtime.broadcastLocalMessage(session, "!news");
        return null;
      } catch (err) {
        return err.message;
      }
    };
    assert.strictEqual(say({ characterID: 7, languageID: "DE" }), "ok");
    assert.strictEqual(say({ characterID: 7, languageID: "PL" }), "fail PL");
    assert.strictEqual(say({ characterID: 7 }), "ok");
    assert.deepStrictEqual(seen, ["DE", "PL", null]);
    adapter.uninstallChatCommand("news");
  });

  test("I18N6 manifest: checkManifest clean in 9 languages, pl labels, file matches tools/buildManifest.js, "
    + "settings search and labels follow the session language", () => {
    const { MANIFEST_FILE, renderManifest } = require("../../tools/buildManifest");
    const { describeRows } = require("../../lib/modSettings/catalog");
    const { createLneProvider } = require("../../lib/modSettings/providers/lne");
    const text = readSource(MANIFEST_FILE);
    const manifest = JSON.parse(text);
    assert.deepStrictEqual(helper.checkManifest(manifest).problems, []);
    const debug = manifest.settings.fields.find((f) => f.id === "debug");
    assert.strictEqual(debug.label.en, "Debug log lines");
    const plTexts = plManifestTexts();
    const plLabel = plTexts.fields.debug.label;
    assert.strictEqual(debug.label.pl, plLabel);
    assert.strictEqual(debug.group.pl, plTexts.groups.General);
    assert.strictEqual(debug.description.pl,
      `${plTexts.fields.debug.description} ${plTexts.defaultSuffix.replace("{value}", "false")}`);
    const deTexts = JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, "manifest", "de.json"), "utf8"));
    assert.strictEqual(debug.label.de, deTexts.fields.debug.label);
    assert.ok(text === renderManifest({ manifest }), "manifest is stale: run node tools/buildManifest.js");

    const provider = createLneProvider({ modDir: MOD_DIR, env: {}, config: { dataDir: MOD_DIR } }).provider;
    const page = (query) => describeRows({ ...provider, locked: () => ({ locked: false }), apply: () => "restart" },
      {}, { maxRowsPerPage: 5, ...query });
    const q = plLabel.toLowerCase().split(" ").slice(0, 2).join(" ");
    assert.strictEqual(page({ q }).total, 0, "en session does not match pl text");
    const pl = page({ q, lang: "pl" });
    assert.deepStrictEqual(pl.rows.map((r) => [r.key, r.label, r.description]),
      [["debug", plLabel, plTexts.fields.debug.description]], "pl description without the default suffix");
    const { SCHEMA } = require("../../config");
    const enRows = page({ limit: 5 }).rows;
    assert.ok(enRows.length > 0);
    for (const r of enRows) {
      const l = SCHEMA.find((row) => row.key === r.key).launcher || {};
      assert.deepStrictEqual([r.label, r.description], [l.label || null, l.description || null], `en text of ${r.key}`);
    }
    assert.ok(page({ q: "debug log", lang: "pl" }).rows.some((r) => r.key === "debug"), "en text still matches");
  });

  test("I18N8 catalog without en: notices refuse to start and front job mails enqueue nothing", () => {
    const { startNotices } = require("../../lib/notices");
    const { createJobMail } = require("../../lib/frontJobs/mail");
    const adapter = { sendPlayerMail: () => ({ ok: true }), findPlayerMail: () => ({ ok: true }),
      defaultMailSender: () => ({ ok: true, senderId: 1 }) };
    const ctx = { persistence: { ok: true, store: {} }, i18nRefusal: "I18N_EN_MISSING" };
    assert.deepStrictEqual(startNotices({ config: { notices: { enabled: true } }, ctx, adapter,
      setTimer: () => assert.fail("no timer") }), { ok: false, reason: "I18N_EN_MISSING" });
    const bumps = [];
    const mail = createJobMail({ settings: { boardMailEnabled: true, doneMailEnabled: true, resetHourUtc: 11,
      maxBoardMailRecipients: 5 }, bump: (name) => bumps.push(name), log: () => {},
    getNotices: () => ({ enqueueItemsInTx: () => assert.fail("nothing enqueued") }), getPresence: () => null,
    isTextless: () => true });
    mail.doneInTx({}, { description: "x", systemId: 1, reward: 1 }, { payoutKey: "k", characterId: 7, atMs: 1 });
    assert.deepStrictEqual(bumps, ["noticeRefused"]);
  });

  test("I18N7 client windows: built-in en texts of board.py and map.py equal client.* in en.json, GetTexts "
    + "returns only the prefix keys in the player language", () => {
    const { clientTextsFor } = require("../../lib/i18n/index");
    const en = enCatalog();
    for (const [file, prefix] of [["board.py", "client.board."], ["map.py", "client.map."]]) {
      const py = pythonTexts(path.join(MOD_DIR, "client", file));
      const json = Object.fromEntries(Object.entries(en).filter(([k]) => k.startsWith(prefix))
        .map(([k, v]) => [k.slice(prefix.length), v]));
      assert.ok(Object.keys(py).length > 10, `${file} text table found`);
      assert.deepStrictEqual(py, json, file);
    }
    const catalog = { en: new Map([["client.board.refresh", "Refresh"], ["client.map.here", "Here"]]),
      pl: new Map([["client.board.refresh", "pl-refresh"], ["client.map.here", "pl-here"], ["chat.x", "y"]]) };
    const langs = new Map([[1, "PL"], [2, "EN"]]);
    const i18n = createLneI18n({ catalog, adapter: { languageOfCharacter: (id) => langs.get(id) || null } });
    assert.deepStrictEqual(clientTextsFor(i18n, 1, "client.board."), { "client.board.refresh": "pl-refresh" });
    assert.deepStrictEqual(clientTextsFor(i18n, 1, "client.map."), { "client.map.here": "pl-here" });
    assert.deepStrictEqual(clientTextsFor(i18n, 2, "client.board."), {});
    assert.deepStrictEqual(clientTextsFor(null, 0, "client.board."), {});
  });

  test("I18N4 every chat.*, notice.* and client.* key literal in lib exists in en.json (plural keys by their .other form)", () => {
    const en = enCatalog();
    const missing = [];
    for (const file of jsFilesUnder(path.join(MOD_DIR, "lib"))) {
      const src = readSource(file);
      for (const m of src.matchAll(KEY_LITERAL_RE)) {
        const key = m[1];
        if (key.endsWith(".")) continue;
        if (!(key in en) && !(`${key}.other` in en)) missing.push(`${path.relative(MOD_DIR, file)}: ${key}`);
      }
    }
    assert.deepStrictEqual(missing, []);
  });

  test("I18N5 adapter language seams and vendor facts: languageOfSession reads languageID, languageOfCharacter "
    + "goes through sessionRegistry.findSessionByCharacterID, bad input -> null", () => {
    const { createAdapter } = require("../../lib/adapter");
    const SRC = path.join(MOD_DIR, "test", "_fakeSrc");
    const sessions = new Map([[90000001, { languageID: "PL" }]]);
    const adapter = createAdapter({ moduleApi: { _cache: {
      [path.join(SRC, "services/chat/sessionRegistry.js")]: { exports: {
        findSessionByCharacterID: (id) => sessions.get(id) || null } } } } });
    assert.deepStrictEqual(adapter.setServerSrc(SRC), { ok: true, reason: null });
    assert.strictEqual(adapter.languageOfSession({ languageID: "DE" }), "DE");
    assert.strictEqual(adapter.languageOfSession({ languageID: "" }), null);
    assert.strictEqual(adapter.languageOfSession(null), null);
    assert.strictEqual(adapter.languageOfCharacter(90000001), "PL");
    assert.strictEqual(adapter.languageOfCharacter(90000002), null);
    assert.strictEqual(adapter.languageOfCharacter(-1), null);
    const i18n = createLneI18n({ adapter });
    assert.strictEqual(i18n.forCharacter(90000001), "pl");
    assert.strictEqual(i18n.forCharacter(90000002), "en");

    const session = readSource(path.join(SERVER_SRC, "network", "clientSession.js"));
    assert.ok(session.includes("this.languageID = handshakeData.languageId || \"EN\";"));
    const registry = readSource(path.join(SERVER_SRC, "services", "chat", "sessionRegistry.js"));
    assert.ok(/\nfunction findSessionByCharacterID\(characterID/.test(registry));
    assert.ok(/module\.exports = \{[\s\S]*\n\s+findSessionByCharacterID,/.test(registry));
  });

  test("I18N9 content texts: every content prefix has en keys translated in all 8 languages under 10% null, key "
    + "literals of the content modules exist in en.json, site names render in the shared language", () => {
    const en = enCatalog();
    const keys = Object.keys(en).filter((k) => CONTENT_PREFIXES.some((p) => k.startsWith(p)));
    for (const prefix of CONTENT_PREFIXES) assert.ok(keys.some((k) => k.startsWith(prefix)), prefix);
    const loaded = helper.loadCatalog(CATALOG_DIR);
    for (const lang of helper.LANGUAGES.filter((l) => l !== "en")) {
      const nulls = keys.filter((k) => loaded.catalog[lang].get(k) === null).length;
      assert.ok(nulls * 10 < keys.length, `${lang}: ${nulls} of ${keys.length} null`);
    }
    const missing = [];
    for (const rel of CONTENT_FILES) {
      for (const m of readSource(path.join(MOD_DIR, "lib", rel)).matchAll(CONTENT_KEY_RE)) {
        const key = m[1];
        if (!key.endsWith(".") && !(key in en) && !Object.keys(en).some((k) => k.startsWith(`${key}.`))) {
          missing.push(`${rel}: ${key}`);
        }
      }
    }
    assert.deepStrictEqual(missing, []);

    const content = require("../../lib/i18n/content");
    const { CATALOG_V1 } = require("../../lib/worldBosses/catalog");
    const plText = plCatalog()[`site.worldBoss.${CATALOG_V1[0].kind}.name`];
    try {
      content.setSharedI18n(createLneI18n({ cfg: { i18n: { language: "pl" } } }));
      assert.strictEqual(CATALOG_V1[0].label, plText);
      content.setSharedI18n(null);
      assert.strictEqual(CATALOG_V1[0].label, en[`site.worldBoss.${CATALOG_V1[0].kind}.name`]);
    } finally {
      content.setSharedI18n(null);
    }
  });

  test("I18N11 archaeology archive container: the label stays English and passes the adapter spec check in pl and "
    + "ru for both themes, stage and final", () => {
    const content = require("../../lib/i18n/content");
    const { archiveSpecOf } = require("../../lib/archaeology/content");
    const dungeonSites = require("../../lib/adapter/dungeonSites");
    const en = enCatalog();
    const P = { archiveDifficultyStart: 1, archiveDifficultyStep: 1, archiveOffsetMeters: 3000 };
    const base = { siteKey: "lne:arc:s0:1:1:s1:r0:0", systemId: 30000001, templateId: "client-dungeon:1",
      label: "LNE archive", eventId: "arc:s0:1:1:s1:r0", slot: 0, position: null, placementSeed: "x",
      placementBaseDistanceAu: 4, vendorExpiresAtMs: 1700003600000, nowMs: 1700000000000, durable: false };
    try {
      for (const lang of ["pl", "ru"]) {
        content.setSharedI18n(createLneI18n({ cfg: { i18n: { language: lang } } }));
        assert.strictEqual(content.sharedLang(), lang);
        for (const theme of ["JOVE", "DRIFTER"]) {
          for (const [stageNo, field] of [[1, "archiveStage"], [3, "archiveFinal"]]) {
            const chain = { theme, stageNo, stageCount: 3, reward: [{ typeId: 34, quantity: 1 }] };
            const spec = archiveSpecOf(chain, P);
            assert.strictEqual(spec.label, en[`site.archaeology.${theme}.${field}`]);
            assert.strictEqual(dungeonSites.validateSpec({ ...base, extraContainers: [spec] }), null,
              `${lang} ${theme} ${field}`);
          }
        }
      }
    } finally {
      content.setSharedI18n(null);
    }
  });

  test("I18N10 determinism: the same seed and line group pick the same line index in en and pl (3-line group)", () => {
    const content = require("../../lib/i18n/content");
    const { pickVoiceLine } = require("../../lib/npcVoices/lines");
    const { createRng } = require("../../lib/util/rng");
    const en = enCatalog();
    const pl = plCatalog();
    const group = "voice.ANGEL.CHATTER";
    assert.deepStrictEqual(Object.keys(en).filter((k) => k.startsWith(`${group}.`)), [0, 1, 2].map((i) => `${group}.${i}`));
    const pick = (seed) => pickVoiceLine({ voice: "ANGEL", context: "CHATTER", rng: createRng(seed),
      values: { system: "Rakka" } });
    const seeds = [1, 2, 3, 5, 8, 13, 21, 34];
    try {
      content.setSharedI18n(null);
      const before = seeds.map((s) => pick(s));
      content.setSharedI18n(createLneI18n({ cfg: { i18n: { language: "pl" } } }));
      const after = seeds.map((s) => pick(s));
      assert.deepStrictEqual(after.map((p) => p.lineId), before.map((p) => p.lineId));
      for (const [i, s] of seeds.entries()) {
        const idx = createRng(s).nextUint32() % 3;
        assert.strictEqual(before[i].lineId, `fv.ANGEL.CHATTER.${idx + 1}`);
        assert.strictEqual(before[i].text, en[`${group}.${idx}`].replace("{system}", "Rakka"));
        assert.strictEqual(after[i].text, pl[`${group}.${idx}`].replace("{system}", "Rakka"));
      }
      assert.ok(new Set(before.map((p) => p.lineId)).size > 1);
    } finally {
      content.setSharedI18n(null);
    }
  });
};
