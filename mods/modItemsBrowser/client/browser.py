import __builtin__ as _bi
import uthread as _ut
import blue as _blue
try:
  import evetypes as _et
except Exception:
  _et = None

BUILDS = (3396210, 3724492)
SVC = 'modItemsBrowserSvc'
WINDOW_ID = 'modItemsBrowser1'
CAPTION = 'Mod Items'
LOADING = 'Loading...'
NEOCOM_BUTTON = True
NEO_SORT = 44
NEO_ID = 'modItemsBrowser'
PROTO = 1
MIN_SIZE = (900, 440)
WIDTH, HEIGHT = 1180, 640
FETCH_TRIES = 3
RETRY_MAX_MS = 2000
MAX_TEXT = 64
HEAD_H, BAR_H, STATUS_H, ROW_H, ICON = 32, 30, 22, 36, 32
COMBO_W, EDIT_W, CHECK_W, PAGER_W, NAME_W, GROUP_W = 170, 190, 200, 300, 260, 170
DETAIL_W, BIG_ICON = 320, 64
FILTER_RESET = {'mod': '', 'kind': '', 'category': 0, 'group': 0, 'text': u'', 'page': 0, 'activeOnly': False}
ROW_BACK = (1.0, 1.0, 1.0, 0.03)
PICK_BACK = (0.30, 0.55, 0.85, 0.30)
FACETS = (('mod', 'mods', 'allMods'), ('kind', 'kinds', 'allKinds'),
  ('category', 'categories', 'allCategories'), ('group', 'groups', 'allGroups'))
CLEARS = {'mod': ('category', 'group'), 'kind': ('category', 'group'), 'category': ('group',)}
TEXT_KEYS = ('mod', 'kind')

_KEY = '_evejs_mod_items_browser_client'
_NEO_KEY = '_evejs_mod_items_browser_neocom'
_WAIT_STEPS, _WAIT_MS = 240, 500
_NEO_TRIES, _NEO_RETRY_MS, _NEO_WATCH_MS = 90, 2000, 5000
_CONST = ('carbonui.uiconst', 'carbonui.const')
_CC = 'carbonui.control.'
_EC = 'eve.client.script.ui.control.'
_CLASSES = {
  'window': ((_CC + 'window', 'Window'), (_EC + 'eveWindow', 'Window')),
  'button': ((_CC + 'button', 'Button'), (_EC + 'buttons', 'Button')),
  'cont': (('carbonui.primitives.container', 'Container'),),
  'label': ((_EC + 'eveLabel', 'EveLabelSmall'), (_CC + 'label', 'Label')),
  'head': ((_EC + 'eveLabel', 'EveLabelMedium'), (_CC + 'label', 'Label')),
  'scroll': ((_CC + 'scrollContainer', 'ScrollContainer'),),
  'edit': ((_CC + 'singlelineedits.singleLineEditText', 'SingleLineEditText'),
    (_CC + 'singleLineEdit', 'SingleLineEdit'), ('uicontrols', 'SingleLineEdit')),
  'combo': ((_CC + 'combo', 'Combo'),),
  'check': ((_CC + 'checkbox', 'Checkbox'),),
  'fill': (('carbonui.primitives.fill', 'Fill'),),
  'icon': ((_EC + 'eveIcon', 'Icon'),),
}
_NEO = 'eve.client.script.ui.shared.neocom.neocom.'
_NEO_CLASSES = {
  'ext': (('fixedButtonExtension',), 'FixedButtonExtension'),
  'btn': (('btnData.btnDataNode', 'btnData'), 'BtnDataNode'),
  'cls': (('buttons.buttonWindow', 'neocomButtons.buttonWindow'), 'ButtonWindow'),
  'const': (('neocomConst',), 'BTNTYPE_WINDOW'),
  'map': (('neocomButtonClasses',), 'NEOCOM_BUTTON_CLASSES_BY_ID'),
}
_NEO_ICON = 'res:/UI/Texture/WindowIcons/market.png'


class NoClass(Exception):
  pass


def _err(error):
  try:
    return 'err:' + type(error).__name__
  except Exception:
    return 'err:Exception'


def _log(tag, error):
  print('MIB_UI:' + tag + ':' + _err(error))


def _sleep(ms):
  _blue.pyos.synchro.SleepWallclock(ms)


def _load(module, attribute):
  try:
    return getattr(__import__(module, fromlist=[attribute]), attribute, None)
  except Exception:
    return None


def _first(pairs):
  for module, attribute in pairs:
    found = _load(module, attribute)
    if found is not None:
      return found
  return None


def _cls(kind):
  return _first(_CLASSES[kind])


def _make(kind, extra, **kw):
  cls = _cls(kind)
  if cls is None:
    raise NoClass()
  if extra:
    try:
      merged = dict(kw)
      merged.update(extra)
      return cls(**merged)
    except Exception:
      pass
  return cls(**kw)


def _uiconst():
  for module in _CONST:
    if _load(module, 'TOTOP') is not None:
      return __import__(module, fromlist=['TOTOP'])
  raise NoClass()


def _int(value):
  try:
    return int(value)
  except Exception:
    return 0


def _get(reply, key, default=None):
  try:
    value = reply.get(key)
  except Exception:
    return default
  return default if value is None else value


def _str(value):
  try:
    return value if isinstance(value, unicode) else '%s' % (value,)
  except Exception:
    return '?'


def _set(label, value):
  for setter in (lambda: setattr(label, 'text', value), lambda: label.SetText(value)):
    try:
      if label is not None:
        setter()
      return
    except Exception:
      pass


def _tint(control, rgba):
  try:
    if hasattr(control, 'SetRGBA'):
      control.SetRGBA(*rgba)
    else:
      control.color = rgba
  except Exception:
    pass


def _flush(cont):
  try:
    if cont is not None:
      cont.Flush()
  except Exception:
    for child in list(getattr(cont, 'children', None) or ()):
      try:
        child.Close()
      except Exception:
        pass


def _destroyed(win):
  try:
    return bool(getattr(win, 'destroyed', False))
  except Exception:
    return True


def _sig(value):
  if isinstance(value, dict):
    return tuple(sorted((k, _sig(v)) for k, v in value.items()))
  if isinstance(value, (list, tuple)):
    return tuple([_sig(v) for v in value])
  return value


def _getter(made, fallback):
  getter = getattr(made[0], 'GetValue', None) if made else None
  return getter() if getter is not None else fallback


def _neo_state():
  state = getattr(_bi, _NEO_KEY, None)
  if not isinstance(state, dict):
    state = {}
    setattr(_bi, _NEO_KEY, state)
  return state


def _neo(key):
  modules, attribute = _NEO_CLASSES[key]
  return _first([(_NEO + module, attribute) for module in modules])


def _window_class(base):
  state = _neo_state()
  made = state.get('wnd')
  if base is None or (made is not None and base in made.__bases__):
    return made if base is not None else None

  class ModItemsBrowserWindow(base):
    default_windowID = WINDOW_ID
    default_caption = CAPTION
    default_iconNum = _NEO_ICON
  state['wnd'] = ModItemsBrowserWindow
  return ModItemsBrowserWindow


def _neo_rebuild(neo):
  if getattr(neo, 'fixedButtonDataRoot', None) is not None:
    try:
      neo._ReconstructFixedButtonDataRoot()
    except Exception as error:
      _log('NEOCOM:rebuild', error)


def _neo_close(data):
  try:
    for child in list(data.children):
      child.Remove()
    data.SetClosed()
  except Exception as error:
    _log('NEOCOM:close', error)


class _MbWindow(object):
  def __init__(self, owner, generation):
    self.owner = owner
    self.generation = generation
    self.alive = True
    self.req = {'page': 0, 'item': 0}
    self.filter = dict(FILTER_RESET)
    self.known_ids = {}
    self.rows_by_id = {}
    self.info = self.want = self.detail = self.detail_sig = None
    self.pages = 1
    self.combo_ok = self.check_ok = True
    self.mod_labels = {}
    self.win = self.const = self.labels = self.sig = self.facet_sig = self.page_shown = None
    self.body = self.head = self.status = self.bar = self.filters = self.pager = None
    self.listbox = self.edit = self.picked = None

  def live(self):
    return self.alive and self.win is not None and not _destroyed(self.win) \
      and self.owner.current() and self.generation == self.owner.generation

  def lab(self, section, key, fallback=None):
    try:
      value = self.labels.get(section).get(key)
    except Exception:
      value = None
    return value if value else (key if fallback is None else fallback)

  def w(self, key, fallback=None):
    return self.lab('window', key, fallback)

  def guard(self, func, *args):
    def call(*a, **k):
      try:
        if self.live():
          func(*args)
      except Exception as error:
        _log('ERROR:window', error)
    return call

  def label(self, parent, value, align, extra=None, kind='label'):
    return _make(kind, extra, parent=parent, text=value, align=align)

  def button(self, parent, value, func, align, extra=None):
    return _make('button', extra, parent=parent, label=value, func=func, align=align)

  def cont(self, parent, align, extra=None, **kw):
    return _make('cont', extra, parent=parent, align=align, **kw)

  def note(self, value):
    _set(self.status, value)

  def open(self):
    const = self.const = _uiconst()
    window = _cls('window')
    if window is None:
      raise NoClass()
    if NEOCOM_BUTTON:
      try:
        window = _window_class(window) or window
      except Exception as error:
        _log('NEOCOM:window', error)
    try:
      win = window.Open(windowID=WINDOW_ID, caption=CAPTION, minSize=MIN_SIZE, width=WIDTH, height=HEIGHT)
    except TypeError:
      win = window.Open(windowID=WINDOW_ID, caption=CAPTION)
    if win is None:
      raise NoClass()
    self.win = win
    body = getattr(win, 'content', None)
    for read in (lambda: win.GetMainArea(), lambda: win.sr.main):
      if body is None:
        try:
          body = read()
        except Exception:
          body = None
    if body is None:
      raise NoClass()
    _flush(body)
    self.body = body
    foot = self.cont(body, const.TOBOTTOM, {'padTop': 4}, height=STATUS_H)
    self.status = self.label(foot, LOADING, const.TOLEFT, {'padLeft': 6, 'top': 4})
    try:
      info = self.owner.sm.GetService('info')
      self.info = info if hasattr(info, 'ShowInfo') else None
    except Exception:
      self.info = None
    self.request()

  def close(self):
    self.alive = False
    win, self.win = self.win, None
    try:
      if win is not None:
        win.Close()
    except Exception:
      pass

  def layout(self):
    const, body = self.const, self.body
    top = self.cont(body, const.TOTOP, height=HEAD_H)
    self.pager = self.cont(top, const.TORIGHT, width=PAGER_W)
    self.head = self.label(top, self.w('title', CAPTION), const.TOLEFT, {'padLeft': 6, 'top': 6}, 'head')
    self.bar = self.cont(body, const.TOTOP, {'padTop': 4}, height=BAR_H)
    self.filters = self.cont(body, const.TOTOP, {'padTop': 4}, height=BAR_H)
    self.search_row(self.bar)
    holder = self.cont(body, const.TOALL, {'padTop': 6})
    self.detail = self.scroll(self.cont(holder, const.TORIGHT, {'padLeft': 6}, width=DETAIL_W))
    self.listbox = self.scroll(holder)
    self.line(self.w('pickHint'))

  def scroll(self, parent):
    try:
      return _make('scroll', None, parent=parent, align=self.const.TOALL)
    except Exception:
      return self.cont(parent, self.const.TOALL, {'clipChildren': True})

  def search_row(self, parent):
    const = self.const
    try:
      self.edit = _make('edit', {'maxLength': MAX_TEXT, 'hintText': self.w('search')},
        parent=parent, align=const.TOLEFT, width=EDIT_W)
      try:
        self.edit.OnReturn = self.guard(self.search)
      except Exception:
        pass
      self.button(parent, self.w('searchButton'), self.guard(self.search), const.TOLEFT, {'padLeft': 4})
    except Exception as error:
      self.edit = None
      _log('EDIT', error)
    self.active_box(parent)

  def active_box(self, parent):
    const = self.const
    text = self.w('activeOnly')
    current = self.filter['activeOnly']
    if self.check_ok:
      try:
        made = []
        made.append(_make('check', {'width': CHECK_W, 'padLeft': 12}, parent=parent, text=text, checked=current,
          align=const.TOLEFT, callback=lambda *a, **k: self.changed('activeOnly', made,
            not self.filter['activeOnly'], bool)))
        return
      except Exception as error:
        self.check_ok = False
        _log('CHECK', error)
    self.button(parent, ('[x] ' if current else '[ ] ') + text,
      self.guard(self.set_filter, 'activeOnly', not current), const.TOLEFT, {'padLeft': 12})

  def changed(self, key, made, fallback, cast=None):
    try:
      value = _getter(made, None)
      if value is None:
        value = fallback
      self.set_filter(key, cast(value) if cast else value)
    except Exception as error:
      _log('ERROR:' + key, error)

  def search(self):
    try:
      value = _getter([self.edit], getattr(self.edit, 'text', u''))
      value = _str(value or u'').strip()[:MAX_TEXT]
    except Exception:
      value = u''
    self.set_filter('text', value)

  def set_filter(self, key, value):
    if self.filter.get(key) == value and key != 'page':
      return
    self.filter[key] = value
    for other in CLEARS.get(key, ()):
      self.filter[other] = 0
    if key != 'page':
      self.filter['page'] = 0
    if key == 'activeOnly' and not self.check_ok:
      _flush(self.bar)
      self.search_row(self.bar)
    self.request()

  def turn(self, delta):
    page = max(0, min(self.pages - 1, self.filter['page'] + delta))
    if page != self.filter['page']:
      self.set_filter('page', page)

  def request(self, kind='page', *args):
    self.req[kind] += 1
    _ut.new(self.fetch, kind, self.generation, self.req[kind], *args)

  def current_req(self, kind, generation, req):
    return self.live() and generation == self.generation and req == self.req[kind]

  def call(self, kind, generation, req, method, *args):
    for attempt in range(FETCH_TRIES):
      if not self.current_req(kind, generation, req):
        return None
      reply = getattr(self.owner.sm.RemoteSvc(SVC), method)(*args)
      if _get(reply, 'reason') != 'RATE_LIMIT':
        return reply
      _sleep(max(50, min(RETRY_MAX_MS, _int(_get(reply, 'retryMs', RETRY_MAX_MS)))))
    if self.current_req(kind, generation, req):
      self.note(self.lab('reasons', 'RATE_LIMIT'))
    return None

  def fetch(self, kind, generation, req, *args):
    try:
      if kind == 'item':
        reply = self.call(kind, generation, req, 'GetItem', *args)
      else:
        query = dict(self.filter)
        if self.labels is None:
          query['labels'] = True
        reply = self.call(kind, generation, req, 'GetPage', query)
      if reply is not None and self.current_req(kind, generation, req):
        (self.apply_item if kind == 'item' else self.apply)(reply)
    except Exception as error:
      _log('ERROR:fetch', error)
      self.note(kind + ' ' + _err(error))

  def apply(self, reply):
    labels = _get(reply, 'labels')
    if labels is not None and self.labels is None:
      self.labels = labels
    ok = _get(reply, 'ok') is True
    if self.head is None and (ok or self.labels is not None):
      self.layout()
    if not ok:
      reason = _str(_get(reply, 'reason', 'INTERNAL'))[:MAX_TEXT]
      self.note(self.lab('reasons', reason, reason))
      return
    total = _int(_get(reply, 'total', 0))
    results = self.w('results')
    self.note('%d %s' % (total, results))
    sig = _sig([_get(reply, key) for key in ('rows', 'facets', 'page', 'pages', 'total', 'code')])
    if sig == self.sig:
      return
    self.sig = sig
    page = self.filter['page'] = _int(_get(reply, 'page', 0))
    self.pages = max(1, _int(_get(reply, 'pages', 1)))
    code = _str(_get(reply, 'code', ''))
    _set(self.head, u'%s   %d %s%s' % (self.w('title', CAPTION), total, results,
      u'   [%s]' % code if code else u''))
    self.paint_filters(_get(reply, 'facets', {}))
    self.paint_pager(page)
    self.paint_rows(_get(reply, 'rows', ()), page)

  def option(self, key, entry):
    entry = list(entry)
    if key == 'kind':
      return u'%s (%d)' % (self.lab('kinds', entry[0]), _int(entry[1])), entry[0]
    text = u'%s (%d)' % (_str(entry[1]), _int(entry[2]))
    if key != 'mod':
      return text, _int(entry[0])
    self.mod_labels[entry[0]] = _str(entry[1])
    return text + (u'' if entry[3] else u' - ' + self.w('notLoaded')), entry[0]

  def paint_filters(self, facets):
    sig = _sig((facets, [self.filter[key] for key, _f, _a in FACETS]))
    if sig == self.facet_sig:
      return
    self.facet_sig = sig
    _flush(self.filters)
    for key, facet, all_key in FACETS:
      options = [(self.w(all_key), '' if key in TEXT_KEYS else 0)]
      for entry in _get(facets, facet, ()) or ():
        try:
          options.append(self.option(key, entry))
        except Exception:
          pass
      current = self.filter[key]
      if current not in [value for _t, value in options]:
        options.append((_str(current), current))
      self.combo(key, options, current)

  def combo(self, key, options, current):
    const = self.const
    if self.combo_ok:
      try:
        made = []
        made.append(_make('combo', {'padRight': 4}, parent=self.filters, options=options, select=current,
          align=const.TOLEFT, width=COMBO_W, callback=lambda *a, **k: self.changed(key, made, a[-1] if a else None)))
        return
      except Exception as error:
        self.combo_ok = False
        _log('COMBO', error)
    values = [value for _t, value in options]
    index = values.index(current) if current in values else 0
    self.button(self.filters, options[index][0], self.guard(self.set_filter, key, values[(index + 1) % len(values)]),
      const.TOLEFT, {'padRight': 4})

  def paint_pager(self, page):
    const, pager = self.const, self.pager
    _flush(pager)
    self.button(pager, self.w('next'), self.guard(self.turn, 1), const.TORIGHT, {'padLeft': 4, 'top': 4})
    self.label(pager, u'%s %d %s %d' % (self.w('page'), page + 1, self.w('of'), self.pages),
      const.TORIGHT, {'padLeft': 6, 'top': 8})
    self.button(pager, self.w('previous'), self.guard(self.turn, -1), const.TORIGHT, {'top': 4})

  def paint_rows(self, rows, page):
    box = self.listbox
    keep = None
    if page == self.page_shown:
      try:
        keep = box.GetPositionVertical()
      except Exception:
        keep = None
    self.page_shown = page
    self.picked = None
    self.rows_by_id = {}
    _flush(box)
    if not rows:
      self.label(box, self.w('empty'), self.const.TOTOP, {'padTop': 12, 'padLeft': 12})
    for row in rows or ():
      try:
        self.make_row(row)
      except Exception as error:
        _log('ROW', error)
    try:
      box.ScrollToVertical(keep if keep is not None else 0.0)
    except Exception:
      pass
    want, self.want = self.want, None
    if want in self.rows_by_id:
      self.pick(*self.rows_by_id[want])

  def make_row(self, row):
    const = self.const
    tid = _int(_get(row, 'typeId'))
    holder = self.cont(self.listbox, const.TOTOP, {'padBottom': 2}, height=ROW_H, state=const.UI_NORMAL)
    self.icon(holder, tid)
    mods = self.mod_text(_get(row, 'mods', ()))
    if _get(row, 'active') is not True:
      mods += u' - ' + self.w('notLoaded')
    if not self.known(tid):
      mods += u' - ' + self.w('missingInClient')
    for text, width in ((_get(row, 'name', ''), NAME_W), (_get(row, 'groupName', ''), GROUP_W), (mods, 0)):
      extra = {'padLeft': 8, 'top': 10}
      if width:
        extra['width'] = width
      self.label(holder, _str(text), const.TOLEFT, extra)
    try:
      back = _make('fill', None, parent=holder, align=const.TOALL, color=ROW_BACK)
    except Exception:
      back = None
    holder.OnClick = self.guard(self.pick, row, back)
    try:
      holder.OnDblClick = self.guard(self.show_info, tid)
    except Exception:
      pass
    self.rows_by_id[tid] = (row, back)

  def mod_text(self, mods):
    return u', '.join([self.mod_labels.get(mod, _str(mod)) for mod in mods or ()])

  def icon(self, parent, type_id, size=ICON):
    if type_id <= 0:
      return
    try:
      made = _make('icon', None, parent=parent, align=self.const.TOLEFT, width=size, height=size,
        state=self.const.UI_DISABLED)
      try:
        made.LoadIconByTypeID(typeID=type_id, ignoreSize=True)
      except TypeError:
        made.LoadIconByTypeID(typeID=type_id)
    except Exception as error:
      _log('ICON', error)

  def pick(self, row, back):
    if self.picked is not None:
      _tint(self.picked, ROW_BACK)
    self.picked = back
    if back is not None:
      _tint(back, PICK_BACK)
    tid = _int(_get(row, 'typeId'))
    self.note(u'%s %d - %s %s' % (self.w('typeId'), tid, self.w('pack'), _str(_get(row, 'packId', ''))))
    _flush(self.detail)
    self.detail_sig = None
    self.line(LOADING)
    self.request('item', tid)

  def known(self, tid):
    if tid not in self.known_ids:
      try:
        self.known_ids[tid] = _et is not None and bool(_et.GetName(tid))
      except Exception:
        self.known_ids[tid] = False
    return self.known_ids[tid]

  def type_name(self, tid, given=None):
    if given:
      return _str(given)
    if self.known(tid):
      try:
        return _str(_et.GetName(tid))
      except Exception:
        pass
    return u'#%d' % tid

  def show_info(self, tid, vanilla=False):
    if self.info is not None and tid > 0 and (vanilla or self.known(tid)):
      self.info.ShowInfo(tid)

  def jump(self, target):
    self.want = target
    self.filter = dict(FILTER_RESET, text=u'%d' % target)
    _flush(self.bar)
    self.search_row(self.bar)
    try:
      self.edit.SetValue(self.filter['text'])
    except Exception:
      pass
    self.request()

  def line(self, text, head=False):
    return self.label(self.detail, text, self.const.TOTOP, {'padTop': 8 if head else 1, 'padLeft': 6, 'padRight': 6},
      'head' if head else 'label')

  def apply_item(self, reply):
    if _get(reply, 'ok') is not True:
      reason = _str(_get(reply, 'reason', 'INTERNAL'))[:MAX_TEXT]
      text = self.lab('reasons', reason, reason)
      self.note(text)
      _flush(self.detail)
      self.line(text)
      return
    item = _get(reply, 'item', reply)
    sig = _sig(item)
    if sig == self.detail_sig:
      return
    self.detail_sig = sig
    _flush(self.detail)
    self.paint_detail(item)

  def paint_detail(self, item):
    const, box, w = self.const, self.detail, self.w
    tid = _int(_get(item, 'typeId'))
    top = self.cont(box, const.TOTOP, {'padTop': 4}, height=BIG_ICON)
    self.icon(top, tid, BIG_ICON)
    self.label(top, u'%s\n%s %d' % (_str(_get(item, 'name', '')), w('typeId'), tid), const.TOALL, {'padLeft': 8}, 'head')
    buttons = self.cont(box, const.TOTOP, {'padTop': 6}, height=BAR_H)
    source = _int(_get(item, 'sourceTypeId'))
    if self.info is not None and self.known(tid):
      self.button(buttons, w('showInfo'), self.guard(self.show_info, tid), const.TOLEFT, {'padLeft': 6})
    else:
      self.line(w('notOnClient'))
    if self.info is not None and source > 0:
      self.button(buttons, w('showSourceInfo'), self.guard(self.show_info, source, True), const.TOLEFT, {'padLeft': 6})
    for key in ('blueprint', 'product'):
      target = _int(_get(item, key + 'TypeId'))
      if target > 0:
        self.button(buttons, w(key), self.guard(self.jump, target), const.TOLEFT, {'padLeft': 6})
    mods = u', '.join([_str(_get(mod, 'label', _get(mod, 'id', ''))) for mod in _get(item, 'mods', ())])
    if _get(item, 'active') is not True:
      mods += u' - ' + w('notLoaded')
    self.line(u'%s: %s   %s: %s' % (w('mod'), mods, w('pack'), _str(_get(item, 'packId', ''))))
    if source > 0:
      self.line(u'%s: %s (%d)' % (w('sourceType'), self.type_name(source), source))
    self.line(u'%s: %s   %s: %s' % (w('category'), _str(_get(item, 'categoryName', '')),
      w('group'), _str(_get(item, 'groupName', ''))))
    self.line(u'%s: %s   %s: %d   %s: %s' % (w('published'), w('yes' if _get(item, 'published') else 'no'),
      w('marketGroup'), _int(_get(item, 'marketGroupId')), w('basePrice'), _str(_get(item, 'basePrice', 0))))
    self.line(u'%s: %s   %s: %s' % (w('volume'), _str(_get(item, 'volume', 0)),
      w('capacity'), _str(_get(item, 'capacity', 0))))
    description = _str(_get(item, 'description', ''))
    if description:
      self.line(w('description'), True)
      self.line(description)
    attributes = _get(item, 'packAttributes', ())
    if attributes:
      self.line(w('packAttributes'), True)
      for entry in attributes:
        attribute = _int(_get(entry, 'attributeId'))
        self.line(u'%s (%d): %s' % (_str(_get(entry, 'name', '') or u'#%d' % attribute), attribute,
          _str(_get(entry, 'value', ''))))
    effects = _get(item, 'packEffects', ())
    if effects:
      self.line(w('packEffects'), True)
      self.line(u', '.join([_str(effect) for effect in effects]))
    activities = _get(item, 'activities', ())
    if activities:
      self.line(w('activities'), True)
    for activity in activities or ():
      name = _str(_get(activity, 'activity', ''))
      self.line(u'%s - %s %ss' % (self.lab('activity', name, name), w('time'), _str(_get(activity, 'time', 0))), True)
      for key, unit in (('materials', 'x'), ('products', 'x'), ('skills', None)):
        entries = _get(activity, key, ())
        if not entries:
          continue
        self.line(w(key))
        for entry in entries:
          other = _int(_get(entry, 'typeId'))
          name = self.type_name(other, _get(entry, 'name'))
          if unit:
            self.line(u'  %s x%d' % (name, _int(_get(entry, 'quantity'))))
          else:
            self.line(u'  %s %s %d' % (name, w('level'), _int(_get(entry, 'level'))))


class _MbClient(object):
  __notifyevents__ = ['OnSessionChanged', 'OnDisconnect']

  def __init__(self, context):
    self.context = context
    self.active = True
    self.sm = self.session = self.character = self.window = None
    self.registered = []
    self.generation = 0
    try:
      self.build = int(getattr(self.lookup('boot'), 'build', 0))
    except Exception:
      self.build = 0

  def lookup(self, name):
    return self.context.get(name, getattr(_bi, name, None))

  def current(self):
    return self.active and getattr(_bi, _KEY, None) is self

  def live(self, generation):
    return self.current() and generation == self.generation

  def close_window(self):
    window, self.window = self.window, None
    if window is not None:
      window.close()

  def open_window(self, generation):
    try:
      if self.live(generation):
        self.close_window()
        self.window = _MbWindow(self, generation)
        self.window.open()
    except Exception as error:
      _log('ERROR:window', error)
      self.close_window()

  def report(self, items):
    try:
      if self.character:
        self.sm.RemoteSvc(SVC).Report(PROTO, self.build, items)
    except Exception as error:
      _log('REPORT', error)

  def neocom_install(self, generation):
    result = 'error'
    try:
      for step in range(_NEO_TRIES):
        if not self.live(generation):
          return
        if self.sm.IsServiceRunning('neocom'):
          break
        _sleep(_NEO_RETRY_MS)
      else:
        print('MIB_UI:NEOCOM:wait')
        return
      self.neocom_remove()
      made = self.neocom_extension()
      if made is None:
        result = 'ID_TAKEN'
      else:
        neo = self.sm.GetService('neocom')
        state = _neo_state()
        state['cls'] = made[1]
        neo.RegisterFixedButtonExtension(made[0])
        state['ext'] = made[0]
        _neo_rebuild(neo)
        result = 'ok'
    except NoClass:
      result = 'missing'
    except Exception as error:
      result = _err(error)
    print('MIB_UI:NEOCOM:' + result)
    self.report(['neocom:' + result])

  def neocom_extension(self):
    ext, node, button, kind, table = [_neo(key) for key in ('ext', 'btn', 'cls', 'const', 'map')]
    wnd = _window_class(_cls('window'))
    if None in (ext, node, button, kind, table, wnd):
      raise NoClass()
    taken = table.get(NEO_ID)
    if taken is not None and getattr(taken, '_mib_owner', False) is not True:
      return None
    signals = getattr(__import__(ext.__module__, fromlist=['signals']), 'signals', None) or __import__('signals')
    try:
      signal = signals.Signal(signalName='on_visible_changed')
    except TypeError:
      signal = signals.Signal()
    owner = self

    class ModItemsBrowserButton(button):
      _mib_owner = True

      def OnClickCommand(self, *args):
        owner.neocom_click()

    class ModItemsBrowserExtension(ext):
      sort_priority = NEO_SORT
      is_visible = property(lambda self: True)
      on_visible_changed = property(lambda self: signal)

      def create_button_data(self, parent):
        data = node(btnType=kind, wndCls=wnd, btnID=NEO_ID, label=CAPTION, iconPath=_NEO_ICON,
          isRemovable=False, isDraggable=False, parent=parent)
        data.RemoveChildWindow = lambda *args: _neo_close(data)
        return data
    table[NEO_ID] = ModItemsBrowserButton
    return ModItemsBrowserExtension(), ModItemsBrowserButton

  def neocom_remove(self):
    state = _neo_state()
    made = state.pop('ext', None)
    cls = state.pop('cls', None)
    try:
      table = _neo('map') if cls is not None else None
      if table is not None and table.get(NEO_ID) is cls:
        del table[NEO_ID]
    except Exception as error:
      _log('NEOCOM:table', error)
    if made is None:
      return
    try:
      neo = self.sm.GetService('neocom')
      if made in getattr(neo, '_fixedButtonExtensions', (made,)):
        neo.UnregisterFixedButtonExtension(made)
        _neo_rebuild(neo)
    except Exception as error:
      _log('NEOCOM:remove', error)

  def neocom_click(self):
    try:
      if not self.current():
        return
      if self.window is None or not self.window.live():
        _ut.new(self.open_window, self.generation)
      else:
        self.close_window()
    except Exception as error:
      _log('ERROR:neocom', error)

  def neocom_lost(self):
    try:
      made = _neo_state().get('ext')
      exts = getattr(made and self.sm.GetService('neocom'), '_fixedButtonExtensions', None)
      return exts is not None and made not in exts
    except Exception:
      return False

  def neocom_watch(self, generation):
    while self.live(generation):
      _sleep(_NEO_WATCH_MS)
      if self.live(generation) and self.neocom_lost():
        print('MIB_UI:NEOCOM:reinstall:extension')
        self.neocom_install(generation)

  def neocom_start(self):
    if NEOCOM_BUTTON:
      _ut.new(self.neocom_install, self.generation)
      _ut.new(self.neocom_watch, self.generation)
    else:
      self.report(['neocom:off'])

  def dispose(self):
    self.active = False
    self.generation += 1
    self.neocom_remove()
    self.close_window()
    for event in self.registered:
      try:
        self.sm.UnregisterForNotifyEvent(self, event)
      except Exception:
        pass
    self.registered = []

  def run(self):
    try:
      for step in range(_WAIT_STEPS):
        if not self.current():
          return
        self.sm = self.lookup('sm')
        self.session = self.lookup('session')
        if self.sm is not None and self.session is not None:
          break
        _sleep(_WAIT_MS)
      else:
        print('MIB_UI:UNAVAILABLE:WAIT')
        self.dispose()
        return
      if self.build not in BUILDS:
        print('MIB_UI:UNSUPPORTED_BUILD:build=%s' % self.build)
        self.dispose()
        return
      for event in self.__notifyevents__:
        self.sm.RegisterForNotifyEvent(self, event)
        self.registered.append(event)
      self.character = getattr(self.session, 'charid', None)
      self.neocom_start()
    except Exception as error:
      _log('UNAVAILABLE:run', error)
      self.dispose()

  def OnSessionChanged(self, *args):
    try:
      character = getattr(self.session, 'charid', None)
      if not self.current() or character == self.character:
        return
      self.close_window()
      self.neocom_remove()
      self.generation += 1
      self.character = character
      self.neocom_start()
    except Exception as error:
      _log('ERROR:session', error)

  def OnDisconnect(self, *args):
    self.dispose()


try:
  _previous = getattr(_bi, _KEY, None)
  if _previous is not None:
    try:
      _previous.dispose()
    except Exception:
      pass
  _owner = _MbClient(_mib_context)
  setattr(_bi, _KEY, _owner)
  _ut.new(_owner.run)
  print('MIB_UI:DELIVERED:build=%s' % _owner.build)
except Exception:
  print('MIB_UI:UNAVAILABLE:DELIVERY')
