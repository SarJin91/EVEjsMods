try:
    import __builtin__ as _sw_builtins
    import uthread as _sw_uthread
    import blue as _sw_blue
    import time as _sw_time

    PROTO = 1
    WIRE = 2
    BUILDS = (3396210, 3724492)
    SVC = 'shipWingSvc'
    NOTIFY_STATE = 'OnShipWingState'
    NOTIFY_OPEN = 'OnShipWingOpen'
    MAX_VERB_CHARS = 16
    MAX_REPORT_ITEMS = 64
    MAX_REPORT_ITEM_CHARS = 96

    _SW_KEY = '_evejs_shipwing_client'
    _SW_WAIT_STEPS = 240
    _SW_WAIT_MS = 500

    WINDOW_ID = 'shipWingWindow2'
    CAPTION = 'Ship Wing'
    CARGO_WINDOW_ID = 'shipWingCargoWindow1'
    CARGO_CAPTION = 'Ship Wing Cargo'
    DPS_WINDOW_ID = 'shipWingDpsWindow1'
    DPS_CAPTION = 'Ship Wing DPS'
    _SW_DPS_RETRIES = 5
    _SW_CARGO_REFETCH_MS = 1000
    _SW_CARGO_STALE_MS = 30000
    _SW_CARGO_SECTION_ROWS = 30
    _SW_WINDOW_CLASSES = (
        ('eve', 'eve.client.script.ui.control.eveWindow', 'Window'),
        ('carbon', 'carbonui.control.window', 'Window'),
    )
    _SW_BUTTON_CLASSES = (
        ('eve', 'eve.client.script.ui.control.buttons', 'Button'),
        ('carbon', 'carbonui.control.button', 'Button'),
    )
    _SW_SCROLL_CLASSES = (
        ('carbon', 'carbonui.control.scrollContainer', 'ScrollContainer'),
    )
    _SW_CONT_CLASSES = (
        ('carbon', 'carbonui.primitives.container', 'Container'),
    )
    _SW_LABEL_CLASSES = (
        ('eve', 'eve.client.script.ui.control.eveLabel', 'EveLabelSmall'),
        ('carbon', 'carbonui.control.label', 'Label'),
    )
    _SW_CHECKBOX_CLASSES = (
        ('carbon', 'carbonui.control.checkbox', 'Checkbox'),
    )
    _SW_COMBO_CLASSES = (
        ('carbon', 'carbonui.control.combo', 'Combo'),
        ('eve', 'eve.client.script.ui.control.eveCombo', 'Combo'),
    )
    _SW_EDIT_CLASSES = (
        ('text', 'carbonui.control.singlelineedits.singleLineEditText', 'SingleLineEditText'),
        ('line', 'carbonui.control.singleLineEdit', 'SingleLineEdit'),
    )
    _SW_SET_NAME_CHARS = 24
    _SW_SET_EDIT_WIDTH = 100
    _SW_CONST_MODULES = ('carbonui.uiconst', 'carbonui.const')
    _SW_VERB_LABELS = {'launch': 'Launch', 'return': 'Return', 'hold': 'Follow', 'mine': 'Mine', 'attack': 'Attack',
                       'salvage': 'Salvage', 'board': 'Board'}
    _SW_ROW_VERB_LABELS = {'launch': 'Go', 'return': 'Bk', 'hold': 'Fol', 'mine': 'Mn', 'attack': 'Atk',
                           'salvage': 'Slv', 'board': 'Brd'}
    _SW_TARGET_VERBS = ('attack', 'mine', 'salvage')
    _SW_DRONE_LABELS = {'auto': 'D:A', 'off': 'D:0'}
    _SW_DRONE_BAR_LABEL = 'Dr'
    _SW_ENGAGE_LABELS = {'on': 'F:1', 'off': 'F:0'}
    _SW_ENGAGE_BAR_LABEL = 'F'
    _SW_ACTIVE_LABELS = {'weapons': 'gun', 'drones': 'drn', 'prop': 'prop', 'localRep': 'rep', 'remoteRep': 'rr',
                         'hardeners': 'hard', 'nos': 'nos', 'neut': 'neut', 'web': 'web', 'scram': 'scram',
                         'disrupt': 'disr'}
    _SW_ACTIVE_CHAR_PX = 6
    _SW_ACTIVE_MAX_WIDTH = 120
    _SW_BUTTON_HINTS = {
        'all': 'Select all',
        'launch': 'Launch',
        'return': 'Return to bay',
        'hold': 'Follow',
        'mine': 'Mine',
        'attack': 'Attack',
        'salvage': 'Salvage',
        'board': 'Board',
        'drones': 'Drones auto / off',
        'drones.auto': 'Drones auto',
        'drones.off': 'Drones off',
        'engage': 'Listens to F / ignores F',
        'engage.on': 'Listens to F',
        'engage.off': 'Ignores F',
        'cargo': 'Cargo window',
        'cargo.move': 'Move to the target ship',
        'cargo.collect': 'Collect the cargo of all bay ships into your ship',
        'cargo.open': 'Open the cargo hold of this ship',
        'dps': 'DPS window',
    }
    _SW_CARGO_BAR_LABELS = {'closed': 'Crg', 'open': 'Crg-'}
    _SW_DPS_BAR_LABELS = {'closed': 'Dps', 'open': 'Dps-'}
    _SW_CARGO_MOVE_LABEL = 'Mv'
    _SW_OPEN_CARGO = (
        ('openShipBay', 'eve.client.script.ui.services.menuSvcExtras.openFunctions', 'OpenShipBay'),
    )
    _SW_CARGO_INV = 'ShipCargo'
    _SW_HOLD_MENUS = ('eve.client.script.ui.services.menuSvcExtras.openFunctions', 'GetOpenShipHoldMenus')
    _SW_HOLD_MENU_PARTS = ('MenuEntryData', 'MenuLabel', 'eveicon', 'OpenShipHangarCargo')
    _SW_HOLD_MENU_LABEL = 'UI/Commands/OpenCargoHold'
    _SW_INV_TREE = ('eve.client.script.ui.shared.inventory.treeData', 'TreeDataShipMaintenanceBay')
    _SW_INV_TREE_PARTS = ('TreeDataShip', 'ContainerType')
    _SW_SMB_FLAG = 90
    _SW_BUTTON_COLORS = {
        'all': None,
        'launch': '0xFF55DD55',
        'return': '0xFF5599FF',
        'hold': '0xFFFFFFFF',
        'mine': '0xFFFFDD44',
        'attack': '0xFFFF4444',
        'salvage': '0xFF33DDCC',
        'drones': '0xFFCC88FF',
        'drones.auto': '0xFFCC88FF',
        'drones.off': '0xFF776688',
        'engage': '0xFFFF8822',
        'engage.on': '0xFFFF8822',
        'engage.off': '0xFF886644',
    }
    _SW_FORMATION_LABELS = {'none': 'None', 'wedge': 'Wedge', 'line': 'Line', 'column': 'Column', 'sphere': 'Sphere'}
    _SW_CARGO_KINDS = {'mining': 'mining', 'cargo': 'cargo', 'fleet': 'fleet'}
    _SW_CARGO_CHARS = 34
    _SW_STATE_TEXT = {'IN_BAY': 'In bay', 'LAUNCHING': 'Launching', 'ACTIVE': 'Out', 'RETURNING': 'Returning',
                      'LOST': 'Lost', 'SETTLED': 'Settled'}
    _SW_FLYING_STATES = ('LAUNCHING', 'ACTIVE', 'RETURNING')
    _SW_TASK_TEXT = {'FOLLOW': 'Following', 'HOLD': 'Holding', 'MINE': 'Mining', 'ATTACK': 'Attacking',
                     'SALVAGE': 'Salvaging'}
    _SW_REASON_TEXT = {
        'DISABLED': 'wing off', 'UNSUPPORTED_VERB': 'not available', 'NOT_IN_SPACE': 'you are docked',
        'OWNER_WARPING': 'you are warping', 'NOT_IN_SMB': 'not in bay', 'NOT_OWNER': 'not yours',
        'SHIP_NOT_ASSEMBLED': 'not assembled', 'MISSING_SKILLS': 'missing skills', 'LIMIT': 'limit reached',
        'ALREADY_DEPLOYED': 'already out', 'NOT_DEPLOYED': 'not out', 'SCENE_NOT_LOADED': 'scene not ready',
        'SPAWN_FAILED': 'launch failed', 'STORE_WRITE_FAILED': 'save failed', 'GUARDS_UNAVAILABLE': 'unavailable',
        'COOLDOWN': 'cooldown', 'LOST_UNSETTLED': 'loss pending', 'LOSS_UNAVAILABLE': 'unavailable',
        'NO_MINING_MODULE': 'no mining module', 'NO_MINEABLE': 'no rock', 'TARGET_INVALID': 'bad target',
        'TASK_UNAVAILABLE': 'unavailable', 'DERIVED_GUARD_UNAVAILABLE': 'unavailable', 'NO_WEAPONS': 'no weapons',
        'NO_TARGET': 'no target', 'TARGET_NOT_NPC': 'NPC only', 'TARGET_OUT_OF_RANGE': 'target too far',
        'NO_AMMO': 'no ammo', 'RELOADING': 'reloading', 'NO_AMMO_SOURCE': 'no ammo in cargo', 'ENDING': 'going back', 'CAP_UNSTABLE': 'cap unstable', 'TICK_UNAVAILABLE': 'unavailable',
        'DRONES_UNAVAILABLE': 'no drones', 'MODE_INVALID': 'bad mode', 'ENGAGE_UNAVAILABLE': 'F off',
        'FORMATION_UNAVAILABLE': 'formations off', 'FORMATION_INVALID': 'bad formation',
        'NO_SALVAGER': 'no salvager', 'NO_WRECK': 'no wreck', 'HOST_EMPTY': 'host empty',
        'NOT_FLYING': 'not flying', 'TWIN_DYING': 'being destroyed', 'TOO_FAR': 'too far',
        'HOST_CHANGED': 'board from its ship', 'ABYSSAL': 'not in Abyssal', 'SHIP_DEATH_PENDING': 'ship dying',
        'HOST_TOO_FAR': 'too far from its ship', 'HOST_GONE': 'its ship is gone', 'LAUNCH_FAILED': 'launch failed',
        'BOARD_FAILED': 'board failed', 'BOARD_ERROR': 'board error', 'SCOPE_INVALID': 'cannot launch here',
        'NO_CHARACTER': 'no character', 'RATE_LIMIT': 'too fast', 'BAD_ARGS': 'bad command',
        'TOO_MANY_SHIPS': 'too many ships', 'SKIPPED': 'skipped', 'INTERNAL': 'server error', 'REFUSED': 'refused',
        'HOST_INVALID': 'your ship?', 'ITEM_NOT_FOUND': 'item gone', 'ITEM_INVALID': 'not movable',
        'SOURCE_INVALID': 'not in a hold', 'FLAG_INVALID': 'no such hold', 'SAME_HOLD': 'already there',
        'TYPE_NOT_ALLOWED': 'no hold takes it', 'NO_ROOM': 'no room', 'QUANTITY_INVALID': 'nothing to move',
        'MOVE_FAILED': 'move failed', 'NOTHING_TO_COLLECT': 'nothing to collect',
        'BOARD_ONE': 'board one copy at a time', 'ALREADY_BOARDED': 'board your ship first',
    }
    _SW_TEXT = {
        'out': '{deployed}/{limit} out', 'more': '+{count} more', 'notSaved': 'not saved', 'nothing': 'nothing to do',
        'notSent': '{count} more not sent', 'cargoHead': 'Holds of your ship and its bay',
        'section': '{name} ({stacks} stacks, {used}/{cap} m3)', 'moreStacks': '+{count} more stacks',
        'showAll': 'Show all', 'hidden': '... +{count} more', 'confirm': 'click Collect again',
        'collected': 'collected {stacks} stacks ({m3} m3)', 'left': '{count} left', 'noRoom': '{count} no room',
        'noHold': '{count} no matching hold', 'refusedBy': '{count} refused by the server',
        'full': 'your ship is full', 'again': '{count} left - press Collect again',
        'againIn': '{count} left - press Collect again in {seconds}s',
        'open': 'Ship Wing: {deployed}/{limit} out, {ships} ships', 'collect': 'Collect', 'collectArmed': 'Collect?',
        'refresh': 'Refresh', 'to': 'To: {name}', 'loading': 'loading...', 'formation': 'Formation:',
        'form': 'Form: {name}', 'busy': 'busy', 'all': 'All', 'clearSel': 'Clear selection',
        'openWin': 'Open window', 'launchAll': 'Launch all', 'returnAll': 'Return all', 'winBtn': 'Win',
        'holdPct': '{kind} hold {pct}%', 'km': '{value} km', 'meters': '{value} m', 'openHold': 'Open',
        'cardDrones': 'Dr {out}/{max}',
        'setLabel': 'Wing:', 'setAll': 'All', 'setCount': '{n}/{limit}', 'setNew': 'New', 'setRename': 'Rename',
        'setDelete': 'Delete', 'setAdd': 'Add', 'setRemove': 'Remove', 'setMark': '* ', 'setActive': 'wing {name}',
        'setActiveOther': 'wing {name}, {count} out not in it', 'setCreated': 'wing {name} created',
        'setRenamed': 'renamed to {name}', 'setDeleted': 'wing {name} deleted', 'setAdded': '{count} added',
        'setRemoved': '{count} removed', 'setNotSaved': 'not saved',
        'notLaunchedLimit': '{count} not launched, limit {limit}',
        'dpsHead': 'DPS of the wing ships', 'dpsWeapons': 'Wpn {v}', 'dpsDrones': 'Dr {n}/{max} {v}',
        'dpsTotal': 'DPS {v}', 'dpsSpace': 'In space {v}', 'dpsAll': 'All {v}', 'dpsOff': 'off',
        'dpsNoAmmo': 'no ammo', 'dpsTypes': 'EM {em} Th {th} Kin {ki} Exp {ex}',
    }
    _SW_SET_REASON_TEXT = {
        'WING_SETS_OFF': 'wings off', 'NO_HOST': 'no ship with a bay', 'SET_NOT_FOUND': 'no such wing',
        'NAME_INVALID': 'bad name', 'NAME_RESERVED': 'name reserved', 'NAME_TAKEN': 'name taken',
        'SETS_FULL': 'too many wings', 'SET_FULL': 'wing full', 'PILOTS_FULL': 'no room for wings',
        'BAD_OP': 'bad command',
    }
    _SW_TABLES = {'state': _SW_STATE_TEXT, 'task': _SW_TASK_TEXT, 'reason': _SW_REASON_TEXT, 'verb': _SW_VERB_LABELS,
                  'hint': _SW_BUTTON_HINTS, 'formation': _SW_FORMATION_LABELS, 'hold': _SW_CARGO_KINDS,
                  'text': _SW_TEXT, 'setReason': _SW_SET_REASON_TEXT}
    _SW_MAX_REPORTED = 64
    _SW_PERF_SEND_MS = 65000
    _SW_DEFAULT_SIZE = (460, 300)
    _SW_MIN_SIZE = (440, 200)
    _SW_LINE_HEIGHT = 20
    _SW_BUTTON_HEIGHT = 26
    _SW_GAP = 6
    _SW_BUTTON_GAP = 4
    _SW_SELECT_WIDTH = 24
    _SW_BAR_MAX_BUTTONS = 8
    _SW_DRONE_TEXT_WIDTH = 56
    _SW_HP_WIDTH = 150
    _SW_FORMATION_WIDTH = 120
    _SW_NAME_CHARS = 30
    _SW_TARGET_CHARS = 18
    _SW_DIM_COLOR = (0.85, 0.7, 0.45, 0.8)
    _SW_MIN_STEP_MS = 250
    _SW_HP_WARN_PCT = 90
    _SW_HP_CRITICAL_PCT = 50
    _SW_HP_WARN_COLOR = '0xFFFF9900'
    _SW_HP_CRITICAL_COLOR = '0xFFFF3333'
    _SW_HP_COLOR_END = '</color>'
    _SW_MENU_VERBS = ('launch', 'return', 'hold', 'mine', 'attack', 'salvage', 'board')
    _SW_CARD_TEX = 'res:/UI/Texture/classes/ShipUI/Fighters/fighterItem%s.png'
    _SW_CARD_BUTTON_W = 72
    _SW_CARD_ORDER_VERBS = ('launch', 'return', 'mine', 'hold', 'attack', 'salvage')
    _SW_CARD_ORDER_COLS = 2
    _SW_CARD_NAME_CHARS = 14
    _SW_CARD_LINE_PX = 12
    _SW_UICORE = ('carbonui.uicore', 'uicore')
    _SW_SPRITE = ('carbonui.primitives.sprite', 'Sprite')
    _SW_ICON = ('eve.client.script.ui.control.eveIcon', 'Icon')
    _SW_FILL = ('carbonui.primitives.fill', 'Fill')
    _SW_FIGHTER_CONST = 'eve.common.script.mgt.fighterConst'
    _SW_ARC_MODES = ('trace', 'gauge', 'arc', 'segments', 'text')
    _SW_ARC_CLASSES = (
        ('trace', 'carbonui.primitives.vectorlinetrace', 'VectorLineTrace'),
        ('gauge', 'eve.client.script.ui.control.gaugeCircular', 'GaugeCircular'),
        ('gauge', 'carbonui.control.gaugeCircular', 'GaugeCircular'),
        ('arc', 'carbonui.primitives.vectorArc', 'VectorArc'),
        ('segments', 'carbonui.primitives.transform', 'Transform'),
    )
    _SW_ARC_STEP_DEG = 6
    _SW_ARC_COLORS = ((0.3, 0.65, 1.0, 1.0), (0.85, 0.85, 0.85, 1.0), (0.9, 0.7, 0.35, 1.0))
    _SW_ARC_WARN = (1.0, 0.6, 0.0, 1.0)
    _SW_ARC_LOSS = (1.0, 0.1, 0.1, 0.9)
    _SW_ARC_IDLE_ALPHA = 0.15
    _SW_HOLD_CELLS = 10
    _SW_HOLD_ON = (1.0, 1.0, 1.0, 0.9)
    _SW_HOLD_OFF = (1.0, 1.0, 1.0, 0.2)
    _SW_INTRO_CLASSES = (
        ('trace', 'carbonui.primitives.vectorlinetrace', 'VectorLineTrace'),
        ('gauge', 'eve.client.script.ui.control.gaugeCircular', 'GaugeCircular'),
        ('gaugec', 'carbonui.control.gaugeCircular', 'GaugeCircular'),
        ('vector', 'carbonui.primitives.vectorArc', 'VectorArc'),
        ('fighter', 'eve.client.script.ui.inflight.squadrons.fightersHealthGaugeCont', 'FighterHealthGaugeLine'),
        ('xform', 'carbonui.primitives.transform', 'Transform'),
        ('sprarc', 'trinity', 'Tr2Sprite2dArc'),
    )

    _SW_PROBE_MODULES = (
        ('win.carbon', 'carbonui.control.window', 'Window'),
        ('win.eve', 'eve.client.script.ui.control.eveWindow', 'Window'),
        ('cont.carbon', 'carbonui.primitives.container', 'Container'),
        ('cont.autosize', 'carbonui.primitives.containerAutoSize', 'ContainerAutoSize'),
        ('label.medium', 'eve.client.script.ui.control.eveLabel', 'EveLabelMedium'),
        ('label.small', 'eve.client.script.ui.control.eveLabel', 'EveLabelSmall'),
        ('button.carbon', 'carbonui.control.button', 'Button'),
        ('button.eve', 'eve.client.script.ui.control.buttons', 'Button'),
        ('scroll.eve', 'eve.client.script.ui.control.eveScroll', 'Scroll'),
        ('entry.generic', 'eve.client.script.ui.control.entries.generic', 'Generic'),
        ('checkbox.carbon', 'carbonui.control.checkbox', 'Checkbox'),
        ('scrollcont.carbon', 'carbonui.control.scrollContainer', 'ScrollContainer'),
        ('const.carbon', 'carbonui.uiconst', 'TOTOP'),
        ('combo.carbon', 'carbonui.control.combo', 'Combo'),
        ('combo.eve', 'eve.client.script.ui.control.eveCombo', 'Combo'),
        ('fill.carbon', 'carbonui.primitives.fill', 'Fill'),
        ('button.style', 'carbonui.button.const', 'ButtonStyle'),
        ('button.variant', 'carbonui.button.const', 'ButtonVariant'),
    )
    _SW_PROBE_SERVICES = (
        ('svc.michelle.GetBallpark', 'michelle', 'GetBallpark'),
        ('svc.target.GetActiveTargetID', 'target', 'GetActiveTargetID'),
        ('svc.target.GetTargets', 'target', 'GetTargets'),
        ('svc.stateSvc.GetStates', 'stateSvc', 'GetStates'),
    )
    _SW_PROBE_ATTRS = (
        ('attr.win.Open', 'carbonui.control.window', 'Window', 'Open'),
        ('attr.win.GetIfOpen', 'carbonui.control.window', 'Window', 'GetIfOpen'),
        ('attr.win.CloseByID', 'carbonui.control.window', 'Window', 'CloseByID'),
        ('attr.cont.Flush', 'carbonui.primitives.container', 'Container', 'Flush'),
        ('attr.checkbox.GetValue', 'carbonui.control.checkbox', 'Checkbox', 'GetValue'),
    )
    _SW_PROBE_CARDS = (
        ('cards.shipui', 'carbonui.uicore', 'uicore'),
        ('cards.sprite', 'carbonui.primitives.sprite', 'Sprite'),
        ('cards.icon', 'eve.client.script.ui.control.eveIcon', 'Icon'),
        ('cards.trinity', 'trinity', 'TR2_SFX_MODULATE'),
        ('cards.keys', 'carbonui.uiconst', 'VK_CONTROL'),
        ('cards.colors', 'eve.common.script.mgt.fighterConst', 'HEALTHY_FIGHTER_SPACE'),
    )
    _SW_PROBE_ARCS = (
        ('trace', 'arc.trace'),
        ('gauge', 'arc.gauge'),
        ('arc', 'arc.vector'),
        ('segments', 'arc.xform'),
    )
    _SW_PROBE_PATCH = (
        ('menu.svc', 'menu'),
        ('neocom.ext', 'ext'),
        ('neocom.btn', 'btn'),
        ('neocom.cls', 'cls'),
        ('neocom.const', 'const'),
        ('neocom.map', 'map'),
    )
    _SW_MENU_SVC = ('eve.client.script.ui.services.menusvc', 'MenuSvc')
    _SW_NEO = 'eve.client.script.ui.shared.neocom.neocom.'
    _SW_NEO_CLASSES = (
        ('ext', ('fixedButtonExtension',), 'FixedButtonExtension'),
        ('btn', ('btnData.btnDataNode', 'btnData'), 'BtnDataNode'),
        ('cls', ('buttons.buttonWindow', 'neocomButtons.buttonWindow'), 'ButtonWindow'),
        ('const', ('neocomConst',), 'BTNTYPE_WINDOW'),
        ('map', ('neocomButtonClasses',), 'NEOCOM_BUTTON_CLASSES_BY_ID'),
    )
    _SW_NEO_ID = 'shipwing'
    _SW_NEO_ICON = 'res:/UI/Texture/WindowIcons/fleet.png'
    _SW_NEO_SORT = 40
    _SW_PATCH_RETRY_MS = 2000
    _SW_PATCH_TRIES = 90
    _SW_PATCH_WAIT_TRIES = 300
    _SW_NEO_WATCH_MS = 5000
    _SW_HUD_TRIES = 15
    _SW_MENU_NAMES = 10
    _SW_PLACE_KEYS = ('shipid', 'solarsystemid', 'stationid', 'structureid')
    _SW_ROCK_CATEGORY = 25
    _SW_ROCK_GROUP = 711
    _SW_WRECK_GROUP = 186
    _SW_NPC_CATEGORY = 11
    _SW_SHIP_CATEGORY = 6
    _SW_CONCORD_OWNERS = (1000125, 1000137)
    _SW_CONCORD_FACTION = 500006
    _SW_OUTLAW_SECURITY = -5

    def _sw_item(key, error):
        if error is None:
            text = key + '=1'
        else:
            text = key + '=0:' + error
        return text[:MAX_REPORT_ITEM_CHARS]

    def _sw_error_name(error):
        try:
            return type(error).__name__
        except Exception:
            return 'Exception'

    def _sw_int(value):
        try:
            return int(value)
        except Exception:
            return 0

    def _sw_now():
        return int(_sw_time.time() * 1000)

    def _sw_clock():
        return getattr(_sw_time, 'perf_counter', getattr(_sw_time, 'clock', _sw_time.time))() * 1000.0

    def _sw_bay_ship(item, session):
        try:
            host = _sw_int(getattr(session, 'shipid', None))
            char = _sw_int(getattr(session, 'charid', None))
            return (host > 0 and char > 0 and _sw_int(getattr(item, 'locationID', None)) == host
                    and _sw_int(getattr(item, 'flagID', None)) == _SW_SMB_FLAG
                    and _sw_int(getattr(item, 'ownerID', None)) == char
                    and _sw_int(getattr(item, 'categoryID', None)) == _SW_SHIP_CATEGORY
                    and bool(getattr(item, 'singleton', None)))
        except Exception:
            return False

    def _sw_frozen(value):
        if isinstance(value, dict):
            return tuple(sorted([('%s' % k, _sw_frozen(v)) for k, v in value.items()], key=lambda kv: kv[0]))
        if isinstance(value, (list, tuple)):
            return tuple([_sw_frozen(v) for v in value])
        return value

    def _sw_pick(candidates):
        for variant, module, attribute in candidates:
            try:
                loaded = __import__(module, fromlist=[attribute])
            except Exception:
                continue
            found = getattr(loaded, attribute, None)
            if found is not None:
                return variant, found
        return None, None

    def _sw_uiconst():
        for module in _SW_CONST_MODULES:
            try:
                loaded = __import__(module, fromlist=['TOTOP'])
            except Exception:
                continue
            if hasattr(loaded, 'TOTOP'):
                return loaded
        raise NoConst()

    def _sw_hp_color(pct, marks):
        if pct < marks[1]:
            return _SW_HP_CRITICAL_COLOR
        if pct < marks[0]:
            return _SW_HP_WARN_COLOR
        return None

    def _sw_hp_text(values, marks=None):
        parts = []
        for value in values[:3]:
            pct = value // 10
            color = _sw_hp_color(pct, marks) if marks else None
            if color:
                parts.append('<color=%s>%d%s' % (color, pct, _SW_HP_COLOR_END))
            else:
                parts.append('%d' % pct)
        return 'S/A/H ' + '/'.join(parts)

    def _sw_plain(text):
        text = text.replace(_SW_HP_COLOR_END, '')
        for color in (_SW_HP_WARN_COLOR, _SW_HP_CRITICAL_COLOR):
            text = text.replace('<color=%s>' % color, '')
        return text

    def _sw_button_label(text, color):
        if not color:
            return text
        return '<color=%s>%s%s' % (color, text, _SW_HP_COLOR_END)

    def _sw_short(text, chars):
        text = '%s' % text
        if len(text) > chars:
            return text[:max(1, chars - 2)] + '..'
        return text

    def _sw_dps_list(value):
        value = list(value) if isinstance(value, (list, tuple)) else []
        return [_sw_int(v) for v in (value + [0, 0, 0, 0])[:4]]

    def _sw_dps(values):
        return '%.1f' % (sum(values) / 10.0)

    def _sw_dps_types(values):
        em, th, ki, ex = [_sw_dps([v]) for v in values]
        return _sw_f('dpsTypes', em=em, th=th, ki=ki, ex=ex)

    def _sw_bar_lines(main, toggles, cap):
        cap = max(1, int(cap))
        main = list(main)
        toggles = list(toggles)
        lines = [main[index:index + cap] for index in range(0, len(main), cap)]
        if lines and len(lines[-1]) + len(toggles) <= cap:
            lines[-1] = lines[-1] + toggles
        elif toggles:
            lines.extend([toggles[index:index + cap] for index in range(0, len(toggles), cap)])
        return lines

    def _sw_tools_line(lines, toggles, tools):
        lines = list(lines)
        if tools and not (toggles and lines and lines[-1] == list(toggles)):
            lines.append([])
        return lines

    def _sw_words(code, table):
        code = '%s' % code
        return table.get(code, code.lower().replace('_', ' '))

    def _sw_f(key, **kw):
        text = _SW_TEXT.get(key, key)
        try:
            return text.format(**kw)
        except Exception:
            return text

    def _sw_apply_texts(texts):
        if not isinstance(texts, dict):
            return 0
        applied = 0
        for key, value in texts.items():
            parts = ('%s' % key).split('.', 3)
            if len(parts) != 4 or parts[0] != 'client' or parts[1] != 'wing' or not value:
                continue
            table = _SW_TABLES.get(parts[2])
            if table is not None and parts[3] in table:
                table[parts[3]] = value
                applied += 1
        return applied

    def _sw_state():
        import sys
        state = getattr(sys, _SW_KEY, None)
        if not isinstance(state, dict):
            state = {}
            setattr(sys, _SW_KEY, state)
        for key, value in (('generation', 0), ('hooks', {}), ('patches', {}), ('row', None), ('neocom', None),
                           ('listener', None), ('wnd', None)):
            state.setdefault(key, value)
        if not isinstance(state.get('selection'), set):
            state['selection'] = set()
        return state

    def _sw_original_of(fn):
        return getattr(fn, '_shipwing_original', None)

    def _sw_wrap(owner, name, factory):
        generation = _sw_state()['generation']
        current = getattr(owner, name)
        original = _sw_original_of(current) or current
        made = factory(original)

        def wrapper(*args, **kw):
            if _sw_state()['generation'] != generation:
                return original(*args, **kw)
            return made(*args, **kw)
        wrapper._shipwing_original = original
        setattr(owner, name, wrapper)
        return wrapper

    def _sw_load(module, attribute):
        try:
            return getattr(__import__(module, fromlist=[attribute]), attribute, None)
        except Exception:
            return None

    def _sw_neo(key):
        for name, modules, attribute in _SW_NEO_CLASSES:
            for module in modules if name == key else ():
                found = _sw_load(_SW_NEO + module, attribute)
                if found is not None:
                    return found
        return None

    def _sw_wnd_class(base):
        state = _sw_state()
        made = state.get('wnd')
        if base is None or (made is not None and base in made.__bases__):
            return made if base is not None else None

        class ShipWingWindow(base):
            default_windowID = WINDOW_ID
            default_caption = CAPTION
            default_iconNum = _SW_NEO_ICON
        state['wnd'] = ShipWingWindow
        return ShipWingWindow

    def _sw_class_info(cls):
        fn = getattr(cls, 'ApplyAttributes', None)
        fn = getattr(fn, '__func__', None) or getattr(fn, 'im_func', None) or fn
        code = getattr(fn, 'func_code', None) or getattr(fn, '__code__', None)
        args = tuple(code.co_varnames[:code.co_argcount]) if code is not None else ()
        names = dir(cls)
        defs = tuple([name[8:] for name in names if name.startswith('default_')])
        fns = [name for name in names if (name.startswith('Set') or name.startswith('Update'))
               and callable(getattr(cls, name, None))]
        fns += [name for name in ('start', 'end', 'rotation', 'AddPoint', 'AddPoints') if hasattr(cls, name)]
        return args, defs, tuple(fns)

    def _sw_arc_reason(mode, cls):
        if cls is None:
            return 'NoClass'
        args, defs, fns = _sw_class_info(cls)
        names = set(args) | set(defs)
        need = {'gauge': ('radius', 'lineWidth'), 'arc': ('startAngle', 'endAngle', 'radius', 'lineWidth')}
        for name in need.get(mode, ()):
            if name not in names:
                return 'No' + name
        if mode == 'trace':
            if not (hasattr(cls, 'AddPoints') or hasattr(cls, 'AddPoint')):
                return 'NoAddPoints'
            if not (hasattr(cls, 'end') or 'end' in names):
                return 'NoEnd'
        if mode == 'gauge' and not hasattr(cls, 'SetValue'):
            return 'NoSetValue'
        if mode == 'segments':
            if not (hasattr(cls, 'rotation') or 'rotation' in names):
                return 'Norotation'
            if _sw_load(*_SW_FILL) is None:
                return 'NoFill'
        return None

    def _sw_arc_checks():
        out = {'text': (None, None)}
        for mode, module, attribute in _SW_ARC_CLASSES:
            if mode in out and out[mode][1] is None:
                continue
            cls = _sw_load(module, attribute)
            try:
                out[mode] = (cls, _sw_arc_reason(mode, cls))
            except Exception as error:
                out[mode] = (cls, _sw_error_name(error))
        return out

    def _sw_arc_pick(forced, checks):
        items = []
        start = 0
        if forced in _SW_ARC_MODES:
            start = _SW_ARC_MODES.index(forced)
            if checks.get(forced, (None, 'NoClass'))[1] is not None:
                items.append(_sw_item('arc.forced', forced))
        for mode in _SW_ARC_MODES[start:]:
            if checks.get(mode, (None, 'NoClass'))[1] is None:
                return mode, items
        return 'text', items

    def _sw_arc_points(cx, cy, radius, start, sweep):
        import math
        steps = max(2, int(math.ceil(sweep / float(_SW_ARC_STEP_DEG))))
        points = []
        for index in range(steps + 1):
            angle = math.radians(start + sweep * index / float(steps))
            points.append((cx + radius * math.sin(angle), cy - radius * math.cos(angle)))
        return points

    def _sw_trace_points(trace, points, color):
        many = getattr(trace, 'AddPoints', None)
        if many is not None:
            many(points, color)
        else:
            for point in points:
                trace.AddPoint(point, color)

    def _sw_tint(control, rgba):
        setter = getattr(control, 'SetRGBA', None)
        if setter is not None:
            setter(*rgba)
        else:
            control.color = rgba

    def _sw_gauge_value(gauge, value):
        try:
            gauge.SetValue(value, False)
        except TypeError:
            gauge.SetValue(value)

    def _sw_rgba(value, fallback):
        try:
            parts = [float(part) for part in value][:4]
            if len(parts) == 3:
                parts.append(1.0)
            if len(parts) == 4 and 0.0 <= min(parts) and max(parts) <= 1.0:
                return tuple(parts)
        except Exception:
            pass
        return fallback

    def _sw_intro_parts(prefix, names):
        chunks = []
        line = ''
        for name in names:
            name = '%s' % name
            if line and len(prefix) + 3 + len(line) + 1 + len(name) > MAX_REPORT_ITEM_CHARS:
                chunks.append(line)
                line = name
            else:
                line = line + '-' + name if line else name
        chunks.append(line)
        return [('%s%s=%s' % (prefix, '' if index == 0 else index + 1, text))[:MAX_REPORT_ITEM_CHARS]
                for index, text in enumerate(chunks)]

    def _sw_intro_items():
        found = [(key, _sw_load(module, attribute)) for key, module, attribute in _SW_INTRO_CLASSES]
        found += [('neocom.' + key, _sw_neo(key)) for key in ('ext', 'btn')]
        items =['ix.%s.cls=%d' % (key, 0 if cls is None else 1) for key, cls in found]
        for key, cls in found:
            head = 'ix.%s.' % key
            if cls is None or key == 'sprarc':
                continue
            try:
                args, defs, fns = _sw_class_info(cls)
            except Exception as error:
                items.append(head + 'err=' + _sw_error_name(error))
                continue
            for part, names in (('args', args), ('def', defs), ('fn', fns)):
                items.extend(_sw_intro_parts(head + part, names))
        return items[:MAX_REPORT_ITEMS]

    def _sw_row_id(row):
        return _sw_int(row.get('shipItemID'))

    def _sw_wing_sets(state):
        sets = state.get('wingSets') if isinstance(state, dict) else None
        if not isinstance(sets, dict) or not isinstance(sets.get('sets'), (list, tuple)):
            return None
        text = (type(''), type(u''))
        rows = [(s['id'], s.get('name') if isinstance(s.get('name'), text) else s['id'], _sw_int(s.get('n')))
                for s in sets['sets'] if isinstance(s, dict) and isinstance(s.get('id'), text)]
        active = sets.get('active')
        return (active if active in [r[0] for r in rows] else None, rows)

    def _sw_wing_name(rows, set_id):
        return dict([r[:2] for r in rows]).get(set_id) or _sw_f('setAll')

    def _sw_wing_rows(rows, state):
        active = (_sw_wing_sets(state) or (None,))[0]
        if active is None:
            return rows
        return [r for r in rows if r.get('state') in _SW_FLYING_STATES or active in (r.get('sets') or ())]

    def _sw_next(order, current):
        return order[(order.index(current) + 1) % len(order) if current in order else 0]

    def _sw_card_rows(rows, per):
        per = max(1, per)
        flying = [r for r in rows if r.get('state') in _SW_FLYING_STATES]
        rest = [r for r in rows if r.get('state') not in _SW_FLYING_STATES]
        lines = max(1, -(-len(flying) // per))
        shown = flying + rest[:max(0, lines * per - len(flying))]
        return shown, (-(-len(shown) // per) if shown else 0)

    def _sw_row_drones(row):
        drones = row.get('drones') if row.get('state') == 'ACTIVE' else None
        mode = drones.get('mode') if isinstance(drones, dict) else None
        return mode if mode in _SW_DRONE_LABELS else None

    def _sw_row_engage(row):
        mode = row.get('engage') if row.get('state') == 'ACTIVE' else None
        return mode if mode in _SW_ENGAGE_LABELS else None

    def _sw_board_many(verb, ids):
        return verb == 'board' and len(ids) > 1

    def _sw_group_menu(rows):
        out = []
        for verb in _SW_MENU_VERBS:
            if verb == 'board' and len(rows) > 1:
                continue
            ids = [_sw_row_id(row) for row in rows if verb in (row.get('verbs') or ())]
            if ids:
                out.append((_SW_VERB_LABELS.get(verb, verb), 'card_order', (verb, ids)))
        for kind, read, on, action in (('drones', _sw_row_drones, 'auto', 'set_drones'),
                                       ('engage', _sw_row_engage, 'on', 'set_engage')):
            modes = [(_sw_row_id(row), read(row)) for row in rows if read(row) is not None]
            if modes:
                mode = 'off' if on in [m for i, m in modes] else on
                out.append((_SW_BUTTON_HINTS[kind + '.' + mode], action, (mode, [i for i, m in modes])))
        return out

    def _sw_card_menu(row, rows, selection):
        chosen = [other for other in rows if _sw_row_id(other) in selection]
        tail = [(_SW_TEXT['clearSel'], 'clear_selection', ()), None, (_SW_TEXT['openWin'], 'open_window', ())]
        if _sw_row_id(row) in selection and len(chosen) > 1:
            return _sw_group_menu(chosen) + [None] + tail
        out = [(_SW_TEXT['all'], _sw_group_menu(rows))] if len(rows) > 1 else []
        return out + _sw_group_menu([row]) + [None, (_SW_BUTTON_HINTS['all'], 'select_all', ())] + tail

    def _sw_space_verb(item):
        category = _sw_int(getattr(item, 'categoryID', 0))
        group = _sw_int(getattr(item, 'groupID', 0))
        if category == _SW_ROCK_CATEGORY or group == _SW_ROCK_GROUP:
            return 'mine'
        if group == _SW_WRECK_GROUP:
            return 'salvage'
        if category not in (_SW_NPC_CATEGORY, _SW_SHIP_CATEGORY) or getattr(item, 'charID', None) and \
                _sw_int(getattr(item, 'securityStatus', 0)) > _SW_OUTLAW_SECURITY:
            return None
        owner = _sw_int(getattr(item, 'ownerID', 0))
        if owner in _SW_CONCORD_OWNERS:
            return None
        if _SW_CONCORD_FACTION in [_sw_int(getattr(item, key, 0)) for key in ('factionID', 'warFactionID')]:
            return None
        return 'attack'

    def _sw_space_menu(item_id, item, rows, selection, names):
        if type(item_id).__name__ not in ('int', 'long') or item_id <= 0:
            return []
        for row in rows:
            if item_id in [key for key in (_sw_row_id(row), _sw_int(row.get('entityID'))) if key > 0]:
                return _sw_card_menu(row, rows, selection)
        verb = _sw_space_verb(item)
        rows = [row for row in rows if row.get('state') == 'ACTIVE' and verb in (row.get('verbs') or ())]
        if verb is None or not rows:
            return []
        label = _SW_VERB_LABELS.get(verb, verb)
        out = [('%s - %s' % (label, _SW_TEXT['all']), 'card_order',
                (verb, [_sw_row_id(row) for row in rows], item_id, 'space'))]
        if names > 0:
            out.append(None)
        for row in rows[:max(0, names)]:
            out.append(('%s - %s' % (label, row.get('name') or row.get('typeName') or '?'), 'card_order',
                        (verb, [_sw_row_id(row)], item_id, 'space')))
        return out

    def _sw_menu_labels(entries):
        out = []
        for entry in entries:
            if entry is None:
                out.append(None)
            elif isinstance(entry[1], list):
                out.append([entry[0], _sw_menu_labels(entry[1])])
            else:
                out.append(entry[0])
        return out

    class NoClass(Exception):
        pass

    class NoParent(Exception):
        pass

    class NoWindow(Exception):
        pass

    class NoConst(Exception):
        pass

    class _ShipWingWindow(object):
        window_id = WINDOW_ID
        caption = CAPTION

        def __init__(self, owner):
            self.owner = owner
            self.win = None
            self.cls = None
            self.body = None
            self.const = None
            self.header_label = None
            self.drawn_header = None
            self.drawn_layout = None
            self.rows = {}
            self.selected = set()
            self.reasons = {}
            self.note = ''
            self.step = 'open'
            self.busy = False
            self.render_pending = False
            self.auto_opened = False
            self.generation = 0
            self.hp_live = True
            self.ballpark_ok = True
            self.hp_color = True
            self.btn_color = True
            self.checkbox_ok = True
            self.drones_ok = True
            self.engage_ok = True
            self.formation_ok = True
            self.combo_ok = True
            self.sets_ok = True
            self.set_combo_ok = True
            self.edit_ok = True
            self.edit_cls = None
            self.edit = None
            self.edit_value = ''
            self.cargo_ok = True
            self.cargo_data = None
            self.cargo_to = 0
            self.classes = {}
            self.collect = None

        def emit(self, items):
            if self.collect is not None:
                self.collect.extend(items)
            else:
                self.owner.report(items)

        def ships(self, snapshot):
            if not isinstance(snapshot, dict):
                return []
            return [ship for ship in (snapshot.get('ships') or ()) if isinstance(ship, dict)]

        def ship_of(self, ship_id):
            for ship in self.ships(self.owner.state):
                if _sw_int(ship.get('shipItemID')) == ship_id:
                    return ship
            return None

        def row_verbs(self, ship):
            if not isinstance(ship, dict):
                return []
            return list(ship.get('verbs') or ())

        def ui_value(self, snapshot, key, default):
            try:
                return int(snapshot.get('ui').get(key))
            except Exception:
                return default

        def verb_label(self, verb, row=False):
            labels = _SW_ROW_VERB_LABELS if row else _SW_VERB_LABELS
            return '%s' % labels.get(verb, verb)

        def header_text(self, snapshot):
            s = snapshot if isinstance(snapshot, dict) else {}
            text = _sw_f('out', deployed=_sw_int(s.get('deployed')), limit=_sw_int(s.get('limit')))
            if _sw_int(s.get('truncated')) > 0:
                text += ', ' + _sw_f('more', count=_sw_int(s.get('truncated')))
            if s.get('refusal'):
                text += ', %s' % _sw_words(s.get('refusal'), _SW_REASON_TEXT)
            if self.note:
                text += ', %s' % self.note
            return text

        def hp_marks(self):
            if not self.hp_color:
                return None
            warn = self.ui_value(self.owner.state, 'hpWarnPct', _SW_HP_WARN_PCT)
            critical = self.ui_value(self.owner.state, 'hpCriticalPct', _SW_HP_CRITICAL_PCT)
            if not (1 <= critical < warn <= 99):
                return (_SW_HP_WARN_PCT, _SW_HP_CRITICAL_PCT)
            return (warn, critical)

        def hp_plain(self, error, text):
            plain = _sw_plain(text)
            if plain == text:
                raise error
            self.hp_color = False
            self.emit([_sw_item('ui.hp', _sw_error_name(error))])
            return plain

        def server_hp(self, ship):
            hp = ship.get('hp')
            if hp is None:
                return ''
            try:
                values = [_sw_int(value) for value in hp]
            except Exception:
                return 'HP ?'
            if len(values) != 3:
                return 'HP ?'
            return _sw_hp_text(values, self.hp_marks()) + '~'

        def reason_of(self, ship):
            entry = self.reasons.get(_sw_int(ship.get('shipItemID')))
            keep = self.ui_value(self.owner.state, 'rowReasonMs', 8000)
            if entry is not None and _sw_now() - entry[1] < keep:
                return _sw_words(entry[0], _SW_REASON_TEXT)
            if ship.get('refusal'):
                return _sw_words(ship.get('refusal'), _SW_REASON_TEXT)
            return ''

        def name_text(self, ship):
            name = '%s' % (ship.get('name') or ship.get('typeName') or '?')
            kind = ship.get('typeName')
            if kind and '%s' % kind != name:
                name = '%s (%s)' % (name, kind)
            sets = _sw_wing_sets(self.owner.state)
            if sets and sets[0] is not None and sets[0] in (ship.get('sets') or ()):
                name = _sw_f('setMark') + name
            return _sw_short(name, _SW_NAME_CHARS)

        def state_text(self, ship):
            state = '%s' % (ship.get('state') or '?')
            if state == 'ACTIVE' and ship.get('task'):
                return _sw_words(ship.get('task'), _SW_TASK_TEXT)
            return _sw_words(state, _SW_STATE_TEXT)

        def drones_of(self, ship):
            if not self.drones_ok or not isinstance(ship, dict) or ship.get('state') != 'ACTIVE':
                return None
            drones = ship.get('drones')
            if not isinstance(drones, dict) or drones.get('mode') not in _SW_DRONE_LABELS:
                return None
            return drones

        def engage_of(self, ship):
            return self.mode_of('engage', ship)

        def mode_of(self, kind, ship):
            if not isinstance(ship, dict) or not getattr(self, kind + '_ok'):
                return None
            return _sw_row_drones(ship) if kind == 'drones' else _sw_row_engage(ship)

        def active_chars(self, snapshot):
            chars = self.ui_value(snapshot if isinstance(snapshot, dict) else {}, 'activeChars', 0)
            return min(chars, max(0, (_SW_ACTIVE_MAX_WIDTH - _SW_GAP) // _SW_ACTIVE_CHAR_PX))

        def active_of(self, ship, snapshot):
            if not isinstance(ship, dict) or ship.get('state') != 'ACTIVE':
                return None
            codes = ship.get('active')
            if not isinstance(codes, (list, tuple)) or not codes:
                return None
            if self.active_chars(snapshot) <= 0:
                return None
            return codes

        def active_text(self, codes, chars):
            labels = []
            for code in codes:
                try:
                    text = _SW_ACTIVE_LABELS.get('%s' % code)
                except Exception:
                    text = None
                if text and text not in labels:
                    labels.append(text)
            return _sw_short(' '.join(labels), chars) if labels else ''

        def drones_text(self, drones):
            top = drones.get('max')
            return 'dr %d/%s' % (_sw_int(drones.get('out')), '?' if top is None else _sw_int(top))

        def row_text(self, ship, hp_text):
            if hp_text is None:
                hp_text = self.server_hp(ship)
            parts = [hp_text] if hp_text else []
            if ship.get('targetName'):
                parts.append('> %s' % _sw_short(ship.get('targetName'), _SW_TARGET_CHARS))
            return '   '.join(parts)

        def make(self, kind, candidates):
            found = self.classes.get(kind)
            if found is None:
                variant, found = _sw_pick(candidates)
                if found is None:
                    raise NoClass()
                self.classes[kind] = found
            return found

        def set_text(self, label, text):
            try:
                label.text = text
            except Exception:
                label.SetText(text)

        def place(self, cls, extra, **kw):
            if extra:
                try:
                    merged = dict(kw)
                    merged.update(extra)
                    return cls(**merged)
                except Exception:
                    pass
            return cls(**kw)

        def button_colors_on(self, snapshot=None):
            if not self.btn_color:
                return False
            try:
                state = self.owner.state if snapshot is None else snapshot
                return state.get('ui').get('buttonColors') is not False
            except Exception:
                return True

        def button_color(self, role):
            if not self.button_colors_on():
                return None
            return _SW_BUTTON_COLORS.get(role)

        def add_button(self, cls, extra, label, role, **kw):
            color = self.button_color(role)
            hint = _SW_BUTTON_HINTS.get(role)
            if color:
                try:
                    return self.with_hint(self.place(cls, extra, label=_sw_button_label(label, color), **kw), hint)
                except Exception as error:
                    self.btn_color = False
                    self.emit([_sw_item('ui.btncolor', _sw_error_name(error))])
            return self.with_hint(self.place(cls, extra, label=label, **kw), hint)

        def with_hint(self, control, hint):
            if hint:
                try:
                    control.hint = hint
                except Exception:
                    pass
            return control

        def fit(self, cont, controls, floor):
            height = floor
            for control in controls:
                height = max(height, _sw_int(getattr(control, 'height', 0)))
            cont.height = height
            return height

        def handler(self, verb, ids):
            return lambda *a, **k: self.click(verb, ids)

        def group_handler(self, verb):
            return lambda *a, **k: self.click(verb, sorted(self.selected))

        def mode_handler(self, kind, ids):
            return lambda *a, **k: self.mode_click(kind, sorted(self.selected) if ids is None else ids)

        def toggle_handler(self, ship_id, redraw):
            return lambda *a, **k: self.toggle(ship_id, redraw)

        def all_handler(self):
            return lambda *a, **k: self.toggle_all()

        def flush(self, cont):
            flush = getattr(cont, 'Flush', None)
            if flush is not None:
                flush()
                return
            for child in list(getattr(cont, 'children', None) or ()):
                child.Close()

        def find_parent(self, win):
            content = getattr(win, 'content', None)
            if content is not None:
                return content, 'content'
            main_area = getattr(win, 'GetMainArea', None)
            if main_area is not None:
                found = main_area()
                if found is not None:
                    return found, 'main'
            found = getattr(getattr(win, 'sr', None), 'main', None)
            if found is not None:
                return found, 'srmain'
            raise NoParent()

        def create(self, cls):
            if hasattr(cls, 'Open'):
                try:
                    win = cls.Open(windowID=self.window_id, caption=self.caption, minSize=_SW_MIN_SIZE,
                                   width=_SW_DEFAULT_SIZE[0], height=_SW_DEFAULT_SIZE[1])
                except TypeError:
                    win = cls.Open(windowID=self.window_id, caption=self.caption)
                if win is None and hasattr(cls, 'GetIfOpen'):
                    win = cls.GetIfOpen(windowID=self.window_id)
            else:
                win = cls(windowID=self.window_id, caption=self.caption)
            if win is None:
                raise NoWindow()
            return win

        def close_existing(self, cls, items):
            try:
                getter = getattr(cls, 'GetIfOpen', None)
                if getter is not None:
                    old = getter(windowID=self.window_id)
                    if old is not None:
                        old.Close()
            except Exception as error:
                items.append(_sw_item('ui.close', _sw_error_name(error)))

        def open(self, snapshot, items):
            self.collect = items
            try:
                self.close('reopen')
                generation = self.generation
                self.formation_ok = True
                self.combo_ok = True
                self.owner.cargo.cargo_ok = True
                self.owner.dps.dps_ok = True
                self.sets_ok = True
                self.btn_color = True
                self.hp_color = True
                self.hp_live = True
                self.ballpark_ok = True
                self.drones_ok = True
                self.engage_ok = True
                self.step = 'open'
                try:
                    variant, cls = _sw_pick(_SW_WINDOW_CLASSES)
                    if cls is None:
                        raise NoClass()
                    items.append(_sw_item('ui.win.class.' + variant, None))
                    ui = snapshot.get('ui') if isinstance(snapshot, dict) else None
                    if self.window_id == WINDOW_ID and isinstance(ui, dict) and ui.get('neocom') is True:
                        cls = _sw_wnd_class(cls)
                    self.cls = cls
                    self.close_existing(cls, items)
                    self.win = self.create(cls)
                    self.step = 'parent'
                    parent, where = self.find_parent(self.win)
                    items.append(_sw_item('ui.win.parent.' + where, None))
                    self.const = _sw_uiconst()
                    self.body = self.make('cont', _SW_CONT_CLASSES)(parent=parent, align=self.const.TOALL)
                    self.draw(snapshot)
                except Exception as error:
                    items.append(_sw_item('ui.win', '%s.%s' % (self.step, _sw_error_name(error))))
                    self.close('build')
                    return False
                items.append(_sw_item('ui.win', None))
                _sw_uthread.new(self.loop, generation)
                return True
            finally:
                self.collect = None

        def build(self, snapshot):
            self.step = 'header'
            const = self.const
            self.edit_value = self.edit_text()
            self.flush(self.body)
            self.rows = {}
            self.header_label = None
            ships = self.ships(snapshot)
            self.selected = self.selected & set([_sw_int(ship.get('shipItemID')) for ship in ships])
            cont = self.make('cont', _SW_CONT_CLASSES)
            button = self.make('button', _SW_BUTTON_CLASSES)
            label = self.make('label', _SW_LABEL_CLASSES)
            header = self.place(cont, {'clipChildren': True}, parent=self.body, align=const.TOTOP,
                                height=_SW_LINE_HEIGHT)
            self.drawn_header = self.header_text(snapshot)
            self.header_label = label(parent=header, text=self.drawn_header, align=const.TOLEFT)
            gap = {'padRight': _SW_BUTTON_GAP}
            verbs = list(snapshot.get('verbs') or ()) if isinstance(snapshot, dict) else []
            main = [('All', 'all', self.all_handler())]
            main += [(self.verb_label(verb, True), verb, self.group_handler(verb)) for verb in verbs]
            toggles = []
            if [ship for ship in ships if self.drones_of(ship) is not None]:
                toggles.append((_SW_DRONE_BAR_LABEL, 'drones', self.mode_handler('drones', None)))
            if [ship for ship in ships if self.engage_of(ship) is not None]:
                toggles.append((_SW_ENGAGE_BAR_LABEL, 'engage', self.mode_handler('engage', None)))
            lines = _sw_bar_lines(main, toggles, _SW_BAR_MAX_BUTTONS)
            formation = self.formation_of(snapshot) if self.formation_ok else None
            cargo_on = self.owner.cargo.cargo_on(snapshot)
            dps_on = self.owner.dps.enabled(snapshot)
            lines = _sw_tools_line(lines, toggles, formation is not None or cargo_on or dps_on)
            for index, specs in enumerate(lines):
                extra = {'padTop': _SW_BUTTON_GAP, 'clipChildren': True}
                last = index == len(lines) - 1
                if last:
                    extra['padBottom'] = _SW_GAP
                bar = self.place(cont, extra, parent=self.body, align=const.TOTOP, height=_SW_BUTTON_HEIGHT)
                group = [self.add_button(button, gap, text, role, parent=bar, func=func, align=const.TOLEFT)
                         for text, role, func in specs]
                if last and formation is not None:
                    group += self.add_formation(bar, formation, bool(specs))
                if last and cargo_on:
                    group += self.add_cargo_bar(bar, bool(specs) or formation is not None)
                if last and dps_on:
                    group += self.add_dps_bar(bar, bool(specs) or formation is not None or cargo_on)
                self.fit(bar, group, _SW_BUTTON_HEIGHT)
            sets = _sw_wing_sets(snapshot) if self.sets_ok else None
            if sets is not None:
                self.add_sets(cont, sets, snapshot)
            self.step = 'rows'
            holder = self.add_holder()
            ballpark = self.ballpark()
            for ship in ships:
                row = self.place(cont, {'padBottom': _SW_GAP}, parent=holder, align=const.TOTOP,
                                 height=_SW_LINE_HEIGHT + _SW_BUTTON_HEIGHT)
                self.fill_row(row, ship, ballpark)

        def draw(self, snapshot):
            started = _sw_clock()
            self.build(snapshot)
            self.drawn_layout = self.layout(snapshot)
            self.owner.perf('win.build' if self.window_id == WINDOW_ID else 'cargo.open', started)

        def active_width(self, running):
            return min(len(running), self.active_chars(self.owner.state)) * _SW_ACTIVE_CHAR_PX + _SW_GAP

        def row_look(self, ship):
            drones = self.drones_of(ship)
            running = self.active_key(ship, self.owner.state) or ''
            return ((self.engage_of(ship), drones and drones.get('mode'), self.row_verbs(ship), running != ''),
                    [self.state_text(ship), self.name_text(ship), self.drones_text(drones) if drones else '', running])

        def fill_row(self, row, ship, ballpark):
            const = self.const
            cont = self.make('cont', _SW_CONT_CLASSES)
            button = self.make('button', _SW_BUTTON_CLASSES)
            label = self.make('label', _SW_LABEL_CLASSES)
            clip = {'clipChildren': True}
            ship_id = _sw_row_id(ship)
            shape, texts = self.row_look(ship)
            engage = shape[0]
            drones = self.drones_of(ship)
            count = box = active = None
            top = cont(parent=row, align=const.TOTOP, height=_SW_LINE_HEIGHT)
            select = self.add_select(top, ship_id)
            if drones is not None:
                counter = self.place(cont, clip, parent=top, align=const.TORIGHT, width=_SW_DRONE_TEXT_WIDTH)
                count = self.place(label, {'padLeft': _SW_GAP}, parent=counter, text=texts[2], align=const.TOLEFT)
            state = label(parent=top, text=texts[0], align=const.TORIGHT)
            reason = self.reason_of(ship)
            why = self.place(label, {'color': _SW_DIM_COLOR, 'padRight': _SW_GAP}, parent=top, text=reason,
                             align=const.TORIGHT)
            if texts[3]:
                box = self.place(cont, clip, parent=top, align=const.TORIGHT, width=self.active_width(texts[3]))
                active = self.place(label, {'padLeft': _SW_GAP}, parent=box, text=texts[3], align=const.TOLEFT)
            name_box = self.place(cont, clip, parent=top, align=const.TOALL)
            name = self.place(label, {'padLeft': _SW_BUTTON_GAP}, parent=name_box, text=texts[1], align=const.TOLEFT)
            low = cont(parent=row, align=const.TOTOP, height=_SW_LINE_HEIGHT)
            hp_box = self.place(cont, clip, parent=low, align=const.TOLEFT, width=_SW_HP_WIDTH)
            button_box = self.place(cont, clip, parent=low, align=const.TOALL)
            specs = []
            if engage is not None:
                specs.append((_SW_ENGAGE_LABELS[engage], 'engage.' + engage, self.mode_handler('engage', [ship_id])))
            if drones is not None:
                specs.append((_SW_DRONE_LABELS[drones.get('mode')], 'drones.%s' % drones.get('mode'),
                              self.mode_handler('drones', [ship_id])))
            for verb in reversed(self.row_verbs(ship)):
                specs.append((self.verb_label(verb, True), verb, self.handler(verb, [ship_id])))
            buttons = [self.add_button(button, {'padLeft': _SW_BUTTON_GAP}, text, role, parent=button_box,
                                       func=func, align=const.TORIGHT) for text, role, func in specs]
            high = self.fit(low, buttons, _SW_LINE_HEIGHT)
            line1 = self.fit(top, [select], _SW_LINE_HEIGHT)
            row.height = line1 + high
            text = self.row_text(ship, self.live_hp(ballpark, _sw_int(ship.get('entityID'))))
            spot = {'padLeft': _SW_SELECT_WIDTH, 'padTop': max(0, (high - _SW_LINE_HEIGHT) // 2)}
            try:
                hp = self.place(label, spot, parent=hp_box, text=text, align=const.TOLEFT)
            except Exception as error:
                text = self.hp_plain(error, text)
                hp = self.place(label, spot, parent=hp_box, text=text, align=const.TOLEFT)
            self.rows[ship_id] = [ship, hp, text, why, reason, row, shape, texts, (state, name, count, active), box]

        def update_rows(self, snapshot):
            started = _sw_clock()
            changed = False
            if self.header_text(snapshot) != self.drawn_header:
                self.set_note(self.note)
                changed = True
            for ship in self.ships(snapshot):
                entry = self.rows[_sw_row_id(ship)]
                entry[0] = ship
                shape, texts = self.row_look(ship)
                if shape != entry[6]:
                    del self.rows[_sw_row_id(ship)]
                    self.flush(entry[5])
                    self.fill_row(entry[5], ship, self.ballpark())
                elif texts != entry[7]:
                    for index, text in enumerate(texts):
                        if text != entry[7][index]:
                            self.set_text(entry[8][index], text)
                            if index == 3:
                                entry[9].width = self.active_width(text)
                    entry[7] = texts
                else:
                    continue
                changed = True
            self.refresh_rows()
            if changed:
                self.owner.perf('win.rows', started)

        def add_holder(self):
            const = self.const
            scroll_variant, scroll = _sw_pick(_SW_SCROLL_CLASSES)
            if scroll is not None:
                try:
                    return scroll(parent=self.body, align=const.TOALL)
                except Exception:
                    pass
            return self.make('cont', _SW_CONT_CLASSES)(parent=self.body, align=const.TOALL)

        def add_select(self, row, ship_id):
            checked = ship_id in self.selected
            if self.checkbox_ok:
                try:
                    box = self.make('checkbox', _SW_CHECKBOX_CLASSES)
                    return box(parent=row, text='', checked=checked, callback=self.toggle_handler(ship_id, False),
                               align=self.const.TOLEFT, width=_SW_SELECT_WIDTH)
                except Exception as error:
                    self.checkbox_ok = False
                    self.emit([_sw_item('ui.select', _sw_error_name(error))])
            button = self.make('button', _SW_BUTTON_CLASSES)
            return button(parent=row, label='[x]' if checked else '[ ]', func=self.toggle_handler(ship_id, True),
                          align=self.const.TOLEFT)

        def formation_of(self, snapshot):
            if not isinstance(snapshot, dict):
                return None
            field = snapshot.get('formation')
            if not isinstance(field, dict):
                return None
            text = (type(''), type(u''))
            current = field.get('current')
            options = tuple(['%s' % code for code in (field.get('options') or ()) if isinstance(code, text)])
            if not isinstance(current, text) or not options:
                return None
            return ('%s' % current, options)

        def formation_label(self, code):
            return '%s' % _SW_FORMATION_LABELS.get(code, code)

        def add_formation(self, row, formation, after):
            made = []
            try:
                const = self.const
                label = self.make('label', _SW_LABEL_CLASSES)
                spot = {'padRight': _SW_GAP, 'padTop': max(0, (_SW_BUTTON_HEIGHT - _SW_LINE_HEIGHT) // 2)}
                if after:
                    spot['padLeft'] = _SW_GAP
                made.append(self.place(label, spot, parent=row, text=_sw_f('formation'), align=const.TOLEFT))
                kind = 'combo'
                control = self.add_combo(row, formation)
                if control is None:
                    kind = 'button'
                    button = self.make('button', _SW_BUTTON_CLASSES)
                    control = button(parent=row, label=_sw_f('form', name=self.formation_label(formation[0])),
                                     func=self.formation_cycle_handler(), align=const.TOLEFT)
                made.append(control)
                self.emit([_sw_item('ui.formation.class.' + kind, None)])
                return [control]
            except Exception as error:
                self.formation_ok = False
                self.emit([_sw_item('ui.formation', _sw_error_name(error))])
                for control in made:
                    try:
                        control.Close()
                    except Exception:
                        pass
                return []

        def add_combo(self, row, formation):
            if not self.combo_ok:
                return None
            try:
                combo_cls = self.make('combo', _SW_COMBO_CLASSES)
                made = []
                options = [(self.formation_label(code), code) for code in formation[1]]
                combo = combo_cls(parent=row, options=options, select=formation[0],
                                  callback=lambda *a, **k: self.formation_pick(made, a),
                                  align=self.const.TOLEFT, width=_SW_FORMATION_WIDTH)
                made.append(combo)
                return combo
            except Exception as error:
                self.combo_ok = False
                self.emit([_sw_item('ui.formation.combo', _sw_error_name(error))])
                return None

        def formation_pick(self, made, args):
            try:
                code = None
                getter = getattr(made[0], 'GetValue', None) if made else None
                if getter is not None:
                    code = getter()
                if code is None and args:
                    code = args[-1]
                for known in _SW_FORMATION_LABELS:
                    if code == _SW_FORMATION_LABELS[known]:
                        code = known
                self.formation_click(code)
            except Exception as error:
                self.emit([_sw_item('ui.formation', 'pick.' + _sw_error_name(error))])

        def formation_cycle_handler(self):
            return lambda *a, **k: self.formation_cycle()

        def formation_cycle(self):
            try:
                formation = self.formation_of(self.owner.state)
                if formation is None:
                    return
                self.formation_click(_sw_next(formation[1], formation[0]))
            except Exception as error:
                self.emit([_sw_item('ui.formation', 'cycle.' + _sw_error_name(error))])

        def formation_click(self, code):
            try:
                formation = self.formation_of(self.owner.state)
                if formation is None or not self.formation_ok or code is None:
                    return
                code = '%s' % code
                if code == formation[0] or code not in formation[1]:
                    return
                if self.busy:
                    self.set_note(_sw_f('busy'))
                    self.request_render()
                    return
                self.busy = True
                self.set_note('%s...' % self.formation_label(code))
                _sw_uthread.new(self.set_formation, code, self.generation)
            except Exception as error:
                self.busy = False
                self.emit([_sw_item('ui.formation', 'click.' + _sw_error_name(error))])

        def set_formation(self, code, generation):
            try:
                result = self.owner.sm.RemoteSvc(SVC).SetFormation(code)
                if generation == self.generation:
                    if isinstance(result, dict):
                        self.take_formation(result)
                    else:
                        self.formation_ok = False
                        self.note = ''
                        self.emit([_sw_item('ui.formation', 'Absent')])
            except Exception as error:
                if generation == self.generation:
                    self.formation_ok = False
                    self.note = ''
                self.emit([_sw_item('ui.formation', _sw_error_name(error))])
            if generation == self.generation:
                self.busy = False
                self.request_render()

        def take_formation(self, result):
            if result.get('v') != WIRE:
                self.emit([_sw_item('ui.wire', 'Mismatch')])
                return
            if result.get('ok'):
                self.note = _sw_f('notSaved') if result.get('persisted') is False else ''
            else:
                self.note = _sw_words(result.get('reason') or 'REFUSED', _SW_REASON_TEXT)

        def add_cargo_bar(self, row, after):
            try:
                button = self.make('button', _SW_BUTTON_CLASSES)
                spot = {'padRight': _SW_BUTTON_GAP}
                if after:
                    spot['padLeft'] = _SW_GAP
                cargo = self.owner.cargo
                text = _SW_CARGO_BAR_LABELS['open' if cargo.is_open() else 'closed']
                made = self.place(button, spot, parent=row, label=text, func=lambda *a, **k: cargo.toggle(),
                                  align=self.const.TOLEFT)
                return [self.with_hint(made, _SW_BUTTON_HINTS['cargo'])]
            except Exception as error:
                self.owner.cargo.cargo_ok = False
                self.emit([_sw_item('ui.cargo', 'button.' + _sw_error_name(error))])
                return []

        def add_dps_bar(self, row, after):
            try:
                dps = self.owner.dps
                spot = {'padRight': _SW_BUTTON_GAP, 'padLeft': _SW_GAP if after else 0}
                made = self.place(self.make('button', _SW_BUTTON_CLASSES), spot, parent=row,
                                  label=_SW_DPS_BAR_LABELS['open' if dps.is_open() else 'closed'],
                                  func=lambda *a, **k: dps.toggle(), align=self.const.TOLEFT)
                return [self.with_hint(made, _SW_BUTTON_HINTS['dps'])]
            except Exception as error:
                self.owner.dps.dps_ok = False
                self.emit([_sw_item('ui.dps', 'button.' + _sw_error_name(error))])
                return []

        def add_sets(self, cont, sets, snapshot):
            try:
                const = self.const
                active, rows = sets
                bar = self.place(cont, {'clipChildren': True, 'padBottom': _SW_GAP}, parent=self.body,
                                 align=const.TOTOP, height=_SW_BUTTON_HEIGHT)
                label = self.make('label', _SW_LABEL_CLASSES)
                button = self.make('button', _SW_BUTTON_CLASSES)
                spot = {'padRight': _SW_GAP, 'padTop': max(0, (_SW_BUTTON_HEIGHT - _SW_LINE_HEIGHT) // 2)}
                group = [self.place(label, spot, parent=bar, text=_sw_f('setLabel'), align=const.TOLEFT)]
                group.append(self.sets_combo(bar, active, rows) or button(
                    parent=bar, label=_sw_wing_name(rows, active),
                    func=lambda *a, **k: self.sets_cycle(), align=const.TOLEFT))
                if active is not None:
                    n = [r[2] for r in rows if r[0] == active][0]
                    limit = _sw_int(snapshot.get('limit'))
                    color = _SW_HP_WARN_COLOR if self.hp_color and n > limit else None
                    group.append(self.place(label, spot, parent=bar, align=const.TOLEFT,
                                            text=_sw_button_label(_sw_f('setCount', n=n, limit=limit), color)))
                edit = self.sets_edit(bar)
                specs = [('setNew', lambda *a, **k: self.set_click('create', None, self.edit_text()))]
                if edit is not None:
                    group.append(edit)
                if edit is not None and active is not None:
                    specs.append(('setRename', lambda *a, **k: self.set_click('rename', active, self.edit_text())))
                if active is not None:
                    specs += [('setDelete', lambda *a, **k: self.set_click('delete', active)),
                              ('setAdd', lambda *a, **k: self.set_click('add', active)),
                              ('setRemove', lambda *a, **k: self.set_click('remove', active))]
                for key, func in specs:
                    group.append(self.place(button, {'padRight': _SW_BUTTON_GAP}, parent=bar, label=_sw_f(key),
                                            func=func, align=const.TOLEFT))
                self.fit(bar, group, _SW_BUTTON_HEIGHT)
            except Exception as error:
                self.sets_ok = False
                self.emit([_sw_item('ui.sets', _sw_error_name(error))])

        def sets_combo(self, bar, active, rows):
            if not self.set_combo_ok:
                return None
            try:
                made = []
                made.append(self.make('combo', _SW_COMBO_CLASSES)(
                    parent=bar, options=[(_sw_f('setAll'), '')] + [(r[1], r[0]) for r in rows], select=active or '',
                    callback=lambda *a, **k: self.sets_pick(made, a), align=self.const.TOLEFT,
                    width=_SW_FORMATION_WIDTH))
                return made[0]
            except Exception as error:
                self.set_combo_ok = False
                self.emit([_sw_item('ui.sets.combo', _sw_error_name(error))])
                return None

        def sets_pick(self, made, args):
            try:
                getter = getattr(made[0], 'GetValue', None) if made else None
                code = getter() if getter is not None else (args[-1] if args else None)
                active, rows = _sw_wing_sets(self.owner.state)
                ids = [r[0] for r in rows]
                if code not in ids:
                    code = dict([(r[1], r[0]) for r in rows]).get(code)
                if code != active:
                    self.set_click('use', code)
            except Exception as error:
                self.emit([_sw_item('ui.sets.combo', 'pick.' + _sw_error_name(error))])

        def sets_cycle(self):
            try:
                active, rows = _sw_wing_sets(self.owner.state)
                self.set_click('use', _sw_next([None] + [r[0] for r in rows], active))
            except Exception as error:
                self.emit([_sw_item('ui.sets.combo', 'cycle.' + _sw_error_name(error))])

        def sets_edit(self, bar):
            self.edit = None
            if self.edit_ok:
                try:
                    variant, cls = _sw_pick(_SW_EDIT_CLASSES)
                    if cls is None:
                        raise NoClass()
                    self.edit = cls(parent=bar, align=self.const.TOLEFT, width=_SW_SET_EDIT_WIDTH,
                                    maxLength=_SW_SET_NAME_CHARS)
                    if self.edit_value:
                        try:
                            self.edit.SetValue(self.edit_value)
                        except Exception:
                            self.edit.text = self.edit_value
                    if self.edit_cls != variant:
                        self.edit_cls = variant
                        self.emit([_sw_item('ui.sets.edit.' + variant, None)])
                except Exception as error:
                    self.edit = None
                    self.edit_ok = False
                    self.emit([_sw_item('ui.sets.edit', _sw_error_name(error))])
            return self.edit

        def edit_text(self):
            try:
                getter = getattr(self.edit, 'GetValue', None)
                value = getter() if getter is not None else getattr(self.edit, 'text', '')
                return ('%s' % (value or '')).strip()
            except Exception:
                return ''

        def set_click(self, op, set_id=None, name=None, ids=()):
            try:
                if self.busy:
                    self.set_note(_sw_f('busy'))
                    return
                if op in ('add', 'remove'):
                    ids = sorted(self.selected & set([_sw_row_id(s) for s in self.ships(self.owner.state)]))
                    if not ids:
                        self.set_note(_sw_f('nothing'))
                        return
                self.busy = True
                self.set_note('...')
                _sw_uthread.new(self.edit_sets, op, set_id, name, list(ids), self.generation)
            except Exception as error:
                self.busy = False
                self.emit([_sw_item('ui.sets', _sw_error_name(error))])

        def edit_sets(self, op, set_id, name, ids, generation):
            try:
                result = self.owner.sm.RemoteSvc(SVC).EditWingSets(op, set_id, name, ids)
                if generation == self.generation:
                    if not isinstance(result, dict) or result.get('v') != WIRE:
                        raise AttributeError()
                    self.note = self.sets_note(op, set_id, result)
            except Exception as error:
                if generation == self.generation:
                    self.sets_ok = False
                    self.note = ''
                self.emit([_sw_item('ui.sets.rpc', _sw_error_name(error))])
            if generation == self.generation:
                self.busy = False
                self.request_render()

        def sets_note(self, op, set_id, result):
            reason = result.get('reason') or 'REFUSED'
            if not result.get('ok'):
                return _sw_words(reason, _SW_SET_REASON_TEXT if reason in _SW_SET_REASON_TEXT else _SW_REASON_TEXT)
            rows = (_sw_wing_sets(self.owner.state) or (None, []))[1]
            name = result.get('name') or _sw_wing_name(rows, result.get('id') or set_id)
            count = _sw_int(result.get('changed'))
            key = {'create': 'setCreated', 'rename': 'setRenamed', 'delete': 'setDeleted', 'add': 'setAdded',
                   'remove': 'setRemoved'}.get(op, 'setActive')
            if op == 'use' and _sw_int(result.get('flyingOther')) > 0:
                key = 'setActiveOther'
                count = _sw_int(result.get('flyingOther'))
            text = _sw_f(key, name=name, count=count)
            return text + ', ' + _sw_f('setNotSaved') if result.get('persisted') is False else text

        def is_open(self):
            return self.win is not None

        def alive(self, generation):
            return self.owner.current() and generation == self.generation and self.win is not None

        def player_closed(self):
            win = self.win
            if win is None or getattr(win, 'destroyed', False):
                return True
            getter = getattr(self.cls, 'GetIfOpen', None)
            if getter is None:
                return False
            try:
                gone = getter(windowID=self.window_id) is None
            except Exception:
                return False
            if gone:
                try:
                    win.Close()
                except Exception:
                    pass
            return gone

        def request_render(self):
            if self.render_pending or not self.is_open():
                return
            self.render_pending = True
            _sw_uthread.new(self.render, self.generation)

        def render(self, generation):
            self.render_pending = False
            if not self.alive(generation):
                return
            if self.player_closed():
                self.close('player')
                return
            try:
                self.draw(self.owner.state)
            except Exception as error:
                self.emit([_sw_item('ui.render', '%s.%s' % (self.step, _sw_error_name(error)))])
                self.close('render')

        def loop(self, generation):
            waited = 0
            try:
                while self.alive(generation):
                    snapshot = self.owner.state
                    step = max(_SW_MIN_STEP_MS, self.ui_value(snapshot, 'hpRefreshMs', 1000))
                    _sw_blue.pyos.synchro.SleepWallclock(step)
                    if not self.alive(generation):
                        return
                    if self.player_closed():
                        self.close('player')
                        return
                    self.refresh_rows()
                    self.owner.cargo_watch()
                    self.owner.cargo_tick(step)
                    waited += step
                    poll = self.ui_value(snapshot, 'pollMs', 0)
                    if poll > 0 and waited >= poll:
                        waited = 0
                        self.poll(generation)
            except Exception as error:
                self.emit([_sw_item('ui.render', 'loop.' + _sw_error_name(error))])
                if generation == self.generation:
                    self.close('loop')

        def ballpark(self):
            if not self.hp_live or not self.ballpark_ok:
                return None
            try:
                return self.owner.sm.GetService('michelle').GetBallpark()
            except Exception as error:
                self.emit([_sw_item('ui.hp', _sw_error_name(error))])
                return None

        def live_hp(self, ballpark, entity):
            if ballpark is None or not entity or not self.ballpark_ok:
                return None
            try:
                state = ballpark.GetDamageState(entity)
                if not state:
                    return None
                values = []
                for value in list(state)[:3]:
                    if isinstance(value, (tuple, list)):
                        value = value[0] if value else None
                    if value is None:
                        return None
                    values.append(int(round(max(0.0, min(1.0, float(value))) * 1000)))
                if len(values) != 3:
                    return None
                return _sw_hp_text(values, self.hp_marks())
            except Exception as error:
                if isinstance(error, AttributeError):
                    self.ballpark_ok = False
                self.emit([_sw_item('ui.hp', _sw_error_name(error))])
                return None

        def refresh_rows(self):
            if not self.hp_live:
                return
            try:
                ballpark = self.ballpark()
                for ship_id in list(self.rows.keys()):
                    entry = self.rows[ship_id]
                    ship = entry[0]
                    text = self.row_text(ship, self.live_hp(ballpark, _sw_int(ship.get('entityID'))))
                    if text != entry[2]:
                        try:
                            self.set_text(entry[1], text)
                        except Exception as error:
                            text = self.hp_plain(error, text)
                            self.set_text(entry[1], text)
                        entry[2] = text
                    reason = self.reason_of(ship)
                    if reason != entry[4]:
                        self.set_text(entry[3], reason)
                        entry[4] = reason
            except Exception as error:
                self.hp_live = False
                self.emit([_sw_item('ui.hp', _sw_error_name(error))])

        def poll(self, generation):
            before = self.owner.state
            try:
                state = self.owner.sm.RemoteSvc(SVC).GetState()
            except Exception as error:
                self.emit([_sw_item('ui.poll', _sw_error_name(error))])
                return
            if self.alive(generation) and self.owner.take_state(state):
                self.owner.cargo_state(before, False)
                self.state_changed(before)

        def layout(self, snapshot):
            s = snapshot if isinstance(snapshot, dict) else {}
            ships = self.ships(s)
            sets = _sw_wing_sets(s)
            return ([_sw_row_id(ship) for ship in ships], any([self.drones_of(ship) for ship in ships]),
                    any([self.engage_of(ship) for ship in ships]), list(s.get('verbs') or ()), self.formation_of(s),
                    self.button_colors_on(s), s.get('cargo') is True, s.get('dps') is True, sets,
                    sets and sets[0] and s.get('limit'),
                    self.hp_live or [(ship.get('targetName'), ship.get('refusal')) for ship in ships])

        def active_key(self, ship, snapshot):
            codes = self.active_of(ship, snapshot)
            if codes is None:
                return None
            return self.active_text(codes, self.active_chars(snapshot))

        def state_changed(self, before):
            if self.render_pending or self.body is None:
                return
            state = self.owner.state
            try:
                if self.layout(state) == self.drawn_layout:
                    self.update_rows(state)
                    if self.layout(state) == self.drawn_layout:
                        return
            except Exception as error:
                self.emit([_sw_item('ui.rows', _sw_error_name(error))])
            self.request_render()

        def toggle(self, ship_id, redraw):
            try:
                if ship_id in self.selected:
                    self.selected.discard(ship_id)
                else:
                    self.selected.add(ship_id)
                if redraw:
                    self.request_render()
            except Exception as error:
                self.emit([_sw_item('ui.select', _sw_error_name(error))])

        def toggle_all(self):
            try:
                ids = set([_sw_int(ship.get('shipItemID')) for ship in self.ships(self.owner.state)])
                if ids and ids <= self.selected:
                    self.selected = set()
                else:
                    self.selected = ids
                self.request_render()
            except Exception as error:
                self.emit([_sw_item('ui.select', _sw_error_name(error))])

        def set_note(self, note):
            self.note = note
            if self.header_label is not None:
                self.drawn_header = self.header_text(self.owner.state)
                self.set_text(self.header_label, self.drawn_header)

        def click(self, verb, ids):
            try:
                if self.busy:
                    self.set_note(_sw_f('busy'))
                    return
                wanted = [ship_id for ship_id in ids if verb in self.row_verbs(self.ship_of(ship_id))]
                if not wanted:
                    self.set_note(_sw_f('nothing'))
                    return
                if _sw_board_many(verb, wanted):
                    self.set_note(_sw_words('BOARD_ONE', _SW_REASON_TEXT))
                    return
                cap = self.ui_value(self.owner.state, 'maxShips', 0)
                rest = 0
                if cap > 0 and len(wanted) > cap:
                    rest = len(wanted) - cap
                    wanted = wanted[:cap]
                self.busy = True
                self.set_note('%s...' % self.verb_label(verb))
                _sw_uthread.new(self.command, verb, wanted, self.generation, rest)
            except Exception as error:
                self.busy = False
                self.emit([_sw_item('ui.cmd', _sw_error_name(error))])

        def target_id(self):
            try:
                found = _sw_int(self.owner.sm.GetService('target').GetActiveTargetID())
                return found if found > 0 else None
            except Exception as error:
                self.emit([_sw_item('ui.target', _sw_error_name(error))])
                return None

        def command(self, verb, ids, generation, rest=0):
            try:
                target = None
                if verb in _SW_TARGET_VERBS:
                    target = self.target_id()
                result = self.owner.sm.RemoteSvc(SVC).Command(list(ids), verb, target)
                if generation == self.generation:
                    self.take_result(result)
                    if rest > 0:
                        more = _sw_f('notSent', count=rest)
                        self.note = '%s, %s' % (self.note, more) if self.note else more
            except Exception as error:
                self.emit([_sw_item('ui.cmd', _sw_error_name(error))])
            if generation == self.generation:
                self.busy = False
                self.request_render()

        def mode_click(self, kind, ids):
            try:
                if self.busy:
                    self.set_note(_sw_f('busy'))
                    return
                modes = [self.mode_of(kind, self.ship_of(ship_id)) for ship_id in ids]
                wanted = [ship_id for ship_id, mode in zip(ids, modes) if mode is not None]
                if not wanted:
                    self.set_note(_sw_f('nothing'))
                    return
                on = 'auto' if kind == 'drones' else 'on'
                mode = 'off' if on in modes else on
                cap = self.ui_value(self.owner.state, 'maxShips', 0)
                rest = 0
                if cap > 0 and len(wanted) > cap:
                    rest = len(wanted) - cap
                    wanted = wanted[:cap]
                self.busy = True
                self.set_note('%s...' % _SW_BUTTON_HINTS[kind + '.' + mode])
                _sw_uthread.new(self.set_mode, kind, mode, wanted, self.generation, rest)
            except Exception as error:
                self.busy = False
                self.emit([_sw_item('ui.' + kind, _sw_error_name(error))])

        def set_mode(self, kind, mode, ids, generation, rest=0):
            try:
                if kind == 'drones':
                    result = self.owner.sm.RemoteSvc(SVC).SetDrones(list(ids), mode)
                else:
                    result = self.owner.sm.RemoteSvc(SVC).SetEngage(list(ids), mode)
                if generation == self.generation:
                    if isinstance(result, dict):
                        self.take_result(result)
                        if rest > 0:
                            more = _sw_f('notSent', count=rest)
                            self.note = '%s, %s' % (self.note, more) if self.note else more
                    else:
                        raise NoClass()
            except Exception as error:
                if generation == self.generation:
                    setattr(self, kind + '_ok', False)
                    self.note = ''
                self.emit([_sw_item('ui.' + kind, 'Absent' if isinstance(error, NoClass) else _sw_error_name(error))])
            if generation == self.generation:
                self.busy = False
                self.request_render()

        def take_result(self, result):
            if not isinstance(result, dict) or result.get('v') != WIRE:
                self.emit([_sw_item('ui.wire', 'Mismatch')])
                return
            now = _sw_now()
            seen = False
            for entry in result.get('results') or ():
                if not isinstance(entry, dict):
                    continue
                seen = True
                ship_id = _sw_int(entry.get('shipItemID'))
                if entry.get('ok'):
                    self.reasons.pop(ship_id, None)
                else:
                    self.reasons[ship_id] = ('%s' % (entry.get('reason') or 'REFUSED'), now)
            if result.get('ok') is False and not seen:
                self.note = _sw_words(result.get('reason') or 'REFUSED', _SW_REASON_TEXT)
            else:
                self.note = ''

        def close(self, where):
            win = self.win
            cls = self.cls
            self.generation += 1
            self.win = None
            self.body = None
            self.rows = {}
            self.header_label = None
            self.render_pending = False
            self.busy = False
            if win is None or where == 'player':
                return
            try:
                win.Close()
            except Exception as error:
                items = [_sw_item('ui.close', _sw_error_name(error))]
                try:
                    closer = getattr(cls, 'CloseByID', None)
                    if closer is not None:
                        closer(windowID=self.window_id)
                except Exception:
                    pass
                self.emit(items)

    class _ShipWingCargoWindow(_ShipWingWindow):
        window_id = CARGO_WINDOW_ID
        caption = CARGO_CAPTION
        tag = 'ui.cargo'

        def __init__(self, owner):
            _ShipWingWindow.__init__(self, owner)
            self.fetching = False
            self.fetched_at = 0
            self.fetch_generation = None
            self.cargo_fold = {}
            self.cargo_all = set()
            self.drawn = None
            self.again = False
            self.trailing = False
            self.holder = None
            self.scroll_ok = True
            self.collect_until = 0
            self.waited = 0
            self.open_ok = True
            self.open_api = None

        def forget(self):
            self.waited = 0
            self.cargo_data = None
            self.cargo_to = 0
            self.cargo_fold = {}
            self.cargo_all = set()
            self.note = ''
            self.drawn = None

        def close(self, where):
            _ShipWingWindow.close(self, where)
            self.drawn = None
            self.again = False
            self.trailing = False
            self.holder = None
            self.collect_until = 0

        def signature(self):
            data = self.cargo_data if isinstance(self.cargo_data, dict) else None
            frozen = None if data is None else _sw_frozen([data.get('ships'), data.get('truncated'),
                                                           data.get('hostShipID'), data.get('collect'),
                                                           data.get('open')])
            return (frozen, self.cargo_to, tuple(sorted(self.cargo_fold.items())), tuple(sorted(self.cargo_all)),
                    self.collect_armed(), self.open_ok)

        def scroll_position(self):
            holder = self.holder
            if holder is None or not self.scroll_ok:
                return None
            try:
                getter = getattr(holder, 'GetPositionVertical', None)
                return getter() if getter is not None else None
            except Exception:
                self.scroll_ok = False
                return None

        def scroll_restore(self, holder, position):
            if position is None or not self.scroll_ok:
                return
            try:
                setter = getattr(holder, 'ScrollToVertical', None)
                if setter is not None:
                    setter(position)
            except Exception:
                self.scroll_ok = False

        def hook_close(self, win, generation):
            callback = lambda *a, **k: self.closed_by_player(generation)
            try:
                signal = getattr(win, 'on_close', None)
                if signal is not None and hasattr(signal, 'connect'):
                    signal.connect(callback)
                    return True
                for name in ('OnClose', '_OnClose'):
                    original = getattr(win, name, None)
                    if callable(original):
                        setattr(win, name, self.close_wrapper(original, callback))
                        return True
            except Exception as error:
                self.emit([_sw_item('ui.cargo', 'hook.' + _sw_error_name(error))])
            return False

        def close_wrapper(self, original, callback):
            def wrapped(*a, **k):
                try:
                    return original(*a, **k)
                finally:
                    try:
                        callback()
                    except Exception:
                        pass
            return wrapped

        def closed_by_player(self, generation):
            if generation != self.generation or self.win is None:
                return
            self.close('player')
            self.owner.window.request_render()

        def watch(self):
            if self.is_open() and self.player_closed():
                self.close('player')
                self.owner.window.request_render()

        def cargo_on(self, snapshot):
            return isinstance(snapshot, dict) and snapshot.get('cargo') is True and self.cargo_ok

        enabled = cargo_on

        def header_text(self, snapshot):
            return self.note or _sw_f('cargoHead')

        def toggle(self):
            try:
                if self.is_open() and not self.player_closed():
                    self.close('toggle')
                else:
                    self.close('player')
                    _sw_uthread.new(self.show, self.owner.generation)
                self.owner.window.request_render()
            except Exception as error:
                self.emit([_sw_item('ui.cargo', 'toggle.' + _sw_error_name(error))])

        def show(self, owner_generation):
            items = []
            self.collect = items
            try:
                try:
                    if not self.owner.current() or owner_generation != self.owner.generation:
                        return
                    if not self.enabled(self.owner.state):
                        return
                    self.close('reopen')
                    self.note = ''
                    self.waited = 0
                    elapsed = _sw_now() - self.fetched_at
                    if elapsed < 0 or elapsed > _SW_CARGO_STALE_MS:
                        self.fetching = False
                    self.step = 'open'
                    variant, cls = _sw_pick(_SW_WINDOW_CLASSES)
                    if cls is None:
                        raise NoClass()
                    self.cls = cls
                    self.close_existing(cls, items)
                    self.win = self.create(cls)
                    self.hook_close(self.win, self.generation)
                    self.step = 'parent'
                    parent, where = self.find_parent(self.win)
                    self.const = _sw_uiconst()
                    self.body = self.make('cont', _SW_CONT_CLASSES)(parent=parent, align=self.const.TOALL)
                    self.build(self.owner.state)
                    items.append(_sw_item(self.tag + '.win', None))
                    self.cargo_refresh()
                except Exception as error:
                    items.append(_sw_item(self.tag + '.win', '%s.%s' % (self.step, _sw_error_name(error))))
                    self.close('build')
            finally:
                self.collect = None
            self.emit(items)
            self.owner.window.request_render()

        def build(self, snapshot):
            self.step = 'header'
            const = self.const
            position = self.scroll_position()
            self.holder = None
            self.flush(self.body)
            self.header_label = None
            cont = self.make('cont', _SW_CONT_CLASSES)
            button = self.make('button', _SW_BUTTON_CLASSES)
            label = self.make('label', _SW_LABEL_CLASSES)
            header = self.place(cont, {'clipChildren': True}, parent=self.body, align=const.TOTOP,
                                height=_SW_LINE_HEIGHT)
            self.header_label = label(parent=header, text=self.header_text(snapshot), align=const.TOLEFT)
            specs = [(_sw_f('refresh'), lambda *a, **k: self.cargo_refresh(), None)]
            if self.collect_shown():
                label_text = _sw_f('collectArmed') if self.collect_armed() else _sw_f('collect')
                specs.insert(0, (label_text, lambda *a, **k: self.cargo_collect(), _SW_BUTTON_HINTS['cargo.collect']))
            if self.cargo_ships():
                specs.insert(0, (_sw_f('to', name=self.cargo_name(self.cargo_to)), lambda *a, **k: self.cargo_cycle(),
                                 None))
            line = self.place(cont, {'padTop': _SW_BUTTON_GAP, 'padBottom': _SW_GAP, 'clipChildren': True},
                              parent=self.body, align=const.TOTOP, height=_SW_BUTTON_HEIGHT)
            made = [self.with_hint(self.place(button, {'padRight': _SW_BUTTON_GAP}, parent=line, label=text, func=func,
                                              align=const.TOLEFT), hint) for text, func, hint in specs]
            self.fit(line, made, _SW_BUTTON_HEIGHT)
            self.step = 'rows'
            holder = self.add_holder()
            self.rows_of(holder, label)
            self.holder = holder
            self.scroll_restore(holder, position)
            self.drawn = self.signature()

        def rows_of(self, holder, label):
            if isinstance(self.cargo_data, dict):
                self.add_cargo_rows(holder)
            else:
                label(parent=holder, text=_sw_f('loading'), align=self.const.TOTOP)

        def render(self, generation):
            self.render_pending = False
            if not self.alive(generation):
                return
            if self.player_closed():
                self.close('player')
                self.owner.window.request_render()
                return
            try:
                if self.cargo_ok and self.drawn is not None and self.drawn == self.signature():
                    self.set_note(self.note)
                    return
                self.build(self.owner.state)
                if not self.cargo_ok:
                    self.close('rows')
                    self.owner.window.request_render()
            except Exception as error:
                self.emit([_sw_item(self.tag + '.render', '%s.%s' % (self.step, _sw_error_name(error)))])
                self.close('render')
                self.owner.window.request_render()

        def cargo_poll_ms(self):
            return self.ui_value(self.owner.state, 'cargoPollMs', 0)

        def cargo_tick(self, step):
            poll = self.cargo_poll_ms()
            if poll <= 0 or not self.is_open():
                self.waited = 0
                return
            self.waited += step
            if self.waited >= poll:
                self.waited = 0
                self.cargo_refresh()

        def state_changed(self, before, pushed=True):
            if not self.is_open():
                return
            if not self.enabled(self.owner.state):
                self.close('off')
                self.owner.window.request_render()
                return
            if self.player_closed():
                self.close('player')
                self.owner.window.request_render()
                return
            if not pushed and self.cargo_poll_ms() > 0:
                return
            gap = min(_SW_CARGO_REFETCH_MS - (_sw_now() - self.fetched_at), _SW_CARGO_REFETCH_MS)
            if gap <= 0:
                self.cargo_refresh()
            elif not self.trailing:
                self.trailing = True
                _sw_uthread.new(self.trail, self.generation, gap)

        def trail(self, generation, wait):
            try:
                _sw_blue.pyos.synchro.SleepWallclock(wait)
            except Exception:
                pass
            if generation != self.generation:
                return
            self.trailing = False
            self.cargo_refresh()

        def cargo_ships(self):
            data = self.cargo_data if isinstance(self.cargo_data, dict) else {}
            return [ship for ship in (data.get('ships') or ()) if isinstance(ship, dict)]

        def cargo_name(self, ship_id):
            for ship in self.cargo_ships():
                if _sw_int(ship.get('shipItemID')) == ship_id:
                    return _sw_short(ship.get('name') or '?', _SW_TARGET_CHARS)
            return '?'

        def ship_holds(self, ship):
            return [hold for hold in (ship.get('holds') or ()) if isinstance(hold, dict)]

        def hold_stacks(self, hold):
            listed = len([i for i in (hold.get('items') or ()) if isinstance(i, dict)])
            return max(_sw_int(hold.get('stacks')), listed + max(0, _sw_int(hold.get('more'))))

        def section_text(self, ship, open_):
            holds = self.ship_holds(ship)
            text = '%s %s' % ('[-]' if open_ else '[+]', _sw_short(ship.get('name') or '?', _SW_NAME_CHARS))
            if holds:
                stacks = sum([self.hold_stacks(hold) for hold in holds])
                used = sum([_sw_int(hold.get('used')) for hold in holds])
                cap = sum([_sw_int(hold.get('cap')) for hold in holds])
                text = _sw_f('section', name=text, stacks=stacks, used=used, cap=cap)
            return text

        def section_open(self, ship_id):
            if ship_id in self.cargo_fold:
                return self.cargo_fold[ship_id]
            return ship_id == _sw_int((self.cargo_data or {}).get('hostShipID'))

        def section_handler(self, ship_id):
            return lambda *a, **k: self.section_toggle(ship_id)

        def all_rows_handler(self, ship_id):
            return lambda *a, **k: self.section_all(ship_id)

        def section_toggle(self, ship_id):
            try:
                self.cargo_fold[ship_id] = not self.section_open(ship_id)
                self.request_render()
            except Exception as error:
                self.emit([_sw_item('ui.cargo', 'fold.' + _sw_error_name(error))])

        def section_all(self, ship_id):
            try:
                self.cargo_all.add(ship_id)
                self.request_render()
            except Exception as error:
                self.emit([_sw_item('ui.cargo', 'all.' + _sw_error_name(error))])

        def forget_gone(self):
            ids = set([_sw_int(ship.get('shipItemID')) for ship in self.cargo_ships()])
            for ship_id in list(self.cargo_fold.keys()):
                if ship_id not in ids:
                    del self.cargo_fold[ship_id]
            self.cargo_all = self.cargo_all & ids

        def add_cargo_rows(self, holder):
            try:
                const = self.const
                cont = self.make('cont', _SW_CONT_CLASSES)
                button = self.make('button', _SW_BUTTON_CLASSES)
                label = self.make('label', _SW_LABEL_CLASSES)
                for ship in self.cargo_ships():
                    ship_id = _sw_int(ship.get('shipItemID'))
                    open_ = self.section_open(ship_id)
                    head = self.place(cont, {'padTop': _SW_BUTTON_GAP, 'clipChildren': True}, parent=holder,
                                      align=const.TOTOP, height=_SW_BUTTON_HEIGHT)
                    made = []
                    if self.open_on(ship):
                        made.append(self.with_hint(self.place(button, {'padLeft': _SW_BUTTON_GAP}, parent=head,
                                                              label=_sw_f('openHold'), func=self.open_handler(ship_id),
                                                              align=const.TORIGHT), _SW_BUTTON_HINTS['cargo.open']))
                    toggle = self.place(button, None, parent=head, label=self.section_text(ship, open_),
                                        func=self.section_handler(ship_id), align=const.TOLEFT)
                    self.fit(head, [toggle] + made, _SW_BUTTON_HEIGHT)
                    if not open_:
                        continue
                    cap = None if ship_id in self.cargo_all else _SW_CARGO_SECTION_ROWS
                    shown = 0
                    hidden = 0
                    for hold in self.ship_holds(ship):
                        items = [item for item in (hold.get('items') or ()) if isinstance(item, dict)]
                        if cap is not None and shown >= cap:
                            hidden += len(items) + max(0, _sw_int(hold.get('more')))
                            continue
                        kind = _SW_CARGO_KINDS.get(hold.get('kind'), '%s' % hold.get('kind'))
                        label(parent=holder, text='  %s %d/%d m3' % (kind, _sw_int(hold.get('used')),
                                                                     _sw_int(hold.get('cap'))), align=const.TOTOP)
                        for item in items:
                            if cap is not None and shown >= cap:
                                hidden += 1
                                continue
                            shown += 1
                            line = self.place(cont, {'clipChildren': True}, parent=holder, align=const.TOTOP,
                                              height=_SW_LINE_HEIGHT)
                            made = []
                            if ship_id != self.cargo_to:
                                func = self.cargo_handler(_sw_int(item.get('itemID')))
                                made.append(self.with_hint(self.place(button, {'padLeft': _SW_BUTTON_GAP},
                                                                      parent=line, label=_SW_CARGO_MOVE_LABEL,
                                                                      func=func, align=const.TORIGHT),
                                                           _SW_BUTTON_HINTS['cargo.move']))
                            text = '   %s x%d (%d m3)' % (_sw_short(item.get('name') or '?', _SW_CARGO_CHARS),
                                                         _sw_int(item.get('qty')), _sw_int(item.get('m3')))
                            label(parent=line, text=text, align=const.TOLEFT)
                            self.fit(line, made, _SW_LINE_HEIGHT)
                        unlisted = max(0, _sw_int(hold.get('more')))
                        if unlisted > 0:
                            label(parent=holder, text='   ' + _sw_f('moreStacks', count=unlisted), align=const.TOTOP)
                    if hidden > 0:
                        line = self.place(cont, {'clipChildren': True}, parent=holder, align=const.TOTOP,
                                          height=_SW_LINE_HEIGHT)
                        made = [self.place(button, {'padLeft': _SW_BUTTON_GAP}, parent=line, label=_sw_f('showAll'),
                                           func=self.all_rows_handler(ship_id), align=const.TORIGHT)]
                        label(parent=line, text='   ' + _sw_f('hidden', count=hidden), align=const.TOLEFT)
                        self.fit(line, made, _SW_LINE_HEIGHT)
            except Exception as error:
                self.cargo_ok = False
                self.emit([_sw_item('ui.cargo', 'rows.' + _sw_error_name(error))])

        def cargo_handler(self, item_id):
            return lambda *a, **k: self.cargo_move(item_id)

        def open_fn(self):
            if self.open_api is None:
                self.open_api = [_sw_pick(_SW_OPEN_CARGO)[1]]
            return self.open_api[0]

        def open_on(self, ship):
            data = self.cargo_data if isinstance(self.cargo_data, dict) else {}
            ship_id = _sw_int(ship.get('shipItemID'))
            return (data.get('open') is True and ship.get('host') is not True and ship_id > 0
                    and ship_id != _sw_int(data.get('hostShipID')) and self.open_ok and self.open_fn() is not None)

        def open_handler(self, ship_id):
            return lambda *a, **k: _sw_uthread.new(self.open_hold, ship_id, self.generation)

        def open_hold(self, ship_id, generation):
            if generation != self.generation:
                return
            try:
                self.open_fn()((_SW_CARGO_INV, ship_id))
            except Exception as error:
                self.emit([_sw_item('ui.cargo', 'open.' + _sw_error_name(error))])
                if isinstance(error, (AttributeError, TypeError, ImportError)):
                    self.open_ok = False
                    self.request_render()

        def cargo_refresh(self):
            if not self.is_open():
                return
            if self.fetching:
                self.again = True
                return
            self.fetching = True
            self.fetched_at = _sw_now()
            self.waited = 0
            self.fetch_generation = self.generation
            _sw_uthread.new(self.fetch, self.generation)

        def cargo_cycle(self):
            try:
                ids = [_sw_int(ship.get('shipItemID')) for ship in self.cargo_ships()]
                if ids:
                    self.cargo_to = _sw_next(ids, self.cargo_to)
                self.request_render()
            except Exception as error:
                self.emit([_sw_item('ui.cargo', 'cycle.' + _sw_error_name(error))])

        def fetch_cargo(self, generation):
            try:
                result = self.owner.sm.RemoteSvc(SVC).GetCargo()
                if generation == self.generation:
                    if not isinstance(result, dict):
                        self.cargo_ok = False
                        self.emit([_sw_item('ui.cargo', 'Absent')])
                    elif result.get('v') != WIRE:
                        self.emit([_sw_item('ui.wire', 'Mismatch')])
                    elif result.get('ok'):
                        self.cargo_data = result
                        self.forget_gone()
                        ids = [_sw_int(ship.get('shipItemID')) for ship in self.cargo_ships()]
                        if self.cargo_to not in ids:
                            self.cargo_to = _sw_int(result.get('hostShipID'))
                    else:
                        self.cargo_data = None
                        self.note = _sw_words(result.get('reason') or 'REFUSED', _SW_REASON_TEXT)
            except Exception as error:
                if generation == self.generation:
                    self.cargo_ok = False
                self.emit([_sw_item('ui.cargo', _sw_error_name(error))])
            self.fetched(generation, self.cargo_ok)

        fetch = fetch_cargo

        def fetched(self, generation, ok):
            if generation == self.generation:
                self.fetching = False
                if ok:
                    self.request_render()
                    if self.again:
                        self.again = False
                        self.cargo_refresh()
                else:
                    self.close('failed')
                    self.owner.window.request_render()
            elif self.fetching and self.fetch_generation == generation:
                self.fetching = False
                if self.again:
                    self.again = False
                    self.cargo_refresh()

        def cargo_move(self, item_id):
            try:
                if self.busy:
                    self.set_note(_sw_f('busy'))
                    return
                if not self.cargo_to or not item_id:
                    self.set_note(_sw_f('nothing'))
                    return
                self.busy = True
                self.set_note('Move...')
                _sw_uthread.new(self.move_cargo, item_id, self.cargo_to, self.generation)
            except Exception as error:
                self.busy = False
                self.emit([_sw_item('ui.cargo', 'click.' + _sw_error_name(error))])

        def move_cargo(self, item_id, target, generation):
            try:
                result = self.owner.sm.RemoteSvc(SVC).MoveCargo([item_id], target, None, None)
                if generation == self.generation:
                    if isinstance(result, dict) and result.get('v') == WIRE:
                        if result.get('ok'):
                            self.note = 'moved %d' % _sw_int(result.get('movedQty'))
                        else:
                            self.note = _sw_words(result.get('reason') or 'REFUSED', _SW_REASON_TEXT)
                    else:
                        self.emit([_sw_item('ui.cargo', 'move.Absent')])
            except Exception as error:
                self.emit([_sw_item('ui.cargo', 'move.' + _sw_error_name(error))])
            self.after_rpc(generation)

        def after_rpc(self, generation):
            if generation == self.generation:
                self.busy = False
                if self.fetching:
                    self.again = True
                    return
                self.fetching = True
                self.fetch_generation = generation
                self.fetched_at = _sw_now()
                self.waited = 0
                self.fetch_cargo(generation)

        def collect_shown(self):
            data = self.cargo_data if isinstance(self.cargo_data, dict) else {}
            return data.get('collect') is True and any([ship.get('host') is not True for ship in self.cargo_ships()])

        def collect_armed(self):
            return getattr(self, 'collect_until', 0) > _sw_now()

        def cargo_collect(self):
            try:
                if self.busy:
                    self.set_note(_sw_f('busy'))
                    return
                data = self.cargo_data if isinstance(self.cargo_data, dict) else {}
                confirm = max(0, _sw_int(data.get('collectConfirmMs')))
                if confirm > 0 and not self.collect_armed():
                    self.collect_until = _sw_now() + confirm
                    self.set_note(_sw_f('confirm'))
                    self.request_render()
                    _sw_uthread.new(self.collect_disarm, self.generation, confirm)
                    return
                self.collect_until = 0
                self.busy = True
                self.set_note('%s...' % _sw_f('collect'))
                self.request_render()
                _sw_uthread.new(self.collect_cargo, self.generation)
            except Exception as error:
                self.busy = False
                self.emit([_sw_item('ui.cargo', 'collect.' + _sw_error_name(error))])

        def collect_disarm(self, generation, wait):
            try:
                _sw_blue.pyos.synchro.SleepWallclock(wait)
            except Exception:
                pass
            if generation == self.generation:
                self.request_render()

        def collect_cargo(self, generation):
            try:
                result = self.owner.sm.RemoteSvc(SVC).CollectCargo(None)
                if generation == self.generation:
                    if isinstance(result, dict) and result.get('v') == WIRE:
                        if result.get('ok'):
                            self.note = _sw_f('collected', stacks=_sw_int(result.get('movedStacks')),
                                              m3=_sw_int(result.get('movedM3')))
                            pending = _sw_int(result.get('pendingStacks'))
                            again = result.get('stop') in ('LIMIT', 'BUDGET') and pending > 0
                            if pending > 0 and not again:
                                self.note += ', ' + _sw_f('left', count=pending)
                            if _sw_int(result.get('noRoom')) > 0:
                                self.note += ', ' + _sw_f('noRoom', count=_sw_int(result.get('noRoom')))
                            if _sw_int(result.get('typeNotAllowed')) > 0:
                                self.note += ', ' + _sw_f('noHold', count=_sw_int(result.get('typeNotAllowed')))
                            if _sw_int(result.get('moveFailed')) > 0:
                                self.note += ', ' + _sw_f('refusedBy', count=_sw_int(result.get('moveFailed')))
                            if result.get('stop') == 'HOST_FULL':
                                self.note += ', ' + _sw_f('full')
                            if again:
                                wait = (max(0, _sw_int(result.get('againMs'))) + 999) // 1000
                                if wait > 0:
                                    self.note += ', ' + _sw_f('againIn', count=pending, seconds=wait)
                                else:
                                    self.note += ', ' + _sw_f('again', count=pending)
                        else:
                            self.note = _sw_words(result.get('reason') or 'REFUSED', _SW_REASON_TEXT)
                    else:
                        self.emit([_sw_item('ui.cargo', 'collect.Absent')])
            except Exception as error:
                self.emit([_sw_item('ui.cargo', 'collect.' + _sw_error_name(error))])
            self.after_rpc(generation)

    class _ShipWingDpsWindow(_ShipWingCargoWindow):
        window_id = DPS_WINDOW_ID
        caption = DPS_CAPTION
        tag = 'ui.dps'

        def __init__(self, owner):
            _ShipWingCargoWindow.__init__(self, owner)
            self.dps_ok = True
            self.forget()

        def forget(self):
            _ShipWingCargoWindow.forget(self)
            self.dps_data = None
            self.retries = 0
            self.seen = None

        def close(self, where):
            _ShipWingCargoWindow.close(self, where)
            self.retries = 0

        def enabled(self, snapshot):
            return isinstance(snapshot, dict) and snapshot.get('dps') is True and self.dps_ok

        def signature(self):
            return _sw_frozen(self.dps_data)

        def header_text(self, snapshot):
            return self.note or _sw_f('dpsHead')

        def rows_key(self):
            return [(_sw_int(ship.get('shipItemID')), ship.get('state')) for ship in self.ships(self.owner.state)]

        def state_changed(self, before, pushed=True):
            if self.rows_key() != self.seen or not self.enabled(self.owner.state):
                self.retries = 0
                _ShipWingCargoWindow.state_changed(self, before)

        def rows_of(self, holder, label):
            data = self.dps_data
            if not isinstance(data, dict):
                label(parent=holder, text=_sw_f('loading'), align=self.const.TOTOP)
                return
            lines = []
            for ship in [ship for ship in (data.get('ships') or ()) if isinstance(ship, dict)]:
                w = _sw_dps_list(ship.get('w'))
                d = _sw_dps_list(ship.get('d'))
                off = ship.get('doff') is True
                kept = w if off else [a + b for a, b in zip(w, d)]
                drones = _sw_f('dpsDrones', n=_sw_int(ship.get('dn')), max=_sw_int(ship.get('dmax')), v=_sw_dps(d))
                if off:
                    drones += ' ' + _sw_f('dpsOff')
                text = '%s (%s): %s, %s, %s' % (_sw_short(ship.get('name') or '?', _SW_TARGET_CHARS),
                                                _sw_short(ship.get('typeName') or '?', _SW_TARGET_CHARS),
                                                _sw_f('dpsWeapons', v=_sw_dps(w)), drones,
                                                _sw_f('dpsTotal', v=_sw_dps(kept)))
                if _sw_int(ship.get('noAmmo')) > 0:
                    text += ', ' + _sw_f('dpsNoAmmo')
                lines += [text, '   ' + _sw_dps_types(kept)]
            total = data.get('total') if isinstance(data.get('total'), dict) else {}
            for key, name in (('space', 'dpsSpace'), ('all', 'dpsAll')):
                values = _sw_dps_list(total.get(key))
                lines.append('%s  %s' % (_sw_f(name, v=_sw_dps(values)), _sw_dps_types(values)))
            for text in lines:
                label(parent=holder, text=text, align=self.const.TOTOP)

        def fetch(self, generation):
            self.seen = self.rows_key()
            try:
                result = self.owner.sm.RemoteSvc(SVC).GetDps()
                if generation == self.generation:
                    if not isinstance(result, dict):
                        self.dps_ok = False
                        self.emit([_sw_item('ui.dps', 'Absent')])
                    elif result.get('v') != WIRE:
                        self.emit([_sw_item('ui.wire', 'Mismatch')])
                    elif result.get('ok'):
                        self.dps_data = result
                        self.note = ''
                        self.retry(result)
                    else:
                        self.dps_data = None
                        self.note = _sw_words(result.get('reason') or 'REFUSED', _SW_REASON_TEXT)
            except Exception as error:
                if generation == self.generation:
                    self.dps_ok = False
                self.emit([_sw_item('ui.dps', _sw_error_name(error))])
            self.fetched(generation, self.dps_ok)

        def retry(self, result):
            if _sw_int(result.get('pending')) <= 0:
                self.retries = 0
            elif self.retries < _SW_DPS_RETRIES and not self.trailing:
                self.retries += 1
                self.trailing = True
                wait = max(_sw_int(result.get('retryMs')), _SW_CARGO_REFETCH_MS)
                _sw_uthread.new(self.trail, self.generation, wait)

    class _ShipWingClient(object):
        __notifyevents__ = [NOTIFY_STATE, NOTIFY_OPEN, 'OnSessionChanged', 'OnDisconnect']

        def __init__(self, context):
            self.context = context
            self.active = True
            self.client_no = 0
            self.sm = None
            self.session = None
            self.character = None
            self.registered = []
            self.state = None
            self.generation = 0
            self.reported = set()
            self.reported_generation = 0
            self.window = _ShipWingWindow(self)
            self.cargo = _ShipWingCargoWindow(self)
            self.dps = _ShipWingDpsWindow(self)
            self.cards = _ShipWingCards(self)
            self.intro_sent = False
            self.place = None
            self.timings = {}
            self.timed_at = _sw_now()

        def lookup(self, name):
            return self.context.get(name, getattr(_sw_builtins, name, None))

        def current(self):
            return self.active and getattr(_sw_builtins, _SW_KEY, None) is self

        def client_build(self):
            try:
                return int(getattr(self.lookup('boot'), 'build', 0))
            except Exception:
                return 0

        def dispose(self):
            self.active = False
            try:
                self.window.close('dispose')
            except Exception:
                pass
            self.close_cargo('dispose')
            try:
                self.cards.close_row('dispose')
            except Exception:
                pass
            self.generation += 1
            self.state = None
            for event in self.registered:
                try:
                    self.sm.UnregisterForNotifyEvent(self, event)
                except Exception:
                    pass
            self.registered = []

        def close_cargo(self, where):
            try:
                self.cargo.close(where)
            except Exception:
                pass
            try:
                self.dps.close(where)
            except Exception:
                pass
            if where in ('session', 'dispose'):
                try:
                    self.cargo.forget()
                    self.dps.forget()
                except Exception:
                    pass

        def cargo_watch(self):
            try:
                self.cargo.watch()
            except Exception as error:
                self.report([_sw_item('ui.cargo.state', _sw_error_name(error))])
            try:
                self.dps.watch()
            except Exception as error:
                self.report([_sw_item('ui.dps.state', _sw_error_name(error))])

        def cargo_state(self, previous, pushed=True):
            try:
                self.cargo.state_changed(previous, pushed)
            except Exception as error:
                self.report([_sw_item('ui.cargo.state', _sw_error_name(error))])
            try:
                self.dps.state_changed(previous, pushed)
            except Exception as error:
                self.report([_sw_item('ui.dps.state', _sw_error_name(error))])

        def cargo_tick(self, step):
            try:
                self.cargo.cargo_tick(step)
            except Exception as error:
                self.report([_sw_item('ui.cargo.state', _sw_error_name(error))])

        def report(self, items):
            sm = self.sm
            if sm is None:
                return
            if self.reported_generation != self.generation:
                self.reported_generation = self.generation
                self.reported = set()
            fresh = []
            for item in items:
                if item in self.reported or len(self.reported) >= _SW_MAX_REPORTED:
                    continue
                self.reported.add(item)
                fresh.append(item)
            if not fresh:
                return
            def send():
                try:
                    sm.RemoteSvc(SVC).Report(PROTO, self.client_no, fresh[:MAX_REPORT_ITEMS])
                except Exception:
                    pass
            try:
                _sw_uthread.new(send)
            except Exception:
                pass

        def perf(self, kind, started):
            spent = max(0.0, _sw_clock() - started)
            count, top, total = self.timings.get(kind, (0, 0.0, 0.0))
            self.timings[kind] = (count + 1, max(top, spent), total + spent)

        def perf_flush(self):
            age = _sw_now() - self.timed_at
            if 0 <= age < _SW_PERF_SEND_MS:
                return
            self.timed_at += age
            timings, self.timings = self.timings, {}
            if timings and self.sm is not None:
                _sw_uthread.new(self.perf_send, ['pf.periodS=%d' % (abs(age) // 1000)] + [
                    'pf.%s=n%d:max%.1f:sum%.1f' % ((kind,) + timings[kind]) for kind in sorted(timings)])

        def perf_send(self, items):
            try:
                self.sm.RemoteSvc(SVC).Report(PROTO, self.client_no, items)
            except Exception:
                pass

        def fail(self, error, where='run'):
            name = _sw_error_name(error)
            print('SHIPWING_UI:UNAVAILABLE:%s:%s' % (where, name))
            self.report([_sw_item('ui.fail.' + where, name)])
            self.dispose()

        def handler_error(self, where, error):
            name = _sw_error_name(error)
            print('SHIPWING_UI:ERROR:%s:%s' % (where, name))
            self.report([_sw_item('ui.error.' + where, name)])

        def take_state(self, snapshot, items=None):
            if not isinstance(snapshot, dict) or snapshot.get('ok') is False:
                return False
            if snapshot.get('v') != WIRE:
                if items is None:
                    self.report([_sw_item('ui.wire', 'Mismatch')])
                else:
                    items.append(_sw_item('ui.wire', 'Mismatch'))
                return False
            self.state = snapshot
            self.perf_flush()
            try:
                self.cards.changed()
            except Exception as error:
                self.report([_sw_item('ui.cards', 'state.' + _sw_error_name(error))])
            return True

        def deployed(self):
            if isinstance(self.state, dict):
                return _sw_int(self.state.get('deployed'))
            return 0

        def wait_for_session(self):
            for attempt in range(_SW_WAIT_STEPS):
                if not self.current():
                    return False
                self.sm = self.lookup('sm')
                self.session = self.lookup('session')
                if self.sm is not None and self.session is not None:
                    return True
                _sw_blue.pyos.synchro.SleepWallclock(_SW_WAIT_MS)
            return False

        def run(self):
            try:
                if not self.wait_for_session():
                    print('SHIPWING_UI:UNAVAILABLE:WAIT')
                    self.dispose()
                    return
                build = self.client_build()
                if build not in BUILDS:
                    try:
                        self.sm.RemoteSvc(SVC).Report(PROTO, max(0, build), ['build=0:UNSUPPORTED_BUILD'])
                    except Exception:
                        pass
                    print('SHIPWING_UI:UNSUPPORTED_BUILD')
                    self.dispose()
                    return
                self.client_no = build
                for event in self.__notifyevents__:
                    self.sm.RegisterForNotifyEvent(self, event)
                    self.registered.append(event)
                self.character = getattr(self.session, 'charid', None)
                if self.character:
                    self.connect(self.generation)
                else:
                    print('SHIPWING_UI:WAITING_FOR_CHARACTER')
            except Exception as error:
                self.fail(error, 'run')

        def connect(self, generation):
            try:
                svc = self.sm.RemoteSvc(SVC)
                state = svc.GetState()
                if not self.current() or generation != self.generation:
                    return
                self.take_state(state)
                items = self.probe()
                if not self.current() or generation != self.generation:
                    return
                svc.Report(PROTO, self.client_no, items)
                print('SHIPWING_UI:READY')
                self.connected(generation)
            except Exception as error:
                self.fail(error, 'connect')

        def connected(self, generation):
            self.place = self.place_of()
            ui = self.cards.ui()
            if ui.get('introspect') is True and not self.intro_sent:
                self.intro_sent = True
                _sw_uthread.new(self.introspect, generation)
            if True in [ui.get(key) for key in ('cards', 'spaceMenu', 'neocom')]:
                _sw_uthread.new(self.load_texts, generation)
            self.patches()

        def place_of(self):
            return tuple([getattr(self.session, key, None) for key in _SW_PLACE_KEYS])

        def load_texts(self, generation):
            items = []
            if self.current() and generation == self.generation:
                self.ensure_texts(items)
                self.report(items)

        def patches(self):
            state = _sw_state()
            done = state['patches']
            if done.get('gen') != state['generation']:
                done.clear()
                done['gen'] = state['generation']
            done.pop('neocom', None)
            if not done.get('running'):
                done['running'] = True
                _sw_uthread.new(self.patch_loop, state['generation'], done)
            if not done.get('watch'):
                done['watch'] = True
                _sw_uthread.new(self.neocom_watch, state['generation'])

        def patch_loop(self, gen, done):
            failed = {}
            waited = {}
            try:
                while _sw_state()['generation'] == gen and self.current():
                    left = False
                    for name, patch in (('menu', self.patch_menu), ('neocom', self.patch_neocom),
                                        ('cargoMenu', self.patch_cargo_menu)):
                        if done.get(name):
                            continue
                        try:
                            if patch() is not False:
                                done[name] = True
                                continue
                            waited[name] = waited.get(name, 0) + 1
                            if waited[name] < _SW_PATCH_WAIT_TRIES:
                                left = True
                                continue
                            error = 'NotRunning'
                        except Exception as exc:
                            failed[name] = failed.get(name, 0) + 1
                            if failed[name] < _SW_PATCH_TRIES:
                                left = True
                                continue
                            error = _sw_error_name(exc)
                        done[name] = True
                        self.report([_sw_item('ui.patch.' + name, error)])
                    if not left:
                        return
                    _sw_blue.pyos.synchro.SleepWallclock(_SW_PATCH_RETRY_MS)
            finally:
                done['running'] = False

        def patch_menu(self):
            if self.cards.ui().get('spaceMenu') is not True:
                return True
            cls = _sw_load(*_SW_MENU_SVC)
            if getattr(cls, 'CelestialMenu', None) is None:
                raise NoClass()
            owner = self

            def factory(current):
                def menu(svc, itemID, *args, **kw):
                    return owner.space_menu(current(svc, itemID, *args, **kw), itemID, args, kw)
                return menu
            _sw_wrap(cls, 'CelestialMenu', factory)
            return True

        def cargo_menu_on(self):
            return self.current() and self.cards.ui().get('cargoMenu') is not False

        def patch_cargo_menu(self):
            if self.cards.ui().get('cargoMenu') is False:
                return True
            try:
                funcs = __import__(_SW_HOLD_MENUS[0], fromlist=[_SW_HOLD_MENUS[1]])
                tree = __import__(_SW_INV_TREE[0], fromlist=[_SW_INV_TREE[1]])
                parts = [getattr(funcs, name, None) for name in _SW_HOLD_MENU_PARTS + (_SW_HOLD_MENUS[1],)]
                parts += [getattr(tree, name, None) for name in _SW_INV_TREE_PARTS + (_SW_INV_TREE[1],)]
                error = 'Absent' if None in parts else None
            except Exception as exc:
                error = _sw_error_name(exc)
            if error is not None:
                self.report([_sw_item('inv.cargoMenu', error)])
                return True
            bay = getattr(tree, _SW_INV_TREE[1])
            owner = self

            def children(current):
                def get(node, *args, **kw):
                    return owner.bay_children(node, current(node, *args, **kw), tree)
                return get

            def has(current):
                def get(node, *args, **kw):
                    return current(node, *args, **kw) or len(owner.bay_children(node, [], tree)) > 0
                return get

            def menus(current):
                def get(checker, *args, **kw):
                    return owner.hold_menus(current(checker, *args, **kw), checker, funcs)
                return get
            _sw_wrap(bay, 'GetChildren', children)
            _sw_wrap(bay, 'HasChildren', has)
            _sw_wrap(funcs, _SW_HOLD_MENUS[1], menus)
            self.report([_sw_item('inv.cargoMenu', None)])
            return True

        def bay_children(self, node, result, tree):
            try:
                ctrl = node.invController
                if (not self.cargo_menu_on() or _sw_int(ctrl.itemID) != _sw_int(getattr(self.session, 'shipid', None))
                        or not ctrl.IsPrimed()):
                    return result
                have = set([child.GetID() for child in result])
                made = []
                for item in ctrl.GetItems():
                    if not _sw_bay_ship(item, self.session) or (_SW_CARGO_INV, item.itemID) in have:
                        continue
                    child = tree.TreeDataShip(invType=tree.ContainerType.SHIP_CARGO, itemID=item.itemID,
                                              typeID=item.typeID)
                    child._parent = node
                    made.append(child)
                return list(result) + made
            except Exception as error:
                self.report([_sw_item('ui.cargoMenu', 'tree.' + _sw_error_name(error))])
                return result

        def hold_menus(self, result, checker, funcs):
            try:
                item = getattr(checker, 'item', None)
                if not self.cargo_menu_on() or not _sw_bay_ship(item, self.session) or checker.OfferOpenCargoHold():
                    return result
                ship_id = item.itemID
                entry = funcs.MenuEntryData(funcs.MenuLabel(_SW_HOLD_MENU_LABEL),
                                            lambda: funcs.OpenShipHangarCargo([ship_id]),
                                            texturePath=funcs.eveicon.inventory)
                result.insert(0, entry)
            except Exception as error:
                self.report([_sw_item('ui.cargoMenu', 'menu.' + _sw_error_name(error))])
            return result

        def space_menu(self, result, item_id, args, kw):
            try:
                if self.cards.ui().get('spaceMenu') is not True or not self.current():
                    return result
                entries = self.space_entries(item_id, kw['slimItem'] if 'slimItem' in kw else (
                    args[1] if len(args) > 1 else None))
                if not entries:
                    return result
                into = result if isinstance(result, list) else getattr(result, 'entrylist', None)
                if not isinstance(into, list):
                    self.report([_sw_item('ui.menu.shape', _sw_error_name(result))])
                    return result
                self.report([_sw_item('ui.menu.shape.' + ('list' if into is result else 'entrylist'), None)])
                into.append(None)
                into.append((CAPTION, self.cards.ccp(entries)))
            except Exception as error:
                self.report([_sw_item('ui.menu', _sw_error_name(error))])
            return result

        def space_entries(self, item_id, item):
            if item is None:
                try:
                    item = self.sm.GetService('michelle').GetBallpark().GetInvItem(item_id)
                except Exception:
                    item = None
            names = _sw_int(self.cards.ui().get('menuMaxNames', _SW_MENU_NAMES))
            return _sw_space_menu(item_id, item, self.window.ships(self.state), _sw_state()['selection'],
                                  names)

        def patch_neocom(self):
            state = _sw_state()
            old = state.get('neocom')
            if self.cards.ui().get('neocom') is not True:
                if old is not None:
                    state['neocom'] = None
                    neo = self.sm.GetService('neocom')
                    if old in getattr(neo, '_fixedButtonExtensions', (old,)):
                        neo.UnregisterFixedButtonExtension(old)
                return True
            if not self.sm.IsServiceRunning('neocom'):
                return False
            neo = self.sm.GetService('neocom')
            made = self.neocom_extension()
            if old is not None and old in getattr(neo, '_fixedButtonExtensions', (old,)):
                try:
                    neo.UnregisterFixedButtonExtension(old)
                except Exception as error:
                    self.report([_sw_item('ui.neocom.unregister', _sw_error_name(error))])
            neo.RegisterFixedButtonExtension(made)
            state['neocom'] = made
            if getattr(neo, 'fixedButtonDataRoot', None) is not None:
                try:
                    neo._ReconstructFixedButtonDataRoot()
                except Exception as error:
                    self.report([_sw_item('ui.neocom.rebuild', _sw_error_name(error))])
            return True

        def neocom_lost(self):
            try:
                made = _sw_state().get('neocom')
                if made is None or not self.sm.IsServiceRunning('neocom'):
                    return False
                exts = getattr(self.sm.GetService('neocom'), '_fixedButtonExtensions', None)
                return exts is not None and made not in exts
            except Exception:
                return False

        def neocom_reinstall(self):
            try:
                self.patch_neocom()
            except Exception as error:
                self.report([_sw_item('ui.neocom.reinstall', _sw_error_name(error))])

        def neocom_watch(self, gen):
            while _sw_state()['generation'] == gen and self.current():
                _sw_blue.pyos.synchro.SleepWallclock(_SW_NEO_WATCH_MS)
                if _sw_state()['generation'] == gen and self.current() and self.neocom_lost():
                    self.neocom_reinstall()

        def neocom_extension(self):
            ext, node, button, kind, table = [_sw_neo(key) for key in ('ext', 'btn', 'cls', 'const', 'map')]
            wnd = _sw_wnd_class(_sw_pick(_SW_WINDOW_CLASSES)[1])
            if None in (ext, node, button, kind, table, wnd):
                raise NoClass()
            signals = getattr(__import__(ext.__module__, fromlist=['signals']), 'signals', None)
            if signals is None:
                signals = __import__('signals')
            try:
                signal = signals.Signal(signalName='on_visible_changed')
            except TypeError:
                signal = signals.Signal()
            owner = self

            class ShipWingButton(button):
                def OnClickCommand(self, *args):
                    owner.neocom_click(self, button)

            class ShipWingNode(node):
                def RemoveChildWindow(self, *args):
                    try:
                        for child in list(self.children):
                            child.Remove()
                        self.SetClosed()
                    except Exception as error:
                        owner.report([_sw_item('ui.neocom.close', _sw_error_name(error))])

            class ShipWingExtension(ext):
                sort_priority = _SW_NEO_SORT

                @property
                def is_visible(self):
                    return True

                @property
                def on_visible_changed(self):
                    return signal

                def create_button_data(self, parent):
                    return ShipWingNode(btnType=kind, wndCls=wnd, btnID=_SW_NEO_ID, label=CAPTION,
                                        iconPath=_SW_NEO_ICON, isRemovable=False, isDraggable=False, parent=parent)
            table[_SW_NEO_ID] = ShipWingButton
            return ShipWingExtension()

        def neocom_click(self, control, button):
            try:
                window = self.window
                if window.is_open() and not window.player_closed():
                    try:
                        button.OnClickCommand(control)
                    except Exception:
                        window.close('neocom')
                    return
                _sw_uthread.new(self.pull, self.generation, True)
            except Exception as error:
                self.handler_error('neocom', error)

        def pull(self, generation, show=False):
            try:
                snapshot = self.sm.RemoteSvc(SVC).GetState()
                if not self.current() or generation != self.generation:
                    return
                if show:
                    self.OnShipWingOpen(snapshot)
                else:
                    self.OnShipWingState(snapshot)
            except Exception as error:
                self.report([_sw_item('ui.pull', _sw_error_name(error))])

        def say(self, text):
            try:
                self.lookup('eve').Message('CustomNotify', {'notify': '%s: %s' % (CAPTION, text)})
            except Exception as error:
                self.report([_sw_item('ui.say', _sw_error_name(error))])

        def introspect(self, generation):
            try:
                items = _sw_intro_items()
                if self.current() and generation == self.generation:
                    self.sm.RemoteSvc(SVC).Report(PROTO, self.client_no, items)
            except Exception as error:
                self.report([_sw_item('ui.intro', _sw_error_name(error))])

        def probe(self):
            items = []
            checks = [(k, lambda m=m, a=a: __import__(m, fromlist=[a]), a) for k, m, a in _SW_PROBE_MODULES]
            checks += [(k, lambda n=n: self.sm.GetService(n), a) for k, n, a in _SW_PROBE_SERVICES]
            checks += [(k, lambda m=m, a=a: getattr(__import__(m, fromlist=[a]), a), f) for k, m, a, f in _SW_PROBE_ATTRS]
            for key, get, attribute in checks:
                try:
                    error = None if hasattr(get(), attribute) else 'NoAttr'
                except Exception as exc:
                    error = _sw_error_name(exc)
                items.append(_sw_item(key, error))
            for key, module, attribute in _SW_PROBE_CARDS:
                items.append(_sw_item(key, None if _sw_load(module, attribute) is not None else 'Absent'))
            checks = _sw_arc_checks()
            for mode, key in _SW_PROBE_ARCS:
                items.append(_sw_item(key, checks[mode][1]))
            mode, extra = _sw_arc_pick(self.cards.ui().get('arcMode'), checks)
            items.extend(extra)
            items.append(_sw_item('arc.mode.' + mode, None))
            for key, part in _SW_PROBE_PATCH:
                found = getattr(_sw_load(*_SW_MENU_SVC), 'CelestialMenu', None) if part == 'menu' else _sw_neo(part)
                items.append(_sw_item(key, None if found is not None else 'Absent'))
            items.append(_sw_item('inv.openCargo', None if _sw_pick(_SW_OPEN_CARGO)[1] is not None else 'Absent'))
            for key, owner in (('dcb', '_evejs_ourmods_fitting_runtime'), ('moon', '_evejs_moon_transient_names')):
                if getattr(_sw_builtins, owner, None) is not None:
                    items.append(_sw_item(key, None))
                else:
                    items.append(_sw_item(key, 'Absent'))
            return items[:MAX_REPORT_ITEMS]

        def OnShipWingState(self, snapshot=None, *args):
            try:
                if not self.current():
                    return
                self.cards.waited = 0
                before = self.deployed()
                previous = self.state
                if not self.take_state(snapshot):
                    return
                self.cargo_state(previous)
                window = self.window
                if window.is_open():
                    window.state_changed(previous)
                elif (not window.auto_opened and before == 0 and self.deployed() > 0
                      and (snapshot.get('ui') or {}).get('autoOpen') is True):
                    window.auto_opened = True
                    _sw_uthread.new(self.open_window, snapshot, self.generation, [])
            except Exception as error:
                self.handler_error('state', error)

        def OnShipWingOpen(self, snapshot=None, *args):
            try:
                if not self.current():
                    return
                items = []
                if self.take_state(snapshot, items):
                    _sw_uthread.new(self.open_window, snapshot, self.generation, items)
                else:
                    _sw_uthread.new(self.show_open, snapshot, self.generation, items)
            except Exception as error:
                self.handler_error('open', error)

        def open_window(self, snapshot, generation, items):
            shown = False
            try:
                if not self.current() or generation != self.generation:
                    return
                self.ensure_texts(items)
                shown = self.window.open(snapshot, items)
            except Exception as error:
                items.append(_sw_item('ui.win', _sw_error_name(error)))
            if not shown:
                self.notice(snapshot, generation, items)
            self.report(items)

        def open_text(self, snapshot):
            deployed = 0
            limit = 0
            ships = 0
            if isinstance(snapshot, dict):
                deployed = int(snapshot.get('deployed') or 0)
                limit = int(snapshot.get('limit') or 0)
                ships = len(snapshot.get('ships') or ())
            return _sw_f('open', deployed=deployed, limit=limit, ships=ships)

        def ensure_texts(self, items):
            if getattr(self, 'texts_loaded', False):
                return
            self.texts_loaded = True
            try:
                texts = self.sm.RemoteSvc(SVC).GetTexts()
                items.append(_sw_item('ui.texts', None if isinstance(texts, dict) else 'Absent'))
                if _sw_apply_texts(texts) > 0:
                    self.window.request_render()
                    self.cards.key = None
                    self.cards.changed()
            except Exception as error:
                items.append(_sw_item('ui.texts', _sw_error_name(error)))

        def show_open(self, snapshot, generation, items):
            self.ensure_texts(items)
            self.notice(snapshot, generation, items)
            self.report(items)

        def notice(self, snapshot, generation, items):
            try:
                if not self.current() or generation != self.generation:
                    return
                text = self.open_text(snapshot)
                try:
                    print(text)
                except Exception:
                    pass
                shown = False
                try:
                    show = getattr(self.lookup('eve'), 'Message', None)
                    if show is None:
                        items.append(_sw_item('ui.open.message', 'Absent'))
                    else:
                        show('CustomNotify', {'notify': text})
                        shown = True
                except Exception as exc:
                    items.append(_sw_item('ui.open.message', _sw_error_name(exc)))
                if not shown:
                    try:
                        say = getattr(self.sm.GetService('gameui'), 'Say', None)
                        if say is None:
                            items.append(_sw_item('ui.open.say', 'Absent'))
                        else:
                            say(text)
                            shown = True
                    except Exception as exc:
                        items.append(_sw_item('ui.open.say', _sw_error_name(exc)))
                items.append(_sw_item('ui.open', None if shown else 'NotShown'))
            except Exception as error:
                items.append(_sw_item('ui.open', _sw_error_name(error)))

        def OnSessionChanged(self, *args):
            try:
                if not self.current():
                    return
                character = getattr(self.session, 'charid', None)
                place = self.place_of()
                moved = place != self.place
                self.place = place
                if character == self.character:
                    if moved and character:
                        _sw_uthread.new(self.pull, self.generation)
                    return
                self.window.close('session')
                self.close_cargo('session')
                self.window.auto_opened = False
                self.window.selected = set()
                self.window.reasons = {}
                self.generation += 1
                self.state = None
                self.character = character
                if character:
                    _sw_uthread.new(self.connect, self.generation)
            except Exception as error:
                self.handler_error('session', error)

        def OnDisconnect(self, *args):
            self.dispose()

    class _ShipWingCards(object):
        def __init__(self, owner):
            self.owner = owner
            self.gen = -1
            self.epoch = 0
            self.row = None
            self.parent = None
            self.anchor = None
            self.key = None
            self.size = (0, 0)
            self.lines = 0
            self.cards = []
            self.building = False
            self.again = False
            self.busy = False
            self.off = None
            self.mode = None
            self.checks = None
            self.const = None
            self.palette = None
            self.waited = 0
            self.waiting = False
            self.held = None

        def ui(self):
            state = self.owner.state
            ui = state.get('ui') if isinstance(state, dict) else None
            return ui if isinstance(ui, dict) else {}

        def num(self, key, default):
            value = _sw_int(self.ui().get(key))
            return value if value > 0 else default

        def emit(self, items):
            self.owner.report(items)

        def fault(self, where, error):
            self.off = where
            self.emit([_sw_item('ui.cards', '%s.%s' % (where, _sw_error_name(error)))])
            self.close_row(where)

        def live(self, epoch):
            return (_sw_state()['generation'] == self.gen and self.owner.current() and epoch == self.epoch
                    and self.row is not None)

        def changed(self):
            if self.ui().get('cards') is not True or self.off is not None:
                if self.row is not None:
                    self.close_row('off')
                return
            if self.building:
                self.again = True
                return
            self.building = True
            _sw_uthread.new(self.build_row)

        def build_row(self):
            try:
                self.again = True
                while self.again and _sw_state()['generation'] == self.gen and self.owner.current():
                    self.again = False
                    started = _sw_clock()
                    self.sync()
                    self.owner.perf('cards.sync', started)
            except Exception as error:
                self.fault('build', error)
            self.building = False

        def hud(self):
            shipui = getattr(getattr(_sw_load(*_SW_UICORE), 'layer', None), 'shipui', None)
            buttons = getattr(shipui, 'hudButtons', None)
            if shipui is None or buttons is None or getattr(shipui, 'destroyed', False) or getattr(
                    buttons, 'destroyed', False):
                return None
            return shipui, buttons

        def hud_wait(self, gen):
            try:
                for attempt in range(_SW_HUD_TRIES):
                    _sw_blue.pyos.synchro.SleepWallclock(_SW_PATCH_RETRY_MS)
                    if _sw_state()['generation'] != gen or not self.owner.current():
                        return
                    if self.hud() is not None:
                        self.changed()
                        return
                self.emit([_sw_item('ui.cards.shipui', 'hudButtons')])
            finally:
                self.waiting = False

        def order_verbs(self):
            if self.ui().get('cardOrders') is not True:
                return []
            state = self.owner.state
            known = (state.get('verbs') if isinstance(state, dict) else None) or ()
            return [verb for verb in _SW_CARD_ORDER_VERBS if verb in known]

        def order_width(self):
            return _SW_CARD_ORDER_COLS * self.num('orderCellW', 40) + (_SW_CARD_ORDER_COLS - 1) * _SW_BUTTON_GAP

        def block(self, gap):
            if not self.order_verbs():
                return _SW_CARD_BUTTON_W
            return _SW_CARD_BUTTON_W + gap + self.order_width()

        def right(self):
            return self.ui().get('buttonsSide') != 'left'

        def wing(self):
            return (_sw_wing_sets(self.owner.state) or (None, []))

        def wing_rows(self):
            return _sw_wing_rows(self.owner.window.ships(self.owner.state), self.owner.state)

        def all_ids(self, verb):
            return [_sw_row_id(row) for row in self.wing_rows() if verb in (row.get('verbs') or ())]

        def room(self, hud):
            gap = max(0, _sw_int(self.ui().get('cardGap', 4)))
            try:
                space = hud[1].GetAbsolute()[0] - hud[0].GetAbsolute()[0] - gap - self.block(gap)
            except Exception:
                return self.num('cardsPerRow', 10)
            return max(1, int(space // (self.num('cardW', 96) + gap)))

        def sync(self):
            session = self.owner.session
            rows = self.wing_rows()
            if not (self.owner.window.ships(self.owner.state) and getattr(session, 'shipid', None)
                    and getattr(session, 'solarsystemid', None)):
                self.close_row('hidden')
                return
            hud = self.hud()
            if hud is None:
                self.close_row('hidden')
                if not self.waiting:
                    self.waiting = True
                    _sw_uthread.new(self.hud_wait, self.gen)
                return
            per = max(1, min(self.num('cardsPerRow', 10), self.room(hud)))
            shown, lines = _sw_card_rows(rows, per)
            if not shown and self.wing()[0] is None:
                self.close_row('hidden')
                return
            ids = [_sw_row_id(row) for row in shown]
            selection = _sw_state()['selection']
            selection.intersection_update(ids)
            active, sets = self.wing()
            key = (session.shipid, tuple(ids), id(hud[1]), len(rows), _sw_frozen(self.ui()),
                   tuple(self.order_verbs()), per, active, [r[:2] for r in sets])
            if key != self.key or self.row is None:
                started = _sw_clock()
                self.close_row('rebuild')
                try:
                    self.make_row(hud, shown, per, max(1, lines))
                except Exception as error:
                    if self.mode in (None, 'text'):
                        raise
                    self.emit([_sw_item('ui.cards.arc.' + self.mode, _sw_error_name(error))])
                    self.checks[self.mode] = (None, 'Failed')
                    self.close_row('arc')
                    self.again = True
                    return
                if self.row is None:
                    return
                self.key = key
                self.owner.perf('cards.build', started)
                _sw_uthread.new(self.loop, self.epoch)
            else:
                for rec, row in zip(self.cards, shown):
                    rec['row'] = row
            self.draw()

        def make_row(self, hud, shown, per, lines):
            win = self.owner.window
            self.mode = None
            c = self.const = _sw_uiconst()
            cont = win.make('cont', _SW_CONT_CLASSES)
            if self.checks is None:
                self.checks = _sw_arc_checks()
            self.mode = _sw_arc_pick(self.ui().get('arcMode'), self.checks)[0]
            self.arc_w = self.num('arcWidthPx', 2)
            self.sweep = float(self.num('arcSweepDeg', 270))
            self.start = 180.0 + (360.0 - self.sweep) / 2.0
            healthy = _sw_load(_SW_FIGHTER_CONST, 'HEALTHY_FIGHTER_SPACE')
            self.palette = ([_sw_rgba(healthy, color) for color in _SW_ARC_COLORS], _SW_ARC_LOSS)
            width, height = self.num('cardW', 96), self.num('cardH', 142)
            gap = max(0, _sw_int(self.ui().get('cardGap', 4)))
            self.gap = gap
            step = width + gap
            pitch = height + gap
            cols = min(len(shown), per)
            bottom = (lines - 1) * pitch
            block = self.block(gap)
            self.size = (block + cols * step, lines * height + (lines - 1) * gap)
            self.lines = lines
            self.parent, self.anchor = hud
            self.row = win.place(cont, {'idx': 0}, parent=self.parent, name='shipWingCards', align=c.TOPLEFT,
                                 width=self.size[0], height=self.size[1], state=c.UI_PICKCHILDREN)
            right = self.right()
            base = cols * step if right else 0
            box = cont(parent=self.row, align=c.TOPLEFT, left=base, top=bottom, width=_SW_CARD_BUTTON_W,
                       height=height)
            button = win.make('button', _SW_BUTTON_CLASSES)
            verbs = self.order_verbs()
            specs = [] if verbs else [(_sw_f('launchAll'), 'launch', 'launch_all'),
                                      (_sw_f('returnAll'), 'return', 'return_all')]
            specs.append((_sw_f('winBtn'), None, 'window'))
            active, sets = self.wing()
            if sets:
                specs.insert(0, (_sw_short(_sw_wing_name(sets, active), 9), None, 'wing_next'))
            for text, role, control in specs:
                made = win.add_button(button, None, text, role, parent=box, align=c.TOTOP, func=self.handler(control))
                if control == 'wing_next':
                    made.GetMenu = lambda *a, **k: self.ccp([(_sw_f('setAll'), 'wing_use', (None,))]
                                                            + [(r[1], 'wing_use', (r[0],)) for r in self.wing()[1]])
            if verbs:
                self.make_orders(cont, button, verbs, base + _SW_CARD_BUTTON_W + gap, bottom, height)
            first = 0 if right else block + gap
            self.cards = []
            for index, row in enumerate(shown):
                line, col = divmod(index, per)
                self.cards.append(self.make_card(cont, row, first + col * step, (lines - 1 - line) * pitch,
                                                 width, height))
            self.place_row()

        def make_orders(self, cont, button, verbs, left, top, height):
            win = self.owner.window
            c = self.const
            cell = self.num('orderCellW', 40)
            grid = cont(parent=self.row, align=c.TOPLEFT, left=left, top=top, width=self.order_width(), height=height)
            for at in range(0, len(_SW_CARD_ORDER_VERBS), _SW_CARD_ORDER_COLS):
                line = cont(parent=grid, align=c.TOTOP, height=_SW_BUTTON_HEIGHT)
                buttons = []
                for col, verb in enumerate(_SW_CARD_ORDER_VERBS[at:at + _SW_CARD_ORDER_COLS]):
                    pad = {'padRight': _SW_BUTTON_GAP} if col < _SW_CARD_ORDER_COLS - 1 else None
                    spot = win.place(cont, pad, parent=line, align=c.TOLEFT, width=cell)
                    if verb in verbs:
                        buttons.append(win.add_button(button, None, win.verb_label(verb, True), verb, parent=spot,
                                                      align=c.TOTOP, func=self.handler('order', verb=verb)))
                win.fit(line, buttons, _SW_BUTTON_HEIGHT)

        def make_card(self, cont, row, left, top, width, height):
            win = self.owner.window
            c = self.const
            ship_id = _sw_row_id(row)
            size = min(self.num('gaugePx', 86), width)
            card = cont(parent=self.row, name='shipWingCard', align=c.TOPLEFT, left=left, top=top, width=width,
                        height=height, state=c.UI_NORMAL)
            rec = {'id': ship_id, 'row': row, 'hover': False, 'texts': ['', '', '', ''], 'hp': None, 'hold': -1,
                   'over': None, 'bar': None, 'cells': []}
            card.OnClick = self.handler('card', id=ship_id, add=None)
            if self.ui().get('cardMenu') is True:
                card.GetMenu = lambda *a, **k: self.ccp_menu(ship_id)
            card.OnMouseEnter = lambda *a, **k: self.hover(rec, True)
            card.OnMouseExit = lambda *a, **k: self.hover(rec, False)
            gauge = cont(parent=card, align=c.CENTERTOP, width=size, height=size, state=c.UI_DISABLED)
            rec['arcs'] = [] if self.mode == 'text' else [self.arc_make(gauge, size, k) for k in range(3)]
            inner = max(16, size - 2 * (4 + 3 * (self.arc_w + 2)))
            sprite = _sw_load(*_SW_SPRITE)
            spot = dict(parent=gauge, align=c.CENTER, width=inner, height=inner, state=c.UI_DISABLED)
            if sprite is not None:
                sprite(texturePath=_SW_CARD_TEX % 'Overlay', **spot)
            self.make_icon(gauge, row, max(8, inner - 6))
            if sprite is not None:
                rec['over'] = sprite(texturePath=_SW_CARD_TEX % 'UnderlayOver', **spot)
                rec['over'].display = False
                sprite(texturePath=_SW_CARD_TEX % 'Underlay', **spot)
            fill = _sw_load(*_SW_FILL)
            if fill is not None:
                bar = cont(parent=card, align=c.CENTERTOP, top=size + 1, width=_SW_HOLD_CELLS * 6 - 1, height=3,
                           state=c.UI_NORMAL)
                bar.display = False
                rec['bar'] = bar
                rec['cells'] = [fill(parent=bar, align=c.TOPLEFT, left=index * 6, width=5, height=3,
                                     color=_SW_HOLD_OFF) for index in range(_SW_HOLD_CELLS)]
            label = win.make('label', _SW_LABEL_CLASSES)
            rec['labels'] = [label(parent=card, align=c.CENTERTOP, top=size + 6 + index * _SW_CARD_LINE_PX, text='')
                             for index in range(4)]
            return rec

        def make_icon(self, gauge, row, size):
            c = self.const
            icon = _sw_load(*_SW_ICON)
            if icon is not None:
                try:
                    extra = {'blendMode': 1, 'textureSecondaryPath': _SW_CARD_TEX % 'Mask',
                             'spriteEffect': _sw_load('trinity', 'TR2_SFX_MODULATE')}
                    if extra['spriteEffect'] is None:
                        extra = None
                    made = self.owner.window.place(icon, extra, parent=gauge, align=c.CENTER, width=size,
                                                   height=size, state=c.UI_DISABLED)
                    made.LoadIconByTypeID(typeID=_sw_int(row.get('typeID')))
                    return
                except Exception as error:
                    self.emit([_sw_item('ui.cards.icon', _sw_error_name(error))])
            self.owner.window.make('label', _SW_LABEL_CLASSES)(parent=gauge, align=c.CENTER,
                                                               text=_sw_short(row.get('typeName') or '?', 10))

        def arc_make(self, gauge, size, k):
            import math
            c = self.const
            cls = self.checks[self.mode][0]
            radius = size / 2.0 - 4 - k * (self.arc_w + 2)
            layer = self.palette[0][k]
            back = (layer[0], layer[1], layer[2], _SW_ARC_IDLE_ALPHA)
            arc = {'k': k, 'frac': -1.0, 'color': None, 'back': back, 'idle': back, 'bg': False}
            spot = dict(parent=gauge, state=c.UI_DISABLED)
            first = math.radians(self.start - 90.0)
            full = math.radians(self.sweep)
            if self.mode == 'trace':
                arc['points'] = _sw_arc_points(size / 2.0, size / 2.0, radius, self.start, self.sweep)
                arc['remake'] = lambda: cls(align=c.TOPLEFT, width=size, height=size, lineWidth=self.arc_w, **spot)
                for name in ('back', 'obj'):
                    arc[name + 'Obj'] = arc['remake']()
                _sw_trace_points(arc['backObj'], arc['points'], back)
                arc['objObj'].end = 0.0
            elif self.mode == 'gauge':
                args, defs, fns = _sw_class_info(cls)
                names = set(args) | set(defs)
                ring = dict(align=c.CENTER, radius=radius, lineWidth=self.arc_w, **spot)
                extra = {'startAngle': first} if 'startAngle' in names else {}
                obj = None
                if 'colorBg' in names:
                    try:
                        obj = cls(colorBg=back, **dict(ring, **extra))
                        arc['bg'] = True
                    except Exception:
                        obj = None
                arc['objObj'] = obj if obj is not None else self.owner.window.place(cls, extra, **ring)
                if not arc['bg']:
                    # Children created later render behind earlier ones, so this full ring sits under the fill.
                    under = self.owner.window.place(cls, extra, **ring)
                    under.colorStart = under.colorEnd = back
                    _sw_gauge_value(under, 1.0)
                    arc['backObj'] = under
            elif self.mode == 'arc':
                ring = dict(align=c.CENTER, radius=radius, lineWidth=self.arc_w, startAngle=first, **spot)
                arc['backObj'] = self.owner.window.place(cls, {'color': back}, endAngle=first + full, **ring)
                arc['objObj'] = cls(endAngle=first, **ring)
                arc['first'], arc['full'] = first, full
            else:
                fill = _sw_load(*_SW_FILL)
                count = max(1, self.num('arcSegments', 48))
                step = self.sweep / float(count)
                width = int(math.ceil(math.radians(step) * radius)) + 1
                cells = []
                for index in range(count):
                    angle = math.radians(self.start + step * (index + 0.5))
                    x = size / 2.0 + radius * math.sin(angle)
                    y = size / 2.0 - radius * math.cos(angle)
                    turn = cls(align=c.TOPLEFT, left=int(round(x - width / 2.0)), top=int(round(y - self.arc_w / 2.0)),
                               width=width, height=self.arc_w, **spot)
                    turn.rotation = -angle
                    cells.append(fill(parent=turn, align=c.TOALL, color=back))
                arc['cells'], arc['lit'] = cells, 0
            return arc

        def arc_back(self, arc, color):
            if color == arc['back']:
                return
            arc['back'] = color
            if self.mode == 'trace':
                back = arc['backObj']
                flush = getattr(back, 'Flush', None)
                if flush is not None:
                    flush()
                else:
                    back.Close()
                    back = arc['backObj'] = arc['remake']()
                    back.start = max(0.0, arc['frac'])
                _sw_trace_points(back, arc['points'], color)
            elif self.mode == 'gauge':
                if arc['bg']:
                    obj = arc['objObj']
                    setter = getattr(obj, 'SetColorBg', None)
                    if setter is not None:
                        setter(color)
                    else:
                        obj.colorBg = color
                else:
                    under = arc['backObj']
                    under.colorStart = under.colorEnd = color
                    _sw_gauge_value(under, 1.0)
            elif self.mode == 'arc':
                _sw_tint(arc['backObj'], color)
            else:
                for cell in arc['cells'][arc['lit']:]:
                    _sw_tint(cell, color)

        def arc_set(self, arc, fraction, color):
            fraction = max(0.0, min(1.0, fraction))
            self.arc_back(arc, self.palette[1])
            if abs(fraction - arc['frac']) < 0.01 and color == arc['color']:
                return
            obj = arc.get('objObj')
            recolor = color != arc['color']
            if self.mode == 'trace':
                if recolor:
                    flush = getattr(obj, 'Flush', None)
                    if flush is not None:
                        flush()
                    _sw_trace_points(obj, arc['points'], color)
                obj.end = fraction
                arc['backObj'].start = fraction
            elif self.mode == 'gauge':
                if recolor:
                    obj.colorStart = color
                    obj.colorEnd = color
                _sw_gauge_value(obj, fraction)
            elif self.mode == 'arc':
                obj.endAngle = arc['first'] + arc['full'] * fraction
                arc['backObj'].startAngle = obj.endAngle
                if recolor:
                    _sw_tint(obj, color)
            else:
                cells = arc['cells']
                lit = int(round(fraction * len(cells)))
                if recolor:
                    span = range(len(cells))
                else:
                    span = range(min(lit, arc['lit']), max(lit, arc['lit']))
                for index in span:
                    _sw_tint(cells[index], color if index < lit else arc['back'])
                arc['lit'] = lit
            arc['frac'], arc['color'] = fraction, color

        def place_row(self):
            try:
                spot = self.anchor.GetAbsolute()
                base = self.parent.GetAbsolute()
            except Exception as error:
                self.fault('abs', error)
                return
            left = max(0, int(spot[0] - base[0] - self.size[0] - self.gap))
            top = int(spot[1] + spot[3] - base[1] - self.size[1])
            if getattr(self.row, 'left', None) != left:
                self.row.left = left
            if getattr(self.row, 'top', None) != top:
                self.row.top = top

        def loop(self, epoch):
            try:
                while self.live(epoch):
                    step = max(_SW_MIN_STEP_MS, self.num('cardsRefreshMs', 500))
                    _sw_blue.pyos.synchro.SleepWallclock(step)
                    if self.live(epoch) and not self.building:
                        self.draw()
                        self.waited += step
                        if self.live(epoch) and self.waited >= self.num('cardsPollMs', 15000):
                            self.waited = 0
                            self.owner.pull(self.owner.generation)
            except Exception as error:
                self.fault('loop', error)

        def fractions(self, ballpark, entity, row):
            if ballpark is not None and entity:
                try:
                    values = [value[0] if isinstance(value, (tuple, list)) else value
                              for value in list(ballpark.GetDamageState(entity) or ())[:3]]
                    if len(values) == 3 and None not in values:
                        return [max(0.0, min(1.0, float(value))) for value in values]
                except Exception:
                    pass
            try:
                values = [_sw_int(value) / 1000.0 for value in row.get('hp')]
                if len(values) == 3:
                    return values
            except Exception:
                pass
            return None

        def distance(self, ballpark, entity, row):
            meters = None
            ship = _sw_int(getattr(self.owner.session, 'shipid', 0))
            if ballpark is not None and ship and entity:
                try:
                    meters = float(ballpark.DistanceBetween(ship, entity))
                except Exception:
                    meters = None
            if meters is None and row.get('distanceM') is not None:
                meters = float(_sw_int(row.get('distanceM')))
            if meters is None:
                return ''
            if meters < 10000:
                return _sw_f('meters', value=int(meters))
            return _sw_f('km', value='%.1f' % (meters / 1000.0))

        def draw(self):
            hud = self.hud()
            if hud is None or hud[1] is not self.anchor:
                self.changed()
                return
            self.place_row()
            if self.row is None:
                return
            win = self.owner.window
            ballpark = win.ballpark()
            for rec in self.cards:
                row = rec['row']
                entity = _sw_int(row.get('entityID'))
                hp = self.fractions(ballpark, entity, row)
                rec['hp'] = hp
                for arc in rec['arcs']:
                    if hp is None:
                        self.arc_back(arc, arc['idle'])
                    else:
                        self.arc_set(arc, hp[arc['k']], self.palette[0][arc['k']])
                where = self.distance(ballpark, entity, row)
                if self.mode == 'text' and hp is not None:
                    where = ('%s %s' % (_sw_hp_text([int(value * 1000) for value in hp], win.hp_marks()),
                                        where)).strip()
                texts = [_sw_short(row.get('name') or row.get('typeName') or '?', _SW_CARD_NAME_CHARS),
                         win.reason_of(row) or win.state_text(row), where, self.drone_line(row)]
                for index, text in enumerate(texts):
                    if text != rec['texts'][index]:
                        win.set_text(rec['labels'][index], text)
                        rec['texts'][index] = text
                self.paint_hold(rec, row.get('hold'))
            self.lit()

        def drone_line(self, row):
            drones = self.owner.window.drones_of(row)
            if drones is None:
                return ''
            out, top = _sw_int(drones.get('out')), drones.get('max')
            if out <= 0 and (top is None or _sw_int(top) <= 0):
                return ''
            return _sw_f('cardDrones', out=out, max='?' if top is None else _sw_int(top))

        def paint_hold(self, rec, hold):
            pct = None
            if isinstance(hold, dict) and _sw_int(hold.get('capM3')) > 0:
                pct = max(0, min(100, int(100.0 * _sw_int(hold.get('usedM3')) / _sw_int(hold.get('capM3')))))
            if pct == rec['hold'] or rec['bar'] is None:
                return
            rec['hold'] = pct
            rec['bar'].display = pct is not None
            if pct is None:
                return
            warn = self.num('holdWarnPct', 80)
            lit = int(round(pct / 10.0))
            for index, cell in enumerate(rec['cells']):
                hot = pct >= 100 or (index + 1) * 10 > warn
                _sw_tint(cell, (_SW_ARC_WARN if hot else _SW_HOLD_ON) if index < lit else _SW_HOLD_OFF)
            kind = _sw_words(hold.get('kind') or 'cargo', _SW_CARGO_KINDS)
            rec['bar'].hint = _sw_f('holdPct', kind=kind, pct=pct)

        def lit(self):
            selection = _sw_state()['selection']
            for rec in self.cards:
                if rec['over'] is not None:
                    rec['over'].display = rec['hover'] or rec['id'] in selection

        def hover(self, rec, on):
            rec['hover'] = on
            self.lit()

        def handler(self, control, **kw):
            return lambda *a, **k: self.press(control, **kw)

        def rows(self):
            return [rec['row'] for rec in self.cards]

        def menu_of(self, ship_id):
            for rec in self.cards:
                if rec['id'] == ship_id:
                    return _sw_card_menu(rec['row'], self.rows(), _sw_state()['selection'])
            return None

        def ccp_menu(self, ship_id):
            try:
                return self.ccp(self.menu_of(ship_id) or [])
            except Exception as error:
                self.emit([_sw_item('ui.cards.menu', _sw_error_name(error))])
                return []

        def ccp(self, entries):
            out = []
            for entry in entries:
                if entry is None:
                    out.append(None)
                elif isinstance(entry[1], list):
                    out.append([entry[0], self.ccp(entry[1])])
                else:
                    out.append([entry[0], self.bind(entry[1], entry[2]), ()])
            return out

        def bind(self, action, args):
            return lambda *a, **k: self.act(action, args)

        def modifier(self):
            try:
                c = self.const or _sw_uiconst()
                uilib = _sw_load(*_SW_UICORE).uilib
                return bool(uilib.Key(c.VK_CONTROL) or uilib.Key(c.VK_SHIFT))
            except Exception:
                return True

        def pick(self, ship_id, add):
            if add is None:
                add = self.modifier()
            selection = _sw_state()['selection']
            if not add:
                selection.clear()
                selection.add(ship_id)
            elif ship_id in selection:
                selection.discard(ship_id)
            else:
                selection.add(ship_id)
            self.lit()
            return True

        def press(self, control, **kw):
            try:
                if control == 'card':
                    return self.pick(_sw_int(kw.get('id')), kw.get('add'))
                if control == 'menu':
                    return self.walk(self.menu_of(_sw_int(kw.get('id'))) or [], kw.get('path'))
                if control == 'target_menu':
                    entries = self.owner.space_entries(_sw_int(kw.get('itemID')), kw.get('item'))
                    return self.walk([(CAPTION, entries)], kw.get('path'))
                if control in ('launch_all', 'return_all', 'order'):
                    verb = '%s' % kw.get('verb') if control == 'order' else control.split('_')[0]
                    ids = self.all_ids(verb)
                    if not ids:
                        self.tell(_sw_f('nothing'))
                        return False
                    state = self.owner.state
                    limit = _sw_int(state.get('limit'))
                    free = limit - _sw_int(state.get('deployed'))
                    if verb == 'launch' and self.wing()[0] is not None:
                        if free <= 0:
                            self.tell(_sw_words('LIMIT', _SW_REASON_TEXT))
                            return False
                        if len(ids) > free:
                            self.held = _sw_f('notLaunchedLimit', count=len(ids) - free, limit=limit)
                            ids = ids[:free]
                    return self.act('card_order', (verb, ids))
                if control == 'wing_next':
                    active, sets = self.wing()
                    return self.act('wing_use', (_sw_next([None] + [r[0] for r in sets], active),))
                if control == 'window':
                    return self.act('open_window', ())
            except Exception as error:
                self.emit([_sw_item('ui.cards.press', _sw_error_name(error))])
            return False

        def walk(self, entries, path):
            parts = ('%s' % path).split('/')
            for index, part in enumerate(parts):
                found = [entry for entry in entries if entry is not None and entry[0] == part]
                if not found:
                    return False
                if isinstance(found[0][1], list):
                    entries = found[0][1]
                elif index == len(parts) - 1:
                    return self.act(found[0][1], found[0][2])
            return False

        def act(self, action, args):
            try:
                selection = _sw_state()['selection']
                if action in ('card_order', 'set_drones', 'set_engage'):
                    return self.order(action, args[0], args[1], tuple(args[2:]))
                if action == 'wing_use':
                    return self.order(action, args[0], [0])
                if action == 'select_all':
                    selection.update([rec['id'] for rec in self.cards])
                elif action == 'clear_selection':
                    selection.clear()
                elif action == 'open_window':
                    _sw_uthread.new(self.owner.open_window, self.owner.state, self.owner.generation, [])
                else:
                    return False
                self.lit()
                return True
            except Exception as error:
                self.emit([_sw_item('ui.cards.act', _sw_error_name(error))])
                return False

        def order(self, action, what, ids, extra=()):
            ids = list(ids)
            held, self.held = self.held, None
            if self.busy:
                self.tell(_sw_f('busy'))
                return False
            if not ids:
                return False
            if _sw_board_many(what, ids):
                self.tell(_sw_words('BOARD_ONE', _SW_REASON_TEXT))
                return False
            cap = self.owner.window.ui_value(self.owner.state, 'maxShips', 0)
            rest = max(0, len(ids) - cap) if cap > 0 else 0
            if rest:
                ids = ids[:cap]
            self.busy = True
            _sw_uthread.new(self.send, action, what, ids, extra, rest, held)
            return True

        def send(self, action, what, ids, extra=(), rest=0, held=None):
            window = self.owner.window
            try:
                svc = self.owner.sm.RemoteSvc(SVC)
                if action == 'wing_use':
                    return self.tell(window.sets_note('use', what, svc.EditWingSets('use', what, None, [])))
                if action == 'card_order':
                    target, origin = extra or (window.target_id() if what in _SW_TARGET_VERBS else None, 'card')
                    result = svc.Command(list(ids), what, target, origin)
                elif action == 'set_drones':
                    result = svc.SetDrones(list(ids), what)
                else:
                    result = svc.SetEngage(list(ids), what)
                window.take_result(result)
                window.request_render()
                notes = []
                if isinstance(result, dict):
                    if extra:
                        for entry in result.get('results') or ():
                            if isinstance(entry, dict) and not entry.get('ok'):
                                notes.append(_sw_words(entry.get('reason') or 'REFUSED', _SW_REASON_TEXT))
                    whole = extra or (action == 'card_order' and not result.get('results'))
                    if result.get('ok') is False and not notes and whole:
                        notes.append(_sw_words(result.get('reason') or 'REFUSED', _SW_REASON_TEXT))
                if rest:
                    notes.append(_sw_f('notSent', count=rest))
                if held:
                    notes.append(held)
                if notes:
                    self.tell(', '.join(sorted(set(notes), key=notes.index)))
            except Exception as error:
                self.emit([_sw_item('ui.cards.cmd', _sw_error_name(error))])
            finally:
                self.busy = False

        def tell(self, text):
            if self.owner.window.is_open():
                self.owner.window.set_note(text)
            self.owner.say(text)

        def describe(self):
            state = _sw_state()
            rows = self.rows()
            cards = [{'id': rec['id'], 'name': '%s' % (rec['row'].get('name') or ''),
                      'state': self.owner.window.state_text(rec['row']), 'verbs': list(rec['row'].get('verbs') or ()),
                      'menu': _sw_menu_labels(_sw_card_menu(rec['row'], rows, state['selection'])),
                      'selected': rec['id'] in state['selection'], 'arc': rec['hp'],
                      'hold': None if rec['hold'] == -1 else rec['hold'], 'drones': rec['texts'][3]}
                     for rec in self.cards]
            return {'generation': state['generation'], 'shown': self.row is not None, 'mode': self.mode,
                    'cards': cards, 'rows': self.lines, 'wing': self.wing()[0]}

        def close_row(self, where):
            row = self.row
            self.row = None
            self.cards = []
            self.lines = 0
            self.key = None
            self.anchor = None
            self.epoch += 1
            if row is not None:
                try:
                    row.Close()
                except Exception as error:
                    self.emit([_sw_item('ui.cards.close', _sw_error_name(error))])

    def _sw_install(owner):
        try:
            state = _sw_state()
            state['generation'] = _sw_int(state.get('generation')) + 1
            old = state.get('row')
            if old is not None and old is not owner.cards:
                try:
                    old.close_row('install')
                except Exception:
                    pass
            owner.cards.gen = state['generation']
            state['patches'] = {}
            state['wnd'] = None
            state['row'] = owner.cards
            state['hooks'] = {'describe': owner.cards.describe, 'press': owner.cards.press}
            return state['generation']
        except Exception:
            return 0

    _sw_previous = getattr(_sw_builtins, _SW_KEY, None)
    if _sw_previous is not None:
        try:
            _sw_previous.dispose()
        except Exception:
            pass
    _sw_owner = _ShipWingClient(_sw_context)
    setattr(_sw_builtins, _SW_KEY, _sw_owner)
    _sw_install(_sw_owner)
    _sw_uthread.new(_sw_owner.run)
    print('SHIPWING_UI:DELIVERED')
except Exception:
    print('SHIPWING_UI:UNAVAILABLE:DELIVERY')
