// Plate recipe core v0.1: pure functions, no DOM, no storage and no network.
// The user's saved meals and recipes, kept in the `recipes` store as one record each:
//   { id, created_at, updated_at, deleted, kind: 'meal' | 'recipe', name, servings: number | null, items: [item] }
//   item = { name, portion, source, estimate, nutrients: { canonicalKey: number | null }, upc? }
// An item is a log entry's own snapshot without its id, day and meal. A saved MEAL logs as one entry per item. A RECIPE is
// one food: its per-serving numbers (all items added up, divided by `servings`) are logged as one entry. These are the
// user's own records reused on purpose; no source data is mirrored, and an edit never changes entries already logged.
// Needs nutrients.js and log-core.js.
(function (root) {
  'use strict';

  var RECIPE_CORE_VERSION = '0.1';

  var node = typeof module !== 'undefined' && module.exports;
  var N = node ? require('./nutrients.js') : root.PlateNutrients;
  var L = node ? require('./log-core.js') : root.PlateLogCore;

  var KINDS = { meal: 'Meal', recipe: 'Recipe' };
  var ITEMS_MAX = 50;
  var SERVINGS_MAX = 1000;
  var PORTION_MAX = 200;

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function round(v) { return Math.round(v * 1e6) / 1e6; }

  /* ----------------------------------------------------------------- items */

  /** The snapshot kept for a log entry (or an ingredient built like one): no id, day or meal. */
  function itemFromEntry(entry) {
    var item = {
      name: String(entry.name || '').trim().slice(0, L.NAME_MAX), portion: String(entry.portion || '').slice(0, PORTION_MAX),
      source: entry.source, estimate: !!entry.estimate, nutrients: {}
    };
    N.LIST.forEach(function (n) {
      var v = entry.nutrients ? entry.nutrients[n.key] : null;
      item.nutrients[n.key] = isNum(v) ? v : null;
    });
    if (entry.upc) item.upc = entry.upc;
    return item;
  }

  /** An error message for one item, or '' when it is acceptable. */
  function validateItem(item) {
    if (!item || typeof item !== 'object') return 'An item is missing.';
    if (typeof item.name !== 'string' || !item.name.trim() || item.name.length > L.NAME_MAX) return 'An item needs a name.';
    if (typeof item.portion !== 'string' || item.portion.length > PORTION_MAX) return 'An item has an invalid portion.';
    if (!L.SOURCES[item.source]) return 'An item has an unknown source.';
    if (typeof item.estimate !== 'boolean') return 'An item has an invalid estimate flag.';
    if (item.upc !== undefined && !/^\d{8,14}$/.test(String(item.upc))) return 'An item has an invalid barcode.';
    if (!item.nutrients || typeof item.nutrients !== 'object') return 'An item has no nutrients.';
    var bad = Object.keys(item.nutrients).some(function (k) {
      var v = item.nutrients[k];
      return !/^[a-z0-9_]{1,40}$/.test(k) || !(v === null || isNum(v));
    });
    return bad ? 'An item has an invalid nutrient value.' : '';
  }

  /** An error message for a saved meal or recipe record, or '' when it is acceptable. */
  function validate(rec) {
    if (!rec || !KINDS[rec.kind]) return 'Choose meal or recipe.';
    if (typeof rec.name !== 'string' || !rec.name.trim()) return 'Enter a name.';
    if (rec.name.length > L.NAME_MAX) return 'The name is too long.';
    if (!Array.isArray(rec.items) || !rec.items.length) return rec.kind === 'recipe' ? 'Add at least one ingredient.' : 'A meal needs at least one item.';
    if (rec.items.length > ITEMS_MAX) return 'No more than ' + ITEMS_MAX + ' items.';
    for (var i = 0; i < rec.items.length; i++) {
      var problem = validateItem(rec.items[i]);
      if (problem) return problem;
    }
    if (rec.kind === 'recipe') {
      if (!isNum(rec.servings) || rec.servings <= 0) return 'Enter how many servings the recipe makes (more than 0).';
      if (rec.servings > SERVINGS_MAX) return 'A recipe makes at most ' + SERVINGS_MAX + ' servings.';
    } else if (rec.servings !== null && rec.servings !== undefined) {
      return 'A meal has no servings.';
    }
    return '';
  }

  /**
   * Builds a record to save. fields: { kind, name, items, servings }; opts: { id, now, createdAt }.
   * Returns { ok: true, record } or { ok: false, error }.
   */
  function buildRecord(fields, opts) {
    var record = {
      id: opts.id, created_at: opts.createdAt || opts.now, updated_at: opts.now, deleted: false,
      kind: fields.kind, name: String(fields.name === undefined || fields.name === null ? '' : fields.name).trim(),
      servings: fields.kind === 'recipe' ? fields.servings : null,
      items: (fields.items || []).map(itemFromEntry)
    };
    var error = validate(record);
    return error ? { ok: false, error: error } : { ok: true, record: record };
  }

  /* --------------------------------------------------------------- numbers */

  /** The whole record's nutrients: each key is the sum of the items' numbers, or null when no item has it. */
  function totals(items) { return L.totals(items); }

  /** One serving of a recipe: the totals divided by the servings (a missing number stays missing). */
  function perServing(recipe) {
    var all = totals(recipe.items), out = {};
    N.LIST.forEach(function (n) { out[n.key] = all[n.key] === null ? null : round(all[n.key] / recipe.servings); });
    return out;
  }

  /** True when any item used an assumed density. */
  function anyEstimate(items) { return (items || []).some(function (i) { return i.estimate; }); }

  /**
   * A recipe as a PlateFood: one serving ("serving") with the per-serving numbers and no weight or volume, so the portion
   * converter, the nutrient display and PlateLogCore.buildEntry work on it unchanged. It is rebuilt from the record each time.
   */
  function toFood(recipe) {
    var empty = {};
    N.LIST.forEach(function (n) { empty[n.key] = null; });
    return {
      source: 'recipe', sourceId: recipe.id, name: recipe.name, brand: '', attribution: 'Your recipe', fetchedAt: null,
      notes: ['Makes ' + recipe.servings + (recipe.servings === 1 ? ' serving' : ' servings') + '. Numbers are for one serving.'],
      baseKind: null, per100: empty,
      servings: [{ id: 'serving:0', label: 'serving', baseKind: null, baseAmount: null, perServing: perServing(recipe), estimate: anyEstimate(recipe.items) }],
      beverage: null, density: null, other: []
    };
  }

  /* --------------------------------------------------------------- logging */

  /**
   * The log entries for a saved meal. keep: indexes of the items to log (all when omitted). opts: { now, date, meal, newId() };
   * each entry is stamped one millisecond after the last so the items stay in their saved order.
   */
  function mealEntries(meal, keep, opts) {
    var start = Date.parse(opts.now);
    var out = [];
    meal.items.forEach(function (item, i) {
      if (keep && keep.indexOf(i) < 0) return;
      var at = new Date(start + out.length).toISOString();
      var entry = {
        id: opts.newId(), created_at: at, updated_at: at, deleted: false, date: opts.date, meal: opts.meal,
        name: item.name, portion: item.portion, source: item.source, estimate: !!item.estimate,
        nutrients: itemFromEntry(item).nutrients
      };
      if (item.upc) entry.upc = item.upc;
      out.push(entry);
    });
    return out;
  }

  /** A short default name for a meal saved from a logged meal: "Lunch, Dec 17". */
  function defaultMealName(mealId, dayKeyText) {
    var label = L.mealLabel(mealId) || 'Meal';
    if (!L.isDayKey(dayKeyText)) return label;
    var t = new Date(Date.UTC(+dayKeyText.slice(0, 4), +dayKeyText.slice(5, 7) - 1, +dayKeyText.slice(8, 10)));
    return label + ', ' + t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  }

  /** The live records of one kind, by name. */
  function listKind(records, kind) {
    return (records || []).filter(function (r) { return r && !r.deleted && r.kind === kind; })
      .sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : (a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0); });
  }

  var api = {
    KINDS: KINDS, ITEMS_MAX: ITEMS_MAX, SERVINGS_MAX: SERVINGS_MAX,
    itemFromEntry: itemFromEntry, validateItem: validateItem, validate: validate, buildRecord: buildRecord,
    totals: totals, perServing: perServing, anyEstimate: anyEstimate, toFood: toFood,
    mealEntries: mealEntries, defaultMealName: defaultMealName, listKind: listKind, version: RECIPE_CORE_VERSION
  };
  root.PlateRecipeCore = api;
  if (node) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
