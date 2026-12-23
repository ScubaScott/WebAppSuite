// Plate nutrients v0.2: pure functions, no DOM and no network.
// The canonical nutrient list (keys match api/lib/nutrients.php and the lookup API), display sections and order,
// units, FDA adult Daily Values, unit conversion for nutrient amounts, and scaling of per-100 values.
// A missing value is always null and is never treated as zero.
(function (root) {
  'use strict';

  var NUTRIENTS_VERSION = '0.3';

  // Nutrients shown on the Log and Summary totals until the user picks their own (shownNutrients setting)
  var DEFAULT_SHOWN = ['calories', 'protein', 'carbs_total', 'fat'];

  // Nutrients a US Nutrition Facts label must list (21 CFR 101.9); a food that lacks one of these in the data has a gap,
  // while a missing voluntary nutrient (polyunsaturated and monounsaturated fat, vitamins A and C) is normal.
  var MANDATORY = ['calories', 'fat', 'saturated_fat', 'trans_fat', 'cholesterol', 'sodium', 'carbs_total', 'fiber', 'sugars',
    'added_sugars', 'protein', 'vitamin_d', 'calcium', 'iron', 'potassium'];

  // key, label, unit, section, FDA adult Daily Value in the same unit (null when none exists), fatsecret field name
  var LIST = [
    { key: 'calories',            label: 'Calories',            unit: 'kcal', section: 'macros',  dv: 2000, fatsecret: 'calories' },
    { key: 'protein',             label: 'Protein',             unit: 'g',    section: 'macros',  dv: 50,   fatsecret: 'protein' },
    { key: 'carbs_total',         label: 'Total carbohydrate',  unit: 'g',    section: 'carbs',   dv: 275,  fatsecret: 'carbohydrate' },
    { key: 'fiber',               label: 'Fiber',               unit: 'g',    section: 'carbs',   dv: 28,   fatsecret: 'fiber' },
    { key: 'sugars',              label: 'Total sugars',        unit: 'g',    section: 'carbs',   dv: null, fatsecret: 'sugar' },
    { key: 'added_sugars',        label: 'Added sugars',        unit: 'g',    section: 'carbs',   dv: 50,   fatsecret: 'added_sugars' },
    { key: 'fat',                 label: 'Total fat',           unit: 'g',    section: 'fats',    dv: 78,   fatsecret: 'fat' },
    { key: 'saturated_fat',       label: 'Saturated fat',       unit: 'g',    section: 'fats',    dv: 20,   fatsecret: 'saturated_fat' },
    { key: 'trans_fat',           label: 'Trans fat',           unit: 'g',    section: 'fats',    dv: null, fatsecret: 'trans_fat' },
    { key: 'polyunsaturated_fat', label: 'Polyunsaturated fat', unit: 'g',    section: 'fats',    dv: null, fatsecret: 'polyunsaturated_fat' },
    { key: 'monounsaturated_fat', label: 'Monounsaturated fat', unit: 'g',    section: 'fats',    dv: null, fatsecret: 'monounsaturated_fat' },
    { key: 'cholesterol',         label: 'Cholesterol',         unit: 'mg',   section: 'fats',    dv: 300,  fatsecret: 'cholesterol' },
    { key: 'vitamin_d',           label: 'Vitamin D',           unit: 'mcg',  section: 'vitamins', dv: 20,  fatsecret: 'vitamin_d' },
    { key: 'vitamin_a',           label: 'Vitamin A',           unit: 'mcg',  section: 'vitamins', dv: 900, fatsecret: 'vitamin_a' },
    { key: 'vitamin_c',           label: 'Vitamin C',           unit: 'mg',   section: 'vitamins', dv: 90,  fatsecret: 'vitamin_c' },
    { key: 'sodium',              label: 'Sodium',              unit: 'mg',   section: 'minerals', dv: 2300, fatsecret: 'sodium' },
    { key: 'potassium',           label: 'Potassium',           unit: 'mg',   section: 'minerals', dv: 4700, fatsecret: 'potassium' },
    { key: 'calcium',             label: 'Calcium',             unit: 'mg',   section: 'minerals', dv: 1300, fatsecret: 'calcium' },
    { key: 'iron',                label: 'Iron',                unit: 'mg',   section: 'minerals', dv: 18,   fatsecret: 'iron' }
  ];

  // Display sections in order. "macros" is the key-facts block shown first and never collapses.
  var SECTIONS = [
    { id: 'macros',   label: 'Key facts',        collapsible: false },
    { id: 'fats',     label: 'Fats',             collapsible: true },
    { id: 'carbs',    label: 'Carbs and sugars', collapsible: true },
    { id: 'vitamins', label: 'Vitamins',         collapsible: true },
    { id: 'minerals', label: 'Minerals',         collapsible: true }
  ];

  var BY_KEY = {};
  var BY_FATSECRET = {};
  LIST.forEach(function (n) { BY_KEY[n.key] = n; BY_FATSECRET[n.fatsecret] = n; });

  // Grams per mass unit used for nutrient amounts
  var MASS_G = { kg: 1000, g: 1, mg: 0.001, mcg: 0.000001 };

  /** Returns the nutrient definition for a canonical key, or null. */
  function get(key) { return Object.prototype.hasOwnProperty.call(BY_KEY, key) ? BY_KEY[key] : null; }

  /** Returns the nutrient definition for a fatsecret field name ("carbohydrate", "sugar", ...), or null. */
  function fromFatsecretField(field) { return Object.prototype.hasOwnProperty.call(BY_FATSECRET, field) ? BY_FATSECRET[field] : null; }

  /** Lists the nutrients of one display section in order. */
  /** True when a US label must list the nutrient. */
  function isMandatory(key) { return MANDATORY.indexOf(key) >= 0; }

  function inSection(sectionId) { return LIST.filter(function (n) { return n.section === sectionId; }); }

  /** Normalizes a nutrient unit label ("MG", "µg", "UG") to g, mg, mcg, kcal, kj or iu; unknown text comes back lower case. */
  function unitName(unit) {
    var u = String(unit === undefined || unit === null ? '' : unit).trim().toLowerCase().replace(/[µμ]/g, 'u');
    var map = { ug: 'mcg', grm: 'g', gram: 'g', grams: 'g', mlt: 'ml' };
    return Object.prototype.hasOwnProperty.call(map, u) ? map[u] : u;
  }

  /**
   * Converts a nutrient amount between units: weights among kg/g/mg/mcg, energy between kcal and kJ, and
   * vitamin D from IU to mcg (40 IU = 1 mcg). Returns null for null input or units that cannot be converted.
   */
  function convert(value, from, to) {
    if (value === null || value === undefined || typeof value !== 'number' || !isFinite(value)) return null;
    var f = unitName(from), t = unitName(to);
    if (f === t) return value;
    if (MASS_G[f] !== undefined && MASS_G[t] !== undefined) return value * MASS_G[f] / MASS_G[t];
    if (f === 'iu' && t === 'mcg') return value / 40;
    if (f === 'kj' && t === 'kcal') return value / 4.184;
    if (f === 'kcal' && t === 'kj') return value * 4.184;
    return null;
  }

  /** Percent of the FDA Daily Value for an amount in the nutrient's own unit, or null when no Daily Value exists. */
  function percentDv(key, value) {
    var n = get(key);
    if (!n || n.dv === null || typeof value !== 'number' || !isFinite(value)) return null;
    return value / n.dv * 100;
  }

  /** Turns a percent-of-Daily-Value figure into an amount in the nutrient's own unit, or null. */
  function amountFromPercentDv(key, percent) {
    var n = get(key);
    if (!n || n.dv === null || typeof percent !== 'number' || !isFinite(percent)) return null;
    return percent / 100 * n.dv;
  }

  /** Scales per-100 values to a base amount (grams or millilitres): { key: value } with nulls kept. */
  function scale(per100, baseAmount) {
    var out = {};
    LIST.forEach(function (n) {
      var v = per100 ? per100[n.key] : null;
      out[n.key] = (typeof v === 'number' && isFinite(v) && typeof baseAmount === 'number') ? v * baseAmount / 100 : null;
    });
    return out;
  }

  /** Multiplies per-serving values by a count: { key: value } with nulls kept. */
  function times(values, factor) {
    var out = {};
    LIST.forEach(function (n) {
      var v = values ? values[n.key] : null;
      out[n.key] = (typeof v === 'number' && isFinite(v)) ? v * factor : null;
    });
    return out;
  }

  /** Display text for a nutrient amount: calories as whole numbers, others with sensible decimals; '' for null. */
  function format(key, value) {
    if (typeof value !== 'number' || !isFinite(value)) return '';
    if (key === 'calories') return String(Math.round(value));
    var abs = Math.abs(value);
    var decimals = abs >= 100 ? 0 : (abs >= 10 ? 1 : 2);
    return String(Number(value.toFixed(decimals)));
  }

  var api = {
    LIST: LIST, DEFAULT_SHOWN: DEFAULT_SHOWN, MANDATORY: MANDATORY, isMandatory: isMandatory, SECTIONS: SECTIONS, get: get, fromFatsecretField: fromFatsecretField, inSection: inSection,
    unitName: unitName, convert: convert, percentDv: percentDv, amountFromPercentDv: amountFromPercentDv,
    scale: scale, times: times, format: format, version: NUTRIENTS_VERSION
  };

  root.PlateNutrients = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
