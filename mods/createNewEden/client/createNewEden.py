try:
    import __builtin__ as _cne_builtins
    import base64 as _cne_base64
    import json as _cne_json
    import sys as _cne_sys
    import time as _cne_time
    import zlib as _cne_zlib
    import uthread as _cne_uthread
    import blue as _cne_blue

    BUILDS = (3396210, 3724492)
    SVC = 'createNewEdenSvc'
    TAG = 'CREATE_NEW_EDEN:'
    MAX_TEXT = 90
    MAX_LINES = 64
    _CNE_KEY = '_evejs_create_new_eden_client'
    _CNE_WAIT_STEPS = 240
    _CNE_WAIT_MS = 500
    _CNE_FETCH_STEPS = 120
    _CNE_STEP_MS = 1000
    _CNE_UNREACHABLE = 2147483647
    _CNE_ROUTE_CHECKS = 10
    _CNE_MAP_IDS = (10000000, 33000000)
    _CNE_KNOWN_SPACE_END = 31000000
    _CNE_KNOWN_REGIONS_END = 11000000
    _CNE_KNOWN_CONSTELLATIONS_END = 21000000
    _CNE_JUMP_LINE_GAP = 8.0
    _CNE_FINDER = 'clientPathfinderService'
    _CNE_CONFIG = 'cfg'
    _CNE_WRAPPED = ((_CNE_FINDER, 'GetJumpGateTuple'), (_CNE_FINDER, 'CreatePathfinderCore'),
                    (_CNE_CONFIG, 'LoadEveLocations'))
    _CNE_CACHES = ('_mapRegionCache', '_mapConstellationCache', '_mapSystemCache')
    _CNE_SKY_BOX = 'evegraphics.skyBoxEffects.skyBoxEffectManager'
    _CNE_NAME_SEARCH = 'eveui.autocomplete.location.provider'
    _CNE_MAP_WINDOW = 'eve.client.script.ui.shared.maps.browserwindow'
    _CNE_PATHFINDER = 'eve.client.script.util.clientPathfinderService'
    _CNE_MAP_VIEW = 'eve.client.script.ui.shared.mapView.'
    _CNE_MAP_COMMON = 'eve.client.script.ui.shared.maps.mapcommon'
    _CNE_MAP_2D = 'evemap.map2d.coordinateOverrideController'

    class _CneUnavailable(Exception):
        pass

    def _cne_error(error):
        return 'err:' + type(error).__name__

    def _cne_text(value):
        try:
            text = '%s' % (value,)
        except Exception:
            text = '?'
        return str(''.join([c if 32 <= ord(c) < 127 and c != '|' else '?' for c in text])[:MAX_TEXT])

    def _cne_int(value):
        try:
            return int(value)
        except Exception:
            return 0

    def _cne_get(reply, key, default=None):
        try:
            value = reply.get(key)
        except Exception:
            return default
        return default if value is None else value

    def _cne_sleep(ms):
        _cne_blue.pyos.synchro.SleepWallclock(ms)

    def _cne_load(module, name):
        found = getattr(__import__(module, fromlist=[name]), name, None)
        if found is None:
            raise _CneUnavailable('UNSUPPORTED no ' + name)
        return found

    def _cne_need(target, names):
        for name in names:
            if not hasattr(target, name):
                raise _CneUnavailable('UNSUPPORTED no ' + name)
        return target

    def _cne_like(original, values):
        return tuple(values) if isinstance(original, tuple) else list(values)

    class _CnePoint(tuple):
        x = property(lambda self: self[0])
        y = property(lambda self: self[1])
        z = property(lambda self: self[2])

    def _cne_middle(points):
        return _CnePoint([sum(part) / len(points) for part in zip(*points)])

    class _CneRow(object):
        def __init__(self, base, **changed):
            self.__dict__.update(changed)
            self._cne_base = base

        def __getattr__(self, name):
            return getattr(self.__dict__['_cne_base'], name)

    class _CneKnown(dict):
        def __init__(self, shown, base):
            dict.__init__(self, shown)
            self.base = base

        def __missing__(self, key):
            return self.base[key]

        def Get(self, key, *default):
            return self.get(key, *default)

    class _CneTable(object):
        """Changed rows over the rows of the game. A row below hidden_below that is not changed is found by ID only."""
        def __init__(self, base, changed, hidden_below=0):
            self._cne_base = base
            self._cne_changed = changed
            self._cne_hidden_below = hidden_below

        def __getattr__(self, name):
            return getattr(self.__dict__['_cne_base'], name)

        def __nonzero__(self):
            return True

        def __len__(self):
            return sum(1 for key in self.iterkeys())

        def __contains__(self, key):
            return key in self._cne_base

        def __getitem__(self, key):
            return self._cne_changed[key] if key in self._cne_changed else self._cne_base[key]

        def get(self, key, *default):
            return self._cne_changed[key] if key in self._cne_changed else self._cne_base.get(key, *default)

        def Get(self, key, *default):
            return self._cne_changed[key] if key in self._cne_changed else self._cne_base.Get(key, *default)

        def iteritems(self):
            for key, item in self._cne_base.iteritems():
                if key in self._cne_changed:
                    yield key, self._cne_changed[key]
                elif key >= self._cne_hidden_below:
                    yield key, item

        def iterkeys(self):
            for key, item in self.iteritems():
                yield key

        def itervalues(self):
            for key, item in self.iteritems():
                yield item

        def __iter__(self):
            return self.iterkeys()

        def items(self):
            return list(self.iteritems())

        def keys(self):
            return list(self.iterkeys())

        def values(self):
            return list(self.itervalues())

    def _cne_every(table):
        """The same rows with nothing hidden."""
        if isinstance(table, _CneTable):
            return _CneTable(table._cne_base, table._cne_changed)
        return table

    class _CneData(object):
        def __init__(self, text):
            data = _cne_json.loads(_cne_zlib.decompress(_cne_base64.b64decode(str(text))))
            unit = float(data['lightYear']) / data['positionUnits']
            self.shift = float(data['lightYear']) * data['shiftLy']
            self.security = dict((row[0], row[4] / 100.0) for row in data['systems'])
            self.faction = dict((row[0], row[5] or None) for row in data['systems'])
            self.links = [tuple(row) for row in data['links']]
            self.pochven = frozenset([row[0] for row in data['pochven']])
            self.places = dict((row[0], _CnePoint([part * unit for part in row[1:4]]))
                               for row in data['systems'] + data['pochven'])
            self.near = dict((system, []) for system in self.security)
            self.zarzakh = None
            if 'zarzakh' in data:
                system = data['zarzakh']['system']
                self.zarzakh = system[0]
                self.places[system[0]] = _CnePoint([part * unit for part in system[1:4]])
                self.near[system[0]] = []
                self.links += [tuple(row) for row in data['zarzakh']['links']]
            self.gates = []
            for a, b, gate_a, gate_b in self.links:
                self.near[a].append(b)
                self.near[b].append(a)
                self.gates += [(gate_a, a, b, gate_b), (gate_b, b, a, gate_a)]

        def layout(self, systems, regions, constellations):
            """Rows of the shown systems, regions and constellations. Everything else stays out."""
            shown = dict((system, systems[system]) for system in self.places if system in systems)
            missing = len([system for system in self.security if system not in shown])
            if missing:
                raise _CneUnavailable('UNSUPPORTED %d systems missing' % missing)
            near = dict((system, [other for other in self.near.get(system, row.neighbours) if other in shown])
                        for system, row in shown.items())
            rows = dict((system, _CneRow(row, neighbours=_cne_like(row.neighbours, near[system]),
                                         factionID=self.faction.get(system, row.factionID)))
                        for system, row in shown.items())

            def group(known, field):
                members, touching = {}, {}
                for system, row in shown.items():
                    members.setdefault(getattr(row, field), []).append(system)
                for system, others in near.items():
                    mine = getattr(shown[system], field)
                    touching.setdefault(mine, set()).update([getattr(shown[other], field) for other in others])
                found = {}
                for key, inside in members.items():
                    if key not in known:
                        raise _CneUnavailable('UNSUPPORTED no %s %s' % (field, key))
                    row, others = known[key], sorted(touching[key] - set([key]))
                    found[key] = _CneRow(row, solarSystemIDs=_cne_like(row.solarSystemIDs, sorted(inside)),
                                         neighbours=_cne_like(row.neighbours, others),
                                         center=_cne_middle([self.places[system] for system in inside]))
                return found
            constellation_rows = group(constellations, 'constellationID')
            region_rows = group(regions, 'regionID')
            for row in region_rows.values():
                row.constellationIDs = _cne_like(row._cne_base.constellationIDs, [
                    key for key in row._cne_base.constellationIDs if key in constellation_rows])
            return rows, region_rows, constellation_rows

    class _CneGalaxy(object):
        def __init__(self, owner):
            self.owner = owner
            self.data = None
            self.running = None
            self.changes = 0
            self.undo = []
            self.lines = []
            self.stale_route = False
            self.spots = {}
            self.gate_rows = {}
            self.stale_names = False
            self.reload_due = False

        def alive(self, generation):
            return self.running == generation == self.owner.generation and self.owner.current() and self.owner.in_game()

        def service(self, name):
            return self.owner.sm.GetService(name)

        def cfg(self):
            return self.owner.lookup('cfg')

        def note(self, step, result, started):
            line = '%s, %d ms' % (_cne_text(step + ':' + result), (_cne_time.time() - started) * 1000)
            if len(self.lines) < MAX_LINES:
                self.lines.append(line)
            print(TAG + line)

        def send(self):
            lines, self.lines = self.lines, []
            try:
                if lines:
                    self.owner.sm.RemoteSvc(SVC).ReportClient('|'.join(lines))
            except Exception as error:
                print(TAG + 'send:' + _cne_error(error))

        def run_step(self, generation, name, step):
            if not self.alive(generation):
                return
            mark, started = len(self.undo), _cne_time.time()
            try:
                result = step()
            except Exception as error:
                known = isinstance(error, _CneUnavailable)
                result = _cne_text(error) if known else 'fail ' + _cne_error(error) + ' ' + _cne_text(error)
                if self.alive(generation):
                    self.roll_back(mark)
            if self.alive(generation):
                self.note(name, result, started)
                _cne_sleep(1)
            elif self.running is None:
                self.roll_back(0)

        def start(self, generation):
            if generation != self.owner.generation:
                return
            self.running = generation
            try:
                if self.fetch(generation):
                    self.apply(generation)
            except Exception as error:
                print(TAG + 'start:' + _cne_error(error))
            if generation == self.owner.generation and not self.owner.in_game():
                self.owner.leave()

        def apply(self, generation):
            for name in ('security', 'places', 'lists', 'names', 'content', 'map', 'flat', 'starmap', 'route',
                         'autopilot', 'refresh'):
                if name == 'route' and self.alive(generation):
                    self.send()
                self.run_step(generation, name, getattr(self, 'step_' + name))
            if self.alive(generation):
                self.send()

        def fetch(self, generation):
            started, reason = _cne_time.time(), 'reply'
            for step in range(_CNE_FETCH_STEPS):
                if not self.alive(generation):
                    return False
                known = self.owner.galaxy
                try:
                    reply = self.owner.sm.RemoteSvc(SVC).GetGalaxy(known[0] if known else '')
                    if not self.alive(generation):
                        return False
                    if _cne_get(reply, 'ok') is True:
                        if not (known and _cne_get(reply, 'same') is True):
                            known = (str(_cne_get(reply, 'hash', '')), _cne_get(reply, 'data', ''))
                        self.data = _CneData(known[1])
                        self.owner.galaxy = known
                        self.note('data', 'ok %d systems %d links%s' % (
                            len(self.data.security), len(self.data.links), ' and Zarzakh' if self.data.zarzakh else ''),
                            started)
                        return True
                except Exception as error:
                    reason = _cne_error(error)
                    break
                reason = _cne_text(_cne_get(reply, 'reason', 'reply'))
                if reason not in ('RATE_LIMIT', 'NO_CHARACTER'):
                    break
                _cne_sleep(_CNE_STEP_MS)
            if self.alive(generation):
                self.note('data', 'fail ' + reason, started)
                self.send()
            return False

        def swap(self, target, name, value):
            before = getattr(target, name)

            def back():
                if getattr(target, name) is value:
                    setattr(target, name, before)
            self.undo.append(back)
            setattr(target, name, value)

        def override(self, target, name, make):
            wrapped = make(getattr(target, name))

            def back():
                if target.__dict__.get(name) is wrapped:
                    del target.__dict__[name]
            self.undo.append(back)
            setattr(target, name, wrapped)

        def put_all(self, table, rows):
            before = dict((key, table[key]) for key in rows if key in table)

            def back():
                for key, row in rows.items():
                    if table.get(key) is row:
                        if key in before:
                            table[key] = before[key]
                        else:
                            del table[key]
            self.undo.append(back)
            for key, row in rows.items():
                table[key] = row

        def step_security(self):
            cfg, data = self.cfg(), self.data
            base, service = cfg.mapSystemCache, _cne_need(self.service('map'), ('securityInfo',))
            rows = {}
            for system, place in data.places.items():
                row = _cne_need(base[system], ('center', 'neighbours', 'securityStatus', 'pseudoSecurity'))
                rows[system] = _CneRow(row, center=place)
                if system in data.near:
                    link = ([item for item in row.neighbours] or [None])[0]
                    rows[system].neighbours = [_CneRow(link, solarSystemID=other) for other in data.near[system]]
                if system in data.security:
                    security = data.security[system]
                    rows[system].__dict__.update(
                        securityStatus=security, pseudoSecurity=0.05 if 0 < security < 0.05 else security,
                        factionID=data.faction[system])

            def forget():
                service.securityInfo = None
            self.undo.append(forget)
            self.swap(cfg, '_mapSystemCache', _CneTable(base, rows))
            forget()
            wrong = [system for system in data.security
                     if cfg.mapSystemCache[system].securityStatus != data.security[system]]
            return 'fail not changed %s' % wrong[:3] if wrong else 'ok %d systems' % len(data.security)

        def step_places(self):
            cfg, data = self.cfg(), self.data
            table = cfg.evelocations.data
            finder = self.service('clientPathfinderService').GetLightYearDistanceFinder()
            distances = _cne_need(finder, ('distancesBySolarSystemIDs',)).distancesBySolarSystemIDs
            regions, constellations = cfg.mapRegionCache, cfg.mapConstellationCache
            _cne_need(cfg, _CNE_CACHES[:2] + (_CNE_WRAPPED[2][1],))
            systems = {}
            for system in data.places:
                row = cfg.mapSystemCache[system]
                systems[system] = _CneRow(row, neighbours=[item.solarSystemID for item in row.neighbours],
                                          factionID=getattr(row, 'factionID', None))
            region_rows, constellation_rows = data.layout(systems, regions, constellations)[1:]
            self.spots = dict(data.places)
            for known in (region_rows, constellation_rows):
                self.spots.update([(key, row.center) for key, row in known.items()])
            rows = self.moved(table)
            missing = [system for system in data.places if system not in rows]
            if missing:
                raise _CneUnavailable('UNSUPPORTED %d systems missing' % len(missing))
            self.undo.append(self.forget_lists)
            self.undo.append(self.names_undone)
            # The pathfinder adds every system to its constellation, so it needs the hidden ones too.
            self.override(self.service(_CNE_WRAPPED[1][0]), _CNE_WRAPPED[1][1],
                          lambda original: lambda shown, listed, *rest: original(regions, _cne_every(listed), *rest))
            self.override(cfg, _CNE_WRAPPED[2][1], self.reload_names)
            self.swap(cfg, '_mapRegionCache', _CneTable(regions, region_rows, _CNE_KNOWN_REGIONS_END))
            self.swap(cfg, '_mapConstellationCache',
                      _CneTable(constellations, constellation_rows, _CNE_KNOWN_CONSTELLATIONS_END))
            if cfg.mapRegionCache is regions or cfg.mapConstellationCache is constellations:
                raise _CneUnavailable('UNSUPPORTED not changed')
            self.undo.append(distances.clear)
            self.put_all(table, rows)
            distances.clear()
            self.forget_lists()
            return 'ok %d systems, %d regions and constellations, %d rows moved away' % (
                len(data.places), len(self.spots) - len(data.places), len(rows) - len(self.spots))

        def moved(self, table):
            descriptor, spots, shift, rows = self.cfg().GetLocationRowDescriptor(), self.spots, self.data.shift, {}
            for key, row in table.items():
                if _CNE_MAP_IDS[0] <= key < _CNE_MAP_IDS[1]:
                    x, y, z = spots.get(key) or (row.x + shift, row.y, row.z)
                    rows[key] = _cne_blue.DBRow(descriptor, [row.locationID, row.locationName, row.solarSystemID,
                                                             x, y, z, row.locationNameID])
            return rows

        def reload_names(self, original):
            """A change of the name language builds all locations again from the three caches."""
            cfg = self.cfg()

            def reload(*args, **kwargs):
                generation = self.running
                shown = [(name, getattr(cfg, name), _cne_every(getattr(cfg, name))) for name in _CNE_CACHES]

                def back():
                    for name, table, view in shown:
                        if getattr(cfg, name) is view:
                            setattr(cfg, name, table)
                # The original waits for the server, and a logout in that time rolls back with these views in place.
                self.undo.append(back)
                self.stale_names = True
                try:
                    for name, table, view in shown:
                        setattr(cfg, name, view)
                    result = original(*args, **kwargs)
                finally:
                    back()
                    if back in self.undo:
                        self.undo.remove(back)
                if not self.alive(generation):
                    if cfg.__dict__.get(_CNE_WRAPPED[2][1]) is not reload:
                        _cne_uthread.new(self.reload_names_back)
                    return result
                table = cfg.evelocations.data
                for key, row in self.moved(table).items() + self.gate_rows.items():
                    table[key] = row
                return result
            return reload

        def names_undone(self):
            self.reload_due, self.stale_names = self.reload_due or self.stale_names, False

        def reload_names_back(self):
            try:
                self.cfg().LoadEveLocations()
            except Exception as error:
                print(TAG + 'names:' + _cne_error(error))

        def step_lists(self):
            cfg = self.cfg()
            every = cfg.mapSystemCache
            if not isinstance(every, _CneTable):
                raise _CneUnavailable('fail needs the security step')
            service = _cne_need(self.service('map'), ('securityInfo',))
            environment = _cne_need(self.service('environment'), ('skyBoxEffectManager',))
            shown = _CneTable(every._cne_base, every._cne_changed, _CNE_KNOWN_SPACE_END)
            # Both are built once from all listed systems and later read any system by its ID.
            if environment.skyBoxEffectManager is None:
                make = _cne_load(_CNE_SKY_BOX, 'SkyBoxEffectManager')
                self.swap(environment, 'skyBoxEffectManager',
                          make(dict((key, row.center) for key, row in every.iteritems())))
            self.swap(service, 'securityInfo', dict((key, row.pseudoSecurity) for key, row in every.iteritems()))
            self.undo.append(self.forget_lists)
            self.swap(cfg, '_mapSystemCache', shown)
            if cfg.mapSystemCache is not shown:
                raise _CneUnavailable('UNSUPPORTED not changed')
            self.forget_lists()
            listed = len(shown)
            return 'ok %d systems listed, %d hidden' % (listed, len(every) - listed)

        def forget_lists(self):
            """Lists that the client made from the systems, regions and constellations before the change."""
            names = _cne_sys.modules.get(_CNE_NAME_SEARCH)
            for name in ('SolarSystemNameCache', 'RegionNameCache', 'ConstellationNameCache'):
                if getattr(names, name, None) is not None:
                    getattr(names, name)._NameCache__instance = None
            factions = self.service('faction')
            if getattr(factions, 'factionRegions', None) is not None:
                _cne_uthread.new(self.renew_factions, factions)

        def renew_factions(self, factions):
            try:
                factions.GetData()
                factions.currentFactionID = None
            except Exception as error:
                print(TAG + 'factions:' + _cne_error(error))

        def step_names(self):
            cfg, gates = self.cfg(), self.data.gates
            locations, content = cfg.evelocations, cfg.mapSolarSystemContentCache
            descriptor, rows = cfg.GetLocationRowDescriptor(), {}
            for gate, system, target, partner in gates:
                place = content[system].stargates[gate].position
                rows[gate] = _cne_blue.DBRow(descriptor, [gate, u'Stargate (%s)' % locations.Get(target).name, system,
                                                         place.x, place.y, place.z, None])
            self.gate_rows = rows
            self.undo.append(rows.clear)
            self.put_all(locations.data, rows)
            return 'ok %d gates' % len(rows)

        def step_content(self):
            cfg = self.cfg()
            base, linked = cfg.mapSolarSystemContentCache, {}
            _cne_need(cfg, ('_map_stargate_id_mapping', '_mapSolarSystemContentCache'))
            for gate, system, target, partner in self.data.gates:
                linked.setdefault(system, {})[gate] = _CneRow(base[system].stargates[gate], destination=partner)
            rows = dict((system, _CneRow(base[system], stargates=_CneKnown(gates, base[system].stargates)))
                        for system, gates in linked.items())

            def forget():
                cfg._map_stargate_id_mapping = None
            self.undo.append(forget)
            self.swap(cfg, '_mapSolarSystemContentCache', _CneTable(base, rows))
            forget()
            for gate, system, target, partner in self.data.gates:
                if cfg.mapSolarSystemContentCache[system].stargates.get(gate).destination != partner:
                    raise _CneUnavailable('UNSUPPORTED not changed')
            return 'ok %d gates' % len(self.data.gates)

        def step_map(self):
            cfg, data = self.cfg(), self.data
            view = _cne_need(_cne_load(_CNE_MAP_VIEW + 'mapViewData', 'mapViewData'), (
                'knownSolarSystems', 'knownRegions', 'knownConstellations', 'mapJumps'))
            to_map = _cne_load(_CNE_MAP_VIEW + 'mapViewUtil', 'WorldPosToMapPos')
            line = _cne_load(_CNE_MAP_COMMON, 'SOLARSYSTEM_JUMP')
            service = _cne_need(self.service('map'), ('landmarks',))
            known = (view.GetKnownUniverseSolarSystems(), view.GetKnownUniverseRegions(),
                     view.GetKnownUniverseConstellations())
            jumps = [jump for jump in list(view.IterateJumps())
                     if jump.fromSolarSystemID in data.pochven and jump.toSolarSystemID in data.pochven]
            jumps += [view.PrimeJumpData(a, b, line) for a, b, gate_a, gate_b in data.links]
            layout = data.layout(*known)
            for system, row in layout[0].items():
                row.center = data.places[system]
            for rows in layout:
                for row in rows.values():
                    row.mapPosition = to_map(tuple(row.center))
            for name, rows, base in zip(('knownSolarSystems', 'knownRegions', 'knownConstellations'), layout, known):
                self.swap(view, name, _CneKnown(rows, base))
            self.swap(view, 'mapJumps', jumps)
            self.swap(cfg, 'mapFactionsOwningSolarSystems',
                      sorted(set([row.factionID for row in layout[0].values() if row.factionID])))
            self.swap(service, 'landmarks', _CneKnown({}, service.GetLandmarks()))
            return 'ok %d systems %d regions %d lines' % (len(layout[0]), len(layout[1]), len(jumps))

        def step_flat(self):
            places = self.data.places
            holder = _cne_need(_cne_load(_CNE_MAP_2D, 'get_coordinate_overrider_controller')(), (
                'overriddenCoordinates', 'overriddenRegionCoordinates'))
            known = _cne_load(_CNE_MAP_VIEW + 'mapViewData', 'mapViewData').GetKnownUniverseRegions()
            if not isinstance(known, _CneKnown):
                raise _CneUnavailable('fail needs the map step')
            self.swap(holder, 'overriddenCoordinates', dict((key, (place.x, place.z)) for key, place in places.items()))
            self.swap(holder, 'overriddenRegionCoordinates',
                      dict((key, (row.center.x, row.center.z)) for key, row in known.items()))
            return 'ok %d systems' % len(places)

        def step_starmap(self):
            data = self.data
            geo2 = __import__('geo2')
            scale = _cne_load(_CNE_MAP_COMMON, 'STARMAP_SCALE')
            line = _cne_load(_CNE_MAP_COMMON, 'SOLARSYSTEM_JUMP')
            make_jump = _cne_load('starmap.util', 'MapJumpInfo')
            service = _cne_need(self.service('starmap'), (
                'knownSolarSystems', 'knownRegions', 'knownConstellations', 'mapJumps'))
            known = (service.GetKnownUniverseSolarSystems(), service.GetKnownUniverseRegions(),
                     service.GetKnownUniverseConstellations())
            pairs = [(jump.fromSystemID, jump.toSystemID, jump.jumpType) for jump in list(service.IterateJumps())
                     if jump.fromSystemID in data.pochven and jump.toSystemID in data.pochven]
            pairs += [(a, b, line) for a, b, gate_a, gate_b in data.links]
            layout = data.layout(*known)
            for system, row in layout[0].items():
                row.center = data.places[system]
            for rows in layout:
                for row in rows.values():
                    row.scaledCenter = geo2.Scale(geo2.Vector(*row.center), scale)
            jumps = []
            for a, b, kind in pairs:
                start, end = layout[0][a].scaledCenter, layout[0][b].scaledCenter
                gap = geo2.Scale(geo2.Vector(*geo2.Vec3Normalize(geo2.Vec3Subtract(start, end))), _CNE_JUMP_LINE_GAP)
                jump = make_jump()
                jump.jumpType, jump.fromSystemID, jump.toSystemID = kind, a, b
                jump.adjustedFromVector = geo2.Vec3Add(start, gap)
                jump.adjustedToVector = geo2.Vec3Subtract(end, gap)
                jumps.append(jump)
            for name, rows in zip(('knownSolarSystems', 'knownRegions', 'knownConstellations'), layout):
                self.swap(service, name, rows)
            self.swap(service, 'mapJumps', jumps)
            return 'ok %d systems %d lines' % (len(layout[0]), len(jumps))

        def pathfinder(self):
            service = self.service('clientPathfinderService')
            for step in range(_CNE_FETCH_STEPS):
                if getattr(service, 'initialized', False) or not self.owner.current():
                    break
                _cne_sleep(_CNE_STEP_MS)
            if not getattr(service, 'initialized', False):
                raise _CneUnavailable('fail pathfinder not ready')
            return service

        def rebuild(self, service):
            seen = None
            while seen != self.changes:
                seen = self.changes
                service.ForceUpdatePathfinderCore()

        def step_route(self):
            generation, data = self.running, self.data
            service = self.pathfinder()
            if not self.alive(generation):
                return 'stopped'
            holder = _cne_load(_CNE_PATHFINDER, 'ClientPathfinderService')
            old = [jump.stargateID for jump in self.cfg().mapJumpCache
                   if min(jump.fromSystemID, jump.toSystemID) < _CNE_KNOWN_SPACE_END
                   and not (jump.fromSystemID in data.pochven and jump.toSystemID in data.pochven)]
            ignored = frozenset(holder._PATHFINDER_IGNORED_GATES) | frozenset(old)
            extra = [(a, b, None) for a in sorted(data.near) for b in data.near[a]]
            self.undo.append(self.route_undone)
            self.swap(holder, '_PATHFINDER_IGNORED_GATES', ignored)
            self.override(service, _CNE_WRAPPED[0][1],
                          lambda original: lambda available: list(original(available)) + extra)
            self.changes += 1
            self.rebuild(service)
            self.service('starmap').UpdateRoute()
            wrong = [pair for pair in extra[::max(1, len(extra) // _CNE_ROUTE_CHECKS)]
                     if service.GetJumpCount(pair[0], pair[1]) != 1]
            first, last = min(data.near), max(data.near)
            far = service.GetJumpCount(first, last)
            state = 'fail' if wrong or far is None or not 0 < far < _CNE_UNREACHABLE else 'ok'
            return '%s %d links, %s to %s is %s jumps' % (state, len(data.links), first, last, far)

        def step_autopilot(self):
            pilot = self.service('autoPilot')
            wrong = [gate for gate, system, target, partner in self.data.gates
                     if pilot.GetGateIDToSolarsystemFromLocationID(target, system, False) != gate]
            return 'fail static data misses gates %s' % wrong[:3] if wrong else 'ok %d gates' % len(self.data.gates)

        def step_refresh(self):
            self.owner.sm.ScatterEvent('OnCurrentSystemSecurityChanged')
            self.owner.sm.ScatterEvent('On2dMapLayoutChange')
            try:
                self.reopen_browser()
            finally:
                result = self.reopen_map()
            return result

        def reopen_browser(self):
            browser = _cne_load(_CNE_MAP_WINDOW, 'MapBrowserWnd')
            window = browser.GetIfOpen()
            if window:
                hidden = window.IsHidden()
                browser.CloseIfOpen()
                if not hidden:
                    browser.Open(locationID=None)

        def reopen_map(self):
            panel = _cne_load(_CNE_MAP_VIEW + 'mapViewPanel', 'MapViewPanel')
            if not panel.GetIfOpen():
                return 'ok map not open'
            panel.CloseIfOpen()
            _cne_load(_CNE_MAP_VIEW + 'mapViewUtil', 'OpenMap')()
            return 'ok map opened again'

        def roll_back(self, mark):
            while len(self.undo) > mark:
                try:
                    self.undo.pop()()
                except Exception as error:
                    print(TAG + 'restore:' + _cne_error(error))
            if self.stale_route:
                self.stale_route = False
                self.changes += 1
                _cne_uthread.new(self.restore_route)
            if self.reload_due:
                self.reload_due = False
                _cne_uthread.new(self.reload_names_back)

        def route_undone(self):
            self.stale_route = True

        def restore_route(self):
            try:
                service = self.service('clientPathfinderService')
                if getattr(service, 'initialized', False):
                    self.rebuild(service)
                    self.service('starmap').UpdateRoute()
                print(TAG + 'restore:ok')
            except Exception as error:
                print(TAG + 'restore:' + _cne_error(error))

        def finish(self):
            self.running = None
            self.lines = []
            self.roll_back(0)

    class _CneClient(object):
        __notifyevents__ = ['OnSessionChanged', 'OnDisconnect', 'ProcessSessionReset', 'ProcessShutdown']

        def __init__(self, context, galaxy):
            self.context = context
            self.galaxy = galaxy
            self.active = True
            self.sm = None
            self.session = None
            self.character = None
            self.registered = []
            self.generation = 0
            self.build = _cne_int(getattr(self.lookup('boot'), 'build', 0))
            self.patches = _CneGalaxy(self)

        def lookup(self, name):
            return self.context.get(name, getattr(_cne_builtins, name, None))

        def current(self):
            return self.active and getattr(_cne_builtins, _CNE_KEY, None) is self

        def in_game(self):
            return bool(self.character) and getattr(self.session, 'charid', None) == self.character

        def run(self):
            try:
                for step in range(_CNE_WAIT_STEPS):
                    if not self.current():
                        return
                    self.sm = self.lookup('sm')
                    self.session = self.lookup('session')
                    if self.sm is not None and self.session is not None:
                        break
                    _cne_sleep(_CNE_WAIT_MS)
                else:
                    print(TAG + 'UNAVAILABLE:WAIT')
                    self.dispose()
                    return
                if self.build not in BUILDS:
                    print(TAG + 'UNSUPPORTED_BUILD:build=%s' % self.build)
                    self.dispose()
                    return
                for event in self.__notifyevents__:
                    self.sm.RegisterForNotifyEvent(self, event)
                    self.registered.append(event)
                self.enter()
            except Exception as error:
                print(TAG + 'UNAVAILABLE:run:' + _cne_error(error))
                self.dispose()

        def dispose(self):
            self.active = False
            self.leave()
            for event in self.registered:
                try:
                    self.sm.UnregisterForNotifyEvent(self, event)
                except Exception:
                    pass
            self.registered = []

        def enter(self):
            character = getattr(self.session, 'charid', None)
            if character and character != self.character:
                self.leave()
                self.character = character
                _cne_uthread.new(self.patches.start, self.generation)

        def leave(self):
            self.generation += 1
            self.character = None
            self.patches.finish()

        def OnSessionChanged(self, *args):
            try:
                if self.current():
                    self.enter()
            except Exception as error:
                print(TAG + 'ERROR:session:' + _cne_error(error))

        # The client sends no OnSessionChanged when a character logs off.
        def ProcessSessionReset(self, *args):
            self.leave()

        def ProcessShutdown(self, *args):
            self.leave()

        def OnDisconnect(self, *args):
            self.dispose()

    _cne_previous = getattr(_cne_builtins, _CNE_KEY, None)
    if _cne_previous is not None:
        try:
            _cne_previous.dispose()
        except Exception:
            pass
    _cne_owner = _CneClient(_cne_context, getattr(_cne_previous, 'galaxy', None))
    setattr(_cne_builtins, _CNE_KEY, _cne_owner)
    _cne_uthread.new(_cne_owner.run)
    print(TAG + 'DELIVERED:build=%s' % _cne_owner.build)
except Exception:
    print('CREATE_NEW_EDEN:UNAVAILABLE:DELIVERY')
