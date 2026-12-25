// Plate food v0.5: pure functions, no DOM and no network.
// Maps each source's answer (api/lookup.php source entries, api/restaurant.php item detail,
// api/basic.php basic food) to ONE Food shape and
// converts any amount in any unit to nutrients (the portion converter).
//
// Food = {
//   source, sourceId, name, brand, attribution, fetchedAt, notes[],
//   baseKind: 'g' | 'ml' | null,      what per100 is measured in (null when the source does not say)
//   per100: { nutrientKey: number | null },
//   servings: [{ id, label, baseKind, baseAmount, perServing: { nutrientKey: number | null } | null }],
//   beverage: true | false | null,    from the source's category when it has one
//   density: { gPerMl, estimate, how } | null,
//   other: [...]                      nutrients the source returned that are not in the canonical list
// }
// A Food is built fresh from each lookup and is never stored; log entries keep a snapshot of the resolved result.
(function (root) {
  'use strict';

  var FOOD_VERSION = '0.5';

  var node = typeof module !== 'undefined' && module.exports;
  var U = node ? require('./units.js') : root.PlateUnits;
  var N = node ? require('./nutrients.js') : root.PlateNutrients;

  var SOURCE_NAMES = {
    off: 'Open Food Facts (ODbL)',
    usda: 'USDA FoodData Central',
    usda_basic: 'USDA FoodData Central',
    fatsecret: 'fatsecret Platform'
  };
  /** Address of a food's page on Open Food Facts (where it can be corrected), or null for any other source.
   *  A barcode is padded to 8 digits (EAN-8) or 13 (EAN-13, which holds a 12-digit UPC with a leading zero). */
  function offProductUrl(food) {
    if (!food || food.source !== 'off' || !/^\d+$/.test(food.sourceId || '')) return null;
    var code = food.sourceId.replace(/^0+/, '');
    while (code.length < (code.length <= 8 ? 8 : 13)) code = '0' + code;
    return 'https://world.openfoodfacts.org/product/' + code;
  }

  // fatsecret's first food.get version reports these as a percentage of the Daily Value instead of an amount
  var PERCENT_DV_KEYS = ['vitamin_a', 'vitamin_c', 'calcium', 'iron'];

  // Units offered after the source's own servings, in display order
  var UNIT_CHOICES = ['g', 'oz', 'lb', 'ml', 'floz', 'cup', 'tbsp', 'tsp'];

  var NO_BASE_REASON = 'The source gives no weight or volume for this item.';
  var NO_DENSITY_REASON = 'Needs a density to convert between weight and volume, and none is known for this item.';

  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  /** Builds the density for converting between grams and millilitres from serving text, or null. */
  function densityFromServing(parsed, metricBase) {
    if (!parsed || !parsed.household || !parsed.household.unit || !metricBase) return null;
    var h = parsed.household;
    var kind = U.kindOf(h.unit);
    var grams = null, ml = null;
    if (kind === 'volume' && metricBase.kind === 'g') {
      // Household volume with a weight, e.g. "2 tbsp (32 g)": nutrition labels round household volumes
      ml = h.count * (U.LABEL_ML[h.unit] !== undefined ? U.LABEL_ML[h.unit] : U.VOLUME_ML[h.unit]);
      grams = metricBase.amount;
    } else if (kind === 'mass' && metricBase.kind === 'ml') {
      grams = h.count * U.MASS_G[h.unit];
      ml = metricBase.amount;
    }
    if (!isNum(grams) || !isNum(ml) || grams <= 0 || ml <= 0) return null;
    return { gPerMl: grams / ml, estimate: false, how: 'from the serving "' + parsed.text + '"' };
  }

  /** The density to use for a food: from a serving when possible, else a labelled estimate for drinks, else null. */
  function chooseDensity(food, fromServing) {
    if (fromServing) return fromServing;
    if (food.beverage === true && (food.baseKind === 'g' || food.baseKind === 'ml')) {
      return { gPerMl: 1, estimate: true, how: 'assumes 1 g is about 1 ml (a drink)' };
    }
    return null;
  }

  /** Converts a lookup nutrient entry's value into the canonical unit, or null. */
  function entryValue(entry, field, key) {
    if (!entry || !isNum(entry[field])) return null;
    return N.convert(entry[field], entry.unit, N.get(key).unit);
  }

  /** Maps one source entry from api/lookup.php to a Food, or null when the source did not find the item. */
  function fromLookupSource(src, srcKey, gtin14, fetchedAt) {
    if (!src || (src.status !== 'found' && src.status !== 'found_no_nutrition')) return null;
    var serving = src.serving || {};
    var unit = serving.unit ? U.normalizeUnit(serving.unit) : null;
    var base = (isNum(serving.amount) && unit) ? U.toBase(serving.amount, unit) : null;
    var parsed = serving.text ? U.parseServing(serving.text) : null;

    // What the per-100 values are measured in: the source's stated basis, else the serving's own base
    var basisKind = src.per_basis === '100g' ? 'g' : (src.per_basis === '100ml' ? 'ml' : null);
    var baseKind = basisKind || (base ? base.kind : null);

    var per100 = {}, perServing = {}, anyServing = false;
    N.LIST.forEach(function (n) {
      var entry = src.nutrients ? src.nutrients[n.key] : null;
      var ps = entryValue(entry, 'per_serving', n.key);
      var p100 = entryValue(entry, 'per_100', n.key);
      if (p100 === null && ps !== null && base && base.kind === baseKind) p100 = ps * 100 / base.amount;   // derived from the label's serving
      per100[n.key] = p100;
      perServing[n.key] = ps;
      if (ps !== null) anyServing = true;
    });

    var food = {
      source: srcKey,
      sourceId: srcKey === 'usda' ? (src.fdc_id === undefined || src.fdc_id === null ? gtin14 : String(src.fdc_id)) : String(gtin14 || ''),
      name: src.name || '',
      brand: src.brand || '',
      attribution: SOURCE_NAMES[srcKey] || srcKey,
      fetchedAt: fetchedAt || null,
      notes: (src.warnings || []).slice(),
      baseKind: baseKind,
      per100: per100,
      servings: [],
      beverage: typeof src.beverage === 'boolean' ? src.beverage : null,
      density: null,
      other: src.other_nutrients || []
    };
    if (base) {
      food.servings.push({
        id: 'serving:0',
        label: serving.text || (U.formatNumber(serving.amount) + ' ' + U.label(unit)),
        baseKind: base.kind,
        baseAmount: base.amount,
        perServing: anyServing ? perServing : null
      });
    }
    food.density = chooseDensity(food, densityFromServing(parsed, base));
    return addPerPiece(food);
  }

  /** Maps a whole api/lookup.php answer to { off: Food|null, usda: Food|null }. */
  function fromLookup(data, fetchedAt) {
    var sources = (data && data.sources) || {};
    return {
      off: fromLookupSource(sources.off, 'off', data && data.gtin14, fetchedAt),
      usda: fromLookupSource(sources.usda, 'usda', data && data.gtin14, fetchedAt)
    };
  }

  /** Reads fatsecret's string numbers: "12.5" becomes 12.5, anything else null. */
  function fsNumber(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  /** Maps api/restaurant.php item detail ({ food, api_version }) to a Food, or null when it has no servings. */
  function fromFatsecret(data, fetchedAt) {
    var f = data && data.food;
    if (!f || !Array.isArray(f.servings) || !f.servings.length) return null;
    var percentDv = data.api_version === 'v1';
    var notes = [];
    var servings = f.servings.map(function (s, i) {
      var ps = {}, any = false;
      N.LIST.forEach(function (n) {
        var v = fsNumber(s[n.fatsecret]);
        if (v !== null && percentDv && PERCENT_DV_KEYS.indexOf(n.key) !== -1) v = N.amountFromPercentDv(n.key, v);
        ps[n.key] = v;
        if (v !== null) any = true;
      });
      var metricAmount = fsNumber(s.metric_serving_amount);
      var metricUnit = s.metric_serving_unit ? U.normalizeUnit(s.metric_serving_unit) : null;
      var base = (metricAmount !== null && metricAmount > 0 && metricUnit) ? U.toBase(metricAmount, metricUnit) : null;
      var parsed = U.parseServing(s.serving_description || '');
      return {
        id: 'serving:' + i,
        label: s.serving_description || ('Serving ' + (i + 1)),
        baseKind: base ? base.kind : null,
        baseAmount: base ? base.amount : null,
        perServing: any ? ps : null,
        isDefault: s.is_default === '1' || s.is_default === 1,
        _density: densityFromServing(parsed, base)
      };
    });
    if (percentDv) notes.push('Vitamins A and C, calcium and iron were reported as % of the Daily Value and are converted to amounts using FDA adult Daily Values.');

    // The item's per-100 values come from one serving that has a weight or volume (the default one when possible)
    var usable = servings.filter(function (s) { return s.baseAmount && s.perServing; });
    var chosen = usable.filter(function (s) { return s.isDefault; })[0] || usable[0] || null;
    var per100 = {};
    N.LIST.forEach(function (n) {
      var v = chosen ? chosen.perServing[n.key] : null;
      per100[n.key] = (isNum(v) && chosen) ? v * 100 / chosen.baseAmount : null;
    });
    servings.sort(function (a, b) { return (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0); });
    servings.forEach(function (s, i) { s.id = 'serving:' + i; });

    var food = {
      source: 'fatsecret',
      sourceId: String(f.food_id || ''),
      name: f.food_name || '',
      brand: f.brand_name || '',
      attribution: SOURCE_NAMES.fatsecret,
      fetchedAt: fetchedAt || null,
      notes: notes,
      baseKind: chosen ? chosen.baseKind : null,
      per100: per100,
      servings: servings,
      beverage: null,
      density: null,
      other: []
    };
    var fromServing = null;
    servings.forEach(function (s) { if (!fromServing && s._density) fromServing = s._density; });
    food.density = chooseDensity(food, fromServing);
    servings.forEach(function (s) { delete s._density; delete s.isDefault; });
    return addPerPiece(food);
  }

  /** Maps api/basic.php item detail ({ name, values per 100 g, portions [{ label, grams }] }) to a Food, or null. */
  function fromBasic(data, fetchedAt) {
    var f = data && data.food;
    if (!f || !f.values) return null;
    var per100 = {};
    N.LIST.forEach(function (n) { per100[n.key] = isNum(f.values[n.key]) ? f.values[n.key] : null; });
    var fromServing = null;
    var servings = (f.portions || []).filter(function (p) { return p && isNum(p.grams) && p.grams > 0; }).map(function (p, i) {
      // A cup or spoon weight also says how heavy this food is for its volume
      var first = /^(fl\.? ?oz|[a-z]+)/i.exec(p.label);
      var unit = first ? U.normalizeUnit(first[1]) : null;
      if (!fromServing && unit && U.kindOf(unit) === 'volume') {
        fromServing = { gPerMl: p.grams / U.toBase(1, unit).amount, estimate: false, how: 'from the measure "' + p.label + '"' };
      }
      return { id: 'serving:' + i, label: '1 ' + p.label + ' (' + U.formatNumber(p.grams) + ' g)', baseKind: 'g', baseAmount: p.grams, perServing: null };
    });
    var food = {
      source: 'usda_basic', sourceId: '', name: f.name || '', brand: '', attribution: SOURCE_NAMES.usda_basic,
      fetchedAt: fetchedAt || null, notes: [], baseKind: 'g', per100: per100, servings: servings, beverage: null, density: null, other: []
    };
    food.density = chooseDensity(food, fromServing);
    return food;
  }

  /** Singular of a counted word ("strips" becomes "strip", "cookies" "cookie", "sandwiches" "sandwich"). */
  function singular(word) {
    var w = String(word).trim();
    if (/ies$/i.test(w) && w.length > 4) return w.slice(0, -3) + 'y';
    if (/(ch|sh|x|ss|z)es$/i.test(w)) return w.slice(0, -2);
    if (/[^s]s$/i.test(w)) return w.slice(0, -1);
    return w;
  }

  /**
   * Adds a "per <piece>" serving after the source's own servings for each one counted in pieces ("3 strips" gives
   * "per strip"), so a number of pieces can be typed directly. Its numbers are the counted serving divided by the count.
   */
  function addPerPiece(food) {
    var added = [];
    food.servings.forEach(function (s) {
      var h = U.parseServing(s.label).household;
      if (!h || h.unit || !h.word || !(h.count > 1)) return;       // only a plain count of a non-unit word
      var label = 'per ' + singular(h.word).toLowerCase();
      var taken = food.servings.concat(added).some(function (x) { return x.label.toLowerCase() === label; });
      if (taken || (!s.perServing && !s.baseAmount)) return;
      added.push({
        id: '',
        label: label,
        baseKind: s.baseKind,
        baseAmount: s.baseAmount ? s.baseAmount / h.count : null,
        perServing: s.perServing ? N.times(s.perServing, 1 / h.count) : null
      });
    });
    added.forEach(function (s) { s.id = 'serving:' + food.servings.length; food.servings.push(s); });
    return food;
  }

  /** Result object for an amount that cannot be converted. */
  function fail(reason) { return { ok: false, reason: reason }; }

  /**
   * Converts an amount in a unit into nutrients. unitId is 'serving:<n>' (one of the source's servings) or a unit id
   * (g oz lb ml floz cup tbsp tsp). Returns { ok, base: { kind, amount }, nutrients, estimate, how } or { ok: false, reason }.
   */
  function resolve(food, qty, unitId) {
    if (!food) return fail('No item.');
    if (!isNum(qty) || qty < 0) return fail('Enter an amount.');

    if (String(unitId).indexOf('serving:') === 0) {
      var s = food.servings.filter(function (x) { return x.id === unitId; })[0];
      if (!s) return fail('That serving is not available.');
      var nutrients = null;
      if (s.perServing) nutrients = N.times(s.perServing, qty);
      else if (s.baseAmount && s.baseKind === food.baseKind && food.per100) nutrients = N.scale(food.per100, s.baseAmount * qty);
      if (!nutrients) return fail('The source gives no nutrition for that serving.');
      var sBase = s.baseAmount ? { kind: s.baseKind, amount: s.baseAmount * qty } : null;
      return {
        ok: true, base: sBase, nutrients: nutrients, estimate: !!s.estimate,
        how: U.formatNumber(qty) + ' x ' + s.label + (sBase ? ' = ' + U.formatNumber(sBase.amount) + ' ' + sBase.kind : '')
      };
    }

    var kind = U.kindOf(unitId);
    if (!kind) return fail('Unknown unit.');
    if (!food.baseKind) return fail(NO_BASE_REASON);
    var entered = U.toBase(qty, unitId);
    var amount = entered.amount, estimate = false, how = U.formatNumber(qty) + ' ' + U.label(unitId) + ' = ' + U.formatNumber(entered.amount) + ' ' + entered.kind;
    if (entered.kind !== food.baseKind) {
      var d = food.density;
      if (!d) return fail(NO_DENSITY_REASON);
      amount = entered.kind === 'ml' ? entered.amount * d.gPerMl : entered.amount / d.gPerMl;
      estimate = d.estimate;
      how += ' = ' + U.formatNumber(amount) + ' ' + food.baseKind + ' (' + d.how + (d.estimate ? ', estimate' : '') + ')';
    }
    return { ok: true, base: { kind: food.baseKind, amount: amount }, nutrients: N.scale(food.per100, amount), estimate: estimate, how: how };
  }

  /** Lists the unit chips for a food: the source's servings, then the common units, each enabled or disabled with a reason. */
  function unitOptions(food) {
    var options = food.servings.map(function (s) {
      return { id: s.id, label: s.label, group: 'serving', enabled: resolve(food, 1, s.id).ok, estimate: false, reason: '' };
    });
    UNIT_CHOICES.forEach(function (u) {
      var r = resolve(food, 1, u);
      options.push({ id: u, label: U.label(u), group: U.kindOf(u), enabled: r.ok, estimate: !!r.estimate, reason: r.ok ? '' : r.reason });
    });
    return options;
  }

  /** The amount and unit to show first: one of the source's servings, else 100 g or 100 ml, else nothing. */
  function defaultAmount(food) {
    if (food.servings.length && resolve(food, 1, food.servings[0].id).ok) return { qty: 1, unit: food.servings[0].id };
    if (food.baseKind === 'g') return { qty: 100, unit: 'g' };
    if (food.baseKind === 'ml') return { qty: 100, unit: 'ml' };
    return null;
  }

  var api = {
    fromLookupSource: fromLookupSource, fromLookup: fromLookup, fromFatsecret: fromFatsecret, fromBasic: fromBasic,
    offProductUrl: offProductUrl, resolve: resolve, unitOptions: unitOptions, defaultAmount: defaultAmount,
    UNIT_CHOICES: UNIT_CHOICES, version: FOOD_VERSION
  };

  root.PlateFood = api;
  if (node) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
