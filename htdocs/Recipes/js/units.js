// Recipes units v1.0: pure functions, no DOM and no storage.
// Cooking unit ids, their spellings and labels, and how much of each volume or weight unit there is.
(function (root) {
  'use strict';

  var UNITS_VERSION = '1.0';

  // id: [singular label, plural label, system, kind, size in the kind's base unit (ml or g), spellings]
  var TABLE = {
    tsp:     ['tsp', 'tsp', 'us', 'volume', 4.92892159375, 'tsp tsps teaspoon teaspoons'],
    tbsp:    ['tbsp', 'tbsp', 'us', 'volume', 14.78676478125, 'tbsp tbsps tbs tbl tablespoon tablespoons'],
    floz:    ['fl oz', 'fl oz', 'us', 'volume', 29.5735295625, 'floz fluidounce fluidounces'],
    cup:     ['cup', 'cups', 'us', 'volume', 236.5882365, 'cup cups c'],
    pt:      ['pint', 'pints', 'us', 'volume', 473.176473, 'pt pts pint pints'],
    qt:      ['quart', 'quarts', 'us', 'volume', 946.352946, 'qt qts quart quarts'],
    gal:     ['gallon', 'gallons', 'us', 'volume', 3785.411784, 'gal gals gallon gallons'],
    ml:      ['ml', 'ml', 'metric', 'volume', 1, 'ml milliliter milliliters millilitre millilitres'],
    l:       ['L', 'L', 'metric', 'volume', 1000, 'l liter liters litre litres'],
    g:       ['g', 'g', 'metric', 'mass', 1, 'g gm gram grams'],
    kg:      ['kg', 'kg', 'metric', 'mass', 1000, 'kg kilogram kilograms'],
    oz:      ['oz', 'oz', 'us', 'mass', 28.349523125, 'oz ounce ounces'],
    lb:      ['lb', 'lb', 'us', 'mass', 453.59237, 'lb lbs pound pounds'],
    pinch:   ['pinch', 'pinches', 'count', null, null, 'pinch pinches'],
    dash:    ['dash', 'dashes', 'count', null, null, 'dash dashes'],
    clove:   ['clove', 'cloves', 'count', null, null, 'clove cloves'],
    can:     ['can', 'cans', 'count', null, null, 'can cans'],
    jar:     ['jar', 'jars', 'count', null, null, 'jar jars'],
    package: ['package', 'packages', 'count', null, null, 'package packages pkg pkgs packet packets'],
    slice:   ['slice', 'slices', 'count', null, null, 'slice slices'],
    stick:   ['stick', 'sticks', 'count', null, null, 'stick sticks'],
    bunch:   ['bunch', 'bunches', 'count', null, null, 'bunch bunches'],
    sprig:   ['sprig', 'sprigs', 'count', null, null, 'sprig sprigs'],
    head:    ['head', 'heads', 'count', null, null, 'head heads'],
    piece:   ['piece', 'pieces', 'count', null, null, 'piece pieces pc pcs']
  };

  var ALIASES = {};
  Object.keys(TABLE).forEach(function (id) {
    TABLE[id][5].split(' ').forEach(function (word) { ALIASES[word] = id; });
  });

  function has(id) { return Object.prototype.hasOwnProperty.call(TABLE, id); }

  /** Maps typed text to a unit id, or null when it is not a known unit. A lone "T" is tablespoon and "t" teaspoon. */
  function normalize(text) {
    var raw = String(text === undefined || text === null ? '' : text).trim().replace(/\.$/, '');
    if (raw === 'T') return 'tbsp';
    if (raw === 't') return 'tsp';
    var key = raw.toLowerCase().replace(/[\s.]+/g, '');
    return Object.prototype.hasOwnProperty.call(ALIASES, key) ? ALIASES[key] : null;
  }

  /** The label for a unit id; an unknown unit is shown as typed. */
  function label(unit, amount) {
    if (!unit) return '';
    if (!has(unit)) return String(unit);
    return TABLE[unit][typeof amount === 'number' && amount > 1.001 ? 1 : 0];
  }

  function system(unit) { return has(unit) ? TABLE[unit][2] : null; }
  function kind(unit) { return has(unit) ? TABLE[unit][3] : null; }
  function size(unit) { return has(unit) ? TABLE[unit][4] : null; }

  var api = { IDS: Object.keys(TABLE), normalize: normalize, label: label, system: system, kind: kind, size: size, version: UNITS_VERSION };
  root.RecipeUnits = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
