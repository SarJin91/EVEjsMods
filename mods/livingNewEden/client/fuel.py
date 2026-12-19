try:
    import __builtin__ as _builtins
    import uthread as _uthread
    import blue as _blue
    import time as _time

    PROTO = 1
    WIRE = 1
    BUILDS = (3396210, 3724492)
    SVC = 'lneFuelSvc'
    NOTIFY = 'OnLneFuelChanged'
    KEY = '__lne_fuel_instance'
    NEO_KEY = '__lne_fuel_neocom'
    ORIG = '_lne_fuel_original'
    WINDOW_ID = 'lneFuel'
    NEO_SORT = 43
    NEO_ICONS = tuple(['res:/UI/Texture/WindowIcons/%s.png' % name for name in ('fuelbay', 'fleet')])
    CAPTION = 'Fuel stations'
    DEPOT_GROUP = 1246
    SOLAR_SYSTEM_TYPE = 5
    WINDOW_SIZE = (440, 520)
    MIN_SIZE = (360, 280)
    LINE_HEIGHT = 18
    BUTTON_HEIGHT = 24
    GAP = 4
    EDIT_WIDTH = 90
    EDIT_CHARS = 12
    TICK_MS = 1000
    WAIT_STEPS = 240
    WAIT_MS = 500
    PATCH_TRIES = 90
    PATCH_MS = 2000
    NEO_WATCH_MS = 5000
    GRACE_S = 30
    RETRY_MS = (250, 10000)
    REPORT_RETRIES = 3
    MAX_REPORT_ITEMS = 64
    MAX_REPORT_ITEM_CHARS = 96
    MAX_REMEMBERED_SALES = 16
    STEPS = (-1000, -100, 100, 1000)
    DIM_COLOR = (0.85, 0.7, 0.45, 0.8)
    UI = 'eve.client.script.ui.'
    MENU_SVC = (UI + 'services.menusvc', 'MenuSvc')
    NEO = UI + 'shared.neocom.neocom.'
    NEO_CLASSES = {
        'ext': (('fixedButtonExtension',), 'FixedButtonExtension'),
        'btn': (('btnData.btnDataNode', 'btnData'), 'BtnDataNode'),
        'cls': (('buttons.buttonWindow', 'neocomButtons.buttonWindow'), 'ButtonWindow'),
        'const': (('neocomConst',), 'BTNTYPE_WINDOW'),
        'map': (('neocomButtonClasses',), 'NEOCOM_BUTTON_CLASSES_BY_ID'),
    }
    NEO_KEYS = ('ext', 'btn', 'cls', 'const', 'map')
    CARBON = 'carbonui.control.'
    WINDOW_CLASSES = (
        ('eve', UI + 'control.eveWindow', 'Window'),
        ('carbon', CARBON + 'window', 'Window'),
    )
    BUTTON_CLASSES = (
        ('eve', UI + 'control.buttons', 'Button'),
        ('carbon', CARBON + 'button', 'Button'),
    )
    CONT_CLASSES = (
        ('carbon', 'carbonui.primitives.container', 'Container'),
    )
    LABEL_CLASSES = (
        ('eve', UI + 'control.eveLabel', 'EveLabelSmall'),
        ('carbon', CARBON + 'label', 'Label'),
    )
    SCROLL_CLASSES = (
        ('carbon', CARBON + 'scrollContainer', 'ScrollContainer'),
    )
    EDIT_CLASSES = (
        ('text', CARBON + 'singlelineedits.singleLineEditText', 'SingleLineEditText'),
        ('line', CARBON + 'singleLineEdit', 'SingleLineEdit'),
        ('ui', 'uicontrols', 'SingleLineEdit'),
    )
    CONST_MODULES = ('carbonui.uiconst', 'carbonui.const')
    ACTIONS = (
        ('starmap.SetWaypoint', 'starmap', 'SetWaypoint'),
        ('info.ShowInfo', 'info', 'ShowInfo'),
    )
    DONE_TEXT = {'OpenSale': 'opened', 'SetPrice': 'priceSet', 'CloseSale': 'closed'}
    _TEXTS = dict([line.split('=', 1) for line in '''menu=Fuel station
sys=In system
mine=My stations
near=Nearby
refresh=Refresh
loading=Loading...
bay=fuel bay {free}/{cap} free, cargo {cargo}
none=No fuel stations here.
noMine=You have no fuel stations.
noNear=No fuel stations nearby.
stock={price} ISK/unit, stock {stock}
yours=Your station
far=Fly within {range} (now {now})
fill=Buy to full
buy=Buy
quoting=Asking for a price...
quote={units} x {unit} = {total} ISK, valid {left} s
confirm=Confirm
cancel=Cancel
pending=Buying...
bought=Bought {units} {name}
cancelled=Purchase cancelled
sold=Fuel sold at your station
expired=Price expired, buy again
noAnswer=No answer, press Refresh
notSelling=This depot does not sell fuel.
ownDepot=Your depot: {stock} {name}
price=Price {min} - {max} ISK/unit
open=Open sale
setPrice=Set price
close=Close sale
closeAsk=Close this sale?
yes=Yes, close
sales=stock {stock}, reserved {reserved}, sold {units} for {isk} ISK
recent=  {units} units, {isk} ISK, {ago} ago
opened=Sale opened
priceSet=Price set
closed=Sale closed
mineError=Your stations could not be read ({code})
here=here
away={jumps} j
noSale=no sale
anchoring=anchoring
reinforced=reinforced
stockOnly=stock {stock}
route=Set destination
info=Info
jumps={name}: {jumps} j, {depots} st., from {price} ISK, {stock} units
refused=Refused ({code})
unreachable=Server unreachable
version=Other server version
OUT_OF_RANGE=Too far
NO_STOCK=No fuel left
NO_ROOM=No room in fuel bay or cargo
SELF_PURCHASE=Your own station
DEPOT_NOT_OPEN=Not selling now
DEPOT_CLOSED=Sale closed
DEPOT_GONE=Station gone
DEPOT_NOT_FOUND=Station gone
QUOTE_NOT_FOUND=Price no longer valid
QUOTE_EXPIRED=Price expired
QUOTE_STALE=Price changed
NOT_OWNER=Not your station
NOT_ACTIVE=Depot not anchored or reinforced
LIMIT=Station limit reached
DEPOT_LIMIT=Station limit reached
PRICE_OUT_OF_RANGE=Price out of range
ALREADY_OPEN=Sale already open
DEPOT_EXISTS=Sale already open
NOT_IN_SPACE=Undock first
NO_SESSION=Not in space
UNITS_INVALID=Wrong amount
VOLUME_UNKNOWN=Unknown fuel type
INVALID_INPUT=Wrong input
BAD_ARGS=Wrong input
NO_CHARACTER=No character
RATE_LIMIT=Too fast, try again
UNAVAILABLE=Unavailable
DISABLED=Off on this server
FUEL_OFF=Fuel off on this server
FUEL_DEPOTS_FAILED=Server error, try again
FUEL_DEPOTS_STOPPED=Stopping
OTHER_SYSTEM=In another system
DEPOT_KIND_UNSUPPORTED=Cannot sell yet
NOT_MOBILE_DEPOT=Not a depot'''.split('\n')])

    class NoClass(Exception):
        pass

    def _t(key, **kw):
        text = _TEXTS.get(key, key)
        try:
            return text.format(**kw)
        except Exception:
            return text

    def _apply_texts(texts):
        for key, value in (texts.items() if isinstance(texts, dict) else ()):
            key = '%s' % key
            if key.startswith('client.fuel.') and key[12:] in _TEXTS and value:
                _TEXTS[key[12:]] = value

    def _has(value):
        return None if value is not None else 'Absent'

    def _int(value, default=0):
        try:
            return int(value)
        except Exception:
            return default

    def _get_int(row, key, default=0):
        return _int(row.get(key), default)

    def _ok(answer):
        return isinstance(answer, dict) and answer.get('ok') is True

    def _error_name(error):
        return type(error).__name__

    def _item(key, error=None):
        return (key + ('=1' if error is None else '=0:' + error))[:MAX_REPORT_ITEM_CHARS]

    def _number(value):
        return '{:,}'.format(_int(value))

    def _distance(meters):
        meters = _int(meters, -1)
        if meters < 0:
            return '?'
        return '%s m' % _number(meters) if meters < 10000 else '%.1f km' % (meters / 1000.0)

    def _ago(seconds):
        seconds = max(0, _int(seconds))
        for size, unit in ((86400, 'd'), (3600, 'h'), (60, 'm')):
            if seconds >= size:
                return '%d%s' % (seconds // size, unit)
        return '<1m'

    def _rows(value):
        return [row for row in (value if isinstance(value, (list, tuple)) else ()) if isinstance(row, dict)]

    def _sleep(ms):
        _blue.pyos.synchro.SleepWallclock(ms)

    def _backoff(answer):
        _sleep(min(max(_get_int(answer, 'retryMs'), RETRY_MS[0]), RETRY_MS[1]))

    def _why(answer):
        if not isinstance(answer, dict):
            return _t('unreachable')
        code = '%s' % (answer.get('reason') or 'NO_RESULT')
        text = _TEXTS.get(code) or _t('refused', code=code)
        if code == 'OUT_OF_RANGE' and _get_int(answer, 'distanceM', -1) >= 0:
            text += ' (%s)' % _distance(answer.get('distanceM'))
        if code == 'QUOTE_STALE' and _get_int(answer, 'unitPriceIsk') > 0:
            text += ' (%s ISK)' % _number(answer.get('unitPriceIsk'))
        return text

    def _load(module, attribute):
        try:
            return getattr(__import__(module, fromlist=[attribute]), attribute, None)
        except Exception:
            return None

    def _pick(candidates):
        for variant, module, attribute in candidates:
            found = _load(module, attribute)
            if found is not None:
                return variant, found
        return None, None

    def _uiconst():
        for module in CONST_MODULES:
            try:
                found = __import__(module, fromlist=['TOTOP'])
                if hasattr(found, 'TOTOP'):
                    return found
            except Exception:
                pass
        raise NoClass()

    def _neocom_class(key):
        modules, attribute = NEO_CLASSES[key]
        for module in modules:
            found = _load(NEO + module, attribute)
            if found is not None:
                return found

    def _neocom_state():
        state = getattr(_builtins, NEO_KEY, None)
        if not isinstance(state, dict):
            state = {}
            setattr(_builtins, NEO_KEY, state)
        return state

    def _icon():
        for path in NEO_ICONS:
            try:
                if _blue.paths.exists(path):
                    return path
            except Exception:
                break
        return NEO_ICONS[-1]

    def _window_class():
        variant, base = _pick(WINDOW_CLASSES)
        if base is None:
            return None, None
        state = _neocom_state()
        made = state.get('wnd')
        if made is None or base not in made.__bases__:
            class LneFuelWindow(base):
                default_windowID = WINDOW_ID
                default_caption = CAPTION
                default_iconNum = _icon()
            made = state['wnd'] = LneFuelWindow
        return variant, made

    def _neocom_close(data):
        try:
            for child in list(data.children):
                child.Remove()
            data.SetClosed()
        except Exception:
            pass

    def _set_text(label, text):
        try:
            label.text = text
        except Exception:
            try:
                label.SetText(text)
            except Exception:
                pass

    def _cfg_name(cfg, table, item_id):
        try:
            record = getattr(cfg, table).Get(item_id)
            return '%s' % (getattr(record, 'name', None) or getattr(record, 'locationName', None) or '')
        except Exception:
            return ''

    def _system_name(cfg, system_id):
        return _cfg_name(cfg, 'evelocations', system_id) or '%d' % system_id

    def _join(parts):
        return ' - '.join(['%s' % part for part in parts if part])

    class _Window(object):
        def __init__(self, owner):
            self.owner = owner
            self.win = self.cls = self.body = self.const = self.view = self.near = self.buy = self.quote_label = \
                self.drawn = None
            self.classes = {}
            self.values = {}
            self.edits = {}
            self.dists = {}
            self.labels = {}
            self.gen = self.focus = self.ask = 0
            self.tab = 'sys'
            self.note = ''
            self.edit_ok = True
            self.busy = self.again = self.acting = False

        def make(self, kind, candidates):
            found = self.classes.get(kind)
            if found is None:
                found = _pick(candidates)[1]
                if found is None:
                    raise NoClass()
                self.classes[kind] = found
            return found

        def place(self, cls, extra, **kw):
            if extra:
                try:
                    merged = dict(kw)
                    merged.update(extra)
                    return cls(**merged)
                except Exception:
                    pass
            return cls(**kw)

        def live(self):
            return self.win is not None and self.owner.cur()

        def alive(self, gen):
            return self.live() and gen == self.gen

        def player_closed(self):
            win = self.win
            if win is None or getattr(win, 'destroyed', False):
                return True
            getter = getattr(self.cls, 'GetIfOpen', None)
            if getter is None:
                return False
            try:
                gone = getter(windowID=WINDOW_ID) is None
            except Exception:
                return False
            if gone:
                try:
                    win.Close()
                except Exception:
                    pass
            return gone

        def open(self):
            if self.win is not None and not self.player_closed():
                return True
            self.close('reopen')
            gen = self.gen
            step = 'class'
            try:
                variant, cls = _window_class()
                if cls is None:
                    raise NoClass()
                self.cls = cls
                try:
                    old = cls.GetIfOpen(windowID=WINDOW_ID) if hasattr(cls, 'GetIfOpen') else None
                    if old is not None:
                        old.Close()
                except Exception:
                    pass
                step = 'window'
                if hasattr(cls, 'Open'):
                    try:
                        win = cls.Open(windowID=WINDOW_ID, caption=CAPTION, minSize=MIN_SIZE, width=WINDOW_SIZE[0],
                                       height=WINDOW_SIZE[1])
                    except TypeError:
                        win = cls.Open(windowID=WINDOW_ID, caption=CAPTION)
                    if win is None and hasattr(cls, 'GetIfOpen'):
                        win = cls.GetIfOpen(windowID=WINDOW_ID)
                else:
                    win = cls(windowID=WINDOW_ID, caption=CAPTION)
                if win is None:
                    raise NoClass()
                self.win = win
                step = 'parent'
                parent = getattr(win, 'content', None)
                if parent is None and hasattr(win, 'GetMainArea'):
                    parent = win.GetMainArea()
                if parent is None:
                    parent = getattr(getattr(win, 'sr', None), 'main', None)
                if parent is None:
                    raise NoClass()
                self.const = _uiconst()
                self.body = self.make('cont', CONT_CLASSES)(parent=parent, align=self.const.TOALL)
                step = 'build'
                self.build()
            except Exception as error:
                self.owner.bad('ui.win', step, error)
                self.close('build')
                return False
            self.owner.report([_item('ui.win.' + variant)])
            _uthread.new(self.loop, gen)
            return True

        def close(self, where):
            win = self.win
            self.gen += 1
            self.win = self.body = self.buy = self.near = self.drawn = self.quote_label = None
            self.ask = 0
            self.labels = {}
            self.edits = {}
            self.busy = self.again = self.acting = False
            if win is not None and where != 'player':
                try:
                    win.Close()
                except Exception as error:
                    self.owner.bad('ui.close', error)

        def loop(self, gen):
            try:
                while self.alive(gen):
                    _sleep(TICK_MS)
                    if not self.alive(gen):
                        return
                    if self.player_closed():
                        self.close('player')
                        return
                    self.tick(gen)
            except Exception as error:
                self.owner.bad('ui.loop', error)
                if gen == self.gen:
                    self.close('loop')

        def tick(self, gen):
            buy = self.buy
            if buy is not None and buy.get('until') and _time.time() > buy['until']:
                self.buy = None
                self.note = _t('expired' if buy.get('stage') == 'confirm' else 'noAnswer')
            elif buy is not None and buy.get('stage') == 'confirm' and self.quote_label is not None:
                _set_text(self.quote_label, self.quote_text(buy))
            self.measure()
            self.render(gen)

        def depots(self):
            return _rows((self.view or {}).get('depots'))

        def focus_row(self):
            focus = (self.view or {}).get('focus')
            return focus if isinstance(focus, dict) else None

        def measured(self):
            focus = self.focus_row()
            return self.depots() + ([focus] if focus is not None else []) + self.mine_here()

        def mine_here(self):
            return [row for row in _rows((self.view or {}).get('mine'))
                    if _get_int(row, 'jumps', -1) == 0 and _get_int(row, 'depotId') <= 0]

        def measure(self):
            for row in self.measured():
                item_id = _get_int(row, 'itemId')
                self.dists[item_id] = self.owner.distance(item_id, _get_int(row, 'distanceM', -1))
                if item_id in self.labels:
                    _set_text(self.labels[item_id], self.dist_text(row))

        def meters(self, row):
            return self.dists.get(_get_int(row, 'itemId'), _get_int(row, 'distanceM', -1))

        def in_range(self, row):
            meters = self.meters(row)
            return meters <= _int((self.view or {}).get('rangeM')) if meters >= 0 else row.get('inRange') == 1

        def dist_text(self, row):
            if self.in_range(row):
                return _distance(self.meters(row))
            return _t('far', range=_distance((self.view or {}).get('rangeM')), now=_distance(self.meters(row)))

        def fetch(self, gen, keep=False):
            if not self.alive(gen):
                return
            if self.busy:
                self.again = True
                return
            self.busy = True
            owner = self.owner
            try:
                if not owner.texts:
                    owner.texts = True
                    try:
                        _apply_texts(owner.sm.RemoteSvc(SVC).GetTexts())
                    except Exception as error:
                        owner.bad('ui.texts', error)
                while True:
                    self.again = False
                    answer = owner.call('GetView', self.focus)
                    if isinstance(answer, dict) and answer.get('reason') == 'RATE_LIMIT':
                        _backoff(answer)
                        if not self.alive(gen):
                            return
                        answer = owner.call('GetView', self.focus)
                    if not self.alive(gen):
                        return
                    if _ok(answer) and answer.get('v') == WIRE:
                        self.view = answer
                        owner.remember(answer)
                        if not keep:
                            self.note = ''
                    elif _ok(answer):
                        self.note = _t('version')
                        owner.report([_item('ui.wire', 'Mismatch')])
                    else:
                        self.note = _why(answer)
                    if not self.again:
                        break
                    keep = True
                self.measure()
                self.render(gen)
            finally:
                if gen == self.gen:
                    self.busy = False

        def fetch_near(self, gen):
            answer = self.owner.call('GetNearby')
            if self.alive(gen):
                self.near = answer if isinstance(answer, dict) else {'ok': False}
                self.render(gen)

        def signature(self):
            buy = self.buy
            buy = None if buy is None else (buy.get('stage'), buy.get('code'), buy.get('depotId'))
            return repr((self.tab, self.view, self.near, self.note, buy, self.ask, self.focus,
                         [self.in_range(row) for row in self.measured()]))

        def render(self, gen, force=False):
            if not self.alive(gen):
                return
            if not force and self.drawn is not None and self.drawn == self.signature():
                return
            try:
                self.build()
            except Exception as error:
                self.owner.bad('ui.render', error)
                self.close('render')

        def flush(self, cont):
            if getattr(cont, 'Flush', None) is not None:
                return cont.Flush()
            for child in list(getattr(cont, 'children', None) or ()):
                child.Close()

        def label(self, parent, text, extra=None, align=None):
            return self.place(self.make('label', LABEL_CLASSES), extra, parent=parent, text=text,
                              align=align or self.const.TOLEFT)

        def line(self, parent, text, dim=False):
            row = self.place(self.make('cont', CONT_CLASSES), {'clipChildren': True}, parent=parent,
                             align=self.const.TOTOP, height=LINE_HEIGHT)
            return self.label(row, text, {'color': DIM_COLOR} if dim else None)

        def row(self, parent):
            return self.place(self.make('cont', CONT_CLASSES), {'padBottom': GAP}, parent=parent,
                              align=self.const.TOTOP, height=BUTTON_HEIGHT)

        def btn(self, row, text, fn, on=True, align=None):
            made = self.place(self.make('button', BUTTON_CLASSES), {'padRight': GAP}, parent=row, label=text,
                              align=align or self.const.TOLEFT, func=lambda *args, **kw: fn())
            if not on:
                try:
                    made.Disable()
                except Exception:
                    pass
            return made

        def edit(self, row, key, default):
            value = self.values.get(key, default)
            if self.edit_ok:
                try:
                    cls = _pick(EDIT_CLASSES)[1]
                    if cls is None:
                        raise NoClass()
                    made = cls(parent=row, align=self.const.TOLEFT, width=EDIT_WIDTH, maxLength=EDIT_CHARS)
                    try:
                        made.SetValue('%d' % value)
                    except Exception:
                        made.text = '%d' % value
                    self.edits[key] = made
                    return
                except Exception as error:
                    self.edit_ok = False
                    self.owner.bad('ui.edit', error)
            for index, delta in enumerate(STEPS):
                if index == 2:
                    self.label(row, _number(value), {'padRight': GAP})
                self.btn(row, '%+d' % delta, lambda delta=delta: self.step(key, default, delta))

        def read(self, made):
            try:
                getter = getattr(made, 'GetValue', None)
                text = '%s' % ((getter() if getter is not None else getattr(made, 'text', '')) or '')
                return _int(text.replace(',', '').replace(' ', '').strip(), -1)
            except Exception:
                return -1

        def value(self, key, default):
            return self.read(self.edits[key]) if key in self.edits else self.values.get(key, default)

        def step(self, key, default, delta):
            self.values[key] = max(0, self.value(key, default) + delta)
            self.render(self.gen, True)

        def build(self):
            const = self.const
            for key, made in self.edits.items():
                number = self.read(made)
                if number >= 0:
                    self.values[key] = number
            self.labels = {}
            self.edits = {}
            self.quote_label = self.drawn = None
            self.flush(self.body)
            bar = self.row(self.body)
            self.btn(bar, _t('refresh'), lambda: self.tab_click(None), align=const.TORIGHT)
            for tab in ('sys', 'mine', 'near'):
                self.btn(bar, ('[%s]' if tab == self.tab else '%s') % _t(tab), lambda tab=tab: self.tab_click(tab))
            view = self.view or {}
            self.line(self.body, self.header(view))
            if self.note:
                self.line(self.body, self.note, True)
            holder = None
            scroll = _pick(SCROLL_CLASSES)[1]
            if scroll is not None:
                try:
                    holder = scroll(parent=self.body, align=const.TOALL)
                except Exception:
                    holder = None
            if holder is None:
                holder = self.make('cont', CONT_CLASSES)(parent=self.body, align=const.TOALL)
            if self.tab == 'mine':
                self.fill_mine(holder, view)
            elif self.tab == 'near':
                self.fill_near(holder)
            elif view:
                self.fill_sys(holder, view)
            self.drawn = self.signature()

        def header(self, view):
            if not view:
                return _t('loading')
            name = _system_name(self.owner.look('cfg'), _get_int(view, 'systemId'))
            ship = view.get('ship')
            if not isinstance(ship, dict):
                return name
            return '%s - %s' % (name, _t('bay', free=_number(ship.get('bayFree')), cap=_number(ship.get('bayCap')),
                                         cargo=_number(ship.get('cargoFree'))))

        def fill_sys(self, holder, view):
            self.fill_buy(holder)
            self.fill_focus(holder, view)
            rows = self.depots()
            if not rows:
                self.line(holder, _t('none'), True)
            cfg = self.owner.look('cfg')
            for row in rows:
                item_id = _get_int(row, 'itemId')
                depot_id = _get_int(row, 'depotId')
                self.line(holder, ('> ' if item_id == self.focus else '') + _join([
                    row.get('typeName'), _cfg_name(cfg, 'eveowners', _get_int(row, 'ownerId')),
                    row.get('isotopeName')]))
                self.line(holder, _t('stock', price=_number(row.get('unitPriceIsk')),
                                     stock=_number(row.get('stockUnits'))), True)
                self.labels[item_id] = self.line(holder, self.dist_text(row), True)
                if row.get('own') == 1:
                    self.line(holder, _t('yours'), True)
                    continue
                on = self.in_range(row) and self.buy is None
                bar = self.row(holder)
                self.btn(bar, _t('fill'), lambda depot_id=depot_id: self.buy_click(depot_id, 0), on)
                self.edit(bar, ('n', depot_id), 100)
                self.btn(bar, _t('buy'),
                         lambda depot_id=depot_id: self.buy_click(depot_id, self.value(('n', depot_id), 100)), on)

        def fill_buy(self, holder):
            buy = self.buy
            if buy is None:
                return
            stage = buy.get('stage')
            if stage != 'confirm':
                return self.line(holder, _t('quoting' if stage == 'quoting' else 'pending'))
            self.quote_label = self.line(holder, self.quote_text(buy))
            bar = self.row(holder)
            self.btn(bar, _t('confirm'), self.confirm)
            self.btn(bar, _t('cancel'), self.cancel)

        def quote_text(self, buy):
            return _t('quote', units=_number(buy.get('units')), unit=_number(buy.get('unit')),
                      total=_number(buy.get('total')), left=max(0, int(buy.get('until', 0) - _time.time())))

        def fill_focus(self, holder, view):
            focus = self.focus_row()
            if not self.focus:
                return
            if focus is None or (_get_int(focus, 'depotId') <= 0 and focus.get('own') != 1):
                return self.line(holder, _t('notSelling'), True)
            if _get_int(focus, 'depotId') > 0:
                return
            item_id = _get_int(focus, 'itemId')
            self.line(holder, _t('ownDepot', stock=_number(max(0, _get_int(focus, 'stockUnits'))),
                                 name=focus.get('isotopeName') or ''))
            price = view.get('price') if isinstance(view.get('price'), dict) else {}
            default = _get_int(price, 'suggested')
            default = default if default > 0 else _get_int(price, 'min')
            self.line(holder, _t('price', min=_number(price.get('min')), max=_number(price.get('max'))), True)
            if focus.get('active') != 1:
                self.line(holder, _TEXTS['NOT_ACTIVE'], True)
            self.labels[item_id] = self.line(holder, self.dist_text(focus), True)
            bar = self.row(holder)
            self.edit(bar, ('p', 0), default)
            self.btn(bar, _t('open'), lambda: self.act('OpenSale', item_id, self.value(('p', 0), default)),
                     self.in_range(focus) and focus.get('active') == 1)

        def fill_mine(self, holder, view):
            error = view.get('mineError')
            if error:
                self.line(holder, _t('mineError', code=error), True)
            rows = _rows(view.get('mine'))
            if not rows and not error:
                self.line(holder, _t('noMine'), True)
            cfg = self.owner.look('cfg')
            now = _time.time()
            limits = view.get('price') if isinstance(view.get('price'), dict) else {}
            default = _get_int(limits, 'suggested')
            default = default if default > 0 else _get_int(limits, 'min')
            here = self.mine_here()
            for row in rows:
                depot_id = _get_int(row, 'depotId')
                item_id = _get_int(row, 'itemId')
                system_id = _get_int(row, 'systemId')
                price = _get_int(row, 'unitPriceIsk')
                jumps = _get_int(row, 'jumps', -1)
                state = _t('reinforced') if row.get('reinforced') == 1 else _t('anchoring') \
                    if row.get('active') == 0 else row.get('state') or _t('noSale')
                self.line(holder, _join((_system_name(cfg, system_id), _t('here') if jumps == 0 else _t(
                    'away', jumps=jumps) if jumps > 0 else '?', state, row.get('isotopeName'))))
                stock = _number(max(0, _get_int(row, 'stockUnits')))
                self.nav(self.row(holder), system_id)
                if depot_id <= 0:
                    self.line(holder, _t('stockOnly', stock=stock), True)
                    if row in here:
                        self.labels[item_id] = self.line(holder, self.dist_text(row), True)
                        bar = self.row(holder)
                        self.edit(bar, ('o', item_id), default)
                        self.btn(bar, _t('open'), lambda item_id=item_id: self.act(
                            'OpenSale', item_id, self.value(('o', item_id), default)),
                            self.in_range(row) and row.get('active') == 1 and row.get('reinforced') != 1
                            and view.get('docked') != 1)
                    continue
                self.line(holder, _t('sales', stock=stock, reserved=_number(row.get('reservedUnits')),
                                     units=_number(row.get('soldUnits')), isk=_number(row.get('soldIsk'))), True)
                bar = self.row(holder)
                self.edit(bar, ('p', depot_id), price)
                self.btn(bar, _t('setPrice'), lambda depot_id=depot_id, price=price: self.act(
                    'SetPrice', depot_id, self.value(('p', depot_id), price)))
                self.btn(bar, _t('close'), lambda depot_id=depot_id: self.ask_close(depot_id))
                if self.ask == depot_id:
                    bar = self.row(holder)
                    self.label(bar, _t('closeAsk'), {'padRight': GAP})
                    self.btn(bar, _t('yes'), lambda depot_id=depot_id: self.act('CloseSale', depot_id))
                    self.btn(bar, _t('cancel'), lambda: self.ask_close(0))
                for sale in _rows(row.get('recent')):
                    self.line(holder, _t('recent', units=_number(sale.get('units')), isk=_number(sale.get('isk')),
                                         ago=_ago(now - _get_int(sale, 'at') / 1000.0)), True)

        def fill_near(self, holder):
            near = self.near
            if near is None:
                return self.line(holder, _t('loading'), True)
            if near.get('ok') is not True:
                return self.line(holder, _why(near), True)
            rows = _rows(near.get('systems'))
            if not rows:
                self.line(holder, _t('noNear'), True)
            cfg = self.owner.look('cfg')
            for row in rows:
                system_id = _get_int(row, 'systemId')
                self.line(holder, _t('jumps', name=_system_name(cfg, system_id), jumps=_get_int(row, 'jumps'),
                                     depots=_get_int(row, 'depots'), price=_number(row.get('minPriceIsk')),
                                     stock=_number(row.get('stockUnits'))))
                self.nav(self.row(holder), system_id)

        def nav(self, bar, system_id):
            avail = self.owner.avail
            if avail.get('starmap.SetWaypoint'):
                self.btn(bar, _t('route'), lambda: self.owner.action(
                    'route', 'starmap', 'SetWaypoint', system_id, clearOtherWaypoints=True))
            if avail.get('info.ShowInfo'):
                self.btn(bar, _t('info'), lambda: self.owner.action('info', 'info', 'ShowInfo', SOLAR_SYSTEM_TYPE,
                                                                    system_id))

        def tab_click(self, tab):
            if tab is not None:
                self.tab = tab
            if self.tab == 'near' and (tab is None or tab == 'near'):
                self.near = None
                _uthread.new(self.fetch_near, self.gen)
            elif tab is None:
                _uthread.new(self.fetch, self.gen)
            self.render(self.gen)

        def ask_close(self, depot_id):
            self.ask = depot_id
            self.render(self.gen)

        def buy_click(self, depot_id, units):
            row = ([depot for depot in self.depots() if _get_int(depot, 'depotId') == depot_id] or [None])[0]
            if row is None or self.buy is not None or not self.in_range(row) or row.get('own') == 1:
                return False
            if units < 0:
                self.note = _TEXTS['UNITS_INVALID']
                self.render(self.gen)
                return False
            self.buy = {'stage': 'quoting', 'depotId': depot_id, 'name': row.get('isotopeName') or ''}
            _uthread.new(self.quote, self.gen, self.buy, depot_id, units)
            self.render(self.gen)
            return True

        def quote(self, gen, buy, depot_id, units):
            answer = self.owner.call('Quote', depot_id, units)
            if not self.alive(gen) or self.buy is not buy:
                return
            if _ok(answer) and answer.get('code'):
                buy.update({'stage': 'confirm', 'code': '%s' % answer.get('code'), 'units': _get_int(answer, 'units'),
                            'unit': _get_int(answer, 'unitPriceIsk'), 'total': _get_int(answer, 'totalIsk'),
                            'until': _time.time() + _get_int(answer, 'expiresInMs') / 1000.0})
                self.note = ''
            else:
                self.buy = None
                self.note = _why(answer)
            self.render(gen)

        def confirm(self):
            buy = self.buy
            if buy is None or buy.get('stage') != 'confirm':
                return False
            buy['stage'] = 'pending'
            buy['until'] = buy.get('until', _time.time()) + GRACE_S
            _uthread.new(self.send_confirm, self.gen, buy)
            self.render(self.gen)
            return True

        def send_confirm(self, gen, buy):
            answer = self.owner.call('Confirm', buy.get('code'))
            if _ok(answer) and answer.get('saleId'):
                self.owner.remember_sale(answer.get('saleId'), buy.get('name'))
            if not self.alive(gen) or self.buy is not buy:
                return
            if _ok(answer):
                buy['saleId'] = answer.get('saleId')
                if answer.get('state') in ('DONE', 'CANCELLED'):
                    return self.owner.finished(buy, answer.get('state'))
            else:
                self.buy = None
                self.note = _why(answer)
            self.render(gen)

        def cancel(self):
            self.buy = None
            self.render(self.gen)

        def act(self, name, *args):
            if self.acting:
                return
            self.acting = True
            _uthread.new(self.do_act, self.gen, name, args)

        def do_act(self, gen, name, args):
            try:
                if [arg for arg in args if _int(arg, -1) <= 0]:
                    self.note = _TEXTS['PRICE_OUT_OF_RANGE']
                    return self.render(gen)
                answer = self.owner.call(name, *args)
                if not self.alive(gen):
                    return
                if _ok(answer):
                    self.note = _t(DONE_TEXT[name])
                    self.ask = 0
                    self.fetch(gen, True)
                else:
                    self.note = _why(answer)
                    self.render(gen)
            finally:
                if gen == self.gen:
                    self.acting = False

    class _Client(object):
        __notifyevents__ = [NOTIFY, 'OnSessionChanged', 'OnDisconnect']

        def __init__(self, ctx):
            self.ctx = ctx or {}
            self.on = True
            self.sm = self.session = self.char = self.system_id = self.sender = self.menu = None
            self.build_number = self.gen = 0
            self.registered = []
            self.queue = []
            self.avail = {}
            self.sent = set()
            self.known = set()
            self.bought = {}
            self.texts = False
            self.panel = _Window(self)

        def look(self, name):
            return self.ctx.get(name, getattr(_builtins, name, None))

        def cur(self):
            return self.on and getattr(_builtins, KEY, None) is self

        def stale(self, gen):
            return not self.cur() or gen != self.gen

        def system(self):
            return getattr(self.session, 'solarsystemid2', None) or getattr(self.session, 'solarsystemid', None)

        def bad(self, key, *rest):
            self.report([_item(key, '.'.join([part if isinstance(part, str) else _error_name(part)
                                              for part in rest]))])

        def call(self, name, *args):
            try:
                return getattr(self.sm.RemoteSvc(SVC), name)(*args)
            except Exception as error:
                self.bad('rpc.' + name, error)
                return None

        def remember(self, view):
            known = set([_get_int(row, 'itemId') for row in _rows(view.get('depots')) + _rows(view.get('mine'))])
            focus = view.get('focus')
            if isinstance(focus, dict) and _get_int(focus, 'depotId') > 0:
                known.add(_get_int(focus, 'itemId'))
            known.discard(0)
            self.known = known

        def remember_sale(self, sale_id, name):
            if len(self.bought) >= MAX_REMEMBERED_SALES:
                self.bought.clear()
            self.bought[sale_id] = name or ''

        def park(self):
            return self.sm.GetService('michelle').GetBallpark()

        def distance(self, item_id, fallback):
            try:
                park = self.park()
                meters = getattr(park.GetBall(item_id), 'surfaceDist', None) if park is not None else None
                if meters is not None:
                    return max(0, int(meters))
            except Exception:
                pass
            return fallback

        def say(self, text):
            try:
                self.look('eve').Message('CustomNotify', {'notify': '%s: %s' % (CAPTION, text)})
            except Exception:
                try:
                    self.sm.GetService('gameui').Say(text)
                except Exception as error:
                    self.bad('ui.say', error)

        def action(self, key, service, method, *args, **kw):
            try:
                try:
                    getattr(self.sm.GetService(service), method)(*args, **kw)
                except TypeError:
                    getattr(self.sm.GetService(service), method)(*args)
            except Exception as error:
                self.bad('act.' + key, error)

        def report(self, items):
            if self.sm is None:
                return
            for item in items:
                if item in self.sent or item in self.queue:
                    continue
                if len(self.sent) + len(self.queue) >= MAX_REPORT_ITEMS:
                    break
                self.queue.append(item)
            if self.queue and self.sender != self.gen:
                self.sender = self.gen
                try:
                    _uthread.new(self.flush, self.gen)
                except Exception:
                    self.sender = None

        def flush(self, gen):
            retries = 0
            try:
                while self.queue and self.cur() and gen == self.gen:
                    batch = self.queue[:MAX_REPORT_ITEMS]
                    answer = self.sm.RemoteSvc(SVC).Report(PROTO, self.build_number, batch)
                    if self.stale(gen):
                        return
                    if isinstance(answer, dict) and answer.get('ok') is False:
                        if answer.get('reason') != 'RATE_LIMIT' or retries >= REPORT_RETRIES:
                            return
                        retries += 1
                        _backoff(answer)
                        continue
                    for item in batch:
                        self.sent.add(item)
                        if item in self.queue:
                            self.queue.remove(item)
            except Exception:
                pass
            finally:
                if self.sender == gen:
                    self.sender = None

        def dispose(self):
            self.on = False
            self.gen += 1
            for step in (lambda: self.panel.close('dispose'), self.unpatch_menu, self.neocom_remove):
                try:
                    step()
                except Exception:
                    pass
            for event in self.registered:
                try:
                    self.sm.UnregisterForNotifyEvent(self, event)
                except Exception:
                    pass
            self.registered = []

        def run(self):
            try:
                for attempt in range(WAIT_STEPS):
                    if not self.cur():
                        return
                    self.sm = self.look('sm')
                    self.session = self.look('session')
                    if self.sm is not None and self.session is not None:
                        break
                    _sleep(WAIT_MS)
                else:
                    print('LNE_FUEL_UI:UNAVAILABLE:WAIT')
                    return self.dispose()
                build = _int(getattr(self.look('boot'), 'build', 0))
                if build not in BUILDS:
                    try:
                        self.sm.RemoteSvc(SVC).Report(PROTO, max(0, build), ['f.build=0:UNSUPPORTED_BUILD'])
                    except Exception:
                        pass
                    print('LNE_FUEL_UI:UNSUPPORTED_BUILD')
                    return self.dispose()
                self.build_number = build
                for event in self.__notifyevents__:
                    self.sm.RegisterForNotifyEvent(self, event)
                    self.registered.append(event)
                self.char = getattr(self.session, 'charid', None)
                self.system_id = self.system()
                if self.char:
                    self.connect(self.gen)
            except Exception as error:
                print('LNE_FUEL_UI:UNAVAILABLE:run:' + _error_name(error))
                self.dispose()

        def connect(self, gen):
            try:
                items = self.probe()
                if self.stale(gen):
                    return
                self.sent = set()
                self.queue = []
                self.report(items)
                _uthread.new(self.patches, gen)
                _uthread.new(self.neocom_watch, gen)
                print('LNE_FUEL_UI:READY')
            except Exception as error:
                print('LNE_FUEL_UI:UNAVAILABLE:connect:' + _error_name(error))
                self.dispose()

        def probe(self):
            items = [_item('menu.svc', _has(getattr(_load(*MENU_SVC), 'CelestialMenu', None)))]
            items += [_item('neocom.' + key, _has(_neocom_class(key))) for key in NEO_KEYS]
            items += [_item('edit.' + variant, _has(_load(module, attribute)))
                      for variant, module, attribute in EDIT_CLASSES]
            try:
                park = self.park()
                ball = park.GetBall(getattr(self.session, 'shipid', None)) if park is not None else None
                error = 'NoBall' if ball is None else (None if hasattr(ball, 'surfaceDist') else 'NoAttr')
            except Exception as failure:
                error = _error_name(failure)
            items.append(_item('ball.surfaceDist', error))
            self.avail = {}
            for key, service, method in ACTIONS:
                try:
                    error = None if hasattr(self.sm.GetService(service), method) else 'NoAttr'
                except Exception as failure:
                    error = _error_name(failure)
                self.avail[key] = error is None
                items.append(_item(key, error))
            items.append(_item('ready'))
            return items[:MAX_REPORT_ITEMS]

        def patches(self, gen):
            done = {}
            for attempt in range(PATCH_TRIES):
                if self.stale(gen):
                    return
                for name, patch in (('menu', self.patch_menu), ('neocom', self.neocom_install)):
                    if name in done:
                        continue
                    try:
                        if patch() is not False:
                            done[name] = True
                    except Exception as error:
                        if attempt == PATCH_TRIES - 1:
                            self.bad('ui.patch.' + name, error)
                if len(done) == 2:
                    return
                _sleep(PATCH_MS)

        def patch_menu(self):
            if self.menu is not None:
                return True
            cls = _load(*MENU_SVC)
            current = getattr(cls, 'CelestialMenu', None)
            if current is None:
                raise NoClass()
            original = getattr(current, ORIG, None) or current
            owner = self

            def wrapper(svc, itemID, *args, **kw):
                result = original(svc, itemID, *args, **kw)
                return owner.space_menu(result, itemID, args, kw) if owner.cur() else result

            setattr(wrapper, ORIG, original)
            setattr(cls, 'CelestialMenu', wrapper)
            self.menu = (cls, wrapper, original)
            return True

        def unpatch_menu(self):
            made = self.menu
            self.menu = None
            if made is None:
                return
            cls, wrapper, original = made
            top = getattr(cls, 'CelestialMenu', None)
            if getattr(top, '__func__', top) is wrapper:
                setattr(cls, 'CelestialMenu', getattr(original, '__func__', original))

        def space_menu(self, result, item_id, args, kw):
            try:
                slim = kw['slimItem'] if 'slimItem' in kw else (args[1] if len(args) > 1 else None)
                if slim is None:
                    try:
                        slim = self.park().GetInvItem(item_id)
                    except Exception:
                        slim = None
                wanted = item_id if type(item_id).__name__ in ('int', 'long') else 0
                if wanted <= 0 or (_int(getattr(slim, 'groupID', 0)) != DEPOT_GROUP and wanted not in self.known):
                    return result
                into = result if isinstance(result, list) else getattr(result, 'entrylist', None)
                if not isinstance(into, list):
                    self.bad('ui.menu.shape', type(result).__name__)
                    return result
                into.append(None)
                into.append([_t('menu'), lambda *args, **kw: _uthread.new(self.show, self.gen, wanted), ()])
            except Exception as error:
                self.bad('ui.menu', error)
            return result

        def neocom_install(self):
            if not self.sm.IsServiceRunning('neocom'):
                return False
            self.neocom_remove()
            ext, node, button, kind, table = [_neocom_class(key) for key in NEO_KEYS]
            wnd = _window_class()[1]
            if None in (ext, node, button, kind, table, wnd):
                raise NoClass()
            taken = table.get(WINDOW_ID)
            if taken is not None and getattr(taken, '_lne_fuel', False) is not True:
                print('LNE_FUEL_UI:NEOCOM:ID_TAKEN')
                self.report([_item('ui.neocom', 'ID_TAKEN')])
                return True
            signals = getattr(__import__(ext.__module__, fromlist=['signals']), 'signals', None) or __import__('signals')
            try:
                signal = signals.Signal(signalName='on_visible_changed')
            except TypeError:
                signal = signals.Signal()
            owner = self
            icon = _icon()

            class LneFuelButton(button):
                _lne_fuel = True

                def OnClickCommand(self, *args):
                    owner.neocom_click()

            class LneFuelExtension(ext):
                sort_priority = NEO_SORT

                @property
                def is_visible(self):
                    return True

                @property
                def on_visible_changed(self):
                    return signal

                def create_button_data(self, parent):
                    data = node(btnType=kind, wndCls=wnd, btnID=WINDOW_ID, label=CAPTION, iconPath=icon,
                                isRemovable=False, isDraggable=False, parent=parent)
                    data.RemoveChildWindow = lambda *args: _neocom_close(data)
                    return data

            table[WINDOW_ID] = LneFuelButton
            made = LneFuelExtension()
            neocom = self.sm.GetService('neocom')
            neocom.RegisterFixedButtonExtension(made)
            state = _neocom_state()
            state['ext'] = made
            state['cls'] = LneFuelButton
            self.neocom_rebuild(neocom)
            return True

        def neocom_rebuild(self, neocom):
            if getattr(neocom, 'fixedButtonDataRoot', None) is not None:
                try:
                    neocom._ReconstructFixedButtonDataRoot()
                except Exception as error:
                    self.bad('ui.neocom.rebuild', error)

        def neocom_remove(self):
            state = _neocom_state()
            made = state.pop('ext', None)
            cls = state.pop('cls', None)
            table = _neocom_class('map') if cls is not None else None
            if table is not None and table.get(WINDOW_ID) is cls:
                del table[WINDOW_ID]
            if made is None:
                return
            try:
                neocom = self.sm.GetService('neocom')
                if made in getattr(neocom, '_fixedButtonExtensions', (made,)):
                    neocom.UnregisterFixedButtonExtension(made)
                    self.neocom_rebuild(neocom)
            except Exception as error:
                self.bad('ui.neocom.remove', error)

        def neocom_lost(self):
            try:
                made = _neocom_state().get('ext')
                exts = getattr(made and self.sm.GetService('neocom'), '_fixedButtonExtensions', None)
                return exts is not None and made not in exts
            except Exception:
                return False

        def neocom_watch(self, gen):
            while not self.stale(gen):
                _sleep(NEO_WATCH_MS)
                if not self.stale(gen) and self.neocom_lost():
                    print('LNE_FUEL_UI:NEOCOM:REINSTALL')
                    try:
                        self.neocom_install()
                    except Exception as error:
                        self.bad('ui.neocom.reinstall', error)

        def neocom_click(self):
            try:
                if not self.cur():
                    return
                if self.panel.win is not None and not self.panel.player_closed():
                    return self.panel.close('neocom')
                _uthread.new(self.show, self.gen, 0)
            except Exception as error:
                self.bad('ui.neocom.click', error)

        def show(self, gen, focus):
            try:
                if self.stale(gen):
                    return
                panel = self.panel
                panel.focus = focus
                if focus:
                    panel.tab = 'sys'
                if panel.open():
                    panel.fetch(panel.gen)
            except Exception as error:
                self.bad('ui.open', error)

        def finished(self, buy, state):
            panel = self.panel
            if panel.buy is buy:
                panel.buy = None
            self.say(_t('bought', units=_number(buy.get('units')), name=buy.get('name') or '').strip()
                     if state == 'DONE' else _t('cancelled'))
            if panel.live():
                panel.fetch(panel.gen)

        def OnLneFuelChanged(self, payload=None, *args):
            try:
                if self.cur():
                    _uthread.new(self.changed, self.gen, payload)
            except Exception as error:
                print('LNE_FUEL_UI:ERROR:push:' + _error_name(error))

        def changed(self, gen, payload):
            if self.stale(gen):
                return
            payload = payload if isinstance(payload, dict) else {}
            role = payload.get('role')
            sale_id = payload.get('saleId')
            name = self.bought.pop(sale_id, None) if role != 'owner' else None
            buy = self.panel.buy
            if role != 'owner' and buy is not None and buy.get('stage') == 'pending' \
                    and buy.get('saleId') in (None, sale_id):
                return self.finished(buy, payload.get('state'))
            if role == 'buyer':
                return self.finished({'units': payload.get('units'), 'name': name}, payload.get('state'))
            if payload.get('state') == 'DONE':
                self.say(_t('sold'))
            if self.panel.live():
                self.panel.fetch(self.panel.gen)

        def OnSessionChanged(self, *args):
            try:
                if not self.cur():
                    return
                char = getattr(self.session, 'charid', None)
                system_id = self.system()
                panel = self.panel
                if char != self.char:
                    panel.close('session')
                    self.gen += 1
                    self.char = char
                    self.system_id = system_id
                    self.known = set()
                    panel.view = None
                    if char:
                        _uthread.new(self.connect, self.gen)
                elif system_id != self.system_id:
                    self.system_id = system_id
                    panel.buy = panel.near = None
                    panel.focus = 0
                    if panel.live():
                        _uthread.new(panel.fetch, panel.gen)
            except Exception as error:
                print('LNE_FUEL_UI:ERROR:session:' + _error_name(error))

        def OnDisconnect(self, *args):
            self.dispose()

    _previous = getattr(_builtins, KEY, None)
    if _previous is not None:
        try:
            _previous.dispose()
        except Exception:
            pass
    _client = _Client(_lne_context)
    setattr(_builtins, KEY, _client)
    _uthread.new(_client.run)
    print('LNE_FUEL_UI:DELIVERED')
except Exception:
    print('LNE_FUEL_UI:UNAVAILABLE:DELIVERY')
