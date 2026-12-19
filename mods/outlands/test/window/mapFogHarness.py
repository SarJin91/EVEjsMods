import __builtin__
import hashlib
import json
import sys
import types

OWNER_KEY = '_evejs_outlands_client'
PKG = 'eve.client.script.ui.shared.mapView.'
COLOR = (0.5, 0.6, 0.7, 1.0)
CALLS = []
SLEEPS = []
WAITING = []
ASLEEP = [0, 0]
DRAWN = []
ROUTE = []


def fake(name, **attrs):
    parts = name.split('.')
    for i in range(1, len(parts)):
        parent = '.'.join(parts[:i])
        if not isinstance(sys.modules.get(parent), types.ModuleType):
            sys.modules[parent] = types.ModuleType(parent)
    module = types.ModuleType(name)
    module.__dict__.update(attrs)
    sys.modules[name] = module
    return module


class Synchro(object):
    @staticmethod
    def SleepWallclock(ms):
        SLEEPS.append(ms)
        ASLEEP[0] += 1
        ASLEEP[1] = max(ASLEEP)
        while WAITING:
            WAITING.pop(0)()
        ASLEEP[0] -= 1


class Pyos(object):
    synchro = Synchro


class MapView(object):
    def UpdateLineColorAndWidth(self, lineID, lineAlphaByLineID, opacityDefault, opacityRegionDefault):
        CALLS.append('lines')
        DRAWN.append([lineID, lineAlphaByLineID.get(lineID), opacityDefault, opacityRegionDefault])


class MapViewFiltered(MapView):
    def GetExtraMouseOverInfoForItemID(self, itemID):
        CALLS.append('mouse')
        return 'extra %d' % itemID

    def GetStarColor(self, solarSystemID):
        return (0.9, 0.9, 0.9)


class MapViewWorld(MapViewFiltered):
    def __init__(self):
        self.updates = 0
        self.refreshed = 0
        self.colors = {}
        self.jumpLineInfoByLineID = {}

    def _GetModifiedStarColor(self, solarSystemID, boldSystemIDs, spriteMode):
        CALLS.append('color')
        return self.colors.get(solarSystemID, COLOR)

    def UpdateMapViewColorMode(self):
        self.updates += 1

    def RefreshLines(self):
        self.refreshed += 1


class Row(object):
    def __init__(self, itemID, groupID):
        self.itemID = itemID
        self.groupID = groupID


class Line(object):
    def __init__(self, a, b):
        self.fromSolarSystemID = a
        self.toSolarSystemID = b


class Bare(object):
    def __init__(self, itemID):
        self.itemID = itemID


class SystemMapSvc(object):
    name = 'systemmap'

    def __init__(self, groups=(6, 7, 8, 10)):
        self.groups = groups

    def GetSolarsystemData(self, solarsystemID=0):
        return [Row(solarsystemID + i, group) if group else Bare(solarsystemID + i)
                for i, group in enumerate(self.groups)]


class SystemMapHandler(object):
    def __init__(self, solarsystemID):
        self.solarsystemID = solarsystemID
        self.systemMapSvc = SystemMapSvc()

    def LoadSolarSystemMap(self):
        CALLS.append('system')
        self.drawn = [getattr(row, 'groupID', None) for row in self.systemMapSvc.GetSolarsystemData(self.solarsystemID)]

    def LoadCelestials(self):
        CALLS.append('celestials')

    def LoadMarkers(self):
        return [row.groupID for row in self.systemMapSvc.GetSolarsystemData(self.solarsystemID)]


class MarkerLabelSolarSystem(object):
    def __init__(self, system):
        self.markerID = system
        self.itemID = system
        self.updates = 0

    def GetLabelText(self):
        CALLS.append('label')
        return 'System %d' % self.markerID

    def UpdateLabelText(self):
        self.updates += 1

    def LoadTooltipPanel(self, tooltipPanel):
        CALLS.append('tooltip')
        tooltipPanel.append(self.itemID)


PATCHED = ((MapViewWorld, '_GetModifiedStarColor', '9ec0a930'), (MarkerLabelSolarSystem, 'GetLabelText', 'a8e0f5c6'),
           (MarkerLabelSolarSystem, 'LoadTooltipPanel', '04959d97'),
           (MapViewFiltered, 'GetExtraMouseOverInfoForItemID', '16676ce5'),
           (SystemMapHandler, 'LoadSolarSystemMap', '8fd12e4a'), (SystemMapHandler, 'LoadCelestials', 'ed70017b'),
           (MapView, 'UpdateLineColorAndWidth', '42934117'))
CLASSES = (MapView, MapViewFiltered, MapViewWorld, MarkerLabelSolarSystem, SystemMapHandler)


def snapshot():
    return [sorted(cls.__dict__.items()) for cls in CLASSES]


NATIVE = snapshot()
NATIVE_METHODS = dict((name, cls.__dict__[name]) for cls, name, real in PATCHED)


def fp(cls, name):
    return hashlib.sha256(NATIVE_METHODS[name].__code__.co_code).hexdigest()[:8]


def matched(source, count=len(PATCHED)):
    for cls, name, real in PATCHED[:count]:
        line = "('%s',)" % real
        if source.count(line) != 1:
            raise ValueError(line)
        source = source.replace(line, "('%s',)" % fp(cls, name))
    return source


class Session(object):
    def __init__(self):
        self.charid = 1
        self.solarsystemid2 = 30000003


class Boot(object):
    build = 3724492


class Remote(object):
    def __init__(self, replies):
        self.replies = list(replies)
        self.calls = 0

    def GetKnownSystems(self):
        self.calls += 1
        reply = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
        if isinstance(reply, Exception):
            raise reply
        return reply


class SM(object):
    def __init__(self, replies):
        self.remote = Remote(replies)

    def RemoteSvc(self, name):
        if name != 'outlandsSvc':
            raise KeyError(name)
        return self.remote

    def GetService(self, name):
        if name != 'starmap':
            raise KeyError(name)
        return self

    def GetDestinationPath(self):
        CALLS.append('route')
        return list(ROUTE)

    def IsServiceRunning(self, name):
        return False

    def RegisterForNotifyEvent(self, owner, event):
        pass

    def UnregisterForNotifyEvent(self, owner, event):
        pass


KNOWN = {'ok': True, 'systems': [30000001, 30000002], 'current': 30000003}

fake('uthread', new=lambda fn, *args: fn(*args))
fake('blue', pyos=Pyos)
fake(PKG + 'mapView', MapView=MapView)
fake(PKG + 'mapViewFiltered', MapViewFiltered=MapViewFiltered)
fake(PKG + 'mapViewWorld', MapViewWorld=MapViewWorld)
fake(PKG + 'markers.mapMarkerSolarSystem', MarkerLabelSolarSystem=MarkerLabelSolarSystem)
fake(PKG + 'systemMapHandler', SystemMapHandler=SystemMapHandler)


class Capture(object):
    def __init__(self):
        self.lines = []

    def write(self, text):
        self.lines.extend([line for line in text.split('\n') if line])


def run(source, action, *args):
    capture = Capture()
    real = sys.stdout
    sys.stdout = capture
    try:
        result = action(source, *args)
    finally:
        sys.stdout = real
        sys.stderr.write('\n'.join(capture.lines) + '\n')
    lines = [line for line in capture.lines if line.startswith('OUTLANDS_UI:MAP_FOG')]
    return [lines] + result


def deliver(source, replies=(KNOWN,), session=None):
    sm = SM(replies)
    session = session or Session()
    scope = {'__builtins__': __builtins__, '_ol_context': {'sm': sm, 'session': session, 'boot': Boot()}}
    exec(compile(source, 'outlands.py', 'exec'), scope)
    return getattr(__builtin__, OWNER_KEY), sm.remote, session


def colors(view, systems):
    return [view._GetModifiedStarColor(system, (), 0) for system in systems]


def labels(systems):
    out = []
    for system in systems:
        marker, panel = MarkerLabelSolarSystem(system), []
        marker.LoadTooltipPanel(panel)
        out.append([marker.GetLabelText(), panel])
    return out


def dims(source):
    owner, remote, session = deliver(matched(source))
    del CALLS[:]
    view = MapViewWorld()
    view.colors[30000005] = None
    view.colors[30000006] = 'Color'
    seen = colors(view, (30000001, 30000002, 30000003, 30000004, 30000005, 30000006))
    mouse = [view.GetExtraMouseOverInfoForItemID(item) for item in (30000001, 30000004, 10000002)]
    named = labels((30000001, 30000004))
    calls = sorted(CALLS)
    owner.OnDisconnect()
    return [seen, mouse, named, calls, remote.calls, snapshot() == NATIVE]


def failopen(source, replies, charid):
    session = Session()
    session.charid = charid
    owner, remote, session = deliver(matched(source), replies, session)
    view = MapViewWorld()
    seen = colors(view, (30000001, 30000004))
    named = labels((30000004,))
    owner.OnDisconnect()
    return [seen, named, remote.calls]


def learns(source):
    owner, remote, session = deliver(matched(source), (KNOWN, {'ok': False, 'reason': 'NO_CHARACTER'}))
    view = MapViewWorld()
    before = colors(view, (30000004,))
    near, far = MarkerLabelSolarSystem(30000004), MarkerLabelSolarSystem(30000001)
    hidden = [near.GetLabelText(), far.GetLabelText()]
    session.solarsystemid2 = 30000004
    owner.OnSessionChanged(False, session, {'solarsystemid2': (30000003, 30000004)})
    jumped = [view.updates, near.updates, far.updates, remote.calls]
    session.solarsystemid2 = 30000003
    owner.OnSessionChanged(False, session, {'solarsystemid2': (30000004, 30000003)})
    after = [colors(view, (30000004, 30000007)), near.GetLabelText(), view.updates, near.updates]
    session.charid = 2
    owner.OnSessionChanged(False, session, {'charid': (1, 2)})
    switched = [owner.mapfog.known is None, remote.calls, view.updates, colors(view, (30000007,))]
    owner.OnDisconnect()
    return [before, hidden, jumped, after, switched]


def patched_methods():
    return [name for cls, name, real in PATCHED if cls.__dict__[name] is not NATIVE_METHODS[name]]


def unsupported(source):
    owner, remote, session = deliver(source)
    patched = patched_methods()
    view = MapViewWorld()
    seen = colors(view, (30000004,))
    owner.OnDisconnect()
    return [patched, seen, remote.calls, snapshot() == NATIVE]


def redeliver(source):
    deliver(matched(source))
    owner, remote, session = deliver(matched(source))
    wrapped = MapViewWorld.__dict__['_GetModifiedStarColor']
    chained = wrapped._outlands_original is NATIVE_METHODS['_GetModifiedStarColor']
    del CALLS[:]
    seen = colors(MapViewWorld(), (30000004,))
    once = list(CALLS)
    owner.OnDisconnect()
    return [chained, seen, once, snapshot() == NATIVE]


def systems(source):
    owner, remote, session = deliver(matched(source))
    out = []
    for system in (30000004, 30000001, 30000003):
        del CALLS[:]
        handler = SystemMapHandler(system)
        handler.LoadSolarSystemMap()
        handler.LoadCelestials()
        out.append([handler.drawn, handler.LoadMarkers(), sorted(CALLS)])
    hidden = SystemMapHandler(30000004)
    hidden.LoadSolarSystemMap()
    session.solarsystemid2 = 30000004
    owner.OnSessionChanged(False, session, {'solarsystemid2': (30000003, 30000004)})
    learned = hidden.LoadMarkers()
    again = SystemMapHandler(30000005)
    again.LoadSolarSystemMap()
    again.LoadSolarSystemMap()
    inner = type(again.systemMapSvc.__dict__.get('_outlands_svc')).__name__
    owner.OnDisconnect()
    return [out, learned, again.drawn, inner, again.LoadMarkers(), snapshot() == NATIVE]


def sunless(source):
    owner, remote, session = deliver(matched(source))
    out = []
    for groups in ((0, 0, 0), (7, 8), ()):
        handler = SystemMapHandler(30000004)
        handler.systemMapSvc = SystemMapSvc(groups)
        handler.LoadSolarSystemMap()
        out.append(handler.drawn)
    owner.OnDisconnect()
    return [out]


def proxy(source):
    owner, remote, session = deliver(matched(source))
    handler = SystemMapHandler(30000004)
    handler.LoadSolarSystemMap()
    svc = handler.systemMapSvc
    weak = type(svc.__dict__.get('_outlands_fog')).__name__
    handler.solarsystemID = 30000001
    moved = [row.groupID for row in svc.GetSolarsystemData()]
    handler.solarsystemID = 30000004
    stayed = [row.groupID for row in svc.GetSolarsystemData()]
    owner.OnDisconnect()
    return [weak, moved, stayed]


def rounded(rows):
    return [[round(value, 4) if isinstance(value, float) else value for value in row] for row in rows]


def lines(source):
    owner, remote, session = deliver(matched(source))
    view = MapViewWorld()
    colors(view, (30000001,))
    view.jumpLineInfoByLineID = {1: Line(30000004, 30000005), 2: Line(30000001, 30000004),
                                 3: Line(30000005, 30000006), 4: Line(30000004, 30000003)}
    alphas = {1: 0.8, 2: 0.8}
    del DRAWN[:], CALLS[:]
    for line in (1, 2, 3, 4, 9):
        view.UpdateLineColorAndWidth(line, alphas, 0.5, 0.2)
    plain = rounded(DRAWN)
    fetched = [CALLS.count('route')]
    del DRAWN[:], CALLS[:]
    ROUTE[:] = [30000003, 30000004, 30000005]
    for line in (1, 3):
        view.UpdateLineColorAndWidth(line, alphas, 0.5, 0.2)
    route = rounded(DRAWN)
    fetched.append(CALLS.count('route'))
    del DRAWN[:], ROUTE[:]
    session.solarsystemid2 = 30000005
    owner.OnSessionChanged(False, session, {'solarsystemid2': (30000003, 30000005)})
    view.UpdateLineColorAndWidth(1, alphas, 0.5, 0.2)
    learned = [view.refreshed, rounded(DRAWN)]
    owner.OnDisconnect()
    return [plain, route, learned, alphas == {1: 0.8, 2: 0.8}, snapshot() == NATIVE, fetched]


def parts(source, broken):
    owner, remote, session = deliver(matched(source).replace("('%s',)" % fp(None, broken), "('0',)"))
    patched = patched_methods()
    view = MapViewWorld()
    seen = colors(view, (30000004,))
    handler = SystemMapHandler(30000004)
    handler.LoadSolarSystemMap()
    view.jumpLineInfoByLineID = {1: Line(30000004, 30000005)}
    del DRAWN[:]
    view.UpdateLineColorAndWidth(1, {}, 0.5, 0.2)
    drawn = rounded(DRAWN)
    owner.OnDisconnect()
    return [patched, seen, handler.drawn, drawn, snapshot() == NATIVE]


def waits(source, retry):
    del SLEEPS[:]
    result = failopen(source, ({'ok': False, 'reason': 'RATE_LIMIT', 'retryMs': retry},), 1)
    return [result[-1], list(SLEEPS)]


def crowded(source):
    owner, remote, session = deliver(matched(source))
    for system in range(30000100, 30000100 + 256):
        MarkerLabelSolarSystem(system).GetLabelText()
    near = MarkerLabelSolarSystem(30000004)
    near.GetLabelText()
    session.solarsystemid2 = 30000004
    owner.OnSessionChanged(False, session, {'solarsystemid2': (30000003, 30000004)})
    kept = sorted(owner.mapfog.markers)
    owner.OnDisconnect()
    return [near.updates, kept]


def imports(source):
    saved = sys.modules.pop(PKG + 'mapViewWorld')
    try:
        owner, remote, session = deliver(matched(source))
        patched = patched_methods()
        owner.OnDisconnect()
    finally:
        sys.modules[PKG + 'mapViewWorld'] = saved
    return [patched, remote.calls, snapshot() == NATIVE]


NEAR = {'ok': True, 'systems': [30000001], 'current': 30000003, 'neighbors': [30000004, 30000005]}
NEAR_AFTER = {'ok': True, 'systems': [30000001, 30000004], 'current': 30000004, 'neighbors': [30000005, 30000008]}


def neighbors(source):
    owner, remote, session = deliver(matched(source), (NEAR, NEAR_AFTER))
    view = MapViewWorld()
    seen = colors(view, (30000001, 30000003, 30000004, 30000008))
    named = labels((30000004, 30000008))
    session.solarsystemid2 = 30000004
    owner.OnSessionChanged(False, session, {'solarsystemid2': (30000003, 30000004)})
    jumped = [remote.calls, colors(view, (30000004, 30000008, 30000005, 30000003))]
    view.jumpLineInfoByLineID = {1: Line(30000001, 30000005), 2: Line(30000005, 30000008),
                                 3: Line(30000008, 30000009)}
    del DRAWN[:]
    for line in (1, 2, 3):
        view.UpdateLineColorAndWidth(line, {}, 0.5, 0.2)
    drawn = rounded(DRAWN)
    owner.OnDisconnect()
    return [seen, named, jumped, drawn, snapshot() == NATIVE]


def no_neighbors(source):
    owner, remote, session = deliver(matched(source))
    seen = colors(MapViewWorld(), (30000004, 30000009))
    owner.OnDisconnect()
    return [seen, remote.calls]


class LimitedRemote(object):
    def __init__(self, session):
        self.session = session
        self.calls = 0
        self.visited = set()
        self.answered = None
        self.during = []

    def GetKnownSystems(self):
        self.calls += 1
        here = self.session.solarsystemid2
        self.visited.add(here)
        if self.answered == len(SLEEPS):
            return {'ok': False, 'reason': 'RATE_LIMIT', 'retryMs': 5000}
        self.answered = len(SLEEPS)
        systems = sorted(self.visited)
        while self.during:
            self.during.pop(0)()
        return {'ok': True, 'systems': systems, 'current': here, 'neighbors': [here + 1]}


def jumps(source, during, waiting, relog=False):
    del SLEEPS[:], WAITING[:]
    ASLEEP[:] = [0, 0]
    session, sm = Session(), SM((KNOWN,))
    remote = sm.remote = LimitedRemote(session)

    def jump(system):
        session.solarsystemid2 = system
        getattr(__builtin__, OWNER_KEY).OnSessionChanged(False, session, {})

    def switch():
        session.charid = 2
        jump(30000020)
    remote.during = [lambda system=system: jump(system) for system in during]
    scope = {'__builtins__': __builtins__, '_ol_context': {'sm': sm, 'session': session, 'boot': Boot()}}
    exec(compile(matched(source), 'outlands.py', 'exec'), scope)
    owner = getattr(__builtin__, OWNER_KEY)
    if waiting:
        WAITING[:] = [lambda system=system: jump(system) for system in waiting[1:]] + ([switch] if relog else [])
        jump(waiting[0])
    result = [sorted(owner.mapfog.near), remote.calls, len(SLEEPS), ASLEEP[1]]
    owner.OnDisconnect()
    return result


def always_limited(source):
    owner, remote, session = deliver(matched(source), (NEAR, {'ok': False, 'reason': 'RATE_LIMIT', 'retryMs': 10}))
    session.solarsystemid2 = 30000004
    WAITING[:] = [lambda: owner.mapfog.note_system(30000005)]
    owner.OnSessionChanged(False, session, {'solarsystemid2': (30000003, 30000004)})
    calls = remote.calls
    owner.OnSessionChanged(False, session, {'stationid': (None, 1)})
    owner.OnDisconnect()
    return [calls, remote.calls]


def main():
    dim, hide, off, near = [open(path).read() for path in sys.argv[1:5]]
    out = {
        'dims': run(dim, dims),
        'hide': run(hide, dims),
        'failed': run(dim, failopen, ({'ok': False, 'reason': 'READ_FAILED'},), 1),
        'limited': run(dim, failopen, ({'ok': False, 'reason': 'RATE_LIMIT', 'retryMs': 10},), 1),
        'thrown': run(dim, failopen, (ValueError('boom'),), 1),
        'nochar': run(dim, failopen, (KNOWN,), None),
        'learns': run(dim, learns),
        'unsupported': run(dim, unsupported),
        'colorOnly': run(matched(dim, 1), unsupported),
        'labelOnly': run(matched(dim).replace("('%s',)" % fp(MapViewWorld, '_GetModifiedStarColor'), "('0',)"),
                         unsupported),
        'redeliver': run(dim, redeliver),
        'off': run(matched(off), unsupported),
        'systems': run(dim, systems),
        'sunless': run(dim, sunless),
        'proxy': run(dim, proxy),
        'lines': run(dim, lines),
        'noSystem': run(dim, parts, 'LoadSolarSystemMap'),
        'noLines': run(dim, parts, 'UpdateLineColorAndWidth'),
        'waitShort': run(dim, waits, 10),
        'waitServer': run(dim, waits, 5000),
        'waitCapped': run(dim, waits, 120000),
        'crowded': run(dim, crowded),
        'imports': run(dim, imports),
        'neighbors': run(near, neighbors),
        'noNeighbors': run(near, no_neighbors),
        'quickJumps': run(near, jumps, (), (30000010, 30000011, 30000012)),
        'loginJump': run(near, jumps, (30000010,), ()),
        'relogWaiting': run(near, jumps, (), (30000010, 30000011), True),
        'alwaysLimited': run(near, always_limited),
    }
    print('RESULT:' + json.dumps(out))


main()
