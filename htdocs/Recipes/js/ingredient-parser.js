// Recipes ingredient parser v1.2: pure functions, no DOM and no storage.
// Turns typed or pasted lines ("1 1/2 cups flour, sifted", "1 (14 oz) can tomatoes", "For the sauce:") into
// ingredient parts: { type, amount, amount_max, unit, item, note, scalable, original }. Also reads amounts and
// splits pasted directions into steps.
(function (root) {
  'use strict';

  var PARSER_VERSION = '1.2';
  var node = typeof module !== 'undefined' && module.exports;
  var U = node ? require('./units.js') : root.RecipeUnits;

  var GLYPHS = { '½': '1/2', '⅓': '1/3', '⅔': '2/3', '¼': '1/4', '¾': '3/4', '⅕': '1/5', '⅖': '2/5', '⅗': '3/5',
    '⅘': '4/5', '⅙': '1/6', '⅚': '5/6', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8' };
  var NUMBER = '(?:\\d+\\s+\\d+\\s*/\\s*\\d+|\\d+\\s*/\\s*\\d+|\\d+(?:\\.\\d+)?|\\.\\d+)';
  var RANGE = new RegExp('^(' + NUMBER + ')(?:\\s*(?:-|–|—|to |or )\\s*(' + NUMBER + '))?');

  /** Replaces fraction characters with "1/2" style text ("1½" becomes "1 1/2"). */
  function plain(text) {
    return String(text === undefined || text === null ? '' : text)
      .replace(/[½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]/g, function (g) { return ' ' + GLYPHS[g] + ' '; })
      .replace(/⁄/g, '/').replace(/\s+/g, ' ')
      .replace(/(\d)\s*(?:-|and|&|\+)\s*(\d+\s*\/\s*\d+)/g, '$1 $2')          // "1-3/4" and "2 and 1/4" are one number
      .trim();
  }

  /** "1 1/2", "3/4", "2.5" or "½" as a number; null when it is not one. */
  function number(text) {
    var t = plain(text);
    var m = /^(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(t);
    if (m) return +m[3] ? +m[1] + m[2] / m[3] : null;
    m = /^(\d+)\s*\/\s*(\d+)$/.exec(t);
    if (m) return +m[2] ? m[1] / m[2] : null;
    return /^(\d+(\.\d+)?|\.\d+)$/.test(t) ? Number(t) : null;
  }

  /** An amount field: { amount, max } for "2" or "2-3"; { amount: null, max: null } when empty; null when unreadable. */
  function amount(text) {
    var t = plain(text);
    if (!t) return { amount: null, max: null };
    var m = RANGE.exec(t);
    if (!m || m[0].length !== t.length) return null;
    var low = number(m[1]);
    var high = m[2] ? number(m[2]) : null;
    if (low === null || (m[2] && high === null)) return null;
    return { amount: low, max: high !== null && high > low ? high : null };
  }

  function result(type, original) {
    return { type: type, amount: null, amount_max: null, unit: '', item: '', note: '', scalable: true, original: original };
  }

  function addNote(out, text) {
    var t = String(text || '').trim();
    if (t) out.note = out.note ? out.note + ', ' + t : t;
  }

  /** Removes what recipe sites add around a line: prices and doubled or comma-led brackets. */
  function tidy(text) {
    return text.replace(/\(\s*\$\d+(\.\d+)?\*?\s*\)/g, '').replace(/,?\s*\$\d+\.\d\d\*?/g, '')
      .replace(/\(\s*\(([^()]*)\)\s*\)/g, '($1)').replace(/\(\s*,\s*/g, '(').replace(/\s+\)/g, ')').replace(/\s+/g, ' ').trim();
  }

  /** One ingredient line; null for a blank line. A line ending in ":" or starting "For the" is a section heading. */
  function parseLine(line) {
    var original = String(line === undefined || line === null ? '' : line).trim();
    var t = tidy(plain(original.replace(/^[\s\-–•*·▢□☐]+/, '')));
    if (!t) return null;
    var out = result('item', original);
    if (/:$/.test(t) || /^for the\s+[^\d,]+$/i.test(t)) {
      out.type = 'heading';
      out.item = t.replace(/:$/, '').trim();
      return out;
    }
    var m = RANGE.exec(t);
    if (m) {
      out.amount = number(m[1]);
      var high = m[2] ? number(m[2]) : null;
      if (high !== null && out.amount !== null && high > out.amount) out.amount_max = high;
      t = t.slice(m[0].length).trim();
      // A package size before the unit: "(14 oz) can" or "14-ounce can"
      var size = /^\(([^)]*)\)\s*/.exec(t) || /^(\d+(?:\.\d+)?[\s-]*(?:oz|ounce|ounces|g|gram|ml|lb|pound)\.?)\s+(?=(?:can|jar|package|pkg|packet)s?\b)/i.exec(t);
      if (size) {
        addNote(out, size[1]);
        t = t.slice(size[0].length);
      }
      var fluid = /^(fl\.?\s*oz\.?|fluid\s+ounces?)(?=\s|$)/i.exec(t);
      var word = fluid ? fluid : /^([A-Za-z]+)\.?(?=\s|$)/.exec(t);
      var unit = word ? U.normalize(word[1]) : null;
      if (unit) {
        out.unit = unit;
        t = t.slice(word[0].length).trim().replace(/^of\s+/i, '');
      }
      // "15 oz. can beans" is one can of that size
      var packed = /^(can|jar|package|pkg|packet)s?\b\s*/i.exec(t);
      if (packed && (unit === 'oz' || unit === 'g' || unit === 'ml')) {
        addNote(out, out.amount + ' ' + unit);
        out.amount = 1;
        out.amount_max = null;
        out.unit = U.normalize(packed[1]);
        t = t.slice(packed[0].length);
      }
      // A second measure in brackets after the unit ("3/4 cup (170g) butter") is a note
      var extra = /^\(((?:[^()]|\([^()]*\))*)\)\s*/.exec(t);
      if (extra && t.length > extra[0].length) {
        addNote(out, extra[1]);
        t = t.slice(extra[0].length);
      }
    }
    var taste = /,?\s*\b(to taste|as needed|for serving|for garnish)\b/i.exec(t);
    if (taste) t = (t.slice(0, taste.index) + t.slice(taste.index + taste[0].length)).trim();
    // Trailing "(...)" and everything after the first comma outside brackets are the note
    var paren = /\s*\(([^()]*)\)\s*$/.exec(t);
    if (paren && paren.index > 0) {
      addNote(out, paren[1]);
      t = t.slice(0, paren.index);
    }
    var depth = 0;
    for (var i = 0; i < t.length; i++) {
      if (t[i] === '(') depth++;
      else if (t[i] === ')') depth--;
      else if (t[i] === ',' && depth === 0) {
        addNote(out, t.slice(i + 1));
        t = t.slice(0, i);
        break;
      }
    }
    if (taste) addNote(out, taste[1].toLowerCase());
    out.item = t.trim();
    return out;
  }

  /** "flour, sifted" as { item: 'flour', note: 'sifted' }: split at the first comma outside brackets. */
  function splitName(text) {
    var t = String(text || '').trim();
    var depth = 0;
    for (var i = 0; i < t.length; i++) {
      if (t[i] === '(') depth++;
      else if (t[i] === ')') depth--;
      else if (t[i] === ',' && depth === 0) return { item: t.slice(0, i).trim(), note: t.slice(i + 1).trim() };
    }
    return { item: t, note: '' };
  }

  /** Every non-blank line of a pasted ingredient list. */
  function parseList(text) {
    return String(text || '').split(/\r?\n/).map(parseLine).filter(Boolean);
  }

  /** Pasted directions, one step per non-blank line, without "1." or "Step 1:" numbering. */
  function parseSteps(text) {
    return String(text || '').split(/\r?\n/).map(function (line) {
      return line.trim().replace(/^(?:step\s*\d+\s*[.:)\-]?|\d+\s*[.)](?!\d)|[•*\-–])\s*/i, '').trim();
    }).filter(Boolean);
  }

  var api = { amount: amount, number: number, parseLine: parseLine, parseList: parseList, parseSteps: parseSteps, splitName: splitName, version: PARSER_VERSION };
  root.RecipeParser = api;
  if (node) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
