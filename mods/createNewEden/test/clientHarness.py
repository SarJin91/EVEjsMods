import __builtin__
import json
import sys
import types

OWNER_KEY = '_evejs_create_new_eden_client'
UNREACHABLE = 2147483647
PATHFINDER = 'eve.client.script.util.clientPathfinderService'
MAP_VIEW = 'eve.client.script.ui.shared.mapView.'
MAP_COMMON = 'eve.client.script.ui.shared.maps.mapcommon'
MAP_2D = 'evemap.map2d.coordinateOverrideController'
MAP_WINDOW = 'eve.client.script.ui.shared.maps.browserwindow'
NAME_SEARCH = 'eveui.autocomplete.location.provider'
SKY_BOX = 'evegraphics.skyBoxEffects.skyBoxEffectManager'
WORMHOLE_REGION_MIN = 11000000
WORMHOLE_HOME = (11000001, 21000001)
TASKS = []
SLEEP = [lambda: None]
PRIME = [None]


def fake(name, **attrs):
    parts = name.split('.')
    for i in range(1, len(parts)):
        parent = '.'.join(parts[:i])
        if not isinstance(sys.modules.get(parent), types.ModuleType):
            sys.modules[parent] = types.ModuleType(parent)
    module = types.ModuleType(name)
    module.__dict__.update(attrs)
    sys.modules[name] = module


def drain():
    while TASKS:
        fn, args = TASKS.pop(0)
        fn(*args)


class Thing(object):
    def __init__(self, **attrs):
        self.__dict__.update(attrs)


class Point(object):
    def __init__(self, x, y, z):
        self.x, self.y, self.z = x, y, z

    def __iter__(self):
        return iter((self.x, self.y, self.z))


class DBRow(object):
    def __init__(self, descriptor, values):
        assert len(descriptor) == len(values)
        for key, value in zip(descriptor, values):
            setattr(self, key, value)

    @property
    def name(self):
        return self.locationName


class Table(object):
    def __init__(self, rows):
        self.rows = rows

    def __getitem__(self, key):
        return self.rows[key]

    def __contains__(self, key):
        return key in self.rows

    def __len__(self):
        return len(self.rows)

    def get(self, key, default=None):
        return self.rows.get(key, default)

    def iteritems(self):
        return self.rows.iteritems()

    def iterkeys(self):
        return self.rows.iterkeys()

    def keys(self):
        return self.rows.keys()


class Locations(object):
    def __init__(self, native):
        self.data = {}
        self.native = native

    def Get(self, key):
        return self.data.get(key) or self.native[key]


class Config(object):
    def __init__(self, data):
        self.descriptor = ('locationID', 'locationName', 'solarSystemID', 'x', 'y', 'z', 'locationNameID')
        self.names = dict((row[0], row[1]) for row in data['systems'])
        self.gates = dict((jump[0], Thing(name='Stargate (%s)' % self.names.get(jump[2], '?'))) for jump in data['jumps'])
        near, gates = {}, {}
        known = set([row[0] for row in data['systems']] + data['wormholes'])
        for gate, start, end, partner in data['jumps']:
            if end in known:
                near.setdefault(start, []).append(Thing(solarSystemID=end, jumpType=1))
            gates.setdefault(start, {})[gate] = Thing(destination=partner, position=Point(gate % 1000, 0.0, 0.0))
        rows = dict((row[0], Thing(
            center=Point(*row[2]), securityStatus=row[3], pseudoSecurity=row[3], factionID=row[4], regionID=row[5],
            constellationID=row[6], neighbours=near.get(row[0], []))) for row in data['systems'])
        rows.update((system, Thing(
            center=Point(float(system % 100), 0.0, 0.0), securityStatus=-1.0, pseudoSecurity=-1.0, factionID=None,
            regionID=WORMHOLE_HOME[0], constellationID=WORMHOLE_HOME[1], neighbours=near.get(system, [])))
            for system in data['wormholes'])
        self.systems = Table(rows)
        self.content = Table(dict((system, Thing(stargates=Table(rows))) for system, rows in gates.items()))
        self.mapJumpCache = [Thing(stargateID=jump[0], fromSystemID=jump[1], toSystemID=jump[2]) for jump in data['jumps']]
        self.mapFactionsOwningSolarSystems = [500001, 500099]
        self.regions, self.constellations = self.groups(data, near)
        self._mapRegionCache = None
        self._mapConstellationCache = None
        self._mapSystemCache = None
        self._mapSolarSystemContentCache = None
        self._map_stargate_id_mapping = None
        self.LoadEveLocations()

    def LoadEveLocations(self):
        """Like the client: a new table from all three caches, gate names come from the server later."""
        locations = Locations(self.gates)
        for table in (self.mapRegionCache, self.mapConstellationCache):
            for key, row in table.iteritems():
                locations.data[key] = DBRow(self.descriptor, [key, 'Group %d' % key, None] + list(row.center) + [key])
        for key, row in self.mapSystemCache.iteritems():
            locations.data[key] = DBRow(self.descriptor, [key, self.names.get(key, 'J%d' % key), key] + list(row.center)
                                        + [key])
        if PRIME[0]:
            wait, PRIME[0] = PRIME[0], None
            wait()
        self.evelocations = locations

    def groups(self, data, near):
        homes = dict((row[0], row[5:7]) for row in data['systems'])
        homes.update(dict((system, WORMHOLE_HOME) for system in data['wormholes']))
        tables = []
        for level in (0, 1):
            rows = {}
            for system, home in sorted(homes.items()):
                row = rows.setdefault(home[level], Thing(
                    nameID=home[level], regionID=home[0], center=Point(5.0, 6.0, 7.0), solarSystemIDs=[], neighbours=[],
                    constellationIDs=[], factionID=500001))
                row.solarSystemIDs.append(system)
                if home[1] not in row.constellationIDs:
                    row.constellationIDs.append(home[1])
                for other in near.get(system, []):
                    beside = homes[other.solarSystemID][level]
                    if beside != home[level] and beside not in row.neighbours:
                        row.neighbours.append(beside)
            tables.append(Table(rows))
        return tables

    def GetLocationRowDescriptor(self):
        return self.descriptor

    @property
    def mapRegionCache(self):
        if not self._mapRegionCache:
            self._mapRegionCache = self.regions
        return self._mapRegionCache

    @property
    def mapConstellationCache(self):
        if not self._mapConstellationCache:
            self._mapConstellationCache = self.constellations
        return self._mapConstellationCache

    @property
    def mapSystemCache(self):
        if self._mapSystemCache is None:
            self._mapSystemCache = self.systems
        return self._mapSystemCache

    @property
    def mapSolarSystemContentCache(self):
        if self._mapSolarSystemContentCache is None:
            self._mapSolarSystemContentCache = self.content
        return self._mapSolarSystemContentCache

    @property
    def mapStargateIdMappingCache(self):
        if self._map_stargate_id_mapping is None:
            self._map_stargate_id_mapping = {}
            for system, item in self.mapSolarSystemContentCache.iteritems():
                for gate, row in item.stargates.iteritems():
                    self._map_stargate_id_mapping[gate] = row.destination
                    self._map_stargate_id_mapping[row.destination] = gate
        return self._map_stargate_id_mapping


class FlatAtlas(object):
    """What the functions behind the 2D map window read for its panels."""
    def __init__(self, cfg):
        self.cfg = cfg

    def universe(self):
        rows = [(key, row) for key, row in self.cfg.mapRegionCache.iteritems() if key <= WORMHOLE_REGION_MIN]
        return dict((key, list(row.center)) for key, row in rows), [other for key, row in rows for other in row.neighbours]

    def region(self, key):
        region, known = self.cfg.mapRegionCache[key], self.cfg.mapConstellationCache
        inside = dict((other, known[other]) for other in region.constellationIDs)
        for row in list(inside.values()):
            inside.update((other, known[other]) for other in row.neighbours)
        return dict([(key, list(region.center))] + [(other, list(row.center)) for other, row in inside.items()])

    def constellation(self, key):
        constellation, known = self.cfg.mapConstellationCache[key], self.cfg.mapSystemCache
        inside = dict((system, known[system]) for system in constellation.solarSystemIDs)
        for row in list(inside.values()):
            inside.update((other.solarSystemID, known[other.solarSystemID]) for other in row.neighbours)
        return dict([(key, list(constellation.center))] + [(system, list(row.center)) for system, row in inside.items()])

    def state(self):
        regions, constellations = self.cfg.mapRegionCache, self.cfg.mapConstellationCache
        universe, lines = self.universe()
        panels = [self.region(key) for key in universe]
        inside = sorted(set([key for region in universe for key in regions[region].constellationIDs]))
        return {
            'universe': universe, 'lines': sorted(set(lines)), 'regions': _joined(panels),
            'constellations': _joined([self.constellation(key) for key in inside]),
            'listed': [sorted(regions.iterkeys()), sorted(constellations.iterkeys())],
            'counts': [len(regions), len(constellations)],
            'found': [[key for key in table.rows if cache[key].nameID == key and key in cache]
                      for table, cache in ((self.cfg.regions, regions), (self.cfg.constellations, constellations))],
            'native': [regions is self.cfg.regions, constellations is self.cfg.constellations]}


def _joined(panels):
    joined = {}
    for panel in panels:
        joined.update(panel)
    return joined


class Factions(object):
    def __init__(self, cfg):
        self.cfg = cfg
        self.currentFactionID = (1, 500099)
        self.GetData()

    def GetData(self):
        self.factionRegions = {}
        for key, row in self.cfg.mapRegionCache.iteritems():
            if hasattr(row, 'factionID'):
                self.factionRegions.setdefault(row.factionID, []).append(key)
        self.solarSystemFactions = dict((key, row.factionID) for key, row in self.cfg.mapSystemCache.iteritems())


class MapSvc(object):
    def __init__(self, cfg):
        self.cfg = cfg
        self.securityInfo = None
        self.landmarks = {1: 'landmark'}

    def GetLandmarks(self):
        return self.landmarks

    def GetSystemSecurityValue(self, system):
        if self.securityInfo is None:
            self.securityInfo = dict((key, row.pseudoSecurity) for key, row in self.cfg.mapSystemCache.iteritems())
        return self.securityInfo.get(system, 0.0)


class SkyBoxEffectManager(object):
    def __init__(self, system_positions):
        self.system_positions = system_positions

    def EnterSolarSystem(self, here, source):
        """The client reads the place of the system of every effect, also of systems outside the galaxy."""
        return [list(self.system_positions[key]) for key in (here, source)]


class KnownMap(object):
    def __init__(self, data, make_jump):
        systems, regions, constellations, near = {}, {}, {}, {}
        ids = set([row[0] for row in data['systems']])
        self.mapJumps = []
        for gate, start, end, partner in data['jumps']:
            if start in ids and end in ids:
                near.setdefault(start, []).append(end)
                if gate < partner:
                    self.mapJumps.append(make_jump(start, end, 2))
        for row in data['systems']:
            systems[row[0]] = Thing(center=Point(*row[2]), regionID=row[5], constellationID=row[6], factionID=row[4],
                                    neighbours=near.get(row[0], []))
            for groups, key in ((regions, row[5]), (constellations, row[6])):
                group = groups.setdefault(key, Thing(solarSystemIDs=[], constellationIDs=[], neighbours=[],
                                                     center=Point(0.0, 0.0, 0.0)))
                group.solarSystemIDs.append(row[0])
            if row[6] not in regions[row[5]].constellationIDs:
                regions[row[5]].constellationIDs.append(row[6])
        self.knownSolarSystems, self.knownRegions, self.knownConstellations = systems, regions, constellations

    def GetKnownUniverseSolarSystems(self):
        return self.knownSolarSystems

    def GetKnownUniverseRegions(self):
        return self.knownRegions

    def GetKnownUniverseConstellations(self):
        return self.knownConstellations

    def IterateJumps(self):
        return iter(self.mapJumps)

    def UpdateRoute(self):
        pass

    def PrimeJumpData(self, start, end, kind):
        return Thing(fromSolarSystemID=start, toSolarSystemID=end, jumpType=kind)

    def state(self):
        def ends(jump):
            fields = jump.__dict__
            return [fields.get('fromSolarSystemID', fields.get('fromSystemID')),
                    fields.get('toSolarSystemID', fields.get('toSystemID')), jump.jumpType]
        members = [system for group in self.knownRegions.values() + self.knownConstellations.values()
                   for system in list(group.solarSystemIDs)]
        return {'systems': sorted(self.knownSolarSystems), 'regions': sorted(self.knownRegions),
                'constellations': sorted(self.knownConstellations), 'jumps': sorted(map(ends, self.IterateJumps())),
                'members': sorted(set(members)),
                'inRegions': sorted(set([key for row in self.knownRegions.values() for key in row.constellationIDs])),
                'neighbours': sorted(set([key for row in self.knownSolarSystems.values() for key in row.neighbours])),
                'centers': dict((key, list(row.center)) for key, row in self.knownSolarSystems.items())}


class MapJumpInfo(object):
    pass


def star_map_jump(start, end, kind):
    jump = MapJumpInfo()
    jump.fromSystemID, jump.toSystemID, jump.jumpType = start, end, kind
    return jump


class ClientPathfinderService(object):
    _PATHFINDER_IGNORED_GATES = (50009999,)

    def __init__(self, cfg):
        self.cfg = cfg
        self.initialized = True
        self.finder = Thing(distancesBySolarSystemIDs={(1, 2): 3.0})
        self.ForceUpdatePathfinderCore()

    def GetLightYearDistanceFinder(self):
        return self.finder

    def GetJumpGateTuple(self, available):
        return [(a, b, None) for a, b in available]

    def ForceUpdatePathfinderCore(self):
        self.links = self.CreatePathfinderCore(self.cfg.mapRegionCache, self.cfg.mapSystemCache)

    def CreatePathfinderCore(self, regions, systems):
        constellations = set([key for region, row in regions.iteritems() for key in row.constellationIDs])
        self.core = []
        for system, row in systems.iteritems():
            assert row.constellationID in constellations, 'system %d has no constellation' % system
            self.core.append([system, row.securityStatus])
        links = {}
        for jump in self.cfg.mapJumpCache:
            if jump.stargateID not in ClientPathfinderService._PATHFINDER_IGNORED_GATES:
                links.setdefault(jump.fromSystemID, set()).add(jump.toSystemID)
        for a, b, kind in self.GetJumpGateTuple([]):
            links.setdefault(a, set()).add(b)
        return links

    def GetJumpCount(self, start, end):
        found, queue = {start: 0}, [start]
        for system in queue:
            for other in self.links.get(system, ()):
                if other not in found:
                    found[other] = found[system] + 1
                    queue.append(other)
        return found.get(end, UNREACHABLE)


class AutoPilot(object):
    def __init__(self, cfg):
        self.cfg = cfg

    def GetGateIDToSolarsystemFromLocationID(self, target, system, addWarning=True):
        content = self.cfg.mapSolarSystemContentCache
        if target not in content or system not in content:
            return None
        arrivals = content[target].stargates.keys()
        for gate, row in content[system].stargates.iteritems():
            if row.destination in arrivals:
                return gate


class SM(object):
    def __init__(self, cfg, star_map, reply):
        self.reply = reply
        self.asked = []
        self.on_ask = lambda: None
        self.reports = []
        self.events = []
        self.listeners = []
        self.services = {
            'clientPathfinderService': ClientPathfinderService(cfg), 'autoPilot': AutoPilot(cfg), 'starmap': star_map,
            'faction': Factions(cfg), 'map': MapSvc(cfg), 'environment': Thing(skyBoxEffectManager=None)}

    def galaxy(self, known):
        self.asked.append(known)
        self.on_ask()
        if known and known == self.reply.get('hash'):
            return {'ok': True, 'same': True}
        return self.reply

    def RemoteSvc(self, name):
        return Thing(GetGalaxy=self.galaxy, ReportClient=lambda text: self.reports.extend(text.split('|')))

    def GetService(self, name):
        return self.services[name]

    def ScatterEvent(self, name, *args):
        self.events.append(name)

    def RegisterForNotifyEvent(self, owner, event):
        self.listeners.append((owner, event))

    def UnregisterForNotifyEvent(self, owner, event):
        self.listeners.remove((owner, event))

    def notify(self, name, *args):
        for owner, event in list(self.listeners):
            if event == name:
                getattr(owner, event)(*args)


class World(object):
    def __init__(self, data, reply=None, build=3724492, change=lambda world: None):
        self.data = data
        self.cfg = Config(data)
        self.view = KnownMap(data, self.view_jump)
        self.star = KnownMap(data, star_map_jump)
        self.sm = SM(self.cfg, self.star, reply or data['reply'])
        self.flat = Thing(overriddenCoordinates={1: (0, 0)}, overriddenRegionCoordinates={2: (0, 0)})
        self.session = Thing(charid=1)
        self.opened = []
        panel = type('MapViewPanel', (object,), {'GetIfOpen': staticmethod(lambda: True),
                                                 'CloseIfOpen': staticmethod(lambda: self.opened.append('close'))})
        fake(PATHFINDER, ClientPathfinderService=ClientPathfinderService)
        fake(MAP_VIEW + 'mapViewData', mapViewData=self.view)
        fake(MAP_VIEW + 'mapViewUtil', WorldPosToMapPos=lambda place: [part / 1e13 for part in place],
             OpenMap=lambda: self.opened.append('open'))
        fake(MAP_VIEW + 'mapViewPanel', MapViewPanel=panel)
        browser = type('MapBrowserWnd', (object,), {
            'GetIfOpen': staticmethod(lambda: Thing(IsHidden=lambda: False)),
            'CloseIfOpen': staticmethod(lambda: self.opened.append('close 2D')),
            'Open': staticmethod(lambda locationID: self.opened.append('open 2D'))})
        fake(MAP_WINDOW, MapBrowserWnd=browser)
        self.names = [type(name, (object,), {'_NameCache__instance': 'old'})
                      for name in ('SolarSystemNameCache', 'RegionNameCache', 'ConstellationNameCache')]
        fake(NAME_SEARCH, **dict((name.__name__, name) for name in self.names))
        fake(SKY_BOX, SkyBoxEffectManager=SkyBoxEffectManager)
        fake(MAP_COMMON, SOLARSYSTEM_JUMP=0, STARMAP_SCALE=1e-13)
        fake(MAP_2D, get_coordinate_overrider_controller=lambda: self.flat)
        fake('starmap.util', MapJumpInfo=MapJumpInfo)
        change(self)
        self.scope = {'__builtins__': __builtins__, 'sm': self.sm, 'session': self.session, 'cfg': self.cfg,
                      'boot': Thing(build=build)}
        self.before = self.state()
        self.connect()

    def connect(self):
        self.login = eval(self.data['login'], self.scope)()
        self.owner = getattr(__builtin__, OWNER_KEY)
        drain()

    def view_jump(self, start, end, kind):
        return Thing(fromSolarSystemID=start, toSolarSystemID=end, jumpType=kind)

    def state(self):
        cfg, services = self.cfg, self.sm.services
        finder = services['clientPathfinderService']
        systems = [row[0] for row in self.data['systems']]
        sky = services['environment'].skyBoxEffectManager
        return {
            'security': dict((key, cfg.mapSystemCache[key].securityStatus) for key in systems),
            'faction': dict((key, cfg.mapSystemCache[key].factionID) for key in systems),
            'cached': dict((key, list(cfg.mapSystemCache[key].center)) for key in systems),
            'places': dict((key, [cfg.evelocations.Get(key).x, cfg.evelocations.Get(key).y, cfg.evelocations.Get(key).z])
                           for key in systems),
            'names': dict((jump[0], cfg.evelocations.Get(jump[0]).name) for jump in self.data['jumps']),
            'targets': dict((jump[0], cfg.mapSolarSystemContentCache[jump[1]].stargates[jump[0]].destination)
                            for jump in self.data['jumps']),
            'groups': dict((key, [cfg.evelocations.Get(key).x, cfg.evelocations.Get(key).y, cfg.evelocations.Get(key).z])
                           for row in self.data['systems'] for key in row[5:7]),
            'rows': len(cfg.evelocations.data),
            'native': [cfg.mapSystemCache is cfg.systems, cfg.mapSolarSystemContentCache is cfg.content],
            'owners': list(cfg.mapFactionsOwningSolarSystems),
            'landmarks': len(services['map'].landmarks),
            'map': self.view.state(), 'star': self.star.state(),
            'flat': [len(self.flat.overriddenCoordinates), sorted(self.flat.overriddenRegionCoordinates)],
            'jumps': [finder.GetJumpCount(a, b) for a, b in self.data['routes']],
            'ignored': len(ClientPathfinderService._PATHFINDER_IGNORED_GATES),
            'wrapped': [name in finder.__dict__ for name in ('GetJumpGateTuple', 'CreatePathfinderCore')]
            + ['LoadEveLocations' in cfg.__dict__],
            'atlas': FlatAtlas(cfg).state(),
            'factionRegions': sorted(sum(services['faction'].factionRegions.values(), [])),
            'listed': [sorted(cfg.mapSystemCache.iterkeys()), len(cfg.mapSystemCache)],
            'factionSystems': sorted(services['faction'].solarSystemFactions),
            'mapSecurity': dict((key, services['map'].GetSystemSecurityValue(key)) for key in systems),
            'skyBox': sky and [len(sky.system_positions), sky.EnterSolarSystem(systems[0], self.data['outside'][0])],
            'core': finder.core,
        }

    def use_lists(self):
        """The client fills its own lists again when the player looks at them."""
        stale = [name._NameCache__instance is not None for name in self.names]
        for name in self.names:
            name._NameCache__instance = 'new'
        return stale + [self.sm.services['faction'].currentFactionID is not None]

    def session_changed(self):
        self.sm.notify('OnSessionChanged', False, self.session, {})

    def log_off(self):
        """The client clears the session of a character without OnSessionChanged, then it tells the others."""
        self.session.charid = None
        self.sm.notify('ProcessSessionReset')

    def leave(self):
        self.log_off()
        drain()

    def enter(self, character):
        self.session.charid = character
        self.session_changed()
        drain()

    def close(self):
        self.owner.OnDisconnect()
        drain()
        return {'after': self.state() == self.before, 'reports': self.sm.reports, 'listeners': len(self.sm.listeners),
                'distances': len(self.sm.services['clientPathfinderService'].finder.distancesBySolarSystemIDs)}


def deliver(data, show=False, **options):
    world = World(data, **options)
    during, stale = world.state(), [world.use_lists()]
    out = {'changed': during != world.before, 'stale': stale, 'owner': _owned(world), 'login': world.login, 'opened': world.opened,
           'events': world.sm.events, 'before': world.before if show else None, 'during': during if show else None}
    out.update(world.close())
    stale.append(world.use_lists())
    return out


def _owned(world):
    data = world.owner.patches.data
    return data and {'security': data.security, 'faction': data.faction, 'links': data.links,
                     'places': dict((key, list(place)) for key, place in data.places.items())}


def logout(data, character):
    """The galaxy is there in every login and gone after every logout."""
    world = World(data)
    during, results = world.state(), []
    for login in (character, 1):
        world.leave()
        results.append(world.state() == world.before)
        world.enter(login)
        results.append(world.state() == during)
    return {'results': results, 'asked': world.sm.asked, 'reports': world.sm.reports, 'end': world.close()}


def same_character_returns(world):
    world.enter(1)
    back = world.state() != world.before and len(world.sm.reports) > 0
    world.close()
    return back and world.state() == world.before


def fetch_logout(data):
    """The player logs out while the server still prepares the reply."""
    def leave_once(world):
        def leave():
            world.sm.on_ask = lambda: None
            world.log_off()
        world.sm.on_ask = leave
    world = World(data, change=leave_once)
    left = [world.state() == world.before, list(world.sm.reports), list(world.sm.events)]
    return left + [same_character_returns(world)]


def late_session_change(data, cleared):
    """A session change from before the logout arrives during it or after it."""
    world = World(data)
    del world.sm.reports[:]
    if cleared:
        world.leave()
        world.session_changed()
    else:
        world.sm.notify('ProcessSessionReset')
        world.session_changed()
        world.session.charid = None
    drain()
    left = [world.state() == world.before, list(world.sm.reports)]
    return left + [same_character_returns(world)]


def other_server(data):
    """The same client joins a server without a galaxy and then comes back."""
    world = World(data)
    during = world.state()
    world.owner.OnDisconnect()
    world.sm.reply = {'ok': False, 'reason': 'NO_GALAXY'}
    world.connect()
    results = [world.state() == world.before]
    world.owner.OnDisconnect()
    world.sm.reply = data['reply']
    world.connect()
    results.append(world.state() == during)
    world.close()
    return results


def interrupted(data, after):
    """The player logs out while the client part still works."""
    count, worlds = [0], []

    def sleep():
        count[0] += 1
        if count[0] == after:
            worlds[0].log_off()
    SLEEP[0] = sleep
    try:
        world = World(data, change=worlds.append)
        left = world.state() == world.before and count[0] >= after
        del world.sm.reports[:]
        return left and same_character_returns(world)
    finally:
        SLEEP[0] = lambda: None


def names_reload(data):
    """The player changes the language option of important names during play, then logs out."""
    def state():
        try:
            return world.state()
        except KeyError as error:
            return {'missing': ['no name of %s' % error]}
    world = World(data)
    during = world.state()
    world.cfg.LoadEveLocations()
    again = state()
    world.leave()
    return {'changed': sorted([key for key in during if during[key] != again.get(key)]) + again.get('missing', []),
            'after': state() == world.before}


def names_reload_logout(data):
    """The player logs out while a new table of names waits for the server, then plays and logs out again."""
    def same(expected):
        try:
            return world.state() == expected
        except KeyError:
            return False
    world = World(data)
    during = world.state()
    PRIME[0] = world.leave
    try:
        world.cfg.LoadEveLocations()
    finally:
        PRIME[0] = None
    drain()
    results = [same(world.before)]
    world.enter(1)
    results.append(same(during))
    world.leave()
    results.append(same(world.before))
    return results


def no_map(world):
    del sys.modules[MAP_VIEW + 'mapViewUtil'].WorldPosToMapPos


def main():
    data = json.load(open(sys.argv[1]))
    stdout, sys.stdout = sys.stdout, sys.stderr
    result = {
        'full': deliver(data, show=True),
        'sameCharacter': logout(data, 1),
        'otherCharacter': logout(data, 2),
        'fetchLogout': fetch_logout(data),
        'lateChange': [late_session_change(data, cleared) for cleared in (True, False)],
        'otherServer': other_server(data),
        'interrupted': [interrupted(data, after) for after in (1, 4, 8)],
        'namesReload': names_reload(data),
        'namesReloadLogout': names_reload_logout(data),
        'noMap': deliver(data, change=no_map),
        'lostGate': deliver(dict(data, jumps=[jump for jump in data['jumps'] if jump[0] != data['lostGate']])),
        'refused': deliver(data, reply={'ok': False, 'reason': 'NO_GALAXY'}),
        'oldBuild': deliver(data, build=1),
        'oldData': deliver(data, show=True, reply=data['oldReply']),
    }
    sys.stdout = stdout
    print('RESULT:' + json.dumps(result))


fake('uthread', new=lambda fn, *args: TASKS.append((fn, args)))
fake('blue', pyos=Thing(synchro=Thing(SleepWallclock=lambda ms: SLEEP[0]())), DBRow=DBRow)
fake('geo2', Vector=lambda x, y, z: (x, y, z), Scale=lambda a, scale: tuple([part * scale for part in a]),
     Vec3Add=lambda a, b: tuple([x + y for x, y in zip(a, b)]),
     Vec3Subtract=lambda a, b: tuple([x - y for x, y in zip(a, b)]),
     Vec3Normalize=lambda a: tuple([part / (sum([x * x for x in a]) ** 0.5 or 1.0) for part in a]))
main()
