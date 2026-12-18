// Plate shell v0.3: hash router, bottom navigation, Settings, the module registry and account sync wiring.
// A module is { id, label, icon, render(container, shell) }; it registers itself with PlateShell.register() and gets one
// persistent container, so its state survives switching to Settings and back. Routes: #/<module id> and #/settings.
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

const SHELL_VERSION = '0.3';

(function (root) {
  'use strict';

  var SETTINGS_KEY = 'plateSettings';          // device-only settings (and the pre-sync copy of showMissing)
  var SYNC_SWITCH_KEY = 'plate_sync_on';       // "0" when the user turned sync off on this device
  var OWNER_KEY = 'plate_data_owner';          // username whose records are stored on this device
  var DEFAULTS = { showMissing: false, devTools: false };
  var SYNCED_KEYS = ['showMissing'];           // stored in the synced settings record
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
  function register(mod) { modules.push(mod); }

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
    close.addEventListener('click', function () { location.hash = '#/' + (lastModule || (modules[0] && modules[0].id) || ''); });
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
    container.appendChild(card);

    renderAccountCards(container);

    var soon = el('section', 'card');
    soon.appendChild(el('h2', null, 'Coming next'));
    soon.appendChild(el('p', 'muted', 'Daily log, Recipes and Goals will appear here as modules you can turn on.'));
    container.appendChild(soon);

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

  /** The route id for the current hash (defaults to the first module). */
  function currentRoute() {
    var m = /^#\/([a-z]+)/.exec(location.hash);
    var id = m ? m[1] : '';
    if (id === 'settings' || modules.some(function (x) { return x.id === id; })) return id;
    return modules.length ? modules[0].id : 'settings';
  }

  /** Shows the container for the current route, rendering a module the first time it is opened. */
  function show() {
    var route = currentRoute();
    Object.keys(containers).forEach(function (id) { containers[id].hidden = (id !== route); });
    if (route === 'settings') {
      renderSettings(containers.settings);
    } else if (!rendered[route]) {
      rendered[route] = true;
      modules.filter(function (m) { return m.id === route; })[0].render(containers[route], api);
    }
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

    modules.concat([{ id: 'settings', label: 'Settings', hidden: true }]).forEach(function (m) {
      var c = el('div', 'module');
      c.hidden = true;
      els.view.appendChild(c);
      containers[m.id] = c;
      if (m.hidden) return;                                  // Settings opens from the header gear, not the navigation
      var a = el('a', 'bottom-nav__item', m.label);
      a.href = '#/' + m.id;
      a.setAttribute('data-route', m.id);
      els.nav.appendChild(a);
    });
    els.nav.hidden = modules.length < 2;                      // one module needs no navigation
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

  var api = { register: register, settings: settings, version: SHELL_VERSION, store: PlateStore, getSync: function () { return sync; } };
  root.PlateShell = api;
  document.addEventListener('DOMContentLoaded', start);
})(window);
