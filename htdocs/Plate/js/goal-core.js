// Plate goal core v0.1: pure functions, no DOM, no storage and no network.
// A goal record sets a daily target for one nutrient over a span of days:
//   { id, updated_at, deleted, nutrient, kind: 'max'|'min'|'range', min, max, origin: 'manual'|'fda',
//     active_from 'YYYY-MM-DD', active_to 'YYYY-MM-DD' | null }
// A change closes the old record yesterday and starts a new one today, so past days keep the target they had.
// Each day is judged against its daily target. The week adds those targets up over the past days that have log entries:
// the balance is how far their total is outside that budget, and the catch-up figure spreads it over the days left
// (today included). A food that does not report a nutrient is counted as "missing" (the display marks such totals with *).
// Needs nutrients.js and log-core.js.
(function (root) {
  'use strict';

  var GOAL_CORE_VERSION = '0.2';

  var node = typeof module !== 'undefined' && module.exports;
  var N = node ? require('./nutrients.js') : root.PlateNutrients;
  var L = node ? require('./log-core.js') : root.PlateLogCore;

  var KINDS = { max: 'Limit', min: 'Minimum', range: 'Range' };
  var ORIGINS = ['manual', 'fda'];
  var SIGNIFICANT_PERCENT = 25;           // share of a daily target that gets a food highlighted

  var LIMITS = ['sodium', 'saturated_fat', 'trans_fat', 'added_sugars', 'sugars', 'cholesterol'];
  var RANGES = ['calories', 'carbs_total', 'fat'];
  var SUGGESTED_KIND = {};
  N.LIST.forEach(function (n) {
    SUGGESTED_KIND[n.key] = LIMITS.indexOf(n.key) >= 0 ? 'max' : (RANGES.indexOf(n.key) >= 0 ? 'range' : 'min');
  });

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function round(v) { return Math.round(v * 1e6) / 1e6; }

  /** An amount with thousands separators and the decimals the nutrient display uses. */
  function amount(key, value) {
    var text = N.format(key, value);
    return text === '' ? '' : Number(text).toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  function unitOf(key) { return N.get(key).unit; }
  function withUnit(key, value) { return amount(key, value) + ' ' + unitOf(key); }

  /* --------------------------------------------------------------- records */

  /** An error message for a goal's nutrient, type and numbers, or '' when they are acceptable. */
  function validateGoal(g) {
    if (!g || !N.get(g.nutrient)) return 'Choose a nutrient.';
    if (!KINDS[g.kind]) return 'Choose a goal type.';
    var min = g.min, max = g.max;
    var bad = [min, max].some(function (v) { return v !== null && !(isNum(v) && v >= 0); });
    if (bad) return 'Targets must be numbers of 0 or more.';
    if (g.kind === 'max' && (max === null || min !== null)) return 'Enter the most you want in a day.';
    if (g.kind === 'min' && (min === null || max !== null)) return 'Enter the least you want in a day.';
    if (g.kind === 'range' && min === null && max === null) return 'Enter a low and a high number.';
    if (g.kind === 'range' && min !== null && max !== null && min > max) return 'The low number is above the high number.';
    return '';
  }

  /** True when the record sets a target on the day. */
  function covers(g, day) {
    return !g.deleted && g.active_from <= day && (g.active_to === null || g.active_to === undefined || day <= g.active_to);
  }

  /** The goals in force on a day, one per nutrient (the latest edit wins), in the nutrient list's order. */
  function activeGoals(goals, day) {
    var by = {};
    (goals || []).forEach(function (g) {
      if (!g || !covers(g, day) || !N.get(g.nutrient)) return;
      if (!by[g.nutrient] || String(g.updated_at) > String(by[g.nutrient].updated_at)) by[g.nutrient] = g;
    });
    return N.LIST.filter(function (n) { return by[n.key]; }).map(function (n) { return by[n.key]; });
  }

  /**
   * The records to save when a nutrient's goal is set from today on. values: { kind, min, max, origin };
   * opts: { today, now, id } (id is used only when a new record is needed). Returns [] when nothing changes.
   */
  function changeGoal(goals, nutrient, values, opts) {
    var current = (goals || []).filter(function (g) { return g.nutrient === nutrient && covers(g, opts.today); });
    current.sort(function (a, b) { return String(a.updated_at) < String(b.updated_at) ? 1 : -1; });
    var fields = { nutrient: nutrient, kind: values.kind, min: values.min, max: values.max, origin: values.origin || 'manual' };
    var top = current[0];
    if (current.length === 1 && top.kind === fields.kind && top.min === fields.min && top.max === fields.max) return [];
    var out = [], reuse = null;
    current.forEach(function (g) {
      if (g.active_from === opts.today) {
        if (!reuse) reuse = g;
        else out.push(Object.assign({}, g, { deleted: true, updated_at: opts.now }));
      } else {
        out.push(Object.assign({}, g, { active_to: L.shiftDay(opts.today, -1), updated_at: opts.now }));
      }
    });
    out.push(Object.assign({ id: reuse ? reuse.id : opts.id, updated_at: opts.now, deleted: false, active_from: opts.today, active_to: null }, fields));
    return out;
  }

  /** The records to save when a nutrient's goal is removed from today on. */
  function removeGoal(goals, nutrient, opts) {
    return (goals || []).filter(function (g) { return g.nutrient === nutrient && covers(g, opts.today); }).map(function (g) {
      if (g.active_from === opts.today) return Object.assign({}, g, { deleted: true, updated_at: opts.now });
      return Object.assign({}, g, { active_to: L.shiftDay(opts.today, -1), updated_at: opts.now });
    });
  }

  /** Starting goals from the FDA adult Daily Values: { nutrient, kind, min, max, origin } for each nutrient that has one. */
  function fdaTemplate() {
    return N.LIST.filter(function (n) { return n.dv !== null; }).map(function (n) {
      var kind = SUGGESTED_KIND[n.key];
      return { nutrient: n.key, kind: kind, min: kind === 'min' ? n.dv : null, max: kind === 'min' ? null : n.dv, origin: 'fda' };
    });
  }

  /* ------------------------------------------------------------------ text */

  /** The target as text: "2,300 mg", "at least 50 g", "1,800 to 2,200 kcal". */
  function targetText(g) {
    var k = g.nutrient;
    if (g.kind === 'max') return 'up to ' + withUnit(k, g.max);
    if (g.kind === 'min') return 'at least ' + withUnit(k, g.min);
    if (g.min === null) return 'up to ' + withUnit(k, g.max);
    if (g.max === null) return 'at least ' + withUnit(k, g.min);
    return amount(k, g.min) + ' to ' + withUnit(k, g.max);
  }

  /** The number a percentage is measured against: the high end when there is one, else the low end. */
  function targetNumber(g) { return g.max !== null ? g.max : g.min; }

  /** 'met', 'over' (above the high end), 'short' (below a minimum) or 'under' (below a range). */
  function statusOf(g, total) {
    if (g.max !== null && total > g.max + 1e-9) return 'over';
    if (g.min !== null && total < g.min - 1e-9) return g.kind === 'min' ? 'short' : 'under';
    return 'met';
  }

  /** A short plain statement of where a day stands: "300 mg left", "200 mg over", "12 g to go". */
  function statusText(g, total) {
    var k = g.nutrient, status = statusOf(g, total);
    if (status === 'over') return withUnit(k, total - g.max) + ' over';
    if (status === 'short' || status === 'under') return withUnit(k, g.min - total) + ' to go';
    if (g.max !== null) return withUnit(k, g.max - total) + ' left';
    return 'reached';
  }

  /* -------------------------------------------------------------- progress */

  /** The sum of one nutrient over entries, and how many entries do not report it. */
  function sumOf(entries, key) {
    var total = 0, missing = 0;
    entries.forEach(function (e) {
      var v = e.nutrients ? e.nutrients[key] : null;
      if (isNum(v)) total += v; else missing += 1;
    });
    return { total: round(total), missing: missing };
  }

  /** One day against its goals: the roll-up records { date, nutrient, kind, min, max, total, missing, status, percent }. */
  function dayProgress(entries, goals, day) {
    var list = L.entriesForDay(entries, day);
    return activeGoals(goals, day).map(function (g) {
      var s = sumOf(list, g.nutrient);
      var t = targetNumber(g);
      return {
        date: day, nutrient: g.nutrient, kind: g.kind, min: g.min, max: g.max, total: s.total, missing: s.missing,
        status: statusOf(g, s.total), percent: t > 0 ? s.total / t * 100 : null
      };
    });
  }

  /**
   * The week holding today, for each goal in force today: seven day cells, the balance of the past logged days (positive
   * is over the budget, negative is under it or short), and the daily figure that gets back on track, or null when on track.
   */
  function weekProgress(entries, goals, today, weekStart) {
    var first = L.weekStartKey(today, weekStart);
    var keys = [], i;
    for (i = 0; i < 7; i++) keys.push(L.shiftDay(first, i));
    var daysLeft = keys.filter(function (k) { return k >= today; }).length;

    return activeGoals(goals, today).map(function (now) {
      var total = 0, low = 0, high = 0, hasHigh = true, counted = 0, partial = false;
      var days = keys.map(function (key) {
        var g = activeGoals(goals, key).filter(function (x) { return x.nutrient === now.nutrient; })[0];
        var list = L.entriesForDay(entries, key);
        var cell = { date: key, total: null, missing: 0, status: null };
        if (key > today) { cell.status = 'future'; return cell; }
        if (!g) { cell.status = 'nogoal'; return cell; }
        if (!list.length) { cell.status = 'nolog'; return cell; }
        var s = sumOf(list, now.nutrient);
        cell.total = s.total;
        cell.missing = s.missing;
        cell.status = statusOf(g, s.total);
        if (key < today) {
          counted += 1;
          total += s.total;
          if (s.missing) partial = true;
          low += g.min === null ? 0 : g.min;
          if (g.max === null) hasHigh = false; else high += g.max;
        }
        return cell;
      });

      var balance = 0;
      if (counted) {
        if (now.kind === 'max') balance = hasHigh ? total - high : 0;
        else if (now.kind === 'min') balance = total - low;
        else if (hasHigh && total > high) balance = total - high;
        else if (total < low) balance = total - low;
      }
      balance = round(balance);

      // Only a balance on the wrong side of the goal changes what to aim for
      var catchUp = null;
      if (daysLeft > 0) {
        if (balance > 0 && now.max !== null && now.kind !== 'min') catchUp = now.max - balance / daysLeft;
        else if (balance < 0 && now.min !== null && now.kind !== 'max') catchUp = now.min - balance / daysLeft;
      }
      if (catchUp !== null) catchUp = Math.max(0, round(catchUp));

      return { nutrient: now.nutrient, goal: now, days: days, counted: counted, balance: balance, partial: partial, daysLeft: daysLeft, catchUp: catchUp };
    });
  }

  /** The number of days of the week holding `today`, counted from its first day through today (1 to 7). */
  function weekDaysSoFar(today, weekStart) {
    var first = L.weekStartKey(today, weekStart), n = 1;
    while (L.shiftDay(first, n) <= today && n < 7) n += 1;
    return n;
  }

  /**
   * The week as one cumulative bar per goal in force today: the target is the daily goal x 7, the fill is the week's total so
   * far, and the marker is the daily goal x the days elapsed (from the week's first day through today, logged or not).
   * Returns { days, items: [{ nutrient, goal, total, missing, min, max, days, status, percent, marker }] }: min and max are the
   * week's figures (daily x 7), percent is the total against the high end (else the low end), marker is days / 7 as a percent,
   * and status is 'over' past the week's high end, 'short' / 'under' below the pace (daily low end x days) and else 'met'.
   */
  function weekCumulative(entries, goals, today, weekStart) {
    var first = L.weekStartKey(today, weekStart);
    var last = L.shiftDay(first, 6);
    var days = weekDaysSoFar(today, weekStart);
    var list = (entries || []).filter(function (e) { return e && !e.deleted && e.date >= first && e.date <= last; });
    var items = activeGoals(goals, today).map(function (g) {
      var s = sumOf(list, g.nutrient);
      var wMin = g.min === null ? null : round(g.min * 7), wMax = g.max === null ? null : round(g.max * 7);
      var pace = { kind: g.kind, min: g.min === null ? null : round(g.min * days), max: wMax };
      var t = wMax !== null ? wMax : wMin;
      return {
        nutrient: g.nutrient, goal: g, total: s.total, missing: s.missing, min: wMin, max: wMax, days: days,
        status: statusOf(pace, s.total), percent: t > 0 ? s.total / t * 100 : null, marker: days / 7 * 100
      };
    });
    return { days: days, items: items };
  }

  /** One line about a week's balance for a goal, from a weekProgress item. */
  function weekText(w) {
    var k = w.nutrient, g = w.goal;
    if (!w.counted) return 'Week: no earlier logged days yet.';
    var days = w.counted + (w.counted === 1 ? ' day' : ' days');
    var head;
    if (w.balance > 0) head = 'Week: ' + withUnit(k, w.balance) + (g.kind === 'min' ? ' ahead' : ' over') + ' after ' + days + '.';
    else if (w.balance < 0) head = 'Week: ' + withUnit(k, -w.balance) + (g.kind === 'max' ? ' under' : ' short') + ' after ' + days + '.';
    else head = 'Week: on track after ' + days + '.';
    if (w.catchUp === null) return head;
    var left = w.daysLeft + (w.daysLeft === 1 ? ' day' : ' days');
    return head + ' To get back on track: ' + (w.balance > 0 ? 'up to ' : 'at least ') + withUnit(k, w.catchUp) + ' a day for ' + left + '.';
  }

  /* ---------------------------------------------------------------- impact */

  /**
   * What adding a food would do to each goal in force on a day. nutrients are already scaled to the amount; excludeId is
   * the entry being replaced. Only goals the food adds to are returned; over is true when it takes the day or the week
   * past a high end, significant when over or at least 25% of the daily target.
   */
  function impact(nutrients, entries, goals, day, weekStart, excludeId) {
    var others = (entries || []).filter(function (e) { return e && !e.deleted && e.id !== excludeId; });
    var first = L.weekStartKey(day, weekStart);
    var out = [];
    activeGoals(goals, day).forEach(function (g) {
      var added = nutrients ? nutrients[g.nutrient] : null;
      if (!isNum(added) || added <= 0) return;
      var before = sumOf(L.entriesForDay(others, day), g.nutrient).total;
      var after = round(before + added);
      var t = targetNumber(g);
      var percent = t > 0 ? added / t * 100 : null;
      var dayOver = g.max !== null && after > g.max + 1e-9;

      // The week's budget: the high ends of the logged days up to and including this one
      var weekOver = false;
      if (g.max !== null) {
        var total = 0, budget = 0;
        for (var key = first; key && key <= day; key = L.shiftDay(key, 1)) {
          var dg = activeGoals(goals, key).filter(function (x) { return x.nutrient === g.nutrient; })[0];
          var list = L.entriesForDay(others, key);
          if (!dg || dg.max === null || (!list.length && key !== day)) continue;
          total += sumOf(list, g.nutrient).total;
          budget += dg.max;
        }
        weekOver = total + added > budget + 1e-9;
      }
      var over = dayOver || weekOver;
      out.push({
        nutrient: g.nutrient, kind: g.kind, added: added, percent: percent, before: before, after: after,
        dayOver: dayOver, weekOver: weekOver, over: over,
        significant: over || (percent !== null && percent >= SIGNIFICANT_PERCENT)
      });
    });
    return out;
  }

  var api = {
    KINDS: KINDS, ORIGINS: ORIGINS, SUGGESTED_KIND: SUGGESTED_KIND, amount: amount, withUnit: withUnit,
    validateGoal: validateGoal, activeGoals: activeGoals, changeGoal: changeGoal, removeGoal: removeGoal, fdaTemplate: fdaTemplate,
    targetText: targetText, statusOf: statusOf, statusText: statusText,
    dayProgress: dayProgress, weekProgress: weekProgress, weekCumulative: weekCumulative, weekDaysSoFar: weekDaysSoFar, weekText: weekText, impact: impact, version: GOAL_CORE_VERSION
  };
  root.PlateGoalCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
