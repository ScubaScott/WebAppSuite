// Plate survey list v0.1: the items collected for the portion survey (card on diag.html).
// Kept in this browser's localStorage under one key; each entry is a survey line (a barcode, or "id <fatsecret
// food id>") plus a label for people to recognize it. Shared by the scan page, the restaurant page and the survey.

(function (root) {
  'use strict';

  const KEY = 'plateSurveyList';

  /** Returns the saved entries as [{ line, label }]; damaged or unavailable storage gives an empty list. */
  function read() {
    try {
      const list = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(list) ? list.filter(function (e) { return e && typeof e.line === 'string'; }) : [];
    } catch (e) {
      return [];
    }
  }

  /** Saves the entries; returns false when storage is unavailable. */
  function write(list) {
    try {
      localStorage.setItem(KEY, JSON.stringify(list));
      return true;
    } catch (e) {
      return false;
    }
  }

  /** True when the line is already in the list. */
  function has(line) {
    return read().some(function (e) { return e.line === line; });
  }

  /** Adds a line once. Returns { ok, added, count }: ok is false when the browser would not store it. */
  function add(line, label) {
    const list = read();
    if (list.some(function (e) { return e.line === line; })) return { ok: true, added: false, count: list.length };
    list.push({ line: line, label: String(label || '').slice(0, 80) });
    return { ok: write(list), added: true, count: list.length };
  }

  /** Empties the list. */
  function clear() { write([]); }

  root.PlateSurveyList = { read: read, has: has, add: add, clear: clear };
})(window);
