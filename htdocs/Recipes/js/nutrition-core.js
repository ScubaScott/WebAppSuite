// Recipes nutrition v1.0: pure functions, no DOM, no storage and no network.
// An ingredient line may carry `food`: what it was matched to and that food's numbers, or a mark to leave it out.
// The numbers are for `basis` (an amount of a unit, 100 g for a USDA food); totals convert each line's amount to it.
(function (root) {
  'use strict';

  var Units = root.RecipeUnits || (typeof require === 'function' ? require('./units.js') : null);

  var NUTRITION_VERSION = '1.0';

  // key, label, unit, shown before "More"
  var NUTRIENTS = [
    ['calories', 'Calories', 'kcal', true], ['protein', 'Protein', 'g', true], ['carbs_total', 'Carbohydrate', 'g', true],
    ['sugars', 'Sugars', 'g', true], ['fiber', 'Fiber', 'g', true], ['fat', 'Fat', 'g', true],
    ['saturated_fat', 'Saturated fat', 'g', true], ['sodium', 'Sodium', 'mg', true], ['added_sugars', 'Added sugars', 'g', false],
    ['trans_fat', 'Trans fat', 'g', false], ['cholesterol', 'Cholesterol', 'mg', false], ['potassium', 'Potassium', 'mg', false],
    ['calcium', 'Calcium', 'mg', false], ['iron', 'Iron', 'mg', false], ['vitamin_d', 'Vitamin D', 'mcg', false]
  ].map(function (n) { return { key: n[0], label: n[1], unit: n[2], main: n[3] }; });

  /** What an ingredient name is remembered by. */
  function itemKey(item) {
    return String(item || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9%]+/g, ' ').trim().slice(0, 100);
  }

  function positive(v, max) { return typeof v === 'number' && isFinite(v) && v > 0 && v <= (max || 100000) ? v : null; }
  function words(v, max) { return String(v === undefined || v === null ? '' : v).trim().slice(0, max); }

  /** A household measure as USDA writes it ("cup, packed", "large") as { unit, label, grams for one }. */
  function portion(label, grams) {
    var text = words(label, 60);
    var first = /^(fl\.? ?oz|[a-z]+)/i.exec(text);
    var unit = first ? Units.normalize(first[1]) : null;
    return { unit: unit || '', label: text, grams: grams };
  }

  /** A line's stored food, cleaned; null when there is none or it belongs to another ingredient name. */
  function cleanFood(food, item) {
    if (!food || typeof food !== 'object' || !itemKey(item) || food.for !== itemKey(item)) return null;
    if (food.skip) return { for: food.for, skip: true };
    var basis = food.basis || {}, values = {};
    NUTRIENTS.forEach(function (n) {
      var v = (food.values || {})[n.key];
      if (typeof v === 'number' && isFinite(v) && v >= 0 && v <= 1000000) values[n.key] = v;
    });
    if (!positive(basis.amount) || !Object.keys(values).length) return null;
    var out = { for: food.for, name: words(food.name, 200), source: food.source === 'usda' ? 'usda' : 'manual',
      basis: { amount: basis.amount, unit: words(basis.unit, 30) }, values: values,
      portions: (Array.isArray(food.portions) ? food.portions : []).filter(function (p) { return p && positive(p.grams); })
        .slice(0, 12).map(function (p) { return { unit: words(p.unit, 30), label: words(p.label, 60), grams: p.grams }; }) };
    if (food.weigh && positive(food.weigh.grams)) out.weigh = { unit: words(food.weigh.unit, 30), grams: food.weigh.grams };
    return out;
  }

  // Grams in one of `unit` for this food, or null when nothing says
  function gramsPer(food, unit) {
    if (food.weigh && food.weigh.unit === unit) return food.weigh.grams;
    if (Units.kind(unit) === 'mass') return Units.size(unit);
    var portions = food.portions || [];
    var same = portions.filter(function (p) { return p.unit === unit && (unit || /^(each|whole|item|piece)/i.test(p.label)); });
    if (same.length) {
      // Brown sugar and the like are measured packed
      var packed = same.filter(function (p) { return /\bpacked/i.test(p.label); });
      return (packed[0] || same[0]).grams;
    }
    if (Units.kind(unit) === 'volume') {
      for (var i = 0; i < portions.length; i++) {
        if (Units.kind(portions[i].unit) === 'volume') return portions[i].grams / Units.size(portions[i].unit) * Units.size(unit);
      }
    }
    return null;
  }

  /**
   * How one line counts. Returns { status, mult, grams }: status 'ok', 'nomatch', 'skip', 'noamount' or 'weight'
   * (a weight is needed). mult is how many times the food's basis the line holds.
   */
  function measure(line, food) {
    if (!food) return { status: 'nomatch' };
    if (food.skip) return { status: 'skip' };
    if (typeof line.amount !== 'number') return { status: 'noamount' };
    var qty = typeof line.amount_max === 'number' ? (line.amount + line.amount_max) / 2 : line.amount;
    var unit = line.unit || '', basis = food.basis, mult = null;
    var grams = gramsPer(food, unit);
    grams = grams === null ? null : grams * qty;
    var kind = Units.kind(unit);
    if (kind && kind === Units.kind(basis.unit)) mult = qty * Units.size(unit) / (basis.amount * Units.size(basis.unit));
    else if (unit === basis.unit) mult = qty / basis.amount;
    else {
      var basisGrams = gramsPer(Object.assign({}, food, { weigh: null }), basis.unit);
      if (grams !== null && basisGrams !== null) mult = grams / (basisGrams * basis.amount);
    }
    return mult === null ? { status: 'weight' } : { status: 'ok', mult: mult, grams: grams };
  }

  /** The foods already chosen on any recipe, by ingredient name; the most recently changed recipe wins. */
  function memory(recipes) {
    var out = {};
    recipes.slice().sort(function (a, b) { return String(a.updated_at).localeCompare(String(b.updated_at)); }).forEach(function (r) {
      (r.ingredients || []).forEach(function (line) {
        var food = cleanFood(line.food, line.item);
        if (food) out[food.for] = food;
      });
    });
    return out;
  }

  /** The food that applies to a line: its own, else the one remembered for its name. */
  function foodFor(line, remembered) {
    return cleanFood(line.food, line.item) || (remembered && remembered[itemKey(line.item)]) || null;
  }

  /**
   * A recipe's totals. Returns { total: {key: value}, partial: {key: true when a counted food has no figure},
   * counted, of }. `of` is the ingredient lines that are not left out on purpose.
   */
  function totals(recipe, remembered) {
    var total = {}, have = {}, counted = 0, of = 0;
    recipe.ingredients.forEach(function (line) {
      if (line.type === 'heading') return;
      var food = foodFor(line, remembered), m = measure(line, food);
      if (m.status === 'skip') return;
      of++;
      if (m.status !== 'ok') return;
      counted++;
      NUTRIENTS.forEach(function (n) {
        if (food.values[n.key] === undefined) return;
        total[n.key] = (total[n.key] || 0) + food.values[n.key] * m.mult;
        have[n.key] = (have[n.key] || 0) + 1;
      });
    });
    var partial = {};
    Object.keys(total).forEach(function (key) { if (have[key] < counted) partial[key] = true; });
    return { total: total, partial: partial, counted: counted, of: of };
  }

  /** "12.3 g": whole numbers for calories, mg and anything of ten or more. */
  function show(nutrient, value) {
    var whole = nutrient.unit === 'kcal' || nutrient.unit === 'mg' || value >= 10;
    return Number(value.toFixed(whole ? 0 : 1)) + ' ' + nutrient.unit;
  }

  var api = { NUTRIENTS: NUTRIENTS, itemKey: itemKey, portion: portion, cleanFood: cleanFood, measure: measure, memory: memory,
    foodFor: foodFor, totals: totals, show: show, version: NUTRITION_VERSION };
  root.RecipeNutrition = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
