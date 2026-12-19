import __builtin__
import json
import sys
import types

NEO = 'eve.client.script.ui.shared.neocom.neocom.'
OWNER_KEY = '_evejs_mod_items_browser_client'
STATE_KEY = '_evejs_mod_items_browser_neocom'
OWN_ID = 'modItemsBrowser'
TAG = 'MIB_UI:NEOCOM'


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


class Signal(object):
    def __init__(self, signalName=None):
        self.name = signalName


class Stop(Exception):
    pass


HOOK = []


class Synchro(object):
    @staticmethod
    def SleepWallclock(ms):
        if HOOK:
            HOOK[0](ms)


class Pyos(object):
    synchro = Synchro


class Window(object):
    pass


class FixedButtonExtension(object):
    pass


class BtnDataNode(object):
    def __init__(self, **kw):
        self.kw = kw


class ButtonWindow(object):
    pass


class NeocomSvc(object):
    def __init__(self):
        self._fixedButtonExtensions = []
        self.rebuilds = 0
        self.fixedButtonDataRoot = object()

    def RegisterFixedButtonExtension(self, ext):
        self._fixedButtonExtensions.append(ext)

    def UnregisterFixedButtonExtension(self, ext):
        self._fixedButtonExtensions.remove(ext)

    def _ReconstructFixedButtonDataRoot(self):
        self.rebuilds += 1


class Remote(object):
    def Report(self, *args):
        return None


class Session(object):
    charid = 1


class Boot(object):
    build = 3724492


class SM(object):
    def __init__(self, neo):
        self.neo = neo

    def IsServiceRunning(self, name):
        return True

    def GetService(self, name):
        return self.neo

    def RemoteSvc(self, name):
        return Remote()

    def RegisterForNotifyEvent(self, owner, event):
        pass

    def UnregisterForNotifyEvent(self, owner, event):
        pass


TABLE = {}
WATCH = []


def spawn(fn, *args):
    if getattr(fn, '__name__', '') == 'neocom_watch':
        WATCH.append((fn, args))
    else:
        fn(*args)


fake('uthread', new=spawn)
fake('blue', pyos=Pyos)
fake('carbonui.control.window', Window=Window)
fake(NEO + 'fixedButtonExtension', FixedButtonExtension=FixedButtonExtension, signals=types.ModuleType('signals'))
sys.modules[NEO + 'fixedButtonExtension'].signals.Signal = Signal
FixedButtonExtension.__module__ = NEO + 'fixedButtonExtension'
fake(NEO + 'btnData.btnDataNode', BtnDataNode=BtnDataNode)
fake(NEO + 'buttons.buttonWindow', ButtonWindow=ButtonWindow)
fake(NEO + 'neocomConst', BTNTYPE_WINDOW=0)
fake(NEO + 'neocomButtonClasses', NEOCOM_BUTTON_CLASSES_BY_ID=TABLE)


class Capture(object):
    def __init__(self):
        self.lines = []

    def write(self, text):
        self.lines.extend([line for line in text.split('\n') if line])


def deliver(path, sm):
    capture = Capture()
    real = sys.stdout
    sys.stdout = capture
    scope = {'__builtins__': __builtins__, '_mib_context': {'sm': sm, 'session': Session(), 'boot': Boot()}}
    try:
        exec(compile(open(path).read(), path, 'exec'), scope)
    finally:
        sys.stdout = real
    return [line for line in capture.lines if line.startswith(TAG)], getattr(__builtin__, OWNER_KEY)


def tick(action):
    fn, args = WATCH[-1]
    sleeps = []

    def hook(ms):
        sleeps.append(ms)
        if len(sleeps) > 1:
            raise Stop()
        action()
    capture = Capture()
    real = sys.stdout
    sys.stdout = capture
    HOOK.append(hook)
    try:
        fn(*args)
        ended = True
    except Stop:
        ended = False
    finally:
        del HOOK[:]
        sys.stdout = real
    return [len(sleeps), ended, [line for line in capture.lines if line.startswith(TAG)]]


def own(neo):
    return [len(neo._fixedButtonExtensions), TABLE.get(OWN_ID) is getattr(__builtin__, STATE_KEY, {}).get('cls')]


def main(path):
    out = {}
    neo = NeocomSvc()
    sm = SM(neo)
    lines, owner = deliver(path, sm)
    out['first'] = own(neo) + [lines, len(WATCH)]

    def reset_list():
        neo._fixedButtonExtensions = []
    out['watchReset'] = tick(reset_list) + own(neo)

    def next_generation():
        owner.generation += 1
    out['watchEnd'] = tick(next_generation) + own(neo)

    owner.dispose()
    out['disposed'] = [len(neo._fixedButtonExtensions), OWN_ID in TABLE]
    print('RESULT:' + json.dumps(out))


main(sys.argv[1])
