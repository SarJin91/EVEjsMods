try:
    import __builtin__ as _bpr_builtins
    import sys as _bpr_sys
    import uthread as _bpr_uthread
    import blue as _bpr_blue

    BUILDS = (3396210, 3724492)
    SVC = 'blueprintResearchSvc'
    NOTIFY_OPEN = 'OnBlueprintResearchOpen'
    MAX_PAIRS = 64
    MAX_VALUE_CHARS = 96
    EDIT_VALUE_CHARS = 32
    PROBE_TYPE_ID = 34
    PROBE_WINDOW_ID = 'blueprintResearchProbe1'
    PROBE_CAPTION = 'Blueprint Research probe'
    PROBE_MIN_SIZE = (420, 380)
    ROW_HEIGHT = 36
    DROP_HEIGHT = 56
    ICON_SIZE = 32
    EDIT_WIDTH = 220

    _BPR_KEY = '_evejs_blueprintResearch_client'
    _BPR_WAIT_STEPS = 240
    _BPR_WAIT_MS = 500
    _BPR_CONST_MODULES = ('carbonui.uiconst', 'carbonui.const')
    _BPR_WINDOW_CLASSES = (
        ('carbon', 'carbonui.control.window', 'Window'),
        ('eve', 'eve.client.script.ui.control.eveWindow', 'Window'),
    )
    _BPR_BUTTON_CLASSES = (
        ('carbon', 'carbonui.control.button', 'Button'),
        ('eve', 'eve.client.script.ui.control.buttons', 'Button'),
    )
    _BPR_CONT_CLASSES = (
        ('carbon', 'carbonui.primitives.container', 'Container'),
    )
    _BPR_LABEL_CLASSES = (
        ('eve', 'eve.client.script.ui.control.eveLabel', 'EveLabelSmall'),
        ('carbon', 'carbonui.control.label', 'Label'),
    )
    _BPR_EDIT_CLASSES = (
        ('text', 'carbonui.control.singlelineedits.singleLineEditText', 'SingleLineEditText'),
        ('line', 'carbonui.control.singleLineEdit', 'SingleLineEdit'),
        ('uicontrols', 'uicontrols', 'SingleLineEdit'),
    )
    _BPR_ICON_MODULE = 'eve.client.script.ui.control.eveIcon'
    _BPR_MENU_SVC = ('eve.client.script.ui.services.menusvc', 'MenuSvc')
    _BPR_MENU_METHODS = (
        ('invitemmenu', 'InvItemMenu'),
        ('getmenufromitemidtypeid', 'GetMenuFromItemIDTypeID'),
    )
    _BPR_MENU_EXTRAS = 'eve.client.script.ui.services.menuSvcExtras'
    _BPR_DROP_FIELDS = ('itemID', 'typeID', 'stacksize', 'flagID', 'locationID', 'ownerID')
    _BPR_SCROLL_CLASSES = (
        ('carbon', 'carbonui.control.scrollContainer', 'ScrollContainer'),
    )
    _BPR_FILL = ('carbonui.primitives.fill', 'Fill')
    _BPR_HEAD_CLASSES = (
        ('eve', 'eve.client.script.ui.control.eveLabel', 'EveLabelLarge'),
        ('eve', 'eve.client.script.ui.control.eveLabel', 'EveLabelMedium'),
        ('carbon', 'carbonui.control.label', 'Label'),
    )
    _BPR_MEDIUM_CLASSES = (
        ('eve', 'eve.client.script.ui.control.eveLabel', 'EveLabelMedium'),
        ('carbon', 'carbonui.control.label', 'Label'),
    )
    CODEX_VIEW = 'codex'
    CODEX_WINDOW_ID = 'blueprintResearchCodex1'
    CODEX_CAPTION = 'Blueprint Research Codex'
    CODEX_MIN_SIZE = (760, 500)
    CODEX_WIDTH = 880
    CODEX_HEIGHT = 620
    CODEX_TABS = (('starter', 'Starter'), ('catalog', 'Catalog'), ('progress', 'In progress'),
                  ('discovered', 'Discovered'), ('scans', 'Scans'), ('analysis', 'Analysis'), ('tree', 'Tree'))
    CODEX_EMPTY = {
        'starter': 'No starter blueprints on this server.',
        'catalog': 'No item matches the filter.',
        'progress': 'Nothing in progress yet. Scan NPCs with a Ship Scanner and destroy them.',
        'discovered': 'Nothing discovered yet. Claimed blueprints and dropped copies show here.',
        'scans': 'No recent scans. Scanned NPCs show here until you destroy them or the scan expires.',
        'analysis': 'Nothing analysed yet. Open the analysis window and drag items from your station hangar.',
        'tree': 'Select a row and press Show tree, or type a typeID above and press Search.',
    }
    TREE_INDENT = 16
    TREE_KIND_TEXT = {'repeat': 'see above', 'cycle': 'cycle', 'cut': 'more...'}
    TREE_PATH_TEXT = {'combat': 'Scan/Loot', 'flow': 'Flow', 'lab': 'Lab', 'starter': 'Starter',
                      'declared:starter': 'Starter', 'declared:shop': 'Shop', 'declared:loot': 'Loot (mod)'}
    TREE_SOURCES = (('scan', 'Scans', 'scans'), ('kill', 'Kills', 'kills'), ('analysis', 'Analysis', 'analysis'),
                    ('usage', 'Use', 'usage'), ('flow', 'Flow', 'flow'), ('lab', 'Lab', 'lab'))
    TREE_REFUSED = {'NOT_DISCOVERABLE': 'This type has no blueprint to research.',
                    'DISABLED': 'The tree is off on this server.'}
    BUSY_NOTE = 'The server is busy, try again in a moment.'
    ANALYSIS_MENU = True
    ANALYSIS_VIEW = 'analysis'
    ANALYSIS_WINDOW_ID = 'blueprintResearchAnalysis1'
    ANALYSIS_CAPTION = 'Blueprint Research Analysis'
    ANALYSIS_MENU_LABEL = 'Analyze for Blueprint Research'
    ANALYSIS_MIN_SIZE = (720, 460)
    ANALYSIS_WIDTH = 860
    ANALYSIS_HEIGHT = 580
    ANALYSIS_LEFT_W = 320
    ANALYSIS_DROP_H = 70
    ANALYSIS_ITEM_H = 38
    ANALYSIS_LINE_H = 58
    ANALYSIS_BAR_W = 260
    ANALYSIS_ACTIONS_H = 34
    ANALYSIS_DEFAULT_MAX = 20
    ANALYSIS_DEFAULT_GAP_MS = 500
    ANALYSIS_HANGAR_FLAG = 4
    ANALYSIS_WARNING = 'Analysed items are destroyed. This cannot be undone.'
    ANALYSIS_DROP_TEXT = 'Drag items from your station hangar here'
    ANALYSIS_EMPTY = 'No items yet. Drag them here or use Add from hangar.'
    ANALYSIS_REASON_TEXT = {
        'NOT_IN_HANGAR': 'Not in your hangar at this station',
        'NOT_ANALYZABLE': 'Cannot be analysed (blueprint, ship or container)',
        'NOT_IN_CATALOG': 'No blueprint to research',
        'NOT_FOUND': 'Item no longer exists',
        'ALREADY_COMPLETE': 'Research already complete',
        'BELOW_ONE_RUN': 'Too few units for a point',
    }
    ANALYSIS_REFUSED_TEXT = {
        'DISABLED': 'Analysis is off on this server.', 'NOT_DOCKED': 'Dock at a station first.',
        'TOO_MANY': 'Too many items in one analysis.', 'QUOTE_EXPIRED': 'The quote expired, it was refreshed.',
        'QUOTE_STALE': 'Your items changed, check the new quote.', 'QUOTE_USED': 'This quote was already used.',
        'QUOTE_UNKNOWN': 'The quote is gone, it was refreshed.', 'EMPTY': 'Nothing here can be analysed.',
    }
    ANALYSIS_DROP_BACK = (0.29, 0.53, 0.72, 0.16)
    ANALYSIS_PICK_ON = (0.29, 0.53, 0.72, 0.36)
    ANALYSIS_WARN_COLOR = (0.95, 0.42, 0.30, 1.0)
    ANALYSIS_GAIN_COLOR = (0.40, 0.85, 0.45, 1.0)
    ANALYSIS_BAD_COLOR = (0.90, 0.36, 0.32, 1.0)
    ANALYSIS_DIM_COLOR = (1.0, 1.0, 1.0, 0.45)
    LAB_MENU = True
    LAB_VIEW = 'lab'
    LAB_WINDOW_ID = 'blueprintResearchLab1'
    LAB_CAPTION = 'Blueprint Research Lab'
    LAB_INPUTS_H = 150
    LAB_INPUT_H = 20
    LAB_EMPTY = 'No items yet. Drag accepted items here or use Add from hangar.'
    LAB_NO_TARGET = 'Pick a target: open the lab from the Codex or type !bpr lab <typeID>.'
    LAB_WARNING = 'Used items are destroyed. Only the units needed are taken.'
    LAB_RULE_TEXT = {'recipe': 'material', 'datacore': 'datacore', 'related': 'related', 'override': 'set by server'}
    LAB_REASON_TEXT = {
        'NOT_ACCEPTED': 'Not accepted for this target', 'USE_ANALYSIS': 'Use analysis for this item',
        'BELOW_ONE_POINT': 'Too few units for a point', 'TARGET_COMPLETE': 'Research already complete',
        'DAILY_LIMIT': 'Daily lab limit reached', 'LAB_MAX_PERCENT': 'Lab share of this target is full',
        'NOT_ANALYZABLE': 'Cannot be used (blueprint, ship or container)',
    }
    _BPR_MENU_ORIGINAL = '_bpr_menu_original'
    CODEX_STATE_TEXT = {'UNKNOWN': 'Not researched', 'OPEN': 'Researching', 'READY': 'Ready to claim',
                        'CLAIMED': 'Claimed', 'LOCKED': 'Locked'}
    CODEX_BPO_TEXT = {'UNKNOWN': 'Not researched yet', 'OPEN': 'Researching, claim at 100%',
                      'READY': 'Ready - claim it below, it goes to Redeem Items',
                      'CLAIMED': 'Claimed - waits in Redeem Items', 'LOCKED': 'Locked - research the parts first'}
    CODEX_CLAIM_TEXT = {'NOT_READY': 'Not ready yet.', 'ALREADY_CLAIMED': 'Already claimed.',
                        'LOCKED': 'Locked - research the parts first.',
                        'STARTER_COOLDOWN': 'Starter blueprint claimed recently, try again later.',
                        'CLAIM_DISABLED': 'Claiming is off on this server.', 'RATE_LIMITED': 'Too fast, try again.',
                        'UNKNOWN_TYPE': 'This item cannot be researched.', 'NO_ACCOUNT': 'No account for the claim.'}
    CODEX_CLAIMED_NOTE = 'Sent to Redeem Items: open it in your station inventory and redeem the blueprint to your hangar'
    CODEX_STARTER_STATE = 'Starter - claim any time'
    CODEX_STARTER_BPO = 'Unlocked from the start - claim it as often as you like, it goes to Redeem Items'
    CODEX_STARTER_SENT = 'Starter blueprint sent to Redeem Items.'
    CODEX_STARTER_COLOR = (0.95, 0.78, 0.30, 0.95)
    CODEX_STARTER_BACK = (0.95, 0.78, 0.30, 0.10)
    CODEX_STARTER_BAND_H = 40
    CODEX_POLL_MIN_MS = 1000
    CODEX_POLL_MAX_MS = 60000
    CODEX_POLL_MS = 5000
    CODEX_RETRY_MAX_MS = 2000
    CODEX_FETCH_TRIES = 3
    CODEX_TAB_W = 100
    CODEX_TAB_H = 28
    CODEX_HEAD_H = 40
    CODEX_TOOLS_H = 30
    CODEX_STATUS_H = 22
    CODEX_DETAIL_W = 310
    CODEX_ROW_H = 46
    CODEX_SCAN_H = 28
    CODEX_ICON = 32
    CODEX_BIG_ICON = 64
    CODEX_BAR_W = 190
    CODEX_FILTER_W = 210
    CODEX_FILTER_CHARS = 48
    CODEX_CELL_W = 22
    CODEX_SOURCE_LABEL_W = 70
    CODEX_SOURCE_VALUE_W = 54
    CODEX_TAB_ON = (0.29, 0.53, 0.72, 0.60)
    CODEX_TAB_OFF = (1.0, 1.0, 1.0, 0.07)
    CODEX_ROW_ON = (0.29, 0.53, 0.72, 0.32)
    CODEX_ROW_HOVER = (1.0, 1.0, 1.0, 0.08)
    CODEX_ROW_OFF = (1.0, 1.0, 1.0, 0.02)
    CODEX_SCAN_BACK = (0.95, 0.75, 0.30, 0.12)
    CODEX_PANEL_BACK = (1.0, 1.0, 1.0, 0.04)
    CODEX_BAR_BACK = (1.0, 1.0, 1.0, 0.10)
    CODEX_ICON_BACK = (0.20, 0.27, 0.34, 0.90)
    CODEX_STATE_COLOR = {'UNKNOWN': (0.55, 0.55, 0.55, 0.80), 'OPEN': (0.90, 0.66, 0.22, 0.95),
                         'READY': (0.36, 0.82, 0.38, 0.95), 'CLAIMED': (0.42, 0.62, 0.90, 0.95),
                         'LOCKED': (0.92, 0.40, 0.24, 0.95)}
    CODEX_SOURCE_COLOR = {'kills': (0.86, 0.34, 0.30, 0.95), 'scans': (0.32, 0.76, 0.86, 0.95),
                          'analysis': (0.66, 0.46, 0.90, 0.95), 'usage': (0.92, 0.80, 0.36, 0.95),
                          'flow': (0.40, 0.84, 0.62, 0.95), 'lab': (0.88, 0.52, 0.78, 0.95)}
    CODEX_CELL_ON = (0.32, 0.66, 0.96, 0.95)
    CODEX_CELL_OFF = (1.0, 1.0, 1.0, 0.12)
    CODEX_SHIP_CATEGORY = 6
    NEOCOM_BUTTON = True
    _BPR_NEO = 'eve.client.script.ui.shared.neocom.neocom.'
    _BPR_NEO_CLASSES = (
        ('ext', ('fixedButtonExtension',), 'FixedButtonExtension'),
        ('btn', ('btnData.btnDataNode', 'btnData'), 'BtnDataNode'),
        ('cls', ('buttons.buttonWindow', 'neocomButtons.buttonWindow'), 'ButtonWindow'),
        ('const', ('neocomConst',), 'BTNTYPE_WINDOW'),
        ('map', ('neocomButtonClasses',), 'NEOCOM_BUTTON_CLASSES_BY_ID'),
    )
    _BPR_NEO_KEY = '_evejs_blueprintResearch_neocom'
    _BPR_NEO_ID = 'blueprintresearch'
    _BPR_NEO_ICON = 'res:/UI/Texture/WindowIcons/industry.png'
    _BPR_NEO_SORT = 41
    _BPR_NEO_TRIES = 90
    _BPR_NEO_RETRY_MS = 2000
    _BPR_NEO_WATCH_MS = 5000

    class NoClass(Exception):
        pass

    class NoParent(Exception):
        pass

    class NoWindow(Exception):
        pass

    def _bpr_error(error):
        try:
            return 'err:' + type(error).__name__
        except Exception:
            return 'err:Exception'

    def _bpr_text(value):
        try:
            text = '%s' % (value,)
        except Exception:
            text = '?'
        return str(''.join([c if 32 <= ord(c) < 127 else '?' for c in text])[:MAX_VALUE_CHARS])

    def _bpr_load(module, attribute):
        try:
            return getattr(__import__(module, fromlist=[attribute]), attribute, None)
        except Exception:
            return None

    def _bpr_pick(candidates):
        for variant, module, attribute in candidates:
            found = _bpr_load(module, attribute)
            if found is not None:
                return variant, found
        return None, None

    def _bpr_uiconst():
        for module in _BPR_CONST_MODULES:
            found = _bpr_load(module, 'TOTOP')
            if found is not None:
                return __import__(module, fromlist=['TOTOP'])
        raise NoClass()

    def _bpr_place(cls, extra, **kw):
        if extra:
            try:
                merged = dict(kw)
                merged.update(extra)
                return cls(**merged)
            except Exception:
                pass
        return cls(**kw)

    class _ProbeWindow(object):

        def __init__(self, owner, generation):
            self.owner = owner
            self.generation = generation
            self.win = None
            self.const = None
            self.classes = {}
            self.pairs = []
            self.edit = None
            self.status = None
            self.busy = False

        def put(self, key, value):
            text = _bpr_text(value)
            for pair in self.pairs:
                if pair[0] == key:
                    pair[1] = text
                    return
            if len(self.pairs) < MAX_PAIRS:
                self.pairs.append([key, text])

        def live(self):
            return self.owner.current() and self.generation == self.owner.generation

        def make(self, kind, candidates):
            found = self.classes.get(kind)
            if found is None:
                variant, found = _bpr_pick(candidates)
                if found is None:
                    raise NoClass()
                self.classes[kind] = found
            return found

        def set_text(self, label, text):
            try:
                label.text = text
            except Exception:
                label.SetText(text)

        def note(self, text):
            try:
                if self.status is not None:
                    self.set_text(self.status, text)
            except Exception:
                pass

        def label(self, parent, text, align):
            cls = self.make('label', _BPR_LABEL_CLASSES)
            return _bpr_place(cls, {'padLeft': 4}, parent=parent, text=text, align=align)

        def button(self, parent, text, func, align):
            cls = self.make('button', _BPR_BUTTON_CLASSES)
            return _bpr_place(cls, {'padRight': 4}, parent=parent, label=text, func=func, align=align)

        def row(self, parent, height):
            cls = self.make('container', _BPR_CONT_CLASSES)
            return _bpr_place(cls, {'padTop': 4}, parent=parent, align=self.const.TOTOP, height=height)

        def body_of(self, win):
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
                    return body, where
            raise NoParent()

        def close(self):
            win, self.win = self.win, None
            try:
                if win is not None:
                    win.Close()
            except Exception:
                pass

        def open(self):
            self.put('p.build', self.owner.build)
            self.put('p.py', _bpr_sys.version.split()[0])
            try:
                self.const = _bpr_uiconst()
                variant, window = _bpr_pick(_BPR_WINDOW_CLASSES)
                if window is None:
                    raise NoWindow()
                self.put('p.win', variant)
                try:
                    win = window.Open(windowID=PROBE_WINDOW_ID, caption=PROBE_CAPTION, minSize=PROBE_MIN_SIZE)
                except TypeError:
                    win = window.Open(windowID=PROBE_WINDOW_ID, caption=PROBE_CAPTION)
                if win is None and hasattr(window, 'GetIfOpen'):
                    win = window.GetIfOpen(windowID=PROBE_WINDOW_ID)
                if win is None:
                    raise NoWindow()
                self.win = win
                body, where = self.body_of(win)
                self.put('p.win.parent', where)
                self.layout(body)
            except Exception as error:
                self.put('p.win.open', _bpr_error(error))
                self.close()
                _bpr_uthread.new(self.send_report, self.generation)

        def layout(self, body):
            const = self.const
            self.status = self.label(self.row(body, ROW_HEIGHT), 'Blueprint Research probe, client build %s' % self.owner.build,
                                     const.TOLEFT)
            self.icons(self.row(body, ICON_SIZE + 8))
            self.names(self.row(body, ROW_HEIGHT))
            self.menus()
            self.edit_row(self.row(body, ROW_HEIGHT))
            self.drop_row(self.row(body, DROP_HEIGHT))
            bar = self.row(body, ROW_HEIGHT)
            gen = self.generation
            self.button(bar, 'Send report', lambda *a, **k: self.click_report(gen), const.TOLEFT)
            self.button(bar, 'Close', lambda *a, **k: self.close(), const.TOLEFT)

        def icons(self, parent):
            const = self.const
            size = dict(parent=parent, align=const.TOLEFT, width=ICON_SIZE, height=ICON_SIZE)
            icon_cls = _bpr_load(_BPR_ICON_MODULE, 'Icon')
            item_cls = _bpr_load(_BPR_ICON_MODULE, 'ItemIcon')
            for key, cls, kw in (('p.icon.icon', icon_cls, {'typeID': PROBE_TYPE_ID}),
                                 ('p.icon.itemicon', item_cls, {'typeID': PROBE_TYPE_ID})):
                if cls is None:
                    self.put(key, 'missing')
                    continue
                try:
                    merged = dict(size)
                    merged.update(kw)
                    cls(**merged)
                    self.put(key, 'ok')
                except Exception as error:
                    self.put(key, _bpr_error(error))
            if icon_cls is None:
                self.put('p.icon.loadiconbytypeid', 'missing')
            else:
                try:
                    icon = icon_cls(**size)
                    loader = getattr(icon, 'LoadIconByTypeID', None)
                    if loader is None:
                        self.put('p.icon.loadiconbytypeid', 'missing')
                    else:
                        loader(PROBE_TYPE_ID)
                        self.put('p.icon.loadiconbytypeid', 'ok')
                except Exception as error:
                    self.put('p.icon.loadiconbytypeid', _bpr_error(error))
            self.label(parent, 'Three Tritanium icons expected here', const.TOLEFT)

        def names(self, parent):
            shown = []
            try:
                evetypes = __import__('evetypes')
                name = evetypes.GetName(PROBE_TYPE_ID)
                self.put('p.name.evetypes', name)
                shown.append('evetypes: %s' % _bpr_text(name))
            except Exception as error:
                self.put('p.name.evetypes', _bpr_error(error))
            try:
                name = self.owner.lookup('cfg').invtypes.Get(PROBE_TYPE_ID).name
                self.put('p.name.cfg', name)
                shown.append('cfg: %s' % _bpr_text(name))
            except Exception as error:
                self.put('p.name.cfg', _bpr_error(error))
            self.label(parent, ' | '.join(shown) or 'no type names', self.const.TOLEFT)

        def menus(self):
            menu_cls = _bpr_load(_BPR_MENU_SVC[0], _BPR_MENU_SVC[1])
            self.put('p.menu.svc', 'ok' if menu_cls is not None else 'missing')
            for key, method in _BPR_MENU_METHODS:
                self.put('p.menu.' + key, 'ok' if menu_cls is not None and hasattr(menu_cls, method) else 'missing')
            try:
                running = self.owner.sm.GetService('menu')
                found = [key for key, method in _BPR_MENU_METHODS if hasattr(running, method)]
                self.put('p.menu.live', ','.join(found) or 'none')
            except Exception as error:
                self.put('p.menu.live', _bpr_error(error))
            try:
                extras = __import__(_BPR_MENU_EXTRAS, fromlist=['__name__'])
                names = [name for name in dir(extras) if not name.startswith('_')]
                self.put('p.menu.extras', ','.join(names) or 'none')
            except Exception as error:
                self.put('p.menu.extras', _bpr_error(error))

        def edit_row(self, parent):
            const = self.const
            try:
                variant, cls = _bpr_pick(_BPR_EDIT_CLASSES)
                if cls is None:
                    raise NoClass()
                self.edit = _bpr_place(cls, {'maxLength': EDIT_VALUE_CHARS}, parent=parent, align=const.TOLEFT,
                                      width=EDIT_WIDTH)
                self.put('p.edit.class', variant)
            except Exception as error:
                self.edit = None
                self.put('p.edit.class', _bpr_error(error))
            self.button(parent, 'Send', lambda *a, **k: self.click_edit(), const.TOLEFT)

        def edit_text(self):
            getter = getattr(self.edit, 'GetValue', None)
            value = getter() if getter is not None else getattr(self.edit, 'text', '')
            return ('%s' % (value or '')).strip()

        def click_edit(self):
            try:
                if self.edit is None:
                    self.put('p.edit.value', 'missing')
                    return
                value = self.edit_text()[:EDIT_VALUE_CHARS]
                self.put('p.edit.value', value)
                self.note('Text kept for the report: %s' % _bpr_text(value))
            except Exception as error:
                self.put('p.edit.value', _bpr_error(error))

        def drop_row(self, parent):
            const = self.const
            container = self.make('container', _BPR_CONT_CLASSES)
            probe = self
            box = None
            try:
                class BlueprintResearchDropBox(container):
                    def OnDropData(self, dragObj, nodes):
                        probe.dropped(dragObj, nodes)
                box = BlueprintResearchDropBox(parent=parent, align=const.TOALL, state=const.UI_NORMAL)
                self.put('p.drop.ready', 'sub')
            except Exception as error:
                try:
                    box = container(parent=parent, align=const.TOALL, state=const.UI_NORMAL)
                    box.OnDropData = lambda dragObj, nodes: probe.dropped(dragObj, nodes)
                    self.put('p.drop.ready', 'attr:' + _bpr_error(error))
                except Exception as fallback:
                    self.put('p.drop.ready', _bpr_error(fallback))
            if box is not None:
                self.label(box, 'Drop here: drag a Tritanium stack from the item hangar', const.TOLEFT)

        def dropped(self, dragObj, nodes):
            try:
                self.put('p.drop.hit', '1')
                self.put('p.drop.drag', type(dragObj).__name__)
                nodes = list(nodes or ())
                self.put('p.drop.n', len(nodes))
                if not nodes:
                    return
                node = nodes[0]
                self.put('p.drop.class', type(node).__name__)
                self.put('p.drop.guid', getattr(node, '__guid__', None))
                item = getattr(node, 'item', None)
                self.put('p.drop.has_item', '1' if item is not None else '0')
                source = item if item is not None else node
                for field in _BPR_DROP_FIELDS:
                    try:
                        value = getattr(source, field, None)
                        if value is None:
                            value = getattr(node, field, None)
                    except Exception as error:
                        value = _bpr_error(error)
                    self.put('p.drop.' + field.lower(), value)
                self.note('Dropped %s, now press Send report' % type(node).__name__)
            except Exception as error:
                self.put('p.drop.error', _bpr_error(error))

        def click_report(self, generation):
            if self.busy:
                return
            self.busy = True
            self.note('Sending...')
            _bpr_uthread.new(self.send_report, generation)

        def send_report(self, generation):
            try:
                if not self.live() or generation != self.generation:
                    return
                pairs = [(key, value) for key, value in self.pairs][:MAX_PAIRS]
                reply = self.owner.sm.RemoteSvc(SVC).Report(pairs)
                try:
                    ok = reply.get('ok') is True
                    reason = reply.get('reason')
                except Exception:
                    ok, reason = False, 'reply'
                if ok:
                    self.note('Report sent (%d values)' % len(pairs))
                else:
                    self.note('Report refused: %s' % _bpr_text(reason))
            except Exception as error:
                self.note('Report failed: %s' % _bpr_error(error))
            finally:
                self.busy = False

    def _bpr_int(value):
        try:
            return int(value)
        except Exception:
            return 0

    def _bpr_get(reply, key, default=None):
        try:
            value = reply.get(key)
        except Exception:
            return default
        return default if value is None else value

    def _bpr_starter(row):
        return _bpr_int(row.get('starter')) == 1

    def _bpr_points(row, pct):
        return '%d / %d  %d%%' % (_bpr_int(row.get('points')), _bpr_int(row.get('threshold')), pct)

    def _bpr_records(fields, values):
        names = [_bpr_text(name) for name in (fields or ())]
        out = []
        for value in values or ():
            try:
                out.append(dict(zip(names, list(value))))
            except Exception:
                pass
        return out

    def _bpr_paths(row):
        found = []
        for path in _bpr_text(row.get('paths')).split(','):
            label = TREE_PATH_TEXT.get(path)
            if label and label not in found:
                found.append(label)
        return ', '.join(found) or 'No path'

    def _bpr_tint(control, rgba):
        try:
            setter = getattr(control, 'SetRGBA', None)
            if setter is not None:
                setter(*rgba)
            else:
                control.color = rgba
        except Exception:
            pass

    def _bpr_age(seconds):
        seconds = max(0, _bpr_int(seconds))
        if seconds < 60:
            return 'just now'
        if seconds < 3600:
            return '%d min ago' % (seconds // 60)
        return '%d h ago' % (seconds // 3600)

    def _bpr_clamp(value, low, high, default):
        number = _bpr_int(value)
        return max(low, min(high, number)) if number else default

    def _bpr_destroyed(win):
        try:
            return bool(getattr(win, 'destroyed', False))
        except Exception:
            return True

    def _bpr_neo_state():
        state = getattr(_bpr_builtins, _BPR_NEO_KEY, None)
        if not isinstance(state, dict):
            state = {}
            setattr(_bpr_builtins, _BPR_NEO_KEY, state)
        return state

    def _bpr_neo(key):
        for name, modules, attribute in _BPR_NEO_CLASSES:
            for module in modules if name == key else ():
                found = _bpr_load(_BPR_NEO + module, attribute)
                if found is not None:
                    return found
        return None

    def _bpr_codex_class(base):
        state = _bpr_neo_state()
        made = state.get('wnd')
        if base is None or (made is not None and base in made.__bases__):
            return made if base is not None else None

        class BlueprintResearchCodexWindow(base):
            default_windowID = CODEX_WINDOW_ID
            default_caption = CODEX_CAPTION
            default_iconNum = _BPR_NEO_ICON
        state['wnd'] = BlueprintResearchCodexWindow
        return BlueprintResearchCodexWindow

    def _bpr_neo_rebuild(neo):
        if getattr(neo, 'fixedButtonDataRoot', None) is not None:
            try:
                neo._ReconstructFixedButtonDataRoot()
            except Exception as error:
                print('BPR_UI:NEOCOM:rebuild:' + _bpr_error(error))

    class _BprWindow(object):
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
            self.icon_ok = True
            self.status = None

        def live(self):
            return self.alive and self.win is not None and not _bpr_destroyed(self.win) \
                and self.owner.current() and self.generation == self.owner.generation

        def open_window(self, window_id, caption, min_size, width, height, wrap=None):
            self.const = _bpr_uiconst()
            variant, window = _bpr_pick(_BPR_WINDOW_CLASSES)
            if window is None:
                raise NoWindow()
            if wrap is not None:
                try:
                    window = wrap(window) or window
                except Exception as error:
                    print('BPR_UI:NEOCOM:window:' + _bpr_error(error))
            try:
                win = window.Open(windowID=window_id, caption=caption, minSize=min_size, width=width, height=height)
            except TypeError:
                win = window.Open(windowID=window_id, caption=caption)
            if win is None and hasattr(window, 'GetIfOpen'):
                win = window.GetIfOpen(windowID=window_id)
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
            scroll = _bpr_pick(_BPR_SCROLL_CLASSES)[1]
            try:
                box = scroll(parent=parent, align=const.TOALL) if scroll is not None else None
            except Exception:
                box = None
            if box is None:
                box = self.cont(parent, const.TOALL, {'clipChildren': True})
            return box

        def call_limited(self, generation, req, method, *args):
            for attempt in range(CODEX_FETCH_TRIES):
                if not self.live() or generation != self.generation or (req is not None and req != self.req):
                    return None
                reply = getattr(self.owner.sm.RemoteSvc(SVC), method)(*args)
                if _bpr_get(reply, 'reason') != 'RATE_LIMITED':
                    return reply
                wait = _bpr_int(_bpr_get(reply, 'retryMs', CODEX_RETRY_MAX_MS))
                _bpr_blue.pyos.synchro.SleepWallclock(max(50, min(CODEX_RETRY_MAX_MS, wait)))
            if self.live() and (req is None or req == self.req):
                self.note(BUSY_NOTE)
            return None

        def make(self, kind, candidates):
            found = self.classes.get(kind)
            if found is None:
                variant, found = _bpr_pick(candidates)
                if found is None:
                    raise NoClass()
                self.classes[kind] = found
            return found

        def cont(self, parent, align, extra=None, **kw):
            cls = self.make('container', _BPR_CONT_CLASSES)
            return _bpr_place(cls, extra, parent=parent, align=align, **kw)

        def fill(self, parent, color, align=None, **kw):
            cls = _bpr_load(*_BPR_FILL)
            if cls is None:
                return None
            base = dict(parent=parent, align=self.const.TOALL if align is None else align, color=color)
            for key in ('width', 'height'):
                if key in kw:
                    base[key] = kw.pop(key)
            try:
                return _bpr_place(cls, kw, **base)
            except Exception:
                return None

        def text(self, parent, value, align, kind='label', extra=None, **kw):
            ladder = {'label': _BPR_LABEL_CLASSES, 'medium': _BPR_MEDIUM_CLASSES, 'head': _BPR_HEAD_CLASSES}[kind]
            cls = self.make(kind, ladder)
            return _bpr_place(cls, extra, parent=parent, text=value, align=align, **kw)

        def button(self, parent, value, func, align, extra=None):
            cls = self.make('button', _BPR_BUTTON_CLASSES)
            return _bpr_place(cls, extra, parent=parent, label=value, func=func, align=align)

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
                    print('BPR_UI:ERROR:' + self.TAG + ':' + _bpr_error(error))
            return call

        def icon(self, parent, type_id, size, name):
            const = self.const
            if self.icon_ok:
                cls = _bpr_load(_BPR_ICON_MODULE, 'Icon')
                made = None
                try:
                    if cls is None:
                        raise NoClass()
                    made = cls(parent=parent, align=const.CENTER, width=size, height=size, state=const.UI_DISABLED)
                    made.LoadIconByTypeID(typeID=_bpr_int(type_id))
                    return made
                except Exception as error:
                    self.icon_ok = False
                    print('BPR_UI:ICON:' + _bpr_error(error))
                    try:
                        if made is not None:
                            made.Close()
                    except Exception:
                        pass
            box = self.cont(parent, const.CENTER, width=size, height=size, state=const.UI_DISABLED)
            letter = (_bpr_text(name) or '?')[:1].upper()
            self.text(box, letter, const.CENTER, 'medium' if size >= 48 else 'label')
            self.fill(box, CODEX_ICON_BACK)
            return box

        def bar(self, parent, pct, color, height, width=CODEX_DETAIL_W - 16, extra=None):
            const = self.const
            strip = self.cont(parent, const.TOTOP, {'padTop': 4}, height=height)
            inner = self.cont(strip, const.TOLEFT, width=width)
            front = self.fill(inner, color, const.TOLEFT, width=int(width * pct / 100))
            if front is not None and pct <= 0:
                try:
                    front.display = False
                except Exception:
                    pass
            if extra is not None and extra[0] > 0:
                self.fill(inner, extra[1], const.TOLEFT, width=max(1, int(width * extra[0] / 100)))
            self.fill(inner, CODEX_BAR_BACK)
            return strip

    class _CodexWindow(_BprWindow):
        TAG = 'codex'

        def __init__(self, owner, generation, payload):
            _BprWindow.__init__(self, owner, generation)
            self.poll_ms = _bpr_clamp(_bpr_get(payload, 'pollMs', CODEX_POLL_MS), CODEX_POLL_MIN_MS,
                                      CODEX_POLL_MAX_MS, 5000)
            self.tab = 'catalog'
            self.page = 0
            self.filter = ''
            self.has_more = False
            self.rows = []
            self.scans = []
            self.recs = {}
            self.selected = None
            self.list_sig = None
            self.detail_sig = None
            self.notes = {}
            self.sent = {}
            self.claiming = False
            self.hover = None
            self.edit = None
            self.tab_fills = {}
            self.tab_boxes = {}
            self.tree_root = 0
            self.tree_on = False
            self.summary = None
            self.page_label = None
            self.listbox = None
            self.detail = None
            self.filter_box = None

        def open(self):
            body = self.open_window(CODEX_WINDOW_ID, CODEX_CAPTION, CODEX_MIN_SIZE, CODEX_WIDTH, CODEX_HEIGHT,
                                    _bpr_codex_class if NEOCOM_BUTTON else None)
            self.layout(body)
            self.request()
            _bpr_uthread.new(self.poll, self.generation)

        def layout(self, body):
            const = self.const
            head = self.cont(body, const.TOTOP, height=CODEX_HEAD_H)
            self.summary = self.text(head, '', const.TORIGHT, 'label', {'padRight': 8, 'top': 12})
            self.text(head, 'Blueprint Research Codex', const.TOLEFT, 'head', {'padLeft': 6, 'top': 6})
            tabs = self.cont(body, const.TOTOP, {'padTop': 2}, height=CODEX_TAB_H)
            for key, title in CODEX_TABS:
                tab = self.cont(tabs, const.TOLEFT, {'padRight': 2}, width=CODEX_TAB_W, state=const.UI_NORMAL)
                self.text(tab, title, const.CENTER, 'medium')
                self.tab_fills[key] = self.fill(tab, CODEX_TAB_ON if key == self.tab else CODEX_TAB_OFF)
                tab.OnClick = self.guard(self.switch, key)
                self.tab_boxes[key] = tab
            self.show_tree_tab()
            tools = self.cont(body, const.TOTOP, {'padTop': 6}, height=CODEX_TOOLS_H)
            self.button(tools, 'Next', self.guard(self.turn, 1), const.TORIGHT, {'padLeft': 4})
            self.page_label = self.text(tools, '', const.TORIGHT, 'label', {'padLeft': 8, 'padRight': 4, 'top': 7})
            self.button(tools, 'Prev', self.guard(self.turn, -1), const.TORIGHT)
            self.button(tools, 'Refresh', self.guard(self.request), const.TORIGHT, {'padRight': 12})
            self.filter_box = self.cont(tools, const.TOALL)
            self.filter_row(self.filter_box)
            footer = self.cont(body, const.TOBOTTOM, {'padTop': 4}, height=CODEX_STATUS_H)
            self.status = self.text(footer, 'Loading...', const.TOLEFT, 'label', {'padLeft': 6, 'top': 4})
            main = self.cont(body, const.TOALL, {'padTop': 6})
            panel = self.cont(main, const.TORIGHT, {'padLeft': 8}, width=CODEX_DETAIL_W)
            self.detail = self.cont(panel, const.TOALL, {'padLeft': 8, 'padRight': 8, 'padTop': 8, 'padBottom': 8})
            self.fill(panel, CODEX_PANEL_BACK)
            self.listbox = self.scroll_box(main)

        def filter_row(self, parent):
            const = self.const
            try:
                variant, cls = _bpr_pick(_BPR_EDIT_CLASSES)
                if cls is None:
                    raise NoClass()
                self.edit = _bpr_place(cls, {'maxLength': CODEX_FILTER_CHARS, 'hintText': 'Name, or typeID in Tree'},
                                       parent=parent, align=const.TOLEFT, width=CODEX_FILTER_W)
                try:
                    self.edit.OnReturn = self.guard(self.search)
                except Exception:
                    pass
                self.button(parent, 'Search', self.guard(self.search), const.TOLEFT, {'padLeft': 4})
                self.button(parent, 'Clear', self.guard(self.clear_filter), const.TOLEFT, {'padLeft': 4})
            except Exception as error:
                self.edit = None
                print('BPR_UI:FILTER:' + _bpr_error(error))
                self.text(parent, 'Filter not available in this client', const.TOLEFT, 'label', {'top': 7})

        def edit_value(self):
            try:
                getter = getattr(self.edit, 'GetValue', None)
                value = getter() if getter is not None else getattr(self.edit, 'text', '')
                return _bpr_text(('%s' % (value or '')).strip())[:CODEX_FILTER_CHARS]
            except Exception:
                return ''

        def search(self):
            if self.edit is None:
                return
            if self.tab == 'tree':
                self.show_tree(_bpr_int(self.edit_value()))
                return
            self.filter = self.edit_value()
            if self.tab != 'catalog':
                self.tab = 'catalog'
                self.paint_tabs()
            self.page = 0
            self.request()

        def clear_filter(self):
            try:
                self.edit.SetValue('')
            except Exception:
                try:
                    self.edit.text = ''
                except Exception:
                    pass
            self.filter = ''
            self.page = 0
            self.request()

        def paint_tabs(self):
            for key, fill in self.tab_fills.items():
                _bpr_tint(fill, CODEX_TAB_ON if key == self.tab else CODEX_TAB_OFF)
            try:
                self.filter_box.display = self.tab in ('catalog', 'tree')
            except Exception:
                pass

        def show_tree_tab(self):
            try:
                self.tab_boxes['tree'].display = self.tree_on
            except Exception:
                pass

        def show_tree(self, type_id):
            if type_id <= 0:
                self.note('Type a typeID first.')
                return
            self.tree_root = type_id
            self.selected = type_id
            self.list_sig = None
            if self.tab != 'tree':
                self.tab = 'tree'
                self.page = 0
                self.paint_tabs()
            self.note('Loading...')
            self.request()

        def switch(self, tab):
            if tab == self.tab:
                return
            self.tab = tab
            self.page = 0
            self.selected = None
            self.paint_tabs()
            self.note('Loading...')
            self.request()

        def turn(self, step):
            if step < 0 and self.page <= 0:
                return
            if step > 0 and not self.has_more:
                return
            self.page = max(0, self.page + step)
            self.request()

        def request(self):
            self.req += 1
            _bpr_uthread.new(self.fetch, self.generation, self.req)

        def poll(self, generation):
            while self.live() and generation == self.generation:
                _bpr_blue.pyos.synchro.SleepWallclock(self.poll_ms)
                if not self.live() or generation != self.generation:
                    return
                if self.fetching <= 0:
                    self.request()

        def fetch(self, generation, req):
            self.fetching += 1
            try:
                if self.tab == 'tree':
                    reply = self.call_limited(generation, req, 'GetTree', self.tree_root) if self.tree_root \
                        else {'ok': True}
                    if reply is not None and req == self.req and self.live() and self.tab == 'tree':
                        self.apply_tree(reply)
                    return
                reply = self.call_limited(generation, req, 'GetCodex', self.tab, self.page,
                                          self.filter if self.tab == 'catalog' else '')
                if reply is not None and req == self.req and self.live():
                    self.apply(reply)
            except Exception as error:
                self.note('Codex request failed: %s' % _bpr_error(error))
            finally:
                self.fetching -= 1

        def apply(self, reply):
            if _bpr_get(reply, 'ok') is not True:
                self.note('Codex unavailable: %s' % _bpr_text(_bpr_get(reply, 'reason', 'reply')))
                return
            if _bpr_text(_bpr_get(reply, 'tab', '')) != self.tab:
                return
            self.rows = _bpr_records(_bpr_get(reply, 'fields', ()), _bpr_get(reply, 'rows', ()))
            self.scans = _bpr_records(_bpr_get(reply, 'scanFields', ()), _bpr_get(reply, 'scans', ()))
            self.has_more = _bpr_get(reply, 'hasMore') is True
            summary = _bpr_get(reply, 'summary', {})
            starters = _bpr_int(_bpr_get(summary, 'starter', 0))
            self.set_text(self.summary, 'In progress %d     Ready %d     Claimed %d%s' % (
                _bpr_int(_bpr_get(summary, 'open', 0)), _bpr_int(_bpr_get(summary, 'ready', 0)),
                _bpr_int(_bpr_get(summary, 'claimed', 0)), ('     Starter: %d' % starters) if starters > 0 else ''))
            self.tree_on = _bpr_int(_bpr_get(summary, 'tree', 0)) == 1
            self.show_tree_tab()
            self.set_text(self.page_label, 'Page %d%s' % (self.page + 1, ' +' if self.has_more else ''))
            ids = [_bpr_int(row.get('typeId')) for row in self.rows]
            sig = (self.tab, self.page, self.filter, tuple(ids),
                   tuple((_bpr_int(s.get('shipId')), _bpr_int(s.get('first')), _bpr_int(s.get('count')))
                         for s in self.scans))
            self.show_rows(sig, ids)
            shown = len(self.rows)
            self.note('%d item%s on this page%s' % (shown, '' if shown == 1 else 's',
                                                     (' - filter "%s"' % self.filter) if self.tab == 'catalog'
                                                     and self.filter else ''))

        def apply_tree(self, reply):
            if _bpr_get(reply, 'ok') is not True:
                reason = _bpr_text(_bpr_get(reply, 'reason', 'reply'))
                self.note(TREE_REFUSED.get(reason, 'Tree unavailable: %s' % reason))
                return
            self.rows = _bpr_records(_bpr_get(reply, 'fields', ()), _bpr_get(reply, 'nodes', ()))
            self.scans = []
            self.has_more = False
            self.set_text(self.page_label, '')
            ids = [_bpr_int(row.get('typeId')) for row in self.rows]
            self.show_rows(('tree', self.tree_root, tuple(ids)), ids)
            if self.rows:
                self.note('%d nodes%s' % (len(self.rows), ' - tree cut, open a node with Show tree'
                                          if _bpr_get(reply, 'truncated') is True else ''))

        def show_rows(self, sig, ids):
            if sig != self.list_sig:
                self.list_sig = sig
                self.build_list()
            else:
                for index, row in enumerate(self.rows):
                    rec = self.recs.get(index)
                    if rec is not None:
                        self.paint_row(rec, row)
            if self.selected not in ids:
                self.selected = ids[0] if ids else None
            self.paint_selection()
            self.show_detail()

        def build_list(self):
            const = self.const
            self.flush(self.listbox)
            self.recs = {}
            self.hover = None
            if not self.rows:
                box = self.cont(self.listbox, const.TOTOP, {'padTop': 12}, height=CODEX_ROW_H)
                self.text(box, CODEX_EMPTY.get(self.tab, ''), const.TOLEFT, 'medium', {'padLeft': 10})
                if self.tab == 'analysis' and ANALYSIS_MENU:
                    tools = self.cont(self.listbox, const.TOTOP, {'padTop': 6, 'padLeft': 10}, height=CODEX_TOOLS_H)
                    self.button(tools, 'Open analysis', self.guard(self.owner.open_analysis_here), const.TOLEFT)
                return
            heads = {}
            for scan in self.scans:
                heads[_bpr_int(scan.get('first'))] = scan
            for index, row in enumerate(self.rows):
                if index in heads:
                    self.scan_head(heads[index])
                self.recs[index] = self.make_row(index, row)

        def scan_head(self, scan):
            const = self.const
            head = self.cont(self.listbox, const.TOTOP, {'padTop': 4, 'padBottom': 2}, height=CODEX_SCAN_H)
            spot = self.cont(head, const.TOLEFT, width=CODEX_SCAN_H)
            self.icon(spot, scan.get('hullTypeId'), CODEX_SCAN_H - 4, scan.get('hullName'))
            count = _bpr_int(scan.get('count'))
            self.text(head, 'Scanned %s, %s - %d item type%s' % (
                _bpr_text(scan.get('hullName')), _bpr_age(scan.get('ageS')), count, '' if count == 1 else 's'),
                const.TOLEFT, 'medium', {'padLeft': 6, 'top': 5})
            self.fill(head, CODEX_SCAN_BACK)

        def make_row(self, index, row):
            const = self.const
            holder = self.cont(self.listbox, const.TOTOP, {'padBottom': 2}, height=CODEX_ROW_H, state=const.UI_NORMAL)
            if self.tab == 'tree':
                self.cont(holder, const.TOLEFT, width=_bpr_int(row.get('depth')) * TREE_INDENT)
            spot = self.cont(holder, const.TOLEFT, width=CODEX_ROW_H)
            self.icon(spot, row.get('typeId'), CODEX_ICON, row.get('name'))
            pct = self.text(holder, '', const.TORIGHT, 'medium', {'padRight': 10, 'top': 13})
            mid = self.cont(holder, const.TOALL, {'padLeft': 4, 'padTop': 4})
            name = self.text(mid, _bpr_text(row.get('name')), const.TOTOP, 'medium')
            strip = self.cont(mid, const.TOTOP, {'padTop': 3}, height=6)
            bar = self.cont(strip, const.TOLEFT, width=CODEX_BAR_W)
            front = self.fill(bar, CODEX_STATE_COLOR['OPEN'], const.TOLEFT, width=0)
            self.fill(bar, CODEX_BAR_BACK)
            info = self.text(mid, '', const.TOTOP, 'label', {'padTop': 2})
            back = self.fill(holder, CODEX_ROW_OFF)
            rec = {'index': index, 'pct': pct, 'name': name, 'front': front, 'info': info, 'back': back, 'strip': strip}
            type_id = _bpr_int(row.get('typeId'))
            holder.OnClick = self.guard(self.select, type_id)
            try:
                holder.OnMouseEnter = self.guard(self.hovered, type_id, True)
                holder.OnMouseExit = self.guard(self.hovered, type_id, False)
            except Exception:
                pass
            self.paint_row(rec, row)
            return rec

        def paint_row(self, rec, row):
            state = _bpr_text(row.get('state'))
            pct = max(0, min(100, _bpr_int(row.get('pct'))))
            rec['type'] = _bpr_int(row.get('typeId'))
            bar = self.tab != 'tree' or _bpr_int(row.get('blueprintTypeId')) > 0
            if not bar:
                shown = ''
            elif self.tab != 'tree' and _bpr_starter(row):
                shown = '%d%%' % pct
            else:
                shown = _bpr_points(row, pct)
            self.set_text(rec['pct'], shown)
            self.set_text(rec['name'], _bpr_text(row.get('name')))
            try:
                rec['strip'].display = bar
            except Exception:
                pass
            if self.tab == 'tree':
                words = self.tree_words(row, state)
                color = CODEX_STATE_COLOR.get('LOCKED' if _bpr_int(row.get('blocks')) == 1 else state,
                                              CODEX_STATE_COLOR['UNKNOWN'])
            elif _bpr_starter(row):
                words = ['Blueprint original', CODEX_STARTER_STATE]
                color = CODEX_STARTER_COLOR
            else:
                words = ['BPC %d/%d' % (_bpr_int(row.get('bpcDrops')), _bpr_int(row.get('bpcMax'))),
                         CODEX_STATE_TEXT.get(state, state)]
                color = CODEX_STATE_COLOR.get(state, CODEX_STATE_COLOR['UNKNOWN'])
            self.set_text(rec['info'], '   '.join(words))
            front = rec['front']
            if front is not None:
                _bpr_tint(front, color)
                try:
                    front.width = int(CODEX_BAR_W * pct / 100)
                    front.display = pct > 0
                except Exception:
                    pass

        def tree_words(self, row, state):
            kind = _bpr_text(row.get('kind'))
            words = ['x%d' % _bpr_int(row.get('quantity'))] if _bpr_int(row.get('depth')) > 0 else []
            if kind == 'raw':
                words.append('Raw material')
            elif _bpr_int(row.get('blueprintTypeId')) <= 0:
                words.append('Not researchable')
            else:
                words += [CODEX_STATE_TEXT.get(state, state), _bpr_paths(row)]
            if _bpr_int(row.get('blocks')) == 1:
                words.append('needs %d%%' % _bpr_int(row.get('need')))
            if _bpr_int(row.get('locked')) == 1 and _bpr_int(row.get('depth')) == 0:
                parts = len([r for r in self.rows if _bpr_int(r.get('blocks')) == 1
                             and _bpr_int(r.get('parent')) == _bpr_int(row.get('i'))])
                words.append('Locked by %d parts' % parts)
            if kind in TREE_KIND_TEXT:
                words.append(TREE_KIND_TEXT[kind])
            return words

        def tree_detail(self, row):
            const = self.const
            box = self.detail
            type_id = _bpr_int(row.get('typeId'))
            state = _bpr_text(row.get('state'))
            top = self.cont(box, const.TOTOP, height=CODEX_BIG_ICON + 8)
            spot = self.cont(top, const.TOLEFT, width=CODEX_BIG_ICON + 8)
            self.icon(spot, type_id, CODEX_BIG_ICON, row.get('name'))
            names = self.cont(top, const.TOALL, {'padLeft': 8})
            self.text(names, _bpr_text(row.get('name')), const.TOTOP, 'head')
            self.text(names, 'type %d' % type_id, const.TOTOP, 'label', {'padTop': 2})
            self.text(names, '   '.join(self.tree_words(row, state)), const.TOTOP, 'label', {'padTop': 2})
            actions = self.cont(box, const.TOBOTTOM, {'padTop': 6}, height=CODEX_TOOLS_H)
            if type_id != self.tree_root:
                self.button(actions, 'Show tree', self.guard(self.show_tree, type_id), const.TOLEFT)
            if _bpr_int(row.get('blueprintTypeId')) <= 0:
                return
            if LAB_MENU and state not in ('READY', 'CLAIMED'):
                self.button(actions, 'Open lab', self.guard(self.owner.open_lab_for, type_id), const.TOLEFT,
                            {'padLeft': 6})
            points = _bpr_int(row.get('points'))
            pct = max(0, min(100, _bpr_int(row.get('pct'))))
            self.section(box, 'Research progress')
            self.bar(box, pct, CODEX_STATE_COLOR.get(state, CODEX_STATE_COLOR['UNKNOWN']), 12)
            self.text(box, '%d / %d points  (%d%%)' % (points, _bpr_int(row.get('threshold')), pct), const.TOTOP,
                      'label', {'padTop': 3})
            self.section(box, 'Points by source')
            for key, title, color in TREE_SOURCES:
                self.source_row(box, title, _bpr_int(row.get(key)), max(1, points), CODEX_SOURCE_COLOR[color])
            self.section(box, 'Ways to get points')
            self.text(box, _bpr_paths(row), const.TOTOP, 'label', {'padTop': 2})

        def hovered(self, type_id, on):
            self.hover = type_id if on else None
            self.paint_selection()

        def select(self, type_id):
            self.selected = type_id
            self.paint_selection()
            self.show_detail()

        def paint_selection(self):
            for rec in self.recs.values():
                if rec.get('type') == self.selected:
                    color = CODEX_ROW_ON
                elif rec.get('type') == self.hover:
                    color = CODEX_ROW_HOVER
                else:
                    color = CODEX_ROW_OFF
                _bpr_tint(rec['back'], color)

        def selected_row(self):
            for row in self.rows:
                if _bpr_int(row.get('typeId')) == self.selected:
                    return row
            return None

        def show_detail(self):
            row = self.selected_row()
            sig = (self.tab, tuple(sorted(row.items())) if row else None, self.notes.get(self.selected),
                   self.claiming, self.tree_on, self.tree_root)
            if sig == self.detail_sig:
                return
            self.detail_sig = sig
            self.flush(self.detail)
            if row is None:
                self.text(self.detail, 'Select an item on the left.', self.const.TOTOP, 'medium')
                return
            self.build_detail(row)

        def build_detail(self, row):
            if self.tab == 'tree':
                return self.tree_detail(row)
            const = self.const
            box = self.detail
            state = _bpr_text(row.get('state'))
            points = _bpr_int(row.get('points'))
            threshold = max(1, _bpr_int(row.get('threshold')))
            pct = max(0, min(100, _bpr_int(row.get('pct'))))
            top = self.cont(box, const.TOTOP, height=CODEX_BIG_ICON + 8)
            spot = self.cont(top, const.TOLEFT, width=CODEX_BIG_ICON + 8)
            self.icon(spot, row.get('typeId'), CODEX_BIG_ICON, row.get('name'))
            names = self.cont(top, const.TOALL, {'padLeft': 8})
            self.text(names, _bpr_text(row.get('name')), const.TOTOP, 'head')
            kind = 'Ship' if _bpr_int(row.get('categoryId')) == CODEX_SHIP_CATEGORY else 'Item'
            self.text(names, '%s  -  type %d' % (kind, _bpr_int(row.get('typeId'))), const.TOTOP, 'label',
                      {'padTop': 2})
            starter = _bpr_starter(row)
            self.text(names, CODEX_STARTER_STATE if starter else CODEX_STATE_TEXT.get(state, state), const.TOTOP,
                      'medium', {'padTop': 2})
            bp = self.cont(box, const.TOTOP, {'padTop': 6}, height=CODEX_ICON + 4)
            bp_spot = self.cont(bp, const.TOLEFT, width=CODEX_ICON + 4)
            self.icon(bp_spot, row.get('blueprintTypeId'), CODEX_ICON, 'B')
            self.text(bp, '%s Blueprint' % _bpr_text(row.get('name')), const.TOLEFT, 'label',
                      {'padLeft': 6, 'top': 10})
            if starter:
                self.starter_detail(box)
            else:
                self.research_detail(box, row, state, points, threshold, pct)
            actions = self.cont(box, const.TOTOP, {'padTop': 10}, height=CODEX_TOOLS_H)
            note = self.notes.get(self.selected)
            type_id = _bpr_int(row.get('typeId'))
            if (starter or state == 'READY') and not self.claiming:
                self.button(actions, 'Claim blueprint', self.guard(self.claim, type_id, starter), const.TOLEFT)
            elif self.claiming:
                self.text(actions, 'Claiming...', const.TOLEFT, 'medium', {'top': 6})
            if self.tab == 'analysis' and ANALYSIS_MENU:
                self.button(actions, 'Open analysis', self.guard(self.owner.open_analysis_here), const.TOLEFT,
                            {'padLeft': 6})
            if LAB_MENU and not starter and state not in ('READY', 'CLAIMED'):
                self.button(actions, 'Open lab', self.guard(self.owner.open_lab_for, type_id), const.TOLEFT,
                            {'padLeft': 6})
            if self.tree_on:
                more = self.cont(box, const.TOTOP, {'padTop': 4}, height=CODEX_TOOLS_H)
                self.button(more, 'Show tree', self.guard(self.show_tree, type_id), const.TOLEFT)
            if note:
                self.text(box, note, const.TOTOP, 'medium', {'padTop': 4})

        def starter_detail(self, box):
            const = self.const
            self.section(box, 'Starter blueprint')
            self.bar(box, 100, CODEX_STARTER_COLOR, 12)
            self.text(box, 'Unlocked from the start  (100%)', const.TOTOP, 'label', {'padTop': 3})
            band = self.cont(box, const.TOTOP, {'padTop': 8}, height=CODEX_STARTER_BAND_H)
            self.text(band, 'No research needed', const.TOTOP, 'label', {'padLeft': 6, 'padTop': 4})
            self.text(band, 'No copies or wreck drops', const.TOTOP, 'label', {'padLeft': 6, 'padTop': 2})
            self.fill(band, CODEX_STARTER_BACK)
            self.section(box, 'Blueprint original')
            self.text(box, CODEX_STARTER_BPO, const.TOTOP, 'label', {'padTop': 2})

        def research_detail(self, box, row, state, points, threshold, pct):
            const = self.const
            self.section(box, 'Research progress')
            self.bar(box, pct, CODEX_STATE_COLOR.get(state, CODEX_STATE_COLOR['UNKNOWN']), 12)
            self.text(box, '%d / %d points  (%d%%)' % (points, threshold, pct), const.TOTOP, 'label', {'padTop': 3})
            self.section(box, 'Points by source')
            for key, title in (('kills', 'Kills'), ('scans', 'Scans'), ('analysis', 'Analysis'), ('usage', 'Use'),
                               ('flow', 'Flow'), ('lab', 'Lab')):
                self.source_row(box, title, _bpr_int(row.get(key)), threshold, CODEX_SOURCE_COLOR[key])
            bpc = _bpr_int(row.get('bpcDrops'))
            bpc_max = _bpr_int(row.get('bpcMax'))
            self.section(box, 'Blueprint copies dropped  %d / %d' % (bpc, bpc_max))
            cells = self.cont(box, const.TOTOP, {'padTop': 3}, height=8)
            for index in range(bpc_max):
                self.fill(cells, CODEX_CELL_ON if index < bpc else CODEX_CELL_OFF, const.TOLEFT,
                          width=CODEX_CELL_W, padRight=3)
            self.section(box, 'Blueprint original')
            self.text(box, CODEX_BPO_TEXT.get(state, state), const.TOTOP, 'label', {'padTop': 2})
            if _bpr_int(row.get('locked')) == 1:
                self.text(box, 'Requires: %s' % _bpr_text(row.get('blockers')), const.TOTOP, 'label', {'padTop': 2})
            if _bpr_int(row.get('bpoDropped')) > 0:
                self.text(box, 'Blueprint original dropped from a wreck', const.TOTOP, 'label', {'padTop': 2})
            stock = _bpr_int(row.get('noPointsStock'))
            self.text(box, 'No-points stock: %d' % stock, const.TOTOP, 'label', {'padTop': 6})
            if stock > 0:
                self.text(box, 'Bought or built items: analysis gives no points for these.', const.TOTOP, 'label')

        def section(self, parent, title):
            self.text(parent, title, self.const.TOTOP, 'medium', {'padTop': 10})

        def source_row(self, parent, title, value, threshold, color):
            const = self.const
            line = self.cont(parent, const.TOTOP, {'padTop': 3}, height=16)
            self.text(line, title, const.TOLEFT, 'label', {'top': 1}, width=CODEX_SOURCE_LABEL_W)
            self.text(line, '%d' % value, const.TORIGHT, 'label', {'top': 1}, width=CODEX_SOURCE_VALUE_W)
            strip = self.cont(line, const.TOALL, {'padTop': 5, 'padBottom': 5, 'padRight': 6})
            width = CODEX_DETAIL_W - 16 - CODEX_SOURCE_LABEL_W - CODEX_SOURCE_VALUE_W - 6
            share = max(0, min(100, int(100.0 * value / max(1, threshold))))
            if share > 0:
                self.fill(strip, color, const.TOLEFT, width=max(1, int(width * share / 100)))
            self.fill(strip, CODEX_BAR_BACK)

        def claim(self, type_id, starter=False):
            if self.claiming:
                return
            self.claiming = True
            self.note('Claiming...')
            self.show_detail()
            _bpr_uthread.new(self.send_claim, self.generation, type_id, starter)

        def send_claim(self, generation, type_id, starter=False):
            try:
                if not self.live() or generation != self.generation:
                    return
                reply = self.owner.sm.RemoteSvc(SVC).Claim(type_id)
                if _bpr_get(reply, 'ok') is True and starter:
                    self.sent[type_id] = self.sent.get(type_id, 0) + 1
                    self.notes[type_id] = '%s Sent this session: %d' % (CODEX_STARTER_SENT, self.sent[type_id])
                    self.note(CODEX_STARTER_SENT)
                elif _bpr_get(reply, 'ok') is True:
                    self.notes[type_id] = CODEX_CLAIMED_NOTE
                    self.note(CODEX_CLAIMED_NOTE)
                else:
                    reason = _bpr_text(_bpr_get(reply, 'reason', 'reply'))
                    self.notes[type_id] = CODEX_CLAIM_TEXT.get(reason, 'Claim refused: %s' % reason)
                    if reason == 'LOCKED':
                        self.notes[type_id] += ' Requires: %s' % _bpr_text(_bpr_get(reply, 'blockers', ''))
                    self.note(self.notes[type_id])
            except Exception as error:
                self.notes[type_id] = 'Claim failed: %s' % _bpr_error(error)
                self.note(self.notes[type_id])
            finally:
                self.claiming = False
                try:
                    if self.live():
                        self.detail_sig = None
                        self.show_detail()
                        self.request()
                except Exception:
                    pass

    def _bpr_item_fields(source):
        if isinstance(source, tuple) and source:
            source = source[0]
        out = {}
        for field in _BPR_DROP_FIELDS + ('quantity',):
            try:
                out[field] = getattr(source, field, None)
            except Exception:
                out[field] = None
        return out

    def _bpr_type_name(owner, type_id):
        try:
            return _bpr_text(__import__('evetypes').GetName(type_id))
        except Exception:
            pass
        try:
            return _bpr_text(owner.lookup('cfg').invtypes.Get(type_id).name)
        except Exception:
            return 'type %d' % type_id

    def _bpr_plural(count):
        return '' if count == 1 else 's'

    def _bpr_menu_wrapper(base):
        def wrapped(svc, *args, **kw):
            result = base(svc, *args, **kw)
            try:
                owner = getattr(_bpr_builtins, _BPR_KEY, None)
                if owner is not None and owner.current():
                    result = owner.menu_add(args, result)
            except Exception as error:
                print('BPR_UI:ERROR:menu:' + _bpr_error(error))
            return result
        setattr(wrapped, _BPR_MENU_ORIGINAL, base)
        return wrapped

    class _AnalysisWindow(_BprWindow):
        TAG = 'analysis'
        EMPTY = ANALYSIS_EMPTY

        def __init__(self, owner, generation, payload):
            _BprWindow.__init__(self, owner, generation)
            self.max_items = _bpr_clamp(_bpr_get(payload, 'maxItems', 0), 1, 50, ANALYSIS_DEFAULT_MAX)
            self.gap_ms = _bpr_clamp(_bpr_get(payload, 'minIntervalMs', 0), 50, CODEX_RETRY_MAX_MS,
                                     ANALYSIS_DEFAULT_GAP_MS)
            self.picked = []
            self.lines = []
            self.quote_id = None
            self.total = 0
            self.armed = False
            self.running = False
            self.picking = False
            self.hangar = []
            self.checked = set()
            self.left = None
            self.right = None
            self.actions = None
            self.total_label = None

        def open(self):
            body = self.open_window(ANALYSIS_WINDOW_ID, ANALYSIS_CAPTION, ANALYSIS_MIN_SIZE, ANALYSIS_WIDTH,
                                    ANALYSIS_HEIGHT)
            self.layout(body)
            self.show_picked()
            self.show_lines()
            self.paint_actions()

        def layout(self, body):
            const = self.const
            head = self.cont(body, const.TOTOP, height=CODEX_HEAD_H)
            self.total_label = self.text(head, '', const.TORIGHT, 'head', {'padRight': 10, 'top': 6})
            _bpr_tint(self.total_label, ANALYSIS_GAIN_COLOR)
            self.text(head, 'Destructive analysis', const.TOLEFT, 'head', {'padLeft': 6, 'top': 6})
            footer = self.cont(body, const.TOBOTTOM, {'padTop': 4}, height=CODEX_STATUS_H)
            self.status = self.text(footer, self.EMPTY, const.TOLEFT, 'label', {'padLeft': 6, 'top': 4})
            self.actions = self.cont(body, const.TOBOTTOM, {'padTop': 6}, height=ANALYSIS_ACTIONS_H)
            main = self.cont(body, const.TOALL, {'padTop': 6})
            side = self.cont(main, const.TOLEFT, {'padRight': 8}, width=ANALYSIS_LEFT_W)
            self.drop_zone(side)
            tools = self.cont(side, const.TOTOP, {'padTop': 6}, height=CODEX_TOOLS_H)
            self.button(tools, 'Add from hangar', self.guard(self.start_pick), const.TOLEFT)
            self.button(tools, 'Clear', self.guard(self.clear), const.TORIGHT)
            self.left = self.scroll_box(self.cont(side, const.TOALL, {'padTop': 6}))
            panel = self.cont(main, const.TOALL)
            self.right = self.scroll_box(self.cont(panel, const.TOALL, {'padTop': 6, 'padBottom': 6}))
            self.fill(panel, CODEX_PANEL_BACK)

        def drop_zone(self, parent):
            const = self.const
            container = self.make('container', _BPR_CONT_CLASSES)
            window = self
            zone = None
            try:
                class BlueprintResearchAnalysisDrop(container):
                    def OnDropData(self, dragObj, nodes):
                        window.dropped(nodes)
                zone = BlueprintResearchAnalysisDrop(parent=parent, align=const.TOTOP, height=ANALYSIS_DROP_H,
                                                     state=const.UI_NORMAL)
            except Exception as error:
                print('BPR_UI:DROP:' + _bpr_error(error))
                try:
                    zone = self.cont(parent, const.TOTOP, height=ANALYSIS_DROP_H, state=const.UI_NORMAL)
                    zone.OnDropData = lambda dragObj, nodes: window.dropped(nodes)
                except Exception:
                    zone = None
            if zone is None:
                return
            self.text(zone, ANALYSIS_DROP_TEXT, const.CENTER, 'medium')
            self.fill(zone, ANALYSIS_DROP_BACK)

        def dropped(self, nodes):
            try:
                if not self.live():
                    return
                nodes = list(nodes or ())
                added = 0
                for node in nodes:
                    item = getattr(node, 'item', None)
                    if self.add(_bpr_item_fields(item if item is not None else node)):
                        added += 1
                if added:
                    self.changed()
                elif nodes and len(self.picked) < self.max_items:
                    self.note('Already added, or not an item from a hangar.')
            except Exception as error:
                print('BPR_UI:ERROR:analysis:' + _bpr_error(error))

        def add(self, fields):
            item_id = _bpr_int(fields.get('itemID'))
            type_id = _bpr_int(fields.get('typeID'))
            if item_id <= 0 or type_id <= 0:
                return False
            for row in self.picked:
                if row['itemId'] == item_id:
                    return False
            if len(self.picked) >= self.max_items:
                self.note('At most %d items in one analysis.' % self.max_items)
                return False
            quantity = abs(_bpr_int(fields.get('stacksize')) or _bpr_int(fields.get('quantity')) or 1)
            name = fields.get('name') or _bpr_type_name(self.owner, type_id)
            self.picked.append({'itemId': item_id, 'typeId': type_id, 'quantity': quantity, 'name': name})
            return True

        def remove(self, item_id):
            self.picked = [row for row in self.picked if row['itemId'] != item_id]
            self.changed()

        def clear(self):
            self.picked = []
            self.changed()

        def changed(self, quiet=False):
            self.armed = False
            self.quote_id = None
            self.show_picked()
            self.requote(quiet)

        def requote(self, quiet=False):
            self.req += 1
            if not self.picked:
                self.lines = []
                self.total = 0
                self.show_lines()
                self.paint_actions()
                if not quiet:
                    self.note(self.EMPTY)
                return
            if not quiet:
                self.note('Pricing...')
            self.paint_actions()
            _bpr_uthread.new(self.fetch_quote, self.generation, self.req, quiet)

        def fetch_quote(self, generation, req, quiet):
            self.fetching += 1
            try:
                _bpr_blue.pyos.synchro.SleepWallclock(self.gap_ms)
                reply = self.call_limited(generation, req, 'QuoteAnalysis', [row['itemId'] for row in self.picked])
                if reply is None or req != self.req or not self.live():
                    return
                if _bpr_get(reply, 'ok') is not True:
                    reason = _bpr_text(_bpr_get(reply, 'reason', 'reply'))
                    self.lines = []
                    self.total = 0
                    self.show_lines()
                    self.note(ANALYSIS_REFUSED_TEXT.get(reason, 'Quote refused: %s' % reason))
                    return
                self.quote_id = _bpr_get(reply, 'quoteId')
                self.lines = _bpr_records(_bpr_get(reply, 'fields', ()), _bpr_get(reply, 'lines', ()))
                self.total = _bpr_int(_bpr_get(reply, 'total', 0))
                self.show_lines()
                if not quiet:
                    count = len(self.lines)
                    self.note('%d of %d item%s can be analysed.' % (len(self.ready_lines()), count,
                                                                    _bpr_plural(count)))
            except Exception as error:
                self.note('Quote failed: %s' % _bpr_error(error))
            finally:
                self.fetching -= 1
                if self.live():
                    self.paint_actions()

        def ready_lines(self):
            return [line for line in self.lines if line.get('ok') is True]

        def paint_actions(self):
            if self.actions is None or not self.live():
                return
            const = self.const
            self.flush(self.actions)
            count = len(self.ready_lines())
            ready = bool(self.quote_id) and count > 0 and self.fetching <= 0
            if self.running:
                self.text(self.actions, 'Analysing...', const.TORIGHT, 'medium', {'padRight': 8, 'top': 8})
            elif self.armed and ready:
                self.button(self.actions, 'Cancel', self.guard(self.disarm), const.TORIGHT, {'padLeft': 4})
                self.button(self.actions, 'Confirm: destroy %d item%s' % (count, _bpr_plural(count)),
                            self.guard(self.execute), const.TORIGHT)
            else:
                made = self.button(self.actions, 'Analyze', self.guard(self.arm), const.TORIGHT)
                if not ready:
                    try:
                        made.Disable()
                    except Exception:
                        pass
            warn = self.text(self.actions, ANALYSIS_WARNING, const.TOLEFT, 'medium', {'padLeft': 6, 'top': 8})
            _bpr_tint(warn, ANALYSIS_WARN_COLOR)

        def arm(self):
            if not self.quote_id or not self.ready_lines() or self.fetching > 0:
                return
            self.armed = True
            self.paint_actions()
            self.note('Press Confirm to destroy the items that give points on the right.')

        def disarm(self):
            self.armed = False
            self.paint_actions()
            self.note('Analysis cancelled.')

        def execute(self):
            if self.running or not self.armed or not self.quote_id:
                return
            self.running = True
            self.armed = False
            self.paint_actions()
            self.note('Analysing...')
            _bpr_uthread.new(self.send_analyze, self.generation, self.quote_id)

        def send_analyze(self, generation, quote_id):
            requote = False
            try:
                if not self.live() or generation != self.generation:
                    return
                reply = self.owner.sm.RemoteSvc(SVC).Analyze(quote_id)
                if _bpr_get(reply, 'ok') is True:
                    done = _bpr_int(_bpr_get(reply, 'done', 0))
                    aborted = _bpr_int(_bpr_get(reply, 'aborted', 0))
                    pending = _bpr_int(_bpr_get(reply, 'pending', 0))
                    words = ['Analysed %d item%s for %d points.' % (done, _bpr_plural(done),
                                                                    _bpr_int(_bpr_get(reply, 'points', 0)))]
                    if aborted:
                        words.append('%d not destroyed.' % aborted)
                    if pending:
                        words.append('%d still settling, the points follow after a server restart.' % pending)
                    self.note(' '.join(words))
                    if not aborted and not pending:
                        kept = set(_bpr_int(line.get('itemId')) for line in self.lines if line.get('ok') is not True)
                        self.picked = [row for row in self.picked if row['itemId'] in kept]
                    requote = True
                else:
                    reason = _bpr_text(_bpr_get(reply, 'reason', 'reply'))
                    self.note(ANALYSIS_REFUSED_TEXT.get(reason, 'Analysis refused: %s' % reason))
                    requote = reason.startswith('QUOTE_')
            except Exception as error:
                self.note('Analysis failed: %s' % _bpr_error(error))
            finally:
                self.running = False
                self.quote_id = None
                try:
                    if self.live():
                        if requote:
                            self.changed(True)
                        else:
                            self.paint_actions()
                except Exception:
                    pass

        def show_picked(self):
            if self.left is None:
                return
            if self.picking:
                self.show_hangar()
                return
            const = self.const
            self.flush(self.left)
            if not self.picked:
                self.text(self.left, self.EMPTY, const.TOTOP, 'label', {'padTop': 8, 'padLeft': 6})
                return
            for row in self.picked:
                holder = self.cont(self.left, const.TOTOP, {'padBottom': 2}, height=ANALYSIS_ITEM_H)
                self.button(holder, 'X', self.guard(self.remove, row['itemId']), const.TORIGHT, {'padLeft': 4})
                spot = self.cont(holder, const.TOLEFT, width=ANALYSIS_ITEM_H)
                self.icon(spot, row['typeId'], CODEX_ICON - 4, row['name'])
                self.text(holder, '%s  x%d' % (_bpr_text(row['name']), row['quantity']), const.TOLEFT, 'label',
                          {'padLeft': 4, 'top': 11})
                self.fill(holder, CODEX_ROW_OFF)

        def start_pick(self):
            if self.picking:
                return
            self.picking = True
            self.checked = set()
            self.hangar = []
            self.flush(self.left)
            self.text(self.left, 'Loading hangar...', self.const.TOTOP, 'label', {'padTop': 8, 'padLeft': 6})
            _bpr_uthread.new(self.fetch_hangar, self.generation)

        def fetch_hangar(self, generation):
            self.fetching += 1
            try:
                reply = self.call_limited(generation, None, 'GetAnalysisItems', 0)
                if not self.live() or not self.picking:
                    return
                if reply is None or _bpr_get(reply, 'ok') is not True:
                    if reply is not None:
                        reason = _bpr_text(_bpr_get(reply, 'reason', 'reply'))
                        self.note(ANALYSIS_REFUSED_TEXT.get(reason, 'Hangar list refused: %s' % reason))
                    self.picking = False
                    self.show_picked()
                    return
                self.hangar = _bpr_records(_bpr_get(reply, 'fields', ()), _bpr_get(reply, 'items', ()))
                self.show_hangar()
                count = len(self.hangar)
                self.note('%d item%s in this hangar%s. Tick the items to analyse.' % (
                    count, _bpr_plural(count), ', more not shown' if _bpr_get(reply, 'hasMore') is True else ''))
            except Exception as error:
                self.note('Hangar list failed: %s' % _bpr_error(error))
            finally:
                self.fetching -= 1
                if self.live():
                    self.paint_actions()

        def show_hangar(self):
            const = self.const
            self.flush(self.left)
            tools = self.cont(self.left, const.TOTOP, {'padBottom': 4}, height=CODEX_TOOLS_H)
            self.button(tools, 'Add ticked', self.guard(self.finish_pick, True), const.TOLEFT)
            self.button(tools, 'Back', self.guard(self.finish_pick, False), const.TOLEFT, {'padLeft': 4})
            if not self.hangar:
                self.text(self.left, 'No items in this hangar.', const.TOTOP, 'label', {'padTop': 8, 'padLeft': 6})
                return
            taken = set(row['itemId'] for row in self.picked)
            for row in self.hangar:
                self.hangar_row(row, taken)

        def hangar_row(self, row, taken):
            const = self.const
            item_id = _bpr_int(row.get('itemId'))
            usable = row.get('analyzable') is True and item_id not in taken
            holder = self.cont(self.left, const.TOTOP, {'padBottom': 2}, height=ANALYSIS_ITEM_H, state=const.UI_NORMAL)
            mark = self.text(holder, '[x]' if item_id in self.checked else '[ ]', const.TOLEFT, 'medium',
                             {'padLeft': 4, 'top': 10}, width=26)
            spot = self.cont(holder, const.TOLEFT, width=ANALYSIS_ITEM_H)
            self.icon(spot, row.get('typeId'), CODEX_ICON - 4, row.get('name'))
            mid = self.cont(holder, const.TOALL, {'padLeft': 4, 'padTop': 3})
            name = self.text(mid, '%s  x%d' % (_bpr_text(row.get('name')), _bpr_int(row.get('quantity'))),
                             const.TOTOP, 'label')
            back = self.fill(holder, ANALYSIS_PICK_ON if item_id in self.checked else CODEX_ROW_OFF)
            if usable:
                holder.OnClick = self.guard(self.toggle, item_id, mark, back)
                return
            reason = 'Already added' if item_id in taken else \
                ANALYSIS_REASON_TEXT.get(_bpr_text(row.get('reason')), _bpr_text(row.get('reason')))
            self.text(mid, reason, const.TOTOP, 'label')
            _bpr_tint(name, ANALYSIS_DIM_COLOR)
            _bpr_tint(mark, ANALYSIS_DIM_COLOR)

        def toggle(self, item_id, mark, back):
            if item_id in self.checked:
                self.checked.discard(item_id)
            elif len(self.checked) + len(self.picked) >= self.max_items:
                self.note('At most %d items in one analysis.' % self.max_items)
                return
            else:
                self.checked.add(item_id)
            on = item_id in self.checked
            self.set_text(mark, '[x]' if on else '[ ]')
            _bpr_tint(back, ANALYSIS_PICK_ON if on else CODEX_ROW_OFF)

        def finish_pick(self, add):
            self.picking = False
            added = 0
            if add:
                for row in self.hangar:
                    if _bpr_int(row.get('itemId')) in self.checked and self.add({
                            'itemID': row.get('itemId'), 'typeID': row.get('typeId'),
                            'quantity': row.get('quantity'), 'name': _bpr_text(row.get('name'))}):
                        added += 1
            self.checked = set()
            self.hangar = []
            if added:
                self.changed()
            else:
                self.show_picked()

        def show_lines(self):
            if self.right is None:
                return
            const = self.const
            self.flush(self.right)
            self.set_text(self.total_label, ('Total +%d points' % self.total) if self.lines else '')
            if not self.lines:
                self.text(self.right, 'What each item is worth shows here.', const.TOTOP, 'medium',
                          {'padTop': 12, 'padLeft': 10})
                return
            for line in self.lines:
                self.line_row(line)

        def line_row(self, line):
            const = self.const
            ok = line.get('ok') is True
            holder = self.cont(self.right, const.TOTOP, {'padBottom': 3, 'padLeft': 4, 'padRight': 4},
                               height=ANALYSIS_LINE_H)
            spot = self.cont(holder, const.TOLEFT, width=ANALYSIS_LINE_H)
            self.icon(spot, line.get('typeId'), CODEX_ICON, line.get('name'))
            if ok:
                gain = self.text(holder, '+%d pts' % _bpr_int(line.get('gain')), const.TORIGHT, 'medium',
                                 {'padRight': 10, 'top': 19})
                _bpr_tint(gain, ANALYSIS_GAIN_COLOR)
            mid = self.cont(holder, const.TOALL, {'padLeft': 4, 'padTop': 4})
            self.text(mid, '%s  x%d' % (_bpr_text(line.get('name')), _bpr_int(line.get('quantity'))), const.TOTOP,
                      'medium')
            if ok:
                threshold = max(1, _bpr_int(line.get('threshold')))
                before = _bpr_int(line.get('pointsBefore'))
                after = _bpr_int(line.get('pointsAfter'))
                low = max(0, min(100, int(100.0 * before / threshold)))
                high = max(low, min(100, int(100.0 * after / threshold)))
                self.bar(mid, low, CODEX_STATE_COLOR['OPEN'], 6, ANALYSIS_BAR_W,
                         (high - low, CODEX_SOURCE_COLOR['analysis']))
                words = ['%d -> %d / %d pts' % (before, after, threshold),
                         'BPC %d/%d' % (_bpr_int(line.get('bpcDrops')), _bpr_int(line.get('bpcMax')))]
                used = _bpr_int(line.get('noPointsUsed'))
                if used:
                    words.append('%d without points (bought or built)' % used)
                self.text(mid, '   '.join(words), const.TOTOP, 'label', {'padTop': 2})
            else:
                reason = _bpr_text(line.get('reason'))
                bad = self.text(mid, ANALYSIS_REASON_TEXT.get(reason, reason), const.TOTOP, 'label', {'padTop': 4})
                _bpr_tint(bad, ANALYSIS_BAD_COLOR)
            self.fill(holder, CODEX_ROW_OFF)

    class _LabWindow(_AnalysisWindow):
        TAG = 'lab'
        EMPTY = LAB_EMPTY

        def __init__(self, owner, generation, payload):
            _AnalysisWindow.__init__(self, owner, generation, payload)
            self.target = max(0, _bpr_int(_bpr_get(payload, 'target', 0)))
            self.target_info = None
            self.inputs = []
            self.inputs_box = None
            self.head_label = None
            self.stand_label = None

        def open(self):
            body = self.open_window(LAB_WINDOW_ID, LAB_CAPTION, ANALYSIS_MIN_SIZE, ANALYSIS_WIDTH, ANALYSIS_HEIGHT)
            self.layout(body)
            self.show_picked()
            self.show_lines()
            self.paint_actions()
            self.retarget(self.target)

        def layout(self, body):
            const = self.const
            head = self.cont(body, const.TOTOP, height=CODEX_HEAD_H)
            self.total_label = self.text(head, '', const.TORIGHT, 'head', {'padRight': 10, 'top': 6})
            _bpr_tint(self.total_label, ANALYSIS_GAIN_COLOR)
            self.head_label = self.text(head, 'Lab', const.TOLEFT, 'head', {'padLeft': 6, 'top': 6})
            self.stand_label = self.text(body, '', const.TOTOP, 'label', {'padLeft': 6})
            footer = self.cont(body, const.TOBOTTOM, {'padTop': 4}, height=CODEX_STATUS_H)
            self.status = self.text(footer, self.EMPTY, const.TOLEFT, 'label', {'padLeft': 6, 'top': 4})
            self.actions = self.cont(body, const.TOBOTTOM, {'padTop': 6}, height=ANALYSIS_ACTIONS_H)
            main = self.cont(body, const.TOALL, {'padTop': 6})
            side = self.cont(main, const.TOLEFT, {'padRight': 8}, width=ANALYSIS_LEFT_W)
            self.drop_zone(side)
            tools = self.cont(side, const.TOTOP, {'padTop': 6}, height=CODEX_TOOLS_H)
            self.button(tools, 'Add from hangar', self.guard(self.start_pick), const.TOLEFT)
            self.button(tools, 'Clear', self.guard(self.clear), const.TORIGHT)
            self.left = self.scroll_box(self.cont(side, const.TOALL, {'padTop': 6}))
            panel = self.cont(main, const.TOALL)
            self.text(panel, 'Accepted items (points per 100 units)', const.TOTOP, 'medium', {'padLeft': 6, 'padTop': 4})
            self.inputs_box = self.scroll_box(self.cont(panel, const.TOTOP, {'padTop': 2}, height=LAB_INPUTS_H))
            self.right = self.scroll_box(self.cont(panel, const.TOALL, {'padTop': 6, 'padBottom': 6}))
            self.fill(panel, CODEX_PANEL_BACK)

        def retarget(self, target):
            self.target = target
            self.picked = []
            self.changed(True)
            if target <= 0:
                self.note(LAB_NO_TARGET)
                return
            _bpr_uthread.new(self.fetch_inputs, self.generation)

        def fetch_inputs(self, generation):
            self.fetching += 1
            try:
                reply = self.call_limited(generation, None, 'LabInputs', self.target, 0)
                if reply is None or not self.live():
                    return
                if _bpr_get(reply, 'ok') is not True:
                    reason = _bpr_text(_bpr_get(reply, 'reason', 'reply'))
                    self.note(ANALYSIS_REFUSED_TEXT.get(reason, 'Lab refused: %s' % reason))
                    return
                self.target_info = _bpr_get(reply, 'target', {})
                self.inputs = _bpr_records(_bpr_get(reply, 'fields', ()), _bpr_get(reply, 'inputs', ()))
                self.show_target(_bpr_get(reply, 'hasMore') is True)
            except Exception as error:
                self.note('Lab inputs failed: %s' % _bpr_error(error))
            finally:
                self.fetching -= 1
                if self.live():
                    self.paint_actions()

        def show_target(self, more):
            const = self.const
            info = self.target_info
            self.set_text(self.head_label, 'Lab: %s' % _bpr_text(_bpr_get(info, 'name', '')))
            self.set_text(self.stand_label, '%d / %d points   today %d / %d for this item, %d / %d in total' % (
                _bpr_int(_bpr_get(info, 'points')), _bpr_int(_bpr_get(info, 'threshold')),
                _bpr_int(_bpr_get(info, 'today')), _bpr_int(_bpr_get(info, 'dailyMax')),
                _bpr_int(_bpr_get(info, 'todayCharacter')), _bpr_int(_bpr_get(info, 'dailyCharacterMax'))))
            self.flush(self.inputs_box)
            if not self.inputs:
                self.text(self.inputs_box, 'Nothing is accepted for this item.', const.TOTOP, 'label', {'padLeft': 6})
            for row in self.inputs:
                line = self.cont(self.inputs_box, const.TOTOP, height=LAB_INPUT_H)
                self.text(line, '%.2f' % (_bpr_int(row.get('pointsPer100')) / 100.0), const.TORIGHT, 'label',
                          {'padRight': 8})
                rule = _bpr_text(row.get('rule'))
                self.text(line, '%s  (%s)' % (_bpr_text(row.get('name')), LAB_RULE_TEXT.get(rule, rule)), const.TOLEFT,
                          'label', {'padLeft': 6})
            if more:
                self.text(self.inputs_box, 'More items are accepted.', const.TOTOP, 'label', {'padLeft': 6})
            self.note('Drag accepted items here. Only the units needed are used.')

        def hangar_row(self, row, taken):
            seen = dict(row)
            if _bpr_text(row.get('reason')) != 'NOT_ANALYZABLE':
                seen['analyzable'] = True
            _AnalysisWindow.hangar_row(self, seen, taken)

        def add(self, fields):
            if self.target <= 0:
                self.note(LAB_NO_TARGET)
                return False
            return _AnalysisWindow.add(self, fields)

        def fetch_quote(self, generation, req, quiet):
            self.fetching += 1
            try:
                _bpr_blue.pyos.synchro.SleepWallclock(self.gap_ms)
                reply = self.call_limited(generation, req, 'LabQuote', self.target,
                                          [row['itemId'] for row in self.picked])
                if reply is None or req != self.req or not self.live():
                    return
                if _bpr_get(reply, 'ok') is not True:
                    reason = _bpr_text(_bpr_get(reply, 'reason', 'reply'))
                    self.lines = []
                    self.total = 0
                    self.show_lines()
                    self.note(ANALYSIS_REFUSED_TEXT.get(reason, 'Quote refused: %s' % reason))
                    return
                self.quote_id = _bpr_get(reply, 'quoteId')
                self.lines = _bpr_records(_bpr_get(reply, 'fields', ()), _bpr_get(reply, 'lines', ()))
                self.total = _bpr_int(_bpr_get(reply, 'total', 0))
                self.show_lines()
                if not quiet:
                    count = len(self.lines)
                    self.note('%d of %d item%s give points.' % (len(self.ready_lines()), count, _bpr_plural(count)))
            except Exception as error:
                self.note('Quote failed: %s' % _bpr_error(error))
            finally:
                self.fetching -= 1
                if self.live():
                    self.paint_actions()

        def paint_actions(self):
            if self.actions is None or not self.live():
                return
            const = self.const
            self.flush(self.actions)
            count = len(self.ready_lines())
            ready = bool(self.quote_id) and count > 0 and self.fetching <= 0
            if self.running:
                self.text(self.actions, 'Running...', const.TORIGHT, 'medium', {'padRight': 8, 'top': 8})
            elif self.armed and ready:
                self.button(self.actions, 'Cancel', self.guard(self.disarm), const.TORIGHT, {'padLeft': 4})
                self.button(self.actions, 'Confirm: use %d item%s' % (count, _bpr_plural(count)),
                            self.guard(self.execute), const.TORIGHT)
            else:
                made = self.button(self.actions, 'Run lab', self.guard(self.arm), const.TORIGHT)
                if not ready:
                    try:
                        made.Disable()
                    except Exception:
                        pass
            warn = self.text(self.actions, LAB_WARNING, const.TOLEFT, 'medium', {'padLeft': 6, 'top': 8})
            _bpr_tint(warn, ANALYSIS_WARN_COLOR)

        def execute(self):
            if self.running or not self.armed or not self.quote_id:
                return
            self.running = True
            self.armed = False
            self.paint_actions()
            self.note('Running...')
            _bpr_uthread.new(self.send_lab, self.generation, self.quote_id)

        def send_lab(self, generation, quote_id):
            requote = False
            try:
                if not self.live() or generation != self.generation:
                    return
                reply = self.owner.sm.RemoteSvc(SVC).LabRun(quote_id)
                if _bpr_get(reply, 'ok') is True:
                    done = _bpr_int(_bpr_get(reply, 'done', 0))
                    words = ['Used %d item%s for %d points.' % (done, _bpr_plural(done),
                                                                _bpr_int(_bpr_get(reply, 'points', 0)))]
                    if _bpr_int(_bpr_get(reply, 'aborted', 0)):
                        words.append('%d not used.' % _bpr_int(_bpr_get(reply, 'aborted', 0)))
                    if _bpr_int(_bpr_get(reply, 'pending', 0)):
                        words.append('%d still settling, the points follow after a server restart.' %
                                     _bpr_int(_bpr_get(reply, 'pending', 0)))
                    self.note(' '.join(words))
                    requote = True
                else:
                    reason = _bpr_text(_bpr_get(reply, 'reason', 'reply'))
                    self.note(ANALYSIS_REFUSED_TEXT.get(reason, 'Lab refused: %s' % reason))
                    requote = reason.startswith('QUOTE_')
            except Exception as error:
                self.note('Lab failed: %s' % _bpr_error(error))
            finally:
                self.running = False
                self.quote_id = None
                try:
                    if self.live():
                        if requote:
                            self.changed(True)
                            _bpr_uthread.new(self.fetch_inputs, self.generation)
                        else:
                            self.paint_actions()
                except Exception:
                    pass

        def line_row(self, line):
            const = self.const
            ok = line.get('ok') is True
            holder = self.cont(self.right, const.TOTOP, {'padBottom': 3, 'padLeft': 4, 'padRight': 4},
                               height=ANALYSIS_ITEM_H)
            spot = self.cont(holder, const.TOLEFT, width=ANALYSIS_ITEM_H)
            self.icon(spot, line.get('typeId'), CODEX_ICON - 4, line.get('name'))
            if ok:
                gain = self.text(holder, '+%d pts' % _bpr_int(line.get('gain')), const.TORIGHT, 'medium',
                                 {'padRight': 10, 'top': 10})
                _bpr_tint(gain, ANALYSIS_GAIN_COLOR)
            mid = self.cont(holder, const.TOALL, {'padLeft': 4, 'padTop': 3})
            self.text(mid, '%s  x%d' % (_bpr_text(line.get('name')), _bpr_int(line.get('quantity'))), const.TOTOP,
                      'medium')
            if ok:
                self.text(mid, 'uses %d' % _bpr_int(line.get('units')), const.TOTOP, 'label')
            else:
                reason = _bpr_text(line.get('reason'))
                text = LAB_REASON_TEXT.get(reason) or ANALYSIS_REASON_TEXT.get(reason, reason)
                _bpr_tint(self.text(mid, text, const.TOTOP, 'label'), ANALYSIS_BAD_COLOR)
            self.fill(holder, CODEX_ROW_OFF)

    class _BlueprintResearchClient(object):
        __notifyevents__ = [NOTIFY_OPEN, 'OnSessionChanged', 'OnDisconnect']

        def __init__(self, context):
            self.context = context
            self.active = True
            self.sm = None
            self.session = None
            self.character = None
            self.registered = []
            self.generation = 0
            self.probe = None
            self.codex = None
            self.analysis = None
            self.lab = None
            self.menu_patch = None
            self.build = self.client_build()

        def lookup(self, name):
            return self.context.get(name, getattr(_bpr_builtins, name, None))

        def current(self):
            return self.active and getattr(_bpr_builtins, _BPR_KEY, None) is self

        def client_build(self):
            try:
                return int(getattr(self.lookup('boot'), 'build', 0))
            except Exception:
                return 0

        def close_probe(self):
            probe, self.probe = self.probe, None
            if probe is not None:
                probe.close()

        def close_codex(self):
            codex, self.codex = self.codex, None
            if codex is not None:
                codex.close()

        def close_analysis(self):
            analysis, self.analysis = self.analysis, None
            if analysis is not None:
                analysis.close()

        def close_lab(self):
            lab, self.lab = self.lab, None
            if lab is not None:
                lab.close()

        def open_lab_for(self, target):
            _bpr_uthread.new(self.open_lab, self.generation, {'view': LAB_VIEW, 'target': target})

        def open_lab(self, generation, payload):
            try:
                if not self.current() or generation != self.generation or not LAB_MENU:
                    return
                target = max(0, _bpr_int(_bpr_get(payload, 'target', 0)))
                if self.lab is not None and self.lab.live():
                    if target and target != self.lab.target:
                        self.lab.retarget(target)
                    return
                self.close_lab()
                self.lab = _LabWindow(self, generation, payload)
                self.lab.open()
            except Exception as error:
                print('BPR_UI:ERROR:lab:' + _bpr_error(error))
                self.close_lab()

        def open_analysis_here(self):
            _bpr_uthread.new(self.open_analysis, self.generation, None, ())

        def open_analysis(self, generation, payload, items):
            try:
                if not self.current() or generation != self.generation:
                    return
                window = self.analysis
                if window is None or not window.live():
                    self.close_analysis()
                    window = _AnalysisWindow(self, generation, payload)
                    self.analysis = window
                    window.open()
                added = 0
                for fields in items or ():
                    if window.add(fields):
                        added += 1
                if added:
                    window.changed()
            except Exception as error:
                print('BPR_UI:ERROR:analysis:' + _bpr_error(error))
                self.close_analysis()

        def patch_menu(self):
            if not ANALYSIS_MENU:
                return
            cls = _bpr_load(_BPR_MENU_SVC[0], _BPR_MENU_SVC[1])
            if cls is None:
                print('BPR_UI:MENU:missing')
                return
            for key, name in _BPR_MENU_METHODS:
                found = getattr(cls, name, None)
                if found is None:
                    continue
                base = getattr(found, _BPR_MENU_ORIGINAL, None) or getattr(found, 'im_func', found)
                own = name in cls.__dict__
                wrapped = _bpr_menu_wrapper(base)
                setattr(cls, name, wrapped)
                self.menu_patch = (cls, name, base, own, wrapped)
                print('BPR_UI:MENU:' + key)
                return
            print('BPR_UI:MENU:missing')

        def unpatch_menu(self):
            patch, self.menu_patch = self.menu_patch, None
            if patch is None:
                return
            cls, name, base, own, wrapped = patch
            try:
                if cls.__dict__.get(name) is wrapped:
                    if own:
                        setattr(cls, name, base)
                    else:
                        delattr(cls, name)
            except Exception as error:
                print('BPR_UI:MENU:restore:' + _bpr_error(error))

        def menu_add(self, args, result):
            if not args:
                return result
            first = args[0]
            items = list(first) if isinstance(first, list) else [first]
            station = _bpr_int(getattr(self.session, 'stationid', None))
            character = _bpr_int(getattr(self.session, 'charid', None))
            if station <= 0 or character <= 0:
                return result
            picked = []
            for item in items[:ANALYSIS_DEFAULT_MAX]:
                fields = _bpr_item_fields(item)
                if _bpr_int(fields.get('itemID')) > 0 and _bpr_int(fields.get('ownerID')) == character \
                        and _bpr_int(fields.get('locationID')) == station \
                        and _bpr_int(fields.get('flagID')) == ANALYSIS_HANGAR_FLAG:
                    picked.append(fields)
            if not picked:
                return result
            generation = self.generation

            def chosen(*a, **k):
                try:
                    if self.current() and generation == self.generation:
                        _bpr_uthread.new(self.open_analysis, generation, None, picked)
                except Exception as error:
                    print('BPR_UI:ERROR:menu:' + _bpr_error(error))
            entry = [ANALYSIS_MENU_LABEL, chosen, ()]
            target = getattr(result, 'entrylist', None)
            if isinstance(target, list):
                target.append(entry)
            elif isinstance(result, list):
                result.append(entry)
            return result

        def neocom_install(self, generation):
            try:
                for step in range(_BPR_NEO_TRIES):
                    if not self.current() or generation != self.generation:
                        return
                    if self.sm.IsServiceRunning('neocom'):
                        break
                    _bpr_blue.pyos.synchro.SleepWallclock(_BPR_NEO_RETRY_MS)
                else:
                    print('BPR_UI:NEOCOM:wait')
                    return
                self.neocom_remove()
                made = self.neocom_extension()
                if made is None:
                    return
                neo = self.sm.GetService('neocom')
                state = _bpr_neo_state()
                state['cls'] = made[1]
                neo.RegisterFixedButtonExtension(made[0])
                state['ext'] = made[0]
                state['neo'] = neo
                _bpr_neo_rebuild(neo)
                print('BPR_UI:NEOCOM:ok')
            except NoClass:
                print('BPR_UI:NEOCOM:missing')
            except Exception as error:
                print('BPR_UI:NEOCOM:' + _bpr_error(error))

        def neocom_extension(self):
            ext, node, button, kind, table = [_bpr_neo(key) for key in ('ext', 'btn', 'cls', 'const', 'map')]
            wnd = _bpr_codex_class(_bpr_pick(_BPR_WINDOW_CLASSES)[1])
            if None in (ext, node, button, kind, table, wnd):
                raise NoClass()
            taken = table.get(_BPR_NEO_ID)
            if taken is not None and getattr(taken, '_bpr_neocom', False) is not True:
                print('BPR_UI:NEOCOM:ID_TAKEN')
                return None
            signals = getattr(__import__(ext.__module__, fromlist=['signals']), 'signals', None)
            if signals is None:
                signals = __import__('signals')
            try:
                signal = signals.Signal(signalName='on_visible_changed')
            except TypeError:
                signal = signals.Signal()
            owner = self

            class BlueprintResearchButton(button):
                _bpr_neocom = True

                def OnClickCommand(self, *args):
                    owner.neocom_click(self, button, args)

            class BlueprintResearchNode(node):
                def RemoveChildWindow(self, *args):
                    try:
                        for child in list(self.children):
                            child.Remove()
                        self.SetClosed()
                    except Exception as error:
                        print('BPR_UI:NEOCOM:close:' + _bpr_error(error))

            class BlueprintResearchExtension(ext):
                sort_priority = _BPR_NEO_SORT

                @property
                def is_visible(self):
                    return True

                @property
                def on_visible_changed(self):
                    return signal

                def create_button_data(self, parent):
                    return BlueprintResearchNode(btnType=kind, wndCls=wnd, btnID=_BPR_NEO_ID, label=CODEX_CAPTION,
                                                 iconPath=_BPR_NEO_ICON, isRemovable=False, isDraggable=False,
                                                 parent=parent)
            table[_BPR_NEO_ID] = BlueprintResearchButton
            return BlueprintResearchExtension(), BlueprintResearchButton

        def neocom_remove(self):
            state = _bpr_neo_state()
            made = state.pop('ext', None)
            cls = state.pop('cls', None)
            if cls is not None:
                try:
                    table = _bpr_neo('map')
                    if table is not None and table.get(_BPR_NEO_ID) is cls:
                        del table[_BPR_NEO_ID]
                except Exception as error:
                    print('BPR_UI:NEOCOM:table:' + _bpr_error(error))
            if made is None:
                return
            try:
                neo = self.sm.GetService('neocom')
                if made in getattr(neo, '_fixedButtonExtensions', (made,)):
                    neo.UnregisterFixedButtonExtension(made)
                    _bpr_neo_rebuild(neo)
            except Exception as error:
                print('BPR_UI:NEOCOM:remove:' + _bpr_error(error))

        def neocom_click(self, control=None, button=None, args=()):
            try:
                if not self.current():
                    return
                if self.codex is not None and self.codex.live():
                    if button is not None:
                        try:
                            button.OnClickCommand(control, *args)
                            return
                        except Exception as error:
                            print('BPR_UI:NEOCOM:vendor-click:' + _bpr_error(error))
                    self.close_codex()
                    return
                _bpr_uthread.new(self.open_codex, self.generation, None)
            except Exception as error:
                print('BPR_UI:ERROR:neocom:' + _bpr_error(error))

        def neocom_start(self):
            if NEOCOM_BUTTON:
                _bpr_uthread.new(self.neocom_install, self.generation)
                _bpr_uthread.new(self.neocom_watch, self.generation)

        def neocom_watch(self, generation):
            while self.current() and generation == self.generation:
                _bpr_blue.pyos.synchro.SleepWallclock(_BPR_NEO_WATCH_MS)
                if self.current() and generation == self.generation:
                    self.neocom_check(generation)

        def neocom_check(self, generation):
            try:
                state = _bpr_neo_state()
                made = state.get('ext')
                if made is None or not self.sm.IsServiceRunning('neocom'):
                    return
                neo = self.sm.GetService('neocom')
                exts = getattr(neo, '_fixedButtonExtensions', None)
                if exts is None:
                    return
                if neo is not state.get('neo'):
                    why = 'service'
                elif made not in exts:
                    why = 'extension'
                elif (_bpr_neo('map') or {}).get(_BPR_NEO_ID) is None:
                    why = 'table'
                else:
                    return
                print('BPR_UI:NEOCOM:reinstall:' + why)
                self.neocom_install(generation)
            except Exception as error:
                print('BPR_UI:NEOCOM:watch:' + _bpr_error(error))

        def dispose(self):
            self.active = False
            self.generation += 1
            self.neocom_remove()
            self.unpatch_menu()
            self.close_probe()
            self.close_codex()
            self.close_analysis()
            self.close_lab()
            for event in self.registered:
                try:
                    self.sm.UnregisterForNotifyEvent(self, event)
                except Exception:
                    pass
            self.registered = []

        def run(self):
            try:
                for step in range(_BPR_WAIT_STEPS):
                    if not self.current():
                        return
                    self.sm = self.lookup('sm')
                    self.session = self.lookup('session')
                    if self.sm is not None and self.session is not None:
                        break
                    _bpr_blue.pyos.synchro.SleepWallclock(_BPR_WAIT_MS)
                else:
                    print('BPR_UI:UNAVAILABLE:WAIT')
                    self.dispose()
                    return
                if self.build not in BUILDS:
                    print('BPR_UI:UNSUPPORTED_BUILD:build=%s' % self.build)
                    self.dispose()
                    return
                for event in self.__notifyevents__:
                    self.sm.RegisterForNotifyEvent(self, event)
                    self.registered.append(event)
                self.character = getattr(self.session, 'charid', None)
            except Exception as error:
                print('BPR_UI:UNAVAILABLE:run:' + _bpr_error(error))
                self.dispose()
                return
            try:
                self.patch_menu()
            except Exception as error:
                print('BPR_UI:MENU:' + _bpr_error(error))
            try:
                self.neocom_start()
            except Exception as error:
                print('BPR_UI:NEOCOM:' + _bpr_error(error))

        def OnBlueprintResearchOpen(self, payload=None, *args):
            try:
                if not self.current():
                    return
                view = payload.get('view') if hasattr(payload, 'get') else None
                if view == 'probe':
                    _bpr_uthread.new(self.open_probe, self.generation)
                elif view == CODEX_VIEW:
                    _bpr_uthread.new(self.open_codex, self.generation, payload)
                elif view == ANALYSIS_VIEW:
                    _bpr_uthread.new(self.open_analysis, self.generation, payload, ())
                elif view == LAB_VIEW:
                    _bpr_uthread.new(self.open_lab, self.generation, payload)
            except Exception as error:
                print('BPR_UI:ERROR:open:' + _bpr_error(error))

        def open_codex(self, generation, payload):
            try:
                if not self.current() or generation != self.generation:
                    return
                if self.codex is not None and self.codex.live():
                    self.codex.request()
                    return
                self.close_codex()
                self.codex = _CodexWindow(self, generation, payload)
                self.codex.open()
            except Exception as error:
                print('BPR_UI:ERROR:codex:' + _bpr_error(error))
                self.close_codex()

        def open_probe(self, generation):
            try:
                if not self.current() or generation != self.generation:
                    return
                self.close_probe()
                self.probe = _ProbeWindow(self, generation)
                self.probe.open()
            except Exception as error:
                print('BPR_UI:ERROR:probe:' + _bpr_error(error))

        def OnSessionChanged(self, *args):
            try:
                if not self.current():
                    return
                character = getattr(self.session, 'charid', None)
                if character == self.character:
                    return
                self.close_probe()
                self.close_codex()
                self.close_analysis()
                self.close_lab()
                self.neocom_remove()
                self.generation += 1
                self.character = character
                self.neocom_start()
            except Exception as error:
                print('BPR_UI:ERROR:session:' + _bpr_error(error))

        def OnDisconnect(self, *args):
            self.dispose()

    _bpr_previous = getattr(_bpr_builtins, _BPR_KEY, None)
    if _bpr_previous is not None:
        try:
            _bpr_previous.dispose()
        except Exception:
            pass
    _bpr_owner = _BlueprintResearchClient(_bpr_context)
    setattr(_bpr_builtins, _BPR_KEY, _bpr_owner)
    _bpr_uthread.new(_bpr_owner.run)
    print('BPR_UI:DELIVERED:build=%s' % _bpr_owner.build)
except Exception:
    print('BPR_UI:UNAVAILABLE:DELIVERY')
