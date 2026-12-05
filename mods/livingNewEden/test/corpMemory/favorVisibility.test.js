"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const config = require("../../config");
const { planFavorMail } = require("../../lib/corpMemory/reactionRules");
const { startCorpMemoryReactions } = require("../../lib/corpMemory");
const { FACTION_NAME_FALLBACK, MAIL_TEMPLATES, FAVOR_TIER } = require("../../lib/corpMemory/schema");
const { registerCorpMemoryView } = require("../../lib/corpMemory/view");
const { createJournal } = require("../../lib/persistence/journal");
const { createNoticeRepository } = require("../../lib/notices/repository");
const { newsSettingsOf, CORP_MEMORY_KINDS } = require("../../lib/news/schema");
const J = require("../../lib/news/collect/journalFacts");
const { KIND_DATA } = require("../../lib/news/data/kinds");
const { CATALOG_DIR } = require("../../lib/i18n/index");
const { withStore } = require("../notices/storeHelper");
const { cfg, withFile, open, boot, loadDriver, T0 } = require("./service.test").harness;

const MOD_DIR = path.resolve(__dirname, "..", "..");
const C1 = 90000001;
const C2 = 90000002;
const OWNER = 1000125;
const GURISTAS = 500010;
const CALDARI = 500001;
const SYS = 30000142;
const DAY = 86400000;
const WEEK = 7 * DAY;
const LANGS = ["de", "en", "fr", "ja", "ko", "nl", "pl", "ru", "zh_CN"];

const REACTIONS = Object.freeze({ mailEnabled: true, mailPeriodMs: WEEK, localEnabled: false,
  localMinTier: "HOSTILE", localMaxPerCharacter: 16, bountyEnabled: false, bountyEveryMs: 60000, bountyLevel: 3,
  bountyMaxPlayersPerPass: 32, bountyChecksPerPass: 4, bountyMaxTracked: 4096, huntEnabled: false,
  huntMinTier: "HOSTILE", viewTop: 20, favorMailEnabled: true, inviteEnabled: true, newsEnabled: true });

function fakeCorpMemory() {
  const listeners = [];
  return { listeners,
    addListener(l) {
      listeners.push(l);
      return { ok: true, remove: () => listeners.splice(listeners.indexOf(l), 1) };
    },
    grudgesOf: () => [],
    getStatus: () => ({ state: "running" }),
    emit: (name, ev) => listeners.forEach((l) => typeof l[name] === "function" && l[name](ev)) };
}

const favorUp = (characterId, to, from) => ({ characterId, ownerId: GURISTAS, ownerKind: "faction",
  factionId: GURISTAS, from, to, favor: 40, helps: 3, kind: "job", systemId: SYS, atMs: T0 });

module.exports = ({ test, skip }) => {
  test("CPM36 planFavorMail: TRUSTED thanks, HONORED invites with the invite flag, GRATEFUL and flags off skip",
    () => {
      const base = { ownerId: GURISTAS, characterId: C1, atMs: T0, periodMs: WEEK, factionName: "Guristas Pirates" };
      const s = { favorMailEnabled: true, inviteEnabled: true };
      const period = Math.floor(T0 / WEEK);
      const trusted = planFavorMail({ ...base, toTier: FAVOR_TIER.TRUSTED, settings: s });
      assert.deepStrictEqual(trusted, { send: true, key: `cm:favor:${GURISTAS}:${C1}:TRUSTED:${period}`,
        kind: "CORP_FAVOR", body: MAIL_TEMPLATES.favorTrusted.replace("{faction}", "Guristas Pirates") });
      const invite = planFavorMail({ ...base, toTier: FAVOR_TIER.HONORED, settings: s, factionName: "" });
      assert.strictEqual(invite.send, true);
      assert.strictEqual(invite.body, MAIL_TEMPLATES.invite.replace("{faction}", FACTION_NAME_FALLBACK));
      assert.ok(invite.body.includes("invitation"), invite.body);
      const plain = planFavorMail({ ...base, toTier: FAVOR_TIER.HONORED,
        settings: { favorMailEnabled: true, inviteEnabled: false } });
      assert.strictEqual(plain.body, MAIL_TEMPLATES.favorHonored.replace("{faction}", "Guristas Pirates"));
      assert.deepStrictEqual(planFavorMail({ ...base, toTier: FAVOR_TIER.GRATEFUL, settings: s }),
        { send: false, skip: "TIER" });
      assert.deepStrictEqual(planFavorMail({ ...base, toTier: FAVOR_TIER.TRUSTED,
        settings: { favorMailEnabled: false, inviteEnabled: true } }), { send: false, skip: "DISABLED" });
      assert.deepStrictEqual(planFavorMail({ ...base, toTier: FAVOR_TIER.HONORED,
        settings: { favorMailEnabled: false, inviteEnabled: false } }), { send: false, skip: "DISABLED" });
      assert.deepStrictEqual(planFavorMail({ ...base, characterId: 0, toTier: FAVOR_TIER.TRUSTED, settings: s }),
        { send: false, skip: "INVALID" });
    });

  test("CPM38 news: VENDETTA and HONORED journal rows give facts without the player, v1 payload -> factionId 0, "
    + "flag off -> no facts, both kinds in the 9 catalogs", () => {
    const resolve = (env) => config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_DATA_ROOT: os.tmpdir(),
      EVEJS_LNE_NEWS_ENABLED: "1", ...env }, settings: {}, envFile: {} }).config;
    const kindsOf = (env) => {
      const s = newsSettingsOf(resolve(env));
      assert.ok(s.ok, JSON.stringify(s));
      return s.settings.kinds;
    };
    const on = kindsOf({ EVEJS_LNE_CORP_MEMORY_ENABLED: "1", EVEJS_LNE_CORP_MEMORY_REACTIONS_NEWS_ENABLED: "1" });
    assert.deepStrictEqual(CORP_MEMORY_KINDS.filter((k) => on.includes(k)), ["CORP_VENDETTA", "FACTION_HONORED"]);
    const off = kindsOf({ EVEJS_LNE_CORP_MEMORY_ENABLED: "1" });
    assert.deepStrictEqual(CORP_MEMORY_KINDS.filter((k) => off.includes(k)), []);
    assert.ok(J.TAIL_AGGREGATE_TYPES.includes("corp_memory"));

    const e = (journalId, eventType, payload) => ({ journalId, createdAt: T0, aggregateType: "corp_memory",
      aggregateId: `${payload.ownerId}:${C1}`, eventType, payload });
    const entries = [
      e(21, "CORP_GRUDGE_TIER", { v: 2, characterId: C1, ownerId: OWNER, ownerKind: "npc_corp", factionId: CALDARI,
        tier: "VENDETTA", period: 3, systemId: SYS }),
      e(22, "CORP_GRUDGE_TIER", { v: 2, characterId: C1, ownerId: OWNER, ownerKind: "npc_corp", factionId: CALDARI,
        tier: "HOSTILE", period: 3, systemId: SYS }),
      e(23, "CORP_GRUDGE_TIER", { v: 1, characterId: C2, ownerId: OWNER, tier: "VENDETTA", period: 3 }),
      e(24, "CORP_FAVOR_TIER", { v: 2, characterId: C1, ownerId: GURISTAS, ownerKind: "faction", factionId: GURISTAS,
        tier: "HONORED", period: 3, systemId: SYS }),
      e(25, "CORP_FAVOR_TIER", { v: 2, characterId: C1, ownerId: GURISTAS, ownerKind: "faction", factionId: GURISTAS,
        tier: "TRUSTED", period: 3, systemId: SYS }),
    ];
    const names = new Map([[CALDARI, "Caldari State"], [GURISTAS, "Guristas Pirates"]]);
    const ctx = { refs: new Map(), factionName: (id) => names.get(id) || null };
    const got = J.factsOfEntries(entries, { ...ctx, kinds: on });
    assert.deepStrictEqual(got.facts.map((f) => [f.factKey, f.kind, f.systemId, f.data.factionA, f.data.factionId,
      f.data.ownerId, f.data.ownerKind, f.weight]), [
      ["cmv:21", "CORP_VENDETTA", null, "Caldari State", CALDARI, OWNER, "npc_corp", 30],
      ["cmv:23", "CORP_VENDETTA", null, null, 0, OWNER, null, 30],
      ["cmh:24", "FACTION_HONORED", null, "Guristas Pirates", GURISTAS, GURISTAS, "faction", 20]]);
    assert.deepStrictEqual(got.skipped, {});
    const text = JSON.stringify(got.facts);
    assert.ok(!text.includes(String(C1)) && !text.includes(String(C2)) && !text.includes("characterId"), text);
    assert.deepStrictEqual(J.factsOfEntries(entries, { ...ctx, kinds: off }).facts, []);

    for (const lang of LANGS) {
      const catalog = JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, `${lang}.json`), "utf8"));
      for (const k of CORP_MEMORY_KINDS) {
        for (const part of ["label", "template"]) {
          const v = catalog[`news.kind.${k}.${part}`];
          assert.ok(typeof v === "string" && v.trim() !== "", `${lang} news.kind.${k}.${part}`);
        }
        const placeholders = [...catalog[`news.kind.${k}.template`].matchAll(/\{([a-z]+)\}/g)].map((m) => m[1]);
        assert.deepStrictEqual(placeholders, ["a"], `${lang} ${k}`);
      }
    }
    assert.strictEqual(KIND_DATA.CORP_VENDETTA.template.en, "{a} swears a vendetta against a capsuleer.");
  });

  const driver = loadDriver();
  if (!driver.ok) {
    skip("CPM37 CPM39 favor visibility on SQLite", `no SQLite driver: ${driver.detail}`);
    return;
  }

  test("CPM37 reactions: two TRUSTED tier-ups in one period queue one CORP_FAVOR mail, HONORED invites, GRATEFUL "
    + "mails nothing, the grudge journal payload is v2 with factionId", () => withStore(driver, (opened) => {
    const clock = { t: T0, now() { return this.t; } };
    const journal = createJournal({ clock, maxPayloadBytes: 4096, maxRows: 500 });
    const noticeRepo = createNoticeRepository();
    const notices = { getStatus: () => ({ state: "running" }),
      enqueueItemsInTx: (tx, items, now) => noticeRepo.enqueueItemsInTx(tx, items, now) };
    const q = (sql) => opened.store.transaction("cpm37.q", (db) => db.prepare(sql).all()).value;
    const favorMails = () => q("SELECT event_key, character_id, system_id, line FROM world_notice_items "
      + "WHERE kind = 'CORP_FAVOR' ORDER BY item_id");
    const cm = fakeCorpMemory();
    let factionReads = 0;
    const started = startCorpMemoryReactions({ config: { corpMemory: { enabled: true, reactions: { ...REACTIONS } } },
      corpMemory: cm, clock, logger: { log() {} }, persistence: { ok: true, store: opened.store, journal },
      getNotices: () => notices,
      readFactionNames: () => {
        factionReads += 1;
        return factionReads === 1 ? { ok: false, reason: "NOT_READY" }
          : { ok: true, names: new Map([[GURISTAS, "Guristas Pirates"]]) };
      },
      readCorpNames: (ids) => ({ ok: true, corps: new Map(ids.map((id) => [id, "Ishukone Watch"])) }) });
    assert.strictEqual(started.ok, true, JSON.stringify(started));
    const r = started.corpMemoryReactions;
    const period = Math.floor(T0 / WEEK);

    cm.emit("onFavorTierUp", favorUp(C1, "GRATEFUL", "NONE"));
    assert.deepStrictEqual(favorMails(), []);
    cm.emit("onFavorTierUp", favorUp(C1, "TRUSTED", "GRATEFUL"));
    clock.t += DAY;
    cm.emit("onFavorTierUp", favorUp(C1, "TRUSTED", "GRATEFUL"));
    let m = favorMails();
    assert.strictEqual(m.length, 1);
    assert.deepStrictEqual([m[0].event_key, m[0].character_id, m[0].system_id],
      [`cm:favor:${GURISTAS}:${C1}:TRUSTED:${period}`, C1, SYS]);
    assert.ok(m[0].line.startsWith("Ishukone Watch thanks you"), m[0].line);

    cm.emit("onFavorTierUp", favorUp(C1, "HONORED", "TRUSTED"));
    m = favorMails();
    assert.strictEqual(m.length, 2);
    assert.strictEqual(m[1].line, MAIL_TEMPLATES.invite.replace("{faction}", "Guristas Pirates"));
    assert.strictEqual(factionReads, 2);

    cm.emit("onTierUp", { characterId: C2, ownerId: OWNER, ownerKind: "npc_corp", factionId: CALDARI,
      from: "HOSTILE", to: "VENDETTA", heat: 70, kills: 7, systemId: SYS, atMs: T0 });
    const entries = opened.store.transaction("cpm37.journal", (tx) => journal.listAfter(tx, { afterId: 0,
      uptoId: journal.headId(tx).headId, aggregateTypes: ["corp_memory"], limit: 50 })).value.entries;
    assert.deepStrictEqual(entries.map((x) => [x.eventType, x.payload.tier, x.payload.v, x.payload.factionId,
      x.payload.ownerKind]), [["CORP_FAVOR_TIER", "TRUSTED", 2, GURISTAS, "faction"],
      ["CORP_FAVOR_TIER", "HONORED", 2, GURISTAS, "faction"], ["CORP_GRUDGE_TIER", "VENDETTA", 2, CALDARI, "npc_corp"]]);
    const facts = J.factsOfEntries(entries, { refs: new Map(), kinds: CORP_MEMORY_KINDS, factionName: () => null });
    assert.deepStrictEqual(facts.facts.map((f) => f.kind), ["FACTION_HONORED", "CORP_VENDETTA"]);

    const st = r.getStatus();
    assert.deepStrictEqual([st.counters.favorMailSent, st.counters.favorMailDuplicate, st.counters.inviteSent,
      st.counters.favorMailFailed, st.counters.mailQueued], [2, 1, 1, 0, 1]);
    r.stop();
    assert.strictEqual(cm.listeners.length, 0);

    const quiet = fakeCorpMemory();
    const noFavor = startCorpMemoryReactions({ config: { corpMemory: { enabled: true, reactions: { ...REACTIONS,
      favorMailEnabled: false, inviteEnabled: false } } }, corpMemory: quiet, clock,
    persistence: { ok: true, store: opened.store, journal }, getNotices: () => notices });
    assert.strictEqual(noFavor.ok, true, JSON.stringify(noFavor));
    assert.strictEqual(quiet.listeners[0].onFavorTierUp, undefined);
    noFavor.corpMemoryReactions.stop();
  }));

  test("CPM39 view: favorTop sorted by favor and cut to viewTop, a theft-only grudge keeps lastKillAt null", () => {
    withFile((file) => {
      const opened = open(driver, file);
      try {
        const clock = { t: T0, now() { return this.t; } };
        const cm = boot(opened, cfg({ theftEnabled: true, favorEnabled: true }), clock);
        const help = (characterId, key) => cm.onHelp({ characterId, ownerId: GURISTAS, kind: "job", key,
          systemId: SYS, atMs: T0 });
        help(7, "a1");
        help(7, "a2");
        help(8, "b1");
        for (const key of ["c1", "c2", "c3", "c4"]) help(9, key);
        cm.onOffense({ characterId: 11, ownerId: OWNER, ownerKind: "npc_corp", factionId: CALDARI, kind: "theft",
          key: "t1", systemId: SYS, atMs: T0 });
        assert.deepStrictEqual(cm.topFavor(64).map((f) => [f.characterId, f.favor, f.tier]),
          [[9, 60, "HONORED"], [7, 30, "TRUSTED"], [8, 15, "GRATEFUL"]]);
        let def = null;
        const views = { registerView: (_id, d) => {
          def = d;
          return { ok: true, unregister() {} };
        } };
        const view = registerCorpMemoryView({ views, viewTop: 2, getStatus: () => cm.getStatus(),
          getReactionsStatus: () => ({ state: "running" }), topGrudges: (n) => cm.topGrudges(n),
          topFavor: (n) => cm.topFavor(n) });
        assert.ok(view && def);
        const data = def.getData();
        assert.deepStrictEqual(data.favorTop.map((f) => [f.characterId, f.ownerId, f.helps]),
          [[9, GURISTAS, 4], [7, GURISTAS, 2]]);
        assert.deepStrictEqual(data.top.map((g) => [g.characterId, g.kills, g.lastKillAt]), [[11, 0, null]]);
        view.unregister();
        cm.stop("test");
      } finally {
        opened.store.close("test_cleanup");
      }
    });
  });
};
