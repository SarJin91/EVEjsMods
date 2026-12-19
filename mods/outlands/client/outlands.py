try:
    import __builtin__ as _ol_builtins
    import time as _ol_time
    import uthread as _ol_uthread
    import blue as _ol_blue
    import hashlib as _ol_hashlib
    import weakref as _ol_weakref

    BUILDS = (3396210, 3724492)
    SVC = 'outlandsSvc'
    NOTIFY_OPEN = 'OnOutlandsStationsOpen'
    MAP_FOG = True
    MAP_FOG_STYLE = 'dim'
    MAP_PROBE = False
    WINDOW_ID = 'outlandsStations1'
    CAPTION = 'Outlands - My stations'
    MIN_SIZE = (620, 420)
    WIDTH = 760
    HEIGHT = 560
    NEOCOM_ENABLED = True
    POLL_SECONDS = 10
    POLL_RANGE = (3, 120)
    RETRY_MAX_MS = 2000
    FETCH_TRIES = 3
    TICK_MS = 1000
    MAX_TEXT = 96
    HEAD_H = 40
    CHIP_W = 104
    CHIP_H = 24
    STATUS_H = 22
    CARD_H = 120
    ART_W = 112
    ART = 96
    BADGE = 24
    ACTIONS_W = 128
    BAR_W = 260
    BAR_H = 6
    FULL_PCT = 90
    SYSTEM_TYPE_ID = 5
    EMPTY_TEXT = ('No outlands stations yet. Buy an Outlands Shelter Blueprint in the Custom Types shop, build it '
                  'and launch it from your cargo hold while in a player corporation.')
    BUSY_NOTE = 'The server is busy, try again in a moment.'
    SIZES = ('mini', 'standard', 'huge')
    SIZE_NAME = {'mini': 'Shelter', 'standard': 'Station', 'huge': 'Citadel'}
    SIZE_LETTER = {'mini': 'S', 'standard': 'T', 'huge': 'C'}
    SIZE_COLOR = {'mini': (0.32, 0.76, 0.86, 0.95), 'standard': (0.42, 0.62, 0.90, 0.95),
                  'huge': (0.66, 0.46, 0.90, 0.95)}
    GREEN = (0.36, 0.82, 0.38, 0.95)
    AMBER = (0.90, 0.66, 0.22, 0.95)
    RED = (0.86, 0.34, 0.30, 0.95)
    GREY = (0.55, 0.55, 0.55, 0.80)
    STATUS_TEXT = {'ANCHORING': 'Anchoring', 'ONLINING': 'Onlining', 'ONLINE': 'Online', 'LOW_POWER': 'Low power',
                   'ABANDONED': 'Abandoned', 'REINFORCED': 'Reinforced', 'VULNERABLE': 'Vulnerable',
                   'UNANCHORING': 'Unanchoring', 'DESTROYED': 'Destroyed - your items are in asset safety',
                   'UNKNOWN': 'Unknown state'}
    STATUS_COLOR = {'ONLINE': GREEN, 'LOW_POWER': AMBER, 'ANCHORING': AMBER, 'ONLINING': AMBER,
                    'UNANCHORING': AMBER, 'REINFORCED': RED, 'VULNERABLE': RED, 'ABANDONED': RED,
                    'DESTROYED': GREY, 'UNKNOWN': GREY}
    REASON_TEXT = {'UNAVAILABLE': 'the window is off on this server', 'NO_CHARACTER': 'no character',
                   'INTERNAL': 'server error'}
    BAR_BACK = (1.0, 1.0, 1.0, 0.10)
    ICON_BACK = (0.20, 0.27, 0.34, 0.90)
    CARD_BACK = (1.0, 1.0, 1.0, 0.04)
    CHIP_BACK = (1.0, 1.0, 1.0, 0.07)

    _OL_KEY = '_evejs_outlands_client'
    _OL_WAIT_STEPS = 240
    _OL_WAIT_MS = 500
    _OL_CONST_MODULES = ('carbonui.uiconst', 'carbonui.const')
    _OL_WINDOW_CLASSES = (
        ('carbon', 'carbonui.control.window', 'Window'),
        ('eve', 'eve.client.script.ui.control.eveWindow', 'Window'),
    )
    _OL_BUTTON_CLASSES = (
        ('carbon', 'carbonui.control.button', 'Button'),
        ('eve', 'eve.client.script.ui.control.buttons', 'Button'),
    )
    _OL_CONT_CLASSES = (
        ('carbon', 'carbonui.primitives.container', 'Container'),
    )
    _OL_LABEL_CLASSES = (
        ('eve', 'eve.client.script.ui.control.eveLabel', 'EveLabelSmall'),
        ('carbon', 'carbonui.control.label', 'Label'),
    )
    _OL_MEDIUM_CLASSES = (
        ('eve', 'eve.client.script.ui.control.eveLabel', 'EveLabelMedium'),
        ('carbon', 'carbonui.control.label', 'Label'),
    )
    _OL_HEAD_CLASSES = (
        ('eve', 'eve.client.script.ui.control.eveLabel', 'EveLabelLarge'),
        ('eve', 'eve.client.script.ui.control.eveLabel', 'EveLabelMedium'),
        ('carbon', 'carbonui.control.label', 'Label'),
    )
    _OL_SCROLL_CLASSES = (
        ('carbon', 'carbonui.control.scrollContainer', 'ScrollContainer'),
    )
    _OL_FILL = ('carbonui.primitives.fill', 'Fill')
    _OL_ICON_MODULE = 'eve.client.script.ui.control.eveIcon'
    _OL_MAP = ('eve.client.script.ui.shared.mapView.mapViewUtil', 'OpenMap')
    _OL_NEO = 'eve.client.script.ui.shared.neocom.neocom.'
    _OL_NEO_CLASSES = (
        ('ext', ('fixedButtonExtension',), 'FixedButtonExtension'),
        ('btn', ('btnData.btnDataNode', 'btnData'), 'BtnDataNode'),
        ('cls', ('buttons.buttonWindow', 'neocomButtons.buttonWindow'), 'ButtonWindow'),
        ('const', ('neocomConst',), 'BTNTYPE_WINDOW'),
        ('map', ('neocomButtonClasses',), 'NEOCOM_BUTTON_CLASSES_BY_ID'),
    )
    _OL_NEO_KEY = '_evejs_outlands_neocom'
    _OL_NEO_ID = 'outlandsStations'
    _OL_NEO_ICONS = ('res:/UI/Texture/WindowIcons/structurebrowser.png', 'res:/UI/Texture/WindowIcons/station.png')
    _OL_NEO_SORT = 42
    _OL_NEO_TRIES = 90
    _OL_NEO_RETRY_MS = 2000
    _OL_NEO_WATCH_MS = 5000
    _OL_PROBE_LINES = 64
    _OL_MAP_PKG = 'eve.client.script.ui.shared.mapView.'
    _OL_MAP_PROBE = (
        ('mapViewWorld', 'MapViewWorld', ('_GetModifiedStarColor', 'ApplyStarColors', 'UpdateMapViewColorMode')),
        ('mapViewFiltered', 'MapViewFiltered', ('GetExtraMouseOverInfoForItemID', 'GetStarColor')),
        ('mapView', 'MapView', ('_GetModifiedStarColor', '_UpdateStarColor', 'GetLineColor',
                                'UpdateLineColorAndWidth')),
        ('markers.mapMarkerSolarSystem', 'MarkerLabelSolarSystem', ('GetLabelText', 'UpdateLabelText',
                                                                     'LoadTooltipPanel')),
        ('systemMapHandler', 'SystemMapHandler', ('LoadSolarSystemMap', 'LoadCelestials')),
        ('mapViewSolarSystem', 'MapViewSolarSystem', ('LoadSolarSystemDetails',)),
    )
    _OL_MAP_FPS = (
        ('color', 'mapViewWorld', 'MapViewWorld', '_GetModifiedStarColor', ('9ec0a930',)),
        ('label', 'markers.mapMarkerSolarSystem', 'MarkerLabelSolarSystem', 'GetLabelText', ('a8e0f5c6',)),
        ('tooltip', 'markers.mapMarkerSolarSystem', 'MarkerLabelSolarSystem', 'LoadTooltipPanel', ('04959d97',)),
        ('mouse', 'mapViewFiltered', 'MapViewFiltered', 'GetExtraMouseOverInfoForItemID', ('16676ce5',)),
        ('system', 'systemMapHandler', 'SystemMapHandler', 'LoadSolarSystemMap', ('8fd12e4a',)),
        ('celestials', 'systemMapHandler', 'SystemMapHandler', 'LoadCelestials', ('ed70017b',)),
        ('lines', 'mapView', 'MapView', 'UpdateLineColorAndWidth', ('42934117',)),
    )
    _OL_FOG_IDS = {'label': ('markerID', 'itemID'), 'tooltip': ('itemID', 'markerID'), 'system': ('solarsystemID',),
                   'celestials': ('solarsystemID',)}
    FOG_COLORS = {'dim': (0.12, 0.12, 0.14, 0.35), 'hide': (0.0, 0.0, 0.0, 0.0)}
    LINE_FOG_FACTOR = 0.15
    _OL_SYSTEM_IDS = (30000000, 33000000)
    _OL_SUN_GROUPS = (6, 995)
    _OL_FOG_VIEWS = 8
    _OL_FOG_MARKERS = 256
    _OL_FOG_RETRY_MAX_MS = 60000

    class NoClass(Exception):
        pass

    class NoParent(Exception):
        pass

    class NoWindow(Exception):
        pass

    def _ol_error(error):
        try:
            return 'err:' + type(error).__name__
        except Exception:
            return 'err:Exception'

    def _ol_text(value):
        try:
            text = '%s' % (value,)
        except Exception:
            text = '?'
        return str(''.join([c if 32 <= ord(c) < 127 else '?' for c in text])[:MAX_TEXT])

    def _ol_load(module, attribute):
        try:
            return getattr(__import__(module, fromlist=[attribute]), attribute, None)
        except Exception:
            return None

    def _ol_pick(candidates):
        for variant, module, attribute in candidates:
            found = _ol_load(module, attribute)
            if found is not None:
                return variant, found
        return None, None

    def _ol_uiconst():
        for module in _OL_CONST_MODULES:
            if _ol_load(module, 'TOTOP') is not None:
                return __import__(module, fromlist=['TOTOP'])
        raise NoClass()

    def _ol_place(cls, extra, **kw):
        if extra:
            try:
                merged = dict(kw)
                merged.update(extra)
                return cls(**merged)
            except Exception:
                pass
        return cls(**kw)

    def _ol_int(value):
        try:
            return int(value)
        except Exception:
            return 0

    def _ol_get(reply, key, default=None):
        try:
            value = reply.get(key)
        except Exception:
            return default
        return default if value is None else value

    def _ol_records(fields, values):
        names = [_ol_text(name) for name in (fields or ())]
        out = []
        for value in values or ():
            try:
                out.append(dict(zip(names, list(value))))
            except Exception:
                pass
        return out

    def _ol_tint(control, rgba):
        try:
            setter = getattr(control, 'SetRGBA', None)
            if setter is not None:
                setter(*rgba)
            else:
                control.color = rgba
        except Exception:
            pass

    def _ol_destroyed(win):
        try:
            return bool(getattr(win, 'destroyed', False))
        except Exception:
            return True

    def _ol_poll(value):
        number = _ol_int(value)
        return max(POLL_RANGE[0], min(POLL_RANGE[1], number)) if number else POLL_SECONDS

    def _ol_clock(seconds):
        seconds = _ol_int(seconds)
        if seconds <= 0:
            return 'any moment'
        days, rest = divmod(seconds, 86400)
        hours, rest = divmod(rest, 3600)
        minutes, secs = divmod(rest, 60)
        if days:
            return '%dd %02dh %02dm' % (days, hours, minutes)
        if hours:
            return '%dh %02dm %02ds' % (hours, minutes, secs)
        return '%dm %02ds' % (minutes, secs)

    def _ol_number(value):
        return '{:,}'.format(max(0, _ol_int(value)))

    def _ol_hex(rgba):
        return '0x%02x%02x%02x%02x' % tuple(int(max(0.0, min(1.0, part)) * 255) for part in (rgba[3],) + rgba[:3])

    def _ol_sec_color(tenths):
        if tenths >= 5:
            return GREEN
        return AMBER if tenths >= 1 else RED

    def _ol_sec_text(value):
        if value is None or isinstance(value, bool):
            return ''
        tenths = _ol_int(value)
        return ' <color=%s>%.1f</color>' % (_ol_hex(_ol_sec_color(tenths)), tenths / 10.0)

    def _ol_neo_state():
        state = getattr(_ol_builtins, _OL_NEO_KEY, None)
        if not isinstance(state, dict):
            state = {}
            setattr(_ol_builtins, _OL_NEO_KEY, state)
        return state

    def _ol_neo(key):
        for name, modules, attribute in _OL_NEO_CLASSES:
            for module in modules if name == key else ():
                found = _ol_load(_OL_NEO + module, attribute)
                if found is not None:
                    return found
        return None

    def _ol_neo_icon():
        for path in _OL_NEO_ICONS:
            try:
                if _ol_blue.paths.exists(path):
                    return path
            except Exception:
                break
        return _OL_NEO_ICONS[0]

    def _ol_window_class(base):
        state = _ol_neo_state()
        made = state.get('wnd')
        if base is None or (made is not None and base in made.__bases__):
            return made if base is not None else None

        class OutlandsStationsWindow(base):
            default_windowID = WINDOW_ID
            default_caption = CAPTION
            default_iconNum = _ol_neo_icon()
        state['wnd'] = OutlandsStationsWindow
        return OutlandsStationsWindow

    def _ol_neo_rebuild(neo):
        if getattr(neo, 'fixedButtonDataRoot', None) is not None:
            try:
                neo._ReconstructFixedButtonDataRoot()
            except Exception as error:
                print('OUTLANDS_UI:NEOCOM:rebuild:' + _ol_error(error))

    def _ol_neo_close(data):
        try:
            for child in list(data.children):
                child.Remove()
            data.SetClosed()
        except Exception as error:
            print('OUTLANDS_UI:NEOCOM:close:' + _ol_error(error))

    def _ol_neo_lost(sm):
        try:
            made = _ol_neo_state().get('ext')
            exts = getattr(made and sm.GetService('neocom'), '_fixedButtonExtensions', None)
            return exts is not None and made not in exts
        except Exception as error:
            print('OUTLANDS_UI:NEOCOM:watch:' + _ol_error(error))

    class _OlWindow(object):
        TAG = 'window'

        def __init__(self, owner, generation):
            self.owner = owner
            self.generation = generation
            self.win = None
            self.alive = True
            self.const = None
            self.classes = {}
            self.req = 0
            self.fetching = 0
            self.status = None

        def live(self):
            return self.alive and self.win is not None and not _ol_destroyed(self.win) \
                and self.owner.current() and self.generation == self.owner.generation

        def open_window(self, wrap=None):
            self.const = _ol_uiconst()
            window = _ol_pick(_OL_WINDOW_CLASSES)[1]
            if window is None:
                raise NoWindow()
            if wrap is not None:
                try:
                    window = wrap(window) or window
                except Exception as error:
                    print('OUTLANDS_UI:NEOCOM:window:' + _ol_error(error))
            try:
                win = window.Open(windowID=WINDOW_ID, caption=CAPTION, minSize=MIN_SIZE, width=WIDTH, height=HEIGHT)
            except TypeError:
                win = window.Open(windowID=WINDOW_ID, caption=CAPTION)
            if win is None and hasattr(window, 'GetIfOpen'):
                win = window.GetIfOpen(windowID=WINDOW_ID)
            if win is None:
                raise NoWindow()
            self.win = win
            self.hook_close(win)
            body = None
            for where in ('content', 'main', 'sr'):
                try:
                    if where == 'content':
                        body = getattr(win, 'content', None)
                    elif where == 'main':
                        body = win.GetMainArea()
                    else:
                        body = win.sr.main
                except Exception:
                    body = None
                if body is not None:
                    break
            if body is None:
                raise NoParent()
            self.flush(body)
            return body

        def hook_close(self, win):
            def closed(*a, **k):
                self.alive = False
            try:
                signal = getattr(win, 'on_close', None)
                if signal is not None and hasattr(signal, 'connect'):
                    signal.connect(closed)
                    return
                for name in ('OnClose', '_OnClose'):
                    original = getattr(win, name, None)
                    if callable(original):
                        def wrapped(*a, **k):
                            try:
                                return original(*a, **k)
                            finally:
                                closed()
                        setattr(win, name, wrapped)
                        return
            except Exception:
                pass

        def close(self):
            self.alive = False
            win, self.win = self.win, None
            try:
                if win is not None:
                    win.Close()
            except Exception:
                pass

        def scroll_box(self, parent):
            const = self.const
            scroll = _ol_pick(_OL_SCROLL_CLASSES)[1]
            try:
                box = scroll(parent=parent, align=const.TOALL) if scroll is not None else None
            except Exception:
                box = None
            if box is None:
                box = self.cont(parent, const.TOALL, {'clipChildren': True})
            return box

        def call_limited(self, generation, req, method, *args):
            for attempt in range(FETCH_TRIES):
                if not self.live() or generation != self.generation or (req is not None and req != self.req):
                    return None
                reply = getattr(self.owner.sm.RemoteSvc(SVC), method)(*args)
                if _ol_get(reply, 'reason') != 'RATE_LIMIT':
                    return reply
                wait = _ol_int(_ol_get(reply, 'retryMs', RETRY_MAX_MS))
                _ol_blue.pyos.synchro.SleepWallclock(max(50, min(RETRY_MAX_MS, wait)))
            if self.live() and (req is None or req == self.req):
                self.note(BUSY_NOTE)
            return None

        def make(self, kind, candidates):
            found = self.classes.get(kind)
            if found is None:
                found = _ol_pick(candidates)[1]
                if found is None:
                    raise NoClass()
                self.classes[kind] = found
            return found

        def cont(self, parent, align, extra=None, **kw):
            cls = self.make('container', _OL_CONT_CLASSES)
            return _ol_place(cls, extra, parent=parent, align=align, **kw)

        def fill(self, parent, color, align=None, **kw):
            cls = _ol_load(*_OL_FILL)
            if cls is None:
                return None
            base = dict(parent=parent, align=self.const.TOALL if align is None else align, color=color)
            for key in ('width', 'height'):
                if key in kw:
                    base[key] = kw.pop(key)
            try:
                return _ol_place(cls, kw, **base)
            except Exception:
                return None

        def text(self, parent, value, align, kind='label', extra=None, **kw):
            ladder = {'label': _OL_LABEL_CLASSES, 'medium': _OL_MEDIUM_CLASSES, 'head': _OL_HEAD_CLASSES}[kind]
            cls = self.make(kind, ladder)
            return _ol_place(cls, extra, parent=parent, text=value, align=align, **kw)

        def button(self, parent, value, func, align, extra=None):
            cls = self.make('button', _OL_BUTTON_CLASSES)
            return _ol_place(cls, extra, parent=parent, label=value, func=func, align=align)

        def set_text(self, label, value):
            if label is None:
                return
            try:
                label.text = value
            except Exception:
                try:
                    label.SetText(value)
                except Exception:
                    pass

        def flush(self, container):
            if container is None:
                return
            try:
                container.Flush()
            except Exception:
                for child in list(getattr(container, 'children', None) or ()):
                    try:
                        child.Close()
                    except Exception:
                        pass

        def note(self, value):
            self.set_text(self.status, value)

        def guard(self, func, *args):
            def call(*a, **k):
                try:
                    if self.live():
                        func(*args)
                except Exception as error:
                    print('OUTLANDS_UI:ERROR:' + self.TAG + ':' + _ol_error(error))
            return call

        def letter(self, parent, size, letter, color):
            const = self.const
            box = self.cont(parent, const.CENTER, width=size, height=size, state=const.UI_DISABLED)
            self.text(box, letter, const.CENTER, 'medium' if size >= 48 else 'label')
            self.fill(box, color)
            return box

        def type_icon(self, parent, type_ids, size, align):
            const = self.const
            cls = _ol_load(_OL_ICON_MODULE, 'Icon')
            for type_id in type_ids:
                if cls is None or _ol_int(type_id) <= 0:
                    continue
                made = None
                try:
                    made = cls(parent=parent, align=align, width=size, height=size, state=const.UI_DISABLED)
                    try:
                        made.LoadIconByTypeID(typeID=_ol_int(type_id), ignoreSize=True)
                    except TypeError:
                        made.LoadIconByTypeID(typeID=_ol_int(type_id))
                    return made
                except Exception as error:
                    print('OUTLANDS_UI:ICON:' + _ol_error(error))
                    try:
                        if made is not None:
                            made.Close()
                    except Exception:
                        pass
            return None

        def bar(self, parent, color):
            const = self.const
            strip = self.cont(parent, const.TOTOP, {'padTop': 2}, height=BAR_H)
            inner = self.cont(strip, const.TOLEFT, width=BAR_W)
            front = self.fill(inner, color, const.TOLEFT, width=0)
            self.fill(inner, BAR_BACK)
            return strip, front

    class _StationsWindow(_OlWindow):
        TAG = 'stations'

        def __init__(self, owner, generation, payload):
            _OlWindow.__init__(self, owner, generation)
            self.poll_s = _ol_poll(_ol_get(payload, 'pollSeconds', POLL_SECONDS))
            self.rows = []
            self.recs = []
            self.chips = {}
            self.list_sig = None
            self.fetched_at = 0.0
            self.listbox = None
            self.can = owner.actions()

        def open(self):
            body = self.open_window(_ol_window_class if NEOCOM_ENABLED else None)
            self.layout(body)
            self.request()
            _ol_uthread.new(self.poll, self.generation)
            _ol_uthread.new(self.tick, self.generation)

        def layout(self, body):
            const = self.const
            head = self.cont(body, const.TOTOP, height=HEAD_H)
            self.button(head, 'Refresh', self.guard(self.request), const.TORIGHT, {'padLeft': 8, 'top': 6})
            for size in reversed(SIZES):
                chip = self.cont(head, const.TORIGHT, {'padLeft': 4, 'top': 8}, width=CHIP_W, height=CHIP_H)
                label = self.text(chip, '', const.CENTER, 'label')
                self.fill(chip, CHIP_BACK)
                self.chips[size] = (label, self.fill(chip, SIZE_COLOR[size], const.TOLEFT, width=3))
            self.text(head, 'My outlands stations', const.TOLEFT, 'head', {'padLeft': 6, 'top': 6})
            footer = self.cont(body, const.TOBOTTOM, {'padTop': 4}, height=STATUS_H)
            self.status = self.text(footer, 'Loading...', const.TOLEFT, 'label', {'padLeft': 6, 'top': 4})
            self.listbox = self.scroll_box(self.cont(body, const.TOALL, {'padTop': 6}))

        def request(self):
            self.req += 1
            _ol_uthread.new(self.fetch, self.generation, self.req)

        def poll(self, generation):
            while self.live() and generation == self.generation:
                _ol_blue.pyos.synchro.SleepWallclock(self.poll_s * 1000)
                if not self.live() or generation != self.generation:
                    return
                if self.fetching <= 0:
                    self.request()

        def tick(self, generation):
            while self.live() and generation == self.generation:
                _ol_blue.pyos.synchro.SleepWallclock(TICK_MS)
                if not self.live() or generation != self.generation:
                    return
                for rec in list(self.recs):
                    try:
                        self.paint_status(rec)
                    except Exception:
                        pass

        def fetch(self, generation, req):
            self.fetching += 1
            try:
                reply = self.call_limited(generation, req, 'GetStations')
                if reply is not None and req == self.req and self.live():
                    self.apply(reply)
            except Exception as error:
                self.note('Stations request failed: %s' % _ol_error(error))
            finally:
                self.fetching -= 1

        def apply(self, reply):
            if _ol_get(reply, 'ok') is not True:
                reason = _ol_text(_ol_get(reply, 'reason', 'reply'))
                self.note('Stations unavailable: %s' % REASON_TEXT.get(reason, reason))
                return
            self.poll_s = _ol_poll(_ol_get(reply, 'pollSeconds', self.poll_s))
            self.fetched_at = _ol_time.time()
            self.rows = _ol_records(_ol_get(reply, 'fields', ()), _ol_get(reply, 'rows', ()))
            self.paint_chips(_ol_get(reply, 'limits', {}))
            sig = tuple((_ol_int(row.get('structureId')), _ol_text(row.get('status')), _ol_text(row.get('size')))
                        for row in self.rows)
            if sig != self.list_sig:
                self.list_sig = sig
                self.build_list()
            else:
                for rec, row in zip(self.recs, self.rows):
                    self.paint_card(rec, row)
            alive = len([row for row in self.rows if row.get('status') != 'DESTROYED'])
            self.note('%d station%s, refreshed every %d s' % (alive, '' if alive == 1 else 's', self.poll_s))

        def paint_chips(self, limits):
            for size in SIZES:
                label, edge = self.chips.get(size, (None, None))
                entry = _ol_get(limits, size, {})
                count, limit = _ol_int(_ol_get(entry, 'count', 0)), _ol_int(_ol_get(entry, 'limit', 0))
                self.set_text(label, '%s %d/%d' % (SIZE_NAME[size], count, limit))
                _ol_tint(edge, RED if limit > 0 and count >= limit else SIZE_COLOR[size])

        def build_list(self):
            const = self.const
            self.flush(self.listbox)
            self.recs = []
            if not self.rows:
                box = self.cont(self.listbox, const.TOTOP, {'padTop': 16, 'padLeft': 12, 'padRight': 12},
                                height=CARD_H)
                self.text(box, EMPTY_TEXT, const.TOTOP, 'medium')
                return
            for row in self.rows:
                self.recs.append(self.make_card(row))

        def make_card(self, row):
            const = self.const
            size = _ol_text(row.get('size'))
            name = _ol_text(row.get('name')) or SIZE_NAME.get(size, 'Station')
            holder = self.cont(self.listbox, const.TOTOP, {'padBottom': 4}, height=CARD_H)
            art = self.cont(holder, const.TOLEFT, width=ART_W)
            badge = self.cont(art, const.TOPLEFT, {'left': 4, 'top': 4}, width=BADGE, height=BADGE,
                              state=const.UI_DISABLED)
            if self.type_icon(badge, (row.get('typeId'), row.get('renderTypeId')), BADGE, const.TOALL) is None:
                self.letter(badge, BADGE, SIZE_LETTER.get(size, '?'), SIZE_COLOR.get(size, ICON_BACK))
            if self.type_icon(art, (row.get('renderTypeId'),), ART, const.CENTER) is None:
                self.letter(art, ART, SIZE_LETTER.get(size, '?'), ICON_BACK)
            self.fill(art, ICON_BACK)
            self.actions_column(self.cont(holder, const.TORIGHT, {'padRight': 8, 'padTop': 8}, width=ACTIONS_W), row)
            mid = self.cont(holder, const.TOALL, {'padLeft': 10, 'padTop': 6, 'padRight': 8})
            self.text(mid, name, const.TOTOP, 'medium')
            rec = {'where': self.text(mid, '', const.TOTOP, 'label', {'padTop': 2}),
                   'state': self.text(mid, '', const.TOTOP, 'medium', {'padTop': 4}),
                   'ships': self.text(mid, '', const.TOTOP, 'label', {'padTop': 4})}
            rec['ships_bar'] = self.bar(mid, GREEN)
            rec['hangar'] = self.text(mid, '', const.TOTOP, 'label', {'padTop': 3})
            rec['hangar_bar'] = self.bar(mid, GREEN)
            self.fill(holder, CARD_BACK)
            self.paint_card(rec, row)
            return rec

        def actions_column(self, box, row):
            const = self.const
            system = _ol_int(row.get('systemId'))
            if row.get('status') == 'DESTROYED':
                if self.can.get('info'):
                    self.button(box, 'Info', self.guard(self.show_info, SYSTEM_TYPE_ID, system), const.TOTOP)
                return
            if self.can.get('route'):
                self.button(box, 'Set destination', self.guard(self.set_destination, system), const.TOTOP)
            if self.can.get('map') or self.can.get('info'):
                self.button(box, 'Map', self.guard(self.open_map, system), const.TOTOP, {'padTop': 4})
            if self.can.get('info'):
                self.button(box, 'Info', self.guard(self.structure_info, row), const.TOTOP, {'padTop': 4})

        def paint_card(self, rec, row):
            rec['row'] = row
            size = _ol_text(row.get('size'))
            where = [SIZE_NAME.get(size, size), '%s%s' % (
                self.owner.location_name(row.get('systemName'), row.get('systemId'), 'System'),
                _ol_sec_text(row.get('secTenths'))),
                self.owner.location_name(row.get('regionName'), row.get('regionId'), 'Region')]
            self.set_text(rec['where'], '   -   '.join(where))
            self.paint_status(rec)
            destroyed = row.get('status') == 'DESTROYED'
            self.paint_usage(rec['ships'], rec['ships_bar'], 'Ships', row.get('ships'), row.get('shipLimit'), '',
                             destroyed)
            self.paint_usage(rec['hangar'], rec['hangar_bar'], 'Hangar', row.get('volume'), row.get('volumeLimit'),
                             ' m3', destroyed)

        def paint_status(self, rec):
            row = rec.get('row') or {}
            status = _ol_text(row.get('status'))
            text = STATUS_TEXT.get(status, status)
            ends = _ol_int(row.get('endsIn'))
            if ends >= 0:
                if row.get('paused') is True:
                    text = '%s - %s (paused)' % (text, _ol_clock(ends) if ends > 0 else 'timer paused')
                else:
                    left = ends - int(_ol_time.time() - self.fetched_at)
                    text = '%s - %s' % (text, _ol_clock(left) if left > 0 else 'any moment')
            self.set_text(rec['state'], text)
            _ol_tint(rec['state'], STATUS_COLOR.get(status, GREY))

        def paint_usage(self, label, bar, title, used, limit, unit, destroyed):
            strip, front = bar
            used, limit = _ol_int(used), _ol_int(limit)
            show = not destroyed and used >= 0
            if not show:
                self.set_text(label, '')
            elif limit > 0:
                self.set_text(label, '%s %s / %s%s' % (title, _ol_number(used), _ol_number(limit), unit))
            else:
                self.set_text(label, '%s %s%s' % (title, _ol_number(used), unit))
            try:
                strip.display = show and limit > 0
            except Exception:
                pass
            if front is None or limit <= 0:
                return
            pct = max(0, min(100, int(100.0 * max(0, used) / limit)))
            _ol_tint(front, RED if pct >= FULL_PCT else GREEN)
            try:
                front.width = int(BAR_W * pct / 100)
                front.display = pct > 0
            except Exception:
                pass

        def set_destination(self, system):
            self.owner.sm.GetService('starmap').SetWaypoint(system, clearOtherWaypoints=True)
            self.note('Destination set.')

        def open_map(self, system):
            opener = _ol_load(*_OL_MAP)
            if opener is not None:
                try:
                    opener(interestID=system)
                    return
                except Exception as error:
                    print('OUTLANDS_UI:MAP:' + _ol_error(error))
            self.show_info(SYSTEM_TYPE_ID, system)

        def show_info(self, type_id, item_id):
            self.owner.sm.GetService('info').ShowInfo(type_id, item_id)

        def structure_info(self, row):
            structure = _ol_int(row.get('structureId'))
            try:
                self.show_info(_ol_int(row.get('typeId')), structure)
            except Exception:
                self.show_info(_ol_int(row.get('renderTypeId')), structure)

    def _ol_fp(func):
        try:
            return _ol_hashlib.sha256(func.__code__.co_code).hexdigest()[:8]
        except Exception:
            return None

    def _ol_own(cls, name):
        try:
            return cls.__dict__.get(name) if cls is not None else None
        except Exception:
            return None

    def _ol_map_probe(build):
        said = []

        def say(key, value):
            if len(said) < _OL_PROBE_LINES:
                said.append(key)
                print('OUTLANDS_UI:MAP_PROBE:' + key + '=' + _ol_text(value))
        say('build', build)
        for module, name, methods in _OL_MAP_PROBE:
            try:
                cls = getattr(__import__(_OL_MAP_PKG + module, fromlist=[name]), name)
            except Exception as error:
                say(name, '0:' + type(error).__name__)
                continue
            try:
                say(name + '.bases', '>'.join([base.__name__ for base in cls.__mro__[1:4]]))
            except Exception as error:
                say(name + '.bases', '0:' + type(error).__name__)
            for method in methods:
                try:
                    if method not in cls.__dict__:
                        raise AttributeError(method)
                    say(name + '.' + method, _ol_fp(cls.__dict__[method]) or '0:NoCode')
                except Exception as error:
                    say(name + '.' + method, '0:' + type(error).__name__)
        say('ready', 1)

    def _ol_slot(obj, name):
        try:
            return obj.__dict__.get(name)
        except Exception:
            return None

    class _OlSystemData(object):
        def __init__(self, fog, svc, handler):
            self._outlands_fog, self._outlands_svc = _ol_weakref.ref(fog), svc
            self._outlands_handler = _ol_weakref.ref(handler)

        def __getattr__(self, name):
            if name.startswith('_outlands'):
                raise AttributeError(name)
            return getattr(self._outlands_svc, name)

        def GetSolarsystemData(self, *args, **kw):
            rows = self._outlands_svc.GetSolarsystemData(*args, **kw)
            fog, handler = self._outlands_fog(), self._outlands_handler()
            if fog is None:
                return rows
            system = args[0] if args else kw.get('solarsystemID')
            if system is None and handler is not None:
                system = fog.system_of('system', handler, (), {})
            return fog.screen_rows(system, rows)

    class _OlMapFog(object):
        def __init__(self, owner):
            self.owner = owner
            self.said = set()
            self.known = self.near = self.fetching = None
            self.wanted = self.asked = 0
            self.patched = {}
            self.views = []
            self.markers = {}
            self.route = ([], set(), None, set())

        def say(self, line):
            if line not in self.said and len(self.said) < _OL_PROBE_LINES:
                self.said.add(line)
                print('OUTLANDS_UI:' + line)

        def install(self):
            if not MAP_FOG:
                return
            for key, module, name, method, fps in _OL_MAP_FPS:
                try:
                    found = self.load(module, name)
                    if found is not None:
                        cls = getattr(found, name, None)
                        func = _ol_own(cls, method)
                        func = getattr(func, '_outlands_original', func)
                        if func is None or _ol_fp(func) not in fps:
                            self.say('MAP_FOG:UNSUPPORTED:' + key)
                        else:
                            wrapped = self.wrap(key, func)
                            setattr(cls, method, wrapped)
                            self.patched[key] = (cls, method, func, wrapped)
                except Exception:
                    self.say('MAP_FOG:ERROR:' + key)
                if 'color' not in self.patched:
                    return
            self.say('MAP_FOG:ok')

        def load(self, module, name):
            try:
                return __import__(_OL_MAP_PKG + module, fromlist=[name])
            except Exception:
                self.say('MAP_FOG:IMPORT:' + module)
                return None

        def wrap(self, key, func):
            fog = self

            def wrapped(obj, *args, **kw):
                system, hidden, call = None, False, args
                try:
                    system, hidden = fog.target(key, obj, args, kw)
                    if hidden:
                        call = fog.before(key, obj, system, args)
                except Exception:
                    fog.say('MAP_FOG:ERROR:' + key)
                if call is None:
                    return None
                result = func(obj, *call, **kw)
                try:
                    return fog.after(key, obj, system, hidden, result)
                except Exception:
                    fog.say('MAP_FOG:ERROR:' + key)
                    return result
            wrapped._outlands_original = func
            return wrapped

        def target(self, key, obj, args, kw):
            if key == 'lines':
                ends = self.line_ends(obj, args, kw)
                line, mark = (args[0] if args else kw.get('lineID')), (id(args[1]) if len(args) > 1 else None)
                return ends, ends is not None and self.is_hidden(ends[0]) and self.is_hidden(ends[1]) \
                    and not self.on_route(ends, line, mark)
            system = self.system_of(key, obj, args, kw)
            return system, self.is_hidden(system)

        def line_ends(self, view, args, kw):
            data = getattr(view, 'jumpLineInfoByLineID', {}).get(args[0] if args else kw.get('lineID'))
            ends = tuple([_ol_int(getattr(data, name, 0)) for name in ('fromSolarSystemID', 'toSolarSystemID')])
            return ends if data is not None and min(ends) > 0 else None

        def on_route(self, ends, line, mark):
            path, pairs, drawing, seen = self.route
            if drawing != mark or line in seen:
                try:
                    found = list(self.owner.sm.GetService('starmap').GetDestinationPath() or ())
                except Exception:
                    self.say('MAP_FOG:ERROR:route')
                    return False
                if found != path:
                    ids = [_ol_int(system) for system in found]
                    path, pairs = found, set(zip(ids, ids[1:]) + zip(ids[1:], ids))
                drawing, seen = mark, set()
            seen.add(line)
            self.route = (path, pairs, drawing, seen)
            return ends in pairs

        def before(self, key, obj, system, args):
            if key in ('tooltip', 'celestials'):
                return None
            if key == 'system':
                self.screen(obj)
            elif key == 'lines':
                line, alphas, base, region = args
                own = {line: alphas[line] * LINE_FOG_FACTOR} if line in alphas else {}
                return (line, own, base * LINE_FOG_FACTOR, region * LINE_FOG_FACTOR)
            return args

        def screen(self, handler):
            svc = getattr(handler, 'systemMapSvc', None)
            fog = _ol_slot(svc, '_outlands_fog')
            if svc is not None and (fog is None or fog() is not self):
                handler.systemMapSvc = _OlSystemData(self, _ol_slot(svc, '_outlands_svc') or svc, handler)

        def screen_rows(self, system, rows):
            try:
                if self.is_hidden(system):
                    items = list(rows)
                    suns = [row for row in items if _ol_int(getattr(row, 'groupID', 0)) in _OL_SUN_GROUPS]
                    if suns or not items:
                        return suns
                    self.say('MAP_FOG:ERROR:system:nosun')
                    return items if iter(rows) is rows else rows
            except Exception:
                self.say('MAP_FOG:ERROR:system')
            return rows

        def system_of(self, key, obj, args, kw):
            if key in _OL_FOG_IDS:
                for attribute in _OL_FOG_IDS[key]:
                    found = getattr(obj, attribute, None)
                    if found is not None:
                        return found
                return None
            return args[0] if args else kw.get('solarSystemID', kw.get('itemID'))

        def after(self, key, obj, system, hidden, result):
            if key == 'color':
                self.remember(self.views, obj, _OL_FOG_VIEWS)
                return self.fog_color(obj, system, result) if hidden else result
            if key == 'label':
                self.remember(self.markers, obj, _OL_FOG_MARKERS, _ol_int(system))
                return '' if hidden else result
            if key == 'mouse':
                return None if hidden else result
            return result

        def remember(self, store, obj, limit, system=None):
            try:
                if system is None:
                    if any(ref() is obj for ref in store):
                        return
                    store[:] = [ref for ref in store if ref() is not None][-(limit - 1):]
                    store.append(_ol_weakref.ref(obj))
                    return
                if system not in store and len(store) >= limit:
                    for dead in [known for known, ref in store.items() if ref() is None]:
                        del store[dead]
                if system in store or len(store) < limit:
                    store[system] = _ol_weakref.ref(obj)
            except Exception:
                pass

        def fog_color(self, view, system, color):
            sample = view.GetStarColor(system) if color is None else color
            if not isinstance(sample, (tuple, list)) or len(sample) not in (3, 4):
                raise TypeError()
            style, near = MAP_FOG_STYLE, self.near
            if style == 'neighbors':
                style = 'dim' if near is None or _ol_int(system) in near else 'hide'
            return type(sample)(FOG_COLORS.get(style, FOG_COLORS['dim'])[:len(sample)])

        def is_hidden(self, system):
            known, system = self.known, _ol_int(system)
            return known is not None and _OL_SYSTEM_IDS[0] <= system < _OL_SYSTEM_IDS[1] and system not in known \
                and system != _ol_int(getattr(self.owner.session, 'solarsystemid2', 0)) and self.owner.current()

        def fetch(self, generation):
            if 'color' not in self.patched:
                return
            self.wanted += 1
            if self.fetching == generation:
                return
            self.fetching, seen, tries = generation, None, 0
            try:
                while self.owner.current() and generation == self.owner.generation:
                    if seen != self.wanted:
                        seen, tries = self.wanted, FETCH_TRIES
                    tries -= 1
                    reason, wait = self.ask(generation)
                    if seen == self.wanted and (reason != 'RATE_LIMIT' or tries <= 0):
                        if reason is not None:
                            self.say('MAP_FOG:NO_DATA:' + reason)
                        return
                    if reason == 'RATE_LIMIT':
                        _ol_blue.pyos.synchro.SleepWallclock(wait)
            finally:
                if self.fetching == generation:
                    self.fetching = None

        def ask(self, generation):
            try:
                self.asked = _ol_int(getattr(self.owner.session, 'solarsystemid2', 0))
                reply = self.owner.sm.RemoteSvc(SVC).GetKnownSystems()
                if _ol_get(reply, 'ok') is not True:
                    wait = _ol_int(_ol_get(reply, 'retryMs', _OL_FOG_RETRY_MAX_MS))
                    return _ol_text(_ol_get(reply, 'reason', 'reply')), max(50, min(_OL_FOG_RETRY_MAX_MS, wait))
                if self.owner.current() and generation == self.owner.generation:
                    known = set([_ol_int(system) for system in _ol_get(reply, 'systems', ())])
                    known.add(_ol_int(_ol_get(reply, 'current', 0)))
                    known.add(_ol_int(getattr(self.owner.session, 'solarsystemid2', 0)))
                    near = _ol_get(reply, 'neighbors', None)
                    self.near = None if near is None else set([_ol_int(system) for system in near])
                    self.known = known | (self.known or set())
                    self.refresh()
                return None, 0
            except Exception as error:
                return _ol_error(error), 0

        def note_system(self, system):
            system = _ol_int(system)
            if system <= 0:
                return
            if self.known is None:
                if self.fetching is not None and system != self.asked:
                    self.asked = system
                    self.wanted += 1
            elif system not in self.known:
                self.known.add(system)
                _ol_uthread.new(self.refresh, (system,))
                if MAP_FOG_STYLE == 'neighbors':
                    _ol_uthread.new(self.fetch, self.owner.generation)

        def refresh(self, systems=None):
            try:
                if not self.owner.current():
                    return
                for ref in list(self.views):
                    view = ref()
                    if view is None or _ol_destroyed(view):
                        continue
                    update = getattr(view, 'UpdateMapViewColorMode', None)
                    if update is None:
                        self.say('MAP_FOG:REFRESH:reopen')
                    else:
                        update()
                    if 'lines' in self.patched:
                        getattr(view, 'RefreshLines', lambda: None)()
                for system, ref in list(self.markers.items()):
                    marker = ref()
                    if marker is None:
                        del self.markers[system]
                    elif systems is None or system in systems:
                        getattr(marker, 'UpdateLabelText', lambda: None)()
            except Exception:
                self.say('MAP_FOG:ERROR:refresh')

        def forget(self):
            self.near = None
            if self.known is not None:
                self.known = None
                _ol_uthread.new(self.refresh)

        def dispose(self):
            patched, self.patched = self.patched, {}
            self.known, self.near, self.views, self.markers, self.route = None, None, [], {}, ([], set(), None, set())
            for key, (cls, method, func, wrapped) in patched.items():
                try:
                    if _ol_own(cls, method) is wrapped:
                        setattr(cls, method, func)
                except Exception:
                    self.say('MAP_FOG:ERROR:' + key)

    class _OutlandsClient(object):
        __notifyevents__ = [NOTIFY_OPEN, 'OnSessionChanged', 'OnDisconnect']

        def __init__(self, context):
            self.context = context
            self.active = True
            self.sm = None
            self.session = None
            self.character = None
            self.registered = []
            self.generation = 0
            self.window = None
            self.found = None
            self.build = self.client_build()
            self.mapfog = _OlMapFog(self)
            self.ring = RING_GALAXY_PROBE(self) if RING_GALAXY_PROBE else None

        def lookup(self, name):
            return self.context.get(name, getattr(_ol_builtins, name, None))

        def current(self):
            return self.active and getattr(_ol_builtins, _OL_KEY, None) is self

        def client_build(self):
            try:
                return int(getattr(self.lookup('boot'), 'build', 0))
            except Exception:
                return 0

        def actions(self):
            if self.found is None:
                found = {'map': _ol_load(*_OL_MAP) is not None}
                for key, svc, method in (('route', 'starmap', 'SetWaypoint'), ('info', 'info', 'ShowInfo')):
                    try:
                        found[key] = hasattr(self.sm.GetService(svc), method)
                    except Exception:
                        found[key] = False
                self.found = found
            return self.found

        def location_name(self, name, location, kind):
            text = _ol_text(name or '')
            if text:
                return text
            location = _ol_int(location)
            try:
                return _ol_text(self.lookup('cfg').evelocations.Get(location).name) or '%s %d' % (kind, location)
            except Exception:
                return '%s %d' % (kind, location)

        def close_window(self):
            window, self.window = self.window, None
            if window is not None:
                window.close()

        def open_stations(self, generation, payload):
            try:
                if not self.current() or generation != self.generation:
                    return
                if self.window is not None and self.window.live():
                    if payload is not None:
                        self.window.poll_s = _ol_poll(_ol_get(payload, 'pollSeconds', self.window.poll_s))
                    self.window.request()
                    return
                self.close_window()
                self.window = _StationsWindow(self, generation, payload)
                self.window.open()
            except Exception as error:
                print('OUTLANDS_UI:ERROR:window:' + _ol_error(error))
                self.close_window()

        def neocom_install(self, generation):
            try:
                for step in range(_OL_NEO_TRIES):
                    if not self.current() or generation != self.generation:
                        return
                    if self.sm.IsServiceRunning('neocom'):
                        break
                    _ol_blue.pyos.synchro.SleepWallclock(_OL_NEO_RETRY_MS)
                else:
                    print('OUTLANDS_UI:NEOCOM:wait')
                    return
                self.neocom_remove()
                made = self.neocom_extension()
                if made is None:
                    return
                neo = self.sm.GetService('neocom')
                state = _ol_neo_state()
                state['cls'] = made[1]
                neo.RegisterFixedButtonExtension(made[0])
                state['ext'] = made[0]
                _ol_neo_rebuild(neo)
                print('OUTLANDS_UI:NEOCOM:ok')
            except NoClass:
                print('OUTLANDS_UI:NEOCOM:missing')
            except Exception as error:
                print('OUTLANDS_UI:NEOCOM:' + _ol_error(error))

        def neocom_extension(self):
            ext, node, button, kind, table = [_ol_neo(key) for key in ('ext', 'btn', 'cls', 'const', 'map')]
            wnd = _ol_window_class(_ol_pick(_OL_WINDOW_CLASSES)[1])
            if None in (ext, node, button, kind, table, wnd):
                raise NoClass()
            taken = table.get(_OL_NEO_ID)
            if taken is not None and getattr(taken, '_outlands_owner', False) is not True:
                print('OUTLANDS_UI:NEOCOM:ID_TAKEN')
                return None
            signals = getattr(__import__(ext.__module__, fromlist=['signals']), 'signals', None)
            if signals is None:
                signals = __import__('signals')
            try:
                signal = signals.Signal(signalName='on_visible_changed')
            except TypeError:
                signal = signals.Signal()
            owner = self
            icon = _ol_neo_icon()

            class OutlandsStationsButton(button):
                _outlands_owner = True

                def OnClickCommand(self, *args):
                    owner.neocom_click(self, button, args)

            class OutlandsStationsExtension(ext):
                sort_priority = _OL_NEO_SORT

                @property
                def is_visible(self):
                    return True

                @property
                def on_visible_changed(self):
                    return signal

                def create_button_data(self, parent):
                    data = node(btnType=kind, wndCls=wnd, btnID=_OL_NEO_ID, label=CAPTION, iconPath=icon,
                                isRemovable=False, isDraggable=False, parent=parent)
                    data.RemoveChildWindow = lambda *args: _ol_neo_close(data)
                    return data
            table[_OL_NEO_ID] = OutlandsStationsButton
            return OutlandsStationsExtension(), OutlandsStationsButton

        def neocom_remove(self):
            state = _ol_neo_state()
            made = state.pop('ext', None)
            cls = state.pop('cls', None)
            if cls is not None:
                try:
                    table = _ol_neo('map')
                    if table is not None and table.get(_OL_NEO_ID) is cls:
                        del table[_OL_NEO_ID]
                except Exception as error:
                    print('OUTLANDS_UI:NEOCOM:table:' + _ol_error(error))
            if made is None:
                return
            try:
                neo = self.sm.GetService('neocom')
                neo.UnregisterFixedButtonExtension(made)
                _ol_neo_rebuild(neo)
            except Exception as error:
                print('OUTLANDS_UI:NEOCOM:remove:' + _ol_error(error))

        def neocom_click(self, control=None, button=None, args=()):
            try:
                if not self.current():
                    return
                if self.window is not None and self.window.live():
                    if button is not None:
                        try:
                            button.OnClickCommand(control, *args)
                            return
                        except Exception as error:
                            print('OUTLANDS_UI:NEOCOM:vendor-click:' + _ol_error(error))
                    self.close_window()
                    return
                _ol_uthread.new(self.open_stations, self.generation, None)
            except Exception as error:
                print('OUTLANDS_UI:ERROR:neocom:' + _ol_error(error))

        def neocom_start(self):
            if NEOCOM_ENABLED:
                _ol_uthread.new(self.neocom_install, self.generation)
                _ol_uthread.new(self.neocom_watch, self.generation)

        def neocom_watch(self, generation):
            while self.current() and generation == self.generation:
                _ol_blue.pyos.synchro.SleepWallclock(_OL_NEO_WATCH_MS)
                if _ol_neo_lost(self.sm):
                    print('OUTLANDS_UI:NEOCOM:reinstall:extension')
                    self.neocom_install(generation)

        def dispose(self):
            self.active = False
            self.generation += 1
            self.neocom_remove()
            self.close_window()
            if self.ring:
                self.ring.dispose()
            self.mapfog.dispose()
            for event in self.registered:
                try:
                    self.sm.UnregisterForNotifyEvent(self, event)
                except Exception:
                    pass
            self.registered = []

        def run(self):
            try:
                for step in range(_OL_WAIT_STEPS):
                    if not self.current():
                        return
                    self.sm = self.lookup('sm')
                    self.session = self.lookup('session')
                    if self.sm is not None and self.session is not None:
                        break
                    _ol_blue.pyos.synchro.SleepWallclock(_OL_WAIT_MS)
                else:
                    print('OUTLANDS_UI:UNAVAILABLE:WAIT')
                    self.dispose()
                    return
                if self.build not in BUILDS:
                    print('OUTLANDS_UI:UNSUPPORTED_BUILD:build=%s' % self.build)
                    self.dispose()
                    return
                for event in self.__notifyevents__:
                    self.sm.RegisterForNotifyEvent(self, event)
                    self.registered.append(event)
                self.character = getattr(self.session, 'charid', None)
            except Exception as error:
                print('OUTLANDS_UI:UNAVAILABLE:run:' + _ol_error(error))
                self.dispose()
                return
            if MAP_PROBE:
                try:
                    _ol_map_probe(self.build)
                except Exception as error:
                    print('OUTLANDS_UI:MAP_PROBE:error=0:' + type(error).__name__)
            try:
                self.mapfog.install()
                if self.character:
                    _ol_uthread.new(self.mapfog.fetch, self.generation)
            except Exception as error:
                print('OUTLANDS_UI:MAP_FOG:ERROR:' + _ol_error(error))
            if self.ring and self.character:
                _ol_uthread.new(self.ring.start, self.generation)
            try:
                self.neocom_start()
            except Exception as error:
                print('OUTLANDS_UI:NEOCOM:' + _ol_error(error))

        def OnOutlandsStationsOpen(self, payload=None, *args):
            try:
                if self.current():
                    _ol_uthread.new(self.open_stations, self.generation, payload)
            except Exception as error:
                print('OUTLANDS_UI:ERROR:open:' + _ol_error(error))

        def OnSessionChanged(self, *args):
            try:
                if not self.current():
                    return
                self.mapfog.note_system(getattr(self.session, 'solarsystemid2', 0))
                character = getattr(self.session, 'charid', None)
                if character == self.character:
                    return
                self.close_window()
                self.neocom_remove()
                if self.ring:
                    self.ring.dispose()
                self.mapfog.forget()
                self.generation += 1
                self.character = character
                self.neocom_start()
                if character:
                    _ol_uthread.new(self.mapfog.fetch, self.generation)
                    if self.ring:
                        _ol_uthread.new(self.ring.start, self.generation)
            except Exception as error:
                print('OUTLANDS_UI:ERROR:session:' + _ol_error(error))

        def OnDisconnect(self, *args):
            self.dispose()

    RING_GALAXY_PROBE = None

    _ol_previous = getattr(_ol_builtins, _OL_KEY, None)
    if _ol_previous is not None:
        try:
            _ol_previous.dispose()
        except Exception:
            pass
    _ol_owner = _OutlandsClient(_ol_context)
    setattr(_ol_builtins, _OL_KEY, _ol_owner)
    _ol_uthread.new(_ol_owner.run)
    print('OUTLANDS_UI:DELIVERED:build=%s' % _ol_owner.build)
except Exception:
    print('OUTLANDS_UI:UNAVAILABLE:DELIVERY')
