    _OL_RING_UNITS = 2000.0
    _OL_RING_WAIT_STEPS = 120
    _OL_RING_WAIT_MS = 1000
    _OL_RING_UNREACHABLE = 2147483647
    _OL_RING_PATHFINDER = ('eve.client.script.util.clientPathfinderService', 'ClientPathfinderService')

    class _OlRingItem(object):
        def __init__(self, item, security, faction):
            self._ol_item = item
            self.securityStatus = security
            self.pseudoSecurity = 0.05 if 0.0 < security < 0.05 else security
            self.factionID = faction or None

        def __getattr__(self, name):
            return getattr(self._ol_item, name)

    class _OlRingCache(object):
        def __init__(self, base, changed):
            self._ol_base = base
            self._ol_changed = changed

        def __getattr__(self, name):
            return getattr(self._ol_base, name)

        def __nonzero__(self):
            return True

        def __len__(self):
            return len(self._ol_base)

        def __contains__(self, key):
            return key in self._ol_changed or key in self._ol_base

        def __getitem__(self, key):
            return self._ol_changed[key] if key in self._ol_changed else self._ol_base[key]

        def Get(self, key, *default):
            return self._ol_changed[key] if key in self._ol_changed else self._ol_base.Get(key, *default)

        def get(self, key, *default):
            return self._ol_changed[key] if key in self._ol_changed else self._ol_base.get(key, *default)

        def iteritems(self):
            for key, item in self._ol_base.iteritems():
                yield key, self._ol_changed.get(key, item)

        def iterkeys(self):
            for key, item in self._ol_base.iteritems():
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

    class _OlRingProbe(object):
        __notifyevents__ = ['ProcessSessionReset', 'ProcessShutdown']

        def __init__(self, owner):
            self.owner = owner
            self.changes = 0
            self.running = None
            self.undo = []
            self.lines = []
            self.rows = {}
            self.links = []
            self.gates = set()
            self.here = 0
            self.routed = False
            self.character = None
            self.waypoints = None
            self.registered = []

        def alive(self, generation):
            return self.running == generation and self.owner.current() and generation == self.owner.generation

        def note(self, step, result):
            line = step + ':' + _ol_text(result).replace('|', '/')
            self.lines.append(line)
            print('RING_GALAXY:PROBE:' + line)

        def send(self):
            lines, self.lines = self.lines, []
            try:
                if lines:
                    self.owner.sm.RemoteSvc(SVC).ReportRingGalaxyProbe('|'.join(lines))
            except Exception as error:
                print('RING_GALAXY:PROBE:send:' + _ol_error(error))

        def run_step(self, generation, name, step):
            if not self.alive(generation):
                return
            try:
                result = step()
            except Exception as error:
                result = 'fail ' + _ol_error(error) + ' ' + _ol_text(error)
            if self.alive(generation):
                self.note(name, result)
            elif self.running is None:
                self.restore()

        def start(self, generation):
            self.running = generation
            try:
                if not self.fetch(generation):
                    return
                self.remember_destination()
                for name, step in (('a', self.step_security), ('b', self.step_readers), ('e', self.step_positions),
                                   ('e.flat', self.step_flat), ('d', self.step_hidden)):
                    self.run_step(generation, name, step)
                self.send()
                for name, step in (('c', self.step_cut), ('f', self.step_links), ('f.route', self.step_route),
                                   ('f.map', self.step_lines), ('f.jump', self.step_jump)):
                    self.run_step(generation, name, step)
                if self.alive(generation):
                    self.owner.mapfog.refresh()
                self.send()
            except Exception as error:
                print('RING_GALAXY:PROBE:start:' + _ol_error(error))

        def fetch(self, generation):
            reason = 'reply'
            for step in range(_OL_RING_WAIT_STEPS):
                if not self.alive(generation):
                    return False
                if _ol_int(getattr(self.owner.session, 'solarsystemid2', 0)):
                    try:
                        reply = self.owner.sm.RemoteSvc(SVC).GetRingGalaxyProbe()
                        if not self.alive(generation):
                            return False
                        reason = _ol_text(_ol_get(reply, 'reason', 'reply'))
                        if _ol_get(reply, 'ok') is True:
                            self.read(reply)
                            return True
                        if reason not in ('RATE_LIMIT', 'NO_SYSTEM', 'NO_CHARACTER'):
                            break
                    except Exception as error:
                        reason = _ol_error(error)
                        break
                _ol_blue.pyos.synchro.SleepWallclock(_OL_RING_WAIT_MS)
            print('RING_GALAXY:PROBE:start:no data ' + reason)
            return False

        def read(self, reply):
            rows = [[_ol_int(part) for part in row] for row in _ol_get(reply, 'systems', ())]
            self.rows = dict((row[0], row) for row in rows)
            self.links = [tuple([_ol_int(part) for part in link]) for link in _ol_get(reply, 'edges', ())]
            self.gates = set([_ol_int(system) for system in _ol_get(reply, 'gates', ())])
            self.here = _ol_int(_ol_get(reply, 'current', 0))

        def service(self, name):
            return self.owner.sm.GetService(name)

        def cfg(self):
            return self.owner.lookup('cfg')

        def security_changed(self):
            self.service('map').securityInfo = None
            self.owner.sm.ScatterEvent('OnCurrentSystemSecurityChanged')

        def step_security(self):
            cfg = self.cfg()
            base = cfg.mapSystemCache
            changed = dict((system, _OlRingItem(base[system], row[4] / 100.0, row[5]))
                           for system, row in self.rows.items())
            proxy = _OlRingCache(base, changed)

            def back():
                if cfg._mapSystemCache is proxy:
                    cfg._mapSystemCache = base
            self.undo.extend([self.security_changed, back])
            cfg._mapSystemCache = proxy
            self.security_changed()
            return 'ok systems=%d current %.2f to %.2f' % (len(changed), base[self.here].securityStatus,
                                                           changed[self.here].securityStatus)

        def step_readers(self):
            here = self.here
            wanted = self.rows[here][4] / 100.0
            security = __import__('eveuniverse.security', fromlist=['get_solar_system_security_level'])
            readers = (('cfg', lambda: self.cfg().mapSystemCache[here].pseudoSecurity),
                       ('eveuniverse', lambda: security.get_solar_system_security_level(here)),
                       ('securitySvc', lambda: self.service('securitySvc').get_modified_security_level(here)),
                       ('map', lambda: self.service('map').GetSystemSecurityValue(here)))
            good, seen = True, []
            for name, reader in readers:
                try:
                    value = reader()
                    good = good and abs(value - wanted) < 0.06
                    seen.append('%s=%.2f' % (name, value))
                except Exception as error:
                    good = False
                    seen.append(name + '=' + _ol_error(error))
            return ('ok ' if good else 'partial ') + ' '.join(seen)

        def map_data(self):
            data = _ol_load(_OL_MAP_PKG + 'mapViewData', 'mapViewData')
            if data is None:
                raise NoClass()
            return data

        def targets(self):
            anchor = self.anchor
            origin = self.rows[self.here]
            return dict((system, tuple([anchor[i] + (row[i + 1] - origin[i + 1]) / 1000.0 * _OL_RING_UNITS
                                        for i in range(3)])) for system, row in self.rows.items())

        def step_positions(self):
            data = self.map_data()
            systems = data.GetKnownUniverseSolarSystems()
            self.anchor = tuple(systems[self.here].mapPosition)
            targets = dict((system, place) for system, place in self.targets().items() if system in systems)
            saved, counts, self.centers = [], [], {}

            def back():
                for item, place in saved:
                    item.mapPosition = place
            self.undo.append(back)
            for getter, key in (('GetKnownUniverseConstellations', 'constellationID'),
                                ('GetKnownUniverseRegions', 'regionID')):
                groups, members = getattr(data, getter)(), {}
                for system, place in targets.items():
                    members.setdefault(getattr(systems[system], key), []).append(place)
                for group, places in members.items():
                    if group in groups:
                        center = tuple([sum(axis) / len(places) for axis in zip(*places)])
                        self.centers[group] = center
                        saved.append((groups[group], groups[group].mapPosition))
                        groups[group].mapPosition = center
                counts.append(len(members))
            for system, place in targets.items():
                saved.append((systems[system], systems[system].mapPosition))
                systems[system].mapPosition = place
            classic = 'unknown'
            try:
                setting = _ol_load(_OL_MAP_PKG + 'settings', 'classic_map_enabled_setting')
                classic = 'on' if setting.is_enabled() else 'off'
            except Exception:
                pass
            return 'ok systems=%d constellations=%d regions=%d classic map %s' % (
                len(targets), counts[0], counts[1], classic)

        def step_flat(self):
            getter = _ol_load('evemap.map2d.coordinateOverrideController', 'get_coordinate_overrider_controller')
            if getter is None:
                raise NoClass()
            scale = _ol_load(_OL_MAP_PKG + 'mapViewConst', 'UNIVERSE_SCALE') or 1.5e-13
            control = getter()
            places = self.targets()
            places.update(self.centers)
            flat = dict((item, (-place[0] / scale, place[2] / scale)) for item, place in places.items())
            for name in ('GetOverridenCoordinates', 'GetOverridenCoordinatesForRegion'):
                self.override(control, name, lambda original: lambda item: flat.get(item) or original(item))
            return 'ok systems=%d' % len(self.rows)

        def override(self, target, name, make):
            wrapped = make(getattr(target, name))

            def back():
                if target.__dict__.get(name) is wrapped:
                    del target.__dict__[name]
            self.undo.append(back)
            setattr(target, name, wrapped)

        def step_hidden(self):
            fog, rows, owner = self.owner.mapfog, self.rows, self.owner
            if 'color' not in fog.patched:
                return 'skip map fog is off'

            def is_hidden(system):
                system = _ol_int(system)
                return _OL_SYSTEM_IDS[0] <= system < _OL_SYSTEM_IDS[1] and system not in rows \
                    and system != _ol_int(getattr(owner.session, 'solarsystemid2', 0)) and owner.current()

            def fog_color(view, system, color):
                sample = view.GetStarColor(system) if color is None else color
                return type(sample)(FOG_COLORS['hide'][:len(sample)])
            self.override(fog, 'is_hidden', lambda original: is_hidden)
            self.override(fog, 'fog_color', lambda original: fog_color)
            systems = self.map_data().GetKnownUniverseSolarSystems()
            hidden = len([system for system in systems if fog.is_hidden(system)])
            return 'ok shown=%d hidden=%d' % (len(systems) - hidden, hidden)

        def pathfinder(self):
            service = self.service('clientPathfinderService')
            for step in range(_OL_RING_WAIT_STEPS):
                if getattr(service, 'initialized', False) or not self.owner.current():
                    break
                _ol_blue.pyos.synchro.SleepWallclock(_OL_RING_WAIT_MS)
            if not getattr(service, 'initialized', False):
                raise NoClass()
            return service

        def rebuild(self, service):
            seen = None
            while seen != self.changes:
                seen = self.changes
                service.ForceUpdatePathfinderCore()

        def jumps(self, service, target):
            count = service.GetJumpCount(self.here, target)
            return 'none' if count is None or count < 0 or count >= _OL_RING_UNREACHABLE else '%d' % count

        def step_cut(self):
            generation = self.running
            service = self.pathfinder()
            if not self.alive(generation):
                return 'stopped'
            holder = _ol_load(*_OL_RING_PATHFINDER)
            original = holder._PATHFINDER_IGNORED_GATES
            gates, near = set(), None
            for jump in self.cfg().mapJumpCache:
                ends = (jump.fromSystemID, jump.toSystemID)
                if ends[0] in self.rows or ends[1] in self.rows:
                    gates.add(jump.stargateID)
                    if near is None and self.here in ends:
                        near = ends[1] if ends[0] == self.here else ends[0]
            before = self.jumps(service, near) if near else 'none'
            ignored = frozenset(original) | gates

            def back():
                if holder._PATHFINDER_IGNORED_GATES is ignored:
                    holder._PATHFINDER_IGNORED_GATES = original
            self.undo.append(back)
            self.routed = True
            self.changes += 1
            holder._PATHFINDER_IGNORED_GATES = ignored
            self.rebuild(service)
            after = self.jumps(service, near) if near else 'none'
            state = 'ok' if near and before == '1' and after != '1' else 'fail'
            return '%s gates=%d real neighbor %s: jumps %s to %s' % (state, len(gates), near, before, after)

        def distances(self):
            links = {}
            for a, b in self.links:
                links.setdefault(a, []).append(b)
                links.setdefault(b, []).append(a)
            found, queue = {self.here: 0}, [self.here]
            for system in queue:
                for other in links.get(system, ()):
                    if other not in found:
                        found[other] = found[system] + 1
                        queue.append(other)
            return found, queue[-1]

        def step_links(self):
            generation = self.running
            service = self.pathfinder()
            if not self.alive(generation):
                return 'stopped'
            extra = [(a, b, None) for a, b in self.links] + [(b, a, None) for a, b in self.links]
            self.override(service, 'GetJumpGateTuple',
                          lambda original: lambda available: list(original(available)) + extra)
            self.routed = True
            self.changes += 1
            self.rebuild(service)
            found, far = self.distances()
            near = sorted([system for system, jumps in found.items() if jumps == 1])[0]
            first, last = self.jumps(service, near), self.jumps(service, far)
            path = len(service.GetPathBetween(self.here, far) or ())
            state = 'ok' if first == '1' and last == '%d' % found[far] else 'fail'
            return '%s links=%d new neighbor %d: jumps %s, far %d: jumps %s of %d path %d' % (
                state, len(self.links), near, first, far, last, found[far], path)

        def step_route(self):
            self.service('starmap').UpdateRoute()
            return 'ok'

        def step_lines(self):
            data = self.map_data()
            before = list(data.IterateJumps())
            original = data.mapJumps
            kind = _ol_load('eve.client.script.ui.shared.maps.mapcommon', 'SOLARSYSTEM_JUMP') or 0
            kept = [jump for jump in before
                    if jump.fromSolarSystemID not in self.rows and jump.toSolarSystemID not in self.rows]
            made = kept + [data.PrimeJumpData(a, b, kind) for a, b in self.links]

            def back():
                if data.mapJumps is made:
                    data.mapJumps = original
            self.undo.append(back)
            data.mapJumps = made
            return 'ok removed=%d added=%d' % (len(before) - len(kept), len(self.links))

        def step_jump(self):
            near = set([system for link in self.links if self.here in link for system in link]) - set([self.here])
            real = len(near & self.gates)
            return 'server gates needed, %d of %d new neighbors have a real gate' % (real, len(near))

        def remember_destination(self):
            try:
                self.character = getattr(self.owner.session, 'charid', None)
                self.waypoints = list(self.service('starmap').GetWaypoints())
                for event in self.__notifyevents__:
                    if event not in self.registered:
                        self.owner.sm.RegisterForNotifyEvent(self, event)
                        self.registered.append(event)
            except Exception as error:
                print('RING_GALAXY:PROBE:destination:' + _ol_error(error))

        def restore_destination(self):
            saved, self.waypoints = self.waypoints, None
            session = self.owner.session
            if saved is None or getattr(session, 'charid', None) not in (None, self.character):
                return
            try:
                starmap = self.service('starmap')
                if set(starmap.GetWaypoints()) - set(saved):
                    here = getattr(session, 'solarsystemid2', None)
                    starmap.SetWaypoints([place for place in saved if place != here])
                    self.owner.lookup('settings').char.WriteToDiskImmediate()
                    print('RING_GALAXY:PROBE:restore:destination')
            except Exception as error:
                print('RING_GALAXY:PROBE:restore:destination:' + _ol_error(error))

        def restore(self):
            while self.undo:
                try:
                    self.undo.pop()()
                except Exception as error:
                    print('RING_GALAXY:PROBE:restore:' + _ol_error(error))
            if self.routed:
                self.routed = False
                self.changes += 1
                _ol_uthread.new(self.restore_route)

        def restore_route(self):
            try:
                service = self.service('clientPathfinderService')
                if getattr(service, 'initialized', False):
                    self.rebuild(service)
                    self.service('starmap').UpdateRoute()
                print('RING_GALAXY:PROBE:restore:ok')
            except Exception as error:
                print('RING_GALAXY:PROBE:restore:' + _ol_error(error))

        def finish(self):
            self.running = None
            self.restore_destination()
            self.restore()

        def dispose(self):
            self.finish()
            events, self.registered = self.registered, []
            for event in events:
                try:
                    self.owner.sm.UnregisterForNotifyEvent(self, event)
                except Exception:
                    pass

        def ProcessSessionReset(self, *args):
            self.finish()

        def ProcessShutdown(self, *args):
            self.finish()

    RING_GALAXY_PROBE = _OlRingProbe
