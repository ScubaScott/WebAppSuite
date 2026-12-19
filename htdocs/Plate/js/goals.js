// Plate Goals module v0.1: daily nutrient targets, set here and shown across the app.
// The tab lists the goals in force today (tap one to change or remove it), adds new ones or fills them in from the FDA
// Daily Values, and shows the week: a mark per day, the balance so far and what gets back on track. All judging is in
// js/goal-core.js; a change applies from today on.
// The module offers one service, goals.prepare, which loads the goals and log once and returns { forDay(day),
// week(), impact(day, excludeId, nutrients) } for the Log, Summary and Lookup screens. It is undefined while Goals is off.
// Needs js/nutrients.js, log-core.js, goal-core.js, sheet.js, store.js and shell.js. All text is inserted with textContent.

const GOALS_VERSION = '0.1';

(function () {
  'use strict';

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

  /** The nutrient display's goal rows for one day; the week line is added for today only. */
  function itemsFor(data, day) {
    var weeks = {};
    if (day === today()) {
      G.weekProgress(data.entries, data.goals, day, weekStart()).forEach(function (w) { weeks[w.nutrient] = G.weekText(w); });
    }
    return G.dayProgress(data.entries, data.goals, day).map(function (p) {
      var unit = N.get(p.nutrient).unit;
      var target = (p.min !== null && p.max !== null && p.min !== p.max)
        ? G.amount(p.nutrient, p.min) + ' to ' + G.amount(p.nutrient, p.max)
        : G.amount(p.nutrient, p.max !== null ? p.max : p.min);
      var note = G.KINDS[p.kind] + ': ' + G.statusText(p, p.total);
      if (p.missing) note += ' · ' + p.missing + (p.missing === 1 ? ' entry does' : ' entries do') + ' not report it';
      return {
        nutrient: p.nutrient, label: label(p.nutrient), status: p.status, percent: p.percent,
        valueText: (p.missing ? 'at least ' : '') + G.amount(p.nutrient, p.total) + ' / ' + target + ' ' + unit,
        note: note, weekText: weeks[p.nutrient] || ''
      };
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
        week: function () {
          return G.weekProgress(data.entries, data.goals, today(), weekStart()).map(function (w) { return { label: label(w.nutrient), text: G.weekText(w) }; });
        },
        impact: function (day, excludeId, nutrients) { return impactRows(data, day, excludeId, nutrients); }
      };
    });
  }

  /* ------------------------------------------------------------------ module */

  function render(container, shell) {
    var goals = [], entries = [];

    var listCard = el('section', 'card');
    listCard.appendChild(el('h2', null, 'Daily goals'));
    var list = el('div', 'goal-list');
    var buttons = el('div', 'btn-row');
    var addBtn = el('button', 'btn btn--primary', 'Add goal');
    addBtn.type = 'button';
    var fdaBtn = el('button', 'btn', 'Start from FDA Daily Values');
    fdaBtn.type = 'button';
    buttons.append(addBtn, fdaBtn);
    listCard.append(list, buttons, el('p', 'muted small', 'A change applies from today on; earlier days keep the goal they had.'));

    var weekCard = el('section', 'card');
    container.append(listCard, weekCard);

    /** Saves records one at a time, then redraws. */
    function save(records) {
      return records.reduce(function (p, r) { return p.then(function () { return PlateStore.put('goals', r); }); }, Promise.resolve()).then(refresh);
    }

    function setGoal(nutrient, values) {
      return G.changeGoal(goals, nutrient, values, { today: today(), now: PlateStore.nowIso(), id: PlateStore.uuid() });
    }

    /** The sheet for a new goal (goal null) or an existing one. */
    function openGoal(goal) {
      var taken = G.activeGoals(goals, today()).map(function (g) { return g.nutrient; });
      var free = N.LIST.filter(function (n) { return taken.indexOf(n.key) < 0; });
      if (!goal && !free.length) { SuiteDialog.alert('Every nutrient already has a goal. Tap one to change it.', { title: 'Nothing to add' }); return; }
      PlateSheet.open(goal ? label(goal.nutrient) + ' goal' : 'Add goal', function (body, close) {
        var nutrient = goal ? goal.nutrient : free[0].key;
        var kind = goal ? goal.kind : G.SUGGESTED_KIND[nutrient];

        if (!goal) {
          var selectLabel = el('label', 'field-label', 'Nutrient');
          selectLabel.setAttribute('for', 'goalNutrient');
          var select = el('select', 'text-input');
          select.id = 'goalNutrient';
          free.forEach(function (n) {
            var o = el('option', null, n.label);
            o.value = n.key;
            select.appendChild(o);
          });
          select.addEventListener('change', function () { nutrient = select.value; kind = G.SUGGESTED_KIND[nutrient]; draw(); });
          body.append(selectLabel, select);
        }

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

    addBtn.addEventListener('click', function () { openGoal(null); });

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
      var active = G.activeGoals(goals, today());
      list.textContent = '';
      if (!active.length) list.appendChild(el('p', 'muted', 'No goals yet. Add one, or start from the FDA Daily Values and adjust.'));
      active.forEach(function (g) {
        var b = el('button', 'goal-row');
        b.type = 'button';
        b.setAttribute('data-nutrient', g.nutrient);
        b.append(el('span', 'goal-row__name', label(g.nutrient)), el('span', 'goal-row__target muted', G.targetText(g)));
        b.addEventListener('click', function () { openGoal(g); });
        list.appendChild(b);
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
          if (d.total !== null) said = (d.missing ? 'at least ' : '') + G.withUnit(w.nutrient, d.total) + ', ' + said;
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
