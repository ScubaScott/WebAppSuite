// Plate shell v1.6: hash router, bottom navigation, Settings, the module registry and account sync wiring.
// A module is { id, label, reachable, defaultOn, about, services, render(container, shell) }; it registers itself with
// PlateShell.register() and gets one persistent container, so its state survives switching to Settings and back.
// render() may return { onShow(context, info) }, called every time the module's route is shown (context is the one-shot
// object passed to shell.go(), or null; info is { arg, fromSettings }). Each module's tab is
// switched on or off in Settings > Modules, except the start page, which is always on. A reachable module (Lookup) can
// still be opened by other modules while its tab is off. A module may offer services ({ 'log.add': fn }) that other modules reach with
// shell.service(name), which is undefined while the offering module is off, so modules never depend on each other directly.
// Routes: #/<module id>[/<argument>] and #/settings.
// Settings opens from the header gear and has a Close button that returns to the module the user came from. The bottom
// navigation lists modules only and is hidden while there is just one. Developer tools (Compare, Restaurant, Checks,
// Debug) are hidden until the version line in Settings is tapped five times. All text is inserted with textContent.
//
// Settings values: the keys in SYNCED_KEYS live in the "settings" record of PlateStore (IndexedDB) and sync to the
// server when the user is signed in; the keys in DEVICE_KEYS stay in localStorage under plateSettings.
// Sync: PlateSync (js/sync.js) copies the store to api/plate.php for the signed-in suite profile. It starts
// automatically after sign-in unless the device switch (localStorage plate_sync_on) is off. localStorage plate_data_owner
// names the profile whose records are on this device; a different profile signing in is asked before the records are
// removed.

const SHELL_VERSION = '1.7';

(function (root) {
  'use strict';

  var SETTINGS_KEY = 'plateSettings';          // device-only settings (and the pre-sync copy of showMissing)
  var SYNC_SWITCH_KEY = 'plate_sync_on';       // "0" when the user turned sync off on this device
  var OWNER_KEY = 'plate_data_owner';          // username whose records are stored on this device
  var DEFAULTS = { showMissing: false, devTools: false, enabledModules: {}, homeModule: 'log', weekStart: 0, moduleOrder: [], shownNutrients: null, waterCups: 10 };
  var SYNCED_KEYS = ['showMissing', 'enabledModules', 'homeModule', 'weekStart', 'moduleOrder', 'shownNutrients', 'waterCups'];   // stored in the synced settings record
  var DEV_TAPS = 5;                            // taps on the version line that reveal the developer tools
  var EPOCH = '1970-01-01T00:00:00.000Z';      // updated_at for a migrated record, so a server copy always wins

  var modules = [];                    // registered modules in nav order
  var containers = {};                 // module id -> its persistent container element
  var rendered = {};                   // module id -> true once render() has run
  var listeners = [];                  // functions called with (key, value) when a setting changes
  var els = {};
  var lastModule = '';                 // the module shown before Settings opened, for the Close button
  var values = {};                     // current setting values (see loadSettings)
  var sync = null;                     // the PlateSync controller, created in start()
  var syncStatusEl = null;             // the status line in Settings, refreshed as sync changes
  var profileHold = false;             // true while the user declined to replace another profile's data on this device
  var reconciling = null;              // promise of the profile check in progress
  var instances = {};                  // module id -> what its render() returned ({ onShow })
  var services = {};                   // service name -> { module id, function }
  var pendingContext = null;           // one-shot context handed to the next module shown (see go())
  var shownRoute = '';                 // the route on screen
  var dataListeners = [];              // functions called when stored records changed from outside the module (sync, profile switch)

  /** Creates an element with optional class and text. */
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  /** Reads a localStorage value, or null when storage is unavailable. */
  function lsGet(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function lsSet(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* storage unavailable: the choice lasts until reload */ } }
  function lsDel(key) { try { localStorage.removeItem(key); } catch (e) { /* nothing to remove */ } }

  /** The signed-in suite profile ({ username, token }) or null. */
  function sessionUser() {
    var u = root.SuiteProfile ? root.SuiteProfile.getUser() : null;
    return u && u.token ? u : null;
  }

  /** The shared dialog component (a top-level const in suite-dialog.js, so not on window), or null when it is missing. */
  function dialogs() { return typeof SuiteDialog !== 'undefined' ? SuiteDialog : null; }

  /** Reads the device-only settings saved in localStorage. */
  function readDeviceSettings() {
    var saved = {};
    try { saved = JSON.parse(lsGet(SETTINGS_KEY) || '{}') || {}; } catch (e) { saved = {}; }
    return saved;
  }

  /** Fills `values` from the defaults, the device settings and the synced settings record. */
  async function loadSettings() {
    var device = readDeviceSettings();
    var rec = null;
    try {
      (await PlateStore.getAll('settings')).forEach(function (r) { if (r.id === 'settings' && !r.deleted) rec = r; });
    } catch (e) { rec = null; }
    // A showMissing choice made before the store existed moves into the synced record (epoch time: a server copy wins)
    if (!rec && device.showMissing === true) {
      rec = { id: 'settings', updated_at: EPOCH, deleted: false, showMissing: true };
      try { await PlateStore.put('settings', rec, { remote: true }); } catch (e) { /* kept in memory below */ }
    }
    Object.keys(DEFAULTS).forEach(function (k) {
      var from = SYNCED_KEYS.indexOf(k) >= 0 ? rec : device;
      values[k] = (from && k in from) ? from[k] : DEFAULTS[k];
    });
  }

  /** Writes the synced settings record from the current values. */
  function saveSyncedSettings() {
    var rec = { id: 'settings', updated_at: PlateStore.nowIso(), deleted: false };
    SYNCED_KEYS.forEach(function (k) { rec[k] = values[k]; });
    return PlateStore.put('settings', rec).catch(function () { /* the value stays in memory until reload */ });
  }

  /** Writes the device-only settings to localStorage. */
  function saveDeviceSettings() {
    var out = {};
    Object.keys(DEFAULTS).forEach(function (k) { if (SYNCED_KEYS.indexOf(k) < 0) out[k] = values[k]; });
    lsSet(SETTINGS_KEY, JSON.stringify(out));
  }

  var settings = {
    get: function (key) { return (key in values) ? values[key] : DEFAULTS[key]; },
    set: function (key, value) {
      values[key] = value;
      if (SYNCED_KEYS.indexOf(key) >= 0) saveSyncedSettings(); else saveDeviceSettings();
      listeners.forEach(function (fn) { fn(key, value); });
    },
    onChange: function (fn) { listeners.push(fn); }
  };
  Object.keys(DEFAULTS).forEach(function (k) { values[k] = DEFAULTS[k]; });

  /* ------------------------------------------------------------ account sync */

  /** True unless the user turned sync off on this device. */
  function syncSwitchOn() { return lsGet(SYNC_SWITCH_KEY) !== '0'; }

  /** Number of live records stored on this device (all record types). */
  async function countLocalRecords() {
    var n = 0;
    for (var i = 0; i < PlateStore.storeNames.length; i++) {
      (await PlateStore.getAll(PlateStore.storeNames[i])).forEach(function (r) { if (!r.deleted) n += 1; });
    }
    return n;
  }

  /**
   * Makes the data on this device and the signed-in profile agree: a different profile than the one whose records are
   * stored here is asked before those records are removed; then sync is switched on for the profile (unless the user
   * turned it off on this device).
   */
  function reconcileProfile() {
    if (!sync) return Promise.resolve();
    if (reconciling) return reconciling;
    reconciling = (async function () {
      try {
        var user = sessionUser();
        if (!user) { sync.sessionChanged(); return; }                       // signed out: sync pauses, data stays
        var owner = lsGet(OWNER_KEY);
        if (owner && owner !== user.username) {
          var count = await countLocalRecords();
          var pending = sync.getState().pending;
          var text = 'This phone holds Plate data for "' + owner + '" (' + count + ' saved ' + (count === 1 ? 'record' : 'records') + ').';
          if (pending) text += '\n' + pending + ' of ' + (pending === 1 ? 'them has' : 'them have') + ' not reached the server yet and would be lost.';
          text += '\nSigning in as "' + user.username + '" removes that data from this phone. It stays on the server for "' + owner + '".';
          var ok = dialogs() ? await dialogs().confirm(text, {
            title: 'Replace data on this phone?', confirmLabel: 'Remove and continue', cancelLabel: 'Cancel', danger: true, defaultCancel: true
          }) : false;
          if (!ok) { profileHold = true; sync.sessionChanged(); refreshSyncStatus(); return; }
          await sync.disable();
          await PlateStore.clearAll();
          await loadSettings();
          notifyAllSettings();
        }
        profileHold = false;
        lsSet(OWNER_KEY, user.username);
        if (syncSwitchOn() && !sync.getState().enabled) await sync.enable(); else sync.sessionChanged();
      } finally {
        reconciling = null;
        refreshSyncStatus();
      }
    })();
    return reconciling;
  }

  /** Tells every listener the current value of every setting and redraws Settings if it is open (after the store changed). */
  function notifyAllSettings() {
    Object.keys(values).forEach(function (k) { listeners.forEach(function (fn) { fn(k, values[k]); }); });
    dataListeners.forEach(function (fn) { fn(); });
    if (containers.settings && currentRoute() === 'settings') renderSettings(containers.settings);
  }

  /** Records arrived from the server: reload the settings and refresh whatever shows them. */
  async function remoteApplied() {
    await loadSettings();
    notifyAllSettings();
  }

  /** One line describing the sync state for the Settings screen. */
  function syncStatusText() {
    var user = sessionUser();
    var st = sync ? sync.getState() : null;
    if (!user) return 'Not signed in: your data stays on this phone.';
    if (profileHold) return 'Paused: this phone holds data for another profile.';
    if (!syncSwitchOn()) return 'Sync is off on this device.';
    if (!st || !st.enabled) return st && st.error ? 'Sync is off: ' + st.error : 'Sync is starting.';
    if (st.status === 'syncing') return 'Syncing...';
    if (st.status === 'error') return 'Could not sync: ' + st.error;
    if (st.status === 'signed-out') return 'Signed out: sign in again to resume.';
    if (st.status === 'blocked') return 'Paused: this phone holds data for another profile.';
    var line = 'Up to date';
    if (st.lastSyncedAt) line += ' (last synced ' + new Date(st.lastSyncedAt).toLocaleString() + ')';
    if (st.pending) line += ', ' + st.pending + ' waiting to send';
    return line + '.';
  }

  /** Refreshes the status line in Settings, if it is on screen. */
  function refreshSyncStatus() {
    if (syncStatusEl && document.body.contains(syncStatusEl)) syncStatusEl.textContent = syncStatusText();
  }

  /** Switches sync on or off for this device (the Settings switch). */
  async function setSyncSwitch(on) {
    lsSet(SYNC_SWITCH_KEY, on ? '1' : '0');
    if (!sync) return;
    if (on) await reconcileProfile();
    else await sync.disable();
    refreshSyncStatus();
  }

  /** Deletes the server copy for the signed-in profile and turns sync off on this device. */
  async function deleteServerCopy() {
    var ok = await dialogs().confirm(
      'Your Plate data on the server is deleted and sync turns off. The data on this phone stays.',
      { title: 'Delete the server copy?', confirmLabel: 'Delete server copy', danger: true, defaultCancel: true });
    if (!ok) return;
    var result = await sync.disable({ deleteServerCopy: true });
    if (!result.ok) { await dialogs().alert(result.error || 'The server copy could not be deleted.', { title: 'Not deleted' }); return; }
    lsSet(SYNC_SWITCH_KEY, '0');
    renderSettings(containers.settings);
  }

  /** Deletes every Plate record on this phone and resets the settings. */
  async function deleteDeviceData() {
    var ok = await dialogs().confirm(
      'Everything Plate saved on this phone is deleted and the settings go back to their defaults. Data already on the server is not touched, and sync turns off on this phone so the data does not come straight back.',
      { title: 'Delete all data on this phone?', confirmLabel: 'Delete phone data', danger: true, defaultCancel: true });
    if (!ok) return;
    await sync.disable();
    await PlateStore.clearAll();
    [SETTINGS_KEY, OWNER_KEY, 'plateViewSections', 'plateLastUnit'].forEach(lsDel);
    lsSet(SYNC_SWITCH_KEY, '0');
    Object.keys(DEFAULTS).forEach(function (k) { values[k] = DEFAULTS[k]; });
    notifyAllSettings();
    profileHold = false;
    renderSettings(containers.settings);
  }

  /** Adds a module to the shell; it appears in the bottom navigation in registration order. */
  function register(mod) {
    modules.push(mod);
    Object.keys(mod.services || {}).forEach(function (name) { services[name] = { module: mod.id, fn: mod.services[name] }; });
  }

  /** The start page: the chosen homeModule, or the first registered module when that id is unknown. */
  function homeId() {
    var home = values.homeModule;
    if (modules.some(function (m) { return m.id === home; })) return home;
    return modules.length ? modules[0].id : 'settings';
  }

  /** True when the module has a tab: the start page always (so a tab is always left), any other by the synced
   *  enabledModules setting (default: its defaultOn). */
  function isEnabled(id) {
    var mod = modules.filter(function (m) { return m.id === id; })[0];
    if (!mod) return false;
    if (id === homeId()) return true;
    var chosen = values.enabledModules;
    if (chosen && typeof chosen[id] === 'boolean') return chosen[id];
    return mod.defaultOn !== false;
  }

  /** True when the module's screen can be opened: it has a tab, or it is reachable from other modules without one. */
  function isOpenable(id) {
    return isEnabled(id) || modules.some(function (m) { return m.id === id && !!m.reachable; });
  }

  /** All modules in the user's chosen order (moduleOrder setting); ids not listed follow in registration order. */
  function orderedModules() {
    var order = Array.isArray(values.moduleOrder) ? values.moduleOrder : [];
    function rank(m) {
      var i = order.indexOf(m.id);
      return i < 0 ? order.length + modules.indexOf(m) : i;
    }
    return modules.slice().sort(function (a, b) { return rank(a) - rank(b); });
  }

  /** The enabled modules in the user's order. */
  function enabledModules() { return orderedModules().filter(function (m) { return isEnabled(m.id); }); }

  /** A function offered by an enabled module, or undefined. */
  function service(name) {
    var s = services[name];
    return (s && isEnabled(s.module)) ? s.fn : undefined;
  }

  /** Opens a module, handing it a one-shot context; arg becomes the route argument (#/log/2026-12-17). */
  function go(id, context, arg) {
    pendingContext = context || null;
    var target = '#/' + id + (arg ? '/' + arg : '');
    if (location.hash === target) show(); else location.hash = target;
  }

  /** Rebuilds the bottom navigation from the enabled modules; it is hidden while one module is on. */
  function buildNav() {
    if (!els.nav) return;
    els.nav.textContent = '';
    var list = enabledModules();
    list.forEach(function (m) {
      var a = el('a', 'bottom-nav__item', m.label);
      a.href = '#/' + m.id;
      a.setAttribute('data-route', m.id);
      els.nav.appendChild(a);
    });
    els.nav.hidden = list.length < 2;
  }

  /**
   * Lets a module row be moved by dragging its handle (or with the up and down arrow keys while the handle has focus);
   * the new order is saved to the moduleOrder setting.
   */
  function makeSortable(table, handle, row) {
    var startOrder = '';
    function ids() { return Array.prototype.map.call(table.children, function (r) { return r.getAttribute('data-module'); }); }
    function commit() {
      if (ids().join() === startOrder) return;
      var id = row.getAttribute('data-module');
      settings.set('moduleOrder', ids());                   // redraws Settings, so focus goes back to the moved handle
      var next = document.querySelector('.module-row[data-module="' + id + '"] .module-row__handle');
      if (next) next.focus();
    }
    handle.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      startOrder = ids().join();
      row.classList.add('is-dragging');
      try { handle.setPointerCapture(e.pointerId); } catch (err) { /* the drag still works while the pointer stays on the handle */ }
      function move(ev) {
        // Put the dragged row before the first other row whose middle is below the pointer
        var before = null;
        Array.prototype.some.call(table.children, function (r) {
          if (r === row) return false;
          var box = r.getBoundingClientRect();
          if (ev.clientY < box.top + box.height / 2) { before = r; return true; }
          return false;
        });
        if (before !== row.nextElementSibling) {
          table.insertBefore(row, before);
          try { handle.setPointerCapture(ev.pointerId); } catch (err) { /* capture is lost when the row moves in the page */ }
        }
      }
      function end() {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', end);
        document.removeEventListener('pointercancel', end);
        row.classList.remove('is-dragging');
        commit();
      }
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', end);
      document.addEventListener('pointercancel', end);
    });
    handle.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      startOrder = ids().join();
      if (e.key === 'ArrowUp' && row.previousElementSibling) table.insertBefore(row, row.previousElementSibling);
      if (e.key === 'ArrowDown' && row.nextElementSibling) table.insertBefore(row.nextElementSibling, row);
      commit();
    });
  }

  /** The Modules card of Settings: a table of modules (drag handle, on/off, name and description) and the home module choice. */
  function renderModulesCard(container) {
    if (!modules.length) return;
    var card = el('section', 'card');
    card.appendChild(el('h2', null, 'Modules'));
    card.appendChild(el('p', 'muted small', 'Drag a handle to change the order of the tabs.'));
    var table = el('div', 'module-table');
    orderedModules().forEach(function (m) {
      var row = el('div', 'module-row');
      row.setAttribute('data-module', m.id);
      var handle = el('button', 'module-row__handle', '≡');
      handle.type = 'button';
      handle.setAttribute('aria-label', 'Move ' + m.label + ' (drag, or use the up and down arrow keys)');
      var label = el('label', 'module-row__main');
      var box = el('input');
      box.type = 'checkbox';
      box.checked = isEnabled(m.id);
      box.disabled = (m.id === homeId());                 // the start page cannot be switched off
      box.addEventListener('change', function () {
        var next = Object.assign({}, values.enabledModules);
        next[m.id] = box.checked;
        settings.set('enabledModules', next);
      });
      var text = el('span', 'module-row__text');
      text.appendChild(el('span', 'module-row__name', m.label + (m.id === homeId() ? ' (start page)' : '')));
      if (m.about) text.appendChild(el('span', 'muted small', m.about));
      label.append(box, text);
      row.append(handle, label);
      table.appendChild(row);
      makeSortable(table, handle, row);
    });
    card.appendChild(table);
    if (modules.length > 1) {
      var label = el('label', 'field-label', 'Open Plate on');
      label.setAttribute('for', 'homeSelect');
      var select = el('select', 'text-input');
      select.id = 'homeSelect';
      orderedModules().forEach(function (m) {
        var o = el('option', null, m.label);
        o.value = m.id;
        o.selected = (m.id === homeId());
        select.appendChild(o);
      });
      select.addEventListener('change', function () { settings.set('homeModule', select.value); });
      card.append(label, select);
    }
    container.appendChild(card);
  }

  /** Downloads the live log entries as CSV or JSON. */
  async function exportLog(kind) {
    var entries = await PlateStore.getAll('log_entries');
    var goals = await PlateStore.getAll('goals');
    var recipes = await PlateStore.getAll('recipes');
    var water = await PlateStore.getAll('water');
    var live = function (r) { return !r.deleted; };
    // The CSV holds log entries only; the JSON also holds the goals, saved meals, recipes and water
    if (!entries.some(live) && !(kind !== 'csv' && (goals.some(live) || recipes.some(live) || water.some(live)))) {
      if (dialogs()) await dialogs().alert('There are no log entries to export yet.', { title: 'Nothing to export' });
      return;
    }
    var csv = kind === 'csv';
    var text = csv ? '\uFEFF' + PlateLogCore.toCsv(entries) : PlateLogCore.toJson(entries, goals, recipes, water);
    var blob = new Blob([text], { type: csv ? 'text/csv;charset=utf-8' : 'application/json' });
    var link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'plate-log-' + PlateLogCore.dayKey(new Date()) + (csv ? '.csv' : '.json');
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(link.href); }, 10000);
  }

  /** The Account, Sync and Your data cards of the Settings view. */
  function renderAccountCards(container) {
    var user = sessionUser();

    var account = el('section', 'card');
    account.appendChild(el('h2', null, 'Account'));
    account.appendChild(el('p', null, user ? 'Signed in as ' + user.username + '.' : 'Not signed in.'));
    account.appendChild(el('p', 'muted small', user
      ? 'Sign out from the Apps page. Your data stays on this phone when you sign out.'
      : 'Plate works without an account. Sign in from the Apps page to keep your data in sync across devices.'));
    var apps = el('a', 'btn btn--block', user ? 'Open the Apps page' : 'Sign in on the Apps page');
    apps.href = '../index.html';
    account.appendChild(apps);
    container.appendChild(account);

    var syncCard = el('section', 'card');
    syncCard.appendChild(el('h2', null, 'Sync'));
    var row = el('label', 'check-row');
    var box = el('input');
    box.type = 'checkbox';
    box.checked = syncSwitchOn();
    box.addEventListener('change', function () { setSyncSwitch(box.checked); });
    row.appendChild(box);
    row.appendChild(el('span', null, 'Sync my data when signed in'));
    syncCard.appendChild(row);
    syncStatusEl = el('p', 'muted small', syncStatusText());
    syncCard.appendChild(syncStatusEl);
    var now = el('button', 'btn btn--block', 'Sync now');
    now.type = 'button';
    now.disabled = !user || !sync;
    now.addEventListener('click', function () { sync.syncNow().then(refreshSyncStatus); });
    syncCard.appendChild(now);
    syncCard.appendChild(el('p', 'muted small', 'The copy on the server can be read by the site administrator. Food data from Open Food Facts, USDA and fatsecret is never stored there, only what you save in Plate.'));
    if (!PlateStore.isPersistent()) {
      syncCard.appendChild(el('p', 'small warn-text', 'This browser is not keeping Plate data between visits.'));
    }
    container.appendChild(syncCard);

    var data = el('section', 'card');
    data.appendChild(el('h2', null, 'Your data'));
    if (user) {
      var delServer = el('button', 'btn btn--block', 'Delete the server copy');
      delServer.type = 'button';
      delServer.addEventListener('click', deleteServerCopy);
      data.appendChild(delServer);
    }
    if (root.PlateLogCore) {
      [['csv', 'Export log (CSV)'], ['json', 'Export log (JSON)']].forEach(function (x) {
        var b = el('button', 'btn btn--block', x[1]);
        b.type = 'button';
        b.addEventListener('click', function () { exportLog(x[0]); });
        data.appendChild(b);
      });
    }
    var delDevice = el('button', 'btn btn--block', 'Delete all data on this phone');
    delDevice.type = 'button';
    delDevice.addEventListener('click', deleteDeviceData);
    data.appendChild(delDevice);
    container.appendChild(data);
  }

  /** The Settings view: Close button, switches, version line (hidden tools unlock) and what is coming. */
  function renderSettings(container) {
    container.textContent = '';
    var top = el('div', 'settings-top');
    top.appendChild(el('h2', null, 'Settings'));
    var close = el('button', 'btn', 'Close');
    close.type = 'button';
    close.addEventListener('click', function () { location.hash = '#/' + (lastModule && isOpenable(lastModule) ? lastModule : homeId()); });
    top.appendChild(close);
    container.appendChild(top);

    var card = el('section', 'card');
    card.appendChild(el('h2', null, 'Display'));
    var row = el('label', 'check-row');
    var box = el('input');
    box.type = 'checkbox';
    box.checked = !!settings.get('showMissing');
    box.addEventListener('change', function () { settings.set('showMissing', box.checked); });
    row.appendChild(box);
    row.appendChild(el('span', null, 'Show nutrients the source did not provide'));
    card.appendChild(row);
    card.appendChild(el('p', 'muted small', 'Off by default: only nutrients the source actually reports are listed.'));
    var weekLabel = el('label', 'field-label', 'Week starts on');
    weekLabel.setAttribute('for', 'weekStartSelect');
    var weekSelect = el('select', 'text-input');
    weekSelect.id = 'weekStartSelect';
    ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].forEach(function (name, i) {
      var o = el('option', null, name);
      o.value = String(i);
      o.selected = (Number(settings.get('weekStart')) === i);
      weekSelect.appendChild(o);
    });
    weekSelect.addEventListener('change', function () { settings.set('weekStart', Number(weekSelect.value)); });
    card.append(weekLabel, weekSelect);

    // Theme picker: one button per theme with a swatch strip; the choice applies at once and stays on this device
    card.appendChild(el('p', 'field-label', 'Theme'));
    var themes = el('div', 'theme-picker');
    themes.setAttribute('role', 'group');
    themes.setAttribute('aria-label', 'Theme');
    function drawThemes() {
      themes.textContent = '';
      var current = PlateTheme.get();
      PlateTheme.THEMES.forEach(function (t) {
        var b = el('button', 'theme-choice' + (t.id === current ? ' is-selected' : ''));
        b.type = 'button';
        b.setAttribute('aria-pressed', t.id === current ? 'true' : 'false');
        b.setAttribute('data-theme-id', t.id);
        var strip = el('span', 'theme-choice__swatches');
        t.swatches.forEach(function (c) {
          var dot = el('span', 'theme-choice__dot');
          dot.style.background = c;
          strip.appendChild(dot);
        });
        b.append(strip, el('span', 'theme-choice__name', t.label));
        b.addEventListener('click', function () { PlateTheme.set(t.id); drawThemes(); });
        themes.appendChild(b);
      });
    }
    drawThemes();
    card.appendChild(themes);

    // Nutrient row size: Tight and Normal make the bar rows shorter; the choice applies at once and stays on this device
    card.appendChild(el('p', 'field-label', 'Nutrient row size'));
    var sizes = el('div', 'size-picker');
    sizes.setAttribute('role', 'group');
    sizes.setAttribute('aria-label', 'Nutrient row size');
    function drawSizes() {
      sizes.textContent = '';
      var current = PlateTheme.getRowSize();
      PlateTheme.ROW_SIZES.forEach(function (z) {
        var b = el('button', 'size-choice' + (z.id === current ? ' is-selected' : ''), z.label);
        b.type = 'button';
        b.setAttribute('aria-pressed', z.id === current ? 'true' : 'false');
        b.addEventListener('click', function () { PlateTheme.setRowSize(z.id); drawSizes(); });
        sizes.appendChild(b);
      });
    }
    drawSizes();
    card.appendChild(sizes);
    container.appendChild(card);

    renderModulesCard(container);
    renderAccountCards(container);

    // Developer tools stay hidden until the version line is tapped DEV_TAPS times
    if (settings.get('devTools')) {
      var tools = el('section', 'card');
      tools.appendChild(el('h2', null, 'Developer tools'));
      [['compare.html', 'Compare two sources side by side'], ['restaurant.html', 'Classic restaurant search'],
       ['diag.html', 'Connection checks'], ['debug.html', 'Debug: portion survey']].forEach(function (l) {
        var a = el('a', 'btn btn--block', l[1]);
        a.href = l[0];
        tools.appendChild(a);
      });
      var hide = el('button', 'btn btn--block', 'Hide developer tools');
      hide.type = 'button';
      hide.addEventListener('click', function () { settings.set('devTools', false); renderSettings(container); });
      tools.appendChild(hide);
      container.appendChild(tools);
    }
    var taps = 0;
    var ver = el('button', 'version-line', 'Plate v' + SHELL_VERSION);
    ver.type = 'button';
    ver.addEventListener('click', function () {
      taps += 1;
      if (taps >= DEV_TAPS && !settings.get('devTools')) { settings.set('devTools', true); renderSettings(container); }
    });
    container.appendChild(ver);
  }

  /** Splits the current hash into { id, arg }: #/log/2026-12-17 gives { id: 'log', arg: '2026-12-17' }. */
  function parseRoute() {
    var m = /^#\/([a-z]+)(?:\/([^?]*))?/.exec(location.hash);
    return { id: m ? m[1] : '', arg: m && m[2] ? decodeURIComponent(m[2]) : '' };
  }

  /** The route id for the current hash; an unknown or switched-off module falls back to the home module. */
  function currentRoute() {
    var id = parseRoute().id;
    if (id === 'settings' || (id && isOpenable(id))) return id;
    return homeId();
  }

  /** Shows the container for the current route, rendering a module the first time it is opened. */
  function show() {
    var route = currentRoute();
    var arg = (parseRoute().id === route) ? parseRoute().arg : '';
    var fromSettings = (shownRoute === 'settings');
    Object.keys(containers).forEach(function (id) { containers[id].hidden = (id !== route); });
    if (route === 'settings') {
      renderSettings(containers.settings);
    } else {
      lastModule = route;
      if (!rendered[route]) {
        rendered[route] = true;
        instances[route] = modules.filter(function (m) { return m.id === route; })[0].render(containers[route], api) || {};
      }
      var context = pendingContext;
      pendingContext = null;
      if (instances[route].onShow) instances[route].onShow(context, { arg: arg, fromSettings: fromSettings });
    }
    shownRoute = route;
    // With a single tab the navigation is hidden, except on a screen without a tab, so there is a way back
    var tabs = enabledModules();
    els.nav.hidden = tabs.length < 2 && (route === 'settings' || tabs.some(function (m) { return m.id === route; }));
    Array.prototype.forEach.call(els.nav.querySelectorAll('a'), function (a) {
      var on = a.getAttribute('data-route') === route;
      a.classList.toggle('is-active', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
  }

  /** Opens the store and loads settings, builds the containers and navigation, starts sync, then shows the current route. */
  async function start() {
    await PlateStore.open();
    await loadSettings();
    els.view = document.getElementById('view');
    els.nav = document.getElementById('bottomNav');
    els.version = document.getElementById('appVersion');
    if (els.version) els.version.textContent = 'v' + SHELL_VERSION;

    // One persistent container per module (Settings included); the navigation lists only the enabled modules
    modules.concat([{ id: 'settings' }]).forEach(function (m) {
      var c = el('div', 'module');
      c.hidden = true;
      els.view.appendChild(c);
      containers[m.id] = c;
    });
    buildNav();
    settings.onChange(function (key) {
      if (key !== 'enabledModules' && key !== 'homeModule' && key !== 'moduleOrder') return;
      buildNav();
      if (currentRoute() === 'settings') renderSettings(containers.settings);
    });
    var gear = document.getElementById('settingsGearBtn');
    if (gear) gear.addEventListener('click', function () { location.hash = '#/settings'; });
    window.addEventListener('hashchange', show);

    // Account sync: created after the store is open; nothing is sent unless a profile is signed in
    sync = PlateSync.create({
      store: PlateStore,
      fetch: function (url, init) { return window.fetch(url, init); },
      apiUrl: '../api/plate.php',
      getSession: function () { var u = sessionUser(); return u ? { username: u.username, token: u.token } : null; },
      storage: { getItem: lsGet, setItem: lsSet, removeItem: lsDel },
      onRemoteApplied: remoteApplied,
      onStatus: refreshSyncStatus
    });
    sync.start();
    window.addEventListener('suite-profile-changed', function () { reconcileProfile(); });
    show();
    reconcileProfile();
    if (root.SuiteProfile) root.SuiteProfile.renderFooterIndicator(document.querySelector('.app-footer'));
  }

  var api = {
    register: register, settings: settings, version: SHELL_VERSION, store: PlateStore, getSync: function () { return sync; },
    service: service, go: go, isEnabled: isEnabled,
    /** Registers fn to be called when stored records changed from outside the module (sync, profile switch, delete all). */
    onDataChanged: function (fn) { dataListeners.push(fn); }
  };
  root.PlateShell = api;
  document.addEventListener('DOMContentLoaded', start);
})(window);
