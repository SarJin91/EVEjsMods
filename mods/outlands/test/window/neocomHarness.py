import __builtin__
import json
import sys
import types

NEO = 'eve.client.script.ui.shared.neocom.neocom.'
OWNER_KEY = '_evejs_outlands_client'
STATE_KEY = '_evejs_outlands_neocom'
OWN_ID = 'outlandsStations'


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


class Paths(object):
    @staticmethod
    def exists(path):
        return False


class Window(object):
    pass


class FixedButtonExtension(object):
    pass


class BtnDataNode(object):
    def __init__(self, **kw):
        self.kw = kw
        self.parent = kw.get('parent')
        self.children = []
        self.closed = False
        if isinstance(self.parent, BtnDataNode):
            self.parent.children.append(self)

    def Remove(self):
        if self.parent is not None:
            self.parent.children.remove(self)
        self.parent = None

    def SetClosed(self):
        self.closed = True

    def RemoveChildWindow(self, wndInstanceID):
        for child in list(self.children):
            child.Remove()
        if not self.children:
            self.Remove()


class ButtonWindow(object):
    clicks = []
    fail = False

    def OnClickCommand(self, *args):
        if ButtonWindow.fail:
            raise RuntimeError('vendor click')
        ButtonWindow.clicks.append(list(args))


class Foreign(object):
    pass


class NeocomSvc(object):
    def __init__(self):
        self._fixedButtonExtensions = []
        self.rebuilds = 0
        self.fixedButtonDataRoot = object()

    @property
    def ext(self):
        return self._fixedButtonExtensions

    def RegisterFixedButtonExtension(self, ext):
        self._fixedButtonExtensions.append(ext)

    def UnregisterFixedButtonExtension(self, ext):
        self._fixedButtonExtensions.remove(ext)

    def _ReconstructFixedButtonDataRoot(self):
        self.rebuilds += 1


class Session(object):
    charid = 1


class Boot(object):
    build = 3724492


class SM(object):
    def __init__(self, neo):
        self.neo = neo
        self.registered = []

    def IsServiceRunning(self, name):
        return True

    def GetService(self, name):
        return self.neo

    def RegisterForNotifyEvent(self, owner, event):
        self.registered.append(event)

    def UnregisterForNotifyEvent(self, owner, event):
        self.registered.remove(event)


TABLE = {'shipwing': Foreign, 'blueprintresearch': Foreign}
WATCH = []


def spawn(fn, *args):
    if getattr(fn, '__name__', '') == 'neocom_watch':
        WATCH.append((fn, args))
    else:
        fn(*args)


fake('uthread', new=spawn)
fake('blue', pyos=Pyos, paths=Paths)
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


LAST = {}


def deliver(path, sm):
    capture = Capture()
    real = sys.stdout
    sys.stdout = capture
    scope = {'__builtins__': __builtins__, '_ol_context': {'sm': sm, 'session': Session(), 'boot': Boot()}}
    try:
        code = compile(open(path).read(), path, 'exec')
        exec(code, scope)
    finally:
        sys.stdout = real
    sys.stderr.write('\n'.join(capture.lines) + '\n')
    LAST['scope'] = scope
    return [line for line in capture.lines if line.startswith('OUTLANDS_UI:NEOCOM')], getattr(__builtin__, OWNER_KEY)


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
    return [sleeps, ended, [line for line in capture.lines if line.startswith('OUTLANDS_UI:NEOCOM')]]


def watch_cases(owner, sm):
    out = {}
    neo = sm.neo
    old = neo.ext[0]

    def reset_list():
        neo._fixedButtonExtensions = []
    out['watchReset'] = tick(reset_list) + own(neo) + [neo.ext[0] is not old]

    fresh = NeocomSvc()

    def new_service():
        sm.neo = fresh
    out['watchService'] = tick(new_service) + own(fresh) + [len(neo.ext)]

    def bare():
        fresh.saved = fresh._fixedButtonExtensions
        del fresh._fixedButtonExtensions
    out['watchBare'] = tick(bare)
    fresh._fixedButtonExtensions = fresh.saved
    out['watchBare'] += own(fresh)

    mine = TABLE[OWN_ID]

    def foreign():
        TABLE[OWN_ID] = Foreign
    out['watchTaken'] = tick(foreign) + [len(fresh.ext), TABLE[OWN_ID] is Foreign]
    TABLE[OWN_ID] = mine

    out['watchDispose'] = tick(owner.OnDisconnect) + [len(fresh.ext), OWN_ID in TABLE, len(sm.registered)]
    return out


def window_poll(owner):
    window = LAST['scope']['_StationsWindow']
    return [window(owner, owner.generation, None).poll_s, window(owner, owner.generation, {'pollSeconds': 7}).poll_s]


def own(neo):
    return [len(neo.ext), TABLE.get(OWN_ID) is getattr(__builtin__, STATE_KEY, {}).get('cls'),
            TABLE.get('shipwing') is Foreign and TABLE.get('blueprintresearch') is Foreign]


def reset():
    owner = getattr(__builtin__, OWNER_KEY, None)
    if owner is not None:
        owner.dispose()
    for key in (OWNER_KEY, STATE_KEY):
        if hasattr(__builtin__, key):
            delattr(__builtin__, key)
    TABLE.clear()
    TABLE['shipwing'] = Foreign
    TABLE['blueprintresearch'] = Foreign


class Live(object):
    closed = False

    def live(self):
        return True

    def close(self):
        Live.closed = True


def main(on_path, off_path, poll_path):
    out = {}
    neo = NeocomSvc()
    sm = SM(neo)
    lines, owner = deliver(on_path, sm)
    data = neo.ext[0].create_button_data('parent').kw
    wnd = data['wndCls']
    out['first'] = own(neo) + [lines, neo.ext[0].sort_priority, data['btnID'], data['label'], data['isRemovable'],
                               wnd.default_windowID, issubclass(wnd, Window), sorted(sm.registered)]
    root = BtnDataNode()
    node = neo.ext[0].create_button_data(root)
    BtnDataNode(parent=node)
    node.RemoveChildWindow(7)
    out['close'] = [node.parent is root, node in root.children, len(node.children), node.closed]

    deliver(on_path, sm)
    out['again'] = own(neo) + [owner.current(), len(sm.registered)]

    owner = getattr(__builtin__, OWNER_KEY)
    owner.session.charid = 2
    owner.OnSessionChanged()
    out['session'] = own(neo) + [neo.rebuilds > 0]

    out['poll'] = window_poll(owner)
    sec_text = LAST['scope']['_ol_sec_text']
    out['sec'] = [sec_text(None), sec_text(1), sec_text(-3), sec_text(9)]
    opened = []
    owner.open_stations = lambda generation, payload: opened.append(payload)
    button = TABLE[OWN_ID]()
    button.OnClickCommand('click')
    owner.window = Live()
    button.OnClickCommand('click')
    out['click'] = [opened, Live.closed, owner.window is not None, ButtonWindow.clicks]
    ButtonWindow.fail = True
    button.OnClickCommand('click')
    ButtonWindow.fail = False
    out['clickFallback'] = [Live.closed, owner.window]

    out.update(watch_cases(owner, sm))
    out['disposed'] = [len(sm.neo.ext), OWN_ID in TABLE, TABLE.get('shipwing') is Foreign, len(sm.registered)]
    neo = NeocomSvc()

    reset()
    TABLE[OWN_ID] = Foreign
    lines, owner = deliver(on_path, SM(neo))
    out['taken'] = [lines, len(neo.ext), TABLE.get(OWN_ID) is Foreign]
    owner.dispose()
    out['takenDispose'] = [TABLE.get(OWN_ID) is Foreign, TABLE.get('shipwing') is Foreign]

    reset()
    saved = sys.modules[NEO + 'neocomConst']
    sys.modules[NEO + 'neocomConst'] = None
    lines, owner = deliver(on_path, SM(neo))
    sys.modules[NEO + 'neocomConst'] = saved
    out['missing'] = [lines, len(neo.ext), OWN_ID in TABLE]

    reset()
    spawned = len(WATCH)
    lines, owner = deliver(off_path, SM(neo))
    out['off'] = [lines, len(neo.ext), OWN_ID in TABLE, len(WATCH) - spawned]
    reset()

    lines, owner = deliver(poll_path, SM(neo))
    out['pollServer'] = window_poll(owner)
    reset()

    print('RESULT:' + json.dumps(out))


main(sys.argv[1], sys.argv[2], sys.argv[3])
