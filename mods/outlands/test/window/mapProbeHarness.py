import __builtin__
import hashlib
import json
import sys
import types

OWNER_KEY = '_evejs_outlands_client'
PKG = 'eve.client.script.ui.shared.mapView.'
CALLS = []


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


def called(name):
    def method(self, *args):
        CALLS.append(name)
    method.__name__ = name
    return method


class Synchro(object):
    @staticmethod
    def SleepWallclock(ms):
        pass


class Pyos(object):
    synchro = Synchro


class Container(object):
    pass


class MapView(Container):
    _GetModifiedStarColor = called('MapView._GetModifiedStarColor')
    _UpdateStarColor = called('MapView._UpdateStarColor')
    GetLineColor = called('MapView.GetLineColor')
    UpdateLineColorAndWidth = called('MapView.UpdateLineColorAndWidth')


class MapViewFiltered(MapView):
    GetStarColor = called('MapViewFiltered.GetStarColor')


class MapViewWorld(MapViewFiltered):
    def _GetModifiedStarColor(self, solarSystemID, boldSystemIDs, spriteMode):
        CALLS.append('MapViewWorld._GetModifiedStarColor')

    ApplyStarColors = called('MapViewWorld.ApplyStarColors')
    UpdateMapViewColorMode = called('MapViewWorld.UpdateMapViewColorMode')


class MarkerBase(object):
    pass


class MarkerSolarSystemBased(MarkerBase):
    pass


class MarkerLabelSolarSystem(MarkerSolarSystemBased):
    GetLabelText = called('MarkerLabelSolarSystem.GetLabelText')
    UpdateLabelText = called('MarkerLabelSolarSystem.UpdateLabelText')
    LoadTooltipPanel = called('MarkerLabelSolarSystem.LoadTooltipPanel')


class MapViewSolarSystem:
    LoadSolarSystemDetails = called('MapViewSolarSystem.LoadSolarSystemDetails')


CLASSES = (MapView, MapViewFiltered, MapViewWorld, MarkerLabelSolarSystem, MapViewSolarSystem)


def snapshot():
    return [sorted(cls.__dict__.items()) for cls in CLASSES]


def fp(cls, name):
    return hashlib.sha256(cls.__dict__[name].__code__.co_code).hexdigest()[:8]


class Session(object):
    charid = 1
    solarsystemid2 = 30000142


class Boot(object):
    build = 3724492


class SM(object):
    def IsServiceRunning(self, name):
        return False

    def RegisterForNotifyEvent(self, owner, event):
        pass

    def UnregisterForNotifyEvent(self, owner, event):
        pass


fake('uthread', new=lambda fn, *args: fn(*args))
fake('blue', pyos=Pyos)
fake(PKG + 'mapView', MapView=MapView)
fake(PKG + 'mapViewFiltered', MapViewFiltered=MapViewFiltered)
fake(PKG + 'mapViewWorld', MapViewWorld=MapViewWorld)
fake(PKG + 'markers.mapMarkerSolarSystem', MarkerLabelSolarSystem=MarkerLabelSolarSystem)
fake(PKG + 'mapViewSolarSystem', MapViewSolarSystem=MapViewSolarSystem)


class Capture(object):
    def __init__(self):
        self.lines = []

    def write(self, text):
        self.lines.extend([line for line in text.split('\n') if line])


def run(source):
    before = snapshot()
    capture = Capture()
    real = sys.stdout
    sys.stdout = capture
    try:
        scope = {'__builtins__': __builtins__, '_ol_context': {'sm': SM(), 'session': Session(), 'boot': Boot()}}
        exec(compile(source, 'outlands.py', 'exec'), scope)
        getattr(__builtin__, OWNER_KEY).OnDisconnect()
    finally:
        sys.stdout = real
    sys.stderr.write('\n'.join(capture.lines) + '\n')
    lines = [line for line in capture.lines if line.startswith('OUTLANDS_UI:MAP_PROBE')]
    return [lines, snapshot() == before]


def main():
    probing, quiet = [open(path).read() for path in sys.argv[1:3]]
    out = {
        'probe': run(probing),
        'quiet': run(quiet),
        'calls': CALLS,
        'fp': {
            'world': fp(MapViewWorld, '_GetModifiedStarColor'),
            'called': fp(MapView, '_GetModifiedStarColor'),
        },
    }
    print('RESULT:' + json.dumps(out))


main()
