"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const config = require("../../_support/configCache");
const D = require("../../../lib/adapter/clientDelivery");
const { CLIENT_SOURCE, PART_NAMES, NOTIFY_CHANGED, SERVICE_NAME } = require("../../../lib/economy/fuelDepots/window");

const MOD_DIR = path.resolve(__dirname, "..", "..", "..");
const PROFILE = path.resolve(MOD_DIR, "..", "..", "server", "src", "network", "protocolProfile.js");

function python() {
  for (const cmd of ["python3", "python", "py"]) {
    const r = spawnSync(cmd, ["-I", "-c", "import sys; print(sys.version_info[0])"],
      { encoding: "utf8", timeout: 5000, windowsHide: true });
    if (!r.error && r.status === 0 && /^3\s*$/.test(r.stdout)) return cmd;
  }
  return null;
}

const HARNESS = String.raw`
import sys, types, json
Q = []
def new(f, *a):
    Q.append((f, a))
def drain():
    n = 0
    while Q and n < 500:
        n += 1
        f, a = Q.pop(0)
        if getattr(f, '__name__', '') not in ('loop', 'neocom_watch'):
            f(*a)
def mod(name, **kw):
    m = types.ModuleType(name)
    for k, v in kw.items():
        setattr(m, k, v)
    sys.modules[name] = m
    return m
B = mod('__builtin__')
mod('uthread', new=new)
class Sync(object):
    def SleepWallclock(self, ms):
        pass
class Paths(object):
    def exists(self, p):
        return True
mod('blue', pyos=types.SimpleNamespace(synchro=Sync()), paths=Paths())
class Ctl(object):
    def __init__(self, **kw):
        self.kw = kw
        self.children = []
        self.closed = self.disabled = False
        self.value = None
        if kw.get('parent') is not None:
            kw['parent'].children.append(self)
    def Close(self):
        self.closed = True
    def Flush(self):
        self.children = []
    def Disable(self):
        self.disabled = True
    def SetValue(self, v):
        self.value = v
    def GetValue(self):
        return self.value
class Window(Ctl):
    opened = {}
    @classmethod
    def Open(cls, **kw):
        w = cls(**kw)
        w.content = Ctl()
        Window.opened[kw['windowID']] = w
        return w
    @classmethod
    def GetIfOpen(cls, windowID=None):
        w = Window.opened.get(windowID)
        return w if w is not None and not w.closed else None
EC = 'eve.client.script.ui.'
mod(EC + 'control.eveWindow', Window=Window)
mod(EC + 'control.buttons', Button=Ctl)
mod(EC + 'control.eveLabel', EveLabelSmall=Ctl)
mod('carbonui.primitives.container', Container=Ctl)
mod('carbonui.control.scrollContainer', ScrollContainer=Ctl)
mod('carbonui.control.singlelineedits.singleLineEditText', SingleLineEditText=Ctl)
mod('carbonui.uiconst', TOTOP='top', TOLEFT='left', TORIGHT='right', TOALL='all')
class MenuSvc(object):
    def CelestialMenu(self, itemID, mapItem=None, slimItem=None, **kw):
        return [['Base', None, ()]]
mod(EC + 'services.menusvc', MenuSvc=MenuSvc)
NEO = EC + 'shared.neocom.neocom.'
class Signal(object):
    def __init__(self, **kw):
        pass
class FBE(object):
    pass
FBE.__module__ = NEO + 'fixedButtonExtension'
mod(NEO + 'fixedButtonExtension', FixedButtonExtension=FBE, signals=types.SimpleNamespace(Signal=Signal))
mod(NEO + 'btnData.btnDataNode', BtnDataNode=Ctl)
mod(NEO + 'buttons.buttonWindow', ButtonWindow=Ctl)
mod(NEO + 'neocomConst', BTNTYPE_WINDOW=1)
TABLE = {}
mod(NEO + 'neocomButtonClasses', NEOCOM_BUTTON_CLASSES_BY_ID=TABLE)
log, calls, said, prints = [], [], [], []
class World(object):
    dist = 500
    view = None
def view(dist):
    depot = {'depotId': 7, 'itemId': 1007, 'typeId': 33474, 'typeName': 'Mobile Depot', 'ownerId': 5, 'own': 0,
        'unitPriceIsk': 500, 'stockUnits': 900, 'isotopeTypeId': 16274, 'isotopeName': 'Helium Isotopes',
        'state': 'OPEN', 'distanceM': dist, 'inRange': 1 if dist <= 2500 else 0}
    return {'ok': True, 'v': 1, 'rangeM': 2500, 'systemId': 30000142, 'walletIsk': None,
        'ship': {'bayFree': 100, 'bayCap': 200, 'cargoFree': 50}, 'depots': [depot], 'mine': [],
        'mineError': None, 'focus': None, 'price': {'min': 1, 'max': 100000, 'suggested': -1}}
ANSWERS = {
    'GetTexts': lambda *a: {},
    'Report': lambda *a: {'ok': True},
    'GetView': lambda *a: World.view,
    'Quote': lambda did, units: {'ok': True, 'code': 'ABCDEFGHJKLM', 'depotId': did, 'units': 40,
        'unitPriceIsk': 500, 'totalIsk': 20000, 'expiresInMs': 60000},
    'Confirm': lambda code: {'ok': True, 'saleId': 'S1', 'state': 'CHARGED', 'duplicate': False, 'units': 40,
        'totalIsk': 20000}}
class Svc(object):
    def __getattr__(self, name):
        def call(*a):
            calls.append([name] + list(a))
            return ANSWERS[name](*a)
        return call
class Park(object):
    def GetBall(self, i):
        return types.SimpleNamespace(surfaceDist=World.dist)
    def GetInvItem(self, i):
        return None
class Neo(object):
    fixedButtonDataRoot = None
    def __init__(self):
        self._fixedButtonExtensions = []
    def RegisterFixedButtonExtension(self, e):
        log.append('reg')
        self._fixedButtonExtensions.append(e)
    def UnregisterFixedButtonExtension(self, e):
        log.append('unreg')
        self._fixedButtonExtensions.remove(e)
class Any(object):
    def __getattr__(self, n):
        return lambda *a, **k: None
NEO_SVC = Neo()
class SM(object):
    def RemoteSvc(self, n):
        return Svc()
    def GetService(self, n):
        return {'michelle': types.SimpleNamespace(GetBallpark=lambda: Park()), 'neocom': NEO_SVC}.get(n, Any())
    def IsServiceRunning(self, n):
        return True
    def RegisterForNotifyEvent(self, o, e):
        pass
    def UnregisterForNotifyEvent(self, o, e):
        pass
class Eve(object):
    def Message(self, k, d):
        said.append(d['notify'])
SRC = open(sys.argv[1]).read()
CTX = {'sm': SM(), 'session': types.SimpleNamespace(charid=9, solarsystemid2=30000142, shipid=1),
    'boot': types.SimpleNamespace(build=3724492), 'eve': Eve()}
def deliver():
    exec(compile(SRC, 'fuel.py', 'exec'), {'_lne_context': CTX, 'print': lambda *a: prints.append(' '.join(a))})
    drain()
    return getattr(B, '__lne_fuel_instance')
def menu(item_id, group):
    return MenuSvc().CelestialMenu(item_id, None, types.SimpleNamespace(groupID=group))
def entries(r):
    return [e for e in r if e and e[0] == 'Fuel station']
def walk(c):
    out = [c]
    for k in c.children:
        out += walk(k)
    return out
def button(o, text):
    return [c for c in walk(o.panel.body) if c.kw.get('label') == text]
def press(o, text):
    button(o, text)[0].kw['func']()
    drain()
def rpc(name):
    return [c for c in calls if c[0] == name]
`;

function runHarness(script) {
  const cmd = python();
  if (!cmd) return null;
  const r = spawnSync(cmd, ["-I", "-", CLIENT_SOURCE], { input: HARNESS + script + "\nsys.stdout.write(json.dumps(out))\n",
    encoding: "utf8", timeout: 10000, windowsHide: true });
  assert.strictEqual(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

module.exports = ({ test }) => {
  test("fuel-client-static: ASCII, no exec, builds, service, push name and packed part budget", () => {
    const text = fs.readFileSync(CLIENT_SOURCE, "utf8").replace(/\r\n/g, "\n");
    assert.ok(/^[\x20-\x7e\n]*$/.test(text), "ASCII without tabs");
    assert.ok(!/\b(exec|eval|compile)\(/.test(text), "no exec, eval or compile");
    const builds = /^\s+BUILDS\s*=\s*\(([\d, ]+)\)$/m.exec(text);
    assert.ok(builds, "BUILDS tuple");
    const served = /clientBuild:\s*([\d_]+)/.exec(fs.readFileSync(PROFILE, "utf8"));
    assert.ok(served, "clientBuild in the protocol profile");
    assert.ok(builds[1].split(",").map(Number).includes(Number(served[1].replace(/_/g, ""))), "server build supported");
    assert.ok(new RegExp(`\\bSVC\\s*=\\s*'${SERVICE_NAME}'`).test(text), "service name");
    assert.ok(new RegExp(`\\bNOTIFY\\s*=\\s*'${NOTIFY_CHANGED}'`).test(text), "push name");
    const r = config.resolveConfig({ modDir: MOD_DIR, env: { EVEJS_LNE_FUEL_DEPOTS_ENABLED: "1" } });
    assert.ok(r.ok, JSON.stringify(r.errors));
    const packed = D.buildPayload(text, r.config.fuelDepots.window.maxClientPayloadBytes, PART_NAMES);
    assert.strictEqual(packed.ok, true, JSON.stringify(packed));
  });

  test("fuel-client-redelivery: two deliveries give one menu entry and one Neocom button, a foreign wrapper keeps "
    + "its entry", () => {
    const out = runHarness([
      "o1 = deliver()",
      "below = MenuSvc.CelestialMenu",
      "def foreign(self, itemID, *a, **k):",
      "    r = below(self, itemID, *a, **k)",
      "    r.append(['Foreign', None, ()])",
      "    return r",
      "MenuSvc.CelestialMenu = foreign",
      "o2 = deliver()",
      "r = menu(1007, 1246)",
      "o3 = deliver()",
      "r3 = menu(1007, 1246)",
      "out = {'entries': [len(entries(r)), len(entries(r3))], 'foreign': len([e for e in r3 if e and e[0] == 'Foreign']),",
      "    'log': log, 'old': [o1.cur(), o2.cur(), o3.cur()], 'button': getattr(TABLE.get('lneFuel'), '_lne_fuel', False),",
      "    'ready': prints.count('LNE_FUEL_UI:READY')}",
    ].join("\n"));
    if (out === null) return;
    assert.deepStrictEqual(out.entries, [1, 1]);
    assert.strictEqual(out.foreign, 1);
    assert.deepStrictEqual(out.log, ["reg", "unreg", "reg", "unreg", "reg"]);
    assert.deepStrictEqual(out.old, [false, false, true]);
    assert.strictEqual(out.button, true);
    assert.strictEqual(out.ready, 3);
  });

  test("fuel-client-neocom-watch: a reset extension list gets the button back once, a present button is left alone "
    + "and the watch ends on a generation change", () => {
    const out = runHarness([
      "o = deliver()",
      "sleeps = []",
      "def tick(self, ms):",
      "    sleeps.append(ms)",
      "    if len(sleeps) == 1:",
      "        del NEO_SVC._fixedButtonExtensions[:]",
      "    if len(sleeps) == 4:",
      "        o.gen += 1",
      "Sync.SleepWallclock = tick",
      "o.neocom_watch(o.gen)",
      "out = {'log': log, 'exts': len(NEO_SVC._fixedButtonExtensions), 'sleeps': len(sleeps),",
      "    'reinstall': prints.count('LNE_FUEL_UI:NEOCOM:REINSTALL'),",
      "    'button': getattr(TABLE.get('lneFuel'), '_lne_fuel', False)}",
    ].join("\n"));
    if (out === null) return;
    assert.deepStrictEqual(out, { log: ["reg", "reg"], exts: 1, sleeps: 4, reinstall: 1, button: true });
  });

  test("fuel-client-menu-range: a depot ball gets the entry, a rock does not, the entry asks GetView for the item, "
    + "buy buttons out of range are disabled and send no Quote", () => {
    const out = runHarness([
      "o = deliver()",
      "World.view = view(50000)",
      "World.dist = 50000",
      "r1 = menu(1007, 1246)",
      "r2 = menu(555, 450)",
      "entries(r1)[0][1]()",
      "drain()",
      "buys = button(o, 'Buy') + button(o, 'Buy to full')",
      "for b in buys:",
      "    b.kw['func']()",
      "    drain()",
      "out = {'depot': len(entries(r1)), 'rock': len(entries(r2)), 'getView': rpc('GetView'),",
      "    'disabled': [b.disabled for b in buys], 'quote': len(rpc('Quote')),",
      "    'far': len([c for c in walk(o.panel.body) if 'Fly within' in str(c.kw.get('text'))])}",
    ].join("\n"));
    if (out === null) return;
    assert.strictEqual(out.depot, 1);
    assert.strictEqual(out.rock, 0);
    assert.deepStrictEqual(out.getView, [["GetView", 1007]]);
    assert.deepStrictEqual(out.disabled, [true, true]);
    assert.strictEqual(out.quote, 0);
    assert.strictEqual(out.far, 1);
  });

  test("fuel-client-buy: Quote then Confirm, a second confirm while pending sends nothing, the DONE push shows a "
    + "toast and reads the view once", () => {
    const out = runHarness([
      "o = deliver()",
      "World.view = view(500)",
      "World.dist = 500",
      "o.neocom_click()",
      "drain()",
      "press(o, 'Buy to full')",
      "quote = rpc('Quote')",
      "press(o, 'Confirm')",
      "first = len(rpc('Confirm'))",
      "again = o.panel.confirm()",
      "drain()",
      "views = len(rpc('GetView'))",
      "o.OnLneFuelChanged({'v': 1, 'saleId': 'S1', 'depotId': 7, 'state': 'DONE'})",
      "drain()",
      "out = {'quote': quote, 'confirm': [first, len(rpc('Confirm')), again], 'said': said,",
      "    'views': len(rpc('GetView')) - views, 'buy': o.panel.buy}",
    ].join("\n"));
    if (out === null) return;
    assert.deepStrictEqual(out.quote, [["Quote", 7, 0]]);
    assert.deepStrictEqual(out.confirm, [1, 1, false]);
    assert.deepStrictEqual(out.said, ["Fuel stations: Bought 40 Helium Isotopes"]);
    assert.strictEqual(out.views, 1);
    assert.strictEqual(out.buy, null);
  });

  test("fuel-client-character-change: a new character under a foreign wrapper keeps one menu entry", () => {
    const out = runHarness([
      "o = deliver()",
      "below = MenuSvc.CelestialMenu",
      "def foreign(self, itemID, *a, **k):",
      "    r = below(self, itemID, *a, **k)",
      "    r.append(['Foreign', None, ()])",
      "    return r",
      "MenuSvc.CelestialMenu = foreign",
      "CTX['session'].charid = 10",
      "o.OnSessionChanged()",
      "drain()",
      "r = menu(1007, 1246)",
      "out = {'entries': len(entries(r)), 'foreign': len([e for e in r if e and e[0] == 'Foreign']),",
      "    'ready': prints.count('LNE_FUEL_UI:READY')}",
    ].join("\n"));
    if (out === null) return;
    assert.deepStrictEqual(out, { entries: 1, foreign: 1, ready: 2 });
  });

  test("fuel-client-push-role: the buyer gets Bought after closing the window and a cancel notice, the owner gets "
    + "the sold notice", () => {
    const out = runHarness([
      "o = deliver()",
      "World.view = view(500)",
      "World.dist = 500",
      "o.neocom_click()",
      "drain()",
      "press(o, 'Buy to full')",
      "press(o, 'Confirm')",
      "o.panel.close('player')",
      "o.OnLneFuelChanged({'v': 1, 'saleId': 'S1', 'depotId': 7, 'state': 'DONE', 'units': 35, 'role': 'buyer'})",
      "drain()",
      "o.OnLneFuelChanged({'v': 1, 'saleId': 'S2', 'depotId': 7, 'state': 'CANCELLED', 'units': 5, 'role': 'buyer'})",
      "drain()",
      "o.OnLneFuelChanged({'v': 1, 'saleId': 'S3', 'depotId': 9, 'state': 'DONE', 'units': 5, 'role': 'owner'})",
      "drain()",
      "out = {'said': said}",
    ].join("\n"));
    if (out === null) return;
    assert.deepStrictEqual(out.said, ["Fuel stations: Bought 35 Helium Isotopes", "Fuel stations: Purchase cancelled",
      "Fuel stations: Fuel sold at your station"]);
  });

  test("fuel-client-mine-stations: stations without a sale show system and jumps, Set destination routes to the "
    + "station system, Open sale only for the one here and in range", () => {
    const out = runHarness([
      "waypoints = []",
      "class Star(object):",
      "    def SetWaypoint(self, sid, clearOtherWaypoints=False):",
      "        waypoints.append([sid, clearOtherWaypoints])",
      "base = SM.GetService",
      "SM.GetService = lambda self, n: Star() if n == 'starmap' else base(self, n)",
      "ANSWERS['OpenSale'] = lambda *a: {'ok': True, 'v': 1, 'depotId': 9, 'duplicate': False}",
      "o = deliver()",
      "v = view(500)",
      "row = {'depotId': 0, 'state': '', 'stockUnits': 40, 'active': 1, 'reinforced': 0, 'recent': []}",
      "v['mine'] = [dict(row, itemId=2001, systemId=30000142, jumps=0),",
      "    dict(row, itemId=2002, systemId=30000144, jumps=3, reinforced=1)]",
      "World.view = v",
      "World.dist = 500",
      "o.neocom_click()",
      "drain()",
      "o.panel.tab_click('mine')",
      "drain()",
      "texts = [str(c.kw.get('text')) for c in walk(o.panel.body)]",
      "routes = button(o, 'Set destination')",
      "routes[1].kw['func']()",
      "opens = button(o, 'Open sale')",
      "disabled = [b.disabled for b in opens]",
      "press(o, 'Open sale')",
      "sent = rpc('OpenSale')",
      "World.view = dict(v, docked=1, depots=[], ship=None)",
      "o.panel.tab_click(None)",
      "drain()",
      "button(o, 'Set destination')[0].kw['func']()",
      "out = {'lines': [t for t in texts if t.startswith('3000014') and ' - ' in t], 'routes': len(routes),",
      "    'way': waypoints, 'open': disabled, 'sent': sent,",
      "    'docked': [b.disabled for b in button(o, 'Open sale')]}",
    ].join("\n"));
    if (out === null) return;
    assert.deepStrictEqual(out.docked, [true], "docked: Open sale is shown disabled");
    assert.deepStrictEqual(out.lines.slice(-2), ["30000142 - here - no sale", "30000144 - 3 j - reinforced"]);
    assert.strictEqual(out.routes, 2);
    assert.deepStrictEqual(out.way, [[30000144, true], [30000142, true]]);
    assert.deepStrictEqual(out.open, [false]);
    assert.deepStrictEqual(out.sent, [["OpenSale", 2001, 1]]);
  });
};
