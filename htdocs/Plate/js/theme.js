// Plate theme v0.2: the colour theme and the nutrient row size of every Plate page.
// Loaded in <head> before the page paints so the chosen theme shows with no flash. The choice is device-only and is kept in
// localStorage (key plateTheme); the colours themselves are the [data-theme] blocks in app.css.
// PlateTheme.THEMES lists { id, label, swatches[] } for the Settings picker; get() returns the current id; set(id) saves
// and applies it. Unknown or missing values fall back to the default theme.
// The nutrient row size (tight, normal or large) works the same way: PlateTheme.ROW_SIZES, getRowSize(), setRowSize(id); it is
// the data-rows attribute on the root element (localStorage key plateRowSize) and app.css turns it into row height and text size.
(function (root) {
  'use strict';

  var THEME_VERSION = '0.2';
  var KEY = 'plateTheme';
  var DEFAULT_ID = 'dark-blue';

  // swatches: page background, card, accent, header (for the picker preview); chrome: the browser bar colour
  var THEMES = [
    { id: 'dark-blue', label: 'Dark blue', swatches: ['#0f1720', '#17212d', '#34c38f', '#0b1119'], chrome: '#0f1720' },
    { id: 'picnic', label: 'Picnic', swatches: ['#fbf1dc', '#fffaf0', '#3f8a22', '#d8412f'], chrome: '#d8412f' }
  ];

  var ROW_KEY = 'plateRowSize';
  var ROW_DEFAULT = 'large';
  var ROW_SIZES = [
    { id: 'tight', label: 'Tight' },
    { id: 'normal', label: 'Normal' },
    { id: 'large', label: 'Large' }
  ];

  function find(id) {
    for (var i = 0; i < THEMES.length; i++) if (THEMES[i].id === id) return THEMES[i];
    return null;
  }

  /** The saved theme id, or the default when nothing valid is saved or storage is unavailable. */
  function get() {
    var id = null;
    try { id = root.localStorage.getItem(KEY); } catch (e) { id = null; }
    return find(id) ? id : DEFAULT_ID;
  }

  /** Puts a theme on the page (the root element's data-theme and the browser bar colour). */
  function apply(id) {
    var theme = find(id) || find(DEFAULT_ID);
    root.document.documentElement.setAttribute('data-theme', theme.id);
    var meta = root.document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme.chrome);
  }

  /** Saves and applies a theme; an unknown id is ignored. */
  function set(id) {
    if (!find(id)) return;
    try { root.localStorage.setItem(KEY, id); } catch (e) { /* storage unavailable: the theme lasts until the page closes */ }
    apply(id);
  }

  function findRow(id) {
    for (var i = 0; i < ROW_SIZES.length; i++) if (ROW_SIZES[i].id === id) return ROW_SIZES[i];
    return null;
  }

  /** The saved nutrient row size id, or the default (large) when nothing valid is saved. */
  function getRowSize() {
    var id = null;
    try { id = root.localStorage.getItem(ROW_KEY); } catch (e) { id = null; }
    return findRow(id) ? id : ROW_DEFAULT;
  }

  /** Puts a row size on the page (the root element's data-rows). */
  function applyRowSize(id) {
    root.document.documentElement.setAttribute('data-rows', (findRow(id) || findRow(ROW_DEFAULT)).id);
  }

  /** Saves and applies a row size; an unknown id is ignored. */
  function setRowSize(id) {
    if (!findRow(id)) return;
    try { root.localStorage.setItem(ROW_KEY, id); } catch (e) { /* storage unavailable: the size lasts until the page closes */ }
    applyRowSize(id);
  }

  root.PlateTheme = { THEMES: THEMES, get: get, set: set, apply: apply, ROW_SIZES: ROW_SIZES, getRowSize: getRowSize, setRowSize: setRowSize, version: THEME_VERSION };
  apply(get());
  applyRowSize(getRowSize());
  // The browser-bar meta tag comes after this script in some pages, so set it again once the document is parsed
  root.document.addEventListener('DOMContentLoaded', function () { apply(get()); });
})(window);
