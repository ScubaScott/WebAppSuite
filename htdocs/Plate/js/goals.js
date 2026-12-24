// Plate Goals module v0.5: daily nutrient targets, set here and shown across the app.
// The tab lists every nutrient: a tick shows it on the Log and Summary totals (synced shownNutrients setting), and tapping
// it sets, changes or removes its goal. It also fills goals in from the FDA Daily Values, and shows the week: a mark per day, the balance so far and what gets back on track. All judging is in
// js/goal-core.js; a change applies from today on. The Water card sets how many cups the Log tracks (synced waterCups).
// The module offers one service, goals.prepare, which loads the goals and log once and returns { forDay(day),
// forAverage(entries, average), impact(day, excludeId, nutrients) } for the Log, Summary and Lookup screens. It is undefined while Goals is off.
// Needs js/nutrients.js, log-core.js, goal-core.js, sheet.js, store.js and shell.js. All text is inserted with textContent.

const GOALS_VERSION = '0.5';

(function () {
  'use strict';

  var CUPS_MAX = 40;                    // most water cups the Log can track
  var C = PlateLogCore;
  var G = PlateGoalCore;
  var N = PlateNutrients;
  var MARKS = { met: 'met', over: 'over', short: 'short', under: 'below', nolog: 'not logged', nogoal: 'no goal', future: '' };

  /** Creates an element with optional class and text. */
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function today() { return C.dayKey(new Date()); }
  function label(key) { return N.get(key).label; }
  function weekday(key) {
    return new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10))).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  }

  /** The goals and live log entries now stored. */
  function loadData() {
    return Promise.all([PlateStore.getAll('goals'), PlateStore.getAll('log_entries')]).then(function (lists) {
      return { goals: lists[0].filter(function (g) { return !g.deleted; }), entries: lists[1].filter(function (e) { return !e.deleted; }) };
    });
  }

  function weekStart() { return Number(PlateShell.settings.get('weekStart')) || 0; }

  /** The week's progress by nutrient. */
  function weekByNutrient(data) {
    var out = {};
    G.weekProgress(data.entries, data.goals, today(), weekStart()).forEach(function (w) { out[w.nutrient] = w; });
    return out;
  }

  /** What the nutrient display needs to draw one goal; p is a dayProgress record, week its weekProgress item or null. */
  function item(p, week) {
    var key = p.nutrient, unit = N.get(key).unit;
    var target = (p.min !== null && p.max !== null && p.min !== p.max)
      ? G.amount(key, p.min) + '–' + G.amount(key, p.max)
      : G.amount(key, p.max !== null ? p.max : p.min);
    var total = G.amount(key, p.total);
    var note = G.statusText(p, p.total);
    var offTrack = !!week && week.catchUp !== null;          // the week only speaks up when the daily aim has moved
    return {
      nutrient: key, label: label(key), status: p.status, percent: p.percent,
      totalText: total, targetText: target, valueText: total + ' / ' + target + ' ' + unit, note: note,
      weekText: offTrack ? G.weekText(week) : '',
      shortWeekText: offTrack ? 'Week: aim ' + (week.balance > 0 ? '≤ ' : '≥ ') + G.withUnit(key, week.catchUp) + ' a day' : ''
    };
  }

  /** The goals for one day's totals; the week's catch-up is added for today only. */
  function itemsFor(data, day) {
    var weeks = day === today() ? weekByNutrient(data) : {};
    return G.dayProgress(data.entries, data.goals, day).map(function (p) { return item(p, weeks[p.nutrient] || null); });
  }

  /** The goals in force today against a daily average of the given entries. */
  function itemsForAverage(data, entries, average) {
    var weeks = weekByNutrient(data);
    return G.activeGoals(data.goals, today()).map(function (g) {
      var key = g.nutrient;
      var total = typeof average[key] === 'number' ? average[key] : 0;
      var t = g.max !== null ? g.max : g.min;
      return item({
        nutrient: key, min: g.min, max: g.max, total: total, status: G.statusOf(g, total), percent: t > 0 ? total / t * 100 : null,
        missing: entries.filter(function (e) { return !e.nutrients || typeof e.nutrients[key] !== 'number'; }).length
      }, weeks[key] || null);
    });
  }

  /** The week so far as cumulative goal items for the nutrient display: target daily x 7, fill the week's total, marker the pace. */
  function itemsForWeek(data, entries) {
    var w = G.weekCumulative(entries, data.goals, today(), weekStart());
    return w.items.map(function (x) {
      var made = item({
        nutrient: x.nutrient, min: x.min, max: x.max, total: x.total, status: x.status, percent: x.percent, missing: x.missing
      }, null);
      made.marker = x.marker;
      return made;
    });
  }

  /** The rows of Lookup's "Effect on your goals" card. */
  function impactRows(data, day, excludeId, nutrients) {
    return G.impact(nutrients, data.entries, data.goals, day, weekStart(), excludeId).map(function (x) {
      var text = '+' + G.withUnit(x.nutrient, x.added);
      if (x.percent !== null) text += ' · ' + Math.round(x.percent) + '% of your ' + (x.kind === 'min' ? 'minimum' : 'daily target');
      if (x.dayOver) text += ' · over for the day';
      else if (x.weekOver) text += ' · over for the week';
      return { label: label(x.nutrient), text: text, significant: x.significant, tone: x.over ? 'over' : (x.significant ? (x.kind === 'min' ? 'good' : 'warn') : '') };
    });
  }

  /** The service: loads once, then answers for any day. */
  function prepare() {
    return loadData().then(function (data) {
      return {
        forDay: function (day) { return itemsFor(data, day); },
        forWeek: function (entries) { return itemsForWeek(data, entries); },
        forAverage: function (entries, average) { return itemsForAverage(data, entries, average); },
        impact: function (day, excludeId, nutrients) { return impactRows(data, day, excludeId, nutrients); }
      };
    });
  }

  /* ------------------------------------------------------------------ module */

  function render(container, shell) {
    var goals = [], entries = [];

    var listCard = el('section', 'card');
    listCard.appendChild(el('h2', null, 'Daily goals'));
    listCard.appendChild(el('p', 'muted small', 'Ticked nutrients show on Log and Summary; the rest are under See all. Tap a nutrient to set its goal.'));
    var list = el('div', 'goal-list');
    var buttons = el('div', 'btn-row');
    var fdaBtn = el('button', 'btn', 'Start from FDA Daily Values');
    fdaBtn.type = 'button';
    buttons.append(fdaBtn);
    listCard.append(list, buttons, el('p', 'muted small', 'A change applies from today on; earlier days keep the goal they had.'));

    var waterCard = el('section', 'card');
    waterCard.appendChild(el('h2', null, 'Water'));
    var cupsLabel = el('label', 'field-label', 'Cups to track each day');
    cupsLabel.setAttribute('for', 'waterCupsInput');
    var stepper = el('div', 'water-stepper');
    var fewer = el('button', 'btn', '\u2212');
    fewer.type = 'button';
    fewer.setAttribute('aria-label', 'One cup fewer');
    var cupsInput = el('input', 'text-input');
    cupsInput.id = 'waterCupsInput';
    cupsInput.type = 'number';
    cupsInput.min = '1';
    cupsInput.max = String(CUPS_MAX);
    cupsInput.inputMode = 'numeric';
    var more = el('button', 'btn', '+');
    more.type = 'button';
    more.setAttribute('aria-label', 'One cup more');
    stepper.append(fewer, cupsInput, more);
    waterCard.append(cupsLabel, stepper);

    var weekCard = el('section', 'card');
    container.append(listCard, waterCard, weekCard);

    function cupGoal() { return Number(shell.settings.get('waterCups')) || 10; }

    /** Keeps the number within 1..CUPS_MAX and saves it; anything that is not a number restores the saved one. */
    function setCupGoal(value) {
      var n = Math.round(Number(value));
      n = (String(value).trim() === '' || !isFinite(n)) ? cupGoal() : Math.max(1, Math.min(CUPS_MAX, n));
      cupsInput.value = String(n);
      if (n !== cupGoal()) shell.settings.set('waterCups', n);
    }
    fewer.addEventListener('click', function () { setCupGoal(cupGoal() - 1); });
    more.addEventListener('click', function () { setCupGoal(cupGoal() + 1); });
    cupsInput.addEventListener('change', function () { setCupGoal(cupsInput.value); });

    function shownNutrients() { return shell.settings.get('shownNutrients') || N.DEFAULT_SHOWN; }

    /** Saves records one at a time, then redraws. */
    function save(records) {
      return records.reduce(function (p, r) { return p.then(function () { return PlateStore.put('goals', r); }); }, Promise.resolve()).then(refresh);
    }

    function setGoal(nutrient, values) {
      return G.changeGoal(goals, nutrient, values, { today: today(), now: PlateStore.nowIso(), id: PlateStore.uuid() });
    }

    /** The sheet that sets a nutrient's goal; goal is its goal in force, or null when it has none. */
    function openGoal(nutrient, goal) {
      PlateSheet.open(label(nutrient) + ' goal', function (body, close) {
        var kind = goal ? goal.kind : G.SUGGESTED_KIND[nutrient];

        body.appendChild(el('p', 'field-label', 'Type'));
        var chips = el('div', 'nv-chips');
        chips.setAttribute('role', 'group');
        chips.setAttribute('aria-label', 'Goal type');
        var suggested = el('p', 'muted small');
        var fields = el('div', 'goal-fields');
        var message = el('p', 'form-message form-message--error');
        message.hidden = true;
        body.append(chips, suggested, fields, message);

        var low = el('input', 'text-input'), high = el('input', 'text-input');
        [low, high].forEach(function (i) { i.type = 'text'; i.inputMode = 'decimal'; i.autocomplete = 'off'; });
        low.id = 'goalMin';
        high.id = 'goalMax';
        if (goal) { low.value = goal.min === null ? '' : String(goal.min); high.value = goal.max === null ? '' : String(goal.max); }

        function addField(input, text) {
          var wrap = el('div', 'log-field');
          var l = el('label', 'field-label', text + ' (' + N.get(nutrient).unit + ' a day)');
          l.setAttribute('for', input.id);
          wrap.append(l, input);
          fields.appendChild(wrap);
        }

        function draw() {
          chips.textContent = '';
          Object.keys(G.KINDS).forEach(function (k) {
            var b = el('button', 'nv-chip' + (k === kind ? ' is-selected' : ''), G.KINDS[k]);
            b.type = 'button';
            b.setAttribute('aria-pressed', k === kind ? 'true' : 'false');
            b.addEventListener('click', function () { kind = k; draw(); });
            chips.appendChild(b);
          });
          var def = N.get(nutrient);
          suggested.textContent = 'Suggested for ' + def.label.toLowerCase() + ': ' + G.KINDS[G.SUGGESTED_KIND[nutrient]].toLowerCase() +
            (def.dv === null ? '.' : '. FDA Daily Value: ' + G.withUnit(nutrient, def.dv) + '.');
          fields.textContent = '';
          if (kind !== 'max') addField(low, kind === 'range' ? 'Low' : 'At least');
          if (kind !== 'min') addField(high, kind === 'range' ? 'High' : 'At most');
        }
        draw();

        /** Typed text as a number: '' gives null, anything that is not a number gives NaN. */
        function typed(input) {
          var t = input.value.trim().replace(/,/g, '');
          if (t === '') return null;
          return /^\d*\.?\d+$|^\d+\.$/.test(t) ? Number(t) : NaN;
        }

        var row = el('div', 'log-sheet__actions');
        var saveBtn = el('button', 'btn btn--primary', 'Save goal');
        saveBtn.type = 'button';
        var cancel = el('button', 'btn', 'Cancel');
        cancel.type = 'button';
        row.append(saveBtn, cancel);
        if (goal) {
          var remove = el('button', 'btn btn--danger', 'Remove');
          remove.type = 'button';
          remove.addEventListener('click', function () {
            SuiteDialog.confirm('The ' + label(nutrient).toLowerCase() + ' goal stops from today. Earlier days keep it.', {
              title: 'Remove this goal?', confirmLabel: 'Remove goal', danger: true, defaultCancel: true
            }).then(function (ok) {
              if (!ok) return;
              close();
              save(G.removeGoal(goals, nutrient, { today: today(), now: PlateStore.nowIso() }));
            });
          });
          row.appendChild(remove);
        }
        body.appendChild(row);
        cancel.addEventListener('click', function () { close(); });
        saveBtn.addEventListener('click', function () {
          var values = { kind: kind, min: kind === 'max' ? null : typed(low), max: kind === 'min' ? null : typed(high), origin: 'manual' };
          var error = G.validateGoal(Object.assign({ nutrient: nutrient }, values));
          message.textContent = error;
          message.hidden = !error;
          if (error) return;
          close();
          save(setGoal(nutrient, values));
        });
      });
    }

    fdaBtn.addEventListener('click', function () {
      var taken = G.activeGoals(goals, today()).map(function (g) { return g.nutrient; });
      var missing = G.fdaTemplate().filter(function (t) { return taken.indexOf(t.nutrient) < 0; });
      if (!missing.length) { SuiteDialog.alert('Every nutrient with a Daily Value already has a goal.', { title: 'Nothing to add' }); return; }
      var names = missing.map(function (t) { return label(t.nutrient) + ': ' + G.targetText(t); });
      SuiteDialog.confirm(names.join('\n'), { title: 'Add ' + missing.length + (missing.length === 1 ? ' goal?' : ' goals?'), confirmLabel: 'Add goals' })
        .then(function (ok) {
          if (!ok) return;
          var records = [];
          missing.forEach(function (t) { records = records.concat(setGoal(t.nutrient, t)); });
          save(records);
        });
    });

    function draw() {
      cupsInput.value = String(cupGoal());
      var by = {};
      G.activeGoals(goals, today()).forEach(function (g) { by[g.nutrient] = g; });
      var shown = shownNutrients();
      list.textContent = '';
      N.LIST.forEach(function (n) {
        var g = by[n.key] || null;
        var row = el('div', 'goal-item');
        var tickBox = el('label', 'goal-item__show');
        var tick = el('input');
        tick.type = 'checkbox';
        tick.checked = shown.indexOf(n.key) >= 0;
        tick.setAttribute('data-show', n.key);
        tick.setAttribute('aria-label', 'Show ' + n.label + ' on Log and Summary');
        tick.addEventListener('change', function () {
          var next = shownNutrients().filter(function (k) { return k !== n.key; });
          if (tick.checked) next.push(n.key);
          shell.settings.set('shownNutrients', next);
        });
        tickBox.appendChild(tick);
        var b = el('button', 'goal-row');
        b.type = 'button';
        b.setAttribute('data-nutrient', n.key);
        b.append(el('span', 'goal-row__name', n.label), el('span', 'goal-row__target muted', g ? G.targetText(g) : 'No goal'));
        b.addEventListener('click', function () { openGoal(n.key, g); });
        row.append(tickBox, b);
        list.appendChild(row);
      });

      weekCard.textContent = '';
      weekCard.appendChild(el('h2', null, 'This week'));
      var weeks = G.weekProgress(entries, goals, today(), weekStart());
      if (!weeks.length) weekCard.appendChild(el('p', 'muted', 'Add a goal to see your week.'));
      weeks.forEach(function (w) {
        var block = el('div', 'goal-week');
        block.appendChild(el('h3', 'goal-week__name', label(w.nutrient)));
        var days = el('ol', 'goal-week__days');
        w.days.forEach(function (d) {
          var cell = el('li', 'goal-day goal-day--' + d.status);
          var said = MARKS[d.status];
          if (d.total !== null) said = G.withUnit(w.nutrient, d.total) + ', ' + said;
          cell.setAttribute('aria-label', weekday(d.date) + (said ? ': ' + said : ''));
          cell.title = cell.getAttribute('aria-label');
          cell.append(el('span', 'goal-day__name', weekday(d.date).slice(0, 2)), el('span', 'goal-day__dot'));
          days.appendChild(cell);
        });
        block.append(days, el('p', 'muted small', G.weekText(w)));
        weekCard.appendChild(block);
      });
      if (weeks.length) weekCard.appendChild(el('p', 'muted small', 'Green: met. Red: over. Amber: short. Hollow: not logged. Unlogged days do not count in the balance.'));
    }

    function refresh() {
      return loadData().then(function (data) { goals = data.goals; entries = data.entries; draw(); });
    }

    shell.onDataChanged(function () { if (!container.hidden) refresh(); });
    return { onShow: function () { refresh(); } };
  }

  PlateShell.register({
    id: 'goals', label: 'Goals', defaultOn: true,
    about: 'Daily nutrient targets, weekly balance and the effect of a food before you add it.',
    services: { 'goals.prepare': prepare },
    render: render
  });
})();
