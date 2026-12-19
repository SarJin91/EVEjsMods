import __builtin__
import hashlib
import json
import sys
import types

OWNER_KEY = '_evejs_outlands_client'
PKG = 'eve.client.script.ui.shared.mapView.'
SCALE = 1.5e-13
COLOR = (0.5, 0.6, 0.7, 1.0)
CHAIN = range(30000001, 30000009)
UNREACHABLE = 2147483647
EVENTS = []
HERE, FAR, NEXT, NEW = 30000003, 30002000, 30002001, 30000006
DESTINATIONS = {
    'logoff': ([], [NEW], 'logoff'),
    'reset': ([], [NEW], 'ProcessSessionReset'),
    'shutdown': ([], [NEW], 'ProcessShutdown'),
    'disconnect': ([], [NEW], 'OnDisconnect'),
    'replaced': ([HERE, FAR, NEXT], [NEW], 'logoff'),
    'added': ([FAR], [FAR, NEW], 'logoff'),
    'kept': ([FAR, NEXT], [FAR, NEXT], 'logoff'),
    'reached': ([FAR, NEXT], [NEXT], 'logoff'),
    'other': ([], [NEW], 'other'),
}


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


class Thing(object):
    def __init__(self, **attrs):
        self.__dict__.update(attrs)


class Synchro(object):
    @staticmethod
    def SleepWallclock(ms):
        pass


class Container(object):
    def __init__(self, rows):
        self.rows = rows

    def __getitem__(self, key):
        return self.rows[key]

    def get(self, key, default=None):
        return self.rows.get(key, default)

    Get = get

    def iteritems(self):
        return self.rows.iteritems()


class Config(object):
    def __init__(self):
        self._mapSystemCache = None
        self.native = Container(dict((system, Thing(securityStatus=0.9, pseudoSecurity=0.9, factionID=500001,
                                                    constellationID=20000001)) for system in CHAIN))
        self.mapJumpCache = []
        for i, (a, b) in enumerate(zip(CHAIN, CHAIN[1:])):
            self.mapJumpCache.append(Thing(stargateID=50000000 + i * 2, fromSystemID=a, toSystemID=b))
            self.mapJumpCache.append(Thing(stargateID=50000001 + i * 2, fromSystemID=b, toSystemID=a))

    @property
    def mapSystemCache(self):
        if not self._mapSystemCache:
            self._mapSystemCache = self.native
        return self._mapSystemCache


class MapSvc(object):
    def __init__(self, cfg):
        self.cfg = cfg
        self.securityInfo = None

    def GetSystemSecurityValue(self, system):
        if self.securityInfo is None:
            self.securityInfo = dict((key, item.pseudoSecurity) for key, item in self.cfg.mapSystemCache.iteritems())
        return self.securityInfo.get(system, 0.0)


class SecuritySvc(object):
    def __init__(self, cfg):
        self.cfg = cfg

    def get_modified_security_level(self, system):
        return self.cfg.mapSystemCache[system].pseudoSecurity


class ClientPathfinderService(object):
    _PATHFINDER_IGNORED_GATES = ()

    def __init__(self, cfg):
        self.cfg = cfg
        self.initialized = True
        self.lastJumpGatesLoaded = {}
        self.ForceUpdatePathfinderCore()

    def GetJumpGateTuple(self, available):
        return [(key[0], key[1], value) for key, value in available.iteritems()]

    def ForceUpdatePathfinderCore(self):
        links = {}
        for jump in self.cfg.mapJumpCache:
            if jump.stargateID not in ClientPathfinderService._PATHFINDER_IGNORED_GATES:
                links.setdefault(jump.fromSystemID, set()).add(jump.toSystemID)
        for row in self.GetJumpGateTuple(self.lastJumpGatesLoaded):
            links.setdefault(row[0], set()).add(row[1])
        self.links = links

    def GetPathBetween(self, start, end):
        found, queue = {start: [start]}, [start]
        for system in queue:
            for other in sorted(self.links.get(system, ())):
                if other not in found:
                    found[other] = found[system] + [other]
                    queue.append(other)
        return found.get(end)

    def GetJumpCount(self, start, end):
        path = self.GetPathBetween(start, end)
        return len(path) - 1 if path else UNREACHABLE


class MapData(object):
    def __init__(self):
        self.mapJumps = None
        self.systems = dict((system, Thing(mapPosition=((system - 30000000) * 100.0, 0.0, 0.0),
                                           constellationID=20000001 if system < 30000005 else 20000002,
                                           regionID=10000001)) for system in CHAIN)
        self.constellations = dict((key, Thing(mapPosition=(1.0, 2.0, 3.0))) for key in (20000001, 20000002))
        self.regions = {10000001: Thing(mapPosition=(4.0, 5.0, 6.0))}

    def GetKnownUniverseSolarSystems(self):
        return self.systems

    def GetKnownUniverseConstellations(self):
        return self.constellations

    def GetKnownUniverseRegions(self):
        return self.regions

    def IterateJumps(self):
        if self.mapJumps is None:
            self.mapJumps = [self.PrimeJumpData(a, b, 0) for a, b in zip(CHAIN, CHAIN[1:])]
        for jump in self.mapJumps:
            yield jump

    def PrimeJumpData(self, a, b, kind, colorFrom=None, colorTo=None):
        return Thing(fromSolarSystemID=a, toSolarSystemID=b, jumpType=kind)


class Overrider(object):
    def GetOverridenCoordinates(self, system):
        return (1.0, 2.0)

    def GetOverridenCoordinatesForRegion(self, region):
        return (3.0, 4.0)


class MapViewWorld(object):
    def _GetModifiedStarColor(self, solarSystemID, boldSystemIDs, spriteMode):
        return COLOR


NATIVE_COLOR = MapViewWorld.__dict__['_GetModifiedStarColor']


class Session(object):
    charid = 1
    solarsystemid2 = 30000003


class Remote(object):
    def __init__(self, reply):
        self.reply = reply
        self.slices = 0
        self.reports = []

    def GetKnownSystems(self):
        return {'ok': True, 'systems': CHAIN, 'current': 30000003}

    def GetRingGalaxyProbe(self):
        self.slices += 1
        return self.reply

    def ReportRingGalaxyProbe(self, text):
        self.reports.append(text)


class Starmap(object):
    updates = 0

    def __init__(self):
        self.waypoints = []
        self.writes = []
        self.saved = None

    def UpdateRoute(self):
        Starmap.updates += 1

    def GetWaypoints(self):
        return self.waypoints

    def SetWaypoints(self, waypoints):
        self.waypoints = waypoints
        self.writes.append(list(waypoints))
        self.UpdateRoute()

    def WriteToDiskImmediate(self):
        self.saved = list(self.waypoints)

    def GetDestinationPath(self):
        return []


class SM(object):
    def __init__(self, reply, cfg):
        self.remote = Remote(reply)
        self.listeners = []
        self.services = {'map': MapSvc(cfg), 'securitySvc': SecuritySvc(cfg), 'starmap': Starmap(),
                         'clientPathfinderService': ClientPathfinderService(cfg)}

    def RemoteSvc(self, name):
        return self.remote

    def GetService(self, name):
        return self.services[name]

    def ScatterEvent(self, name):
        EVENTS.append(name)

    def IsServiceRunning(self, name):
        return False

    def RegisterForNotifyEvent(self, owner, event):
        self.listeners.append((owner, event))

    def UnregisterForNotifyEvent(self, owner, event):
        self.listeners.remove((owner, event))

    def ChainEvent(self, name):
        for owner, event in list(self.listeners):
            if event == name:
                getattr(owner, event)()


class World(object):
    def __init__(self, reply):
        self.cfg = cfg = Config()
        self.sm = SM(reply, cfg)
        self.data = MapData()
        self.overrider = Overrider()
        self.session = Session()
        fake(PKG + 'mapViewWorld', MapViewWorld=MapViewWorld)
        fake(PKG + 'mapViewData', mapViewData=self.data)
        fake(PKG + 'mapViewConst', UNIVERSE_SCALE=SCALE)
        fake(PKG + 'settings', classic_map_enabled_setting=Thing(is_enabled=lambda: False))
        fake('eveuniverse.security',
             get_solar_system_security_level=lambda system: cfg.mapSystemCache[system].securityStatus)
        fake('evemap.map2d.coordinateOverrideController',
             get_coordinate_overrider_controller=lambda: self.overrider)
        fake('eve.client.script.util.clientPathfinderService', ClientPathfinderService=ClientPathfinderService)
        fake('eve.client.script.ui.shared.maps.mapcommon', SOLARSYSTEM_JUMP=0)

    def deliver(self, source):
        finger = hashlib.sha256(NATIVE_COLOR.__code__.co_code).hexdigest()[:8]
        source = source.replace("('9ec0a930',)", "('%s',)" % finger)
        scope = {'__builtins__': __builtins__, '_ol_context': {'sm': self.sm, 'session': self.session, 'cfg': self.cfg,
                                                               'settings': Thing(char=self.sm.services['starmap']),
                                                               'boot': Thing(build=3724492)}}
        exec(compile(source, 'outlands.py', 'exec'), scope)
        return getattr(__builtin__, OWNER_KEY)

    def state(self):
        cfg, finder = self.cfg, self.sm.services['clientPathfinderService']
        systems = (30000002, 30000004, 30000005, 30000006)
        here = cfg.mapSystemCache[30000005]
        return {
            'cache': [cfg._mapSystemCache is cfg.native, here.securityStatus, here.pseudoSecurity, here.factionID,
                      here.constellationID, len(list(cfg.mapSystemCache.iteritems()))],
            'security': [self.sm.services['map'].GetSystemSecurityValue(system) for system in systems],
            'positions': [list(self.data.systems[system].mapPosition) for system in systems],
            'groups': [[round(part, 1) for part in item.mapPosition]
                       for item in (self.data.constellations[20000001], self.data.regions[10000001])],
            'flat': [[int(round(part * SCALE)) for part in self.overrider.GetOverridenCoordinates(system)]
                     for system in systems[:2]],
            'jumps': [finder.GetJumpCount(30000003, system) for system in systems],
            'lines': sorted([[jump.fromSolarSystemID, jump.toSolarSystemID] for jump in self.data.IterateJumps()]),
            'colors': [list(MapViewWorld()._GetModifiedStarColor(system, (), 0)) for system in (30000002, 30000007)],
            'wrapped': [sorted(self.overrider.__dict__), 'GetJumpGateTuple' in finder.__dict__,
                        len(ClientPathfinderService._PATHFINDER_IGNORED_GATES)],
        }


class Capture(object):
    def __init__(self):
        self.lines = []

    def write(self, text):
        self.lines.extend([line for line in text.split('\n') if line])


def run(source, reply, action, *args):
    world = World(reply)
    before = world.state()
    capture, real = Capture(), sys.stdout
    sys.stdout = capture
    try:
        out = action(world, source, *args)
    finally:
        sys.stdout = real
        sys.stderr.write('\n'.join(capture.lines) + '\n')
    lines = [line for line in capture.lines if line.startswith('RING_GALAXY')]
    return dict(out, lines=lines, reports=world.sm.remote.reports, slices=world.sm.remote.slices,
                restored=world.state() == before)


def probe(world, source):
    owner = world.deliver(source)
    during = world.state()
    owner.OnDisconnect()
    return {'during': during, 'events': len(EVENTS), 'routes': Starmap.updates}


def relog(world, source):
    owner = world.deliver(source)
    first = world.state()
    world.session.charid = None
    owner.OnSessionChanged(False, world.session, {'charid': (1, None)})
    out = world.cfg._mapSystemCache is world.cfg.native and world.state()['wrapped'] == [[], False, 0]
    world.session.charid = 2
    owner.OnSessionChanged(False, world.session, {'charid': (None, 2)})
    again = world.state() == first
    owner.OnDisconnect()
    return {'out': out, 'again': again}


def destination(world, source, before, during, end):
    starmap = world.sm.services['starmap']
    starmap.waypoints = list(before)
    owner = world.deliver(source)
    events = sorted([event for listener, event in world.sm.listeners])
    starmap.waypoints[:] = during
    if end in ('logoff', 'other'):
        world.session.charid = None if end == 'logoff' else 2
        owner.OnSessionChanged(False, world.session, {'charid': (1, world.session.charid)})
    elif end != 'OnDisconnect':
        world.sm.ChainEvent(end)
    else:
        owner.OnDisconnect()
    out = [list(starmap.waypoints), len(starmap.writes), starmap.saved]
    owner.OnDisconnect()
    return {'out': out, 'again': len(starmap.writes) - out[1], 'events': events, 'left': len(world.sm.listeners)}


def broken(world, source):
    sys.modules.pop(PKG + 'mapViewData')
    owner = world.deliver(source)
    owner.OnDisconnect()
    return {}


def main():
    source, plain = [open(path).read() for path in sys.argv[1:3]]
    reply = json.load(open(sys.argv[3]))
    refused = {'ok': False, 'reason': 'UNAVAILABLE'}
    print('RESULT:' + json.dumps({
        'probe': run(source, reply, probe),
        'relog': run(source, reply, relog),
        'broken': run(source, reply, broken),
        'refused': run(source, refused, probe),
        'off': run(plain, reply, probe),
        'destinations': dict((name, run(source, reply, destination, *args)) for name, args in DESTINATIONS.items()),
        'destinationOff': run(plain, reply, destination, [FAR], [NEW], 'OnDisconnect'),
    }))


fake('uthread', new=lambda fn, *args: fn(*args))
fake('blue', pyos=Thing(synchro=Synchro))
main()
