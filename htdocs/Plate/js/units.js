// Plate units v0.1: pure functions, no DOM and no network.
// Unit names and aliases, exact US customary conversion factors, and a parser for the serving text that
// Open Food Facts, USDA and fatsecret return ("1 can (473ml)", "8 OZA (240 ml)", "15 g", "1 1/2 cup").
// Unit ids used everywhere: g mg mcg kg oz lb (mass) and ml l floz cup tbsp tsp (volume).
(function (root) {
  'use strict';

  var UNITS_VERSION = '0.1';

  // Grams per mass unit and millilitres per volume unit (exact US customary values).
  var MASS_G = { mcg: 0.000001, mg: 0.001, g: 1, kg: 1000, oz: 28.349523125, lb: 453.59237 };
  var VOLUME_ML = { ml: 1, l: 1000, floz: 29.5735295625, cup: 236.5882365, tbsp: 14.78676478125, tsp: 4.92892159375 };

  // US nutrition labels round household volumes (1 cup = 240 ml, 1 tbsp = 15 ml, 1 tsp = 5 ml, 1 fl oz = 30 ml).
  // Used only to read a density from a serving such as "2 tbsp (32 g)", never to convert the user's amounts.
  var LABEL_ML = { floz: 30, cup: 240, tbsp: 15, tsp: 5 };

  // Spellings (lower case, spaces and dots removed) mapped to unit ids. 'oza' is handled by parseServing.
  var ALIASES = {
    g: 'g', gm: 'g', grm: 'g', gram: 'g', grams: 'g', mg: 'mg', milligram: 'mg', milligrams: 'mg',
    mcg: 'mcg', ug: 'mcg', microgram: 'mcg', micrograms: 'mcg', kg: 'kg', kilogram: 'kg', kilograms: 'kg',
    oz: 'oz', ounce: 'oz', ounces: 'oz', lb: 'lb', lbs: 'lb', pound: 'lb', pounds: 'lb',
    ml: 'ml', mlt: 'ml', milliliter: 'ml', milliliters: 'ml', millilitre: 'ml', millilitres: 'ml',
    l: 'l', liter: 'l', liters: 'l', litre: 'l', litres: 'l',
    floz: 'floz', fluidounce: 'floz', fluidounces: 'floz',
    cup: 'cup', cups: 'cup', tbsp: 'tbsp', tbs: 'tbsp', tbl: 'tbsp', tablespoon: 'tbsp', tablespoons: 'tbsp',
    tsp: 'tsp', teaspoon: 'tsp', teaspoons: 'tsp'
  };

  var LABELS = { g: 'g', mg: 'mg', mcg: 'mcg', kg: 'kg', oz: 'oz', lb: 'lb', ml: 'ml', l: 'L', floz: 'fl oz', cup: 'cup', tbsp: 'tbsp', tsp: 'tsp' };

  /** Returns 'mass', 'volume' or null for a unit id. */
  function kindOf(unit) {
    if (Object.prototype.hasOwnProperty.call(MASS_G, unit)) return 'mass';
    if (Object.prototype.hasOwnProperty.call(VOLUME_ML, unit)) return 'volume';
    return null;
  }

  /** Maps free text ("Fl. Oz.", "fluid ounces", "mL", "TBSP") to a unit id, or null when it is not a known unit. */
  function normalizeUnit(text) {
    var key = String(text === undefined || text === null ? '' : text).toLowerCase().replace(/[\s.\-]+/g, '');
    return Object.prototype.hasOwnProperty.call(ALIASES, key) ? ALIASES[key] : null;
  }

  /** Display label for a unit id ("floz" becomes "fl oz"). */
  function label(unit) { return LABELS[unit] || String(unit); }

  /** Converts an amount in a mass or volume unit to its base: { kind: 'g'|'ml', amount } or null. */
  function toBase(amount, unit) {
    if (typeof amount !== 'number' || !isFinite(amount) || amount < 0) return null;
    if (kindOf(unit) === 'mass') return { kind: 'g', amount: amount * MASS_G[unit] };
    if (kindOf(unit) === 'volume') return { kind: 'ml', amount: amount * VOLUME_ML[unit] };
    return null;
  }

  /** Converts a base amount (g or ml) into a unit of the same kind, or null when the kinds differ. */
  function fromBase(baseKind, baseAmount, unit) {
    if (baseKind === 'g' && kindOf(unit) === 'mass') return baseAmount / MASS_G[unit];
    if (baseKind === 'ml' && kindOf(unit) === 'volume') return baseAmount / VOLUME_ML[unit];
    return null;
  }

  /** Parses "12", "1.5", "1,5", "1/2", "1 1/2", "½" or "1½" into a number, or null. */
  function parseAmount(text) {
    var t = String(text === undefined || text === null ? '' : text).trim()
      .replace(/½/g, ' 1/2').replace(/¼/g, ' 1/4').replace(/¾/g, ' 3/4').replace(/⅓/g, ' 1/3').replace(/⅔/g, ' 2/3').trim();
    var m = /^(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(t);                    // mixed number
    if (m) return Number(m[1]) + Number(m[2]) / Number(m[3]);
    m = /^(\d+)\s*\/\s*(\d+)$/.exec(t);                                // plain fraction
    if (m) return Number(m[2]) === 0 ? null : Number(m[1]) / Number(m[2]);
    m = /^(\d+(?:[.,]\d+)?|[.,]\d+)$/.exec(t);                         // decimal, comma allowed as the separator
    if (m) return Number(m[1].replace(',', '.'));
    return null;
  }

  var AMOUNT = '(\\d+\\s+\\d+\\s*/\\s*\\d+|\\d+\\s*/\\s*\\d+|\\d+(?:[.,]\\d+)?|[.,]\\d+)';

  /** Reads "<amount> <unit>" where the unit is a known metric or household unit; returns { amount, unit } or null. */
  function amountUnit(text) {
    var m = new RegExp('^\\s*' + AMOUNT + '\\s*([A-Za-z][A-Za-z. ]*?)\\s*$').exec(text);
    if (!m) return null;
    var amount = parseAmount(m[1]);
    var unit = normalizeUnit(m[2]);
    return (amount === null || unit === null) ? null : { amount: amount, unit: unit };
  }

  /**
   * Parses serving text into { household, metric }.
   *   household: { count, word, unit } where unit is a unit id when the word is one ("2 tbsp") or null for
   *              container words ("can", "bar", "portion"); null when there is no leading count.
   *   metric:    { amount, unit } from the parenthesised amount ("(473ml)") or from a bare "15 g"; null when absent.
   * "OZA" (seen in USDA text) is read as fluid ounces only when a millilitre amount is given with it.
   */
  function parseServing(text) {
    var out = { text: String(text === undefined || text === null ? '' : text).trim(), household: null, metric: null };
    if (out.text === '') return out;

    // Metric amount: the last parenthesised "<amount> <unit>" that is a mass or volume
    var parens = out.text.match(/\([^)]*\)/g) || [];
    for (var i = parens.length - 1; i >= 0 && !out.metric; i--) {
      var inner = amountUnit(parens[i].slice(1, -1));
      if (inner && kindOf(inner.unit)) out.metric = inner;
    }

    // Household part: the text before the first parenthesis
    var head = out.text.replace(/\(.*$/, '').trim();
    var bare = amountUnit(head);
    if (bare && !parens.length) {
      // "15 g" or "2 tbsp": the whole text is one amount and unit
      if (['g', 'mg', 'mcg', 'kg', 'ml', 'l'].indexOf(bare.unit) >= 0) {
        out.metric = bare;
      } else {
        out.household = { count: bare.amount, word: bare.unit, unit: bare.unit };
      }
      return out;
    }
    var m = new RegExp('^' + AMOUNT + '\\s*(.*)$').exec(head);
    if (m) {
      var count = parseAmount(m[1]);
      var word = m[2].trim();
      if (count !== null) {
        var unit = normalizeUnit(word);
        if (unit === null && word.toLowerCase() === 'oza' && out.metric && kindOf(out.metric.unit) === 'volume') unit = 'floz';
        out.household = { count: count, word: word, unit: unit };
      }
    }
    return out;
  }

  /** Formats a number for display: whole from 1000, one decimal from 10, two below, no trailing zeros. */
  function formatNumber(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '';
    var abs = Math.abs(n);
    var decimals = abs >= 1000 ? 0 : (abs >= 10 ? 1 : 2);
    return String(Number(n.toFixed(decimals)));
  }

  var api = {
    MASS_G: MASS_G, VOLUME_ML: VOLUME_ML, LABEL_ML: LABEL_ML,
    kindOf: kindOf, normalizeUnit: normalizeUnit, label: label, toBase: toBase, fromBase: fromBase,
    parseAmount: parseAmount, parseServing: parseServing, formatNumber: formatNumber, version: UNITS_VERSION
  };

  root.PlateUnits = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
