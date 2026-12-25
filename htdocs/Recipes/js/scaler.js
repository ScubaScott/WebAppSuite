// Recipes scaler v1.1: pure functions, no DOM and no storage.
// Scales ingredient amounts by a factor, steps US and metric units up or down within one kind (never volume to
// weight), writes numbers as kitchen fractions and shows amounts in US or metric units. The saved recipe is never changed.
(function (root) {
  'use strict';

  var SCALER_VERSION = '1.1';
  var node = typeof module !== 'undefined' && module.exports;
  var U = node ? require('./units.js') : root.RecipeUnits;

  var FRACTIONS = [[0, ''], [1 / 8, '⅛'], [1 / 4, '¼'], [1 / 3, '⅓'], [1 / 2, '½'], [2 / 3, '⅔'], [3 / 4, '¾'], [1, '']];

  // Units each family may step between, largest first, with the smallest amount worth writing in that unit
  var US_VOLUME = [['gal', 1], ['qt', 1], ['pt', 1], ['cup', 0.25], ['tbsp', 1], ['tsp', 0]];
  var US_MASS = [['lb', 1], ['oz', 0]];
  var METRIC_VOLUME = [['l', 1], ['ml', 0]];
  var METRIC_MASS = [['kg', 1], ['g', 0]];

  function nearest(part) {
    var best = FRACTIONS[0];
    FRACTIONS.forEach(function (f) { if (Math.abs(part - f[0]) < Math.abs(part - best[0])) best = f; });
    return best;
  }

  /** True when the value is within 2% of a whole number or kitchen fraction. */
  function clean(value) {
    var whole = Math.floor(value);
    return Math.abs(value - whole - nearest(value - whole)[0]) <= value * 0.02 + 1e-9;
  }

  function decimals(value) {
    var places = value >= 100 ? 0 : (value >= 10 ? 1 : 2);
    return String(Number(value.toFixed(places)));
  }

  /** A number as "1 ½". With snap the nearest fraction is used; without it, only a fraction that is really there. */
  function fraction(value, snap) {
    var whole = Math.floor(value);
    var near = nearest(value - whole);
    if (!snap && Math.abs(value - whole - near[0]) > 0.011) return decimals(value);
    if (near[0] === 1) { whole += 1; near = FRACTIONS[0]; }
    if (!whole && !near[1]) return decimals(value);          // too small for any fraction
    return (whole ? String(whole) : '') + (whole && near[1] ? ' ' : '') + near[1];
  }

  /** The family a unit steps within, limited so a scaled amount does not climb past cups unless it was written larger. */
  function ladder(unit) {
    var system = U.system(unit), kind = U.kind(unit);
    if (system === 'metric') return kind === 'volume' ? METRIC_VOLUME : METRIC_MASS;
    if (system !== 'us' || unit === 'floz') return null;
    if (kind === 'mass') return US_MASS;
    var top = Math.max(U.size(unit), U.size('cup'));
    // Pints are only offered for amounts written in pints; cups read better
    return US_VOLUME.filter(function (step) { return U.size(step[0]) <= top + 1e-9 && (step[0] !== 'pt' || unit === 'pt'); });
  }

  /** The best unit for a scaled amount: the largest one that is big enough and writes cleanly. */
  function bestUnit(amount, unit) {
    var steps = ladder(unit);
    if (!steps) return unit;
    var base = amount * U.size(unit);
    var fits = steps.filter(function (s) { return base / U.size(s[0]) >= s[1] * 0.999; });
    if (U.system(unit) === 'metric') return fits[0][0];
    var tidy = fits.filter(function (s) { return clean(base / U.size(s[0])); });
    return (tidy[0] || fits[0])[0];
  }

  /**
   * An amount moved to the other measuring system, or null when it stays as written. Spoons stay in a metric kitchen,
   * and counts (cans, cloves) have nothing to convert to. base: the size in ml or g.
   */
  function converted(unit, system, base) {
    var kind = U.kind(unit);
    if (!system || !kind || U.system(unit) === system) return null;
    if (system === 'metric') {
      if (unit === 'tsp' || unit === 'tbsp') return null;
      return kind === 'volume' ? (base >= 1000 ? 'l' : 'ml') : (base >= 1000 ? 'kg' : 'g');
    }
    // The largest unit the amount reaches; a converted amount is rounded, so it need not come out exact
    var from = kind === 'volume' ? 'cup' : 'oz';
    return ladder(from).filter(function (step) { return base / U.size(step[0]) >= step[1] * 0.97; })[0][0];
  }

  /** Whole grams and millilitres, to the nearest 5 from 100 up; nobody weighs out 236.6 ml. */
  function metricText(value, unit) {
    if (unit === 'l' || unit === 'kg') return decimals(Number(value.toFixed(2)));
    if (value >= 100) return String(Math.round(value / 5) * 5);
    return String(value >= 10 ? Math.round(value) : Number(value.toFixed(1)));
  }

  /**
   * An ingredient at a factor: { quantity, unit } as display text. quantity is '' when the line has no amount.
   * At factor 1, and for lines marked not scalable, the saved amount and unit are shown unchanged.
   */
  function scale(ingredient, factor, system) {
    var amount = ingredient.amount, unit = ingredient.unit || '';
    if (typeof amount !== 'number') return { quantity: '', unit: U.label(unit) };
    var max = typeof ingredient.amount_max === 'number' ? ingredient.amount_max : null;
    var f = ingredient.scalable === false ? 1 : factor;
    var scaled = Math.abs(f - 1) > 1e-9;
    var shown = unit;
    var low = amount * f, high = max === null ? null : max * f;
    var other = U.size(unit) ? converted(unit, system, low * U.size(unit)) : null;
    if (other || (scaled && U.size(unit))) {
      shown = other || bestUnit(low, unit);
      var ratio = U.size(unit) / U.size(shown);
      low *= ratio;
      if (high !== null) high *= ratio;
    }
    var metric = U.system(shown) === 'metric';
    function write(v) { return metric ? (other ? metricText(v, shown) : decimals(v)) : fraction(v, scaled || !!other); }
    var quantity = write(low) + (high === null ? '' : '–' + write(high));
    // An amount rounded to "1" reads as one of the unit
    return { quantity: quantity, unit: U.label(shown, quantity === '1' ? 1 : (high === null ? low : high)) };
  }

  /** The text for an amount field: "1 ½" or "2-3". */
  function editText(amount, max) {
    if (typeof amount !== 'number') return '';
    function write(v) {
      return fraction(v, false).replace(/[⅛¼⅓½⅔¾]/g, function (g) {
        return { '⅛': '1/8', '¼': '1/4', '⅓': '1/3', '½': '1/2', '⅔': '2/3', '¾': '3/4' }[g];
      });
    }
    return write(amount) + (typeof max === 'number' ? '-' + write(max) : '');
  }

  var api = { scale: scale, fraction: fraction, bestUnit: bestUnit, editText: editText, version: SCALER_VERSION };
  root.RecipeScaler = api;
  if (node) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
