// Plate shell v0.1: hash router, bottom navigation, Settings and the module registry.
// A module is { id, label, icon, render(container, shell) }; it registers itself with PlateShell.register() and gets one
// persistent container, so its state survives switching to Settings and back. Settings live in localStorage under
// plateSettings. Routes: #/<module id> and #/settings. All text is inserted with textContent.

const SHELL_VERSION = '0.1';

(function (root) {
  'use strict';

  var SETTINGS_KEY = 'plateSettings';
  var DEFAULTS = { showMissing: false };

  var modules = [];                    // registered modules in nav order
  var containers = {};                 // module id -> its persistent container element
  var rendered = {};                   // module id -> true once render() has run
  var listeners = [];                  // functions called with (key, value) when a setting changes
  var els = {};

  /** Creates an element with optional class and text. */
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  /** Reads all saved settings merged over the defaults. */
  function readSettings() {
    var saved = {};
    try { saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {}; } catch (e) { saved = {}; }
    var out = {};
    Object.keys(DEFAULTS).forEach(function (k) { out[k] = (k in saved) ? saved[k] : DEFAULTS[k]; });
    return out;
  }

  var settings = {
    get: function (key) { return readSettings()[key]; },
    set: function (key, value) {
      var all = readSettings();
      all[key] = value;
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(all)); } catch (e) { /* storage unavailable: the choice lasts until reload */ }
      listeners.forEach(function (fn) { fn(key, value); });
    },
    onChange: function (fn) { listeners.push(fn); }
  };

  /** Adds a module to the shell; it appears in the bottom navigation in registration order. */
  function register(mod) { modules.push(mod); }

  /** The Settings view: switches, links and the list of modules still to come. */
  function renderSettings(container) {
    container.textContent = '';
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

    var tools = el('section', 'card');
    tools.appendChild(el('h2', null, 'Tools'));
    [['compare.html', 'Compare two sources side by side'], ['restaurant.html', 'Classic restaurant search'], ['diag.html', 'Connection checks and portion survey']].forEach(function (l) {
      var a = el('a', 'btn btn--block', l[1]);
      a.href = l[0];
      tools.appendChild(a);
    });
    container.appendChild(tools);

    var soon = el('section', 'card');
    soon.appendChild(el('h2', null, 'Coming next'));
    soon.appendChild(el('p', 'muted', 'Daily log, Recipes and Goals will appear here as modules you can turn on.'));
    container.appendChild(soon);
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

  /** Builds the containers and navigation, then shows the current route. */
  function start() {
    els.view = document.getElementById('view');
    els.nav = document.getElementById('bottomNav');
    els.version = document.getElementById('appVersion');
    if (els.version) els.version.textContent = 'v' + SHELL_VERSION;

    modules.concat([{ id: 'settings', label: 'Settings' }]).forEach(function (m) {
      var c = el('div', 'module');
      c.hidden = true;
      els.view.appendChild(c);
      containers[m.id] = c;
      var a = el('a', 'bottom-nav__item', m.label);
      a.href = '#/' + m.id;
      a.setAttribute('data-route', m.id);
      els.nav.appendChild(a);
    });
    var gear = document.getElementById('settingsGearBtn');
    if (gear) gear.addEventListener('click', function () { location.hash = '#/settings'; });
    window.addEventListener('hashchange', show);
    show();
  }

  var api = { register: register, settings: settings, version: SHELL_VERSION };
  root.PlateShell = api;
  document.addEventListener('DOMContentLoaded', start);
})(window);
