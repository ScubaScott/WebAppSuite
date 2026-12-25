// Plate log core v0.4: pure functions, no DOM, no storage and no network.
// A log entry is one static point-in-time record: the name, what was eaten and the nutrient numbers already scaled to the
// portion eaten, plus a short source label. It never holds a source id, per-100 data, servings or a fetch time, and it is
// never used as lookup data. This file builds entries from a lookup result or a Quick add form, validates them, adds up a
// day, groups it by meal, does day arithmetic on 'YYYY-MM-DD' keys and writes the CSV and JSON exports.
//
// Entry = { id, created_at, updated_at, deleted, date 'YYYY-MM-DD', meal, name, portion, source, estimate,
//           nutrients: { canonicalKey: number | null } }
(function (root) {
  'use strict';

  var LOG_CORE_VERSION = '0.5';

  var node = typeof module !== 'undefined' && module.exports;
  var N = node ? require('./nutrients.js') : root.PlateNutrients;

  var MEALS = [
    { id: 'breakfast', label: 'Breakfast' },
    { id: 'lunch', label: 'Lunch' },
    { id: 'dinner', label: 'Dinner' },
    { id: 'snack', label: 'Snack' }
  ];
  // Short attribution labels kept on an entry in place of any source id
  var SOURCES = { off: 'Open Food Facts', usda: 'USDA', usda_basic: 'USDA basic food', fatsecret: 'fatsecret', manual: 'Manual', recipe: 'Recipe' };
  // Quick add fields in display order (all canonical nutrient keys)
  var QUICK_FIELDS = ['calories', 'protein', 'carbs_total', 'fat', 'saturated_fat', 'sugars', 'fiber', 'sodium'];
  var QUICK_LABELS = {
    calories: 'Calories (kcal)', protein: 'Protein (g)', carbs_total: 'Total carbohydrate (g)', fat: 'Total fat (g)',
    saturated_fat: 'Saturated fat (g)', sugars: 'Total sugars (g)', fiber: 'Fiber (g)', sodium: 'Sodium (mg)'
  };
  var NAME_MAX = 120;
  var PORTION_MAX = 200;

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function pad(n, w) { var s = String(n); while (s.length < w) s = '0' + s; return s; }

  /* ------------------------------------------------------------------ days */

  /** True for a real calendar date written as 'YYYY-MM-DD'. */
  function isDayKey(text) {
    if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
    var y = +text.slice(0, 4), m = +text.slice(5, 7), d = +text.slice(8, 10);
    var t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  }

  /** The 'YYYY-MM-DD' key for a Date in the phone's local time zone. */
  function dayKey(date) {
    return pad(date.getFullYear(), 4) + '-' + pad(date.getMonth() + 1, 2) + '-' + pad(date.getDate(), 2);
  }

  /** The day key n days after (or before, when negative) the given key; null for an invalid key. */
  function shiftDay(key, n) {
    if (!isDayKey(key)) return null;
    var t = new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10) + n));
    return pad(t.getUTCFullYear(), 4) + '-' + pad(t.getUTCMonth() + 1, 2) + '-' + pad(t.getUTCDate(), 2);
  }

  /** A short label for a day: "Today", "Yesterday", "Tomorrow", else "Thu, Dec 17" (the year is added outside the current year). */
  function dayLabel(key, todayKey) {
    if (!isDayKey(key)) return '';
    if (todayKey === key) return 'Today';
    if (todayKey && shiftDay(todayKey, -1) === key) return 'Yesterday';
    if (todayKey && shiftDay(todayKey, 1) === key) return 'Tomorrow';
    var t = new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10)));
    var opts = { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' };
    if (!todayKey || todayKey.slice(0, 4) !== key.slice(0, 4)) opts.year = 'numeric';
    return t.toLocaleDateString('en-US', opts);
  }

  /** The meal to suggest for an hour of the day (0 to 23). */
  function mealForHour(hour) {
    if (hour >= 4 && hour < 11) return 'breakfast';
    if (hour >= 11 && hour < 15) return 'lunch';
    if (hour >= 17 && hour < 21) return 'dinner';
    return 'snack';
  }

  /** The label for a meal id ('' for an unknown id). */
  function mealLabel(id) {
    var m = MEALS.filter(function (x) { return x.id === id; })[0];
    return m ? m.label : '';
  }

  /* --------------------------------------------------------------- entries */

  /** Keeps only canonical nutrient keys with finite numbers; every other canonical key becomes null. */
  function cleanNutrients(values) {
    var out = {};
    N.LIST.forEach(function (n) {
      var v = values ? values[n.key] : null;
      out[n.key] = isNum(v) ? v : null;
    });
    return out;
  }

  /** The display name for a looked-up food: the brand is folded in unless the name already contains it. */
  function displayName(food) {
    var name = String((food && food.name) || '').trim();
    var brand = String((food && food.brand) || '').trim();
    if (brand && name.toLowerCase().indexOf(brand.toLowerCase()) < 0) name = brand + ' ' + name;
    return name || 'Item';
  }

  /**
   * Builds an entry from a lookup result. food is a PlateFood, resolved is PlateFood.resolve(food, qty, unit) (ok true).
   * opts: { id, now (ISO), date, meal, name (optional override), createdAt (optional, kept when replacing an entry) }.
   * Returns { ok: true, entry } or { ok: false, error }.
   */
  function buildEntry(food, resolved, opts) {
    if (!food || !resolved || !resolved.ok) return { ok: false, error: 'No amount to log.' };
    var checked = checkCommon(opts, displayName(food));
    if (!checked.ok) return checked;
    var source = SOURCES[food.source] ? food.source : null;
    if (!source) return { ok: false, error: 'Unknown source.' };
    // The product barcode the item was found by (barcode sources only) so the same lookup can be repeated
    var upc = (source === 'off' || source === 'usda') && /^\d{8,14}$/.test(String(opts.upc || '')) ? String(opts.upc) : null;
    var entry = {
        id: opts.id, created_at: opts.createdAt || opts.now, updated_at: opts.now, deleted: false,
        date: opts.date, meal: opts.meal, name: checked.name,
        portion: String(resolved.how || '').slice(0, PORTION_MAX),
        source: source, estimate: !!resolved.estimate,
        nutrients: cleanNutrients(resolved.nutrients)
    };
    if (upc) entry.upc = upc;
    return { ok: true, entry: entry };
  }

  /** Validates the fields every entry shares (day, meal, name, id, time). Returns { ok, name } or { ok: false, error }. */
  function checkCommon(opts, fallbackName) {
    if (!opts || !opts.id || !opts.now) return { ok: false, error: 'Missing id or time.' };
    if (!isDayKey(opts.date)) return { ok: false, error: 'Choose a valid day.' };
    if (!mealLabel(opts.meal)) return { ok: false, error: 'Choose a meal.' };
    var name = String(opts.name === undefined || opts.name === null ? fallbackName : opts.name).trim();
    if (!name) return { ok: false, error: 'Enter a name.' };
    return { ok: true, name: name.slice(0, NAME_MAX) };
  }

  /** Parses a typed nutrient amount: '' gives null, a number gives itself, anything else gives NaN. */
  function parseTyped(text) {
    var t = String(text === undefined || text === null ? '' : text).trim().replace(',', '.');
    if (t === '') return null;
    if (!/^\d*\.?\d+$|^\d+\.$/.test(t)) return NaN;
    return Number(t);
  }

  /**
   * Builds a Quick add entry. form: { name, values: { key: typed text or number } }; opts as for buildEntry.
   * Returns { ok: true, entry } or { ok: false, errors: { name?, values?, <key>?, general? } }.
   */
  function quickEntry(form, opts) {
    var errors = {};
    var checked = checkCommon(Object.assign({}, opts, { name: form && form.name }), '');
    if (!checked.ok) {
      if (/name/i.test(checked.error)) errors.name = checked.error; else errors.general = checked.error;
    }
    var nutrients = {};
    var any = false;
    QUICK_FIELDS.forEach(function (k) {
      var v = parseTyped(form && form.values ? form.values[k] : '');
      if (v !== null && (isNaN(v) || v < 0)) { errors[k] = 'Enter a number, 0 or more.'; nutrients[k] = null; return; }
      nutrients[k] = v;
      if (v !== null) any = true;
    });
    if (!any && !Object.keys(errors).some(function (k) { return QUICK_FIELDS.indexOf(k) >= 0; })) errors.values = 'Enter at least one number.';
    if (Object.keys(errors).length) return { ok: false, errors: errors };
    return {
      ok: true,
      entry: {
        id: opts.id, created_at: opts.createdAt || opts.now, updated_at: opts.now, deleted: false,
        date: opts.date, meal: opts.meal, name: checked.name, portion: 'Quick add', source: 'manual', estimate: false,
        nutrients: cleanNutrients(nutrients)
      }
    };
  }

  /* ---------------------------------------------------------------- totals */

  /** Adds up the live entries: each canonical key is the sum of its non-null values, or null when no entry has it. */
  function totals(entries) {
    var out = {};
    N.LIST.forEach(function (n) { out[n.key] = null; });
    (entries || []).forEach(function (e) {
      if (!e || e.deleted) return;
      N.LIST.forEach(function (n) {
        var v = e.nutrients ? e.nutrients[n.key] : null;
        if (isNum(v)) out[n.key] = (out[n.key] === null ? 0 : out[n.key]) + v;
      });
    });
    N.LIST.forEach(function (n) { if (out[n.key] !== null) out[n.key] = Math.round(out[n.key] * 1e6) / 1e6; });
    return out;
  }

  /** For each mandatory label nutrient, how many live entries have no number for it ({ key: count }; voluntary nutrients are left out). */
  function missingCounts(entries) {
    var out = {};
    N.MANDATORY.forEach(function (k) { out[k] = 0; });
    (entries || []).forEach(function (e) {
      if (!e || e.deleted) return;
      N.MANDATORY.forEach(function (k) { if (!e.nutrients || !isNum(e.nutrients[k])) out[k] += 1; });
    });
    return out;
  }

  /** The first day of the week that holds the given day; startDow is 0 (Sunday) to 6 (Saturday). */
  function weekStartKey(key, startDow) {
    if (!isDayKey(key)) return null;
    var dow = new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10))).getUTCDay();
    var back = (dow - (startDow | 0) + 7) % 7;
    return shiftDay(key, -back);
  }

  /** The number of different days that have a live entry, and the per-day average of each nutrient over those days (null when none reported it). */
  function dailyAverage(entries) {
    var days = {}, live = [];
    (entries || []).forEach(function (e) { if (e && !e.deleted) { days[e.date] = true; live.push(e); } });
    var count = Object.keys(days).length;
    var sum = totals(live), avg = {};
    N.LIST.forEach(function (n) { avg[n.key] = (sum[n.key] === null || !count) ? null : Math.round(sum[n.key] / count * 1e6) / 1e6; });
    return { days: count, average: avg, total: sum };
  }

  /** The live entries of one day, oldest first. */
  function entriesForDay(entries, day) {
    return (entries || []).filter(function (e) { return e && !e.deleted && e.date === day; }).sort(byCreated);
  }

  function byCreated(a, b) {
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
    return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
  }

  /** Splits one day's entries into { breakfast: [], lunch: [], dinner: [], snack: [] }, each oldest first. */
  function groupByMeal(entries) {
    var out = {};
    MEALS.forEach(function (m) { out[m.id] = []; });
    (entries || []).forEach(function (e) { if (e && !e.deleted && out[e.meal]) out[e.meal].push(e); });
    MEALS.forEach(function (m) { out[m.id].sort(byCreated); });
    return out;
  }

  /* --------------------------------------------------------------- exports */

  /** One CSV field, quoted when it holds a comma, a quote or a line break. */
  function csvField(value) {
    var s = value === null || value === undefined ? '' : String(value);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /** The live entries in export order: by day, then meal order, then oldest first. */
  function exportOrder(entries) {
    var rank = {};
    MEALS.forEach(function (m, i) { rank[m.id] = i; });
    return (entries || []).filter(function (e) { return e && !e.deleted; }).sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      if (a.meal !== b.meal) return rank[a.meal] - rank[b.meal];
      return byCreated(a, b);
    });
  }

  /** CSV text: date, meal, name, portion, source, estimate, then one column per canonical nutrient with its unit. */
  function toCsv(entries) {
    var head = ['Date', 'Meal', 'Name', 'Portion', 'Source', 'Estimate'].concat(N.LIST.map(function (n) { return n.label + ' (' + n.unit + ')'; }));
    var lines = [head.map(csvField).join(',')];
    exportOrder(entries).forEach(function (e) {
      var row = [e.date, mealLabel(e.meal), e.name, e.portion, SOURCES[e.source] || e.source, e.estimate ? 'yes' : 'no'];
      N.LIST.forEach(function (n) {
        var v = e.nutrients ? e.nutrients[n.key] : null;
        row.push(isNum(v) ? Math.round(v * 1000) / 1000 : '');
      });
      lines.push(row.map(csvField).join(','));
    });
    return lines.join('\r\n') + '\r\n';
  }

  /** JSON text: the live entries without internal ids, nutrients the entry does not have left out. */
  function toJson(entries, goals, recipes, water) {
    var list = exportOrder(entries).map(function (e) {
      var nutrients = {};
      N.LIST.forEach(function (n) { if (e.nutrients && isNum(e.nutrients[n.key])) nutrients[n.key] = e.nutrients[n.key]; });
      var out = { date: e.date, meal: e.meal, name: e.name, portion: e.portion, source: SOURCES[e.source] || e.source, estimate: !!e.estimate, nutrients: nutrients };
      if (e.upc) out.upc = e.upc;
      return out;
    });
    if (!goals && !recipes) return JSON.stringify(list, null, 2) + '\n';
    var targets = (goals || []).filter(function (g) { return !g.deleted; }).map(function (g) {
      return { nutrient: g.nutrient, type: g.kind, min: g.min, max: g.max, from: g.active_from, to: g.active_to || null };
    });
    var out = { log: list, goals: targets };
    // Saved meals and recipes: each item with the numbers it was saved with
    if (recipes) {
      out.recipes = recipes.filter(function (r) { return !r.deleted; }).map(function (r) {
        return {
          name: r.name, kind: r.kind, servings: r.servings === undefined ? null : r.servings,
          items: (r.items || []).map(function (i) {
            var nutrients = {};
            N.LIST.forEach(function (n) { if (i.nutrients && isNum(i.nutrients[n.key])) nutrients[n.key] = i.nutrients[n.key]; });
            return { name: i.name, portion: i.portion, source: SOURCES[i.source] || i.source, estimate: !!i.estimate, nutrients: nutrients };
          })
        };
      });
    }
    // Water: cups drunk per day
    if (water) {
      out.water = water.filter(function (w) { return !w.deleted && w.cups > 0; })
        .map(function (w) { return { date: w.id, cups: w.cups }; })
        .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    }
    return JSON.stringify(out, null, 2) + '\n';
  }

  /**
   * Which water cups to draw when only some fit. goal: cups tracked; filled: cups drunk; width: pixels available.
   * Returns { start, count, left, right }: cups start .. start+count-1 (0-based) are drawn, left and right say whether
   * an ellipsis stands for cups before or after them. Once drinking passes the middle of the row, the last full cup
   * stays there and earlier cups leave on the left, until the final cup is in view.
   */
  function waterWindow(goal, filled, width, cupWidth, moreWidth) {
    if (goal * cupWidth <= width) return { start: 0, count: goal, left: false, right: false };
    // Room for both ellipses is always kept, so the number of cups does not change as the row moves
    var count = Math.max(1, Math.min(goal - 1, Math.floor((width - 2 * moreWidth) / cupWidth)));
    var middle = Math.ceil(count / 2);
    var start = Math.max(0, Math.min(goal - count, Math.min(filled, goal) - middle));
    return { start: start, count: count, left: start > 0, right: start + count < goal };
  }

  var api = {
    MEALS: MEALS, SOURCES: SOURCES, QUICK_FIELDS: QUICK_FIELDS, QUICK_LABELS: QUICK_LABELS, NAME_MAX: NAME_MAX,
    isDayKey: isDayKey, dayKey: dayKey, shiftDay: shiftDay, dayLabel: dayLabel, mealForHour: mealForHour, mealLabel: mealLabel,
    weekStartKey: weekStartKey, dailyAverage: dailyAverage, displayName: displayName, buildEntry: buildEntry, quickEntry: quickEntry, totals: totals, missingCounts: missingCounts,
    entriesForDay: entriesForDay, groupByMeal: groupByMeal, toCsv: toCsv, toJson: toJson, waterWindow: waterWindow, version: LOG_CORE_VERSION
  };
  root.PlateLogCore = api;
  if (node) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
